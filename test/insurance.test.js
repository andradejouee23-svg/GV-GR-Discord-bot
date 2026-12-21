const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const economy = require('../src/commands/economy');
const {
  handleInsuranceButton,
  handleInsuranceModal,
  insuranceItemId,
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

test('insurance shop purchase starts one 48-hour membership and blocks duplicate active purchases', (t) => {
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
  assert.equal(economy.purchaseShopItem(db, 'insured-user', insuranceItemId, 1,
    now.toISOString(), 'insurance-duplicate').reason, 'membership-active');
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

test('driver-license request requires insurance and records only expiration/status', async (t) => {
  const db = createStore(t);
  const userId = 'license-applicant';
  purchaseMembership(db, userId);
  setConfigValue(db, 'role_driver_license', ['driver-role-id']);
  setConfigValue(db, 'VEHICLE_REVIEW_CHANNEL_ID', reviewChannelId);
  const { client, sent } = fakeClient();
  let modal;
  await handleInsuranceButton({
    customId: 'gv:application:driver_license',
    showModal: async (payload) => { modal = payload; return payload; },
  }, { db });
  assert.equal(modal.data.custom_id, 'gv:insurance:driver_license:submit');

  let response;
  await handleInsuranceModal({
    customId: 'gv:insurance:driver_license:submit',
    guildId,
    user: { id: userId },
    client,
    fields: { getTextInputValue: () => '2028-12-31' },
    editReply: async (payload) => { response = payload; return payload; },
  }, { db });

  assert.match(response.content, /show your valid license to staff privately/i);
  assert.match(JSON.stringify(sent[0]), /do not upload or enter license numbers or images/i);
  assert.equal(db.prepare(`
    SELECT status FROM driver_license_requests WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId).status, 'pending');
  const columns = db.pragma('table_info(driver_license_requests)').map((column) => column.name);
  assert.equal(columns.includes('license_number'), false);
  assert.equal(columns.includes('license_image'), false);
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
