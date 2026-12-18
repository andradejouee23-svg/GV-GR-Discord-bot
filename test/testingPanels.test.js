const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { setConfigValue } = require('../src/utils/discord');
const {
  addOrUpdateTestingQuestion,
  createTestingPanel,
  handleTestingPanelAnswer,
  handleTestingPanelButton,
  handleTestingPanelLinkedButton,
  handleTestingPanelModal,
  linkTestingPanel,
  openTestingPanelById,
  setTestingPanelEnabled,
  testingPanelDetailsPayload,
} = require('../src/commands/testingPanels');

const guildId = '1551269087492047058';
const managerId = '1666064708795306156';
const memberId = '1666064708795306157';
const roleId = '1666064708795306158';
const channelId = '1666064708795306159';

function openStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-testing-panels-'));
  const db = createDatabase(path.join(directory, 'testing-panels.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function openReopenStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-testing-panel-reopen-'));
  const filename = path.join(directory, 'testing-panels.sqlite');
  let db = createDatabase(filename);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    get db() { return db; },
    reopen() {
      db.close();
      db = createDatabase(filename);
      return db;
    },
  };
}

function managerGuild() {
  return {
    ownerId: 'owner',
    members: {
      fetch: async () => ({ id: managerId, roles: { cache: new Map([[roleId, {}]]) } }),
    },
  };
}

test('dedicated Testing Panel validates enablement, links, grades, and persists submissions', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [roleId]);
  const panelId = createTestingPanel(db, guildId, managerId, {
    title: 'GV GR Knowledge Test',
    description: 'Choose the correct answer.',
    titleDivider: true,
    descriptionDivider: true,
    passingScore: 2,
  });
  assert.match(setTestingPanelEnabled(db, panelId, guildId, true).error, /results channel/i);
  db.prepare('UPDATE testing_panels SET results_channel_id = ? WHERE panel_id = ?').run(channelId, panelId);
  assert.match(setTestingPanelEnabled(db, panelId, guildId, true).error, /Add at least one question/i);
  for (const [title, correct] of [['Question 1', 1], ['Question 2', 0]]) {
    assert.ok(addOrUpdateTestingQuestion(db, panelId, null, {
      title,
      description: 'Choose one.',
      answers: [
        { label: 'A', emoji: '', style: 'primary' },
        { label: 'B', emoji: '', style: 'secondary' },
        { label: 'C', emoji: '', style: 'success' },
        { label: 'D', emoji: '', style: 'danger' },
      ],
      correctAnswer: correct,
    }).questionId);
  }
  assert.deepEqual(setTestingPanelEnabled(db, panelId, guildId, true), { enabled: true });
  assert.equal(db.prepare('SELECT enabled FROM testing_panels WHERE panel_id = ?').get(panelId).enabled, 1);
  assert.equal(linkTestingPanel(db, guildId, 'gv:vehicle:register', panelId, managerId).componentId, 'gv:vehicle:register');
  const linked = await handleTestingPanelLinkedButton({
    guildId,
    customId: 'gv:vehicle:register',
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db });
  assert.ok(linked.components[0].components.length);

  const opened = await openTestingPanelById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db }, panelId);
  assert.equal(opened.components[0].components.length, 4);
  const draftId = opened.components[0].components[0].data.custom_id.split(':')[3];
  const firstQuestionId = opened.components[0].components[0].data.custom_id.split(':')[4];
  const first = await handleTestingPanelAnswer({
    customId: `gv:testing_panel:answer:${draftId}:${firstQuestionId}:1`,
    guildId,
    user: { id: memberId },
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db });
  assert.match(first.embeds[0].data.description, /Question 2 of 2/);
  const secondQuestionId = first.components[0].components[0].data.custom_id.split(':')[4];
  const sent = [];
  const completed = await handleTestingPanelAnswer({
    customId: `gv:testing_panel:answer:${draftId}:${secondQuestionId}:0`,
    guildId,
    user: { id: memberId },
    guild: managerGuild(),
    client: { channels: { fetch: async () => ({ isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: 'result-message' }; } }) } },
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db });
  assert.match(completed.content, /PASSED/);
  const submission = db.prepare('SELECT * FROM testing_panel_submissions WHERE panel_id = ?').get(panelId);
  assert.equal(submission.result_score, 2);
  assert.equal(submission.result_status, 'passed');
  assert.equal(sent.length, 1);
  assert.match(sent[0].embeds[0].data.description, /Score:/);
});

test('Testing Panel management opens create, settings, and question modals', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [roleId]);
  const create = await handleTestingPanelButton({
    customId: 'mgmt:testing:create',
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(create.toJSON().custom_id, 'mgmt:testing:modal:create');
  const panelId = createTestingPanel(db, guildId, managerId, { title: 'Settings Test', passingScore: 1 });
  const settings = await handleTestingPanelButton({
    customId: `mgmt:testing:settings:${panelId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(settings.toJSON().custom_id, `mgmt:testing:modal:settings:${panelId}`);
  const question = await handleTestingPanelButton({
    customId: `mgmt:testing:add:${panelId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(question.toJSON().custom_id, `mgmt:testing:modal:question:${panelId}:new`);
  assert.ok(testingPanelDetailsPayload(db, panelId).components.length);
});

test('Testing Panel enabled state survives database reopen', (t) => {
  const store = openReopenStore(t);
  const panelId = createTestingPanel(store.db, guildId, managerId, {
    title: 'Persistent Test',
    passingScore: 1,
  });
  store.db.prepare('UPDATE testing_panels SET results_channel_id = ? WHERE panel_id = ?').run(channelId, panelId);
  addOrUpdateTestingQuestion(store.db, panelId, null, {
    title: 'Persistent question',
    answers: [
      { label: 'A', emoji: '', style: 'primary' },
      { label: 'B', emoji: '', style: 'secondary' },
      { label: 'C', emoji: '', style: 'success' },
      { label: 'D', emoji: '', style: 'danger' },
    ],
    correctAnswer: 0,
  });
  assert.deepEqual(setTestingPanelEnabled(store.db, panelId, guildId, true), { enabled: true });
  const reopened = store.reopen();
  assert.equal(reopened.prepare('SELECT enabled FROM testing_panels WHERE panel_id = ?').get(panelId).enabled, 1);
});
