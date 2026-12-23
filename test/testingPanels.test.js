const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { createDatabase } = require('../src/database');
const { MessageFlags } = require('discord.js');
const { setConfigValue } = require('../src/utils/discord');
const {
  addOrUpdateTestingQuestion,
  configureTestingPanel,
  configureTestingPanelPresentation,
  configureTestingQuestionImage,
  createTestingPanel,
  handleTestingPanelAnswer,
  handleTestingResultPublishButton,
  handleTestingPanelButton,
  handleTestingPanelLinkedButton,
  handleTestingPanelModal,
  linkTestingPanel,
  openTestingPanelById,
  setTestingPanelEnabled,
  testingPanelDetailsPayload,
  testingResultPayload,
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

function answerButtons(payload) {
  return payload.components[0].components
    .flatMap((component) => component.components ?? [])
    .filter((component) => component.data?.custom_id?.startsWith('gv:testing_panel:answer:'));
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
  assert.deepEqual(configureTestingPanelPresentation(db, panelId, guildId, {
    titleImageUrl: '',
    descriptionImageUrl: '',
    passMessage: 'Great job!',
    failMessage: 'Please review and try again.',
    titleDivider: true,
    descriptionDivider: true,
  }), { ok: true });
  assert.deepEqual(configureTestingPanel(db, panelId, guildId, {
    title: 'GV GR Knowledge Test',
    description: 'Choose the correct answer.',
    passingScore: 2,
    resultsChannelId: channelId,
    passRoleId: roleId,
  }), { ok: true });
  const savedDividers = db.prepare('SELECT title_divider, description_divider FROM testing_panels WHERE panel_id = ?').get(panelId);
  assert.equal(savedDividers.title_divider, 1);
  assert.equal(savedDividers.description_divider, 1);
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
  assert.equal(opened.flags, MessageFlags.IsComponentsV2);
  assert.equal(answerButtons(opened).length, 4);
  const draftId = answerButtons(opened)[0].data.custom_id.split(':')[3];
  const firstQuestionId = answerButtons(opened)[0].data.custom_id.split(':')[4];
  const first = await handleTestingPanelAnswer({
    customId: `gv:testing_panel:answer:${draftId}:${firstQuestionId}:1`,
    guildId,
    user: { id: memberId },
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db });
  assert.match(JSON.stringify(first.components[0].toJSON()), /Question 2 of 2/);
  const secondQuestionId = answerButtons(first)[0].data.custom_id.split(':')[4];
  const sent = [];
  const grantedRoles = [];
  const events = [];
  const completedInteraction = {
    customId: `gv:testing_panel:answer:${draftId}:${secondQuestionId}:0`,
    guildId,
    user: { id: memberId },
    guild: {
      roles: { fetch: async (id) => ({ id }) },
      members: {
        fetch: async () => ({ roles: { add: async (role) => grantedRoles.push(role.id) } }),
        me: {
          permissions: { has: () => true },
          roles: { highest: { comparePositionTo: () => 1 } },
        },
      },
    },
    client: { channels: { fetch: async () => ({ isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: 'result-message' }; } }) } },
    deferred: false,
    deferUpdate: async () => { completedInteraction.deferred = true; events.push('defer'); },
    editReply: async (payload) => { events.push('editReply'); return payload; },
    update: async (payload) => { events.push('update'); return payload; },
    reply: async (payload) => payload,
  };
  const completed = await handleTestingPanelAnswer(completedInteraction, { db });
  assert.equal(completed.flags, MessageFlags.IsComponentsV2);
  const completedPanel = completed.components[0].toJSON();
  assert.match(JSON.stringify(completedPanel), /Test Passed|PASSED/);
  assert.match(JSON.stringify(completedPanel), /Great job!/);
  assert.match(JSON.stringify(completedPanel), /Publish Your Results/);
  assert.match(JSON.stringify(completedPanel), /Take Test Again/);
  assert.match(JSON.stringify(completedPanel), /See Status/);
  assert.ok(completedPanel.components.filter((component) => component.type === 14).length >= 1);
  assert.equal(completedPanel.components.at(-1).type, 1);
  const privateRetake = completedPanel.components.at(-1).components
    .find((component) => component.custom_id === `gv:testing_panel:retake:${panelId}`);
  assert.equal(privateRetake.label, 'Take Test Again');
  assert.equal(privateRetake.style, require('discord.js').ButtonStyle.Primary);
  assert.equal(completedPanel.components.at(-2).type, 14);
  const publishCustomId = completedPanel.components.at(-1).components
    .find((component) => component.custom_id?.startsWith('gv:testing_result:publish:'))?.custom_id;
  assert.ok(publishCustomId);
  assert.deepEqual(events, ['defer', 'editReply']);
  const submission = db.prepare('SELECT * FROM testing_panel_submissions WHERE panel_id = ?').get(panelId);
  assert.equal(submission.result_score, 2);
  assert.equal(submission.result_status, 'passed');
  assert.equal(sent.length, 1);
  assert.match(sent[0].embeds[0].data.description, /Score:/);
  assert.deepEqual(grantedRoles, [roleId]);

  setConfigValue(db, 'VEHICLE_MEDIA_CHANNEL_ID', channelId);
  db.prepare(`
    INSERT INTO panel_editor_configs
      (panel_key, title, description, footer_text, author_text, color_hex,
       header_image_url, header_image_alt_text, header_image_position,
       image_divider_enabled, title_divider_enabled, button_divider_enabled,
       button_position, fields_json, fields_replace, button_labels_json,
       updated_by, updated_at)
    VALUES ('testing_pass_result', 'Updated Pass Panel', 'The new pass template is visible.',
      '', '', '#36A765', '', '', 'top', 0, 0, 0, 'inside', '[]', 0, '[]', ?, ?)
  `).run(memberId, new Date().toISOString());
  const publicPosts = [];
  const publisher = {
    customId: publishCustomId,
    guildId,
    guild: { members: { me: {} } },
    user: { id: memberId },
    client: { channels: { fetch: async (id) => ({
      id,
      guildId,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async (payload) => { publicPosts.push(payload); return { id: 'public-panel-result' }; },
    }) } },
    reply: async (payload) => payload,
  };
  const publishReply = await handleTestingResultPublishButton(publisher, { db });
  assert.match(publishReply.content, /published to/);
  assert.equal(publicPosts.length, 1);
  assert.equal(publicPosts[0].flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(publicPosts[0]), /Updated Pass Panel/);
  assert.match(JSON.stringify(publicPosts[0]), /The new pass template is visible/);
  const publicContainer = publicPosts[0].components[0].toJSON();
  const publicRetake = publicContainer.components.at(-1).components
    .find((component) => component.custom_id === `gv:testing_panel:retake:${panelId}`);
  assert.equal(publicRetake.label, 'Take Test Again');
  assert.equal(publicRetake.style, require('discord.js').ButtonStyle.Primary);
  assert.equal(publicContainer.components.at(-2).type, 14);
  const duplicatePublish = await handleTestingResultPublishButton(publisher, { db });
  assert.match(duplicatePublish.content, /already published/);
  assert.equal(publicPosts.length, 1);

  const retake = await handleTestingPanelAnswer({
    customId: publicRetake.custom_id,
    guildId,
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db });
  assert.match(answerButtons(retake)[0].data.custom_id, /^gv:testing_panel:answer:/);
});

test('Testing Panel add-question modal creates a linked dummy auto-grading test', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [roleId]);
  const dashboard = await handleTestingPanelButton({
    customId: 'mgmt:testing:dashboard',
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  assert.match(dashboard.embeds[0].data.title, /TESTING PANEL BUILDER/);
  const create = await handleTestingPanelButton({
    customId: 'mgmt:testing:create',
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(create.toJSON().custom_id, 'mgmt:testing:modal:create');
  const panelId = createTestingPanel(db, guildId, managerId, { title: 'Dummy Auto-Grade Test', passingScore: 1 });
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
  const questionInputs = question.toJSON().components;
  assert.equal(questionInputs.length, 5);
  assert.ok(questionInputs.every((component) => component.type === 18));
  const questionTitle = questionInputs.find((component) => component.component.custom_id === 'title');
  const questionDescription = questionInputs.find((component) => component.component.custom_id === 'description');
  const answerInput = questionInputs.find((component) => component.component.custom_id === 'answers');
  assert.equal(questionTitle.component.value, undefined);
  assert.equal(questionDescription.component.value, undefined);
  assert.match(answerInput.component.placeholder, /A\|Stop sign/);
  const correctAnswers = questionInputs.find((component) => component.component.custom_id === 'correct');
  assert.ok(correctAnswers);
  assert.equal(correctAnswers.component.type, 21);
  assert.deepEqual(correctAnswers.component.options.map((option) => option.value), ['A', 'B', 'C', 'D']);
  assert.equal(correctAnswers.component.options.some((option) => option.default), false);
  const savedQuestion = await handleTestingPanelModal({
    customId: question.toJSON().custom_id,
    guildId,
    user: { id: managerId },
    member: { id: managerId, roles: { cache: new Map([[roleId, {}]]) } },
    fields: {
      getTextInputValue: (key) => ({
        title: 'Which answer is correct?',
        description: 'Select the correct answer.',
        answers: 'A|Wrong answer||primary\nB|Correct answer|✅|success\nC|Wrong answer||secondary\nD|Wrong answer||danger',
      })[key],
      getRadioGroup: (key) => ({ correct: 'B' })[key],
      getCheckboxGroup: (key) => ({ dividers: ['title'] })[key] ?? [],
    },
    reply: async (payload) => payload,
  }, { db });
  assert.match(savedQuestion.embeds[0].data.description, /Question saved/);
  assert.equal(db.prepare('SELECT correct_answer FROM testing_panel_questions WHERE panel_id = ?').get(panelId).correct_answer, 1);

  const presentation = await handleTestingPanelButton({
    customId: `mgmt:testing:presentation:${panelId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  const presentationInputs = presentation.toJSON().components;
  assert.ok(presentationInputs.some((component) => component.type === 18
    && component.component.custom_id === 'dividers'));
  assert.equal(presentationInputs.find((component) => component.type === 18).component.type, 22);
  assert.ok(testingPanelDetailsPayload(db, panelId).components.length);

  db.prepare('UPDATE testing_panels SET results_channel_id = ? WHERE panel_id = ?').run(channelId, panelId);
  assert.deepEqual(setTestingPanelEnabled(db, panelId, guildId, true), { enabled: true });
  const linkedButtonId = 'custom:join-test';
  assert.equal(linkTestingPanel(db, guildId, linkedButtonId, panelId, managerId).componentId, linkedButtonId);
  const started = await handleTestingPanelLinkedButton({
    customId: linkedButtonId,
    guildId,
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db });
  const [draftId, questionId] = answerButtons(started)[0].data.custom_id.split(':').slice(3, 5);
  const client = {
    channels: {
      fetch: async () => ({ isTextBased: () => true, send: async () => ({ id: 'dummy-result' }) }),
    },
  };
  const passed = await handleTestingPanelAnswer({
    customId: `gv:testing_panel:answer:${draftId}:${questionId}:1`,
    guildId,
    user: { id: memberId },
    client,
    update: async (payload) => payload,
  }, { db });
  assert.match(JSON.stringify(passed.components[0].toJSON()), /Dummy Auto-Grade Test • PASSED/);
  const retake = await handleTestingPanelAnswer({
    customId: `gv:testing_panel:retake:${panelId}`,
    guildId,
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db });
  const [failedDraftId, failedQuestionId] = answerButtons(retake)[0].data.custom_id.split(':').slice(3, 5);
  const failed = await handleTestingPanelAnswer({
    customId: `gv:testing_panel:answer:${failedDraftId}:${failedQuestionId}:0`,
    guildId,
    user: { id: memberId },
    client,
    update: async (payload) => payload,
  }, { db });
  assert.match(JSON.stringify(failed.components[0].toJSON()), /Dummy Auto-Grade Test • NOT PASSED/);
  assert.deepEqual(db.prepare('SELECT result_status, result_score FROM testing_panel_submissions WHERE panel_id = ? ORDER BY rowid')
    .all(panelId).map((row) => [row.result_status, row.result_score]), [['passed', 1], ['failed', 0]]);
});

test('Testing Panel supports optional titles, image URLs, and safe interactive previews', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [roleId]);
  const panelId = createTestingPanel(db, guildId, managerId, {
    title: '',
    description: 'Identify this road sign.',
    passingScore: 1,
  });
  const question = addOrUpdateTestingQuestion(db, panelId, null, {
    title: '',
    description: 'What does the pictured sign require?',
    answers: [
      { label: 'Stop', emoji: '', style: 'primary' },
      { label: 'Yield', emoji: '', style: 'secondary' },
      { label: 'No entry', emoji: '', style: 'success' },
      { label: 'Speed limit', emoji: '', style: 'danger' },
    ],
    correctAnswer: 0,
  });
  assert.ok(question.questionId);
  assert.deepEqual(configureTestingPanelPresentation(db, panelId, guildId, {
    titleImageUrl: 'https://cdn.example.com/title.png',
    descriptionImageUrl: 'https://cdn.example.com/sign.png',
    passMessage: 'Passed!',
    failMessage: 'Not passed.',
    titleDivider: true,
    descriptionDivider: false,
  }), { ok: true });
  assert.deepEqual(configureTestingQuestionImage(db, panelId, question.questionId, 'https://cdn.example.com/road-sign.png'), { ok: true });
  assert.match(configureTestingQuestionImage(db, panelId, question.questionId, 'http://example.com/image.png').error, /HTTPS/i);
  assert.equal(db.prepare('SELECT title FROM testing_panels WHERE panel_id = ?').get(panelId).title, '');
  assert.equal(db.prepare('SELECT image_url FROM testing_panel_questions WHERE question_id = ?')
    .get(question.questionId).image_url, 'https://cdn.example.com/road-sign.png');

  const opened = await handleTestingPanelButton({
    customId: `mgmt:testing:preview:${panelId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    reply: async (payload) => payload,
  }, { db });
  assert.equal(opened.ephemeral, true);
  assert.deepEqual(answerButtons(opened).map((button) => button.data.label), ['A', 'B', 'C', 'D']);
  const questionPanelJson = JSON.stringify(opened.components[0].toJSON());
  assert.match(questionPanelJson, /https:\/\/cdn\.example\.com\/road-sign\.png/);
  assert.match(questionPanelJson, /https:\/\/cdn\.example\.com\/sign\.png/);
  const [draftId, questionId] = answerButtons(opened)[0].data.custom_id.split(':').slice(3, 5);
  assert.equal(db.prepare('SELECT is_preview FROM testing_panel_drafts WHERE draft_id = ?').get(draftId).is_preview, 1);
  const completed = await handleTestingPanelAnswer({
    customId: `gv:testing_panel:answer:${draftId}:${questionId}:0`,
    guildId,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  assert.match(JSON.stringify(completed.components[0].toJSON()), /Preview complete: PASS/);
  assert.match(JSON.stringify(completed.components[0].toJSON()), /No result was recorded/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM testing_panel_submissions WHERE panel_id = ?').get(panelId).count, 0);
});

test('Testing Panel displays an editable failure result with a retry button', async (t) => {
  const db = openStore(t);
  const panelId = createTestingPanel(db, guildId, managerId, {
    title: 'Road Rules',
    description: 'Choose carefully.',
    passingScore: 1,
  });

  test('updated fail template renders in new failure results', (t) => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-testing-fail-template-'));
    const db = createDatabase(path.join(directory, 'testing.sqlite'));
    t.after(() => {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    });
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO panel_editor_configs
        (panel_key, title, description, footer_text, author_text, color_hex,
         header_image_url, header_image_alt_text, header_image_position,
         image_divider_enabled, title_divider_enabled, button_divider_enabled,
         button_position, fields_json, fields_replace, button_labels_json,
         updated_by, updated_at)
      VALUES ('testing_fail_result', 'Updated Fail Panel', 'The new fail template is visible.',
        '', '', '#E04B4B', '', '', 'top', 0, 0, 0, 'inside', '[]', 0, '[]', 'manager', ?)
    `).run(now);
    const payload = testingResultPayload(db, {
      panel_id: 'a'.repeat(32),
      title: 'Knowledge Test',
      passing_score: 1,
      pass_message: '',
      fail_message: 'Custom fail message.',
      confirmation_message: '',
    }, 'member-id', false, 0, 1, null, null);
    assert.match(JSON.stringify(payload), /Updated Fail Panel/);
    assert.match(JSON.stringify(payload), /The new fail template is visible/);
    assert.match(JSON.stringify(payload), /Custom fail message/);
  });
  const question = addOrUpdateTestingQuestion(db, panelId, null, {
    title: 'What does this sign mean?',
    description: '',
    answers: ['Stop', 'Yield', 'No entry', 'Speed limit'].map((label) => ({
      label, emoji: '', style: 'primary',
    })),
    correctAnswer: 0,
  });
  assert.ok(question.questionId);
  db.prepare('UPDATE testing_panels SET enabled = 1 WHERE panel_id = ?').run(panelId);
  const opened = await openTestingPanelById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db }, panelId);
  const [draftId, questionId] = answerButtons(opened)[0].data.custom_id.split(':').slice(3, 5);
  const completedInteraction = {
    customId: `gv:testing_panel:answer:${draftId}:${questionId}:1`,
    guildId,
    user: { id: memberId },
    deferred: false,
    deferUpdate: async () => { completedInteraction.deferred = true; },
    editReply: async (payload) => payload,
    update: async (payload) => payload,
  };
  const completed = await handleTestingPanelAnswer(completedInteraction, { db });
  const resultPanel = JSON.stringify(completed.components[0].toJSON());
  assert.match(resultPanel, /Road Rules • NOT PASSED/);
  assert.match(resultPanel, /0\/1/);
  assert.match(resultPanel, /100%/);
  assert.match(resultPanel, /Take Test Again/);
  const failureContainer = completed.components[0].toJSON();
  const failureRetake = failureContainer.components.at(-1).components
    .find((component) => component.custom_id === `gv:testing_panel:retake:${panelId}`);
  assert.equal(failureRetake.label, 'Take Test Again');
  assert.equal(failureRetake.style, require('discord.js').ButtonStyle.Primary);
  assert.equal(failureContainer.components.at(-2).type, 14);
  assert.equal(db.prepare('SELECT result_status FROM testing_panel_submissions WHERE panel_id = ?').get(panelId).result_status, 'failed');

  setConfigValue(db, 'VEHICLE_MEDIA_CHANNEL_ID', channelId);
  const publishedFailure = [];
  const publishCustomId = failureContainer.components.at(-1).components
    .find((component) => component.custom_id?.startsWith('gv:testing_result:publish:')).custom_id;
  await handleTestingResultPublishButton({
    customId: publishCustomId,
    guildId,
    guild: { members: { me: {} } },
    user: { id: memberId },
    client: { channels: { fetch: async (id) => ({
      id,
      guildId,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send: async (payload) => { publishedFailure.push(payload); return { id: 'public-fail-result' }; },
    }) } },
    reply: async (payload) => payload,
  }, { db });
  const publicFailureContainer = publishedFailure[0].components[0].toJSON();
  const publicFailureRetake = publicFailureContainer.components.at(-1).components
    .find((component) => component.custom_id === `gv:testing_panel:retake:${panelId}`);
  assert.equal(publicFailureRetake.label, 'Take Test Again');
  assert.equal(publicFailureRetake.style, require('discord.js').ButtonStyle.Primary);
  assert.equal(publicFailureContainer.components.at(-2).type, 14);
  const retakenFailure = await handleTestingPanelAnswer({
    customId: publicFailureRetake.custom_id,
    guildId,
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db });
  assert.match(JSON.stringify(retakenFailure), /What does this sign mean/);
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

test('Testing Panel schema upgrades existing test tables without losing records', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-testing-panel-migration-'));
  const filename = path.join(directory, 'testing-panels.sqlite');
  const legacyDb = new Database(filename);
  legacyDb.exec(`
    CREATE TABLE testing_panels (
      panel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', title_divider INTEGER NOT NULL DEFAULT 0,
      description_divider INTEGER NOT NULL DEFAULT 0, passing_score INTEGER NOT NULL DEFAULT 1,
      results_channel_id TEXT, pass_role_id TEXT, confirmation_message TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 0, deleted_at TEXT, created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE testing_panel_questions (
      question_id TEXT PRIMARY KEY, panel_id TEXT NOT NULL, position INTEGER NOT NULL,
      title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', divider_after_title INTEGER NOT NULL DEFAULT 0,
      divider_after_description INTEGER NOT NULL DEFAULT 0, answers_json TEXT NOT NULL DEFAULT '[]',
      correct_answer INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(panel_id, position)
    );
    CREATE TABLE testing_panel_drafts (
      draft_id TEXT PRIMARY KEY, panel_id TEXT NOT NULL, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      question_index INTEGER NOT NULL DEFAULT 0, answers_json TEXT NOT NULL DEFAULT '[]',
      questions_json TEXT NOT NULL DEFAULT '[]', expires_at TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO testing_panels (panel_id, guild_id, title, created_by, created_at, updated_at)
    VALUES ('legacy-panel', '${guildId}', 'Legacy', '${managerId}', '2026-01-01', '2026-01-01');
  `);
  legacyDb.close();
  const db = createDatabase(filename);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const panelColumns = new Set(db.pragma('table_info(testing_panels)').map((column) => column.name));
  const questionColumns = new Set(db.pragma('table_info(testing_panel_questions)').map((column) => column.name));
  const draftColumns = new Set(db.pragma('table_info(testing_panel_drafts)').map((column) => column.name));
  for (const column of ['title_image_url', 'description_image_url', 'pass_message', 'fail_message']) {
    assert.ok(panelColumns.has(column), `expected migrated panel column ${column}`);
  }
  assert.ok(questionColumns.has('image_url'));
  assert.ok(draftColumns.has('is_preview'));
  assert.equal(db.prepare('SELECT title FROM testing_panels WHERE panel_id = ?').get('legacy-panel').title, 'Legacy');
});
