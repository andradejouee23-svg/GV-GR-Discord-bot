const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { setConfigValue, getConfigValue } = require('../src/utils/discord');

test('persistent migration copies legacy data once and never replaces an existing persistent database', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-database-persistence-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const legacyPath = path.join(directory, 'legacy.sqlite');
  const persistentPath = path.join(directory, 'persistent.sqlite');

  const legacy = createDatabase(legacyPath);
  setConfigValue(legacy, 'preserved_setting', 'saved-before-migration');
  legacy.close();

  const oldDatabasePath = process.env.DATABASE_PATH;
  const oldLegacyPath = process.env.LEGACY_DATABASE_PATH;
  process.env.DATABASE_PATH = persistentPath;
  process.env.LEGACY_DATABASE_PATH = legacyPath;
  t.after(() => {
    if (oldDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = oldDatabasePath;
    if (oldLegacyPath === undefined) delete process.env.LEGACY_DATABASE_PATH;
    else process.env.LEGACY_DATABASE_PATH = oldLegacyPath;
  });

  const migrated = createDatabase(persistentPath);
  assert.equal(migrated._gvStorageVerification.migrated, true);
  assert.equal(getConfigValue(migrated, 'preserved_setting'), 'saved-before-migration');
  assert.equal(migrated.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  setConfigValue(migrated, 'persistent_setting', 'persistent-wins');
  migrated.close();

  const legacyWithDifferentData = createDatabase(legacyPath);
  setConfigValue(legacyWithDifferentData, 'preserved_setting', 'changed-in-legacy');
  legacyWithDifferentData.close();

  const reopenedPersistent = createDatabase(persistentPath);
  assert.equal(reopenedPersistent._gvStorageVerification.migrated, false);
  assert.equal(getConfigValue(reopenedPersistent, 'persistent_setting'), 'persistent-wins');
  assert.equal(getConfigValue(reopenedPersistent, 'preserved_setting'), 'saved-before-migration');
  reopenedPersistent.close();
});
