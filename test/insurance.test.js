const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ButtonStyle, MessageFlags } = require('discord.js');
const { createDatabase } = require('../src/database');
const economy = require('../src/commands/economy');
const { certificationEmbed } = require('../src/commands/applications');
const { handleVehicleButton } = require('../src/commands/vehicles');
const {
  handleInsuranceButton,
  handleInsuranceModal,
  insuranceItemId,
  postInsurancePurchaseNotice,
  processInsuranceBilling,
} = require('../src/commands/insurance');
const { setConfigValue } = require('../src/utils/discord');

const guildId = '1551269087492047058';
const noticeChannelId = '1666064708795306158';
const reviewChannelId = '1666064708795306159';

function createStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-insurance-'));
  const db = createDatabase(path.join(directory, 'insurance.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function purchaseMembership(db, userId, now = new Date('2027-01-01T00:00:00.000Z')) {
  economy.ensureEconomyAccount(db, userId, now.toISOString());
  db.prepare('UPDATE economy_accounts SET wallet_balance = 1000 WHERE user_id = ?').run(userId);
  return economy.purchaseShopItem(
    db, userId, insuranceItemId, 1, now.toISOString(), `insurance-start:${userId}`,
  );
}

function fakeClient() {
  const sent = [];
  const edited = [];
  const channel = {
    id: noticeChannelId,
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { id: `insurance-notice-${sent.length}` };
    },
    messages: {
      fetch: async (id) => ({
        id,
        edit: async (payload) => { edited.push(payload); return payload; },
      }),
    },
  };
  return {
    sent,
    edited,
    client: { channels: { fetch: async () => channel } },
  };
}

test('public insurance notice lets any member open their status and the standard shop confirmation', async (t) => {
  const db = createStore(t);
  purchaseMembership(db, 'notice-owner');
  setConfigValue(db, 'INSURANCE_NOTIFICATION_CHANNEL_ID', noticeChannelId);
  const { client, sent } = fakeClient();
  await postInsurancePurchaseNotice({
    guildId,
    user: { id: 'notice-owner' },
    client,
  }, { db });

  const containerComponents = sent[0].components[0].components;
  const buttons = containerComponents.flatMap((component) => component.components ?? [])
    .filter((component) => component.data?.custom_id);
  assert.deepEqual(buttons.map((button) => button.data.custom_id), [
    'gv:vehicle:mine',
    `gv:economy:shop:buy:${insuranceItemId}`,
  ]);
  assert.deepEqual(buttons.map((button) => button.data.style), [
    ButtonStyle.Secondary,
    ButtonStyle.Primary,
  ]);

  let statusPanel;
  await handleVehicleButton({
    customId: buttons[0].data.custom_id,
    user: { id: 'another-member' },
    reply: async (payload) => { statusPanel = payload; return payload; },
  }, { db });
  assert.equal(statusPanel.ephemeral, true);
  assert.match(statusPanel.embeds[0].data.title, /My Vehicle Registration Status/);
  assert.match(statusPanel.embeds[0].data.fields.find((field) => field.name === 'Vehicle Insurance').value, /Not active/);

  economy.ensureEconomyAccount(db, 'another-member');
  db.prepare('UPDATE economy_accounts SET wallet_balance = 1000 WHERE user_id = ?').run('another-member');
  let confirmation;
  await economy.handleEconomyButton({
    customId: buttons[1].data.custom_id,
    user: { id: 'another-member' },
    reply: async (payload) => { confirmation = payload; return payload; },
  }, { db });
  assert.equal(confirmation.flags, MessageFlags.IsComponentsV2);
  const confirmationButtons = confirmation.components[0].components
    .flatMap((component) => component.components ?? [])
    .filter((component) => component.data?.custom_id);
  assert.deepEqual(confirmationButtons.map((button) => button.data.label), ['Confirm Purchase', 'Cancel']);
});

test('insurance shop purchase starts coverage and its staff order is automatically fulfilled', async (t) => {
  const db = createStore(t);
  const now = new Date('2027-01-01T00:00:00.000Z');
  const first = purchaseMembership(db, 'insured-user', now);
  const membership = db.prepare(`
    SELECT * FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?
  `).get(guildId, 'insured-user');

  assert.equal(first.purchased, true);
  assert.equal(first.totalCost, 250);
  assert.equal(membership.status, 'active');
  assert.equal(membership.fee, 250);
  assert.equal(Date.parse(membership.next_charge_at) - Date.parse(now), 48 * 60 * 60 * 1000);
  const purchase = db.prepare(`
    SELECT fulfilled_at, fulfilled_by FROM economy_purchase_history WHERE id = ?
  `).get(first.purchaseId);
  assert.equal(purchase.fulfilled_at, now.toISOString());
  assert.equal(purchase.fulfilled_by, 'system');
  setConfigValue(db, 'ECONOMY_PURCHASE_LOG_CHANNEL_ID', noticeChannelId);
  const { client, sent } = fakeClient();
  await economy.postShopPurchaseLog({
    client,
    user: { id: 'insured-user', username: 'Insured Driver' },
  }, { db }, first.purchaseId);
  assert.match(sent[0].embeds[0].data.title, /Automatically Fulfilled Membership/);
  assert.match(sent[0].embeds[0].data.description, /Automatically fulfilled by the bot/);
  assert.doesNotMatch(sent[0].embeds[0].data.description, /Fulfillment role: Not configured/);
  assert.ok(sent[0].components[0].components.every((button) => button.data.disabled));
  assert.equal(economy.purchaseShopItem(db, 'insured-user', insuranceItemId, 1,
    now.toISOString(), 'insurance-duplicate').reason, 'membership-active');
});

test('driver verification status separately reports license validity and insurance coverage', (t) => {
  const db = createStore(t);
  const userId = 'status-user';
  purchaseMembership(db, userId);
  db.prepare(`
    INSERT INTO driver_license_requests
      (guild_id, user_id, license_expires_at, status, submitted_at, reviewed_at, reviewed_by)
    VALUES (?, ?, ?, 'active', ?, ?, ?)
  `).run(guildId, userId, '2028-12-31T23:59:59.999Z',
    '2027-01-01T00:00:00.000Z', '2027-01-01T00:05:00.000Z', 'reviewer-id');

  const valid = certificationEmbed(db, guildId, userId).data.description;
  assert.match(valid, /\*\*Driver License:\*\* ✅ Valid through/);
  assert.match(valid, /\*\*Vehicle Insurance:\*\* ✅ Valid through/);
  assert.match(valid, /250 Dollars every 48 hours/);

  db.prepare(`
    UPDATE driver_license_requests SET status = 'expired', license_expires_at = ?
    WHERE guild_id = ? AND user_id = ?
  `).run('2026-12-20T23:59:59.999Z', guildId, userId);
  db.prepare(`
    UPDATE vehicle_insurance_memberships SET status = 'past_due'
    WHERE guild_id = ? AND user_id = ?
  `).run(guildId, userId);
  const invalid = certificationEmbed(db, guildId, userId).data.description;
  assert.match(invalid, /\*\*Driver License:\*\* ❌ Expired/);
  assert.match(invalid, /\*\*Vehicle Insurance:\*\* ⚠️ Payment due/);
});

test('insurance renewals charge exactly once and send public renewal notices', async (t) => {
  const db = createStore(t);
  const userId = 'renewing-user';
  purchaseMembership(db, userId);
  setConfigValue(db, 'INSURANCE_NOTIFICATION_CHANNEL_ID', noticeChannelId);
  const dueAt = '2027-01-01T01:00:00.000Z';
  db.prepare(`
    UPDATE vehicle_insurance_memberships SET paid_until = ?, next_charge_at = ?
    WHERE guild_id = ? AND user_id = ?
  `).run(dueAt, dueAt, guildId, userId);
  const { client, sent } = fakeClient();

  const first = await processInsuranceBilling(client, db, new Date('2027-01-01T01:00:01.000Z'));
  const second = await processInsuranceBilling(client, db, new Date('2027-01-01T01:00:02.000Z'));
  const account = db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(userId);
  const membership = db.prepare(`
    SELECT status, next_charge_at FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId);

  assert.deepEqual(first, { charged: 1, overdue: 0 });
  assert.deepEqual(second, { charged: 0, overdue: 0 });
  assert.equal(account.wallet_balance, 500);
  assert.equal(Date.parse(membership.next_charge_at) - Date.parse(dueAt), 48 * 60 * 60 * 1000);
  assert.equal(membership.status, 'active');
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /RENEWED/);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM economy_transactions WHERE user_id = ? AND type = 'insurance_renewal'
  `).get(userId).count, 1);
});

test('insufficient renewal funds create one public due notice and the pay button renews safely', async (t) => {
  const db = createStore(t);
  const userId = 'past-due-user';
  purchaseMembership(db, userId);
  setConfigValue(db, 'INSURANCE_NOTIFICATION_CHANNEL_ID', noticeChannelId);
  const dueAt = '2027-01-01T01:00:00.000Z';
  db.prepare(`
    UPDATE vehicle_insurance_memberships SET paid_until = ?, next_charge_at = ?
    WHERE guild_id = ? AND user_id = ?
  `).run(dueAt, dueAt, guildId, userId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 0, bank_balance = 0 WHERE user_id = ?').run(userId);
  const { client, sent, edited } = fakeClient();

  await processInsuranceBilling(client, db, new Date('2027-01-01T01:00:01.000Z'));
  const pastDue = db.prepare(`
    SELECT * FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId);
  assert.equal(pastDue.status, 'past_due');
  assert.equal(pastDue.due_notice_sent_at, '2027-01-01T01:00:01.000Z');
  assert.match(JSON.stringify(sent[0]), /PAYMENT DUE/);
  assert.doesNotMatch(JSON.stringify(sent[0]), /wallet balance/i);

  db.prepare('UPDATE economy_accounts SET wallet_balance = 300 WHERE user_id = ?').run(userId);
  let response;
  await handleInsuranceButton({
    customId: 'gv:insurance:pay',
    guildId,
    user: { id: userId },
    client,
    reply: async (payload) => { response = payload; return payload; },
  }, { db });

  assert.match(response.content, /renewed for 48 hours/i);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
    .get(userId).wallet_balance, 50);
  assert.equal(db.prepare(`
    SELECT status FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId).status, 'active');
  assert.equal(edited.length, 1);
  assert.doesNotMatch(JSON.stringify(edited[0]), /gv:insurance:pay|gv:insurance:extension/);
});

test('driver-license panel button is left to its linked Universal Form', async (t) => {
  const db = createStore(t);
  const userId = 'license-applicant';
  purchaseMembership(db, userId);
  setConfigValue(db, 'role_driver_license', ['driver-role-id']);
  let modal;
  const result = await handleInsuranceButton({
    customId: 'gv:application:driver_license',
    showModal: async (payload) => { modal = payload; return payload; },
  }, { db });
  assert.equal(result, null);
  assert.equal(modal, undefined);
});

test('one 48-hour extension per overdue billing cycle requires a private staff decision', async (t) => {
  const db = createStore(t);
  const userId = 'extension-user';
  purchaseMembership(db, userId);
  setConfigValue(db, 'INSURANCE_NOTIFICATION_CHANNEL_ID', noticeChannelId);
  setConfigValue(db, 'VEHICLE_REVIEW_CHANNEL_ID', reviewChannelId);
  setConfigValue(db, 'role_management', ['management-role']);
  const dueAt = '2027-01-01T01:00:00.000Z';
  db.prepare(`
    UPDATE vehicle_insurance_memberships SET status = 'past_due',
      paid_until = ?, next_charge_at = ?
    WHERE guild_id = ? AND user_id = ?
  `).run(dueAt, dueAt, guildId, userId);
  const { client } = fakeClient();
  let response;
  await handleInsuranceButton({
    customId: 'gv:insurance:extension',
    guildId,
    user: { id: userId },
    client,
    reply: async (payload) => { response = payload; return payload; },
  }, { db });
  assert.match(response.content, /sent to the private review team/i);

  const request = db.prepare(`
    SELECT * FROM vehicle_insurance_extension_requests WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId);
  let updated;
  await handleInsuranceButton({
    customId: `gv:insurance:extension:approve:${request.request_id}`,
    guildId,
    user: { id: 'manager-user' },
    member: { id: 'manager-user', roles: { cache: new Map([['management-role', {}]]) } },
    guild: { ownerId: 'manager-user' },
    client,
    update: async (payload) => { updated = payload; return payload; },
  }, { db });

  const membership = db.prepare(`
    SELECT status, next_charge_at, extension_requested FROM vehicle_insurance_memberships
    WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId);
  assert.match(updated.content, /extension approved/i);
  assert.equal(request.status, 'pending');
  assert.equal(db.prepare(`
    SELECT status FROM vehicle_insurance_extension_requests WHERE request_id = ?
  `).get(request.request_id).status, 'approved');
  assert.equal(membership.status, 'active');
  assert.equal(membership.extension_requested, 1);
  assert.ok(Date.parse(membership.next_charge_at) > Date.now());
});

test('verified driver-license request grants the configured role after staff approval', async (t) => {
  const db = createStore(t);
  const userId = 'license-approval-user';
  purchaseMembership(db, userId);
  setConfigValue(db, 'role_driver_license', ['driver-role']);
  setConfigValue(db, 'VEHICLE_REVIEW_CHANNEL_ID', reviewChannelId);
  setConfigValue(db, 'role_management', ['management-role']);
  const rolesAdded = [];
  const client = {
    channels: {
      fetch: async () => ({
        id: reviewChannelId,
        isTextBased: () => true,
        send: async () => ({ id: 'license-review-message' }),
      }),
    },
  };
  await handleInsuranceModal({
    customId: 'gv:insurance:driver_license:submit',
    guildId,
    user: { id: userId },
    client,
    fields: { getTextInputValue: () => '2028-12-31' },
    editReply: async () => {},
  }, { db });
  const request = db.prepare(`
    SELECT request_id FROM driver_license_requests WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId);
  const guild = {
    ownerId: 'manager-user',
    members: {
      fetch: async () => ({ roles: { add: async (roleIds) => rolesAdded.push(...roleIds) } }),
    },
  };
  let updated;
  await handleInsuranceButton({
    customId: `gv:insurance:driver_license:approve:${request.request_id}`,
    guildId,
    user: { id: 'manager-user' },
    member: { id: 'manager-user', roles: { cache: new Map([['management-role', {}]]) } },
    guild,
    update: async (payload) => { updated = payload; return payload; },
  }, { db });

  assert.match(updated.content, /driver certification approved/i);
  assert.deepEqual(rolesAdded, ['driver-role']);
  assert.equal(db.prepare(`
    SELECT status FROM driver_license_requests WHERE request_id = ?
  `).get(request.request_id).status, 'active');
});
