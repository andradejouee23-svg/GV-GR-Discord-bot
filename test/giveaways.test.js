const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { setConfigValue } = require('../src/utils/discord');
const { handleGiveawayButton, handleGiveawayCommand, processGiveaways } = require('../src/commands/giveaways');

const guildId = '1551269087492047058';
const managerId = '1666064708795306156';
const memberId = '1666064708795306157';
const roleId = '1666064708795306158';
const channelId = '1666064708795306159';

function openStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-giveaways-'));
  const db = createDatabase(path.join(directory, 'giveaways.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

test('legacy giveaway databases migrate the ended-message state without changing saved results', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-giveaway-migration-'));
  const filename = path.join(directory, 'giveaways.sqlite');
  let db;
  t.after(() => {
    if (db?.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  db = createDatabase(filename);
  db.exec('ALTER TABLE giveaways DROP COLUMN ended_message_status');
  db.prepare(`
    INSERT INTO giveaways (
      giveaway_id, guild_id, channel_id, prize, winner_count, status, ends_at,
      winners_json, ended_message_updated_at, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 1, 'ended', ?, ?, ?, ?, ?, ?)
  `).run('legacy-giveaway', guildId, channelId, 'Saved prize', '2026-12-19T00:00:00.000Z',
    JSON.stringify([memberId]), '2026-12-19T00:01:00.000Z', managerId,
    '2026-12-18T00:00:00.000Z', '2026-12-19T00:01:00.000Z');
  db.close();

  db = createDatabase(filename);
  const giveaway = db.prepare('SELECT * FROM giveaways WHERE giveaway_id = ?').get('legacy-giveaway');
  assert.equal(giveaway.ended_message_status, 'updated');
  assert.equal(giveaway.winners_json, JSON.stringify([memberId]));
  assert.equal(giveaway.prize, 'Saved prize');
});

test('giveaway creates, accepts entries, ends, and rerolls once', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [roleId]);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO panel_editor_configs (
      panel_key, title, description, color_hex, title_divider_enabled,
      button_divider_enabled, button_position, button_labels_json, updated_by, updated_at
    ) VALUES ('giveaway', '🎁 {{prize}}', '**Prize:** {{prize}} • Winner: {{winner}} • {{status}}',
      '#123ABC', 0, 0, 'inside', ?, ?, ?)
  `).run(JSON.stringify([{ label: 'Enter Giveaway', emoji: '<a:gvfire:12345678901234567>' }]), managerId, now);
  const guild = {
    ownerId: 'owner',
    members: {
      fetch: async () => ({ id: managerId, roles: { cache: new Map([[roleId, {}]]) } }),
    },
  };
  const sent = [];
  let editedPayload;
  const channel = {
    id: channelId,
    send: async (payload) => { sent.push(payload); return { id: 'giveaway-message' }; },
  };
  const created = await handleGiveawayCommand({
    commandName: 'giveaway',
    guildId,
    guild,
    user: { id: managerId },
    options: {
      getSubcommand: () => 'create',
      getChannel: () => channel,
      getString: (key) => key === 'prize' ? '**Test Prize** <a:gvfire:12345678901234567>' : key === 'reward-type' ? 'text' : null,
      getInteger: (key) => ['duration', 'winners'].includes(key) ? 1 : null,
      getRole: () => null,
    },
    reply: async (payload) => payload,
  }, { db });
  assert.match(created.content, /Giveaway created/i);
  const giveaway = db.prepare('SELECT * FROM giveaways').get();
  assert.equal(giveaway.message_id, 'giveaway-message');
  const initialPanelJson = JSON.stringify({
    ...sent[0],
    components: sent[0].components?.map((component) => component.toJSON()),
  });
  assert.match(initialPanelJson, /\*\*Test Prize\*\* <a:gvfire:12345678901234567>/);
  assert.match(initialPanelJson, /\*\*Prize:\*\*/);
  assert.match(initialPanelJson, /"id":"12345678901234567"/);

  let failFirstPanelEdit = true;
  const giveawayMessage = {
    edit: async (payload) => {
      const serialized = JSON.stringify({
        ...payload,
        components: payload.components?.map((component) => component.toJSON()),
      });
      if (failFirstPanelEdit && serialized.includes('Ended')) {
        failFirstPanelEdit = false;
        throw new Error('Temporary message edit failure');
      }
      editedPayload = payload;
    },
  };
  const giveawayClient = {
    guilds: { cache: new Map([[guildId, guild]]) },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: { fetch: async () => giveawayMessage },
      }),
    },
  };
  for (const userId of [memberId, '2666064708795306157']) {
    const entered = await handleGiveawayButton({
      customId: `gv:giveaway:enter:${giveaway.giveaway_id}`,
      guildId,
      user: { id: userId },
      member: { roles: { cache: new Map() } },
      client: giveawayClient,
      deferReply: async () => {},
      editReply: async (payload) => payload,
    }, { db });
    assert.match(entered.content, /entered/i);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries').get().count, 2);

  const updatedPrize = 'Updated Community Prize';
  await handleGiveawayCommand({
    commandName: 'giveaway',
    guildId,
    guild,
    user: { id: managerId },
    client: giveawayClient,
    options: {
      getSubcommand: () => 'edit',
      getString: (key) => key === 'giveaway-id' ? giveaway.giveaway_id : key === 'prize' ? updatedPrize : null,
      getInteger: () => null,
      getRole: () => null,
    },
    reply: async (payload) => payload,
  }, { db });
  const activePanelJson = JSON.stringify({
    ...editedPayload,
    components: editedPayload.components.map((component) => component.toJSON()),
  });
  assert.ok(activePanelJson.includes(updatedPrize));
  assert.ok(!activePanelJson.includes('Test Prize'));

  editedPayload = undefined;
  db.prepare('UPDATE giveaways SET ends_at = ? WHERE giveaway_id = ?')
    .run('2000-01-01T00:00:00.000Z', giveaway.giveaway_id);
  await processGiveaways(giveawayClient, db);
  assert.equal(db.prepare('SELECT status FROM giveaways WHERE giveaway_id = ?').get(giveaway.giveaway_id).status, 'ended');
  assert.equal(db.prepare('SELECT ended_message_updated_at FROM giveaways WHERE giveaway_id = ?')
    .get(giveaway.giveaway_id).ended_message_updated_at, null);
  assert.equal(editedPayload, undefined);
  await processGiveaways(giveawayClient, db);
  const firstWinners = JSON.parse(db.prepare('SELECT winners_json FROM giveaways WHERE giveaway_id = ?').get(giveaway.giveaway_id).winners_json);
  assert.equal(firstWinners.length, 1);
  const endedPanelJson = JSON.stringify({
    ...editedPayload,
    components: editedPayload.components.map((component) => component.toJSON()),
  });
  assert.match(endedPanelJson, /Winners/);
  assert.ok(endedPanelJson.includes(`<@${firstWinners[0]}>`));
  assert.deepEqual(editedPayload.allowedMentions.users, firstWinners);
  const endedContainer = editedPayload.components[0].toJSON();
  assert.equal(endedContainer.accent_color, 0x36A765);
  const endedTitleIndex = endedContainer.components.findIndex((component) =>
    component.type === 10 && component.content.startsWith('## '));
  assert.equal(endedContainer.components[endedTitleIndex + 1].type, 14);
  const endedButtonIndex = endedContainer.components.findIndex((component) => component.type === 1);
  assert.equal(endedContainer.components[endedButtonIndex - 1].type, 14);
  const endedButtonComponent = endedContainer.components[endedButtonIndex].components[0];
  assert.equal(endedButtonComponent.style, 3);
  assert.equal(endedButtonComponent.disabled, true);
  assert.ok(db.prepare('SELECT ended_message_updated_at FROM giveaways WHERE giveaway_id = ?')
    .get(giveaway.giveaway_id).ended_message_updated_at);

  let rerollReply;
  await handleGiveawayCommand({
    commandName: 'giveaway',
    guildId,
    guild,
    user: { id: managerId },
    client: giveawayClient,
    options: {
      getSubcommand: () => 'reroll',
      getString: () => giveaway.giveaway_id,
    },
    reply: async (payload) => { rerollReply = payload; return payload; },
  }, { db });
  assert.match(rerollReply.content, /Reroll winner/i);
  const rerolledWinners = JSON.parse(db.prepare('SELECT winners_json FROM giveaways WHERE giveaway_id = ?').get(giveaway.giveaway_id).winners_json);
  assert.equal(rerolledWinners.length, 1);
  assert.notEqual(rerolledWinners[0], firstWinners[0]);
  const rerolledPanelJson = JSON.stringify({
    ...editedPayload,
    components: editedPayload.components.map((component) => component.toJSON()),
  });
  assert.ok(rerolledPanelJson.includes(`<@${rerolledWinners[0]}>`));
  const rerolledButton = editedPayload.components[0].toJSON().components
    .find((component) => component.type === 1).components[0];
  assert.equal(rerolledButton.disabled, true);
  assert.equal(rerolledButton.style, 3);
});

test('giveaway finalizes a missing Discord message once without repeated end retries', async (t) => {
  const db = openStore(t);
  const giveawayId = 'c0ffee00-0000-4000-8000-000000000003';
  const now = new Date('2026-12-20T22:00:00.000Z');
  db.prepare(`
    INSERT INTO giveaways (
      giveaway_id, guild_id, channel_id, message_id, prize, winner_count,
      status, ends_at, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?)
  `).run(giveawayId, guildId, channelId, 'deleted-message', 'Saved prize',
    '2026-12-20T21:00:00.000Z', managerId, now.toISOString(), now.toISOString());

  let messageFetches = 0;
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  t.after(() => { console.warn = originalWarn; });
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: {
          fetch: async () => {
            messageFetches += 1;
            throw Object.assign(new Error('Unknown Message'), { code: 10008 });
          },
        },
      }),
    },
  };

  await processGiveaways(client, db, now);
  const ended = db.prepare('SELECT * FROM giveaways WHERE giveaway_id = ?').get(giveawayId);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.ended_message_status, 'missing');
  assert.deepEqual(JSON.parse(ended.winners_json), []);

  await processGiveaways(client, db, now);
  assert.equal(messageFetches, 1);
  assert.equal(warnings.length, 1);
});

test('giveaway role and money prizes are automatically granted once and can be safely retried', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [roleId]);
  const prizeRoleId = '1666064708795306160';
  const prizeRole = { id: prizeRoleId, managed: false };
  const roleGrants = [];
  const directMessages = [];
  let directMessagesAvailable = false;
  const manager = { id: managerId, roles: { cache: new Map([[roleId, {}]]) } };
  const winner = {
    roles: {
      add: async (role) => { roleGrants.push(role.id); },
    },
  };
  const guild = {
    id: guildId,
    ownerId: 'owner',
    roles: { cache: new Map([[prizeRoleId, prizeRole]]) },
    members: {
      me: {
        permissions: { has: () => true },
        roles: { highest: { comparePositionTo: () => 1 } },
      },
      fetch: async (userId) => userId === managerId ? manager : winner,
    },
  };
  let editedPayload;
  const message = { edit: async (payload) => { editedPayload = payload; } };
  const channel = {
    id: channelId,
    send: async () => ({ id: 'reward-giveaway-message' }),
    isTextBased: () => true,
    messages: { fetch: async () => message },
  };
  const client = {
    guilds: { cache: new Map([[guildId, guild]]) },
    channels: { fetch: async () => channel },
    users: {
      fetch: async () => ({
        send: async (payload) => {
          if (!directMessagesAvailable) throw new Error('Winner DMs are unavailable');
          directMessages.push(payload);
        },
      }),
    },
  };
  const created = await handleGiveawayCommand({
    commandName: 'giveaway',
    guildId,
    guild,
    user: { id: managerId },
    client,
    options: {
      getSubcommand: () => 'create',
      getChannel: () => channel,
      getString: (key) => ({ prize: 'Role and cash prize', 'reward-type': 'both' })[key] ?? null,
      getInteger: (key) => ({ duration: 1, winners: 1, 'reward-amount': 250 })[key] ?? null,
      getRole: (key) => key === 'reward-role' ? prizeRole : null,
    },
    reply: async (payload) => payload,
  }, { db });
  assert.match(created.content, /Giveaway created/i);
  const giveaway = db.prepare('SELECT * FROM giveaways').get();
  assert.equal(giveaway.reward_type, 'both');
  assert.equal(giveaway.reward_role_id, prizeRoleId);
  assert.equal(giveaway.reward_amount, 250);
  db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id, entered_at) VALUES (?, ?, ?)')
    .run(giveaway.giveaway_id, memberId, new Date().toISOString());
  db.prepare('UPDATE giveaways SET ends_at = ? WHERE giveaway_id = ?')
    .run('2000-01-01T00:00:00.000Z', giveaway.giveaway_id);

  await processGiveaways(client, db);
  const economy = require('../src/commands/economy');
  assert.equal(economy.getWallet(db, memberId).wallet_balance, 250);
  assert.deepEqual(roleGrants, [prizeRoleId]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'giveaway_reward'").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM giveaway_awards WHERE status = 'completed'").get().count, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM giveaway_awards WHERE notification_status = 'failed'").get().count, 2);

  directMessagesAvailable = true;
  const retryRewards = () => handleGiveawayCommand({
      commandName: 'giveaway',
      guildId,
      guild,
      user: { id: managerId },
      client,
      options: {
        getSubcommand: () => 'retry-rewards',
        getString: () => giveaway.giveaway_id,
      },
      reply: async (payload) => payload,
    }, { db });
  const retried = await retryRewards();
  assert.match(retried.content, /already granted/i);
  assert.match(retried.content, /notifications were sent/);
  assert.equal(directMessages.length, 1);
  assert.match(directMessages[0].content, /You won \*\*Role and cash prize\*\*/);
  assert.match(directMessages[0].content, /\$250 Dollars/);
  assert.match(directMessages[0].content, /role reward.*has been granted/);
  assert.equal(economy.getWallet(db, memberId).wallet_balance, 250);
  assert.deepEqual(roleGrants, [prizeRoleId]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM giveaway_awards WHERE notification_status = 'sent'").get().count, 2);
  await retryRewards();
  assert.equal(directMessages.length, 1);
  assert.equal(economy.getWallet(db, memberId).wallet_balance, 250);
  assert.deepEqual(roleGrants, [prizeRoleId]);
  assert.ok(editedPayload.components[0].toJSON().components.some((component) => component.type === 1));
});
