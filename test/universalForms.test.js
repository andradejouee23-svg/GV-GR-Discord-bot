const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MessageFlags } = require('discord.js');
const { createDatabase } = require('../src/database');
const {
  answerPageModal,
  addOrUpdateQuestion,
  configureForm,
  createUniversalForm,
  deleteQuestion,
  duplicateForm,
  formDashboardPayload,
  formDetailsPayload,
  formLinkPickerPayload,
  formPreviewPayload,
  handleFormReviewButton,
  handleFormReviewModal,
  handleButtonChoiceAnswer,
  handleLinkedFormButton,
  handleUniversalFormsButton,
  handleUniversalFormsModal,
  handleUniversalFormsSelect,
  openUniversalFormById,
  handleTestingAnswer,
  knownFormButtonOptions,
  handleUniversalFormsButtonAction,
  linkFormToButton,
  questionRows,
  reorderQuestion,
  setFormEnabled,
  setFormGrantRole,
  startFormDraft,
  submitFormPage,
  validateQuestion,
} = require('../src/commands/universalForms');
const { setConfigValue } = require('../src/utils/discord');
const { acknowledgeModalSubmit } = require('../src/utils/interaction');
const { handleTestingResultPublishButton } = require('../src/commands/testingPanels');

const guildId = '1551269087492047058';
const managerId = '1666064708795306156';
const memberId = '1666064708795306157';
const reviewerRoleId = '1666064708795306158';
const channelId = '1666064708795306159';

test('A/B/C/D choice parser preserves four custom buttons and settings', () => {
  const result = validateQuestion('Choose a response', 'choice',
    'settings:change=yes,multiple=no\nA|Option A|✅|success\nB|Option B|❌|danger\nC|Option C||secondary\nD|Option D||primary');
  assert.equal(result.error, undefined);
  assert.equal(result.question.options.length, 4);
  assert.equal(result.question.options[0].label, 'Option A');
  assert.equal(result.question.options[0].emoji, '✅');
  assert.equal(result.question.options[0].style, 'success');
  assert.equal(result.question.options[0].buttonChoice, true);
  assert.equal(result.question.options[0].allowChange, true);
  assert.equal(result.question.options[0].allowMultiple, false);
});

test('A/B/C/D choices are placed inside their private Components V2 answer panel', async (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, { name: 'Button Answers' });
  addOrUpdateQuestion(db, formId, null, {
    label: 'Choose an answer',
    answerType: 'choice',
    required: true,
    options: 'settings:change=no,multiple=no\nA|Answer A||primary\nB|Answer B||secondary\nC|Answer C||success\nD|Answer D||danger',
  });
  setFormEnabled(db, formId, true);
  let payload;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (value) => { payload = value; return value; },
  }, { db }, formId);
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(payload.embeds, []);
  const panel = payload.components[0].toJSON();
  assert.ok(panel.components.some((component) => component.type === 14));
  const answers = panel.components.flatMap((component) => component.components ?? [])
    .filter((button) => button.custom_id?.startsWith('gv:form:abcd:'));
  assert.equal(answers.length, 4);
  assert.deepEqual(answers.map((button) => button.label), ['Answer A', 'Answer B', 'Answer C', 'Answer D']);
});

test('last A/B/C/D selection stays available in green and can be submitted without a stale-page error', async (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Button Submission',
    destinationChannelId: channelId,
  });
  addOrUpdateQuestion(db, formId, null, {
    label: 'Choose an answer',
    answerType: 'choice',
    required: true,
    options: 'settings:change=no,multiple=no\nA|Answer A||primary\nB|Answer B||secondary\nC|Answer C||danger\nD|Answer D||primary',
  });
  setFormEnabled(db, formId, true);
  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(formId);
  const draft = startFormDraft(db, form, memberId);
  const questionId = draft.questions[0].question_id;
  let answeredPayload;
  await handleButtonChoiceAnswer({
    customId: `gv:form:abcd:${draft.draft_id}:0:${questionId}:3`,
    guildId,
    user: { id: memberId },
    update: async (payload) => { answeredPayload = payload; return payload; },
    reply: async (payload) => payload,
  }, { db });
  const answerPanel = answeredPayload.components[0].toJSON();
  const selectedAnswer = answerPanel.components.flatMap((component) => component.components ?? [])
    .find((button) => button.custom_id.endsWith(`:${questionId}:3`));
  assert.equal(selectedAnswer.style, 3);
  const submitId = answerPanel.components.flatMap((component) => component.components ?? [])
    .find((button) => button.label === 'Submit').custom_id;

  const sent = [];
  let submitPayload;
  await handleButtonChoiceAnswer({
    customId: submitId,
    guildId,
    user: { id: memberId },
    client: { channels: { fetch: async () => ({
      isTextBased: () => true,
      send: async (payload) => { sent.push(payload); return { id: 'button-review-message' }; },
    }) } },
    update: async (payload) => { submitPayload = payload; return payload; },
    reply: async (payload) => payload,
  }, { db });
  assert.match(submitPayload.content, /submitted successfully/i);
  assert.equal(sent.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_submissions WHERE form_id = ?').get(formId).count, 1);
});

test('Testing answer clicks advance and submit once', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Submit Test',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
    workflowType: 'testing',
    passingScore: 1,
    confirmationMessage: 'Test {{result}}: {{score}}/{{total}} (need {{passing_score}}).',
  });
  addOrUpdateQuestion(db, formId, null, {
    label: 'Which answer is correct?',
    answerType: 'choice',
    required: true,
    options: 'settings:change=no,multiple=no\nA|Wrong||primary\nB|Correct||success\nC|Wrong||danger\nD|Wrong||secondary',
    correctOption: 1,
  });
  setFormEnabled(db, formId, true);
  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(formId);
  const draft = startFormDraft(db, form, memberId);
  let updated;
  const events = [];
  const client = {
    channels: {
      fetch: async () => ({
        id: channelId,
        isTextBased: () => true,
        send: async () => { events.push('review'); return { id: 'result-copy' }; },
      }),
    },
  };
  const interaction = {
    customId: `gv:form:testing:${draft.draft_id}:${draft.questions[0].question_id}:1`,
    guildId,
    guild: managerGuild(),
    user: { id: memberId },
    client,
    deferred: false,
    deferUpdate: async () => { interaction.deferred = true; events.push('acknowledged'); },
    editReply: async (payload) => { updated = payload; events.push('edit-reply'); return payload; },
    update: async (payload) => { updated = payload; events.push('update'); return payload; },
    reply: async (payload) => payload,
  };
  const first = await handleTestingAnswer(interaction, { db });
  assert.ok(first);
  const resultPanel = JSON.stringify(updated.components[0].toJSON());
  assert.match(resultPanel, /Submit Test/);
  assert.match(resultPanel, /Test passed: 1\/1 \(need 1\)/);
  assert.match(resultPanel, /Your result was recorded/);
  assert.match(resultPanel, /Staff were notified/);
  assert.match(resultPanel, /Publish Your Results/);
  assert.doesNotMatch(resultPanel, new RegExp(`gv:form:open:${formId}`));
  const publishCustomId = updated.components[0].toJSON().components
    .flatMap((component) => component.components ?? [])
    .find((component) => component.custom_id?.startsWith('gv:testing_result:publish:'))?.custom_id;
  assert.ok(publishCustomId);
  assert.deepEqual(events, ['acknowledged', 'review', 'edit-reply']);
  const submissions = db.prepare('SELECT * FROM universal_form_submissions WHERE form_id = ? AND user_id = ?').all(formId, memberId);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].result_status, 'passed');
  setConfigValue(db, 'VEHICLE_MEDIA_CHANNEL_ID', channelId);
  const mediaPosts = [];
  const publishClient = { channels: { fetch: async (id) => ({
    id,
    guildId,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => { mediaPosts.push(payload); return { id: 'public-form-result' }; },
  }) } };
  const publishInteraction = {
    customId: publishCustomId,
    guildId,
    guild: managerGuild(),
    user: { id: memberId },
    client: publishClient,
    reply: async (payload) => payload,
  };
  const publishedResult = await handleTestingResultPublishButton(publishInteraction, { db });
  assert.match(publishedResult.content, /published to/);
  assert.equal(mediaPosts.length, 1);
  assert.equal(mediaPosts[0].flags, require('discord.js').MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(mediaPosts[0]), /1\/1/);
  const duplicateResult = await handleTestingResultPublishButton(publishInteraction, { db });
  assert.match(duplicateResult.content, /already published/);
  assert.equal(mediaPosts.length, 1);
  const otherUserResult = await handleTestingResultPublishButton({
    ...publishInteraction,
    user: { id: 'another-player' },
  }, { db });
  assert.match(otherUserResult.content, /not available to publish/);
  await handleTestingAnswer(interaction, { db });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_submissions WHERE form_id = ? AND user_id = ?')
    .get(formId, memberId).count, 1);

  const retry = startFormDraft(db, form, memberId);
  let failedConfirmation;
  const failedInteraction = {
    customId: `gv:form:testing:${retry.draft_id}:${retry.questions[0].question_id}:0`,
    guildId,
    guild: managerGuild(),
    user: { id: memberId },
    client,
    deferred: false,
    deferUpdate: async () => { failedInteraction.deferred = true; },
    editReply: async (payload) => { failedConfirmation = payload; return payload; },
    update: async (payload) => { failedConfirmation = payload; return payload; },
    reply: async (payload) => payload,
  };
  await handleTestingAnswer(failedInteraction, { db });
  const failedResult = JSON.stringify(failedConfirmation.components[0].toJSON());
  assert.match(failedResult, /Submit Test/);
  assert.match(failedResult, /Test failed: 0\/1 \(need 1\)/);
  assert.match(failedResult, /Publish Your Results/);
  assert.equal(failedConfirmation.components[0].toJSON().components.some((component) => component.type === 1), true);
});

test('Testing retake cooldown blocks failed attempts, can be disabled, and does not block passes', async (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Cooldown Test',
    destinationChannelId: channelId,
    workflowType: 'testing',
    passingScore: 1,
    retryCooldownMinutes: 45,
  });
  addOrUpdateQuestion(db, formId, null, {
    label: 'Choose the correct answer',
    answerType: 'choice',
    required: true,
    options: 'settings:change=no,multiple=no\nA|A||primary\nB|B||secondary\nC|C||success\nD|D||danger',
    correctOption: 0,
  });
  assert.equal(setFormEnabled(db, formId, true).enabled, true);
  const insertSubmission = (resultStatus, createdAt) => db.prepare(`
    INSERT INTO universal_form_submissions
      (submission_id, draft_id, form_id, guild_id, user_id, answers_json, status, result_score, result_status,
       destination_channel_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, '[]', 'pending', 0, ?, ?, ?, ?)
  `).run(
    `${resultStatus}${createdAt.replace(/\D/g, '').slice(-30)}`.padEnd(32, '0').slice(0, 32),
    `draft-${resultStatus}-${createdAt}`,
    formId,
    guildId,
    memberId,
    resultStatus,
    channelId,
    createdAt,
    createdAt,
  );
  const failedAt = new Date(Date.now() - 60_000).toISOString();
  insertSubmission('failed', failedAt);
  let blocked;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { blocked = payload; return payload; },
  }, { db }, formId);
  assert.match(blocked.content, /retake this test/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_drafts WHERE form_id = ?').get(formId).count, 0);

  db.prepare('UPDATE universal_forms SET retry_cooldown_minutes = 0 WHERE form_id = ?').run(formId);
  let allowedWithCooldownDisabled;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { allowedWithCooldownDisabled = payload; return payload; },
  }, { db }, formId);
  assert.equal(allowedWithCooldownDisabled.flags, MessageFlags.IsComponentsV2);

  db.prepare('UPDATE universal_forms SET retry_cooldown_minutes = 45 WHERE form_id = ?').run(formId);
  insertSubmission('passed', new Date().toISOString());
  let allowedAfterPass;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { allowedAfterPass = payload; return payload; },
  }, { db }, formId);
  assert.equal(allowedAfterPass.flags, MessageFlags.IsComponentsV2);
});

test('official driver knowledge test is an eight-question auto-graded test, separate from certification', (t) => {
  const db = openStore(t);
  const knowledgeTest = db.prepare(`
    SELECT * FROM universal_forms WHERE form_id = '00000000000040008000000000000003'
  `).get();
  const driverApplication = db.prepare(`
    SELECT * FROM universal_forms WHERE workflow_type = 'driver_license' AND deleted_at IS NULL
  `).get();
  assert.equal(knowledgeTest.name, 'GV GR Driver License Knowledge Test');
  assert.equal(knowledgeTest.workflow_type, 'testing');
  assert.equal(knowledgeTest.enabled, 0);
  assert.equal(knowledgeTest.passing_score, 7);
  assert.equal(knowledgeTest.grant_certification_type, null);
  assert.match(knowledgeTest.description, /does not grant Driver Certification/);
  assert.equal(questionRows(db, knowledgeTest.form_id).length, 8);
  const knowledgeQuestions = questionRows(db, knowledgeTest.form_id);
  assert.equal(new Set(knowledgeQuestions.map((question) => question.image_url)).size, 8);
  assert.ok(knowledgeQuestions.every((question) =>
    question.answer_type === 'choice'
    && Number.isSafeInteger(question.correct_option)
    && question.options.length === 4
    && question.options.map((option) => option.label).join('') === 'ABCD'
    && question.description_text.includes('A. ')
    && /^https:\/\/cdn\.jsdelivr\.net\/gh\/twitter\/twemoji@14\.0\.2\/assets\/72x72\/[0-9a-f]+\.png$/.test(question.image_url)
    && question.image_position === 'right'
    && question.image_section_enabled === 1
    && Boolean(question.image_section_text)));
  assert.equal(driverApplication.name, 'GV GR Driver Application');
  assert.match(driverApplication.description, /verify a valid real-life driver license and active vehicle insurance/);
  assert.doesNotMatch(driverApplication.description, /driver license is not required/i);
  assert.equal(questionRows(db, driverApplication.form_id).length, 12);
});

test('official driver knowledge test opens, grades eight answers, and records the result for review', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const formId = '00000000000040008000000000000003';
  db.prepare(`
    UPDATE universal_forms SET destination_channel_id = ?, review_role_ids_json = ?
    WHERE form_id = ?
  `).run(channelId, JSON.stringify([reviewerRoleId]), formId);
  assert.equal(setFormEnabled(db, formId, true).enabled, true);

  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(formId);
  const draft = startFormDraft(db, form, memberId);
  const published = [];
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (payload) => {
          published.push(payload);
          return { id: `knowledge-review-${published.length}` };
        },
      }),
    },
  };
  let finalResult;
  for (const [index, question] of draft.questions.entries()) {
    const optionIndex = index === 7 ? (question.correct_option + 1) % 4 : question.correct_option;
    let response;
    const interaction = {
      customId: `gv:form:testing:${draft.draft_id}:${question.question_id}:${optionIndex}`,
      guildId,
      guild: managerGuild(),
      user: { id: memberId },
      client,
      deferred: false,
      replied: false,
      update: async (payload) => { response = payload; return payload; },
      deferUpdate: async () => { interaction.deferred = true; },
      editReply: async (payload) => { response = payload; return payload; },
      reply: async (payload) => payload,
    };
    await handleTestingAnswer(interaction, { db });
    finalResult = response;
  }

  const finalPanel = JSON.stringify(finalResult.components[0].toJSON());
  assert.match(finalPanel, /GV GR Driver License Knowledge Test • PASSED/);
  assert.match(finalPanel, /7\/8 \(88%\)/);
  const submission = db.prepare(`
    SELECT result_score, result_status FROM universal_form_submissions
    WHERE form_id = ? AND user_id = ?
  `).get(formId, memberId);
  assert.deepEqual(submission, { result_score: 7, result_status: 'passed' });
  assert.ok(published.length > 0);
});

test('built-in driver knowledge questions open the unified editor without adding questions', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const formId = '00000000000040008000000000000003';
  const before = questionRows(db, formId);
  const formDetails = formDetailsPayload(db, formId);
  const addButton = formDetails.components[0].components
    .find((button) => button.data.label === 'Add Testing Question');
  assert.ok(addButton);
  const addModal = await handleUniversalFormsButton({
    customId: addButton.data.custom_id,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(addModal.data.custom_id, `mgmt:uf:modal:testing_question:${formId}:new`);
  assert.doesNotThrow(() => addModal.toJSON());
  assert.equal(questionRows(db, formId).length, before.length);

  const selectedQuestion = before[0];
  const questionDetails = await handleUniversalFormsSelect({
    customId: `mgmt:uf:question:${formId}`,
    values: [selectedQuestion.question_id],
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  const editButton = questionDetails.components[0].components
    .find((button) => button.data.label === 'Edit');
  assert.match(editButton.data.custom_id, /^mgmt:uf:testing_edit:/);
  const editModal = await handleUniversalFormsButtonAction({
    customId: editButton.data.custom_id,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(editModal.data.custom_id, `mgmt:uf:modal:testing_question:${formId}:${selectedQuestion.question_id}`);
  const editorJson = editModal.toJSON();
  assert.equal(editorJson.components.length, 5);
  assert.ok(editorJson.components.every((row) =>
    row.type === 1 && row.components.length === 1 && row.components[0].type === 4));
  assert.ok(editorJson.components.every((row) => row.components[0].label.length <= 45));
  assert.ok(JSON.stringify(editorJson).includes(selectedQuestion.image_url));
  assert.equal(questionRows(db, formId).length, before.length);
  assert.equal(before.length, 8);
});

test('built-in driver knowledge test adds, edits, renders, and grades through the shared editor', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const formId = '00000000000040008000000000000003';
  const originalCount = questionRows(db, formId).length;
  const form = formDetailsPayload(db, formId);
  const addButton = form.components[0].components
    .find((button) => button.data.label === 'Add Testing Question');
  const addModal = await handleUniversalFormsButton({
    customId: addButton.data.custom_id,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  const answerLines = 'A|🚸|primary\nB|⚠️|secondary\nC|🛑|success\nD|🚦|danger';
  const submitQuestion = (customId, {
    title,
    description,
    correct = 'B',
    image = 'https://cdn.example.com/new-sign.png',
    supportingText = 'New road-sign description.',
    position = 'right',
    dividers = 'title,image,description',
  }) => handleUniversalFormsModal({
    customId,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    fields: {
      getTextInputValue: (key) => ({
        content: `${title}\n${description}`,
        answers: `${answerLines}\ncorrect=${correct}`,
        'image-info': `${image}\n${supportingText}`,
        position,
        dividers,
      }[key]),
    },
    reply: async (payload) => payload,
  }, { db });
  const addSaved = await submitQuestion(addModal.data.custom_id, {
    title: 'Added Road Sign',
    description: 'What does this sign require?',
  });
  assert.match(addSaved.embeds[0].data.description, /Testing question, answer key, image, and layout saved/);
  let questions = questionRows(db, formId);
  assert.equal(questions.length, originalCount + 1);
  const addedQuestion = questions.at(-1);
  assert.equal(addedQuestion.correct_option, 1);
  assert.equal(addedQuestion.image_section_enabled, 1);
  assert.equal(addedQuestion.image_position, 'right');

  const questionDetails = await handleUniversalFormsSelect({
    customId: `mgmt:uf:question:${formId}`,
    values: [addedQuestion.question_id],
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  const editButton = questionDetails.components[0].components
    .find((button) => button.data.label === 'Edit');
  assert.match(editButton.data.custom_id, /^mgmt:uf:testing_edit:/);
  const editModal = await handleUniversalFormsButtonAction({
    customId: editButton.data.custom_id,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  await submitQuestion(editModal.data.custom_id, {
    title: 'Edited Road Sign',
    description: 'Select the safe response.',
    correct: 'C',
    image: 'https://cdn.example.com/edited-sign.png',
    supportingText: 'Revised image description.',
    position: 'description',
    dividers: 'image',
  });
  questions = questionRows(db, formId);
  assert.equal(questions.length, originalCount + 1);
  const editedQuestion = questions.find((question) => question.question_id === addedQuestion.question_id);
  assert.equal(editedQuestion.label, 'Edited Road Sign');
  assert.equal(editedQuestion.correct_option, 2);
  assert.equal(editedQuestion.image_url, 'https://cdn.example.com/edited-sign.png');
  assert.equal(editedQuestion.image_section_text, 'Revised image description.');
  assert.equal(editedQuestion.image_position, 'description');
  assert.deepEqual([
    editedQuestion.divider_after_title,
    editedQuestion.divider_after_image,
    editedQuestion.divider_after_description,
  ], [0, 1, 0]);

  db.prepare('UPDATE universal_forms SET destination_channel_id = ? WHERE form_id = ?').run(channelId, formId);
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });
  const published = [];
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (payload) => {
          published.push(payload);
          return { id: `knowledge-review-${published.length}` };
        },
      }),
    },
  };
  let firstQuestionPanel;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { firstQuestionPanel = payload; return payload; },
  }, { db }, formId);
  const firstQuestionAction = firstQuestionPanel.components[0].toJSON().components
    .flatMap((component) => component.components ?? [])
    .find((component) => component.custom_id?.startsWith('gv:form:testing:'));
  const draftId = firstQuestionAction.custom_id.split(':')[3];
  assert.ok(draftId);

  let finalResult;
  let currentQuestionPanel = firstQuestionPanel;
  for (const question of questions) {
    if (question.question_id === editedQuestion.question_id) {
      const editedPanelJson = JSON.stringify(currentQuestionPanel.components[0].toJSON());
      assert.ok(editedPanelJson.includes(editedQuestion.image_url));
      assert.ok(editedPanelJson.includes(editedQuestion.image_section_text));
    }
    let response;
    const interaction = {
      customId: `gv:form:testing:${draftId}:${question.question_id}:${question.correct_option}`,
      guildId,
      guild: managerGuild(),
      user: { id: memberId },
      client,
      deferred: false,
      replied: false,
      deferUpdate: async () => { interaction.deferred = true; },
      update: async (payload) => { response = payload; return payload; },
      editReply: async (payload) => { response = payload; return payload; },
      reply: async (payload) => payload,
    };
    await handleTestingAnswer(interaction, { db });
    finalResult = response;
    currentQuestionPanel = response;
  }
  const finalPanel = JSON.stringify(finalResult.components[0].toJSON());
  assert.match(finalPanel, /GV GR Driver License Knowledge Test • PASSED/);
  assert.match(finalPanel, /9\/9 \(100%\)/);
  assert.equal(db.prepare(`
    SELECT result_score, result_status FROM universal_form_submissions WHERE form_id = ? AND user_id = ?
  `).get(formId, memberId).result_status, 'passed');
  assert.ok(published.length > 0);
});

test('seeded knowledge test upgrades old answer labels without overwriting edited questions', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-knowledge-migration-'));
  const databasePath = path.join(directory, 'forms.sqlite');
  let db = createDatabase(databasePath);
  t.after(() => {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const formId = '00000000000040008000000000000003';
  const rows = questionRows(db, formId);
  for (const question of rows) {
    const labels = question.description_text.split('\n').map((line) => line.replace(/^[A-D]\.\s*/, ''));
    const oldOptions = labels.map((label, index) => ({
      label,
      emoji: '',
      style: ['primary', 'secondary', 'success', 'danger'][index],
      buttonChoice: true,
      allowChange: false,
      allowMultiple: false,
    }));
    db.prepare(`
      UPDATE universal_form_questions
      SET options_json = ?, description_text = 'Choose the safest response.', divider_after_image = 0,
        image_section_enabled = 0, image_section_text = '', image_url = ''
      WHERE question_id = ?
    `).run(JSON.stringify(oldOptions), question.question_id);
  }
  db.prepare(`
    UPDATE universal_form_questions SET description_text = 'Manager-edited explanation.'
    WHERE form_id = ? AND position = 1
  `).run(formId);
  db.prepare(`
    UPDATE settings SET value = '1' WHERE key = 'driver_knowledge_test_content_version'
  `).run();
  db.close();

  db = createDatabase(databasePath);
  const upgraded = questionRows(db, formId);
  assert.deepEqual(upgraded[0].options.map((option) => option.label), ['A', 'B', 'C', 'D']);
  assert.match(upgraded[0].description_text, /^A\./);
  assert.equal(upgraded[0].divider_after_image, 1);
  assert.equal(upgraded[0].image_section_enabled, 1);
  assert.ok(upgraded[0].image_section_text);
  assert.equal(upgraded[1].description_text, 'Manager-edited explanation.');
  assert.notDeepEqual(upgraded[1].options.map((option) => option.label), ['A', 'B', 'C', 'D']);
  assert.equal(db.prepare(`
    SELECT value FROM settings WHERE key = 'driver_knowledge_test_content_version'
  `).get().value, '5');

  const editedQuestion = upgraded[1];
  const answerLetters = ['A', 'B', 'C', 'D'];
  const updatedOptions = editedQuestion.options.map((option, index) => ({ ...option, label: answerLetters[index] }));
  const updatedDescription = editedQuestion.options
    .map((option, index) => `${answerLetters[index]}. ${option.label}`).join('\n');
  db.prepare(`
    UPDATE universal_form_questions SET options_json = ?, description_text = ?
    WHERE question_id = ?
  `).run(JSON.stringify(updatedOptions), updatedDescription, editedQuestion.question_id);
  db.prepare(`
    UPDATE universal_form_questions SET image_section_enabled = 0, image_section_text = '', image_url = ''
    WHERE form_id = ? AND position < 3
  `).run(formId);
  db.prepare(`
    UPDATE universal_form_questions SET description_text = 'Manager-edited explanation.'
    WHERE form_id = ? AND position = 2
  `).run(formId);
  db.prepare(`
    UPDATE settings SET value = '2' WHERE key = 'driver_knowledge_test_content_version'
  `).run();
  db.close();
  db = createDatabase(databasePath);

  const sampled = questionRows(db, formId);
  assert.equal(sampled[0].image_section_enabled, 0);
  assert.equal(sampled[1].image_section_enabled, 0);
  assert.equal(sampled[2].image_section_enabled, 0);
  assert.equal(sampled[2].description_text, 'Manager-edited explanation.');
});

test('seeded knowledge test preserves manager-disabled and customized image sections', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-knowledge-images-'));
  const databasePath = path.join(directory, 'forms.sqlite');
  let db = createDatabase(databasePath);
  t.after(() => {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const formId = '00000000000040008000000000000003';
  const questions = questionRows(db, formId);
  db.prepare(`
    UPDATE universal_form_questions
    SET image_section_enabled = 0, image_section_text = ''
    WHERE question_id = ?
  `).run(questions[3].question_id);
  db.prepare(`
    UPDATE universal_form_questions
    SET image_section_enabled = 0, image_section_text = 'Manager custom road-sign notes.'
    WHERE question_id = ?
  `).run(questions[4].question_id);
  db.prepare(`
    UPDATE settings SET value = '4' WHERE key = 'driver_knowledge_test_content_version'
  `).run();
  db.close();

  db = createDatabase(databasePath);
  const upgraded = questionRows(db, formId);
  assert.equal(upgraded[3].image_section_enabled, 0);
  assert.equal(upgraded[3].image_section_text, '');
  assert.equal(upgraded[4].image_section_enabled, 0);
  assert.equal(upgraded[4].image_section_text, 'Manager custom road-sign notes.');
});

test('testing questions support right-side image thumbnails and explicitly clearing an image', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Image Test',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
    workflowType: 'testing',
    passingScore: 1,
  });
  const questionId = addOrUpdateQuestion(db, formId, null, {
    label: 'Question with an image',
    answerType: 'choice',
    required: true,
    options: 'settings:change=no,multiple=no\nA|A||primary\nB|B||secondary\nC|C||success\nD|D||danger',
    correctOption: 0,
  }).questionId;
  db.prepare('UPDATE universal_form_questions SET image_url = ?, image_position = ? WHERE question_id = ?')
    .run('https://cdn.example.com/sign.png', 'right', questionId);
  db.prepare('UPDATE universal_form_questions SET image_section_enabled = 1, image_section_text = ? WHERE question_id = ?')
    .run('Watch for pedestrians.', questionId);
  assert.equal(setFormEnabled(db, formId, true).enabled, true);
  const imageEditor = await handleUniversalFormsButton({
    customId: `mgmt:uf:testing_image:${formId}:${questionId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.doesNotThrow(() => imageEditor.toJSON());

  let prompt;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { prompt = payload; return payload; },
  }, { db }, formId);
  const questionPanel = prompt.components[0].toJSON();
  assert.ok(questionPanel.components.some((component) => component.type === 9
    && component.accessory?.type === 11
    && component.accessory.media.url === 'https://cdn.example.com/sign.png'));
  assert.ok(JSON.stringify(questionPanel).includes('Watch for pedestrians.'));
  assert.deepEqual(questionPanel.components
    .flatMap((component) => component.components ?? [])
    .filter((component) => component.type === 2)
    .map((button) => button.label), ['A', 'B', 'C', 'D']);

  await handleUniversalFormsModal({
    customId: `mgmt:uf:modal:testing_image:${formId}:${questionId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    fields: {
      getTextInputValue: (key) => key === 'side-text' ? 'Look carefully at the sign.' : '',
      getRadioGroup: () => 'right',
      getCheckboxGroup: () => ['image_section', 'title', 'image', 'description'],
    },
    reply: async (payload) => payload,
  }, { db });
  const clearedQuestion = db.prepare(`
    SELECT image_url, image_position, image_section_enabled, image_section_text
    FROM universal_form_questions WHERE question_id = ?
  `)
    .get(questionId);
  assert.equal(clearedQuestion.image_url, '');
  assert.equal(clearedQuestion.image_position, 'right');
  assert.equal(clearedQuestion.image_section_enabled, 1);
  assert.equal(clearedQuestion.image_section_text, 'Look carefully at the sign.');

  let placeholderPrompt;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { placeholderPrompt = payload; return payload; },
  }, { db }, formId);
  const placeholderPanel = placeholderPrompt.components[0].toJSON();
  assert.ok(JSON.stringify(placeholderPanel)
    .includes('cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f6b8.png'));

  await handleUniversalFormsModal({
    customId: `mgmt:uf:modal:testing_image:${formId}:${questionId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    fields: {
      getTextInputValue: () => '',
      getRadioGroup: () => 'right',
      getCheckboxGroup: () => [],
    },
    reply: async (payload) => payload,
  }, { db });
  assert.equal(db.prepare('SELECT image_section_enabled FROM universal_form_questions WHERE question_id = ?')
    .get(questionId).image_section_enabled, 0);
});

test('testing question editor handles maximum fields, correct answers, image layout edits, and section removal', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Maximum Input Test',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
    workflowType: 'testing',
    passingScore: 1,
  });
  const guild = managerGuild();
  const title = 'Q'.repeat(45);
  const description = 'D'.repeat(1000);
  const answers = 'A|🚸|primary\nB|⚠️|secondary\nC|🛑|success\nD|🚦|danger';
  const imagePrefix = 'https://cdn.example.com/';
  const maxImageUrl = `${imagePrefix}${'x'.repeat(500 - imagePrefix.length - 4)}.png`;
  assert.equal(maxImageUrl.length, 500);
  const maxSideText = `**${'L'.repeat(996)}**`;
  const submitQuestion = async (customId, values, correct) => handleUniversalFormsModal({
    customId,
    guildId,
    guild,
    user: { id: managerId },
    fields: {
      getTextInputValue: (key) => ({
        content: `${values.title ?? ''}\n${values.description ?? ''}`,
        answers: `${values.answers}\ncorrect=${String.fromCharCode(65 + correct)}`,
        'image-info': `${values.image ?? ''}\n${values.sideText ?? ''}`,
        position: values.position ?? 'right',
        dividers: (values.layout ?? ['title', 'image', 'description']).join(','),
      }[key]),
    },
    reply: async (payload) => payload,
  }, { db });
  const questionModal = await handleUniversalFormsButton({
    customId: `mgmt:uf:testing_add:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(questionModal.toJSON().components.length, 5);
  await submitQuestion(questionModal.data.custom_id, {
    title,
    description,
    answers,
    image: maxImageUrl,
    sideText: maxSideText,
    position: 'right',
  }, 3);

  let question = questionRows(db, formId)[0];
  assert.equal(question.label, title);
  assert.equal(question.description_text.length, 1000);
  assert.equal(question.correct_option, 3);
  assert.deepEqual(question.options.map((option) => option.label), ['A', 'B', 'C', 'D']);
  assert.equal(question.options[0].emoji, '🚸');
  assert.equal(question.image_url, maxImageUrl);
  assert.equal(question.image_section_text, maxSideText);
  assert.equal(question.image_section_enabled, 1);
  assert.equal(question.image_position, 'right');
  assert.equal(question.divider_after_title, 1);
  assert.equal(question.divider_after_image, 1);
  assert.equal(question.divider_after_description, 1);
  assert.equal(setFormEnabled(db, formId, true).enabled, true);

  assert.equal(formDetailsPayload(db, formId).components
    .flatMap((row) => row.components)
    .some((button) => button.data.label === 'Question Image & Dividers'), false);

  const questionDetails = await handleUniversalFormsSelect({
    customId: `mgmt:uf:question:${formId}`,
    values: [question.question_id],
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  const editButton = questionDetails.components[0].components
    .find((button) => button.data.label === 'Edit');
  const editModal = await handleUniversalFormsButtonAction({
    customId: editButton.data.custom_id,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(editModal.toJSON().components.length, 5);
  const editedTitle = '### 🚸 **Updated question**';
  const editedDescription = '## **Updated question description**\n> Look both ways.';
  await submitQuestion(editModal.data.custom_id, {
    title: editedTitle,
    description: editedDescription,
    answers,
    image: maxImageUrl,
    sideText: maxSideText,
    position: 'right',
  }, 1);
  question = questionRows(db, formId)[0];
  assert.equal(question.label, editedTitle);
  assert.equal(question.description_text, editedDescription);
  assert.equal(question.correct_option, 1);
  assert.equal(question.image_url, maxImageUrl);
  assert.equal(question.image_section_text, maxSideText);
  assert.equal(question.image_section_enabled, 1);

  let prompt;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { prompt = payload; return payload; },
  }, { db }, formId);
  const renderedQuestion = prompt.components[0].toJSON();
  assert.ok(renderedQuestion.components.some((component) => component.type === 9
    && component.accessory?.type === 11
    && component.accessory.media.url === maxImageUrl));
  assert.ok(JSON.stringify(renderedQuestion).includes(maxSideText));

  let editedPrompt;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { editedPrompt = payload; return payload; },
  }, { db }, formId);
  const editedQuestionText = editedPrompt.components[0].toJSON().components
    .filter((component) => component.type === 10)
    .map((component) => component.content);
  assert.ok(editedQuestionText.includes('## 🚸 **Updated question**'));
  assert.ok(editedQuestionText.includes('## **Updated question description**\n> Look both ways.\n\n**Question 1 of 1**'));
  assert.ok(JSON.stringify(editedPrompt.components[0].toJSON()).includes(maxSideText));

  const replacementEdit = await handleUniversalFormsButtonAction({
    customId: `mgmt:uf:editq:${formId}:${question.question_id}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  const replacementUrl = 'https://cdn.example.net/replacement-sign.png';
  const replacementText = 'Replaced road-sign description.';
  await submitQuestion(replacementEdit.data.custom_id, {
    title: editedTitle,
    description: editedDescription,
    answers,
    image: replacementUrl,
    sideText: replacementText,
    position: 'title',
    layout: ['image'],
  }, 1);
  question = questionRows(db, formId)[0];
  assert.equal(question.image_url, replacementUrl);
  assert.equal(question.image_section_text, replacementText);
  assert.equal(question.image_section_enabled, 1);
  assert.equal(question.image_position, 'title');
  assert.equal(question.divider_after_title, 0);
  assert.equal(question.divider_after_image, 1);
  assert.equal(question.divider_after_description, 0);

  const clearEdit = await handleUniversalFormsButtonAction({
    customId: `mgmt:uf:editq:${formId}:${question.question_id}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  await submitQuestion(clearEdit.data.custom_id, {
    title: editedTitle,
    description: editedDescription,
    answers,
    image: '',
    sideText: '',
    position: 'disabled',
    layout: [],
  }, 1);
  question = questionRows(db, formId)[0];
  assert.equal(question.image_url, '');
  assert.equal(question.image_section_text, '');
  assert.equal(question.image_section_enabled, 0);

  let disabledPrompt;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { disabledPrompt = payload; return payload; },
  }, { db }, formId);
  assert.equal(disabledPrompt.components[0].toJSON().components.some((component) => component.type === 9), false);
});

test('Testing workflow has guided setup, hides Easy A/B/C/D for Role Grant, and enables', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const testingId = createUniversalForm(db, guildId, managerId, {
    name: 'Staff Testing',
    description: 'A guided test.',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
    workflowType: 'testing',
    passingScore: 2,
  });
  const guild = managerGuild();
  const setup = await handleUniversalFormsButton({
    customId: `mgmt:uf:testing:${testingId}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(setup.data.custom_id, `mgmt:uf:modal:testing:${testingId}`);
  assert.doesNotThrow(() => setup.toJSON());
  assert.equal(setup.components[4].components[0].data.label, 'Failed-attempt cooldown (minutes, 0 disables)');
  const formSettings = await handleUniversalFormsButton({
    customId: `mgmt:uf:configure:${testingId}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(formSettings.components[4].components[0].data.label, 'Submission confirmation message');
  await handleUniversalFormsModal({
    customId: setup.data.custom_id,
    guildId,
    guild,
    user: { id: managerId },
    fields: {
      getTextInputValue: (key) => ({
        passing: '2',
        channel: channelId,
        roles: reviewerRoleId,
        'pass-role': reviewerRoleId,
        cooldown: '30',
      }[key] ?? ''),
    },
    reply: async (payload) => payload,
  }, { db });
  assert.equal(db.prepare('SELECT retry_cooldown_minutes FROM universal_forms WHERE form_id = ?')
    .get(testingId).retry_cooldown_minutes, 30);
  assert.match(formDetailsPayload(db, testingId).embeds[0].data.description, /Failed-attempt cooldown:\*\* 30 minutes/);
  await handleUniversalFormsModal({
    customId: setup.data.custom_id,
    guildId,
    guild,
    user: { id: managerId },
    fields: {
      getTextInputValue: (key) => ({
        passing: '2',
        channel: channelId,
        roles: reviewerRoleId,
        'pass-role': reviewerRoleId,
        cooldown: '0',
      }[key] ?? ''),
    },
    reply: async (payload) => payload,
  }, { db });
  assert.equal(db.prepare('SELECT retry_cooldown_minutes FROM universal_forms WHERE form_id = ?')
    .get(testingId).retry_cooldown_minutes, 0);
  assert.match(formDetailsPayload(db, testingId).embeds[0].data.description, /Failed-attempt cooldown:\*\* Disabled/);
  for (const [title, description, answers, correct] of [
    ['What is 2+2?', 'A. Three\nB. Four\nC. Five\nD. Six', 'A||secondary\nB||success\nC||primary\nD||danger', '2'],
    ['Which is a color?', 'A. Table\nB. Blue\nC. Car\nD. Phone', 'A||secondary\nB||success\nC||primary\nD||danger', '2'],
    ['', 'A. Oak\nB. Pine\nC. Maple\nD. Birch', 'A||secondary\nB||success\nC||primary\nD||danger', '0'],
  ]) {
    const add = await handleUniversalFormsButton({
      customId: `mgmt:uf:testing_add:${testingId}`,
      guildId,
      guild,
      user: { id: managerId },
      showModal: async (modal) => modal,
    }, { db });
    assert.doesNotThrow(() => add.toJSON());
    assert.equal(add.toJSON().components.length, 5);
    await handleUniversalFormsModal({
      customId: add.data.custom_id,
      guildId,
      guild,
      user: { id: managerId },
      fields: {
        getTextInputValue: (key) => ({
          content: `${title}\n${description}`,
          answers: `${answers}\ncorrect=${String.fromCharCode(65 + Number(correct))}`,
          'image-info': '',
          position: 'right',
          dividers: 'title,image,description',
        }[key] ?? ''),
      },
      reply: async (payload) => payload,
    }, { db });
  }
  assert.equal(questionRows(db, testingId)[2].label, 'Question 3');
  assert.deepEqual(questionRows(db, testingId)[0].options.map((option) => option.label), ['A', 'B', 'C', 'D']);
  assert.match(questionRows(db, testingId)[0].description_text, /A\. Three/);
  assert.equal(questionRows(db, testingId)[0].correct_option, 2);
  assert.equal(questionRows(db, testingId)[0].image_position, 'right');
  const details = formDetailsPayload(db, testingId);
  assert.equal(details.components.flatMap((row) => row.components)
    .some((button) => button.data.label === 'Question Image & Dividers'), false);
  const questionDetails = await handleUniversalFormsSelect({
    customId: `mgmt:uf:question:${testingId}`,
    values: [questionRows(db, testingId)[0].question_id],
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  const editButton = questionDetails.components[0].components.find((button) => button.data.label === 'Edit');
  const selectedQuestionEditModal = await handleUniversalFormsButtonAction({
    customId: editButton.data.custom_id,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(selectedQuestionEditModal.toJSON().components.length, 5);
  const enabled = await handleUniversalFormsButton({
    customId: `mgmt:uf:enable:${testingId}`,
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  assert.match(enabled.embeds[0].data.description, /Status:\*\* Enabled/);
  assert.equal(db.prepare('SELECT enabled FROM universal_forms WHERE form_id = ?').get(testingId).enabled, 1);

  const blankTesting = createUniversalForm(db, guildId, managerId, {
    name: 'Blank Test Setup',
    workflowType: 'testing',
  });
  const blankSetup = await handleUniversalFormsButton({
    customId: `mgmt:uf:testing:${blankTesting}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.doesNotThrow(() => blankSetup.toJSON());
  const addQuestion = await handleUniversalFormsButton({
    customId: `mgmt:uf:testing_add:${blankTesting}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(addQuestion.toJSON().custom_id, `mgmt:uf:modal:testing_question:${blankTesting}:new`);

  const roleGrantId = createUniversalForm(db, guildId, managerId, {
    name: 'Role Grant',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
    workflowType: 'role_grant',
  });
  const roleDetails = formDetailsPayload(db, roleGrantId);
  assert.equal(JSON.stringify(roleDetails.components).includes('Easy A/B/C/D Panel'), false);
});

test('large testing forms keep editor responses within Discord limits and use image placeholders per question', async (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Large Driving Test',
    description: 'Driving safety context. '.repeat(40),
    destinationChannelId: channelId,
    workflowType: 'testing',
    passingScore: 25,
  });
  const options = 'settings:change=no,multiple=no\nA|A||primary\nB|B||secondary\nC|C||success\nD|D||danger';
  const componentIds = [];
  for (let index = 0; index < 25; index += 1) {
    const result = addOrUpdateQuestion(db, formId, null, {
      label: `${String(index + 1).padStart(2, '0')} ${'Q'.repeat(42)}`,
      answerType: 'choice',
      required: true,
      options,
      correctOption: index % 4,
    });
    assert.ok(result.questionId);
    db.prepare(`
      UPDATE universal_form_questions
      SET image_section_enabled = 1, image_position = 'right'
      WHERE question_id = ?
    `).run(result.questionId);
    componentIds.push(`gv:custom:${String(index).padStart(2, '0')}-${'x'.repeat(80)}`);
  }
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });
  for (const componentId of componentIds) {
    assert.equal(linkFormToButton(db, guildId, componentId, formId, managerId).error, undefined);
  }

  const details = formDetailsPayload(db, formId, 'Test question saved.');
  assert.ok(details.embeds[0].data.description.length <= 4096);
  assert.match(details.embeds[0].data.description, /17 more; use the question selector/);
  const questionPicker = details.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id === `mgmt:uf:question:${formId}`);
  assert.equal(questionPicker.options.length, 25);
  assert.equal(formPreviewPayload(db, formId).embeds.length, 5);

  let firstQuestion;
  await openUniversalFormById({
    guildId,
    user: { id: memberId },
    reply: async (payload) => { firstQuestion = payload; return payload; },
  }, { db }, formId);
  assert.match(JSON.stringify(firstQuestion.components[0].toJSON()), /1f6b8\.png/);
  const firstAnswer = firstQuestion.components[0].toJSON().components
    .flatMap((component) => component.components ?? [])
    .find((component) => component.custom_id?.startsWith('gv:form:testing:'));
  let secondQuestion;
  await handleTestingAnswer({
    customId: firstAnswer.custom_id,
    guildId,
    user: { id: memberId },
    update: async (payload) => { secondQuestion = payload; return payload; },
  }, { db });
  assert.match(JSON.stringify(secondQuestion.components[0].toJSON()), /1f6b8\.png/);
});

function openStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-universal-forms-'));
  const db = createDatabase(path.join(directory, 'forms.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function managerGuild() {
  const manager = { id: managerId, roles: { cache: new Map([[reviewerRoleId, {}]]) } };
  return {
    members: {
      fetch: async (userId) => userId === managerId
        ? manager
        : { id: userId, roles: { cache: new Map() } },
    },
  };
}

test('universal forms paginate private answers, persist a single submission, and enforce review permissions', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const knownOptions = new Set(knownFormButtonOptions(db, guildId).map((option) => option.value));
  assert.ok(knownOptions.has('gv:vehicle:register'));
  assert.equal(knownOptions.has('gv:application:driver_license'), true);
  assert.equal(knownOptions.has('gv:application:atsv'), false);
  const dashboard = formDashboardPayload(db, guildId);
  assert.equal(dashboard.components[0].components.some((button) => button.data.custom_id === 'mgmt:uf:official:driver_license'), false);
  const atsvForm = db.prepare(`
    SELECT form_id FROM universal_forms WHERE guild_id = ? AND workflow_type = 'atsv'
  `).get(guildId);
  db.prepare('UPDATE universal_forms SET destination_channel_id = ? WHERE form_id = ?').run(channelId, atsvForm.form_id);
  const extraAssessmentResult = addOrUpdateQuestion(db, atsvForm.form_id, null, {
    label: 'Unexpected extra question',
    answerType: 'choice',
    options: 'First choice\nSecond choice',
    required: true,
    correctOption: 0,
  });
  assert.ok(extraAssessmentResult.questionId, JSON.stringify(extraAssessmentResult));
  const extraAssessmentQuestion = extraAssessmentResult.questionId;
  assert.equal(questionRows(db, atsvForm.form_id).length, 11);
  assert.match(setFormEnabled(db, atsvForm.form_id, true).error, /exactly 10/);
  deleteQuestion(db, atsvForm.form_id, extraAssessmentQuestion);
  assert.deepEqual(setFormEnabled(db, atsvForm.form_id, true), { enabled: true });
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Vehicle Intake',
    description: 'Submit vehicle details.',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
    confirmationMessage: 'Thanks for your application.',
  });
  assert.match(linkFormToButton(db, guildId, 'gv:vehicle:register', formId, managerId).error, /Add at least one question/);
  for (let index = 0; index < 5; index += 1) {
    assert.ok(addOrUpdateQuestion(db, formId, null, {
      label: `Vehicle detail ${index + 1}`,
      answerType: 'short',
      required: true,
    }).questionId);
  }
  const numericQuestion = addOrUpdateQuestion(db, formId, null, {
    label: 'Vehicle year',
    answerType: 'number',
    required: true,
  }).questionId;
  assert.match(linkFormToButton(db, guildId, 'gv:vehicle:register', formId, managerId).error, /Enable this form/);
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });
  assert.equal(linkFormToButton(db, guildId, 'gv:vehicle:register', formId, managerId).componentId, 'gv:vehicle:register');
  assert.match(formLinkPickerPayload(db, guildId, formId).embeds[0].data.description, /gv:application:driver_license/);
  assert.doesNotMatch(formLinkPickerPayload(db, guildId, formId).embeds[0].data.description, /gv:application:atsv/);
  assert.match(linkFormToButton(db, guildId, 'mgmt:owner', formId, managerId).error, /Internal management/);
  assert.match(linkFormToButton(db, guildId, 'gv:custom_panel:edit:1234', formId, managerId).error, /Internal management/);
  const customButtonId = `gv:custom_panel:button:${'a'.repeat(32)}`;
  assert.equal(linkFormToButton(db, guildId, customButtonId, formId, managerId).componentId, customButtonId);

  const sent = [];
  const channel = {
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { id: `review-${sent.length}` };
    },
    messages: { fetch: async () => ({ edit: async (payload) => { sent.push(payload); } }) },
  };
  const client = {
    channels: { fetch: async (id) => id === channelId ? channel : null },
    users: { fetch: async () => ({ send: async () => {} }) },
  };
  const openButton = await handleLinkedFormButton({
    inGuild: () => true,
    guildId,
    customId: 'gv:vehicle:register',
    user: { id: memberId },
    showModal: async (modal) => modal,
  }, { db });
  const firstModal = openButton.toJSON();
  assert.match(firstModal.custom_id, /^gv:form:submit:[a-f0-9]{32}:0$/);
  assert.equal(firstModal.components.length, 5);

  const draftId = firstModal.custom_id.split(':')[3];
  const pageOne = await submitFormPage({
    customId: firstModal.custom_id,
    guildId,
    user: { id: memberId },
    fields: { getTextInputValue: (id) => `answer-${id}` },
    showModal: async (modal) => modal,
    reply: async (payload) => payload,
  }, { db, client });
  assert.match(pageOne.toJSON().custom_id, new RegExp(`^gv:form:submit:${draftId}:1$`));
  assert.equal(db.prepare('SELECT page FROM universal_form_drafts WHERE draft_id = ?').get(draftId).page, 1);
  const firstQuestion = questionRows(db, formId)[0];
  addOrUpdateQuestion(db, formId, firstQuestion.question_id, {
    label: 'Edited after the player started',
    answerType: 'short',
    required: true,
  });

  const invalidNumber = await submitFormPage({
    customId: pageOne.data.custom_id,
    guildId,
    user: { id: memberId },
    fields: { getTextInputValue: () => 'not a year' },
    reply: async (payload) => payload,
  }, { db, client });
  assert.match(invalidNumber.content, /valid number/i);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_submissions').get().count, 0);

  const completed = await submitFormPage({
    customId: pageOne.data.custom_id,
    guildId,
    user: { id: memberId },
    client,
    fields: { getTextInputValue: () => '2024' },
    reply: async (payload) => payload,
  }, { db, client });
  assert.match(completed.content, /review team has been notified/);
  const submission = db.prepare('SELECT * FROM universal_form_submissions').get();
  assert.equal(submission.status, 'pending');
  assert.equal(submission.review_message_id, 'review-1');
  assert.equal(JSON.parse(submission.answers_json).length, 6);
  assert.equal(JSON.parse(submission.answers_json)[0].label, firstQuestion.label);
  assert.equal(JSON.parse(submission.answers_json).at(-1).question_id, numericQuestion);
  assert.equal(sent[0].allowedMentions.parse.length, 0);
  const reviewActionIds = sent[0].components[0].components.map((component) => component.data.custom_id);
  assert.equal(new Set(reviewActionIds).size, reviewActionIds.length);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_submission_history WHERE submission_id = ?')
    .get(submission.submission_id).count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_drafts WHERE draft_id = ?').get(draftId).count, 0);

  const requestInfoModal = await handleFormReviewButton({
    customId: `gv:formreview:${submission.submission_id}:request_info`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.match(requestInfoModal.data.custom_id, /:note:/);
  let dm;
  client.users.fetch = async () => ({ send: async (message) => { dm = message; } });
  await handleFormReviewModal({
    customId: requestInfoModal.data.custom_id,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    client,
    fields: { getTextInputValue: () => 'Please include a clearer vehicle description.' },
    reply: async (payload) => payload,
  }, { db });
  assert.match(dm, /clearer vehicle description/);
  assert.equal(db.prepare('SELECT status, review_notes FROM universal_form_submissions WHERE submission_id = ?')
    .get(submission.submission_id).status, 'reviewing');

  const denied = await handleFormReviewButton({
    customId: `gv:formreview:${submission.submission_id}:accepted`,
    guildId,
    guild: managerGuild(),
    user: { id: memberId },
    reply: async (payload) => payload,
  }, { db });
  assert.match(denied.content, /do not have permission/);

  const accepted = await handleFormReviewButton({
    customId: `gv:formreview:${submission.submission_id}:accepted`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    client,
    update: async (payload) => payload,
  }, { db });
  assert.equal(accepted.embeds[0].data.description.includes('ACCEPTED'), true);
  assert.equal(db.prepare('SELECT status FROM universal_form_submissions WHERE submission_id = ?')
    .get(submission.submission_id).status, 'accepted');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_submission_history WHERE submission_id = ?')
    .get(submission.submission_id).count, 3);

  const repeated = await submitFormPage({
    customId: firstModal.custom_id,
    guildId,
    user: { id: memberId },
    fields: { getTextInputValue: () => 'answer' },
    reply: async (payload) => payload,
  }, { db, client });
  assert.match(repeated.content, /expired|another member/i);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM universal_form_submissions').get().count, 1);
});

test('universal form questions support select types, safe reorder, and duplication', (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, { name: 'Preferences' });
  const first = addOrUpdateQuestion(db, formId, null, {
    label: 'Favorite department',
    answerType: 'choice',
    required: true,
    options: 'Police\nFire\nCivilian',
  });
  db.prepare(`
    UPDATE universal_form_questions
    SET image_url = ?, image_position = 'right', image_section_enabled = 1,
        image_section_text = ?, divider_after_image = 1
    WHERE question_id = ?
  `).run('https://cdn.example.com/sign.png', 'Watch for pedestrians.', first.questionId);
  const second = addOrUpdateQuestion(db, formId, null, {
    label: 'Preferred shift',
    answerType: 'dropdown',
    required: false,
    options: 'Day\nNight',
  });
  const third = addOrUpdateQuestion(db, formId, null, {
    label: 'Available?',
    answerType: 'yes_no',
    required: true,
  });
  assert.ok(first.questionId && second.questionId && third.questionId);
  assert.equal(addOrUpdateQuestion(db, formId, null, {
    label: 'Too many radio options',
    answerType: 'choice',
    required: true,
    options: Array.from({ length: 11 }, (_, index) => `Option ${index + 1}`).join('\n'),
  }).error.includes('2–10 options'), true);
  assert.equal(reorderQuestion(db, formId, second.questionId, 'up'), true);
  assert.deepEqual(questionRows(db, formId).map((question) => question.question_id), [
    second.questionId, first.questionId, third.questionId,
  ]);
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });
  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(formId);
  const previewModal = answerPageModal(form, questionRows(db, formId), { draft_id: 'a'.repeat(32), page: 0 }).toJSON();
  assert.equal(previewModal.components.length, 3);
  assert.ok(previewModal.components.every((component) => component.component.custom_id.startsWith('a')));

  const duplicateId = duplicateForm(db, formId, managerId);
  const duplicateQuestions = questionRows(db, duplicateId);
  assert.equal(duplicateQuestions.length, 3);
  assert.equal(duplicateQuestions[0].label, 'Preferred shift');
  assert.equal(duplicateQuestions[1].image_url, 'https://cdn.example.com/sign.png');
  assert.equal(duplicateQuestions[1].image_section_enabled, 1);
  assert.equal(duplicateQuestions[1].image_section_text, 'Watch for pedestrians.');
  assert.equal(duplicateQuestions[1].divider_after_image, 1);
  assert.equal(db.prepare('SELECT enabled FROM universal_forms WHERE form_id = ?').get(duplicateId).enabled, 0);
});

test('Driver License linked forms require insurance and grant the configured role on approval', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const driverLicenseRoleId = 'driver-license-role-id';
  setConfigValue(db, 'role_driver_license', [driverLicenseRoleId]);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Driver Verification',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
    workflowType: 'role_grant',
  });
  addOrUpdateQuestion(db, formId, null, { label: 'Roblox username', answerType: 'short', required: true });
  assert.match(setFormEnabled(db, formId, true).error, /review channel and a role to grant/i);
  let grantRoleModal;
  await handleUniversalFormsButton({
    customId: `mgmt:uf:grant_role:${formId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => { grantRoleModal = modal; return modal; },
  }, { db });
  assert.ok(grantRoleModal.toJSON().components.some((row) => row.components.some((component) => component.custom_id === 'certification-type')));
  await handleUniversalFormsModal({
    customId: grantRoleModal.data.custom_id,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    fields: { getTextInputValue: (key) => ({ role: reviewerRoleId, 'certification-type': '' })[key] },
    reply: async (payload) => payload,
  }, { db });
  assert.doesNotMatch(formDetailsPayload(db, formId).embeds[0].data.description, /also verifies Driver Certification/);
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });
  assert.deepEqual(linkFormToButton(db, guildId, 'gv:application:driver_license', formId, managerId), {
    componentId: 'gv:application:driver_license',
  });
  let openedForm;
  await handleLinkedFormButton({
    inGuild: () => true,
    customId: 'gv:application:driver_license',
    guildId,
    user: { id: memberId },
    showModal: async (payload) => { openedForm = payload; return payload; },
  }, { db });
  assert.match(openedForm.data.custom_id, /^gv:form:/);

  const submissionId = 'a'.repeat(32);
  const now = new Date().toISOString();
  const previousRequestAt = new Date(Date.now() - 60_000).toISOString();
  db.prepare(`
    INSERT INTO driver_license_requests
      (guild_id, user_id, license_expires_at, status, submitted_at)
    VALUES (?, ?, ?, 'pending', ?)
  `).run(guildId, memberId, '2028-12-31T23:59:59.999Z', previousRequestAt);
  db.prepare(`
    INSERT INTO universal_form_submissions
      (submission_id, draft_id, form_id, guild_id, user_id, answers_json, destination_channel_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?)
  `).run(submissionId, 'b'.repeat(32), formId, guildId, memberId, channelId, now, now);

  const grantedRoles = [];
  const applicant = {
    id: memberId,
    roles: {
      cache: new Map(),
      add: async (roles) => grantedRoles.push(...roles.map((role) => role.id)),
    },
  };
  const reviewer = { id: managerId, roles: { cache: new Map([[reviewerRoleId, {}]]) } };
  const guild = {
    members: {
      me: { permissions: { has: () => true }, roles: { highest: { comparePositionTo: () => 1 } } },
      fetch: async (id) => id === managerId ? reviewer : applicant,
    },
    roles: { fetch: async (id) => ({
      id,
      name: id === driverLicenseRoleId ? 'Driver License' : 'Driver',
      managed: false,
      permissions: { has: () => false },
    }) },
  };
  let notification;
  const client = { users: { fetch: async () => ({ send: async (message) => { notification = message.content; } }) } };
  const review = {
    customId: `gv:formreview:${submissionId}:accepted`,
    guildId,
    guild,
    user: { id: managerId },
    client,
    reply: async (payload) => payload,
    update: async (payload) => payload,
  };
  let insuranceError;
  await handleFormReviewButton({
    ...review,
    reply: async (payload) => { insuranceError = payload; return payload; },
  }, { db });
  assert.match(insuranceError.content, /active vehicle insurance/);
  assert.equal(db.prepare('SELECT status FROM universal_form_submissions WHERE submission_id = ?')
    .get(submissionId).status, 'pending');
  const paidUntil = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO vehicle_insurance_memberships
      (guild_id, user_id, status, fee, paid_until, next_charge_at, created_at, updated_at)
    VALUES (?, ?, 'active', 250, ?, ?, ?, ?)
  `).run(guildId, memberId, paidUntil, paidUntil, now, now);
  const accepted = await handleFormReviewButton(review, { db });
  assert.equal(accepted.embeds[0].data.description.includes('ACCEPTED'), true);
  assert.deepEqual(grantedRoles, [reviewerRoleId, driverLicenseRoleId]);
  assert.match(notification, /granted the \*\*Driver\*\* role/);
  assert.match(notification, /Driver certification is now verified/);
  const certification = require('../src/commands/applications').certificationEmbed(db, guildId, memberId);
  assert.match(certification.data.description, /Driver License:\*\* ✅ Staff-approved form/);
  assert.deepEqual(JSON.parse(db.prepare(`
    SELECT details_json FROM universal_form_submission_history WHERE submission_id = ? AND action = 'accepted'
  `).get(submissionId).details_json), {
    roleId: reviewerRoleId,
    additionalRoleIds: [driverLicenseRoleId],
  });
});

test('forms can configure a custom acceptance DM with submission placeholders', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Custom Acceptance',
    destinationChannelId: channelId,
    reviewRoleIds: [reviewerRoleId],
  });
  const edit = await handleUniversalFormsButton({
    customId: `mgmt:uf:accept_dm:${formId}`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(edit.toJSON().custom_id, `mgmt:uf:modal:accept_dm:${formId}`);
  await handleUniversalFormsModal({
    customId: edit.toJSON().custom_id,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    fields: { getTextInputValue: () => 'Welcome to {{form_name}}! Ref {{submission_id}}.' },
    reply: async (payload) => payload,
  }, { db });
  const submissionId = 'a'.repeat(32);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO universal_form_submissions
      (submission_id, draft_id, form_id, guild_id, user_id, answers_json, destination_channel_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?)
  `).run(submissionId, 'b'.repeat(32), formId, guildId, memberId, channelId, now, now);
  let notification;
  await handleFormReviewButton({
    customId: `gv:formreview:${submissionId}:accepted`,
    guildId,
    guild: managerGuild(),
    user: { id: managerId },
    client: { users: { fetch: async () => ({ send: async (message) => { notification = message.content; } }) } },
    update: async (payload) => payload,
  }, { db });
  assert.equal(notification, 'Welcome to Custom Acceptance! Ref aaaaaaaa.');
});

test('Ticket Forms require a review channel and create tracked review submissions', async (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Police Support Ticket',
    description: 'Request a private review from the police team.',
    workflowType: 'ticket',
  });
  addOrUpdateQuestion(db, formId, null, { label: 'What do you need help with?', answerType: 'long', required: true });
  assert.match(setFormEnabled(db, formId, true).error, /review channel/i);
  configureForm(db, formId, {
    name: 'Police Support Ticket',
    description: 'Request a private review from the police team.',
    destinationChannelId: channelId,
    reviewRoleIds: reviewerRoleId,
    confirmationMessage: 'Your ticket is in the review queue.',
  });
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });
  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(formId);
  const draft = startFormDraft(db, form, memberId);
  const sent = [];
  const client = {
    channels: { fetch: async () => ({ isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: 'ticket-review-message' }; } }) },
  };
  const interaction = {
    customId: `gv:form:submit:${draft.draft_id}:0`,
    guildId,
    user: { id: memberId },
    client,
    fields: { getTextInputValue: () => 'I need help with a vehicle citation.' },
    deferReply: async () => { interaction.deferred = true; },
    deferred: false,
    editReply: async (payload) => payload,
    reply: async () => { throw new Error('Modal submissions must edit the deferred response.'); },
  };
  await acknowledgeModalSubmit(interaction);
  const response = await submitFormPage(interaction, { db, client });
  assert.match(response.content, /ticket is in the review queue/);
  assert.match(response.content, /review team has been notified/);
  const submission = db.prepare('SELECT status, review_message_id FROM universal_form_submissions WHERE form_id = ?').get(formId);
  assert.deepEqual(submission, { status: 'pending', review_message_id: 'ticket-review-message' });
  assert.equal(sent.length, 1);
  assert.match(formDetailsPayload(db, formId).embeds[0].data.description, /Custom ticket form/);
});

test('Universal Form Builder opens create, question, and blank-settings modals for management', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const guild = managerGuild();
  const typePicker = await handleUniversalFormsButton({
    customId: 'mgmt:uf:create',
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
    reply: async (payload) => payload,
  }, { db });
  assert.equal(typePicker.components[0].components[0].data.custom_id, 'mgmt:uf:workflow');
  const workflowOptions = typePicker.components[0].components[0].toJSON().options.map((option) => option.value);
  assert.ok(!workflowOptions.includes('ticket'));
  let rejectedTicketWorkflow;
  await handleUniversalFormsSelect({
    customId: 'mgmt:uf:workflow',
    values: ['ticket'],
    guildId,
    guild,
    user: { id: managerId },
    reply: async (payload) => { rejectedTicketWorkflow = payload; return payload; },
  }, { db });
  assert.match(rejectedTicketWorkflow.content, /Choose Regular Form, Review & Grant Role, or Auto-Graded Test/);
  const createModal = await handleUniversalFormsSelect({
    customId: 'mgmt:uf:workflow',
    values: ['role_grant'],
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(createModal.toJSON().custom_id, 'mgmt:uf:modal:create:role_grant');

  const formId = createUniversalForm(db, guildId, managerId, { name: 'Blank Settings' });
  const questionModal = await handleUniversalFormsButton({
    customId: `mgmt:uf:add:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
    reply: async (payload) => payload,
  }, { db });
  assert.equal(questionModal.toJSON().custom_id, `mgmt:uf:modal:question:${formId}:new`);
  assert.equal(questionModal.toJSON().components.length, 5);
  assert.ok(questionModal.toJSON().components.every((component) => component.type === 1));

  const settingsModal = await handleUniversalFormsButton({
    customId: `mgmt:uf:configure:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
    reply: async (payload) => payload,
  }, { db });
  assert.equal(settingsModal.toJSON().custom_id, `mgmt:uf:modal:configure:${formId}`);
});

test('form manager creates and enables a form, adds a typed question, and links known or manual button IDs', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  const guild = managerGuild();
  const created = await handleUniversalFormsModal({
    customId: 'mgmt:uf:modal:create',
    guildId,
    guild,
    user: { id: managerId },
    fields: {
      getTextInputValue: (key) => ({
        name: 'License Application',
        description: 'Apply for a roleplay license.',
        channel: channelId,
        roles: reviewerRoleId,
        confirmation: 'Application submitted.',
      }[key]),
    },
    reply: async (payload) => payload,
  }, { db });
  assert.ok(created?.components, JSON.stringify(created));
  const addButtonId = created.components[0].components[0].data.custom_id;
  const formId = addButtonId.split(':').at(-1);
  const questionModal = await handleUniversalFormsButton({
    customId: addButtonId,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(questionModal.data.custom_id, `mgmt:uf:modal:question:${formId}:new`);

  const withQuestion = await handleUniversalFormsModal({
    customId: questionModal.data.custom_id,
    guildId,
    guild,
    user: { id: managerId },
    fields: {
      getTextInputValue: (key) => ({
        label: 'Preferred vehicle',
        type: 'choice',
        required: 'required',
        options: 'Car\nTruck',
      }[key] ?? ''),
    },
    reply: async (payload) => payload,
  }, { db });
  const toggleButton = withQuestion.components[0].components[3].data.custom_id;
  assert.match(toggleButton, /^mgmt:uf:enable:[a-f0-9]{32}$/);
  const enabled = await handleUniversalFormsButton({
    customId: toggleButton,
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  assert.match(enabled.embeds[0].data.description, /Status:\*\* Enabled/);
  const disableButton = enabled.components[0].components[3].data.custom_id;
  assert.match(disableButton, /^mgmt:uf:disable:[a-f0-9]{32}$/);
  const disabled = await handleUniversalFormsButton({
    customId: disableButton,
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  assert.match(disabled.embeds[0].data.description, /Status:\*\* Disabled/);
  await handleUniversalFormsButton({
    customId: `mgmt:uf:enable:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });

  const panelId = 'c'.repeat(32);
  const customButtonId = 'a'.repeat(32);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO custom_panels
      (panel_id, guild_id, name, title, description, color_hex, footer_text, created_by, created_at, updated_at)
    VALUES (?, ?, 'Apply Panel', 'Apply', '', '#4388D1', '', ?, ?, ?)
  `).run(panelId, guildId, managerId, now, now);
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, 'Apply', '', 'primary', 'feature', 'wallet')
  `).run(customButtonId, panelId);
  const linkButton = await handleUniversalFormsButton({
    customId: `mgmt:uf:link:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  const componentId = `gv:custom_panel:button:${customButtonId}`;
  const componentOptions = linkButton.components[0].components[0].toJSON().options;
  assert.ok(componentOptions.some((option) => option.value === componentId));
  const linked = await handleUniversalFormsSelect({
    customId: `mgmt:uf:link_select:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    values: [componentId],
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db });
  assert.ok(linked.embeds[0].data.description.includes(componentId));

  const linkAgain = await handleUniversalFormsButton({
    customId: `mgmt:uf:link:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  const manualId = linkAgain.components.at(-1).components[0].toJSON().custom_id;
  const manualModal = await handleUniversalFormsButton({
    customId: manualId,
    guildId,
    guild,
    user: { id: managerId },
    showModal: async (modal) => modal,
  }, { db });
  const manualLinked = await handleUniversalFormsModal({
    customId: manualModal.data.custom_id,
    guildId,
    guild,
    user: { id: managerId },
    fields: { getTextInputValue: () => 'gv:custom:license-apply' },
    reply: async (payload) => payload,
  }, { db });
  assert.match(manualLinked.embeds[0].data.description, /gv:custom:license-apply/);
});

test('Town Jobs role buttons appear in the form picker and open the linked form', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [reviewerRoleId]);
  setConfigValue(db, 'TOWN_JOBS_ROLE_OPTIONS', [{ id: 'a1b2c3d4', label: 'Police' }]);
  const guild = managerGuild();
  const formId = createUniversalForm(db, guildId, managerId, { name: 'Police Application' });
  addOrUpdateQuestion(db, formId, null, { label: 'Why do you want to join?', answerType: 'long', required: true });
  setFormEnabled(db, formId, true);

  const picker = await handleUniversalFormsButton({
    customId: `mgmt:uf:link:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    update: async (payload) => payload,
  }, { db });
  const pickerOptions = picker.components[0].components[0].toJSON().options;
  const componentId = 'gv:townjobs:role:a1b2c3d4';
  assert.ok(pickerOptions.some((option) => option.value === componentId && option.label === 'Town Jobs: Police'));

  const linked = await handleUniversalFormsSelect({
    customId: `mgmt:uf:link_select:${formId}`,
    guildId,
    guild,
    user: { id: managerId },
    values: [componentId],
    update: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db });
  assert.match(linked.embeds[0].data.description, /Linked to `gv:townjobs:role:a1b2c3d4`/);

  const opened = await handleLinkedFormButton({
    customId: componentId,
    guildId,
    inGuild: () => true,
    user: { id: memberId },
    showModal: async (modal) => modal,
  }, { db });
  assert.match(opened.data.custom_id, /^gv:form:submit:[a-f0-9]{32}:0$/);
});
