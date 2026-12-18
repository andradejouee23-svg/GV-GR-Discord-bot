const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { handleStaffCommand } = require('../src/commands/staff');
const { getConfigValue } = require('../src/utils/discord');

const channelId = '1666064708795306156';

function openStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-staff-config-'));
  const db = createDatabase(path.join(directory, 'staff-config.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function channelConfigInteraction(values) {
  return {
    commandName: 'staffconfig',
    guildId: '1551269087492047058',
    guild: { ownerId: 'manager-id' },
    user: { id: 'manager-id' },
    member: { id: 'manager-id', roles: { cache: new Map() } },
    options: {
      getSubcommand: () => 'channel',
      getString: (name) => values[name] ?? null,
      getBoolean: (name) => values[name] ?? null,
      getChannel: () => ({ id: channelId }),
    },
    reply: async (payload) => payload,
  };
}

test('staffconfig channel updates welcome button destination, label, emoji, and enabled state', async (t) => {
  const db = openStore(t);
  const response = await handleStaffCommand(channelConfigInteraction({
    setting: 'SERVER_RULES_CHANNEL_ID',
    'button-label': 'Community Guidelines',
    'button-emoji': '🛡️',
    'button-enabled': false,
  }), { db });

  assert.match(response.content, /Community Guidelines/);
  assert.equal(getConfigValue(db, 'SERVER_RULES_CHANNEL_ID'), channelId);
  assert.equal(getConfigValue(db, 'WELCOME_RULES_BUTTON_LABEL'), 'Community Guidelines');
  assert.equal(getConfigValue(db, 'WELCOME_RULES_BUTTON_EMOJI'), '🛡️');
  assert.equal(getConfigValue(db, 'WELCOME_RULES_BUTTON_ENABLED'), false);
});
