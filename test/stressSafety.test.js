const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { acquireEditLock, releaseEditLock } = require('../src/utils/editLocks');
const { addSocialChannel } = require('../src/commands/socialUpdates');

test('stress: database reopen preserves social ping roles and 100 competing editors produce one lock winner', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-stress-'));
  const filename = path.join(directory, 'stress.sqlite');
  let db = createDatabase(filename);

  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const channelKey = addSocialChannel(
    db,
    '1551269087492047058',
    'youtube',
    'https://www.youtube.com/channel/UC123456789012345678901',
    'Stress Channel',
    '1666064708795306158',
    '',
    'https://cdn.example.com/avatar.png',
    '1666064708795306161',
    '1666064708795306162',
  );

  db.close();
  db = createDatabase(filename);

  const saved = db.prepare('SELECT * FROM social_channels WHERE channel_key = ?').get(channelKey);
  assert.equal(saved.stream_ping_role_id, '1666064708795306161');
  assert.equal(saved.video_ping_role_id, '1666064708795306162');

  const winners = [];
  for (let index = 0; index < 100; index += 1) {
    const actorId = `stress-actor-${index.toString().padStart(3, '0')}`;
    const result = acquireEditLock(db, 'stress_panel', 'b'.repeat(32), actorId);
    if (result.acquired) winners.push(actorId);
  }
  assert.equal(winners.length, 1);

  assert.equal(releaseEditLock(db, 'stress_panel', 'b'.repeat(32), winners[0]), true);
  const retry = acquireEditLock(db, 'stress_panel', 'b'.repeat(32), '300000000000000000');
  assert.equal(retry.acquired, true);
});

test('stress: 50-billion economy and repeated account resets remain SQLite-safe', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-economy-stress-'));
  const db = createDatabase(path.join(directory, 'economy.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO economy_accounts
      (user_id, wallet_balance, bank_balance, lifetime_earnings, total_spent, total_transferred, created_at)
    VALUES (?, ?, ?, 0, 0, 0, ?)
  `);
  const reset = db.transaction(() => {
    for (let index = 0; index < 1000; index += 1) {
      insert.run(`stress-${index}`, 50_000_000_000, 50_000_000_000, now);
    }
    return db.prepare('UPDATE economy_accounts SET wallet_balance = 0, bank_balance = 0').run().changes;
  });

  assert.equal(reset(), 1000);
  const remaining = db.prepare(
    'SELECT COUNT(*) AS count FROM economy_accounts WHERE wallet_balance != 0 OR bank_balance != 0',
  ).get();
  assert.equal(remaining.count, 0);
});
