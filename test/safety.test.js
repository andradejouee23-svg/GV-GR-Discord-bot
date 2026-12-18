const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { EmbedBuilder } = require('discord.js');
const { createDatabase } = require('../src/database');
const { handleSafetyCommand, submitReport, updateReport } = require('../src/commands/safety');
const { setConfigValue } = require('../src/utils/discord');

function databaseFixture(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-safety-'));
  const db = createDatabase(path.join(directory, 'safety.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  setConfigValue(db, 'STAFF_LOG_CHANNEL_ID', null);
  setConfigValue(db, 'STAFF_ACTIVITY_CHANNEL_ID', null);
  return db;
}

test('player report submission persists privately delivered reports and acknowledges delivery', async (t) => {
  const db = databaseFixture(t);
  const reportChannelId = '1551269087492047058';
  setConfigValue(db, 'REPORT_CHANNEL_ID', reportChannelId);
  let delivered;
  let reply;
  const ctx = { db };
  const interaction = {
    user: { id: 'reporter', username: 'Reporter' },
    fields: {
      getTextInputValue: (key) => ({
        player: 'Target',
        reason: 'Safety concern',
        description: 'A report with details.',
        evidence: '',
      })[key],
    },
    client: {
      channels: {
        fetch: async (id) => {
          assert.equal(id, reportChannelId);
          return {
            isTextBased: () => true,
            send: async (payload) => {
              delivered = payload;
              return { channelId: reportChannelId, id: 'report-message' };
            },
          };
        },
      },
    },
    reply: async (payload) => { reply = payload; },
  };

  await submitReport(interaction, ctx);

  const saved = db.prepare('SELECT * FROM reports').get();
  assert.equal(saved.reporter_id, 'reporter');
  assert.equal(saved.reported_player, 'Target');
  assert.equal(saved.status, 'pending');
  assert.equal(saved.channel_id, reportChannelId);
  assert.equal(saved.message_id, 'report-message');
  assert.equal(delivered.embeds.length, 1);
  assert.equal(delivered.components.length, 1);
  assert.match(reply.content, /sent privately to staff/);
  assert.equal(reply.ephemeral, true);
});

test('only configured management can update report status', async (t) => {
  const db = databaseFixture(t);
  const managerRoleId = '1556064708795306157';
  setConfigValue(db, 'role_management', [managerRoleId]);
  const reportId = Number(db.prepare(`
    INSERT INTO reports (reporter_id, reporter_name, reported_player, reason, description, evidence, created_at, updated_at)
    VALUES ('reporter', 'Reporter', 'Target', 'Reason', 'Description', '', '2026-01-01', '2026-01-01')
  `).run().lastInsertRowid);
  const ctx = { db };
  let response;
  const unauthorized = {
    customId: `gv:report:${reportId}:resolved`,
    guild: { members: { fetch: async () => ({ id: 'member', roles: { cache: new Map() } }) } },
    user: { id: 'member' },
    reply: async (payload) => { response = payload; },
  };

  await updateReport(unauthorized, ctx);

  assert.match(response.content, /Only configured management roles/);
  assert.equal(db.prepare('SELECT status FROM reports WHERE id = ?').get(reportId).status, 'pending');

  let updated;
  const authorized = {
    ...unauthorized,
    guild: {
      members: {
        fetch: async () => ({ id: 'manager', roles: { cache: new Map([[managerRoleId, {}]]) } }),
      },
    },
    user: { id: 'manager', username: 'Manager' },
    message: { embeds: [deliveredEmbed()] },
    update: async (payload) => { updated = payload; },
  };
  await updateReport(authorized, ctx);

  assert.equal(db.prepare('SELECT status FROM reports WHERE id = ?').get(reportId).status, 'resolved');
  assert.equal(db.prepare('SELECT reviewer_id FROM reports WHERE id = ?').get(reportId).reviewer_id, 'manager');
  assert.equal(updated.components[0].components[0].data.disabled, true);
});

function deliveredEmbed() {
  return new EmbedBuilder().setTitle('Player Report').setDescription('Report details.');
}
