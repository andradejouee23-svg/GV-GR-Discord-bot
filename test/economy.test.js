const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MessageFlags } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { handleButton } = require('../src/buttons');
const {
  claimDailyReward,
  claimEconomyCashDrop,
  claimWorkReward,
  createTransferConfirmation,
  createManualEconomyCashDrop,
  createShopItem,
  depositToBank,
  editShopItem,
  getEconomyLeaderboard,
  economyPublicLeaderboardPayload,
  getEconomySettings,
  grantDailyStartupBonus,
  processDailyStartupBonus,
  economyPanelPayload,
  connectFourActivePayload,
  connectFourCompletedPayload,
  getWallet,
  handleEconomyButton,
  handleEconomyGameSelect,
  handleEconomyCommand,
  handleEconomyManagementButton,
  handleEconomyManagementSelect,
  handleEconomyUserSelect,
  handleEconomyModal,
  handleShopPurchaseRoleSelect,
  handleTransferUserSelect,
  purchaseShopItem,
  postShopPurchaseLog,
  processEconomyDailyPanel,
  processEconomyCashDrops,
  removeShopItem,
  resolveDeliveryGame,
  resolveDeliveryOutcome,
  rewardForDeliveryOutcome,
  startDeliveryGame,
  transferToPlayer,
  withdrawFromBank,
} = require('../src/commands/economy');
const { setConfigValue } = require('../src/utils/discord');
const { createChallenge } = require('../src/services/connectFour');

test('economy panel places all action buttons inside its Components V2 container', (t) => {
  const store = makeTempDatabase(t);
  const payload = economyPanelPayload(getEconomySettings(store.db), store.db);
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in payload, false);
  const children = payload.components[0].components;
  assert.ok(children.some((component) => component.data?.divider === true));
  const buttons = children.flatMap((component) => component.components ?? [])
    .filter((component) => component.data?.custom_id?.startsWith('gv:economy:'));
  assert.ok(buttons.some((button) => button.data.custom_id === 'gv:economy:wallet'));
  assert.ok(buttons.some((button) => button.data.custom_id === 'gv:economy:games'));
  assert.ok(buttons.some((button) => button.data.custom_id === 'gv:economy:tickets'));
});

test('economy panel editor customization renders its image and custom text and button labels', (t) => {
  const store = makeTempDatabase(t);
  store.db.prepare(`
    INSERT INTO panel_editor_configs (
      panel_key, title, description, color_hex, header_image_url, header_image_position,
      button_labels_json, updated_by, updated_at
    ) VALUES ('economy', 'Custom Economy', 'Custom panel for {{currency}}.', '#123456',
      'https://example.com/economy-banner.png', 'bottom', '[{"label":"My Custom Wallet"}]', 'manager', ?)
  `).run(new Date().toISOString());

  const payload = economyPanelPayload(getEconomySettings(store.db), store.db);
  const rendered = JSON.stringify(payload.components[0].toJSON());
  assert.match(rendered, /https:\/\/example\.com\/economy-banner\.png/);
  assert.match(rendered, /Custom Economy/);
  assert.match(rendered, /Custom panel for Dollars/);
  assert.match(rendered, /My Custom Wallet/);
});

test('shop browse and purchase confirmation keep their controls inside Components V2 panels', async (t) => {
  const store = makeTempDatabase(t);
  const playerId = 'shop-panel-player';
  const account = getWallet(store.db, playerId);
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 100 WHERE user_id = ?').run(account.user_id);
  const itemId = createShopItem(store.db, { name: 'Test item', price: 10, stock: 2 }, 'manager');
  let shop;
  await handleEconomyButton({
    customId: 'gv:economy:shop',
    user: { id: playerId },
    reply: async (payload) => { shop = payload; return payload; },
  }, { db: store.db });
  assert.equal(shop.flags, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in shop, false);
  assert.ok(panelButtons(shop).some((button) => button.data.custom_id === `gv:economy:shop:buy:${itemId}`));

  let confirmation;
  await handleEconomyButton({
    customId: `gv:economy:shop:buy:${itemId}`,
    user: { id: playerId },
    reply: async (payload) => { confirmation = payload; return payload; },
  }, { db: store.db });
  assert.equal(confirmation.flags, MessageFlags.IsComponentsV2);
  assert.ok(panelButtons(confirmation).some((button) => button.data.custom_id.startsWith('gv:economy:shop:confirm:')));
});

const managementRoleId = '1556064708795306157';
const managerId = 'economy-manager';
const channelId = '1666064708795306156';
let interactionCounter = 0;

function makeTempDatabase(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-economy-'));
  const filename = path.join(directory, 'economy.sqlite');
  let db = createDatabase(filename);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    filename,
    get db() { return db; },
    reopen() {
      db.close();
      db = createDatabase(filename);
      return db;
    },
  };
}

function savePanelTemplate(db, panelKey, title, description) {
  db.prepare(`
    INSERT INTO panel_editor_configs (
      panel_key, title, description, color_hex, updated_by, updated_at
    ) VALUES (?, ?, ?, '#1F7AE0', 'test-manager', ?)
    ON CONFLICT(panel_key) DO UPDATE SET title = excluded.title,
      description = excluded.description, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(panelKey, title, description, new Date().toISOString());
}

test('daily startup bonus grants $1,000 to each non-bot member once per UTC day', async (t) => {
  const { db } = makeTempDatabase(t);
  const guildId = 'startup-bonus-guild';
  const members = new Map([
    ['startup-member-1', { id: 'startup-member-1', user: { bot: false } }],
    ['startup-member-2', { id: 'startup-member-2', user: { bot: false } }],
    ['startup-bot', { id: 'startup-bot', user: { bot: true } }],
  ]);
  const client = {
    guilds: {
      fetch: async (id) => ({
        id,
        members: { fetch: async () => members },
      }),
    },
  };
  const now = new Date('2026-12-19T23:59:00.000Z');
  const initialWallet = getWallet(db, 'startup-member-1', now.toISOString()).wallet_balance;
  assert.deepEqual(await processDailyStartupBonus(client, db, guildId, now), {
    granted: 2,
    skipped: 1,
    failed: 0,
  });
  assert.deepEqual(await processDailyStartupBonus(client, db, guildId, now), {
    granted: 0,
    skipped: 3,
    failed: 0,
  });
  assert.equal(getWallet(db, 'startup-member-1').wallet_balance, initialWallet + 1000);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM economy_transactions WHERE type = ?').get('startup_bonus').count, 2);
  assert.equal(db.prepare('SELECT user_id FROM economy_accounts WHERE user_id = ?').get('startup-bot'), undefined);
  assert.deepEqual(grantDailyStartupBonus(db, 'startup-member-1', guildId, '2026-12-20T00:01:00.000Z'), {
    granted: true,
    walletAfter: initialWallet + 2000,
  });
});

function panelActionRows(payload) {
  return payload.components.flatMap((component) => component.components ?? [])
    .filter((component) => component.data?.type === 1);
}

function panelText(payload) {
  return payload.components.flatMap((component) => component.components ?? [])
    .filter((component) => component.data?.type === 10)
    .map((component) => component.data.content)
    .join('\n');
}

function panelButtons(payload) {
  return panelActionRows(payload).flatMap((row) => row.components);
}

function createPanelEnvironment(db) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_management', JSON.stringify([managementRoleId]));
  setConfigValue(db, 'ECONOMY_MANAGEMENT_ROLE_ID', managementRoleId);
  const manager = { id: managerId, roles: { cache: new Map([[managementRoleId, { id: managementRoleId, name: 'Admin' }]]) } };
  const regularPlayer = { id: 'economy-player', roles: { cache: new Map() } };
  const guild = {
    id: config.SERVER_ID,
    ownerId: 'server-owner',
    members: {
      me: {},
      fetch: async (id) => id === managerId ? manager : regularPlayer,
    },
  };
  const posts = [];
  const edits = [];
  const channel = {
    id: channelId,
    guildId: guild.id,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      posts.push(payload);
      return { id: '1776064708795306156' };
    },
    messages: { fetch: async () => ({
      author: { id: 'economy-bot' },
      edit: async (payload) => { edits.push(payload); return { id: '1776064708795306156' }; },
      delete: async () => {},
    }) },
  };
  const client = { user: { id: 'economy-bot' }, channels: { fetch: async () => channel } };
  const interaction = (subcommand, options, userId = managerId) => {
    let lastReply;
    return {
      commandName: 'economy',
      id: `test-interaction-${++interactionCounter}`,
      guild,
      guildId: guild.id,
      channel,
      client,
      user: { id: userId, username: userId === managerId ? 'Manager' : 'Player' },
      options: { getSubcommand: () => subcommand, ...options },
      reply: async (payload) => { lastReply = payload; return payload; },
      followUp: async (payload) => { lastReply = payload; return payload; },
      get lastReply() { return lastReply; },
    };
  };
  return { db, guild, client, channel, posts, edits, interaction };
}

test('new accounts begin with the default balance and support daily reward, bank, transfer, and purchase logging', async (t) => {
  const store = makeTempDatabase(t);
  setConfigValue(store.db, 'ECONOMY_STARTING_BALANCE', 500);
  const settings = getEconomySettings(store.db);
  const starter = getWallet(store.db, 'starter-user', '2026-11-01T12:00:00.000Z');
  assert.equal(starter.wallet_balance, settings.startingBalance);
  assert.equal(starter.bank_balance, 0);

  const reward = claimDailyReward(store.db, 'starter-user', settings, new Date('2026-11-01T12:00:00.000Z'));
  assert.equal(reward.claimed, true);
  assert.equal(reward.amount, settings.dailyReward);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'daily_reward'").get().count, 1);

  const denied = claimDailyReward(store.db, 'starter-user', settings, new Date('2026-11-01T18:00:00.000Z'));
  assert.equal(denied.claimed, false);

  const deposited = depositToBank(store.db, 'starter-user', 150, 'testing deposit', '2026-11-01T20:00:00.000Z');
  assert.equal(deposited.walletAfter, settings.startingBalance + settings.dailyReward - 150);
  assert.equal(deposited.bankAfter, 150);

  const recipient = getWallet(store.db, 'recipient-user', '2026-11-01T21:00:00.000Z');
  const transferred = transferToPlayer(store.db, 'starter-user', 'recipient-user', 50, 'thanks', '2026-11-01T21:05:00.000Z', 'transfer-request-1');
  assert.equal(transferred.sender.wallet_balance, deposited.walletAfter - 50);
  assert.equal(transferred.recipient.wallet_balance, recipient.wallet_balance + 50);
  const repeatedTransfer = transferToPlayer(store.db, 'starter-user', 'recipient-user', 50, 'thanks', '2026-11-01T21:05:00.000Z', 'transfer-request-1');
  assert.equal(repeatedTransfer.duplicate, true);
  assert.equal(repeatedTransfer.sender.wallet_balance, transferred.sender.wallet_balance);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'player_transfer'").get().count, 1);

  const withdrew = withdrawFromBank(store.db, 'starter-user', 25, 'withdraw-test', '2026-11-01T21:10:00.000Z');
  assert.equal(withdrew.walletAfter, transferred.sender.wallet_balance + 25);

  const fulfillmentRoleId = '1666064708795306158';
  const itemId = createShopItem(store.db, {
    name: 'Coffee', description: 'Warm drink', price: 120, stock: 3, category: 'Food',
    imageUrl: 'https://example.com/coffee.png', enabled: true, purchaseLimit: 2, fulfillmentRoleId,
  }, 'admin-1');
  assert.ok(itemId);
  assert.equal(editShopItem(store.db, itemId, { price: 100 }, 'admin-1').updated, true);
  const purchase = purchaseShopItem(store.db, 'starter-user', itemId, 1, '2026-11-01T21:30:00.000Z', 'purchase-request-1');
  assert.equal(purchase.purchased, true);
  assert.ok(purchase.purchaseId);
  const repeatedPurchase = purchaseShopItem(store.db, 'starter-user', itemId, 1, '2026-11-01T21:30:00.000Z', 'purchase-request-1');
  assert.equal(repeatedPurchase.duplicate, true);
  assert.equal(repeatedPurchase.purchaseId, undefined);
  setConfigValue(store.db, 'ECONOMY_PURCHASE_LOG_CHANNEL_ID', channelId);
  let purchaseLogPayload;
  const logged = await postShopPurchaseLog({
    client: {
      channels: {
        fetch: async (id) => ({
          id,
          isTextBased: () => true,
          send: async (payload) => {
            purchaseLogPayload = payload;
            return { id: 'purchase-log-message' };
          },
        }),
      },
    },
    user: { id: 'starter-user', username: 'Starter Player', displayAvatarURL: () => 'https://example.com/avatar.png' },
  }, { db: store.db }, purchase.purchaseId);
  assert.equal(logged.posted, true);
  assert.match(purchaseLogPayload.embeds[0].data.description, /Starter Player/);
  assert.match(purchaseLogPayload.embeds[0].data.description, /Coffee/);
  assert.match(purchaseLogPayload.embeds[0].data.description, new RegExp(`<@&${fulfillmentRoleId}>`));
  assert.equal(purchaseLogPayload.embeds[0].data.thumbnail.url, 'https://example.com/avatar.png');
  assert.deepEqual(purchaseLogPayload.allowedMentions.users, ['starter-user']);
  assert.deepEqual(purchaseLogPayload.allowedMentions.roles, [fulfillmentRoleId]);
  const purchaseActions = purchaseLogPayload.components[0].components.map((component) => component.data.custom_id);
  assert.equal(purchaseActions.length, 4);
  assert.ok(purchaseActions.some((id) => id.startsWith('gv:economy:purchase:contact:')));
  assert.ok(purchaseActions.some((id) => id.startsWith('gv:economy:purchase:money:')));
  assert.ok(purchaseActions.some((id) => id.startsWith('gv:economy:purchase:role:')));
  const management = createPanelEnvironment(store.db);
  const fulfilledEdits = [];
  const purchaseLogMessage = {
    embeds: purchaseLogPayload.embeds,
    edit: async (payload) => {
      fulfilledEdits.push(payload);
      purchaseLogMessage.embeds = payload.embeds;
      return purchaseLogMessage;
    },
  };
  let fulfilledReply;
  await handleEconomyButton({
    customId: `gv:economy:purchase:fulfill:${purchase.purchaseId}`,
    guild: management.guild,
    client: management.client,
    user: { id: managerId },
    message: purchaseLogMessage,
    reply: async (payload) => { fulfilledReply = payload; return payload; },
  }, { db: store.db });
  assert.match(fulfilledReply.content, /marked fulfilled/i);
  assert.equal(store.db.prepare('SELECT fulfilled_by FROM economy_purchase_history WHERE id = ?').get(purchase.purchaseId).fulfilled_by, managerId);
  assert.equal(fulfilledEdits[0].embeds[0].data.color, config.EMBED_COLORS.active);
  assert.match(fulfilledEdits[0].embeds[0].data.title, /Fulfilled/);
  assert.match(fulfilledEdits[0].embeds[0].data.description, /Fulfilled by/);
  assert.ok(fulfilledEdits[0].components[0].components[3].data.disabled);
  let repeatedFulfillment;
  await handleEconomyButton({
    customId: `gv:economy:purchase:fulfill:${purchase.purchaseId}`,
    guild: management.guild,
    client: management.client,
    user: { id: managerId },
    message: purchaseLogMessage,
    reply: async (payload) => { repeatedFulfillment = payload; return payload; },
  }, { db: store.db });
  assert.match(repeatedFulfillment.content, /already been marked fulfilled/i);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM staff_audit_logs WHERE action = 'economy_purchase_fulfilled'").get().count, 1);
  assert.equal(store.db.prepare('SELECT stock FROM economy_shop_items WHERE id = ?').get(itemId).stock, 2);
  assert.equal(store.db.prepare('SELECT quantity FROM economy_inventory WHERE user_id = ? AND item_id = ?').get('starter-user', itemId).quantity, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'shop_purchase'").get().count, 1);
  assert.equal(removeShopItem(store.db, itemId, 'admin-1').removed, true);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM economy_shop_items WHERE id = ? AND deleted = 0').get(itemId).count, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM economy_purchase_history WHERE item_id = ?').get(itemId).count, 1);
});

test('default Town Job and vehicle exception review products are visible, purchasable, and seeded once', async (t) => {
  const store = makeTempDatabase(t);
  const ids = [
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
  ];
  const items = store.db.prepare('SELECT * FROM economy_shop_items WHERE id IN (?, ?) ORDER BY id').all(...ids);
  assert.equal(items.length, 2);
  assert.equal(items[0].name, 'Town Job Pay Review');
  assert.match(items[0].description, /one staff review/i);
  assert.equal(items[1].name, 'Vehicle Restriction Appeal');
  assert.match(items[1].description, /one staff review/i);

  const account = getWallet(store.db, 'catalog-player');
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 2000 WHERE user_id = ?').run(account.user_id);
  const env = createPanelEnvironment(store.db);
  const listing = await handleEconomyCommand(env.interaction('shop', {}, account.user_id), { db: store.db });
  assert.match(panelText(listing), /Town Job Pay Review/);
  assert.match(panelText(listing), /Vehicle Restriction Appeal/);
  const buyId = panelButtons(listing)
    .find((button) => button.data.custom_id === `gv:economy:shop:buy:${ids[0]}`).data.custom_id;
  let purchasePrompt;
  await handleButton({
    customId: buyId,
    user: { id: account.user_id },
    reply: async (payload) => { purchasePrompt = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(purchasePrompt), /\*\*Price:\*\* \$500/);
  assert.deepEqual(panelButtons(purchasePrompt).map((button) => button.data.label), ['Confirm Purchase', 'Cancel']);
  assert.equal(getWallet(store.db, account.user_id).wallet_balance, 2000);
  assert.equal(store.db.prepare('SELECT stock FROM economy_shop_items WHERE id = ?').get(ids[0]).stock, 100);
  let duplicatePrompt;
  await handleButton({
    customId: buyId,
    user: { id: account.user_id },
    reply: async (payload) => { duplicatePrompt = payload; return payload; },
  }, { db: store.db });
  assert.match(duplicatePrompt.content, /pending confirmation/);
  const cancelId = panelButtons(purchasePrompt)[1].data.custom_id;
  let cancelled;
  await handleButton({
    customId: cancelId,
    user: { id: account.user_id },
    update: async (payload) => { cancelled = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(cancelled), /cancelled/i);
  assert.equal(getWallet(store.db, account.user_id).wallet_balance, 2000);

  const commandPurchase = await handleEconomyCommand(env.interaction('purchase', {
    getString: () => ids[0],
    getInteger: () => 1,
  }, account.user_id), { db: store.db });
  assert.deepEqual(panelButtons(commandPurchase).map((button) => button.data.label), ['Confirm Purchase', 'Cancel']);
  assert.equal(getWallet(store.db, account.user_id).wallet_balance, 2000);
  await handleButton({
    customId: panelButtons(commandPurchase)[1].data.custom_id,
    user: { id: account.user_id },
    update: async () => ({}),
  }, { db: store.db });

  let secondPrompt;
  await handleButton({ customId: buyId, user: { id: account.user_id }, reply: async (payload) => { secondPrompt = payload; return payload; } }, { db: store.db });
  let purchaseReply;
  const confirmId = panelButtons(secondPrompt)[0].data.custom_id;
  await handleButton({
    customId: confirmId,
    user: { id: account.user_id },
    update: async (payload) => { purchaseReply = payload; return payload; },
    followUp: async () => {},
  }, { db: store.db });
  assert.match(panelText(purchaseReply), /Purchase Complete/);
  assert.equal(store.db.prepare('SELECT quantity FROM economy_inventory WHERE user_id = ? AND item_id = ?').get(account.user_id, ids[0]).quantity, 1);
  assert.equal(getWallet(store.db, account.user_id).wallet_balance, 1500);

  const reopened = store.reopen();
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM economy_shop_items WHERE id IN (?, ?)').get(...ids).count, 2);
  assert.equal(reopened.prepare('SELECT stock FROM economy_shop_items WHERE id = ?').get(ids[0]).stock, 99);
});

test('purchase log staff actions contact buyers, credit wallets, and grant eligible roles', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const buyerId = 'economy-player';
  const account = getWallet(store.db, buyerId);
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 1000 WHERE user_id = ?').run(account.user_id);
  const itemId = createShopItem(store.db, { name: 'Role Bundle', price: 100, stock: 2 }, managerId);
  const purchase = purchaseShopItem(store.db, buyerId, itemId, 1, new Date().toISOString());
  const buyerMember = await env.guild.members.fetch(buyerId);
  let grantedRole;
  buyerMember.roles.add = async (role) => { grantedRole = role.id; };
  const role = { id: 'eligible-role', name: 'Supporter', position: 1, managed: false };
  const botMember = {
    permissions: { has: () => true },
    roles: { highest: { position: 10 } },
  };
  env.guild.roles = { fetch: async () => role };
  env.guild.members.me = botMember;
  env.client.users = {
    fetch: async () => ({
      send: async (payload) => { env.directMessage = payload; },
    }),
  };

  let contactModal;
  await handleEconomyButton({
    customId: `gv:economy:purchase:contact:${purchase.purchaseId}`,
    guild: env.guild,
    user: { id: managerId },
    showModal: async (modal) => { contactModal = modal; return modal; },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(contactModal.data.custom_id, `gv:economy:modal:purchase:contact:${purchase.purchaseId}`);
  let contactReply;
  await handleEconomyModal({
    customId: contactModal.data.custom_id,
    guild: env.guild,
    client: env.client,
    user: { id: managerId },
    fields: { getTextInputValue: () => 'Your order is ready.' },
    reply: async (payload) => { contactReply = payload; return payload; },
  }, { db: store.db });
  assert.match(env.directMessage.content, /Your order is ready/);
  assert.match(contactReply.content, /message was sent/);

  let moneyModal;
  await handleEconomyButton({
    customId: `gv:economy:purchase:money:${purchase.purchaseId}`,
    guild: env.guild,
    user: { id: managerId },
    showModal: async (modal) => { moneyModal = modal; return modal; },
    reply: async (payload) => payload,
  }, { db: store.db });
  await handleEconomyModal({
    customId: moneyModal.data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => ({ amount: '250', reason: 'Purchase compensation' })[key] },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(getWallet(store.db, buyerId).wallet_balance, 1150);

  let roleReply;
  await handleShopPurchaseRoleSelect({
    customId: `gv:economy:purchase:role:${purchase.purchaseId}`,
    guild: env.guild,
    user: { id: managerId },
    roles: { first: () => role },
    reply: async (payload) => { roleReply = payload; return payload; },
  }, { db: store.db });
  assert.equal(grantedRole, role.id);
  assert.match(roleReply.content, /Granted/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM staff_audit_logs WHERE action = 'economy_purchase_role_granted'").get().count, 1);
});

test('cash drops recover pending posts after restart, follow persisted intervals, and pay each player once', async (t) => {
  const store = makeTempDatabase(t);
  const channelIdForDrop = '1666064708795306156';
  setConfigValue(store.db, 'ECONOMY_CASH_DROP_CHANNEL_ID', channelIdForDrop);
  setConfigValue(store.db, 'ECONOMY_CASH_DROP_MAX_CLAIMS', 1);
  setConfigValue(store.db, 'ECONOMY_CASH_DROP_LIFETIME_MINUTES', 1440);
  const sends = [];
  const unavailableClient = { channels: { fetch: async () => ({ isTextBased: () => true, send: async () => { throw new Error('temporary outage'); } }) } };
  const start = new Date(Date.now() - 60_000);
  const failedPost = await processEconomyCashDrops(unavailableClient, store.db, start);
  assert.deepEqual({ posted: failedPost.posted, reason: failedPost.reason }, { posted: false, reason: 'post' });
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_cash_drops WHERE status = 'pending'").get().count, 1);

  const reopened = store.reopen();
  const updatedDrops = [];
  const workingClient = {
    channels: {
      fetch: async (id) => ({
        id,
        isTextBased: () => true,
        send: async (payload) => {
          sends.push(payload);
          return { id: `drop-message-${sends.length}` };
        },
        messages: { fetch: async () => ({ edit: async (payload) => { updatedDrops.push(payload); return payload; } }) },
      }),
    },
  };
  const recovered = await processEconomyCashDrops(workingClient, reopened, new Date(start.getTime() + 60_000));
  assert.equal(recovered.posted, true);
  assert.equal(sends.length, 1);
  const firstDrop = reopened.prepare('SELECT * FROM economy_cash_drops WHERE drop_id = ?').get(recovered.dropId);
  assert.equal(firstDrop.status, 'open');
  assert.equal(firstDrop.message_id, 'drop-message-1');
  assert.notEqual(sends[0].embeds[0].data.color, config.EMBED_COLORS.error);
  assert.equal(sends[0].components[0].components[0].data.disabled, false);

  let claimReply;
  await handleButton({
    customId: `gv:economy:drop:claim:${recovered.dropId}`,
    user: { id: 'cash-player' },
    message: { edit: async () => ({}) },
    client: workingClient,
    reply: async (payload) => { claimReply = payload; return payload; },
  }, { db: reopened });
  assert.match(claimReply.content, /Cash drop claimed/);
  const claimed = reopened.prepare('SELECT * FROM economy_cash_drops WHERE drop_id = ?').get(recovered.dropId);
  assert.equal(claimed.status, 'claimed');
  assert.equal(claimed.claimed_by, 'cash-player');
  assert.ok(claimed.claimed_at);
  assert.equal(updatedDrops[0].embeds[0].data.color, config.EMBED_COLORS.error);
  assert.match(updatedDrops[0].embeds[0].data.description, /<@cash-player>/);
  assert.equal(updatedDrops[0].components[0].components[0].data.label, 'Claimed');
  assert.equal(updatedDrops[0].components[0].components[0].data.disabled, true);
  assert.equal(claimEconomyCashDrop(reopened, recovered.dropId, 'cash-player', new Date(start.getTime() + 3 * 60_000)).reason, 'closed');
  assert.equal(claimEconomyCashDrop(reopened, recovered.dropId, 'another-player', new Date(start.getTime() + 3 * 60_000)).reason, 'closed');
  assert.equal(reopened.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'cash_drop'").get().count, 1);

  reopened.prepare('UPDATE economy_cash_drops SET claimed_message_updated_at = NULL WHERE drop_id = ?').run(recovered.dropId);
  const restarted = store.reopen();
  await processEconomyCashDrops(workingClient, restarted, new Date(start.getTime() + 4 * 60_000));
  assert.ok(restarted.prepare('SELECT claimed_message_updated_at FROM economy_cash_drops WHERE drop_id = ?').get(recovered.dropId).claimed_message_updated_at);

  const notDue = await processEconomyCashDrops(workingClient, restarted, new Date(start.getTime() + 14 * 60_000));
  assert.equal(notDue.reason, 'not-due');
  const stillWaiting = await processEconomyCashDrops(workingClient, restarted, new Date(start.getTime() + 15 * 60_000));
  assert.equal(stillWaiting.reason, 'not-due');
  const nextDrop = await processEconomyCashDrops(workingClient, restarted, new Date(start.getTime() + 16 * 60_000));
  assert.equal(nextDrop.posted, true);
  assert.equal(sends.length, 2);
});

test('Discord shop, bank, inventory, and transaction controls reach their persisted handlers', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const itemId = createShopItem(store.db, { name: 'GV Hoodie', description: 'Community merch', price: 75, stock: 2, imageUrl: 'https://example.com/hoodie.png' }, managerId);
  const account = getWallet(store.db, 'economy-player');
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 300 WHERE user_id = ?').run(account.user_id);

  const shop = await handleEconomyCommand(env.interaction('shop', {}, 'economy-player'), { db: store.db });
  assert.equal(shop.ephemeral, true);
  assert.match(panelText(shop), /GV Hoodie/);
  assert.doesNotMatch(panelText(shop), new RegExp(itemId));
  const buyId = panelButtons(shop).find((button) => button.data.custom_id === `gv:economy:shop:buy:${itemId}`).data.custom_id;
  assert.equal(buyId, `gv:economy:shop:buy:${itemId}`);
  let prompt;
  await handleButton({ customId: buyId, id: 'shop-buy-1', user: { id: 'economy-player' }, reply: async (payload) => { prompt = payload; return payload; } }, { db: store.db });
  assert.match(panelText(prompt), /Community merch/);
  assert.match(panelText(prompt), /\*\*Price:\*\* \$75/);
  assert.match(JSON.stringify(prompt), /https:\/\/example\.com\/hoodie\.png/);
  assert.deepEqual(panelButtons(prompt).map((button) => button.data.label), ['Confirm Purchase', 'Cancel']);
  assert.equal(getWallet(store.db, 'economy-player').wallet_balance, 300);
  let cancelled;
  await handleButton({ customId: panelButtons(prompt)[1].data.custom_id, user: { id: 'economy-player' }, update: async (payload) => { cancelled = payload; return payload; } }, { db: store.db });
  assert.match(panelText(cancelled), /cancelled/i);
  assert.equal(getWallet(store.db, 'economy-player').wallet_balance, 300);
  let secondPrompt;
  await handleButton({ customId: buyId, id: 'shop-buy-2', user: { id: 'economy-player' }, reply: async (payload) => { secondPrompt = payload; return payload; } }, { db: store.db });
  let buyReply;
  const confirmId = panelButtons(secondPrompt)[0].data.custom_id;
  await handleButton({ customId: confirmId, id: 'shop-confirm-1', user: { id: 'economy-player' }, update: async (payload) => { buyReply = payload; return payload; }, followUp: async () => {} }, { db: store.db });
  assert.match(panelText(buyReply), /Purchase Complete/);
  assert.equal(getWallet(store.db, 'economy-player').wallet_balance, 225);

  const inventory = await handleEconomyCommand(env.interaction('inventory', {}, 'economy-player'), { db: store.db });
  assert.match(inventory.embeds[0].data.description, /GV Hoodie/);
  const history = await handleEconomyCommand(env.interaction('history', {}, 'economy-player'), { db: store.db });
  assert.match(history.embeds[0].data.description, /GV Hoodie/);
  const transactions = await handleEconomyCommand(env.interaction('transactions', { getUser: () => null }, 'economy-player'), { db: store.db });
  assert.match(transactions.embeds[0].data.description, /shop purchase/);

  let bankReply;
  await handleButton({ customId: 'gv:economy:bank', user: { id: 'economy-player' }, reply: async (payload) => { bankReply = payload; return payload; } }, { db: store.db });
  assert.deepEqual(panelButtons(bankReply).map((button) => button.data.label), ['Deposit Funds', 'Withdraw Funds']);
  let shownModal;
  await handleButton({ customId: 'gv:economy:bank:deposit', showModal: async (modal) => { shownModal = modal; } }, { db: store.db });
  assert.equal(shownModal.data.custom_id, 'gv:economy:modal:bank:deposit');
  let modalReply;
  await handleEconomyModal({
    customId: shownModal.data.custom_id,
    user: { id: 'economy-player' },
    fields: { getTextInputValue: () => '100' },
    reply: async (payload) => { modalReply = payload; return payload; },
  }, { db: store.db });
  assert.match(modalReply.content, /Deposited \$100/);
  assert.equal(getWallet(store.db, 'economy-player').bank_balance, 100);
  const invalidDeposit = await handleEconomyCommand(env.interaction('deposit', {
    getInteger: () => 10000,
    getString: () => null,
  }, 'economy-player'), { db: store.db });
  assert.match(invalidDeposit.content, /not have enough wallet cash/);
});

test('player transfers require a private confirmation and notify the recipient once', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const senderId = '1556064708795306151';
  const recipientId = '1556064708795306152';
  const sender = getWallet(store.db, senderId);
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 200 WHERE user_id = ?').run(sender.user_id);

  assert.throws(() => createTransferConfirmation(store.db, {
    senderId,
    recipientId: senderId,
    amount: 10,
    creationKey: 'self-transfer',
  }), /yourself/);
  assert.throws(() => createTransferConfirmation(store.db, {
    senderId,
    recipientId,
    amount: 201,
    creationKey: 'insufficient-transfer',
  }), /enough wallet cash/);

  const cancelledPrompt = await handleEconomyCommand(env.interaction('transfer', {
    getUser: () => ({ id: recipientId }),
    getInteger: () => 40,
    getString: () => 'Thanks',
  }, senderId), { db: store.db });
  assert.equal(cancelledPrompt.ephemeral, true);
  assert.match(cancelledPrompt.embeds[0].data.title, /Confirm Player Transfer/);
  assert.equal(getWallet(store.db, senderId).wallet_balance, 200);
  const cancelledId = cancelledPrompt.components[0].components[1].data.custom_id;
  let cancelled;
  await handleButton({
    customId: cancelledId,
    user: { id: senderId },
    update: async (payload) => { cancelled = payload; return payload; },
  }, { db: store.db });
  assert.match(cancelled.content, /cancelled/i);
  assert.equal(getWallet(store.db, senderId).wallet_balance, 200);

  const prompt = await handleEconomyCommand(env.interaction('transfer', {
    getUser: () => ({ id: recipientId }),
    getInteger: () => 50,
    getString: () => 'Ride share',
  }, senderId), { db: store.db });
  const confirmationId = prompt.components[0].components[0].data.custom_id;
  let denied;
  await handleButton({
    customId: confirmationId,
    user: { id: recipientId },
    reply: async (payload) => { denied = payload; return payload; },
  }, { db: store.db });
  assert.match(denied.content, /belongs to another player/);

  const notifications = [];
  let completed;
  await handleButton({
    customId: confirmationId,
    user: { id: senderId },
    client: { users: { fetch: async (id) => ({
      id,
      send: async (payload) => { notifications.push(payload); },
    }) } },
    update: async (payload) => { completed = payload; return payload; },
    followUp: async (payload) => payload,
  }, { db: store.db });
  assert.match(completed.content, /Transferred \*\*\$50\*\*/);
  assert.equal(getWallet(store.db, senderId).wallet_balance, 150);
  assert.equal(getWallet(store.db, recipientId).wallet_balance, 50);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].content, /received \*\*\$50\*\*/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type IN ('player_transfer', 'player_transfer_received')").get().count, 2);

  let repeated;
  await handleButton({
    customId: confirmationId,
    user: { id: senderId },
    reply: async (payload) => { repeated = payload; return payload; },
  }, { db: store.db });
  assert.match(repeated.content, /no longer pending/);
  assert.equal(getWallet(store.db, senderId).wallet_balance, 150);
  assert.equal(notifications.length, 1);

  let recipientModal;
  await handleTransferUserSelect({
    customId: 'gv:economy:transfer:recipient',
    values: [recipientId],
    user: { id: senderId },
    showModal: async (modal) => { recipientModal = modal; return modal; },
  });
  assert.equal(recipientModal.data.custom_id, `gv:economy:modal:transfer:${recipientId}`);
  let modalPrompt;
  await handleEconomyModal({
    customId: recipientModal.data.custom_id,
    id: 'panel-transfer-modal',
    user: { id: senderId },
    fields: { getTextInputValue: (key) => key === 'amount' ? '10' : 'Panel payment' },
    reply: async (payload) => { modalPrompt = payload; return payload; },
  }, { db: store.db });
  assert.match(modalPrompt.embeds[0].data.description, /\$10/);
  const panelConfirmation = store.db.prepare('SELECT * FROM economy_transfer_confirmations WHERE creation_key = ?')
    .get('panel-transfer-modal');
  assert.equal(panelConfirmation.recipient_id, recipientId);
  assert.equal(panelConfirmation.status, 'pending');
  assert.equal(getWallet(store.db, senderId).wallet_balance, 150);
  let panelCancelled;
  await handleButton({
    customId: modalPrompt.components[0].components[1].data.custom_id,
    user: { id: senderId },
    update: async (payload) => { panelCancelled = payload; return payload; },
  }, { db: store.db });
  assert.match(panelCancelled.content, /cancelled/i);

  const expired = createTransferConfirmation(store.db, {
    senderId,
    recipientId,
    amount: 10,
    creationKey: 'expired-transfer',
    now: new Date('2000-01-01T00:00:00.000Z'),
  });
  store.db.prepare('UPDATE economy_transfer_confirmations SET expires_at = ? WHERE confirmation_id = ?')
    .run('1999-12-31T23:59:59.000Z', expired.confirmation_id);
  let expiredReply;
  await handleButton({
    customId: `gv:economy:transfer:confirm:${expired.confirmation_id}`,
    user: { id: senderId },
    update: async (payload) => { expiredReply = payload; return payload; },
  }, { db: store.db });
  assert.match(expiredReply.content, /expired/i);
  assert.equal(store.db.prepare('SELECT status FROM economy_transfer_confirmations WHERE confirmation_id = ?').get(expired.confirmation_id).status, 'expired');
  assert.equal(getWallet(store.db, senderId).wallet_balance, 150);
});

test('economy purchase slash command resolves product names and only charges after confirmation', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const itemId = createShopItem(store.db, { name: 'Greenville Tow Truck Job', description: 'Request a job review.', price: 80, stock: 3 }, managerId);
  const account = getWallet(store.db, 'slash-shop-player');
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 200 WHERE user_id = ?').run(account.user_id);
  const started = await handleEconomyCommand(env.interaction('purchase', {
    getString: (name) => name === 'product' ? 'Greenville Tow Truck Job' : null,
    getInteger: () => 1,
  }, account.user_id), { db: store.db });
  assert.match(panelText(started), /Confirm Purchase/);
  assert.equal(getWallet(store.db, account.user_id).wallet_balance, 200);
  assert.equal(store.db.prepare('SELECT stock FROM economy_shop_items WHERE id = ?').get(itemId).stock, 3);

  const confirmationId = panelButtons(started)[0].data.custom_id;
  let confirmed;
  await handleButton({
    customId: confirmationId,
    user: { id: account.user_id },
    interaction: { id: 'slash-confirm-1' },
    id: 'slash-confirm-1',
    update: async (payload) => { confirmed = payload; return payload; },
    followUp: async () => {},
  }, { db: store.db });
  assert.match(panelText(confirmed), /\$80/);
  assert.equal(getWallet(store.db, account.user_id).wallet_balance, 120);
  assert.equal(store.db.prepare('SELECT stock FROM economy_shop_items WHERE id = ?').get(itemId).stock, 2);
});

test('economy leaderboard ranks combined wallet and bank wealth and is available from Discord', async (t) => {
  const store = makeTempDatabase(t);
  for (const [userId, wallet, bank] of [['wallet-rich', 900, 0], ['bank-rich', 100, 2500]]) {
    getWallet(store.db, userId);
    store.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ? WHERE user_id = ?').run(wallet, bank, userId);
  }
  const rows = getEconomyLeaderboard(store.db);
  assert.equal(rows[0].user_id, 'bank-rich');
  assert.equal(getEconomyLeaderboard(store.db, 10, 'wallet')[0].user_id, 'wallet-rich');
  assert.equal(getEconomyLeaderboard(store.db, 10, 'bank')[0].user_id, 'bank-rich');
  store.db.prepare('UPDATE economy_accounts SET lifetime_earnings = ? WHERE user_id = ?').run(300, 'wallet-rich');
  store.db.prepare('UPDATE economy_accounts SET lifetime_earnings = ? WHERE user_id = ?').run(500, 'bank-rich');
  assert.equal(getEconomyLeaderboard(store.db, 10, 'earnings')[0].user_id, 'bank-rich');
  assert.throws(() => getEconomyLeaderboard(store.db, 10, 'invalid'), /Choose wealth, wallet, bank, or earnings/);
  const env = createPanelEnvironment(store.db);
  const leaderboard = await handleEconomyCommand(env.interaction('leaderboard', {}, 'economy-player'), { db: store.db });
  assert.match(leaderboard.embeds[0].data.description, /<@bank-rich>.*Total \$2,600/);
  const walletLeaderboard = await handleEconomyCommand(env.interaction('leaderboard', { getString: () => 'wallet' }, 'economy-player'), { db: store.db });
  assert.match(walletLeaderboard.embeds[0].data.title, /Wallet balance/);
  assert.match(walletLeaderboard.embeds[0].data.description, /<@wallet-rich>.*Wallet balance \$900/);
});

test('public Economy Leaderboard panel is paginated, formatted, and updates in place', async (t) => {
  const store = makeTempDatabase(t);
  for (let index = 0; index < 12; index += 1) {
    const userId = `economy-board-${String(index).padStart(2, '0')}`;
    getWallet(store.db, userId);
    store.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ? WHERE user_id = ?')
      .run(1200 - index * 10, index * 5, userId);
  }
  const firstPage = economyPublicLeaderboardPayload(store.db);
  assert.equal(firstPage.flags, MessageFlags.IsComponentsV2);
  const firstContainer = firstPage.components[0].toJSON();
  const firstTexts = firstContainer.components.filter((component) => component.type === 10).map((component) => component.content);
  assert.match(firstTexts[0], /ECONOMY LEADERBOARD/);
  assert.match(firstTexts.at(-1), /🥇 \*\*#1\*\* <@economy-board-00>/);
  assert.ok(firstContainer.components.filter((component) => component.type === 14).length >= 2);
  const arrows = firstContainer.components.at(-1).components;
  assert.match(arrows[0].custom_id, /page:-1/);
  assert.match(arrows[2].custom_id, /page:1/);

  let updated;
  const result = await handleEconomyButton({
    customId: 'gv:economy:public_leaderboard:page:1',
    update: async (payload) => { updated = payload; return payload; },
  }, { db: store.db });
  assert.equal(result, updated);
  const secondTexts = updated.components[0].toJSON().components
    .filter((component) => component.type === 10).map((component) => component.content);
  assert.match(secondTexts.at(-1), /#11.*<@economy-board-10>/);
});

test('only management can post or refresh the public Economy Leaderboard', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const first = await handleEconomyCommand(env.interaction('leaderboard-panel', {
    getChannel: () => null,
  }), { db: store.db });
  assert.match(first.content, /posted in/);
  assert.equal(first.ephemeral, true);
  assert.equal(env.posts.length, 1);
  assert.equal(env.posts[0].flags, MessageFlags.IsComponentsV2);
  assert.equal(env.posts[0].components.length, 1);

  const refreshed = await handleEconomyCommand(env.interaction('leaderboard-panel', {
    getChannel: () => null,
  }), { db: store.db });
  assert.match(refreshed.content, /refreshed in/);
  assert.equal(env.posts.length, 1);
  assert.equal(env.edits.length, 1);

  const denied = env.interaction('leaderboard-panel', {
    getChannel: () => null,
  }, 'economy-player');
  await handleEconomyCommand(denied, { db: store.db });
  assert.match(denied.lastReply.content, /configured Economy Management role/i);
  assert.equal(env.posts.length, 1);
  assert.equal(env.edits.length, 1);
});

test('public Economy Leaderboard adds its compact review meter and honors outside button placement', (t) => {
  const store = makeTempDatabase(t);
  const now = new Date().toISOString();
  store.db.prepare(`
    INSERT INTO panel_review_settings
      (guild_id, panel_key, enabled, button_label, button_emoji, updated_at)
    VALUES (?, 'economy_leaderboard', 1, 'Rate', '<a:gvfire:12345678901234567>', ?)
  `).run(config.SERVER_ID, now);
  store.db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, button_position, updated_by, updated_at)
    VALUES ('economy_leaderboard', 'outside', 'review-test', ?)
  `).run(now);

  const payload = economyPublicLeaderboardPayload(store.db);
  const container = payload.components[0].toJSON();
  assert.match(JSON.stringify(container), /Rating: ☆☆☆☆☆/);
  assert.equal(payload.components.length, 2);
  const review = payload.components[1].components[0].toJSON();
  assert.equal(review.custom_id, 'gv:panel_review:vote:permanent:economy_leaderboard');
  assert.equal(review.emoji.id, '12345678901234567');
});

test('economy game slash commands and decision buttons connect to persistent game state', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const playerId = 'economy-player';
  const account = getWallet(store.db, playerId);
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 2000 WHERE user_id = ?').run(account.user_id);

  const coin = await handleEconomyCommand(env.interaction('coinflip', {
    getInteger: () => 100,
    getString: () => 'heads',
  }, playerId), { db: store.db });
  assert.match(panelText(coin), /Coin Flip/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_games WHERE game_type = 'coinflip' AND status IN ('won', 'lost')").get().count, 1);

  const roulette = await handleEconomyCommand(env.interaction('roulette', {
    getInteger: () => 100,
    getString: () => 'red',
  }, playerId), { db: store.db });
  assert.match(panelText(roulette), /Roulette/);

  const blackjack = await handleEconomyCommand(env.interaction('blackjack', { getInteger: () => 100 }, playerId), { db: store.db });
  assert.match(panelText(blackjack), /Blackjack/);
  assert.equal(blackjack.ephemeral, true);
  assert.equal(blackjack.components.length, 1);
  if (panelButtons(blackjack).some((button) => button.data.custom_id.endsWith(':stand'))) {
    const standId = panelButtons(blackjack).find((button) => button.data.custom_id.endsWith(':stand')).data.custom_id;
    let denied;
    await handleButton({ customId: standId, user: { id: 'another-player' }, reply: async (payload) => { denied = payload; return payload; } }, { db: store.db });
    assert.match(denied.content, /Only the player who started/);
    let settled;
    await handleButton({ customId: standId, user: { id: playerId }, update: async (payload) => { settled = payload; return payload; } }, { db: store.db });
    assert.equal(settled.components.length, 1);
    assert.equal(panelButtons(settled)[0].data.label, 'Share Result');
    const shareId = panelButtons(settled)[0].data.custom_id;
    const publicMessages = [];
    const publicChannel = { id: channelId, isTextBased: () => true, send: async (payload) => { publicMessages.push(payload); return { id: 'public-game-result' }; } };
    let deniedShare;
    await handleButton({ customId: shareId, user: { id: 'another-player' }, channel: publicChannel, reply: async (payload) => { deniedShare = payload; return payload; } }, { db: store.db });
    assert.match(deniedShare.content, /Only the player who completed/);
    assert.equal(publicMessages.length, 0);
    setConfigValue(store.db, 'ECONOMY_VICTORY_CHANNEL_ID', channelId);
    savePanelTemplate(store.db, 'economy_game_result',
      '🏆 {{game_name}} Update',
      '<@{{player_id}}> {{result}}\nWager {{wager}} • payout {{payout}}');
    let shared;
    await handleButton({
      customId: shareId,
      user: { id: playerId },
      channel: publicChannel,
      channelId,
      client: { channels: { fetch: async () => publicChannel } },
      deferUpdate: async () => {},
      followUp: async (payload) => { shared = payload; return payload; },
    }, { db: store.db });
    assert.match(shared.content, /shared in <#.*>/);
    assert.equal(publicMessages.length, 1);
    assert.equal(publicMessages[0].flags, MessageFlags.IsComponentsV2);
    assert.equal('embeds' in publicMessages[0], false);
    assert.deepEqual(publicMessages[0].allowedMentions, { parse: [] });
    const publicPanel = publicMessages[0].components[0].toJSON();
    assert.equal(publicPanel.type, 17);
    assert.ok(publicPanel.components.some((component) => component.type === 14 && component.divider));
    const publicPanelText = publicPanel.components.filter((component) => component.type === 10)
      .map((component) => component.content).join('\n');
    assert.match(publicPanelText, /Blackjack Update/);
    assert.match(publicPanelText, /BIG WIN|ROUND LOST|PUSH/);
    assert.match(publicPanelText, /payout \$[\d,]+/);
    const playAgainRow = publicPanel.components.find((component) => component.type === 1);
    assert.equal(playAgainRow.components[0].label, 'Play Again');
    const publicationId = shareId.split(':').at(-1);
    const publication = store.db.prepare('SELECT * FROM economy_game_publications WHERE publication_id = ?').get(publicationId);
    const outcomeColor = publication.payout > publication.wager
      ? config.EMBED_COLORS.active
      : publication.payout < publication.wager ? config.EMBED_COLORS.error : config.EMBED_COLORS.info;
    assert.equal(publicPanel.accent_color, outcomeColor);
    assert.equal(publication.status, 'published');

    store.db.prepare(`
      INSERT INTO panel_editor_configs (panel_key, color_hex, updated_by, updated_at)
      VALUES ('economy_game_result', '#123456', 'manager', ?)
      ON CONFLICT(panel_key) DO UPDATE SET color_hex = excluded.color_hex
    `).run(new Date().toISOString());
    const customPublicationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const now = new Date();
    store.db.prepare(`
      INSERT INTO economy_game_publications (
        publication_id, user_id, game_type, result_text, wager, payout, created_at, expires_at
      ) VALUES (?, ?, 'coinflip', 'won a coin flip.', 100, 200, ?, ?)
    `).run(customPublicationId, playerId, now.toISOString(), new Date(now.getTime() + 60_000).toISOString());
    await handleEconomyButton({
      customId: `gv:economy:share:${customPublicationId}`,
      user: { id: playerId },
      channel: publicChannel,
      channelId,
      client: { channels: { fetch: async () => publicChannel } },
      deferUpdate: async () => {},
      followUp: async () => {},
      reply: async (payload) => payload,
    }, { db: store.db });
    assert.equal(publicMessages[1].components[0].toJSON().accent_color, config.EMBED_COLORS.active);
  }

  setConfigValue(store.db, 'ECONOMY_GAME_MAX_BET', 12000);
  savePanelTemplate(store.db, 'economy_games',
    '🎮 Custom Arcade',
    'Custom wager display: {{max_bet}}');
  let gameMenu;
  await handleButton({ customId: 'gv:economy:games', user: { id: playerId }, reply: async (payload) => { gameMenu = payload; return payload; } }, { db: store.db });
  assert.equal(gameMenu.ephemeral, true);
  assert.match(panelText(gameMenu), /Custom Arcade/);
  assert.match(panelText(gameMenu), /\$12,000/);
  const gameButtons = panelButtons(gameMenu);
  assert.deepEqual(gameButtons.map((button) => button.data.label), [
    'Blackjack', 'Coin Flip', 'Roulette', 'Chicken Road', 'Dice Duel',
    'Scratch Card', 'Lucky Slots', 'Mines', 'Risk Roll', 'Lucky Draw', 'Connect Four',
  ]);
  assert.ok(gameButtons.every((button) => button.data.custom_id.startsWith('gv:economy:')));
  let minesWagerModal;
  await handleButton({
    customId: gameButtons.find((button) => button.data.label === 'Mines').data.custom_id,
    showModal: async (modal) => { minesWagerModal = modal; return modal; },
  }, { db: store.db });
  assert.equal(minesWagerModal.data.custom_id, 'gv:economy:modal:game:mines');
  let wagerModal;
  await handleEconomyGameSelect({
    customId: 'gv:economy:games:select',
    values: ['dice'],
    showModal: async (modal) => { wagerModal = modal; return modal; },
  }, { db: store.db });
  assert.equal(wagerModal.data.custom_id, 'gv:economy:modal:game:dice');
  let connectFourModal;
  await handleEconomyGameSelect({
    customId: 'gv:economy:games:select',
    values: ['connect_four'],
    showModal: async (modal) => { connectFourModal = modal; return modal; },
  }, { db: store.db });
  assert.equal(connectFourModal.data.custom_id, 'gv:economy:modal:connect_four:setup');

  let modal;
  await handleButton({ customId: 'gv:economy:chicken', showModal: async (value) => { modal = value; } }, { db: store.db });
  assert.equal(modal.data.custom_id, 'gv:economy:modal:game:chicken');
  let chickenStart;
  await handleEconomyModal({
    customId: modal.data.custom_id,
    user: { id: playerId },
    fields: { getTextInputValue: (key) => key === 'bet' ? '100' : '' },
    reply: async (payload) => { chickenStart = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(chickenStart), /Chicken Road/);
  assert.equal(chickenStart.components.length, 1);
  const stepId = panelButtons(chickenStart).find((button) => button.data.custom_id.endsWith(':step')).data.custom_id;
  let chickenProgress;
  await handleButton({ customId: stepId, user: { id: playerId }, update: async (payload) => { chickenProgress = payload; return payload; } }, { db: store.db });
  assert.match(panelText(chickenProgress), /Chicken Road/);
  if (panelButtons(chickenProgress).some((button) => button.data.custom_id.endsWith(':cashout'))) {
    let cashedOut;
    await handleButton({ customId: panelButtons(chickenProgress).find((button) => button.data.custom_id.endsWith(':cashout')).data.custom_id, user: { id: playerId }, update: async (payload) => { cashedOut = payload; return payload; } }, { db: store.db });
    assert.equal(panelButtons(cashedOut)[0].data.label, 'Share Result');
  } else {
    assert.equal(panelButtons(chickenProgress)[0].data.label, 'Share Result');
  }

  let minesModal;
  await handleEconomyGameSelect({
    customId: 'gv:economy:games:select',
    values: ['mines'],
    showModal: async (value) => { minesModal = value; return value; },
  }, { db: store.db });
  assert.equal(minesModal.data.custom_id, 'gv:economy:modal:game:mines');
  let minesStart;
  await handleEconomyModal({
    customId: minesModal.data.custom_id,
    user: { id: playerId },
    fields: { getTextInputValue: (key) => ({ bet: '100', 'mine-count': '3' })[key] },
    reply: async (payload) => { minesStart = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(minesStart), /Mines/);
  assert.equal(minesStart.flags, MessageFlags.IsComponentsV2);
  const minesRows = panelActionRows(minesStart);
  assert.equal(minesRows.length, 5);
  assert.equal(minesRows.slice(0, 4).every((row) => row.components.length === 4), true);
  const gameId = minesRows[0].components[0].data.custom_id.split(':')[4];
  const gameState = JSON.parse(store.db.prepare('SELECT state_json FROM economy_games WHERE game_id = ?').get(gameId).state_json);
  const safeCell = Array.from({ length: 16 }, (_, index) => index).find((cell) => !gameState.mines.includes(cell));
  let minesProgress;
  await handleButton({
    customId: `gv:economy:game:mines:${gameId}:reveal:${safeCell}`,
    user: { id: playerId },
    update: async (payload) => { minesProgress = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(minesProgress), /Mines/);
  assert.match(panelText(minesProgress), /Safe tiles:\*\* 1/);
  let minesCashout;
  await handleButton({
    customId: panelActionRows(minesProgress)[4].components[0].data.custom_id,
    user: { id: playerId },
    update: async (payload) => { minesCashout = payload; return payload; },
  }, { db: store.db });
  assert.equal(panelButtons(minesCashout)[0].data.label, 'Share Result');
  let riskModal;
  await handleEconomyGameSelect({
    customId: 'gv:economy:games:select',
    values: ['risk_roll'],
    showModal: async (value) => { riskModal = value; return value; },
  }, { db: store.db });
  assert.equal(riskModal.data.custom_id, 'gv:economy:modal:game:risk_roll');
  let riskResult;
  await handleEconomyModal({
    customId: riskModal.data.custom_id,
    user: { id: playerId },
    fields: { getTextInputValue: (key) => ({ bet: '50', choice: 'steady' })[key] },
    reply: async (payload) => { riskResult = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(riskResult), /Risk Roll/);

  let luckyDrawModal;
  await handleEconomyGameSelect({
    customId: 'gv:economy:games:select',
    values: ['lucky_draw'],
    showModal: async (value) => { luckyDrawModal = value; return value; },
  }, { db: store.db });
  assert.equal(luckyDrawModal.data.custom_id, 'gv:economy:modal:game:lucky_draw');
  let luckyDrawStart;
  await handleEconomyModal({
    customId: luckyDrawModal.data.custom_id,
    user: { id: playerId },
    fields: { getTextInputValue: () => '50' },
    reply: async (payload) => { luckyDrawStart = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(luckyDrawStart), /Lucky Draw/);
  const luckyRows = panelActionRows(luckyDrawStart);
  assert.equal(luckyRows.length, 3);
  assert.equal(luckyRows[0].components.length, 3);
  const luckyGameId = luckyRows[0].components[0].data.custom_id.split(':')[4];
  const luckyState = JSON.parse(store.db.prepare('SELECT state_json FROM economy_games WHERE game_id = ?').get(luckyGameId).state_json);
  const safeToken = Array.from({ length: 6 }, (_, index) => index).find((cell) => cell !== luckyState.hazardCell);
  let luckyProgress;
  await handleButton({
    customId: `gv:economy:game:lucky_draw:${luckyGameId}:reveal:${safeToken}`,
    user: { id: playerId },
    update: async (payload) => { luckyProgress = payload; return payload; },
  }, { db: store.db });
  assert.match(panelText(luckyProgress), /Safe picks:\*\* 1 \/ 5/);
  let luckyCashout;
  await handleButton({
    customId: panelActionRows(luckyProgress)[2].components[0].data.custom_id,
    user: { id: playerId },
    update: async (payload) => { luckyCashout = payload; return payload; },
  }, { db: store.db });
  assert.ok(panelButtons(luckyCashout).some((button) => button.data.label === 'Share Result'));
});

test('management dashboard exposes economy controls and persists settings, adjustments, and audit history', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const economyRoleId = '1666064708795306198';
  setConfigValue(store.db, 'ECONOMY_MANAGEMENT_ROLE_ID', economyRoleId);
  let deniedDashboard;
  await handleEconomyManagementButton({
    customId: 'mgmt:economy',
    guild: env.guild,
    user: { id: managerId },
    update: async () => { throw new Error('Unauthorized member reached Economy controls.'); },
    reply: async (payload) => { deniedDashboard = payload; return payload; },
  }, { db: store.db });
  assert.match(deniedDashboard.content, /configured Economy Management role/i);

  const configuredRole = await handleEconomyCommand(env.interaction('access-role', {
    getRole: () => ({ id: economyRoleId }),
  }), { db: store.db });
  assert.match(configuredRole.content, /restricted to/);
  const manager = await env.guild.members.fetch(managerId);
  manager.roles.cache.set(economyRoleId, { id: economyRoleId, name: 'Economy' });

  const resetTargetId = 'balance-reset-target';
  const resetTarget = getWallet(store.db, resetTargetId);
  store.db.prepare(`
    UPDATE economy_accounts
    SET wallet_balance = 1234, bank_balance = 5678, lifetime_earnings = 9876, total_spent = 4321
    WHERE user_id = ?
  `).run(resetTarget.user_id);
  let resetPrompt;
  await handleEconomyUserSelect({
    customId: 'gv:economy:staff:reset-person-select',
    values: [resetTargetId],
    guild: env.guild,
    user: { id: managerId },
    update: async (payload) => { resetPrompt = payload; return payload; },
  }, { db: store.db });
  const confirmResetId = resetPrompt.components[0].components[0].data.custom_id;
  assert.match(resetPrompt.embeds[0].data.description, /Current wallet/);
  let resetReply;
  let resetAcknowledged = false;
  const resetInteraction = {
    customId: confirmResetId,
    guild: env.guild,
    user: { id: managerId },
    deferred: false,
    deferUpdate: async () => { resetAcknowledged = true; resetInteraction.deferred = true; },
    editReply: async (payload) => { resetReply = payload; return payload; },
    update: async () => { throw new Error('Deferred reset interaction must edit the acknowledged reply.'); },
  };
  await handleEconomyManagementButton(resetInteraction, { db: store.db });
  const resetAccount = store.db.prepare(`
    SELECT wallet_balance, bank_balance, lifetime_earnings, total_spent
    FROM economy_accounts WHERE user_id = ?
  `).get(resetTargetId);
  assert.deepEqual(resetAccount, {
    wallet_balance: 0,
    bank_balance: 0,
    lifetime_earnings: 9876,
    total_spent: 4321,
  });
  assert.match(resetReply.content, /balances reset/);
  assert.equal(resetAcknowledged, true);

  let dashboard;
  let updatedDashboard = false;
  await handleEconomyManagementButton({
    customId: 'mgmt:economy',
    guild: env.guild,
    user: { id: managerId },
    update: async () => { updatedDashboard = true; },
    reply: async (payload) => { dashboard = payload; return payload; },
  }, { db: store.db });
  assert.match(dashboard.embeds[0].data.title, /Economy Management/);
  assert.equal(dashboard.ephemeral, true);
  assert.equal(updatedDashboard, false);
  assert.ok(dashboard.components.flatMap((row) => row.components).some((button) => button.data.custom_id === 'gv:economy:staff:balance'));

  let settingsModal;
  await handleEconomyManagementButton({
    customId: 'gv:economy:staff:settings',
    guild: env.guild,
    user: { id: managerId },
    showModal: async (modal) => { settingsModal = modal; },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(settingsModal.data.custom_id, 'gv:economy:modal:staff-settings');
  const settingsValues = { 'drop-amount': '400', 'drop-interval': '15', 'drop-claims': '8', 'panel-color': '#123ABC', 'shop-color': '#ABCDEF' };
  await handleEconomyModal({
    customId: settingsModal.data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => settingsValues[key] },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(getEconomySettings(store.db).cashDropAmount, 400);
  assert.equal(getEconomySettings(store.db).panelColor, 0x123abc);
  assert.equal(getEconomySettings(store.db).shopColor, 0xabcdef);

  let workModal;
  await handleEconomyManagementButton({
    customId: 'gv:economy:staff:work-rewards',
    guild: env.guild,
    user: { id: managerId },
    showModal: async (modal) => { workModal = modal; },
    reply: async (payload) => payload,
  }, { db: store.db });
  const workValues = { 'work-min': '60', 'work-max': '160', 'daily-amount': '300', 'daily-cooldown': '24' };
  await handleEconomyModal({
    customId: workModal.data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => workValues[key] },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(getEconomySettings(store.db).minimumReward, 60);
  assert.equal(getEconomySettings(store.db).dailyReward, 300);

  await handleEconomyManagementButton({
    customId: 'gv:economy:staff:products',
    guild: env.guild,
    user: { id: managerId },
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db: store.db });
  let addProductModal;
  await handleEconomyManagementButton({
    customId: 'gv:economy:staff:add-product',
    guild: env.guild,
    user: { id: managerId },
    showModal: async (modal) => { addProductModal = modal; },
    reply: async (payload) => payload,
  }, { db: store.db });
  const productValues = { name: 'GV Hoodie', price: '125', stock: '5', description: 'Community hoodie', category: 'Merch' };
  await handleEconomyModal({
    customId: addProductModal.data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => productValues[key] },
    reply: async (payload) => payload,
  }, { db: store.db });
  const createdItem = store.db.prepare('SELECT * FROM economy_shop_items WHERE name = ?').get('GV Hoodie');
  assert.ok(createdItem);

  let selectedProduct;
  await handleEconomyManagementSelect({
    customId: 'gv:economy:staff:product-select',
    values: [createdItem.id],
    guild: env.guild,
    user: { id: managerId },
    update: async (payload) => { selectedProduct = payload; return payload; },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(selectedProduct.embeds[0].data.description, /Community hoodie/);
  const imageId = selectedProduct.components[0].components[3].data.custom_id;
  let imageModal;
  await handleEconomyManagementButton({
    customId: imageId,
    guild: env.guild,
    user: { id: managerId },
    showModal: async (modal) => { imageModal = modal; },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(imageModal.data.custom_id, `gv:economy:modal:staff-product-image:${createdItem.id}`);
  const imageReply = await handleEconomyModal({
    customId: imageModal.data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: () => 'https://example.com/product.png' },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(imageReply.content, /Image saved/);
  assert.equal(store.db.prepare('SELECT image_url FROM economy_shop_items WHERE id = ?').get(createdItem.id).image_url, 'https://example.com/product.png');
  let editProductModal;
  await handleEconomyManagementButton({
    customId: selectedProduct.components[0].components[0].data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    showModal: async (modal) => { editProductModal = modal; },
    reply: async (payload) => payload,
  }, { db: store.db });
  const editedValues = { name: 'GV Hoodie v2', price: '150', stock: '4', description: 'Updated hoodie', category: 'Merchandise' };
  await handleEconomyModal({
    customId: editProductModal.data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => editedValues[key] },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(store.db.prepare('SELECT name FROM economy_shop_items WHERE id = ?').get(createdItem.id).name, 'GV Hoodie v2');
  const disableId = selectedProduct.components[0].components[1].data.custom_id;
  await handleEconomyManagementButton({
    customId: disableId,
    guild: env.guild,
    user: { id: managerId },
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(store.db.prepare('SELECT enabled FROM economy_shop_items WHERE id = ?').get(createdItem.id).enabled, 0);
  await handleEconomyManagementButton({
    customId: `gv:economy:staff:product:remove:${createdItem.id}`,
    guild: env.guild,
    user: { id: managerId },
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(store.db.prepare('SELECT deleted FROM economy_shop_items WHERE id = ?').get(createdItem.id).deleted, 1);

  const targetId = '1666064708795306158';
  let adjustment;
  await handleEconomyModal({
    customId: 'gv:economy:modal:staff-balance',
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => ({ 'user-id': targetId, amount: '75', reason: 'Economy test credit' }[key]) },
    reply: async (payload) => { adjustment = payload; return payload; },
  }, { db: store.db });
  assert.match(adjustment.content, /Adjusted/);
  assert.equal(getWallet(store.db, targetId).wallet_balance, 75);
  const commandAdjustment = await handleEconomyCommand(env.interaction('admin', {
    getUser: () => ({ id: targetId }),
    getInteger: () => 25,
    getString: () => 'Command adjustment test',
  }), { db: store.db });
  assert.match(commandAdjustment.content, /Updated <@1666064708795306158>/);
  assert.equal(getWallet(store.db, targetId).wallet_balance, 100);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM staff_audit_logs WHERE action LIKE 'economy_%'").get().count, 11);
  const reopened = store.reopen();
  assert.equal(getEconomySettings(reopened).cashDropAmount, 400);
  assert.equal(getEconomySettings(reopened).minimumReward, 60);
  assert.equal(getEconomySettings(reopened).panelColor, 0x123abc);
  assert.equal(getEconomySettings(reopened).shopColor, 0xabcdef);
});

test('staff economy controls publish manual drops, recover pending drops, and review purchases and transactions', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  setConfigValue(store.db, 'ECONOMY_CASH_DROP_CHANNEL_ID', channelId);
  const button = (customId) => ({
    customId,
    guild: env.guild,
    user: { id: managerId },
    update: async (payload) => payload,
    reply: async (payload) => payload,
    followUp: async (payload) => payload,
  });

  const manualModal = await handleEconomyManagementButton({
    ...button('gv:economy:staff:manual-drop'),
    showModal: async (modal) => modal,
  }, { db: store.db });
  assert.equal(manualModal.data.custom_id, 'gv:economy:modal:staff-drop');
  const manualReply = await handleEconomyModal({
    customId: manualModal.data.custom_id,
    guild: env.guild,
    client: env.client,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => ({ amount: '450', claims: '3' })[key] },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(manualReply.content, /Manual cash drop posted/);
  const postedDrop = store.db.prepare('SELECT * FROM economy_cash_drops ORDER BY created_at DESC LIMIT 1').get();
  assert.equal(postedDrop.status, 'open');
  assert.equal(postedDrop.amount, 450);
  assert.equal(postedDrop.max_claims, 3);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM settings WHERE key = 'ECONOMY_CASH_DROP_NEXT_AT'").get().count, 0);

  const gameSettingsModal = await handleEconomyManagementButton({
    ...button('gv:economy:staff:game-settings'),
    showModal: async (modal) => modal,
  }, { db: store.db });
  const gameSettingsReply = await handleEconomyModal({
    customId: gameSettingsModal.data.custom_id,
    guild: env.guild,
    user: { id: managerId },
    fields: { getTextInputValue: (key) => ({ 'game-max-bet': '5000', 'delivery-min': '125', 'delivery-max': '275', 'delivery-cooldown': '40' })[key] },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(gameSettingsReply.content, /Game wager and Delivery Rush/);
  assert.equal(getEconomySettings(store.db).maximumBet, 5000);
  assert.equal(getEconomySettings(store.db).deliveryMinimumReward, 125);
  assert.equal(getEconomySettings(store.db).deliveryMaximumReward, 275);
  assert.equal(getEconomySettings(store.db).deliveryCooldownMinutes, 40);

  const productId = createShopItem(store.db, { name: 'Review Item', price: 40, stock: 2 }, managerId);
  const player = getWallet(store.db, 'purchase-review-player');
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 100 WHERE user_id = ?').run(player.user_id);
  purchaseShopItem(store.db, player.user_id, productId, 1, '2026-11-01T12:05:00.000Z');
  const purchases = await handleEconomyManagementButton(button('gv:economy:staff:purchases'), { db: store.db });
  assert.match(purchases.embeds[0].data.description, /Review Item/);
  assert.match(purchases.embeds[0].data.description, /purchase-review-player/);
  const transactions = await handleEconomyManagementButton(button('gv:economy:staff:transactions'), { db: store.db });
  assert.match(transactions.embeds[0].data.description, /shop purchase/);
  const dropHistory = await handleEconomyManagementButton(button('gv:economy:staff:drop-history'), { db: store.db });
  assert.match(dropHistory.embeds[0].data.description, /\$450.*0\/3 claimed.*open/);

  const pending = createManualEconomyCashDrop(store.db, {
    channelId,
    amount: 125,
    maxClaims: 2,
    lifetimeMinutes: 10,
    actorId: managerId,
  }, new Date('2026-11-01T12:10:00.000Z'));
  setConfigValue(store.db, 'ECONOMY_CASH_DROPS_ENABLED', false);
  const reopened = store.reopen();
  const recoveryClient = { channels: { fetch: async () => ({
    isTextBased: () => true,
    send: async () => ({ id: 'recovered-manual-drop' }),
  }) } };
  const recovered = await processEconomyCashDrops(recoveryClient, reopened, new Date('2026-11-01T12:11:00.000Z'));
  assert.equal(recovered.posted, true);
  assert.equal(reopened.prepare('SELECT status FROM economy_cash_drops WHERE drop_id = ?').get(pending.drop_id).status, 'open');
  assert.equal(reopened.prepare("SELECT COUNT(*) AS count FROM settings WHERE key = 'ECONOMY_CASH_DROP_NEXT_AT'").get().count, 0);
  const expiredPending = createManualEconomyCashDrop(reopened, {
    channelId,
    amount: 125,
    maxClaims: 2,
    lifetimeMinutes: 1,
    actorId: managerId,
  }, new Date('2026-11-01T12:00:00.000Z'));
  const expiredRecovery = await processEconomyCashDrops(recoveryClient, reopened, new Date('2026-11-01T12:02:00.000Z'));
  assert.equal(expiredRecovery.reason, 'disabled');
  assert.equal(reopened.prepare('SELECT status FROM economy_cash_drops WHERE drop_id = ?').get(expiredPending.drop_id).status, 'expired');
});

test('wallet accounts are created lazily, use Discord IDs, and persist after reopen', (t) => {
  const store = makeTempDatabase(t);
  const userId = 'discord-user-123';
  const account = getWallet(store.db, userId, '2026-10-31T12:00:00.000Z');
  assert.equal(account.user_id, userId);
  assert.equal(account.wallet_balance, 0);
  assert.equal(account.bank_balance, 0);
  assert.equal(account.lifetime_earnings, 0);
  assert.equal(account.total_spent, 0);
  assert.equal(account.total_transferred, 0);
  assert.equal(account.created_at, '2026-10-31T12:00:00.000Z');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM economy_accounts').get().count, 1);
  assert.throws(() => store.db.prepare('UPDATE economy_accounts SET wallet_balance = -1 WHERE user_id = ?').run(userId), /CHECK constraint failed/);

  const reopened = store.reopen();
  assert.equal(getWallet(reopened, userId).wallet_balance, 0);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM economy_accounts').get().count, 1);
});

test('a configured starting balance is awarded once even if account creation repeats', (t) => {
  const store = makeTempDatabase(t);
  setConfigValue(store.db, 'ECONOMY_STARTING_BALANCE', 250);
  const first = getWallet(store.db, 'one-time-starter', '2026-10-31T12:00:00.000Z');
  setConfigValue(store.db, 'ECONOMY_STARTING_BALANCE', 900);
  const repeated = getWallet(store.db, 'one-time-starter', '2026-10-31T13:00:00.000Z');
  assert.equal(first.wallet_balance, 250);
  assert.equal(repeated.wallet_balance, 250);
  assert.equal(repeated.created_at, '2026-10-31T12:00:00.000Z');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM economy_accounts WHERE user_id = ?').get('one-time-starter').count, 1);
});

test('Connect Four publishing is idempotent and cancellation is host-only', async (t) => {
  const store = makeTempDatabase(t);
  const hostId = 'connect-host';
  const otherId = 'connect-other';
  const channelId = '1666064708795306159';
  setConfigValue(store.db, 'ECONOMY_VICTORY_CHANNEL_ID', channelId);
  const match = createChallenge(store.db, '1551269087492047058', hostId, 0, null);
  let sent = 0;
  let deleted = 0;
  const message = {
    id: 'challenge-message',
    delete: async () => { deleted += 1; },
  };
  const channel = {
    id: channelId,
    isTextBased: () => true,
    send: async () => { sent += 1; return message; },
    messages: { fetch: async () => message },
  };
  const client = { channels: { fetch: async () => channel } };
  const publish = async (userId) => handleEconomyButton({
    customId: `gv:economy:c4_publish:${match.match_id}`,
    user: { id: userId },
    client,
    reply: async (payload) => payload,
  }, { db: store.db });

  assert.match((await publish(hostId)).content, /published/i);
  assert.equal(sent, 1);
  assert.match((await publish(hostId)).content, /already been published/i);
  assert.equal(sent, 1);

  const denied = await handleEconomyButton({
    customId: `gv:economy:c4_cancel:${match.match_id}`,
    user: { id: otherId },
    client,
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(denied.content, /Only the challenge host/i);
  assert.equal(deleted, 0);

  const cancelled = await handleEconomyButton({
    customId: `gv:economy:c4_cancel:${match.match_id}`,
    user: { id: hostId },
    client,
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(cancelled.content, /cancelled/i);
  assert.equal(deleted, 1);
});

test('Connect Four has no Add Funds or Post Your Win controls or routes', async (t) => {
  const store = makeTempDatabase(t);
  const match = createChallenge(store.db, '1551269087492047058', 'host-user', 100, 60);
  store.db.prepare("UPDATE connect_four_matches SET opponent_id = ?, status = 'active', turn_user_id = ?, board_json = ? WHERE match_id = ?")
    .run('opponent-user', 'host-user', JSON.stringify(Array.from({ length: 6 }, () => Array(7).fill(0))), match.match_id);
  const active = store.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(match.match_id);
  const activePayload = connectFourActivePayload(store.db, active);
  const activeText = JSON.stringify(activePayload);
  assert.doesNotMatch(activeText, /Add Funds/);

  store.db.prepare("UPDATE connect_four_matches SET status = 'won', winner_id = ? WHERE match_id = ?")
    .run('host-user', match.match_id);
  const completed = store.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(match.match_id);
  const completedText = JSON.stringify(connectFourCompletedPayload(store.db, completed));
  assert.doesNotMatch(completedText, /Post Your Win/);

  const removedRoute = await handleEconomyButton({
    customId: `gv:economy:c4_addfunds:${match.match_id}`,
    user: { id: 'host-user' },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(removedRoute.content, /not available/i);
});

test('Connect Four match options handle player actions and active board labels columns', async (t) => {
  const store = makeTempDatabase(t);
  const hostId = 'connect-host';
  const opponentId = 'connect-opponent';
  const match = createChallenge(store.db, '1551269087492047058', hostId, 100, 60);
  store.db.prepare("UPDATE connect_four_matches SET opponent_id = ?, status = 'active', turn_user_id = ?, board_json = ? WHERE match_id = ?")
    .run(opponentId, hostId, JSON.stringify(Array.from({ length: 6 }, () => Array(7).fill(0))), match.match_id);
  const active = store.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(match.match_id);

  const payloadText = JSON.stringify(connectFourActivePayload(store.db, active));
  assert.match(payloadText, /"label":"1️⃣"/);
  assert.match(payloadText, /"label":"7️⃣"/);
  assert.match(payloadText, /1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣/);

  let replyPayload;
  const result = await handleEconomyGameSelect({
    customId: `gv:economy:c4_menu:${match.match_id}`,
    values: ['info'],
    user: { id: hostId },
    reply: async (payload) => { replyPayload = payload; return payload; },
  }, { db: store.db });
  assert.equal(result, replyPayload);
  assert.match(replyPayload.content, /Connect Four Match/);
});

test('Connect Four recovers stale publishing markers and successful moves acknowledge silently', async (t) => {
  const store = makeTempDatabase(t);
  const hostId = 'connect-host';
  const opponentId = 'connect-opponent';
  const channelId = '1666064708795306159';
  setConfigValue(store.db, 'ECONOMY_VICTORY_CHANNEL_ID', channelId);
  const stale = createChallenge(store.db, '1551269087492047058', hostId, 0, null);
  store.db.prepare("UPDATE connect_four_matches SET channel_id = 'publishing', message_id = 'publishing', updated_at = ? WHERE match_id = ?")
    .run(new Date(Date.now() - 60_000).toISOString(), stale.match_id);
  let sent = 0;
  const channel = {
    id: channelId,
    isTextBased: () => true,
    send: async () => { sent += 1; return { id: 'published-challenge' }; },
  };
  const published = await handleEconomyButton({
    customId: `gv:economy:c4_publish:${stale.match_id}`,
    user: { id: hostId },
    client: { channels: { fetch: async () => channel } },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(published.content, /published/i);
  assert.equal(sent, 1);

  const active = createChallenge(store.db, '1551269087492047058', hostId, 0, null);
  store.db.prepare(`
    UPDATE connect_four_matches SET opponent_id = ?, status = 'active', turn_user_id = ?, channel_id = ?, message_id = ?, board_json = ?, updated_at = ?
    WHERE match_id = ?
  `).run(opponentId, hostId, channelId, 'active-message', JSON.stringify(Array.from({ length: 6 }, () => Array(7).fill(0))),
    new Date().toISOString(), active.match_id);
  let deferred = false;
  let edited = false;
  let replied = false;
  const activeChannel = {
    id: channelId,
    isTextBased: () => true,
    messages: { fetch: async () => ({ edit: async () => { edited = true; } }) },
  };
  const moveResult = await handleEconomyButton({
    customId: `gv:economy:c4_move:${active.match_id}:0`,
    user: { id: hostId },
    client: { channels: { fetch: async () => activeChannel } },
    deferUpdate: async () => { deferred = true; },
    reply: async () => { replied = true; },
  }, { db: store.db });
  assert.equal(moveResult, undefined);
  assert.equal(deferred, true);
  assert.equal(edited, true);
  assert.equal(replied, false);
});

test('Connect Four join reserves wagers and winner payout occurs exactly once', async (t) => {
  const store = makeTempDatabase(t);
  const hostId = 'connect-host';
  const opponentId = 'connect-opponent';
  getWallet(store.db, hostId);
  getWallet(store.db, opponentId);
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 1000 WHERE user_id IN (?, ?)').run(hostId, opponentId);
  const match = createChallenge(store.db, '1551269087492047058', hostId, 100, 60);
  store.db.prepare("UPDATE connect_four_matches SET channel_id = ?, message_id = ? WHERE match_id = ?")
    .run('challenge-channel', 'challenge-message', match.match_id);
  const message = { edit: async () => {} };
  const channel = {
    id: 'challenge-channel',
    isTextBased: () => true,
    messages: { fetch: async () => message },
  };
  const client = { channels: { fetch: async () => channel } };
  const joined = await handleEconomyButton({
    customId: `gv:economy:c4_join:${match.match_id}`,
    guildId: '1551269087492047058',
    user: { id: opponentId },
    client,
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.match(joined.content, /Challenge accepted/i);
  assert.equal(getWallet(store.db, hostId).wallet_balance, 900);
  assert.equal(getWallet(store.db, opponentId).wallet_balance, 900);

  for (const [index, column] of [0, 1, 0, 1, 0, 1, 0].entries()) {
    const playerId = index % 2 === 0 ? hostId : opponentId;
    await handleEconomyButton({
      customId: `gv:economy:c4_move:${match.match_id}:${column}`,
      user: { id: playerId },
      client,
      deferUpdate: async () => {},
      reply: async (payload) => payload,
    }, { db: store.db });
  }
  const completed = store.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(match.match_id);
  assert.equal(completed.status, 'won');
  assert.equal(completed.winner_id, hostId);
  assert.equal(completed.payout_status, 'paid');
  assert.equal(getWallet(store.db, hostId).wallet_balance, 1100);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'connect_four_payout'").get().count, 1);
});

test('economy schema upgrades legacy wallet rows additively without resetting balances', (t) => {
  const store = makeTempDatabase(t);
  getWallet(store.db, 'legacy-wallet', '2026-10-31T12:00:00.000Z');
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 4321 WHERE user_id = ?').run('legacy-wallet');
  store.db.exec('ALTER TABLE economy_accounts DROP COLUMN last_daily_reward_at');
  store.db.exec('DROP INDEX economy_transactions_idempotency; DROP INDEX economy_transactions_job_activity; ALTER TABLE economy_transactions DROP COLUMN idempotency_key; ALTER TABLE economy_transactions DROP COLUMN job_role_id;');
  store.db.exec('ALTER TABLE economy_cash_drops DROP COLUMN claimed_message_updated_at; ALTER TABLE economy_cash_drops DROP COLUMN claimed_at; ALTER TABLE economy_cash_drops DROP COLUMN claimed_by;');
  const reopened = store.reopen();
  const columns = new Set(reopened.pragma('table_info(economy_accounts)').map((column) => column.name));
  const transactionColumns = new Set(reopened.pragma('table_info(economy_transactions)').map((column) => column.name));
  const cashDropColumns = new Set(reopened.pragma('table_info(economy_cash_drops)').map((column) => column.name));
  assert.ok(columns.has('last_daily_reward_at'));
  assert.ok(transactionColumns.has('idempotency_key'));
  assert.ok(transactionColumns.has('job_role_id'));
  assert.ok(cashDropColumns.has('claimed_by'));
  assert.ok(cashDropColumns.has('claimed_at'));
  assert.ok(cashDropColumns.has('claimed_message_updated_at'));
  assert.equal(getWallet(reopened, 'legacy-wallet').wallet_balance, 4321);
});

test('Work rewards are bounded, cooldown-safe, atomic, and survive restarts', (t) => {
  const store = makeTempDatabase(t);
  const settings = { minimumReward: 50, maximumReward: 150, cooldownMinutes: 30 };
  const start = new Date('2026-10-31T12:00:00.000Z');
  const first = claimWorkReward(store.db, 'worker-1', settings, start);
  assert.equal(first.claimed, true);
  assert.ok(first.reward >= settings.minimumReward && first.reward <= settings.maximumReward);
  assert.equal(first.account.wallet_balance, first.reward);
  assert.equal(first.account.lifetime_earnings, first.reward);
  assert.equal(first.nextClaimAt, '2026-10-31T12:30:00.000Z');

  const repeated = claimWorkReward(store.db, 'worker-1', settings, new Date('2026-10-31T12:10:00.000Z'));
  assert.equal(repeated.claimed, false);
  assert.equal(repeated.nextClaimAt, '2026-10-31T12:30:00.000Z');
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'work'").get().count, 1);

  const second = claimWorkReward(store.db, 'worker-1', settings, new Date('2026-10-31T12:30:00.000Z'));
  assert.equal(second.claimed, true);
  assert.ok(second.account.wallet_balance >= settings.minimumReward * 2);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'work'").get().count, 2);

  const reopened = store.reopen();
  const persisted = getWallet(reopened, 'worker-1');
  assert.equal(persisted.wallet_balance, second.account.wallet_balance);
  assert.equal(persisted.lifetime_earnings, second.account.lifetime_earnings);
  assert.equal(persisted.last_work_at, '2026-10-31T12:30:00.000Z');
});

test('job-specific Work cooldowns are isolated by Town Job and recorded for review', (t) => {
  const store = makeTempDatabase(t);
  const settings = { minimumReward: 50, maximumReward: 150, cooldownMinutes: 30 };
  const mechanic = { id: 'a1b2c3d4', roleId: '1666064708795306151', cooldownMinutes: 10 };
  const driver = { id: 'd4c3b2a1', roleId: '1666064708795306152', cooldownMinutes: 5 };
  const start = new Date('2026-10-31T12:00:00.000Z');

  assert.equal(claimWorkReward(store.db, 'worker-2', settings, start, mechanic).claimed, true);
  const mechanicCooldown = claimWorkReward(store.db, 'worker-2', settings, new Date('2026-10-31T12:05:00.000Z'), mechanic);
  assert.equal(mechanicCooldown.claimed, false);
  assert.equal(mechanicCooldown.nextClaimAt, '2026-10-31T12:10:00.000Z');
  assert.equal(claimWorkReward(store.db, 'worker-2', settings, new Date('2026-10-31T12:05:00.000Z'), driver).claimed, true);
  assert.equal(claimWorkReward(store.db, 'worker-2', settings, new Date('2026-10-31T12:10:00.000Z'), mechanic).claimed, true);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM economy_transactions WHERE type = ? AND job_role_id = ?')
    .get('work', mechanic.roleId).count, 2);
});

test('Work checks current Town Jobs roles, explains the current job, and changes immediately with the role', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const playerId = 'economy-player';
  const firstRole = '1666064708795306151';
  const secondRole = '1666064708795306152';
  const player = { id: playerId, roles: { cache: new Map() } };
  setConfigValue(store.db, 'TOWN_JOBS_PANEL_CHANNEL_ID', channelId);
  setConfigValue(store.db, 'TOWN_JOBS_ROLE_OPTIONS', [
    { id: 'a1b2c3d4', roleId: firstRole, label: 'City Mechanic', description: 'Repair civilian vehicles around town.', emoji: '🛠️', action: 'give', style: 'primary' },
    { id: 'd4c3b2a1', roleId: secondRole, label: 'Roadside Assistance', description: 'Help stranded drivers return safely.', emoji: '🚗', action: 'give', style: 'success' },
  ]);
  const clickWork = async () => {
    let response;
    await handleButton({
      customId: 'gv:economy:work',
      guild: null,
      guildId: env.guild.id,
      member: { roles: [...player.roles.cache.keys()] },
      user: { id: playerId, username: 'Player' },
      reply: async (payload) => { response = payload; return payload; },
    }, { db: store.db });
    return response;
  };

  const noJob = await clickWork();
  assert.match(noJob.content, /active Town Job role/i);
  assert.match(noJob.content, new RegExp(channelId));
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'work'").get().count, 0);

  player.roles.cache.set(firstRole, { name: 'City Mechanic' });
  setConfigValue(store.db, 'TOWN_JOBS_ROLE_OPTIONS', [
    { id: 'a1b2c3d4', roleId: firstRole, label: 'City Mechanic', description: 'Repair civilian vehicles around town.', emoji: '🛠️', action: 'give', style: 'primary', enabled: false },
    { id: 'd4c3b2a1', roleId: secondRole, label: 'Roadside Assistance', description: 'Help stranded drivers return safely.', emoji: '🚗', action: 'give', style: 'success' },
  ]);
  const disabledJob = await clickWork();
  assert.match(disabledJob.content, /active Town Job role/i);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'work'").get().count, 0);
  setConfigValue(store.db, 'TOWN_JOBS_ROLE_OPTIONS', [
    { id: 'a1b2c3d4', roleId: firstRole, label: 'City Mechanic', description: 'Repair civilian vehicles around town.', emoji: '🛠️', action: 'give', style: 'primary' },
    { id: 'd4c3b2a1', roleId: secondRole, label: 'Roadside Assistance', description: 'Help stranded drivers return safely.', emoji: '🚗', action: 'give', style: 'success' },
  ]);
  const firstWork = await clickWork();
  assert.match(firstWork.embeds[0].data.title, /City Mechanic/);
  assert.match(firstWork.embeds[0].data.description, /Repair civilian vehicles/);
  assert.match(firstWork.embeds[0].data.description, /Available reward/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'work'").get().count, 1);

  player.roles.cache.clear();
  const removedJob = await clickWork();
  assert.match(removedJob.content, /active Town Job role/i);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'work'").get().count, 1);

  player.roles.cache.set(secondRole, { name: 'Roadside Assistance' });
  store.db.prepare('UPDATE economy_accounts SET last_work_at = ? WHERE user_id = ?').run('2026-10-01T00:00:00.000Z', playerId);
  const changedJob = await clickWork();
  assert.match(changedJob.embeds[0].data.title, /Roadside Assistance/);
  assert.match(changedJob.embeds[0].data.description, /Help stranded drivers/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'work'").get().count, 2);
});

test('management configures and updates one panel; Wallet and Work stay private', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const configure = env.interaction('configure', {
    getChannel: () => env.channel,
    getInteger: (name) => ({
      'minimum-reward': 75,
      'maximum-reward': 125,
      'cooldown-minutes': 20,
      'delivery-minimum': 200,
      'delivery-maximum': 300,
      'delivery-cooldown-minutes': 45,
      'maximum-bet': 7000,
    }[name] ?? null),
  });
  const configured = await handleEconomyCommand(configure, { db: store.db });
  assert.match(configured.content, /Updated Economy settings/);
  assert.equal(getEconomySettings(store.db).minimumReward, 75);
  assert.equal(getEconomySettings(store.db).deliveryMaximumReward, 300);
  assert.equal(getEconomySettings(store.db).maximumBet, 7000);

  const panel = await handleEconomyCommand(env.interaction('panel', {}), { db: store.db });
  const refreshed = await handleEconomyCommand(env.interaction('panel', {}), { db: store.db });
  assert.match(panel.content, /posted/);
  assert.match(refreshed.content, /refreshed/);
  assert.equal(env.posts.length, 1);
  assert.equal(env.edits.length, 1);
  const panelButtons = env.posts[0].components[0].components
    .flatMap((component) => component.components ?? []);
  assert.deepEqual(panelButtons.map((button) => button.data.label), [
    'Open Wallet', 'Earn Pay', 'Banking', 'Browse Shop', 'Top Players', 'Games Arcade', 'Transaction Log',
    'Transfer Funds', 'Claim Daily', 'Delivery Run', 'My Inventory', 'Pay Citation',
  ]);
  assert.ok(panelButtons.every((button) => !button.data.disabled));

  const account = getWallet(store.db, 'economy-player');
  store.db.prepare('UPDATE economy_accounts SET wallet_balance = 300, lifetime_earnings = 300 WHERE user_id = ?').run(account.user_id);
  let walletReply;
  await handleButton({
    customId: 'gv:economy:wallet',
    user: { id: account.user_id, username: 'Player' },
    reply: async (payload) => { walletReply = payload; return payload; },
  }, { db: store.db });
  assert.equal(walletReply.ephemeral, true);
  assert.match(walletReply.embeds[0].data.fields.find((field) => field.name.includes('Wallet')).value, /\$300/);
  assert.match(walletReply.embeds[0].data.fields.find((field) => field.name.includes('Bank')).value, /\$0/);
  assert.equal(JSON.stringify(walletReply).includes(account.user_id), false);

  let unauthorizedReply;
  const unauthorized = env.interaction('configure', {
    getChannel: () => null,
    getInteger: () => null,
  }, 'economy-player');
  await handleEconomyCommand(unauthorized, { db: store.db });
  unauthorizedReply = unauthorized.lastReply;
  assert.match(unauthorizedReply.content, /configured Economy Management role/i);
});

test('compact Economy panel publishes at 11 AM Eastern once per date with only Wallet, Games, and Shop', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  env.client.guilds = { cache: new Map([[config.SERVER_ID, env.guild]]), fetch: async () => env.guild };
  setConfigValue(store.db, 'ECONOMY_PANEL_CHANNEL_ID', channelId);

  const early = await processEconomyDailyPanel(env.client, store.db, new Date('2026-11-09T15:59:00.000Z'));
  assert.deepEqual(early, { posted: false, reason: 'not-due' });
  const posted = await processEconomyDailyPanel(env.client, store.db, new Date('2026-11-09T16:00:00.000Z'));
  assert.equal(posted.posted, true);
  assert.equal(env.posts.length, 1);
  const dailyButtons = env.posts[0].components[0].components
    .flatMap((component) => component.components ?? []);
  assert.deepEqual(dailyButtons.map((button) => button.data.label), ['Open Wallet', 'Games Arcade', 'Browse Shop']);
  assert.deepEqual(dailyButtons.map((button) => button.data.custom_id), [
    'gv:economy:wallet', 'gv:economy:games', 'gv:economy:shop',
  ]);
  assert.equal(JSON.parse(store.db.prepare("SELECT value FROM settings WHERE key = 'ECONOMY_DAILY_PANEL_LAST_DATE'").get().value), '2026-11-09');

  const duplicate = await processEconomyDailyPanel(env.client, store.db, new Date('2026-11-09T16:15:00.000Z'));
  assert.deepEqual(duplicate, { posted: false, reason: 'not-due' });
  assert.equal(env.posts.length, 1);
  const nextDay = await processEconomyDailyPanel(env.client, store.db, new Date('2026-11-10T16:00:00.000Z'));
  assert.equal(nextDay.posted, true);
  assert.equal(env.posts.length, 2);
});

test('Delivery Rush respects cooldown, resolves once, and pays only through the existing wallet ledger', (t) => {
  const store = makeTempDatabase(t);
  const settings = { ...getEconomySettings(store.db), deliveryMinimumReward: 100, deliveryMaximumReward: 200, deliveryCooldownMinutes: 30 };
  const start = new Date('2026-10-31T15:00:00.000Z');
  assert.deepEqual(['failed', 'delayed', 'successful', 'bonus'], [
    resolveDeliveryOutcome('fast', 0),
    resolveDeliveryOutcome('safe', 20),
    resolveDeliveryOutcome('safe', 50),
    resolveDeliveryOutcome('safe', 95),
  ]);
  assert.equal(rewardForDeliveryOutcome('successful', settings, (minimum) => minimum), 100);
  assert.equal(rewardForDeliveryOutcome('bonus', settings, (minimum) => minimum), 201);
  assert.ok(rewardForDeliveryOutcome('delayed', settings, (minimum) => minimum) < settings.deliveryMinimumReward);
  assert.equal(rewardForDeliveryOutcome('failed', settings), 0);

  const game = startDeliveryGame(store.db, 'delivery-player', settings, start, () => 1);
  assert.equal(game.started, true);
  assert.ok(game.scenario);
  assert.equal(startDeliveryGame(store.db, 'delivery-player', settings, new Date(start.getTime() + 60_000)).reason, 'active');

  const unauthorized = resolveDeliveryGame(store.db, 'other-player', game.gameId, 'safe', settings, new Date(start.getTime() + 60_000));
  assert.deepEqual(unauthorized, { completed: false, reason: 'owner' });
  const result = resolveDeliveryGame(store.db, 'delivery-player', game.gameId, 'safe', settings,
    new Date(start.getTime() + 60_000), () => 50, (minimum) => minimum);
  assert.equal(result.completed, true);
  assert.equal(result.resultType, 'successful');
  assert.equal(result.reward, settings.deliveryMinimumReward);
  assert.equal(result.walletBalance, settings.deliveryMinimumReward);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'delivery_rush'").get().count, 1);

  const duplicate = resolveDeliveryGame(store.db, 'delivery-player', game.gameId, 'safe', settings,
    new Date(start.getTime() + 2 * 60_000), () => 95, (minimum) => minimum);
  assert.deepEqual(duplicate, { completed: false, reason: 'resolved' });
  assert.equal(store.db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get('delivery-player').wallet_balance, 100);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'delivery_rush'").get().count, 1);
  assert.equal(startDeliveryGame(store.db, 'delivery-player', settings, new Date(start.getTime() + 4 * 60_000)).reason, 'cooldown');

  const reopened = store.reopen();
  assert.equal(getWallet(reopened, 'delivery-player').wallet_balance, 100);
  assert.equal(startDeliveryGame(reopened, 'delivery-player', settings, new Date(start.getTime() + 10 * 60_000)).reason, 'cooldown');
  assert.equal(startDeliveryGame(reopened, 'delivery-player', settings, new Date(start.getTime() + 30 * 60_000)).started, true);
});

test('Delivery Rush panel button starts a private game and only its owner can choose a route', async (t) => {
  const store = makeTempDatabase(t);
  const playerId = 'delivery-button-player';
  let startReply;
  await handleButton({
    customId: 'gv:economy:delivery:start',
    user: { id: playerId, username: 'Driver' },
    reply: async (payload) => { startReply = payload; return payload; },
  }, { db: store.db });
  assert.equal(startReply.ephemeral, true);
  assert.match(startReply.embeds[0].data.title, /Delivery Rush/);
  assert.deepEqual(startReply.components[0].components.map((button) => button.data.label), ['Fast Route', 'Safe Route', 'Shortcut']);
  const choiceId = startReply.components[0].components[1].data.custom_id;
  const activeGame = store.db.prepare('SELECT game_id FROM economy_delivery_games WHERE user_id = ? AND status = ?')
    .get(playerId, 'active');
  assert.ok(choiceId.includes(activeGame.game_id));

  let deniedReply;
  await handleButton({
    customId: choiceId,
    user: { id: 'another-player' },
    reply: async (payload) => { deniedReply = payload; return payload; },
  }, { db: store.db });
  assert.match(deniedReply.content, /Only the player who started/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_delivery_games WHERE status = 'active'").get().count, 1);

  let recoveredPanel;
  const staleChoiceId = choiceId.replace(activeGame.game_id, '00000000-0000-4000-8000-000000000000');
  await handleButton({
    customId: staleChoiceId,
    user: { id: playerId },
    update: async (payload) => { recoveredPanel = payload; return payload; },
  }, { db: store.db });
  assert.match(recoveredPanel.embeds[0].data.description, /Choose a route below/);
  const currentChoiceId = recoveredPanel.components[0].components[1].data.custom_id;
  assert.ok(currentChoiceId.includes(activeGame.game_id));

  let resolution;
  await handleButton({
    customId: currentChoiceId,
    user: { id: playerId },
    update: async (payload) => { resolution = payload; return payload; },
    reply: async (payload) => payload,
  }, { db: store.db });
  assert.equal(resolution.components.length, 0);
  assert.match(resolution.embeds[0].data.title, /Delivery|Bonus/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_delivery_games WHERE status = 'completed'").get().count, 1);
  const game = store.db.prepare('SELECT * FROM economy_delivery_games WHERE user_id = ?').get(playerId);
  const rewardTransactions = store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE user_id = ? AND type = 'delivery_rush'").get(playerId).count;
  assert.equal(rewardTransactions, game.reward > 0 ? 1 : 0);

  let duplicateReply;
  await handleButton({
    customId: currentChoiceId,
    user: { id: playerId },
    reply: async (payload) => { duplicateReply = payload; return payload; },
  }, { db: store.db });
  assert.match(duplicateReply.content, /already completed/);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE user_id = ? AND type = 'delivery_rush'").get(playerId).count, rewardTransactions);
});

test('transaction history paginates all rows newest-first and keeps each viewer bound to their own account', async (t) => {
  const store = makeTempDatabase(t);
  const env = createPanelEnvironment(store.db);
  const userId = 'history-owner';
  const otherUserId = 'history-other';
  getWallet(store.db, userId);
  getWallet(store.db, otherUserId);
  const insert = store.db.prepare(`
    INSERT INTO economy_transactions (id, user_id, type, amount, wallet_after, bank_after, created_at, metadata_json)
    VALUES (?, ?, 'work', ?, ?, 0, ?, ?)
  `);
  for (let index = 1; index <= 17; index += 1) {
    insert.run(`history-${index}`, userId, index, index,
      new Date(Date.parse('2026-11-01T10:00:00.000Z') + index * 60_000).toISOString(),
      JSON.stringify({ description: `Reason ${index}` }));
  }
  store.db.prepare(`
    INSERT INTO economy_transactions (id, user_id, type, amount, wallet_after, bank_after, created_at, metadata_json)
    VALUES ('business-paycheck', ?, 'business_salary_paid', 75, 0, 0, ?, ?)
  `).run(userId, '2026-11-01T12:30:00.000Z', JSON.stringify({ description: 'Salary paid to employee.' }));
  insert.run('other-history-1', otherUserId, 999, 999, '2026-11-01T12:00:00.000Z', JSON.stringify({ description: 'Private other account' }));

  let firstPage;
  await handleButton({
    customId: 'gv:economy:transactions',
    user: { id: userId },
    reply: async (payload) => { firstPage = payload; return payload; },
  }, { db: store.db });
  assert.match(firstPage.embeds[0].data.footer.text, /Page 1 of 2 • 18 transactions/);
  assert.match(firstPage.embeds[0].data.description, /business salary paid\*\* • -\$75/);
  assert.ok(firstPage.embeds[0].data.description.indexOf('Reason 17') < firstPage.embeds[0].data.description.indexOf('Reason 9'));
  assert.doesNotMatch(firstPage.embeds[0].data.description, /Reason 8/);
  const nextId = firstPage.components[0].components[1].data.custom_id;

  let secondPage;
  await handleButton({
    customId: nextId,
    user: { id: userId },
    update: async (payload) => { secondPage = payload; return payload; },
  }, { db: store.db });
  assert.match(secondPage.embeds[0].data.footer.text, /Page 2 of 2 • 18 transactions/);
  assert.match(secondPage.embeds[0].data.description, /Reason 7/);
  assert.match(secondPage.embeds[0].data.description, /Reason 8/);
  assert.match(secondPage.embeds[0].data.description, /Reason 1/);
  assert.equal(secondPage.components[0].components[0].data.disabled, false);
  assert.equal(secondPage.components[0].components[1].data.disabled, true);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM economy_transactions WHERE user_id = ?').get(userId).count, 18);

  let denied;
  await handleButton({
    customId: `gv:economy:transactions:page:${userId}:${otherUserId}:0`,
    guild: env.guild,
    user: { id: userId },
    reply: async (payload) => { denied = payload; return payload; },
  }, { db: store.db });
  assert.match(denied.content, /configured Economy Management role/i);
  assert.doesNotMatch(JSON.stringify(denied), /Private other account/);
});