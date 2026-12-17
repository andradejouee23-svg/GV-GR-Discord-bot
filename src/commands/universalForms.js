const { randomInt, randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  RadioGroupBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { fetchGuildMember, getConfigValue, hasRoleGroup, makeEmbed } = require('../utils/discord');

const draftLifetimeMs = 30 * 60_000;
const questionsPerPage = 5;
const answerTypes = [
  { label: 'Short text', value: 'short' },
  { label: 'Long text', value: 'long' },
  { label: 'Number', value: 'number' },
  { label: 'Multiple choice', value: 'choice' },
  { label: 'Dropdown', value: 'dropdown' },
  { label: 'Yes / No', value: 'yes_no' },
];

function makeId() {
  return randomUUID().replaceAll('-', '');
}

function questionRows(db, formId) {
  return db.prepare('SELECT * FROM universal_form_questions WHERE form_id = ? ORDER BY position').all(formId)
    .map((question) => ({ ...question, options: JSON.parse(question.options_json) }));
}

function formPageSize(form) {
  return form.workflow_type === 'atsv' ? 1 : questionsPerPage;
}

function shuffleQuestions(questions) {
  const shuffled = [...questions];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

function validateQuestion(label, answerType, rawOptions) {
  const cleanLabel = String(label ?? '').trim();
  if (!cleanLabel || cleanLabel.length > 45) return { error: 'Question labels must contain 1–45 characters.' };
  if (!answerTypes.some((type) => type.value === answerType)) return { error: 'Choose a supported answer type.' };

  let options = [];
  if (['choice', 'dropdown'].includes(answerType)) {
    options = String(rawOptions ?? '').split('\n').map((option) => option.trim()).filter(Boolean);
    const maxOptions = answerType === 'choice' ? 10 : 25;
    if (options.length < 2 || options.length > maxOptions || options.some((option) => option.length > 100)) {
      return { error: `This question type needs 2–${maxOptions} options, each no longer than 100 characters.` };
    }
    if (new Set(options.map((option) => option.toLocaleLowerCase())).size !== options.length) {
      return { error: 'Question options must be unique.' };
    }
  } else if (String(rawOptions ?? '').trim()) {
    return { error: 'Only multiple-choice and dropdown questions use options.' };
  }
  return { question: { label: cleanLabel, answerType, options } };
}

function createUniversalForm(db, guildId, actorId, {
  name,
  description = '',
  destinationChannelId = null,
  reviewRoleIds = [],
  confirmationMessage = '',
  workflowType = 'standard',
  grantRoleId = null,
  grantCertificationType = null,
  passingScore = 7,
}) {
  const cleanName = String(name ?? '').trim();
  const cleanDescription = String(description ?? '').trim();
  const channelId = String(destinationChannelId ?? '').trim() || null;
  if (!cleanName || cleanName.length > 100) throw new Error('Form names must contain 1–100 characters.');
  if (cleanDescription.length > 1000) throw new Error('Form descriptions cannot exceed 1,000 characters.');
  if (channelId && !/^\d{17,20}$/.test(channelId)) throw new Error('Enter a valid Discord channel ID.');
  if (!Array.isArray(reviewRoleIds) || reviewRoleIds.length > 20 || reviewRoleIds.some((id) => !/^\d{17,20}$/.test(id))) {
    throw new Error('Review roles must be valid Discord role IDs.');
  }
  const confirmation = String(confirmationMessage ?? '').trim();
  if (confirmation.length > 1000) throw new Error('Confirmation messages cannot exceed 1,000 characters.');
  if (!['standard', 'atsv', 'driver_license', 'role_grant', 'ticket'].includes(workflowType)) throw new Error('Choose a supported form workflow.');
  const cleanGrantRoleId = String(grantRoleId ?? '').trim() || null;
  if (cleanGrantRoleId && !/^\d{17,20}$/.test(cleanGrantRoleId)) throw new Error('The role to grant must be a valid Discord role ID.');
  if (grantCertificationType && !['atsv', 'driver_license'].includes(grantCertificationType)) throw new Error('Choose a supported driver certification type.');
  if (grantCertificationType && !cleanGrantRoleId) throw new Error('Configure a role before linking a driver certification.');
  if (!Number.isSafeInteger(passingScore) || passingScore < 1 || passingScore > 10) throw new Error('Assessment passing scores must be from 1 to 10.');
  const formId = makeId();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO universal_forms
      (form_id, guild_id, name, description, destination_channel_id, review_role_ids_json, grant_role_id, grant_certification_type, confirmation_message,
       workflow_type, passing_score, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(formId, guildId, cleanName, cleanDescription, channelId, JSON.stringify([...new Set(reviewRoleIds)]), cleanGrantRoleId,
    grantCertificationType, confirmation, workflowType, passingScore, actorId, now, now);
  return formId;
}

function addOrUpdateQuestion(db, formId, questionId, payload) {
  const form = db.prepare('SELECT form_id, workflow_type FROM universal_forms WHERE form_id = ? AND deleted_at IS NULL').get(formId);
  if (!form) return { error: 'This form is no longer available.' };
  const validated = validateQuestion(payload.label, payload.answerType, payload.options);
  if (validated.error) return validated;
  const correctOption = payload.correctOption === '' || payload.correctOption == null
    ? null
    : Number(payload.correctOption);
  const existingPosition = questionId
    ? db.prepare('SELECT position FROM universal_form_questions WHERE question_id = ? AND form_id = ?').get(questionId, formId)?.position
    : null;
  const questionCount = db.prepare('SELECT COUNT(*) AS count FROM universal_form_questions WHERE form_id = ?').get(formId).count;
  const driverIdentityQuestion = form.workflow_type === 'driver_license'
    && (existingPosition != null ? existingPosition < 2 : questionCount < 2);
  if (driverIdentityQuestion
    && (validated.question.answerType !== 'short' || correctOption !== null)) {
    return { error: 'The first two Driver Application questions must be plain text identity fields.' };
  }
  if (['atsv', 'driver_license'].includes(form.workflow_type) && !driverIdentityQuestion
    && (validated.question.answerType !== 'choice'
      || !Number.isSafeInteger(correctOption)
      || correctOption < 0
      || correctOption >= validated.question.options.length)) {
    return { error: 'Assessment questions must be multiple choice and include a valid correct option number.' };
  }
  const now = new Date().toISOString();
  if (questionId) {
    const changed = db.prepare(`
      UPDATE universal_form_questions SET label = ?, answer_type = ?, required = ?, options_json = ?, correct_option = ?
      WHERE question_id = ? AND form_id = ?
    `).run(validated.question.label, validated.question.answerType, Number(Boolean(payload.required)),
      JSON.stringify(validated.question.options), correctOption, questionId, formId).changes;
    if (!changed) return { error: 'This question no longer exists.' };
    db.prepare('UPDATE universal_forms SET updated_at = ? WHERE form_id = ?').run(now, formId);
    return { questionId };
  }
  const count = db.prepare('SELECT COUNT(*) AS count FROM universal_form_questions WHERE form_id = ?').get(formId).count;
  if (count >= 25) return { error: 'A form can contain at most 25 questions.' };
  const id = makeId();
  const insertQuestionWithAnswer = db.prepare(`
    INSERT INTO universal_form_questions
      (question_id, form_id, position, label, answer_type, required, options_json, correct_option)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertQuestionWithAnswer.run(id, formId, count, validated.question.label, validated.question.answerType,
    Number(Boolean(payload.required)), JSON.stringify(validated.question.options), correctOption);
  db.prepare('UPDATE universal_forms SET updated_at = ? WHERE form_id = ?').run(now, formId);
  return { questionId: id };
}

function reorderQuestion(db, formId, questionId, direction) {
  if (!['up', 'down'].includes(direction)) return false;
  const rows = questionRows(db, formId);
  const index = rows.findIndex((question) => question.question_id === questionId);
  const targetIndex = index + (direction === 'up' ? -1 : 1);
  if (index < 0 || targetIndex < 0 || targetIndex >= rows.length) return false;
  const reorder = db.transaction(() => {
    db.prepare('UPDATE universal_form_questions SET position = position + 100 WHERE form_id = ?').run(formId);
    const update = db.prepare('UPDATE universal_form_questions SET position = ? WHERE question_id = ? AND form_id = ?');
    rows.forEach((question, currentIndex) => {
      const newIndex = currentIndex === index ? targetIndex : currentIndex === targetIndex ? index : currentIndex;
      update.run(newIndex, question.question_id, formId);
    });
    db.prepare('UPDATE universal_forms SET updated_at = ? WHERE form_id = ?').run(new Date().toISOString(), formId);
  });
  reorder();
  return true;
}

function deleteQuestion(db, formId, questionId) {
  const removed = db.prepare('DELETE FROM universal_form_questions WHERE form_id = ? AND question_id = ?').run(formId, questionId).changes;
  if (!removed) return false;
  const rows = questionRows(db, formId);
  const reorder = db.transaction(() => {
    db.prepare('UPDATE universal_form_questions SET position = position + 100 WHERE form_id = ?').run(formId);
    const update = db.prepare('UPDATE universal_form_questions SET position = ? WHERE question_id = ?');
    rows.forEach((question, index) => update.run(index, question.question_id));
    db.prepare('UPDATE universal_forms SET updated_at = ? WHERE form_id = ?').run(new Date().toISOString(), formId);
  });
  reorder();
  return true;
}

function setFormEnabled(db, formId, enabled) {
  const form = db.prepare('SELECT workflow_type, destination_channel_id, grant_role_id FROM universal_forms WHERE form_id = ? AND deleted_at IS NULL').get(formId);
  if (!form) return { error: 'This form no longer exists.' };
  const questions = questionRows(db, formId);
  if (enabled && questions.length === 0) return { error: 'Add at least one question before enabling this form.' };
  if (enabled && ['atsv', 'driver_license'].includes(form.workflow_type)) {
    const assessmentQuestions = questions.filter((question) => question.correct_option !== null);
    if (!form.destination_channel_id) return { error: 'Configure a private review channel before enabling this assessment.' };
    if (assessmentQuestions.length !== 10
      || (form.workflow_type === 'atsv' && questions.length !== 10)
      || assessmentQuestions.some((question) =>
      question.answer_type !== 'choice'
      || !Number.isSafeInteger(question.correct_option)
      || question.correct_option < 0
      || question.correct_option >= question.options.length
      || !question.required)) {
      return { error: 'Assessments need exactly 10 required multiple-choice questions with valid correct answers and no extra questions.' };
    }
    if (form.workflow_type === 'driver_license'
      && (questions.length !== 12
        || questions[0].answer_type !== 'short' || !questions[0].required
        || questions[1].answer_type !== 'short' || !questions[1].required)) {
      return { error: 'The driver application must include required Roblox and Discord username questions before its 10 scored questions.' };
    }
  }
  if (enabled && form.workflow_type === 'role_grant'
    && (!form.destination_channel_id || !form.grant_role_id)) {
    return { error: 'Review & Grant Role forms need a review channel and a role to grant before enabling.' };
  }
  if (enabled && form.workflow_type === 'ticket' && !form.destination_channel_id) {
    return { error: 'Ticket forms need a review channel before they can be enabled.' };
  }
  const changed = db.prepare(`
    UPDATE universal_forms SET enabled = ?, updated_at = ? WHERE form_id = ? AND deleted_at IS NULL
  `).run(Number(Boolean(enabled)), new Date().toISOString(), formId).changes;
  return changed ? { enabled: Boolean(enabled) } : { error: 'This form no longer exists.' };
}

function configureForm(db, formId, { name, description, destinationChannelId, reviewRoleIds, confirmationMessage }) {
  const cleanName = String(name ?? '').trim();
  const cleanDescription = String(description ?? '').trim();
  const channelId = String(destinationChannelId ?? '').trim() || null;
  const roles = [...new Set(String(reviewRoleIds ?? '').split(/[\s,]+/).filter(Boolean))];
  const confirmation = String(confirmationMessage ?? '').trim();
  if (!cleanName || cleanName.length > 100) return { error: 'Form names must contain 1–100 characters.' };
  if (cleanDescription.length > 1000 || confirmation.length > 1000) return { error: 'Description and confirmation text may contain at most 1,000 characters.' };
  if (channelId && !/^\d{17,20}$/.test(channelId)) return { error: 'Enter a valid Discord channel ID, or leave it blank.' };
  if (roles.length > 20 || roles.some((id) => !/^\d{17,20}$/.test(id))) return { error: 'Review roles must be valid Discord role IDs (up to 20). Separate them with commas or spaces.' };
  const changed = db.prepare(`
    UPDATE universal_forms SET name = ?, description = ?, destination_channel_id = ?, review_role_ids_json = ?,
      confirmation_message = ?, updated_at = ? WHERE form_id = ? AND deleted_at IS NULL
  `).run(cleanName, cleanDescription, channelId, JSON.stringify(roles), confirmation, new Date().toISOString(), formId).changes;
  return changed ? { ok: true } : { error: 'This form no longer exists.' };
}

function setFormGrantRole(db, formId, roleId, certificationType = null) {
  const cleanRoleId = String(roleId ?? '').trim() || null;
  if (cleanRoleId && !/^\d{17,20}$/.test(cleanRoleId)) return { error: 'Enter a valid Discord role ID, or leave it blank to clear.' };
  const cleanCertificationType = String(certificationType ?? '').trim() || null;
  if (cleanCertificationType && !['atsv', 'driver_license'].includes(cleanCertificationType)) {
    return { error: 'Choose no certification, ATSV, or Driver Certification.' };
  }
  if (cleanCertificationType && !cleanRoleId) return { error: 'Configure a role before linking a driver certification.' };
  const changed = db.prepare(`
    UPDATE universal_forms SET grant_role_id = ?, grant_certification_type = ?, updated_at = ?
    WHERE form_id = ? AND workflow_type = 'role_grant' AND deleted_at IS NULL
  `).run(cleanRoleId, cleanCertificationType, new Date().toISOString(), formId).changes;
  return changed ? { ok: true } : { error: 'This Review & Grant Role form no longer exists.' };
}

function duplicateForm(db, formId, actorId) {
  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND deleted_at IS NULL').get(formId);
  if (!form) return null;
  const newFormId = createUniversalForm(db, form.guild_id, actorId, {
    name: `${form.name} (copy)`.slice(0, 100),
    description: form.description,
    destinationChannelId: form.destination_channel_id,
    reviewRoleIds: JSON.parse(form.review_role_ids_json),
    confirmationMessage: form.confirmation_message,
    workflowType: form.workflow_type,
    grantRoleId: form.grant_role_id,
    grantCertificationType: form.grant_certification_type,
    passingScore: form.passing_score,
  });
  const insertQuestion = db.prepare(`
    INSERT INTO universal_form_questions
      (question_id, form_id, position, label, answer_type, required, options_json, correct_option)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const copyQuestions = db.transaction(() => {
    for (const question of questionRows(db, formId)) {
      insertQuestion.run(makeId(), newFormId, question.position, question.label, question.answer_type, question.required,
        question.options_json, question.correct_option);
    }
  });
  copyQuestions();
  return newFormId;
}

function linkFormToButton(db, guildId, componentId, formId, actorId) {
  const cleanComponentId = String(componentId ?? '').trim();
  if (!cleanComponentId || cleanComponentId.length > 100 || /[\u0000-\u001f]/.test(cleanComponentId)) {
    return { error: 'Component IDs must contain 1–100 printable characters.' };
  }
  if (/^(?:mgmt:|owner:|gv:form(?:review|:submit):|gv:custom_panel:(?!button:[a-f0-9]{32}$))/.test(cleanComponentId)) {
    return { error: 'Internal management and form-review controls cannot be redirected.' };
  }
  const form = db.prepare('SELECT enabled FROM universal_forms WHERE form_id = ? AND guild_id = ? AND deleted_at IS NULL')
    .get(formId, guildId);
  if (!form) return { error: 'This form no longer exists in this server.' };
  if (questionRows(db, formId).length === 0) return { error: 'Add at least one question before linking this form.' };
  if (!form.enabled) return { error: 'Enable this form before linking it to a button.' };
  db.prepare(`
    INSERT INTO universal_form_button_links (guild_id, component_id, form_id, created_by, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, component_id) DO UPDATE SET
      form_id = excluded.form_id, created_by = excluded.created_by, created_at = excluded.created_at
  `).run(guildId, cleanComponentId, formId, actorId, new Date().toISOString());
  return { componentId: cleanComponentId };
}

function formDashboardPayload(db, guildId) {
  const forms = db.prepare(`
    SELECT f.form_id, f.name, f.enabled, f.workflow_type, COUNT(q.question_id) AS question_count,
      (SELECT COUNT(*) FROM universal_form_submissions s WHERE s.form_id = f.form_id) AS submission_count
    FROM universal_forms f LEFT JOIN universal_form_questions q ON q.form_id = f.form_id
    WHERE f.guild_id = ? AND f.deleted_at IS NULL
    GROUP BY f.form_id ORDER BY f.updated_at DESC LIMIT 25
  `).all(guildId);
  const description = forms.length
    ? forms.map((form) => `${form.enabled ? '🟢' : '⚪'} **${form.name}** • ${form.question_count} questions • ${form.submission_count} submissions`).join('\n')
    : 'No universal forms yet. Create a form to define reusable questions and connect it to a Discord button.';
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mgmt:uf:create').setLabel('Create Form').setEmoji('➕').setStyle(ButtonStyle.Success),
  )];
  if (forms.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId('mgmt:uf:select')
      .setPlaceholder('Choose a form to manage')
      .addOptions(forms.map((form) => ({
        label: form.name.slice(0, 100),
        value: form.form_id,
        description: `${form.enabled ? 'Enabled' : 'Disabled'} • ${form.question_count} questions • ${form.submission_count} submissions`.slice(0, 100),
      })))));
  }
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🧩 GV GR • UNIVERSAL FORM BUILDER', description)],
    components,
  };
}

function formDetailsPayload(db, formId, notice = '') {
  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND deleted_at IS NULL').get(formId);
  if (!form) return null;
  const questions = questionRows(db, formId);
  const links = db.prepare('SELECT component_id FROM universal_form_button_links WHERE form_id = ? ORDER BY component_id').all(formId);
  const submissionCount = db.prepare('SELECT COUNT(*) AS count FROM universal_form_submissions WHERE form_id = ?').get(formId).count;
  const questionSummary = questions.length
    ? questions.map((question, index) => `${index + 1}. ${question.required ? '🔒' : '▫️'} **${question.label}** · ${question.answer_type.replace('_', ' ')}`).join('\n')
    : 'No questions yet.';
  const workflowGuidance = form.workflow_type === 'atsv'
    ? 'Official ATSV assessment • requires a private review channel and exactly 10 required scored multiple-choice questions.'
    : form.workflow_type === 'driver_license'
      ? 'Official Driver License Test Center • requires a private review channel, 2 required short-answer identity questions, and exactly 10 required scored multiple-choice questions.'
      : form.workflow_type === 'role_grant'
        ? `Review & Grant Role • reviewers approve submissions and grant ${form.grant_role_id ? `<@&${form.grant_role_id}>` : 'a configured role'}${form.grant_certification_type ? `; also verifies ${form.grant_certification_type === 'atsv' ? 'ATSV' : 'Driver Certification'}` : ''}; requires a private review channel.`
        : form.workflow_type === 'ticket'
          ? 'Custom ticket form • submissions are tracked with review status and history; requires a private review channel.'
          : 'Regular form • add at least one question before enabling.';
  const embed = makeEmbed(config.EMBED_COLORS.info, `📝 ${form.name}`,
    `${notice ? `${notice}\n\n` : ''}${form.description || 'No description set.'}\n\n**Workflow:** ${workflowGuidance}\n**Status:** ${form.enabled ? 'Enabled' : 'Disabled'}\n**Questions:** ${questions.length}\n**Submissions:** ${submissionCount}\n**Destination:** ${form.destination_channel_id ? `<#${form.destination_channel_id}>` : 'Not configured'}\n**Linked buttons:** ${links.length ? links.map((link) => `\`${link.component_id}\``).join(', ').slice(0, 800) : 'None'}\n\n${questionSummary}`);
  const buttons = [
    new ButtonBuilder().setCustomId(`mgmt:uf:add:${formId}`).setLabel('Add Question').setEmoji('➕').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`mgmt:uf:configure:${formId}`).setLabel('Form Settings').setEmoji('⚙️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:uf:link:${formId}`).setLabel('Link Button').setEmoji('🔗').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`mgmt:uf:toggle:${formId}`).setLabel(form.enabled ? 'Disable Form' : 'Enable Form').setStyle(form.enabled ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`mgmt:uf:preview:${formId}`).setLabel('Preview').setStyle(ButtonStyle.Secondary),
  ];
  const components = [
    new ActionRowBuilder().addComponents(buttons),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`mgmt:uf:duplicate:${formId}`).setLabel('Duplicate').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`mgmt:uf:submissions:${formId}`).setLabel('Recent Submissions').setEmoji('📨').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`mgmt:uf:archive:${formId}`).setLabel('Archive Form').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('mgmt:uf:dashboard').setLabel('All Forms').setStyle(ButtonStyle.Secondary),
    ),
  ];
  if (questions.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`mgmt:uf:question:${formId}`)
      .setPlaceholder('Select a question to edit, reorder, or delete')
      .addOptions(questions.slice(0, 25).map((question, index) => ({
        label: `${index + 1}. ${question.label}`.slice(0, 100),
        value: question.question_id,
      })))));
  }
  if (form.workflow_type === 'role_grant') {
    components.splice(2, 0, new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`mgmt:uf:grant_role:${formId}`).setLabel('Set Role to Grant').setStyle(ButtonStyle.Secondary),
    ));
  }
  if (links.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`mgmt:uf:unlink:${formId}`)
      .setPlaceholder('Select a button link to remove')
      .addOptions(links.slice(0, 25).map((link) => ({ label: link.component_id.slice(0, 100), value: link.component_id })))));
  }
  return { embeds: [embed], components };
}

function knownFormButtonOptions(db, guildId) {
  const options = new Map();
  const builtInButtons = [
    ['gv:vehicle:register', 'Vehicle: Register Vehicle'],
    ['gv:vehicle:mine', 'Vehicle: My Registered Vehicles'],
  ];
  for (const [componentId, label] of builtInButtons) {
    options.set(componentId, label);
  }
  const townJobOptions = getConfigValue(db, 'TOWN_JOBS_ROLE_OPTIONS');
  if (Array.isArray(townJobOptions)) {
    for (const job of townJobOptions) {
      if (!job || typeof job.id !== 'string' || !/^[a-f0-9]{8}$/.test(job.id)
        || typeof job.label !== 'string' || !job.label.trim()) continue;
      const componentId = `gv:townjobs:role:${job.id}`;
      options.set(componentId, `Town Jobs: ${job.label}`.slice(0, 100));
    }
  }
  const customButtons = db.prepare(`
    SELECT b.button_id, b.label, p.name AS panel_name
    FROM custom_panel_buttons b JOIN custom_panels p ON p.panel_id = b.panel_id
    WHERE p.guild_id = ? AND p.archived_at IS NULL
    ORDER BY p.updated_at DESC, b.position LIMIT 25
  `).all(guildId);
  for (const button of customButtons) {
    const componentId = `gv:custom_panel:button:${button.button_id}`;
    options.set(componentId, `${button.panel_name}: ${button.label}`.slice(0, 100));
  }
  const existingLinks = db.prepare(`
    SELECT component_id FROM universal_form_button_links WHERE guild_id = ?
    ORDER BY created_at DESC LIMIT 25
  `).all(guildId);
  for (const link of existingLinks) {
    if (['gv:application:atsv', 'gv:application:driver_license'].includes(link.component_id)) continue;
    if (!options.has(link.component_id)) options.set(link.component_id, link.component_id);
  }
  return [...options].slice(0, 25).map(([value, label]) => ({ value, label }));
}

function formLinkPickerPayload(db, guildId, formId) {
  const options = knownFormButtonOptions(db, guildId);
  const components = [];
  if (options.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`mgmt:uf:link_select:${formId}`)
      .setPlaceholder('Choose a known panel button')
      .addOptions(options.map(({ value, label }) => ({ label, value, description: value.slice(0, 100) })))));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:uf:link_manual:${formId}`).setLabel('Enter Component ID').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:uf:open:${formId}`).setLabel('Back to Form').setStyle(ButtonStyle.Secondary),
  ));
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🔗 Link a Form to a Button',
      `${options.length
        ? 'Select a known panel button or enter another supported component’s exact custom ID.'
        : 'No known panel buttons are available yet. You can still enter a supported component’s exact custom ID.'}\n\n**Component ID list:**\n${
        options.length ? options.map(({ value }) => `\`${value}\``).join('\n') : 'No known IDs are available.'
      }`)],
    components,
  };
}

function formPreviewPayload(db, formId) {
  const form = db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND deleted_at IS NULL').get(formId);
  if (!form) return null;
  const questions = questionRows(db, formId);
  const pages = [];
  for (let index = 0; index < questions.length; index += questionsPerPage) {
    const page = questions.slice(index, index + questionsPerPage);
    pages.push(`**Page ${pages.length + 1}**\n${page.map((question) => `• ${question.label} · ${question.answer_type.replace('_', ' ')}${question.required ? ' · required' : ' · optional'}`).join('\n')}`);
  }
  const embeds = pages.length
    ? pages.map((page, index) => makeEmbed(config.EMBED_COLORS.info, `Preview • ${form.name}`.slice(0, 256),
      `${index === 0 && form.description ? `${form.description}\n\n` : ''}${page}`))
    : [makeEmbed(config.EMBED_COLORS.info, `Preview • ${form.name}`.slice(0, 256),
      `${form.description || 'No description set.'}\n\nNo questions have been added.`)];
  return {
    embeds: embeds.slice(0, 10),
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`mgmt:uf:open:${formId}`).setLabel('Back to Form').setStyle(ButtonStyle.Secondary),
    )],
  };
}

function formCreateModal(workflowType = 'standard') {
  return new ModalBuilder().setCustomId(`mgmt:uf:modal:create:${workflowType}`).setTitle('Create Universal Form')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Form name')
        .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Short description')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel').setLabel('Submission channel ID (optional)')
        .setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('roles').setLabel('Review role IDs (comma-separated)')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('confirmation').setLabel('Private confirmation message (optional)')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false)),
    );
}

function formTypePickerPayload() {
  return {
    content: 'Choose how form submissions should be handled.',
    embeds: [],
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId('mgmt:uf:workflow')
      .setPlaceholder('Choose a form workflow')
      .addOptions(
        { label: 'Regular Form', value: 'standard', description: 'Collect responses for the configured team.' },
        { label: 'Review & Grant Role', value: 'role_grant', description: 'Review submissions and grant a role when approved.' },
        { label: 'Ticket Form', value: 'ticket', description: 'Create trackable, reviewable tickets with custom questions.' },
      ))],
  };
}

function grantRoleModal(form) {
  const role = new TextInputBuilder().setCustomId('role').setLabel('Role ID to grant on approval')
    .setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(false);
  if (form.grant_role_id) role.setValue(form.grant_role_id);
  const certification = new TextInputBuilder().setCustomId('certification-type')
    .setLabel('Certification: blank, atsv, or driver_license').setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(false)
    .setPlaceholder('Optional; updates Police Dashboard verification.');
  if (form.grant_certification_type) certification.setValue(form.grant_certification_type);
  return new ModalBuilder().setCustomId(`mgmt:uf:modal:grant_role:${form.form_id}`).setTitle('Configure Approval Role')
    .addComponents(new ActionRowBuilder().addComponents(role), new ActionRowBuilder().addComponents(certification));
}

function formSettingsModal(form) {
  const descriptionInput = new TextInputBuilder().setCustomId('description').setLabel('Short description')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false);
  const channelInput = new TextInputBuilder().setCustomId('channel').setLabel('Submission channel ID (blank clears)')
    .setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(false);
  const rolesInput = new TextInputBuilder().setCustomId('roles').setLabel('Review role IDs (comma-separated)')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false);
  const confirmationInput = new TextInputBuilder().setCustomId('confirmation').setLabel('Private confirmation message')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false);
  if (form.description) descriptionInput.setValue(form.description);
  if (form.destination_channel_id) channelInput.setValue(form.destination_channel_id);
  const reviewRoleIds = JSON.parse(form.review_role_ids_json).join(', ');
  if (reviewRoleIds) rolesInput.setValue(reviewRoleIds);
  if (form.confirmation_message) confirmationInput.setValue(form.confirmation_message);
  return new ModalBuilder().setCustomId(`mgmt:uf:modal:configure:${form.form_id}`).setTitle('Universal Form Settings')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Form name')
        .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true).setValue(form.name)),
      new ActionRowBuilder().addComponents(descriptionInput),
      new ActionRowBuilder().addComponents(channelInput),
      new ActionRowBuilder().addComponents(rolesInput),
      new ActionRowBuilder().addComponents(confirmationInput),
    );
}

function questionModal(formId, question) {
  const labelInput = new TextInputBuilder().setCustomId('label').setLabel('Question label')
    .setStyle(TextInputStyle.Short).setMaxLength(45).setRequired(true);
  if (question?.label) labelInput.setValue(question.label);
  const typeInput = new TextInputBuilder().setCustomId('type')
    .setLabel('Answer type')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(20)
    .setRequired(true)
    .setPlaceholder('short, long, number, choice, dropdown, or yes_no')
    .setValue(question?.answer_type ?? 'short');
  const requiredInput = new TextInputBuilder().setCustomId('required')
    .setLabel('Required or optional')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(10)
    .setRequired(true)
    .setPlaceholder('required or optional')
    .setValue(question ? (question.required ? 'required' : 'optional') : 'required');
  const optionsInput = new TextInputBuilder().setCustomId('options').setLabel('Choice options (one per line)')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(2000).setRequired(false);
  if (question?.options?.length) optionsInput.setValue(question.options.join('\n'));
  const correctOptionInput = new TextInputBuilder().setCustomId('correct')
    .setLabel('Correct option # (assessment only)')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(2)
    .setRequired(false);
  if (Number.isSafeInteger(question?.correct_option)) correctOptionInput.setValue(String(question.correct_option + 1));
  return new ModalBuilder().setCustomId(`mgmt:uf:modal:question:${formId}:${question?.question_id ?? 'new'}`)
    .setTitle(question ? 'Edit Form Question' : 'Add Form Question')
    .addComponents(
      new ActionRowBuilder().addComponents(labelInput),
      new ActionRowBuilder().addComponents(typeInput),
      new ActionRowBuilder().addComponents(requiredInput),
      new ActionRowBuilder().addComponents(optionsInput),
      new ActionRowBuilder().addComponents(correctOptionInput),
    );
}

function normalizeAnswerType(value) {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[\s/-]+/g, '_');
  const aliases = {
    short_text: 'short',
    long_text: 'long',
    multiple_choice: 'choice',
    yes_no: 'yes_no',
  };
  const answerType = aliases[normalized] ?? normalized;
  return answerTypes.some((type) => type.value === answerType) ? answerType : null;
}

function linkButtonModal(formId) {
  return new ModalBuilder().setCustomId(`mgmt:uf:modal:link:${formId}`).setTitle('Link Form to a Button')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('component')
      .setLabel('Exact Discord button custom ID').setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)
      .setPlaceholder('Example: gv:custom:vehicle-apply')));
}

function answerFields(answers) {
  return answers.flatMap((answer) => {
    const value = String(answer.value || '—');
    const parts = [];
    for (let index = 0; index < value.length; index += 1000) parts.push(value.slice(index, index + 1000));
    return parts.map((part, index) => ({
      name: `${answer.label}${index ? ` (continued ${index + 1})` : ''}`.slice(0, 256),
      value: part,
      inline: false,
    }));
  });
}

function reviewPayload(db, submissionId, status) {
  const submission = db.prepare(`
    SELECT s.*, f.name AS form_name FROM universal_form_submissions s
    JOIN universal_forms f ON f.form_id = s.form_id WHERE s.submission_id = ?
  `).get(submissionId);
  if (!submission) return null;
  const answers = JSON.parse(submission.answers_json);
  const fields = answerFields(answers);
  const embed = makeEmbed(
    status === 'accepted' ? config.EMBED_COLORS.active : status === 'declined' ? config.EMBED_COLORS.error : config.EMBED_COLORS.warning,
    `📨 ${submission.form_name} • ${submission.submission_id.slice(0, 8).toUpperCase()}`,
    `**Submitted by:** <@${submission.user_id}>\n**Status:** ${status.toUpperCase()}${submission.result_score == null ? '' : `\n**Assessment score:** ${submission.result_score}/10 (${submission.result_status ?? 'pending'})`}\n**Submitted:** <t:${Math.floor(new Date(submission.created_at).getTime() / 1000)}:F>`,
  );
  if (submission.review_notes) embed.addFields({ name: 'Staff follow-up', value: submission.review_notes.slice(0, 1024) });
  const embeds = [embed];
  let current = embed;
  let currentLength = embed.data.description.length + embed.data.title.length;
  for (const field of fields) {
    const fieldLength = field.name.length + field.value.length;
    if (current.data.fields?.length >= 20 || currentLength + fieldLength > 5000) {
      current = makeEmbed(config.EMBED_COLORS.info, `📨 ${submission.form_name} • Additional Answers`, 'Continued submission answers.');
      embeds.push(current);
      currentLength = current.data.description.length + current.data.title.length;
    }
    current.addFields(field);
    currentLength += fieldLength;
  }
  const components = status === 'accepted' || status === 'declined' ? [] : [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:reviewing`).setLabel('Mark Reviewing').setStyle(ButtonStyle.Secondary).setDisabled(status === 'reviewing'),
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:accepted`).setLabel('Accept').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:declined`).setLabel('Decline').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:request_info`).setLabel('Request Info').setStyle(ButtonStyle.Primary),
    ),
  ];
  return { embeds, components, submission };
}

function answerPageModal(form, questions, draft) {
  const pageSize = formPageSize(form);
  const start = draft.page * pageSize;
  const pageQuestions = questions.slice(start, start + pageSize);
  const modal = new ModalBuilder()
    .setCustomId(`gv:form:submit:${draft.draft_id}:${draft.page}`)
    .setTitle(`${form.name.slice(0, 35)} • ${draft.page + 1}/${Math.ceil(questions.length / pageSize)}`);
  pageQuestions.forEach((question, index) => {
    const componentId = `a${index}`;
    if (question.answer_type === 'short' || question.answer_type === 'long' || question.answer_type === 'number') {
      const input = new TextInputBuilder().setCustomId(componentId)
        .setStyle(question.answer_type === 'long' ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setMaxLength(question.answer_type === 'number' ? 100 : question.answer_type === 'long' ? 4000 : 400)
        .setRequired(Boolean(question.required));
      modal.addLabelComponents(new LabelBuilder().setLabel(question.label).setTextInputComponent(input));
      return;
    }
    const options = question.answer_type === 'yes_no'
      ? [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }]
      : question.options.map((label, optionIndex) => ({ label, value: String(optionIndex) }));
    if (question.answer_type === 'dropdown') {
      const select = new StringSelectMenuBuilder().setCustomId(componentId).setPlaceholder('Choose an option')
        .setMinValues(question.required ? 1 : 0).setMaxValues(1).addOptions(options);
      modal.addLabelComponents(new LabelBuilder().setLabel(question.label).setStringSelectMenuComponent(select));
      return;
    }
    const radio = new RadioGroupBuilder().setCustomId(componentId).setRequired(Boolean(question.required)).setOptions(options);
    modal.addLabelComponents(new LabelBuilder().setLabel(question.label).setRadioGroupComponent(radio));
  });
  return modal;
}

function startFormDraft(db, form, userId, questions = questionRows(db, form.form_id)) {
  const orderedQuestions = form.workflow_type === 'atsv' ? shuffleQuestions(questions) : questions;
  const draftId = makeId();
  const now = new Date();
  db.prepare(`
    INSERT INTO universal_form_drafts
      (draft_id, form_id, guild_id, user_id, page, answers_json, questions_json, expires_at, created_at)
    VALUES (?, ?, ?, ?, 0, '[]', ?, ?, ?)
  `).run(draftId, form.form_id, form.guild_id, userId, JSON.stringify(orderedQuestions),
    new Date(now.getTime() + draftLifetimeMs).toISOString(), now.toISOString());
  return { draft_id: draftId, page: 0, questions: orderedQuestions };
}

async function handleLinkedFormButton(interaction, ctx) {
  if (!interaction.inGuild()) return null;
  const link = ctx.db.prepare(`
    SELECT f.* FROM universal_form_button_links l JOIN universal_forms f ON f.form_id = l.form_id
    WHERE l.guild_id = ? AND l.component_id = ? AND f.guild_id = ? AND f.enabled = 1 AND f.deleted_at IS NULL
  `).get(interaction.guildId, interaction.customId, interaction.guildId);
  if (!link) return null;
  return openUniversalFormById(interaction, ctx, link.form_id);
}

async function openUniversalFormById(interaction, ctx, formId) {
  const link = ctx.db.prepare(`
    SELECT * FROM universal_forms
    WHERE form_id = ? AND guild_id = ? AND enabled = 1 AND deleted_at IS NULL
  `).get(formId, interaction.guildId);
  if (!link) return interaction.reply({ content: 'This form is not currently accepting submissions.', ephemeral: true });
  const questions = questionRows(ctx.db, link.form_id);
  if (!questions.length) return interaction.reply({ content: 'This form is temporarily unavailable because it has no questions.', ephemeral: true });
  if (link.workflow_type === 'atsv') {
    const retryMinutes = Number(getConfigValue(ctx.db, 'ATSV_RETRY_COOLDOWN_MINUTES'));
    if (!Number.isSafeInteger(retryMinutes) || retryMinutes < 0 || retryMinutes > 10080) {
      return interaction.reply({ content: 'The ATSV retry policy is misconfigured. Please contact management.', ephemeral: true });
    }
    if (retryMinutes > 0) {
      const lastFailure = ctx.db.prepare(`
        SELECT s.created_at FROM universal_form_submissions s
        JOIN universal_forms f ON f.form_id = s.form_id
        WHERE s.guild_id = ? AND s.user_id = ? AND f.workflow_type = 'atsv' AND s.result_status = 'failed'
        ORDER BY s.created_at DESC LIMIT 1
      `).get(interaction.guildId, interaction.user.id);
      if (lastFailure) {
        const lastFailureAt = Date.parse(lastFailure.created_at);
        if (!Number.isFinite(lastFailureAt)) {
          return interaction.reply({ content: 'The saved ATSV attempt time is invalid. Please contact management.', ephemeral: true });
        }
        const nextAttemptAt = lastFailureAt + retryMinutes * 60_000;
        if (Date.now() < nextAttemptAt) {
          return interaction.reply({
            content: `You can retake the ATSV assessment <t:${Math.floor(nextAttemptAt / 1000)}:R>.`,
            ephemeral: true,
          });
        }
      }
    }
  }
  const draft = startFormDraft(ctx.db, link, interaction.user.id);
  return interaction.showModal(answerPageModal(link, draft.questions, draft));
}

async function submitFormPage(interaction, ctx) {
  const match = interaction.customId.match(/^gv:form:submit:([a-f0-9]{32}):(\d+)$/);
  if (!match) return null;
  const [, draftId, rawPage] = match;
  const page = Number(rawPage);
  const draft = ctx.db.prepare('SELECT * FROM universal_form_drafts WHERE draft_id = ?').get(draftId);
  if (!draft || draft.user_id !== interaction.user.id || draft.guild_id !== interaction.guildId) {
    return interaction.reply({ content: 'This form session expired or belongs to another member. Start the form again from its button.', ephemeral: true });
  }
  if (draft.expires_at <= new Date().toISOString() || draft.page !== page) {
    ctx.db.prepare('DELETE FROM universal_form_drafts WHERE draft_id = ?').run(draftId);
    return interaction.reply({ content: 'This form session expired. Start the form again from its button.', ephemeral: true });
  }
  const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND enabled = 1 AND deleted_at IS NULL').get(draft.form_id);
  if (!form) {
    ctx.db.prepare('DELETE FROM universal_form_drafts WHERE draft_id = ?').run(draftId);
    return interaction.reply({ content: 'This form is no longer accepting submissions.', ephemeral: true });
  }
  const questions = JSON.parse(draft.questions_json);
  const pageSize = formPageSize(form);
  const pageQuestions = questions.slice(page * pageSize, (page + 1) * pageSize);
  const answers = JSON.parse(draft.answers_json);
  for (const [index, question] of pageQuestions.entries()) {
    let value;
    const componentId = `a${index}`;
    if (['short', 'long', 'number'].includes(question.answer_type)) {
      value = interaction.fields.getTextInputValue(componentId).trim();
    } else if (question.answer_type === 'dropdown') {
      const selected = interaction.fields.getStringSelectValues(componentId);
      value = selected.length ? question.options[Number(selected[0])] : '';
    } else if (question.answer_type === 'yes_no') {
      value = interaction.fields.getRadioGroup(componentId, false) ?? '';
    } else {
      const selected = interaction.fields.getRadioGroup(componentId, false);
      value = selected === null ? '' : question.options[Number(selected)];
    }
    if (question.required && !value) {
      return interaction.reply({ content: `Answer the required question: **${question.label}**.`, ephemeral: true });
    }
    if (question.answer_type === 'number' && value && !/^-?\d+(?:[.,]\d+)?$/.test(value)) {
      return interaction.reply({ content: `Enter a valid number for **${question.label}**.`, ephemeral: true });
    }
    answers.push({ question_id: question.question_id, label: question.label, value });
  }

  const nextPage = page + 1;
  if (nextPage * pageSize < questions.length) {
    ctx.db.prepare('UPDATE universal_form_drafts SET page = ?, answers_json = ? WHERE draft_id = ? AND page = ?')
      .run(nextPage, JSON.stringify(answers), draftId, page);
    return interaction.showModal(answerPageModal(form, questions, { draft_id: draftId, page: nextPage }));
  }

  const submissionId = makeId();
  const now = new Date().toISOString();
  let resultScore = null;
  let resultStatus = null;
  let submissionStatus = 'pending';
  const assessmentType = form.workflow_type;
  if (assessmentType === 'atsv' || assessmentType === 'driver_license') {
    const scoredQuestions = questions.filter((question) => question.correct_option !== null);
    if (scoredQuestions.length !== 10 || scoredQuestions.some((question) =>
      question.answer_type !== 'choice'
      || !Number.isSafeInteger(question.correct_option)
      || question.correct_option < 0
      || question.correct_option >= question.options.length)) {
      console.error(`Assessment form ${form.form_id} has invalid answer-key configuration.`);
      return interaction.reply({ content: 'This assessment is not configured correctly. Please contact staff; no submission was saved.', ephemeral: true });
    }
    const answerByQuestion = new Map(answers.map((answer) => [answer.question_id, answer.value]));
    resultScore = scoredQuestions.reduce((score, question) =>
      score + (answerByQuestion.get(question.question_id) === question.options[question.correct_option] ? 1 : 0), 0);
    resultStatus = resultScore >= form.passing_score ? 'passed' : 'failed';
    if (assessmentType === 'atsv') submissionStatus = resultStatus === 'passed' ? 'accepted' : 'reviewing';
  }
  const saveSubmission = ctx.db.transaction(() => {
    ctx.db.prepare(`
      INSERT INTO universal_form_submissions
        (submission_id, draft_id, form_id, guild_id, user_id, answers_json, status, result_score, result_status,
         destination_channel_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(submissionId, draftId, form.form_id, draft.guild_id, draft.user_id, JSON.stringify(answers),
      submissionStatus, resultScore, resultStatus, form.destination_channel_id, now, now);
    ctx.db.prepare(`
      INSERT INTO universal_form_submission_history (submission_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(submissionId, draft.user_id,
      assessmentType === 'atsv' && resultStatus === 'passed'
        ? 'passed'
        : assessmentType === 'atsv'
          ? 'failed_review_requested'
          : assessmentType === 'driver_license'
            ? 'submitted_for_review'
            : 'submitted',
      JSON.stringify(resultScore === null ? {} : { score: resultScore, passingScore: form.passing_score }), now);
    if (assessmentType === 'atsv' && resultStatus === 'passed') {
      ctx.db.prepare(`
        INSERT INTO driver_certifications
          (guild_id, user_id, certification_type, submission_id, issued_by, issued_at, status)
        VALUES (?, ?, 'atsv', ?, 'system', ?, 'active')
        ON CONFLICT(guild_id, user_id, certification_type) DO UPDATE SET
          submission_id = excluded.submission_id, issued_by = excluded.issued_by,
          issued_at = excluded.issued_at, status = 'active', revoked_by = NULL, revoked_at = NULL
      `).run(draft.guild_id, draft.user_id, submissionId, now);
    }
    ctx.db.prepare('DELETE FROM universal_form_drafts WHERE draft_id = ? AND page = ?').run(draftId, page);
  });
  saveSubmission();

  let delivered = false;
  const needsReview = ['driver_license', 'atsv', 'standard', 'role_grant', 'ticket'].includes(assessmentType);
  if (form.destination_channel_id && needsReview) {
    try {
      const channel = await interaction.client.channels.fetch(form.destination_channel_id);
      if (channel?.isTextBased() && channel.send) {
        const payload = reviewPayload(ctx.db, submissionId, submissionStatus);
        const messages = [];
        for (const [index, embed] of payload.embeds.entries()) {
          const reviewLabel = assessmentType === 'atsv'
            ? `ATSV staff-review ticket • automatically ${resultStatus === 'passed' ? 'certified' : 'queued for review'} • \`${submissionId.slice(0, 8)}\``
            : `New submission from <@${interaction.user.id}> • \`${submissionId.slice(0, 8)}\``;
          messages.push(await channel.send({
            content: index === 0 ? reviewLabel : undefined,
            embeds: [embed],
            components: index === 0 ? payload.components : [],
            allowedMentions: { parse: [] },
          }));
        }
        if (messages[0]) {
          ctx.db.prepare('UPDATE universal_form_submissions SET review_message_id = ? WHERE submission_id = ?')
            .run(messages[0].id, submissionId);
          delivered = true;
        }
      }
    } catch (error) {
      console.error(`Could not deliver Universal Form submission ${submissionId}:`, error.message);
    }
  }
  const confirmation = form.confirmation_message || 'Your response has been saved.';
  let outcomeNote = '';
  if (assessmentType === 'atsv') {
    outcomeNote = resultStatus === 'passed'
      ? ` You passed with ${resultScore}/10. Your ATSV certification is recorded.`
      : ` You scored ${resultScore}/10 and did not meet the ${form.passing_score}/10 passing score. You may retry; staff have been notified to review the result.`;
  } else if (assessmentType === 'driver_license') {
    outcomeNote = ` Your score is ${resultScore}/10 (${form.passing_score}/10 target). Management must review and decide your application.`;
  }
  const deliveryNote = delivered
    ? assessmentType === 'atsv'
      ? ' A private staff-review record has been opened.'
      : ' The review team has been notified.'
    : needsReview && form.destination_channel_id
      ? ' Your response was saved, but staff notification failed; please let staff know.'
      : needsReview
        ? ' This form has no review channel configured; please contact staff.'
        : '';
  return interaction.reply({
    content: `${confirmation}${outcomeNote}${deliveryNote}\nSubmission ID: \`${submissionId.slice(0, 8)}\`.`,
    ephemeral: true,
  });
}

async function handleFormReviewButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:formreview:([a-f0-9]{32}):(reviewing|accepted|declined|request_info)$/);
  if (!match) return null;
  const [, submissionId, status] = match;
  const submission = ctx.db.prepare(`
    SELECT s.*, f.review_role_ids_json, f.grant_role_id, f.grant_certification_type, f.workflow_type, f.name AS form_name FROM universal_form_submissions s
    JOIN universal_forms f ON f.form_id = s.form_id WHERE s.submission_id = ? AND s.guild_id = ?
  `).get(submissionId, interaction.guildId);
  if (!submission) return interaction.reply({ content: 'This form submission could not be found.', ephemeral: true });
  const member = await fetchGuildMember(interaction.guild, interaction.user.id);
  const roleIds = JSON.parse(submission.review_role_ids_json);
  const allowed = member && (hasRoleGroup(member, ctx.db, 'management')
    || roleIds.some((roleId) => member.roles?.cache?.has(roleId)));
  if (!allowed) return interaction.reply({ content: 'You do not have permission to review this form.', ephemeral: true });
  if (['accepted', 'declined'].includes(submission.status)) {
    return interaction.reply({ content: `This submission has already been ${submission.status}.`, ephemeral: true });
  }
  if (status === 'request_info') {
    return interaction.showModal(new ModalBuilder().setCustomId(`gv:formreview:note:${submissionId}`).setTitle('Request More Information')
      .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('note')
        .setLabel('What information is needed?').setStyle(TextInputStyle.Paragraph).setMinLength(1)
        .setMaxLength(1000).setRequired(true))));
  }
  let grantedRole = null;
  if (status === 'accepted' && submission.workflow_type === 'role_grant') {
    const result = await grantApprovedFormRole(interaction, submission);
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    grantedRole = result.role;
  }
  const now = new Date().toISOString();
  const saveReview = ctx.db.transaction(() => {
    const updated = ctx.db.prepare(`
      UPDATE universal_form_submissions SET status = ?, reviewer_id = ?, updated_at = ?
      WHERE submission_id = ? AND status IN ('pending', 'reviewing')
    `).run(status, interaction.user.id, now, submissionId).changes;
    if (!updated) return false;
    ctx.db.prepare(`
      INSERT INTO universal_form_submission_history (submission_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(submissionId, interaction.user.id, status,
      JSON.stringify(grantedRole ? { roleId: submission.grant_role_id } : {}), now);
    if (status === 'accepted' && submission.workflow_type === 'role_grant' && submission.grant_certification_type) {
      ctx.db.prepare(`
        INSERT INTO driver_certifications
          (guild_id, user_id, certification_type, submission_id, issued_by, issued_at, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
        ON CONFLICT(guild_id, user_id, certification_type) DO UPDATE SET
          submission_id = excluded.submission_id, issued_by = excluded.issued_by,
          issued_at = excluded.issued_at, status = 'active', revoked_by = NULL, revoked_at = NULL
      `).run(submission.guild_id, submission.user_id, submission.grant_certification_type, submissionId, interaction.user.id, now);
    }
    if (status === 'accepted' && ['atsv', 'driver_license'].includes(submission.workflow_type)) {
      ctx.db.prepare(`
        INSERT INTO driver_certifications
          (guild_id, user_id, certification_type, submission_id, issued_by, issued_at, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
        ON CONFLICT(guild_id, user_id, certification_type) DO UPDATE SET
          submission_id = excluded.submission_id, issued_by = excluded.issued_by,
          issued_at = excluded.issued_at, status = 'active', revoked_by = NULL, revoked_at = NULL
      `).run(submission.guild_id, submission.user_id, submission.workflow_type, submissionId, interaction.user.id, now);
    }
    return true;
  });
  if (!saveReview()) return interaction.reply({ content: 'This submission was already updated by another reviewer.', ephemeral: true });
  const payload = reviewPayload(ctx.db, submissionId, status);
  const response = await interaction.update({ embeds: payload.embeds, components: payload.components });
  if (status === 'accepted' || status === 'declined') {
    try {
      const user = await interaction.client.users.fetch(submission.user_id);
      await user.send(status === 'accepted' && grantedRole
        ? `Your **${submission.form_name}** form submission was accepted. You were granted the **${grantedRole.name}** role.${submission.grant_certification_type ? ` Your ${submission.grant_certification_type === 'atsv' ? 'ATSV' : 'Driver'} certification is now verified.` : ''}`
        : `Your **${submission.form_name}** form submission was ${status}.`);
    } catch (error) {
      console.error(`Could not notify the submitter of Universal Form submission ${submissionId}:`, error.message);
    }
  }
  return response;
}

async function grantApprovedFormRole(interaction, submission) {
  if (!submission.grant_role_id) return { error: 'This form has no approval role configured. Update its settings before accepting submissions.' };
  const guild = interaction.guild;
  let role;
  let applicant;
  try {
    role = await guild?.roles?.fetch(submission.grant_role_id);
    applicant = await guild?.members?.fetch(submission.user_id);
  } catch {}
  const botMember = guild?.members?.me;
  if (!role || role.managed || role.permissions?.has(PermissionFlagsBits.Administrator)
    || !botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)
    || !botMember.roles?.highest || botMember.roles.highest.comparePositionTo(role) <= 0) {
    return { error: 'The configured approval role cannot be granted. Check the role, bot Manage Roles permission, and role hierarchy.' };
  }
  if (!applicant?.roles?.add) return { error: 'The applicant is no longer a member of this server, so the role was not granted.' };
  try {
    if (!applicant.roles.cache?.has(submission.grant_role_id)) {
      await applicant.roles.add(role, `Approved ${submission.form_name} submission ${submission.submission_id}`);
    }
    return { role };
  } catch (error) {
    console.error(`Could not grant approval role for form submission ${submission.submission_id}:`, error.message);
    return { error: 'The approval role could not be granted. The submission was left awaiting review; check bot permissions and try again.' };
  }
}

async function handleFormReviewModal(interaction, ctx) {
  const match = interaction.customId.match(/^gv:formreview:note:([a-f0-9]{32})$/);
  if (!match) return null;
  const submissionId = match[1];
  const submission = ctx.db.prepare(`
    SELECT s.*, f.review_role_ids_json, f.name AS form_name FROM universal_form_submissions s
    JOIN universal_forms f ON f.form_id = s.form_id WHERE s.submission_id = ? AND s.guild_id = ?
  `).get(submissionId, interaction.guildId);
  if (!submission) return interaction.reply({ content: 'This form submission could not be found.', ephemeral: true });
  const member = await fetchGuildMember(interaction.guild, interaction.user.id);
  const roleIds = JSON.parse(submission.review_role_ids_json);
  const allowed = member && (hasRoleGroup(member, ctx.db, 'management')
    || roleIds.some((roleId) => member.roles?.cache?.has(roleId)));
  if (!allowed) return interaction.reply({ content: 'You do not have permission to review this form.', ephemeral: true });
  if (['accepted', 'declined'].includes(submission.status)) {
    return interaction.reply({ content: `This submission has already been ${submission.status}.`, ephemeral: true });
  }
  const note = interaction.fields.getTextInputValue('note').trim();
  if (!note) return interaction.reply({ content: 'Enter the additional information requested.', ephemeral: true });
  const now = new Date().toISOString();
  const saveNote = ctx.db.transaction(() => {
    const changed = ctx.db.prepare(`
      UPDATE universal_form_submissions SET status = 'reviewing', reviewer_id = ?, review_notes = ?, updated_at = ?
      WHERE submission_id = ? AND status IN ('pending', 'reviewing')
    `).run(interaction.user.id, note, now, submissionId);
    if (!changed.changes) return false;
    ctx.db.prepare(`
      INSERT INTO universal_form_submission_history (submission_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, 'request_info', ?, ?)
    `).run(submissionId, interaction.user.id, JSON.stringify({ note }), now);
    return true;
  });
  if (!saveNote()) return interaction.reply({ content: 'This submission was already updated by another reviewer.', ephemeral: true });
  await interaction.reply({ content: `Information request saved for submission \`${submissionId.slice(0, 8)}\`.`, ephemeral: true });
  if (submission.review_message_id && submission.destination_channel_id) {
    try {
      const channel = await interaction.client.channels.fetch(submission.destination_channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(submission.review_message_id) : null;
      if (message) {
        const payload = reviewPayload(ctx.db, submissionId, 'reviewing');
        await message.edit({ embeds: payload.embeds, components: payload.components });
      }
    } catch (error) {
      console.error(`Could not update review message for Universal Form submission ${submissionId}:`, error.message);
    }
  }
  try {
    const user = await interaction.client.users.fetch(submission.user_id);
    await user.send(`Staff requested more information for your **${submission.form_name}** form submission:\n${note}`);
  } catch (error) {
    console.error(`Could not DM the submitter of Universal Form submission ${submissionId}:`, error.message);
  }
  return;
}

function submissionsPayload(db, formId) {
  const submissions = db.prepare(`
    SELECT submission_id, user_id, status, created_at FROM universal_form_submissions
    WHERE form_id = ? ORDER BY created_at DESC LIMIT 25
  `).all(formId);
  if (!submissions.length) {
    return { embeds: [makeEmbed(config.EMBED_COLORS.info, '📨 Recent Form Submissions', 'No submissions have been received yet.')], components: [
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`mgmt:uf:open:${formId}`).setLabel('Back to Form').setStyle(ButtonStyle.Secondary)),
    ] };
  }
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.info, '📨 Recent Form Submissions',
      submissions.map((submission) => `\`${submission.submission_id.slice(0, 8)}\` • <@${submission.user_id}> • **${submission.status}** • <t:${Math.floor(new Date(submission.created_at).getTime() / 1000)}:R>`).join('\n'))],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`mgmt:uf:submission:${formId}`)
        .setPlaceholder('Choose a submission to view')
        .addOptions(submissions.map((submission) => ({
          label: `${submission.submission_id.slice(0, 8)} • ${submission.status}`.slice(0, 100),
          description: `Submitted by ${submission.user_id}`.slice(0, 100),
          value: submission.submission_id,
        })))),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`mgmt:uf:open:${formId}`).setLabel('Back to Form').setStyle(ButtonStyle.Secondary)),
    ],
  };
}

function submissionDetailsPayload(db, submissionId, formId) {
  const submission = db.prepare(`
    SELECT s.*, f.name AS form_name FROM universal_form_submissions s
    JOIN universal_forms f ON f.form_id = s.form_id WHERE s.submission_id = ? AND s.form_id = ?
  `).get(submissionId, formId);
  if (!submission) return null;
  const history = db.prepare('SELECT actor_id, action, created_at FROM universal_form_submission_history WHERE submission_id = ? ORDER BY created_at')
    .all(submissionId);
  const embed = makeEmbed(config.EMBED_COLORS.info, `📨 ${submission.form_name} • ${submissionId.slice(0, 8).toUpperCase()}`,
    `**Submitted by:** <@${submission.user_id}>\n**Status:** ${submission.status}\n**History:** ${history.map((item) => `${item.action} by <@${item.actor_id}> • <t:${Math.floor(new Date(item.created_at).getTime() / 1000)}:R>`).join('\n') || 'No history'}`);
  const answers = answerFields(JSON.parse(submission.answers_json));
  const embeds = [embed];
  const components = [];
  for (let index = 0; index < answers.length; index += 20) {
    const answerEmbed = index === 0 ? embed : makeEmbed(config.EMBED_COLORS.info, 'Submission Answers • Continued', 'Additional saved answers.');
    if (index !== 0) embeds.push(answerEmbed);
    answerEmbed.addFields(...answers.slice(index, index + 20));
  }
  if (!['accepted', 'declined'].includes(submission.status)) {
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:reviewing`).setLabel('Mark Reviewing').setStyle(ButtonStyle.Secondary).setDisabled(submission.status === 'reviewing'),
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:accepted`).setLabel('Accept').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:declined`).setLabel('Decline').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:formreview:${submissionId}:request_info`).setLabel('Request Info').setStyle(ButtonStyle.Primary),
    ));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:uf:submissions:${formId}`).setLabel('Back to Submissions').setStyle(ButtonStyle.Secondary),
  ));
  return { embeds, components };
}

async function handleUniversalFormsButton(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:uf:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'mgmt:uf:dashboard') return interaction.update(formDashboardPayload(ctx.db, interaction.guildId));
  if (interaction.customId === 'mgmt:uf:create') return interaction.reply({ ...formTypePickerPayload(), ephemeral: true });
  if (interaction.customId === 'mgmt:uf:official:driver_license') {
    const form = ctx.db.prepare(`
      SELECT form_id FROM universal_forms
      WHERE guild_id = ? AND workflow_type = 'driver_license' AND deleted_at IS NULL
      ORDER BY updated_at DESC LIMIT 1
    `).get(interaction.guildId);
    if (!form) {
      return interaction.reply({ content: 'The official Driver License Test Center form is unavailable. Reinitialize the built-in form before configuring it.', ephemeral: true });
    }
    return interaction.update(formDetailsPayload(ctx.db, form.form_id, 'Official Driver License Test Center workflow selected. Configure the private review channel, then enable and link this form.'));
  }
  const match = interaction.customId.match(/^mgmt:uf:(add|configure|grant_role|link|link_manual|toggle|duplicate|archive|submissions|open|preview):([a-f0-9]{32})$/);
  if (!match) return interaction.reply({ content: 'This form control is not recognized.', ephemeral: true });
  const [, action, formId] = match;
  const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND guild_id = ? AND deleted_at IS NULL')
    .get(formId, interaction.guildId);
  if (!form) return interaction.reply({ content: 'This form no longer exists.', ephemeral: true });
  if (action === 'add') {
    return interaction.showModal(questionModal(formId, null));
  }
  if (action === 'configure') return interaction.showModal(formSettingsModal(form));
  if (action === 'grant_role') {
    if (form.workflow_type !== 'role_grant') return interaction.reply({ content: 'Only Review & Grant Role forms can grant a role.', ephemeral: true });
    return interaction.showModal(grantRoleModal(form));
  }
  if (action === 'link') return interaction.update(formLinkPickerPayload(ctx.db, interaction.guildId, formId));
  if (action === 'link_manual') return interaction.showModal(linkButtonModal(formId));
  if (action === 'preview') return interaction.update(formPreviewPayload(ctx.db, formId));
  if (action === 'toggle') {
    const result = setFormEnabled(ctx.db, formId, !form.enabled);
    return interaction.update(formDetailsPayload(ctx.db, formId, result.error ?? `Form ${result.enabled ? 'enabled' : 'disabled'}.`));
  }
  if (action === 'duplicate') {
    const copyId = duplicateForm(ctx.db, formId, interaction.user.id);
    return interaction.update(formDetailsPayload(ctx.db, copyId, 'A disabled copy was created. Review its settings and enable it when ready.'));
  }
  if (action === 'archive') {
    const now = new Date().toISOString();
    const archive = ctx.db.transaction(() => {
      ctx.db.prepare('UPDATE universal_forms SET enabled = 0, deleted_at = ?, updated_at = ? WHERE form_id = ?').run(now, now, formId);
      ctx.db.prepare('DELETE FROM universal_form_button_links WHERE form_id = ?').run(formId);
    });
    archive();
    return interaction.update(formDashboardPayload(ctx.db, interaction.guildId));
  }
  if (action === 'submissions') return interaction.update(submissionsPayload(ctx.db, formId));
  return interaction.update(formDetailsPayload(ctx.db, formId));
}

async function handleUniversalFormsSelect(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:uf:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'mgmt:uf:workflow') {
    const workflowType = interaction.values[0];
    if (!['standard', 'role_grant', 'ticket'].includes(workflowType)) {
      return interaction.reply({ content: 'Choose Regular Form, Review & Grant Role, or Ticket Form.', ephemeral: true });
    }
    return interaction.showModal(formCreateModal(workflowType));
  }
  const linkMatch = interaction.customId.match(/^mgmt:uf:link_select:([a-f0-9]{32})$/);
  if (linkMatch) {
    const formId = linkMatch[1];
    const componentId = interaction.values[0];
    const knownComponents = new Set(knownFormButtonOptions(ctx.db, interaction.guildId).map((option) => option.value));
    if (!knownComponents.has(componentId)) {
      return interaction.reply({ content: 'That component is no longer available. Refresh the form and choose it again.', ephemeral: true });
    }
    const result = linkFormToButton(ctx.db, interaction.guildId, componentId, formId, interaction.user.id);
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.update(formDetailsPayload(ctx.db, formId, `Linked to \`${componentId}\`.`));
  }
  if (interaction.customId === 'mgmt:uf:select') {
    return interaction.update(formDetailsPayload(ctx.db, interaction.values[0])
      ?? { content: 'This form no longer exists.', embeds: [], components: [] });
  }
  const questionMatch = interaction.customId.match(/^mgmt:uf:question:([a-f0-9]{32})$/);
  if (questionMatch) {
    const [questionId] = interaction.values;
    const question = ctx.db.prepare('SELECT * FROM universal_form_questions WHERE form_id = ? AND question_id = ?')
      .get(questionMatch[1], questionId);
    if (!question) return interaction.reply({ content: 'This question no longer exists.', ephemeral: true });
    const options = JSON.parse(question.options_json);
    return interaction.update({
      embeds: [makeEmbed(config.EMBED_COLORS.info, `📝 ${question.label}`,
        `**Type:** ${question.answer_type.replace('_', ' ')}\n**Required:** ${question.required ? 'Yes' : 'No'}\n**Options:** ${options.join(', ') || 'None'}`)],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`mgmt:uf:editq:${questionMatch[1]}:${questionId}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`mgmt:uf:move:${questionMatch[1]}:${questionId}:up`).setLabel('Move Up').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`mgmt:uf:move:${questionMatch[1]}:${questionId}:down`).setLabel('Move Down').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`mgmt:uf:deleteq:${questionMatch[1]}:${questionId}`).setLabel('Delete').setStyle(ButtonStyle.Danger),
        ),
        new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`mgmt:uf:open:${questionMatch[1]}`).setLabel('Back to Form').setStyle(ButtonStyle.Secondary)),
      ],
    });
  }
  const unlinkMatch = interaction.customId.match(/^mgmt:uf:unlink:([a-f0-9]{32})$/);
  if (unlinkMatch) {
    const componentId = interaction.values[0];
    ctx.db.prepare('DELETE FROM universal_form_button_links WHERE guild_id = ? AND component_id = ? AND form_id = ?')
      .run(interaction.guildId, componentId, unlinkMatch[1]);
    return interaction.update(formDetailsPayload(ctx.db, unlinkMatch[1], 'Button link removed.'));
  }
  const submissionMatch = interaction.customId.match(/^mgmt:uf:submission:([a-f0-9]{32})$/);
  if (submissionMatch) {
    return interaction.update(submissionDetailsPayload(ctx.db, interaction.values[0], submissionMatch[1])
      ?? { content: 'This submission no longer exists.', embeds: [], components: [] });
  }
  return null;
}

async function handleUniversalFormsModal(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:uf:modal:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const createMatch = interaction.customId.match(/^mgmt:uf:modal:create(?::(standard|role_grant|ticket))?$/);
  if (createMatch) {
    try {
      const formId = createUniversalForm(ctx.db, interaction.guildId, interaction.user.id, {
        name: interaction.fields.getTextInputValue('name'),
        description: interaction.fields.getTextInputValue('description'),
        destinationChannelId: interaction.fields.getTextInputValue('channel'),
        reviewRoleIds: interaction.fields.getTextInputValue('roles').split(/[\s,]+/).filter(Boolean),
        confirmationMessage: interaction.fields.getTextInputValue('confirmation'),
        workflowType: createMatch[1] ?? 'standard',
      });
      return interaction.reply({ ...formDetailsPayload(ctx.db, formId,
        createMatch[1] === 'role_grant'
          ? 'Review & Grant Role form created. Set its approval role and review channel before enabling it.'
          : createMatch[1] === 'ticket'
            ? 'Ticket form created. Add questions and choose a review channel before enabling it.'
            : 'Regular form created. Add questions before enabling or linking it.'), ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }

  const grantRoleMatch = interaction.customId.match(/^mgmt:uf:modal:grant_role:([a-f0-9]{32})$/);
  if (grantRoleMatch) {
    const result = setFormGrantRole(ctx.db, grantRoleMatch[1], interaction.fields.getTextInputValue('role'), interaction.fields.getTextInputValue('certification-type'));
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.reply({ ...formDetailsPayload(ctx.db, grantRoleMatch[1], 'Approval role saved.'), ephemeral: true });
  }

  const configureMatch = interaction.customId.match(/^mgmt:uf:modal:configure:([a-f0-9]{32})$/);
  if (configureMatch) {
    const result = configureForm(ctx.db, configureMatch[1], {
      name: interaction.fields.getTextInputValue('name'),
      description: interaction.fields.getTextInputValue('description'),
      destinationChannelId: interaction.fields.getTextInputValue('channel'),
      reviewRoleIds: interaction.fields.getTextInputValue('roles'),
      confirmationMessage: interaction.fields.getTextInputValue('confirmation'),
    });
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.reply({ ...formDetailsPayload(ctx.db, configureMatch[1], 'Form settings saved.'), ephemeral: true });
  }

  const questionMatch = interaction.customId.match(/^mgmt:uf:modal:question:([a-f0-9]{32}):(new|[a-f0-9]{32})$/);
  if (questionMatch) {
    const answerType = normalizeAnswerType(interaction.fields.getTextInputValue('type'));
    const requiredValue = interaction.fields.getTextInputValue('required').trim().toLowerCase();
    if (!answerType) {
      return interaction.reply({ content: 'Choose an answer type: short, long, number, choice, dropdown, or yes_no.', ephemeral: true });
    }
    if (!['required', 'optional'].includes(requiredValue)) {
      return interaction.reply({ content: 'Set the question to either required or optional.', ephemeral: true });
    }
    const result = addOrUpdateQuestion(ctx.db, questionMatch[1], questionMatch[2] === 'new' ? null : questionMatch[2], {
      label: interaction.fields.getTextInputValue('label'),
      answerType,
      required: requiredValue === 'required',
      options: interaction.fields.getTextInputValue('options'),
      correctOption: interaction.fields.getTextInputValue('correct').trim()
        ? Number(interaction.fields.getTextInputValue('correct').trim()) - 1
        : null,
    });
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.reply({ ...formDetailsPayload(ctx.db, questionMatch[1], 'Question saved.'), ephemeral: true });
  }

  const linkMatch = interaction.customId.match(/^mgmt:uf:modal:link:([a-f0-9]{32})$/);
  if (linkMatch) {
    const result = linkFormToButton(ctx.db, interaction.guildId, interaction.fields.getTextInputValue('component'),
      linkMatch[1], interaction.user.id);
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.reply({
      ...formDetailsPayload(ctx.db, linkMatch[1], `Button \`${result.componentId}\` now opens this form. Linking replaces that button's previous action; use the existing action if it must remain intact.`),
      ephemeral: true,
    });
  }
  return null;
}

async function handleUniversalFormsButtonAction(interaction, ctx) {
  const questionMatch = interaction.customId.match(/^mgmt:uf:(editq|move|deleteq):([a-f0-9]{32}):([a-f0-9]{32})(?::(up|down))?$/);
  if (questionMatch) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const [, action, formId, questionId, direction] = questionMatch;
    const question = ctx.db.prepare('SELECT * FROM universal_form_questions WHERE form_id = ? AND question_id = ?').get(formId, questionId);
    if (!question) return interaction.reply({ content: 'This question no longer exists.', ephemeral: true });
    if (action === 'editq') return interaction.showModal(questionModal(formId, { ...question, options: JSON.parse(question.options_json) }));
    if (action === 'move') {
      const moved = reorderQuestion(ctx.db, formId, questionId, direction);
      return interaction.update(formDetailsPayload(ctx.db, formId, moved ? 'Question order updated.' : 'The question is already at that end of the form.'));
    }
    deleteQuestion(ctx.db, formId, questionId);
    return interaction.update(formDetailsPayload(ctx.db, formId, 'Question deleted. Existing submissions retain their saved answer snapshots.'));
  }
  const submissionsMatch = interaction.customId.match(/^mgmt:uf:submissions:([a-f0-9]{32})$/);
  if (submissionsMatch) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    return interaction.update(submissionsPayload(ctx.db, submissionsMatch[1]));
  }
  return null;
}

module.exports = {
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
  handleLinkedFormButton,
  openUniversalFormById,
  handleUniversalFormsButton,
  handleUniversalFormsButtonAction,
  handleUniversalFormsModal,
  handleUniversalFormsSelect,
  linkFormToButton,
  knownFormButtonOptions,
  questionRows,
  reorderQuestion,
  setFormEnabled,
  setFormGrantRole,
  startFormDraft,
  submitFormPage,
  submissionsPayload,
  validateQuestion,
};
