const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { setConfigValue } = require('../src/utils/discord');
const { handleEmergencyCommand } = require('../src/commands/emergencyRecovery');

test('emergency status is management-only and reports database health', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-emergency-'));
  const db = createDatabase(path.join(directory, 'emergency.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const roleId = '1666064708795306158';
  setConfigValue(db, 'role_management', [roleId]);
  const guild = {
    ownerId: 'owner',
    members: {
      fetch: async () => ({ id: 'manager', roles: { cache: new Map([[roleId, {}]]) } }),
    },
  };
  const status = await handleEmergencyCommand({
    commandName: 'emergency',
    guild,
    guildId: '1551269087492047058',
    user: { id: 'manager' },
    member: { id: 'manager', roles: { cache: new Map([[roleId, {}]]) } },
    options: { getSubcommand: () => 'status' },
    reply: async (payload) => payload,
  }, { db, client: { user: { tag: 'GV GR#2367' } } });
  assert.match(status.content, /Recovery Status/);
  assert.match(status.content, /SQLite check: \*\*ok\*\*/);
});
