const assert = require('node:assert/strict');
const { mkdtempSync, readdirSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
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
  assert.ok(status.embeds?.length >= 2);
  assert.match(status.embeds[0].data.description, /Database:/);
  assert.match(status.embeds[0].data.description, /SQLite check: \*\*ok\*\*/);
});

test('emergency reset, panel reload, and settings reload subcommands are reachable', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-emergency-actions-'));
  const db = createDatabase(path.join(directory, 'emergency.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const roleId = '1666064708795306158';
  const managerId = '1666064708795306156';
  const guildId = '1551269087492047058';
  setConfigValue(db, 'role_management', [roleId]);
  const member = { id: managerId, roles: { cache: new Map([[roleId, {}]]) } };
  const guild = { ownerId: managerId, members: { fetch: async () => member } };
  const interaction = (action) => ({
    commandName: 'emergency',
    guild,
    guildId,
    user: { id: managerId },
    member,
    options: { getSubcommand: () => action },
    reply: async (payload) => payload,
  });

  const restCalls = [];
  const reset = await handleEmergencyCommand(interaction('reset-commands'), {
    db,
    rest: { put: async (...args) => restCalls.push(args) },
  });
  assert.match(reset.content, /re-registered/);
  assert.equal(restCalls.length, 1);
  assert.match(restCalls[0][0], /guilds\/1551269087492047058\/commands$/);
  assert.ok(Array.isArray(restCalls[0][1].body));

  const panelReload = await handleEmergencyCommand(interaction('reload-panels'), {
    db,
    client: { channels: { fetch: async () => null }, guilds: { cache: new Map() } },
  });
  assert.match(panelReload.content, /Panel reload complete/);

  const settingsReload = await handleEmergencyCommand(interaction('reload-settings'), { db });
  assert.match(settingsReload.content, /Settings reloaded from SQLite/);
  assert.match(settingsReload.content, /Database check: \*\*ok\*\*/);

  const restartPreview = await handleEmergencyCommand({
    ...interaction('restart'),
    options: { getSubcommand: () => 'restart', getBoolean: () => false },
  }, { db });
  assert.match(restartPreview.content, /Set confirm:true/);
});

test('database startup backup is readable and passes SQLite integrity checks', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-startup-backup-'));
  const db = createDatabase(path.join(directory, 'audit.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const backupDirectory = path.join(directory, 'backups');
  const backups = readdirSync(backupDirectory).filter((filename) => filename.endsWith('.sqlite'));
  assert.equal(backups.length, 1);

  const backup = new Database(path.join(backupDirectory, backups[0]));
  try {
    assert.deepEqual(backup.pragma('quick_check'), [{ quick_check: 'ok' }]);
    assert.deepEqual(backup.pragma('foreign_key_check'), []);
    assert.ok(backup.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'").get().count > 0);
  } finally {
    backup.close();
  }
});
