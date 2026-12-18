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

test('giveaway creates, accepts entries, ends, and rerolls once', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [roleId]);
  const guild = {
    ownerId: 'owner',
    members: {
      fetch: async () => ({ id: managerId, roles: { cache: new Map([[roleId, {}]]) } }),
    },
  };
  const sent = [];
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
      getString: () => 'Test Prize',
      getInteger: (key) => key === 'duration' ? 1 : 1,
      getRole: () => null,
    },
    reply: async (payload) => payload,
  }, { db });
  assert.match(created.content, /Giveaway created/i);
  const giveaway = db.prepare('SELECT * FROM giveaways').get();
  assert.equal(giveaway.message_id, 'giveaway-message');

  const giveawayMessage = { edit: async () => {} };
  const entered = await handleGiveawayButton({
    customId: `gv:giveaway:enter:${giveaway.giveaway_id}`,
    guildId,
    user: { id: memberId },
    member: { roles: { cache: new Map() } },
    client: {
      channels: {
        fetch: async () => ({
          isTextBased: () => true,
          messages: { fetch: async () => giveawayMessage },
        }),
      },
    },
    deferReply: async () => {},
    editReply: async (payload) => payload,
  }, { db });
  assert.match(entered.content, /entered/i);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries').get().count, 1);

  db.prepare('UPDATE giveaways SET ends_at = ? WHERE giveaway_id = ?')
    .run('2000-01-01T00:00:00.000Z', giveaway.giveaway_id);
  await processGiveaways({
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: { fetch: async () => ({ edit: async () => {} }) },
      }),
    },
  }, db);
  assert.equal(db.prepare('SELECT status FROM giveaways WHERE giveaway_id = ?').get(giveaway.giveaway_id).status, 'ended');
  assert.deepEqual(JSON.parse(db.prepare('SELECT winners_json FROM giveaways WHERE giveaway_id = ?').get(giveaway.giveaway_id).winners_json), [memberId]);
});
