const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const {
  answerPageModal,
  handleLinkedFormButton,
  handleFormReviewButton,
  questionRows,
  setFormEnabled,
  startFormDraft,
  submitFormPage,
} = require('../src/commands/universalForms');
const { applicationPanelPayload } = require('../src/commands/applications');
const {
  handleApplicationsDashboardButton,
  handleApplicationsDashboardChannelSelect,
  handleApplicationsCommand,
  openApplicationsManagementDashboard,
} = require('../src/commands/applications');
const { getConfigValue, setConfigValue } = require('../src/utils/discord');

const guildId = '1551269087492047058';
const memberId = '1666064708795306157';
const managerId = '1666064708795306158';
const reviewChannelId = '1666064708795306159';

function openStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-applications-'));
  const db = createDatabase(path.join(directory, 'applications.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function interactionFields(questions, { wrongAnswer = false, wrongAnswerCount = 0, page = 0, roblox = 'GVPlayer', discord = 'GVPlayer#0001' } = {}) {
  return {
    getTextInputValue: (id) => {
      const question = questions[Number(id.slice(1))];
      return question.label === 'Roblox username' ? roblox
        : question.label === 'Discord username' ? discord
          : `Answer for ${question.label}`;
    },
    getRadioGroup: (id) => {
      const question = questions[Number(id.slice(1))];
      if (question.correct_option == null) return '0';
      const shouldBeWrong = wrongAnswer || page < wrongAnswerCount;
      const index = shouldBeWrong ? (question.correct_option + 1) % question.options.length : question.correct_option;
      return String(index);
    },
    getStringSelectValues: () => [],
  };
}

async function submitAllAnswers(db, form, userId, client, options = {}) {
  const draft = startFormDraft(db, form, userId);
  const questions = draft.questions;
  const pageSize = form.workflow_type === 'atsv' ? 1 : 5;
  const pageCount = Math.ceil(questions.length / pageSize);
  let modal = answerPageModal(form, questions, draft);
  let result;
  for (let page = 0; page < pageCount; page += 1) {
    const pageQuestions = questions.slice(page * pageSize, (page + 1) * pageSize);
    const customId = `gv:form:submit:${draft.draft_id}:${page}`;
    result = await submitFormPage({
      customId,
      guildId,
      user: { id: userId },
      client,
      fields: interactionFields(pageQuestions, { ...options, page }),
      showModal: async (nextModal) => nextModal,
      reply: async (payload) => payload,
    }, { db, client });
    if (page + 1 < pageCount) {
      modal = result;
      assert.match(modal.data.custom_id, new RegExp(`:${page + 1}$`));
    }
  }
  return result;
}

function reviewGuild() {
  return {
    members: {
      me: {
        permissions: { has: () => true },
        roles: { highest: { comparePositionTo: () => 1 } },
      },
      fetch: async (userId) => ({
        id: userId,
        roles: {
          cache: new Map(userId === managerId ? [[managerId, {}]] : []),
          add: async () => {},
        },
      }),
    },
    roles: {
      fetch: async (id) => ({
        id,
        name: 'Driver License',
        managed: false,
        permissions: { has: () => false },
      }),
    },
  };
}

test('seeded ATSV form scores server-side, certifies passes, and routes all results for review', async (t) => {
  const db = openStore(t);
  const atsv = db.prepare("SELECT * FROM universal_forms WHERE workflow_type = 'atsv'").get();
  assert.ok(atsv);
  assert.equal(atsv.passing_score, 8);
  assert.equal(db.prepare('SELECT form_id FROM universal_form_button_links WHERE component_id = ?')
    .get('gv:application:atsv').form_id, atsv.form_id);
  assert.match(setFormEnabled(db, atsv.form_id, true).error, /private review channel/);
  db.prepare('UPDATE universal_forms SET destination_channel_id = ? WHERE form_id = ?').run(reviewChannelId, atsv.form_id);
  assert.deepEqual(setFormEnabled(db, atsv.form_id, true), { enabled: true });
  const firstDraft = startFormDraft(db, atsv, 'one-question-at-a-time');
  assert.equal(firstDraft.questions.length, 10);
  assert.equal(answerPageModal(atsv, firstDraft.questions, firstDraft).toJSON().components.length, 1);

  const sent = [];
  const channel = { isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: `review-${sent.length}` }; } };
  const client = {
    channels: { fetch: async () => channel },
    users: { fetch: async () => ({ send: async () => {} }) },
  };

  const passed = await submitAllAnswers(db, { ...atsv }, memberId, client, { wrongAnswerCount: 2 });
  assert.match(passed.content, /passed with 8\/10/);
  assert.match(passed.content, /private staff-review record has been opened/);
  assert.equal(db.prepare('SELECT status, result_score, result_status FROM universal_form_submissions ORDER BY created_at DESC LIMIT 1')
    .get().status, 'accepted');
  assert.deepEqual(db.prepare('SELECT certification_type, status FROM driver_certifications WHERE user_id = ?')
    .get(memberId), { certification_type: 'atsv', status: 'active' });
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /ATSV staff-review ticket • automatically certified/);

  const failedUser = '1666064708792047060';
  const failed = await submitAllAnswers(db, { ...atsv }, failedUser, client, { wrongAnswerCount: 3 });
  assert.match(failed.content, /staff have been notified/);
  const failedSubmission = db.prepare('SELECT * FROM universal_form_submissions WHERE user_id = ?').get(failedUser);
  assert.equal(failedSubmission.result_score, 7);
  assert.equal(failedSubmission.result_status, 'failed');
  assert.equal(failedSubmission.status, 'reviewing');
  assert.equal(sent.length, 2);
  assert.match(sent[1].embeds[0].data.description, /7\/10 \(failed\)/);

  setConfigValue(db, 'ATSV_RETRY_COOLDOWN_MINUTES', 60);
  const retryBlocked = await handleLinkedFormButton({
    inGuild: () => true,
    guildId,
    customId: 'gv:application:atsv',
    user: { id: failedUser },
    reply: async (payload) => payload,
  }, { db });
  assert.match(retryBlocked.content, /retake the ATSV assessment/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_drafts WHERE user_id = ?').get(failedUser).count, 0);
});

test('driver application requires staff approval before certification and police can verify privately', async (t) => {
  const db = openStore(t);
  const form = db.prepare("SELECT * FROM universal_forms WHERE workflow_type = 'driver_license'").get();
  assert.equal(questionRows(db, form.form_id).length, 12);
  db.prepare('UPDATE universal_forms SET destination_channel_id = ? WHERE form_id = ?').run(reviewChannelId, form.form_id);
  assert.deepEqual(setFormEnabled(db, form.form_id, true), { enabled: true });
  setConfigValue(db, 'role_management', [managerId]);

  const sent = [];
  const client = {
    channels: { fetch: async () => ({ isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: 'driver-review' }; } }) },
    users: { fetch: async () => ({ send: async () => {} }) },
  };
  const reply = await submitAllAnswers(db, { ...form }, memberId, client);
  assert.match(reply.content, /Management must review/);
  const submission = db.prepare('SELECT * FROM universal_form_submissions WHERE form_id = ? AND user_id = ?')
    .get(form.form_id, memberId);
  assert.equal(submission.status, 'pending');
  assert.equal(submission.result_score, 10);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM driver_certifications WHERE user_id = ?').get(memberId).count, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0].embeds[0].data.fields.find((field) => field.name === 'Driver License approval check').value,
    /valid driver license privately and confirm active vehicle insurance/);
  setConfigValue(db, 'role_driver_license', ['driver-license-role-id']);
  assert.equal(db.prepare('SELECT 1 FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?')
    .get(guildId, memberId), undefined);

  const accepted = await handleFormReviewButton({
    customId: `gv:formreview:${submission.submission_id}:accepted`,
    guildId,
    guild: reviewGuild(),
    user: { id: managerId },
    client,
    reply: async (payload) => { throw new Error(`Unexpected review reply: ${payload.content}`); },
    update: async (payload) => payload,
  }, { db });
  assert.match(accepted.embeds[0].data.description, /ACCEPTED/);
  assert.equal(db.prepare('SELECT certification_type, issued_by FROM driver_certifications WHERE user_id = ?')
    .get(memberId).issued_by, managerId);

  const now = new Date().toISOString();
  const paidUntil = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO vehicle_insurance_memberships
      (guild_id, user_id, status, fee, paid_until, next_charge_at, created_at, updated_at)
    VALUES (?, ?, 'active', 250, ?, ?, ?, ?)
  `).run(guildId, memberId, paidUntil, paidUntil, now, now);

  const atsvPanel = applicationPanelPayload('atsv');
  assert.equal(atsvPanel.components[0].components[0].data.custom_id, 'gv:application:atsv');
  assert.match(atsvPanel.embed.data.description, /8\/10/);
  assert.match(atsvPanel.embed.data.fields.find((field) => field.name.includes('Vehicle Restrictions')).name, /not State Law/i);
  assert.match(atsvPanel.embed.data.fields.find((field) => field.name.includes('Vehicle Restrictions')).value, /RVs are not globally restricted/i);
  const driverPanel = applicationPanelPayload('driver_license');
  assert.equal(driverPanel.components[0].components[0].data.custom_id, 'gv:application:driver_license');
  assert.match(driverPanel.embed.data.fields.find((field) => field.name === '🪪 Driver License').value,
    /Staff verify the document privately/);
  assert.match(driverPanel.embed.data.fields.find((field) => field.name === '🚘 Vehicle Insurance').value,
    /active, paid 48-hour vehicle insurance membership/i);
  assert.match(driverPanel.embed.data.fields.find((field) => field.name === '✅ Certification Status').value,
    /Driver License and Vehicle Insurance are checked and displayed separately/);
});

test('management dashboard links application setup and publishes the selected panel', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerId]);
  const guild = {
    members: {
      me: {},
      fetch: async (userId) => ({ id: userId, roles: { cache: new Map(userId === managerId ? [[managerId, {}]] : []) } }),
    },
  };
  const channel = {
    id: reviewChannelId,
    type: 0,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async () => ({ id: 'atsv-panel-message' }),
    messages: { fetch: async () => null },
  };
  const client = {
    user: { id: 'applications-bot' },
    channels: { fetch: async () => channel },
    guilds: { cache: { get: () => guild }, fetch: async () => guild },
  };
  const baseInteraction = {
    guildId,
    guild,
    client,
    user: { id: managerId },
    reply: async (payload) => payload,
    update: async (payload) => payload,
  };

  const dashboard = await openApplicationsManagementDashboard(baseInteraction, { db });
  const buttonIds = dashboard.components.flatMap((row) => row.components).map((button) => button.toJSON().custom_id);
  assert.ok(buttonIds.includes('mgmt:applications:forms'));
  assert.ok(buttonIds.includes('mgmt:applications:publish:atsv'));

  const chooseChannel = await handleApplicationsDashboardButton({
    ...baseInteraction,
    customId: 'mgmt:applications:publish:atsv',
  }, { db });
  assert.equal(chooseChannel.components[0].components[0].toJSON().custom_id, 'mgmt:applications:channel:atsv');

  const published = await handleApplicationsDashboardChannelSelect({
    ...baseInteraction,
    customId: 'mgmt:applications:channel:atsv',
    values: [reviewChannelId],
    options: { getChannel: () => null },
  }, { db, config: require('../config') });
  assert.match(published.content, /ATSV panel posted or refreshed/);
  assert.equal(require('../src/utils/discord').getConfigValue(db, 'ATSV_PANEL_CHANNEL_ID'), reviewChannelId);
});

test('management configures the ATSV retry cooldown', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerId]);
  const reply = await handleApplicationsCommand({
    commandName: 'applications',
    options: {
      getSubcommand: () => 'retry-policy',
      getInteger: () => 45,
    },
    guild: reviewGuild(),
    user: { id: managerId },
    reply: async (payload) => payload,
  }, { db });
  assert.match(reply.content, /45 minutes/);
  assert.equal(getConfigValue(db, 'ATSV_RETRY_COOLDOWN_MINUTES'), 45);
});
