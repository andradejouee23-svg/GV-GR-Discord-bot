const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { acquireEditLock, releaseEditLock } = require('../src/utils/editLocks');
const { convertEmbedPayload } = require('../src/utils/panelLayout');
const { EmbedBuilder, MessageFlags } = require('discord.js');

test('panel edit locks prevent a second manager from opening the same editor', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-edit-locks-'));
  const db = createDatabase(path.join(directory, 'locks.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const now = new Date('2026-12-23T15:00:00.000Z');
  const first = acquireEditLock(db, 'custom_panel', 'a'.repeat(32), '111111111111111111', now);
  assert.equal(first.acquired, true);

  const second = acquireEditLock(db, 'custom_panel', 'a'.repeat(32), '222222222222222222', now);
  assert.equal(second.acquired, false);
  assert.equal(second.actorId, '111111111111111111');

  assert.equal(releaseEditLock(db, 'custom_panel', 'a'.repeat(32), '222222222222222222'), false);
  assert.equal(releaseEditLock(db, 'custom_panel', 'a'.repeat(32), '111111111111111111'), true);

  const retry = acquireEditLock(db, 'custom_panel', 'a'.repeat(32), '222222222222222222', now);
  assert.equal(retry.acquired, true);
});

test('legacy embeds are converted before refreshing a Components V2 interaction', () => {
  const embed = new EmbedBuilder()
    .setTitle('Updated panel')
    .setDescription('Updated description');
  const converted = convertEmbedPayload({
    embeds: [embed],
    components: [],
  }, 'outside', {});

  assert.equal(Boolean(converted.flags & MessageFlags.IsComponentsV2), true);
  assert.equal('embeds' in converted, false);
  assert.ok(converted.components.length > 0);
});
