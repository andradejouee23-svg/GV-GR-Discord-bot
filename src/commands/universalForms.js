const { randomInt, randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  CheckboxGroupBuilder,
  CheckboxGroupOptionBuilder,
  ContainerBuilder,
  EmbedBuilder,
  LabelBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  RadioGroupBuilder,
  RadioGroupOptionBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThumbnailBuilder,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { hasActiveInsurance } = require('./insurance');
const { fetchGuildMember, getConfigValue, getRoleIds, hasRoleGroup, makeEmbed } = require('../utils/discord');

const draftLifetimeMs = 30 * 60_000;
const questionsPerPage = 5;
const roadSignPlaceholderUrl = 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/1f6b8.png';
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
  let panelDescription = '';
  let dividerAfterTitle = false;
  let dividerAfterDescription = false;
  let dividerAfterOptions = false;
  if (['choice', 'dropdown'].includes(answerType)) {
    const rawLines = String(rawOptions ?? '').split('\n').map((option) => option.trim()).filter(Boolean);
    if (answerType === 'choice' && rawLines[0]?.startsWith('settings:')) {
      const settings = Object.fromEntries(rawLines[0].slice(9).split(',').map((entry) => {
        const [key, value] = entry.split('=').map((part) => part.trim());
        return [key, key === 'description' ? value : value?.toLowerCase()];
      }).filter(([key]) => Boolean(key)));
      panelDescription = String(settings.description || '').replaceAll('_', ' ').slice(0, 1000);
      dividerAfterTitle = settings.title_divider === 'yes';
      dividerAfterDescription = settings.description_divider === 'yes';
      dividerAfterOptions = settings.options_divider === 'yes';
      const buttonLines = rawLines.slice(1);
      if (buttonLines.length !== 4) {
        return { error: 'A/B/C/D questions need exactly four button lines after the settings line.' };
      }
      options = buttonLines.map((line, index) => {
        const [buttonKey, labelText = '', emoji = '', style = 'primary'] = line.split('|').map((part) => part.trim());
        return {
          label: labelText || buttonKey || ['A', 'B', 'C', 'D'][index],
          emoji,
          style: ['primary', 'secondary', 'success', 'danger'].includes(style.toLowerCase()) ? style.toLowerCase() : 'primary',
          buttonChoice: true,
          allowChange: settings.change !== 'no',
          allowMultiple: settings.multiple === 'yes',
          description: settings.description || '',
          dividerAfterTitle: settings.title_divider === 'yes',
          dividerAfterDescription: settings.description_divider === 'yes',
          dividerAfterOptions: settings.options_divider === 'yes',
        };
      });
      if (options.some((option) => !option.label || option.label.length > 80)) {
        return { error: 'Each A/B/C/D button needs a label no longer than 80 characters.' };
      }
    } else {
      options = rawLines;
    }
    const maxOptions = answerType === 'choice' ? 10 : 25;
    if (options.length < 2 || options.length > maxOptions || options.some((option) => {
      const label = typeof option === 'string' ? option : option.label;
      return String(label).length > 100;
    })) {
      return { error: `This question type needs 2–${maxOptions} options, each no longer than 100 characters.` };
    }
    if (!options.some((option) => typeof option === 'object' && option?.buttonChoice)
      && new Set(options.map((option) => (typeof option === 'string' ? option : option.label).toLocaleLowerCase())).size !== options.length) {
      return { error: 'Question options must be unique.' };
    }
  } else if (String(rawOptions ?? '').trim()) {
    return { error: 'Only multiple-choice and dropdown questions use options.' };
  }
  return {
    question: {
      label: cleanLabel,
      answerType,
      options,
      description: panelDescription,
      dividerAfterTitle,
      dividerAfterDescription,
      dividerAfterOptions,
    },
  };
}

function createUniversalForm(db, guildId, actorId, {
  name,
  description = '',
  destinationChannelId = null,
  reviewRoleIds = [],
  confirmationMessage = '',
  acceptanceMessage = '',
  workflowType = 'standard',
  grantRoleId = null,
  grantCertificationType = null,
  passingScore = 7,
  retryCooldownMinutes = 0,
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
  const acceptance = String(acceptanceMessage ?? '').trim();
  if (acceptance.length > 1000) throw new Error('Acceptance messages cannot exceed 1,000 characters.');
  if (!['standard', 'atsv', 'driver_license', 'role_grant', 'ticket', 'testing'].includes(workflowType)) throw new Error('Choose a supported form workflow.');
  const cleanGrantRoleId = String(grantRoleId ?? '').trim() || null;
  if (cleanGrantRoleId && !/^\d{17,20}$/.test(cleanGrantRoleId)) throw new Error('The role to grant must be a valid Discord role ID.');
  if (grantCertificationType && !['atsv', 'driver_license'].includes(grantCertificationType)) throw new Error('Choose a supported driver certification type.');
  if (grantCertificationType && !cleanGrantRoleId) throw new Error('Configure a role before linking a driver certification.');
  const passingScoreMaximum = workflowType === 'testing' ? 25 : 10;
  if (!Number.isSafeInteger(passingScore) || passingScore < 1 || passingScore > passingScoreMaximum) {
    throw new Error(`Passing scores must be from 1 to ${passingScoreMaximum}.`);
  }
  if (!Number.isSafeInteger(retryCooldownMinutes) || retryCooldownMinutes < 0 || retryCooldownMinutes > 10080) {
    throw new Error('Failed-attempt cooldown must be a whole number from 0 to 10,080 minutes.');
  }
  const formId = makeId();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO universal_forms
      (form_id, guild_id, name, description, destination_channel_id, review_role_ids_json, grant_role_id, grant_certification_type, confirmation_message, acceptance_message,
       workflow_type, passing_score, retry_cooldown_minutes, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(formId, guildId, cleanName, cleanDescription, channelId, JSON.stringify([...new Set(reviewRoleIds)]), cleanGrantRoleId,
    grantCertificationType, confirmation, acceptance, workflowType, passingScore, retryCooldownMinutes, actorId, now, now);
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
  if (form.workflow_type === 'testing'
    && (validated.question.answerType !== 'choice'
      || !payload.required
      || !Number.isSafeInteger(correctOption)
      || correctOption < 0
      || correctOption >= validated.question.options.length
      || validated.question.options.length !== 4
      || validated.question.options.some((option) => !option?.buttonChoice))) {
    return { error: 'Testing questions need four required answer buttons and a valid correct answer.' };
  }
  const now = new Date().toISOString();
  if (questionId) {
    const changed = db.prepare(`
      UPDATE universal_form_questions SET label = ?, answer_type = ?, required = ?, options_json = ?, correct_option = ?,
        description_text = ?, divider_after_title = ?, divider_after_description = ?, divider_after_options = ?
      WHERE question_id = ? AND form_id = ?
    `).run(validated.question.label, validated.question.answerType, Number(Boolean(payload.required)),
      JSON.stringify(validated.question.options), correctOption,
      validated.question.description ?? '', Number(validated.question.dividerAfterTitle),
      Number(validated.question.dividerAfterDescription), Number(validated.question.dividerAfterOptions),
      questionId, formId).changes;
    if (!changed) return { error: 'This question no longer exists.' };
    db.prepare('UPDATE universal_forms SET updated_at = ? WHERE form_id = ?').run(now, formId);
    return { questionId };
  }
  const count = db.prepare('SELECT COUNT(*) AS count FROM universal_form_questions WHERE form_id = ?').get(formId).count;
  if (count >= 25) return { error: 'A form can contain at most 25 questions.' };
  const id = makeId();
  const insertQuestionWithAnswer = db.prepare(`
    INSERT INTO universal_form_questions
      (question_id, form_id, position, label, answer_type, required, options_json, correct_option,
       description_text, divider_after_title, divider_after_description, divider_after_options)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertQuestionWithAnswer.run(id, formId, count, validated.question.label, validated.question.answerType,
    Number(Boolean(payload.required)), JSON.stringify(validated.question.options), correctOption,
    validated.question.description ?? '', Number(validated.question.dividerAfterTitle),
    Number(validated.question.dividerAfterDescription), Number(validated.question.dividerAfterOptions));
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
  const removeAndReorder = db.transaction(() => {
    const removed = db.prepare('DELETE FROM universal_form_questions WHERE form_id = ? AND question_id = ?').run(formId, questionId).changes;
    if (!removed) return false;
    const rows = questionRows(db, formId);
    db.prepare('UPDATE universal_form_questions SET position = position + 100 WHERE form_id = ?').run(formId);
    const update = db.prepare('UPDATE universal_form_questions SET position = ? WHERE question_id = ?');
    rows.forEach((question, index) => update.run(index, question.question_id));
    db.prepare('UPDATE universal_forms SET updated_at = ? WHERE form_id = ?').run(new Date().toISOString(), formId);
    return true;
  });
  return removeAndReorder();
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
  if (enabled && form.workflow_type === 'testing') {
    if (!form.destination_channel_id) return { error: 'Testing forms need a private review channel before they can be enabled.' };
    if (!questions.length || questions.some((question) =>
      question.answer_type !== 'choice'
      || !question.required
      || question.options.length !== 4
      || question.options.some((option) => !option?.buttonChoice)
      || !Number.isSafeInteger(question.correct_option)
      || question.correct_option < 0
      || question.correct_option >= question.options.length)) {
      return { error: 'Testing forms need at least one required multiple-choice question with a valid answer key.' };
    }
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
  const copyForm = db.transaction(() => {
    const newFormId = createUniversalForm(db, form.guild_id, actorId, {
      name: `${form.name} (copy)`.slice(0, 100),
      description: form.description,
      destinationChannelId: form.destination_channel_id,
      reviewRoleIds: JSON.parse(form.review_role_ids_json),
      confirmationMessage: form.confirmation_message,
      acceptanceMessage: form.acceptance_message,
      workflowType: form.workflow_type,
      grantRoleId: form.grant_role_id,
      grantCertificationType: form.grant_certification_type,
      passingScore: form.passing_score,
      retryCooldownMinutes: form.retry_cooldown_minutes,
    });
    const insertQuestion = db.prepare(`
      INSERT INTO universal_form_questions
        (question_id, form_id, position, label, answer_type, required, options_json, correct_option,
         description_text, divider_after_title, divider_after_description, divider_after_options,
         image_url, image_position, image_section_enabled, image_section_text, divider_after_image)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const question of questionRows(db, formId)) {
      insertQuestion.run(makeId(), newFormId, question.position, question.label, question.answer_type, question.required,
        question.options_json, question.correct_option, question.description_text,
        question.divider_after_title, question.divider_after_description, question.divider_after_options,
        question.image_url, question.image_position, question.image_section_enabled, question.image_section_text,
        question.divider_after_image);
    }
    return newFormId;
  });
  return copyForm();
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
    ? forms.map((form) => `${form.enabled ? '🟢' : '⚪'} **${form.name}** • ID \`${form.form_id}\` • ${form.question_count} questions • ${form.submission_count} submissions`).join('\n')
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
  const visibleQuestions = questions.slice(0, 8);
  const questionSummary = questions.length
    ? `${visibleQuestions.map((question, index) => `${index + 1}. ${question.required ? '🔒' : '▫️'} **${question.label || 'Untitled question'}** · ${question.answer_type.replace('_', ' ')}${form.workflow_type === 'testing' ? ` · Image section ${question.image_section_enabled ? 'on' : 'off'}` : ''}`).join('\n')}${questions.length > visibleQuestions.length ? `\n… ${questions.length - visibleQuestions.length} more; use the question selector below to manage them.` : ''}`
    : 'No questions yet.';
  const workflowGuidance = form.workflow_type === 'atsv'
    ? 'Official ATSV assessment • requires a private review channel and exactly 10 required scored multiple-choice questions.'
    : form.workflow_type === 'driver_license'
      ? 'Official Driver License Test Center • requires a private review channel, 2 required short-answer identity questions, and exactly 10 required scored multiple-choice questions.'
      : form.workflow_type === 'role_grant'
        ? `Review & Grant Role • reviewers approve submissions and grant ${form.grant_role_id ? `<@&${form.grant_role_id}>` : 'a configured role'}${form.grant_certification_type ? `; also verifies ${form.grant_certification_type === 'atsv' ? 'ATSV' : 'Driver Certification'}` : ''}; requires a private review channel.`
        : form.workflow_type === 'testing'
          ? 'Testing • guided pass/fail multiple-choice quiz; configure a review channel, score, and questions.'
          : form.workflow_type === 'ticket'
            ? 'Custom ticket form • submissions are tracked with review status and history; requires a private review channel.'
            : 'Regular form • add at least one question before enabling.';
  const questionTypeGuide = form.workflow_type === 'testing'
    ? [
      '**Testing editor**',
      '**Add Testing Question** and **Edit** each open one compact editor for the question title, description, A/B/C/D button emojis/colors, correct answer, road-sign image, image placement, supporting text, and dividers. Discord Markdown and emoji are supported in question text.',
      'Choose a saved question below and press **Edit** to update all of its content and layout together. Set image placement to `disabled`, `title`, `description`, or `right`; enter dividers as a comma-separated list of `title,image,description` (blank disables them). **Easy Testing Setup** controls the score, failed-attempt cooldown (0 disables it), result channel, reviewer roles, and pass role. **Form Settings** controls the custom pass/fail message. Forms allow up to 25 questions, shown one at a time during a test. Tokens: `{{result}}`, `{{score}}`, `{{total}}`, `{{passing_score}}`.',
    ].join('\n')
    : form.workflow_type === 'role_grant'
      ? '**Role-Grant editor**\nUse **Add Question** for applicant questions, then **Set Role to Grant** for approval settings.'
      : [
    '**Question types**',
    '• `short` — short text',
    '• `long` — paragraph text',
    '• `number` — numeric answer',
    '• `choice` — radio or A/B/C/D reply panel',
    '• `dropdown` — Discord dropdown',
    '• `yes_no` — Yes / No',
    '',
    '**A/B/C/D settings line**',
    '`settings:change=yes,multiple=no,description=Choose an answer,title_divider=yes,description_divider=yes,options_divider=yes`',
    '`A|Option A|✅|success`',
    '`B|Option B|❌|danger`',
    '`C|Option C||secondary`',
    '`D|Option D||primary`',
  ].join('\n');
  const testingCooldownDetails = form.workflow_type === 'testing'
    ? `\n**Failed-attempt cooldown:** ${form.retry_cooldown_minutes ? `${form.retry_cooldown_minutes} minutes` : 'Disabled'}`
    : '';
  const detailsDescription = `${notice ? `${notice}\n\n` : ''}${form.description || 'No description set.'}\n\n**Form ID:** \`${form.form_id}\`\n**Workflow:** ${workflowGuidance}\n**Status:** ${form.enabled ? 'Enabled' : 'Disabled'}\n**Questions:** ${questions.length}\n**Submissions:** ${submissionCount}${testingCooldownDetails}\n**Destination:** ${form.destination_channel_id ? `<#${form.destination_channel_id}>` : 'Not configured'}\n**Linked buttons:** ${links.length ? links.map((link) => `\`${link.component_id}\``).join(', ').slice(0, 800) : 'None'}\n\n${questionSummary}\n\n${questionTypeGuide}`;
  const safeDescription = detailsDescription.length <= 4096
    ? detailsDescription
    : `${detailsDescription.slice(0, 4093).trimEnd()}...`;
  const embed = makeEmbed(config.EMBED_COLORS.info, `📝 ${form.name}`, safeDescription);
  const buttons = [
    form.workflow_type === 'testing'
      ? new ButtonBuilder().setCustomId(`mgmt:uf:testing_add:${formId}`).setLabel('Add Testing Question').setEmoji('➕').setStyle(ButtonStyle.Success)
      : new ButtonBuilder().setCustomId(`mgmt:uf:add:${formId}`).setLabel('Add Question').setEmoji('➕').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`mgmt:uf:configure:${formId}`).setLabel('Form Settings').setEmoji('⚙️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:uf:link:${formId}`).setLabel('Link Button').setEmoji('🔗').setStyle(ButtonStyle.Primary),
    form.enabled
      ? new ButtonBuilder().setCustomId(`mgmt:uf:disable:${formId}`).setLabel('Disable Form').setStyle(ButtonStyle.Secondary)
      : new ButtonBuilder().setCustomId(`mgmt:uf:enable:${formId}`).setLabel('Enable Form').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`mgmt:uf:preview:${formId}`).setLabel('Preview').setStyle(ButtonStyle.Secondary),
  ];
  const components = [
    new ActionRowBuilder().addComponents(buttons),
    ...(form.workflow_type === 'testing'
      ? [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mgmt:uf:testing:${formId}`).setLabel('Easy Testing Setup').setEmoji('🧪').setStyle(ButtonStyle.Primary),
      )]
      : form.workflow_type !== 'role_grant'
        ? [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`mgmt:uf:abcd:${formId}:new`).setLabel('Easy A/B/C/D Panel').setEmoji('🔘').setStyle(ButtonStyle.Primary),
        )]
        : []),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`mgmt:uf:duplicate:${formId}`).setLabel('Duplicate').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`mgmt:uf:submissions:${formId}`).setLabel('Recent Submissions').setEmoji('📨').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`mgmt:uf:archive:${formId}`).setLabel('Archive Form').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('mgmt:uf:dashboard').setLabel('All Forms').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`mgmt:uf:accept_dm:${formId}`).setLabel('Acceptance DM').setStyle(ButtonStyle.Primary),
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

function testingLayoutPickerPayload(db, formId) {
  const questions = questionRows(db, formId);
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.info, '🖼️ Question Image & Dividers',
      'Choose a question to edit its content, optional road-sign image, placement, supporting text, and dividers together.')],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`mgmt:uf:testing_layout_select:${formId}`)
        .setPlaceholder('Choose a question to customize')
        .addOptions(questions.map((question, index) => ({
          label: `${index + 1}. ${question.label}`.slice(0, 100),
          value: question.question_id,
        })))),
      new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`mgmt:uf:open:${formId}`).setLabel('Back to Form').setStyle(ButtonStyle.Secondary)),
    ],
  };
}

function knownFormButtonOptions(db, guildId) {
  const options = new Map();
  const builtInButtons = [
    ['gv:vehicle:register', 'Vehicle: Register Vehicle'],
    ['gv:vehicle:mine', 'Vehicle: My Registered Vehicles'],
    ['gv:economy:wallet', 'Economy: Open Wallet'],
    ['gv:economy:bank', 'Economy: Open Bank'],
    ['gv:economy:work', 'Economy: Start Work'],
    ['gv:economy:shop', 'Economy: Open Shop'],
    ['gv:economy:games', 'Economy: Open Games'],
    ['gv:economy:leaderboard', 'Economy: View Leaderboard'],
    ['gv:economy:transactions', 'Economy: Transaction History'],
    ['gv:townjobs:role:<job-id>', 'Town Jobs: Replace <job-id> with a configured role job ID'],
    ['gv:police:create_ticket', 'Police: Write Citation'],
    ['gv:police:tickets', 'Police: Open Tickets'],
    ['gv:police:vehicle', 'Police: Vehicle Lookup'],
    ['gv:police:license', 'Police: Verify Driver Certification'],
    ['gv:application:driver_license', 'Applications: Driver License Verification'],
    ['gv:center:checkin', 'Staff Center: Check In'],
    ['gv:center:checkout', 'Staff Center: Check Out'],
    ['gv:center:stats', 'Staff Center: My Stats'],
    ['gv:center:leaderboard', 'Staff Center: Leaderboard'],
    ['gv:center:weekly', 'Staff Center: Weekly Goal'],
    ['gv:center:streak', 'Staff Center: Streak'],
    ['gv:ann:open', 'Announcements: Open Manager'],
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
    if (link.component_id === 'gv:application:atsv') continue;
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
        { label: 'Auto-Graded Test', value: 'testing', description: 'Private A/B/C/D quiz with automatic scoring and an optional pass role.' },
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
  const confirmationInput = new TextInputBuilder().setCustomId('confirmation').setLabel('Submission confirmation message')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false)
    .setPlaceholder('Optional; for tests use {{result}}, {{score}}, {{total}}, {{passing_score}}');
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
    .setPlaceholder('short, long, number, choice, dropdown, yes_no, or abcd')
    .setValue(question?.answer_type ?? 'short');
  const requiredInput = new TextInputBuilder().setCustomId('required')
    .setLabel('Required or optional')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(10)
    .setRequired(true)
    .setPlaceholder('required or optional')
    .setValue(question ? (question.required ? 'required' : 'optional') : 'required');
  const optionsInput = new TextInputBuilder().setCustomId('options').setLabel('Choice options (one per line)')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(2000).setRequired(false)
    .setPlaceholder('A/B/C/D: settings:change=yes,multiple=no');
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

function testingSetupModal(form) {
  return new ModalBuilder()
    .setCustomId(`mgmt:uf:modal:testing:${form.form_id}`)
    .setTitle('Easy Testing Setup')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('passing')
        .setLabel('Passing score (1–25)').setStyle(TextInputStyle.Short).setMaxLength(2)
        .setRequired(true).setValue(String(form.passing_score ?? 7))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel')
        .setLabel('Result/review channel ID').setStyle(TextInputStyle.Short).setMaxLength(20)
        .setRequired(true).setValue(form.destination_channel_id ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('roles')
        .setLabel('Reviewer role IDs (comma-separated)').setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000).setRequired(false).setValue(JSON.parse(form.review_role_ids_json).join(', '))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pass-role')
        .setLabel('Role granted when passed (ID, optional)').setStyle(TextInputStyle.Short).setMaxLength(20)
        .setRequired(false).setValue(form.grant_role_id ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('cooldown')
        .setLabel('Failed-attempt cooldown (minutes, 0 disables)').setStyle(TextInputStyle.Short).setMaxLength(5)
        .setRequired(true).setValue(String(form.retry_cooldown_minutes ?? 0))),
    );
}

function acceptanceMessageModal(form) {
  const message = new TextInputBuilder().setCustomId('message')
    .setLabel('DM sent when a submission is accepted')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false)
    .setPlaceholder('Blank uses the default acceptance message. Tokens: {{form_name}}, {{submission_id}}, {{role}}');
  if (form.acceptance_message) message.setValue(form.acceptance_message);
  return new ModalBuilder().setCustomId(`mgmt:uf:modal:accept_dm:${form.form_id}`)
    .setTitle('Acceptance Direct Message')
    .addComponents(new ActionRowBuilder().addComponents(message));
}

function testingQuestionModal(formId, question = null) {
  const options = Array.isArray(question?.options) ? question.options : [];
  const content = new TextInputBuilder().setCustomId('content').setLabel('Title (first line), description below')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1050).setRequired(false)
    .setPlaceholder('Question title\nQuestion description supports Discord Markdown.');
  if (question) content.setValue([question.label, question.description_text].filter(Boolean).join('\n'));
  const answers = new TextInputBuilder().setCustomId('answers').setLabel('A|emoji|style and correct=letter')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)
    .setValue([
      ...['A', 'B', 'C', 'D'].map((letter, index) =>
        `${letter}|${options[index]?.emoji ?? ''}|${options[index]?.style ?? ['primary', 'secondary', 'success', 'danger'][index]}`),
      `correct=${String.fromCharCode(65 + (question?.correct_option ?? 0))}`,
    ].join('\n'))
    .setPlaceholder('A|🚸|primary\nB||secondary\nC||success\nD||danger\ncorrect=B');
  const imageInfo = new TextInputBuilder().setCustomId('image-info').setLabel('Image URL first; supporting text below')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1502).setRequired(false)
    .setPlaceholder('https://.../road-sign.png\nOptional supporting text (Discord Markdown)');
  if (question && (question.image_url || question.image_section_text)) {
    imageInfo.setValue(`${question.image_url ?? ''}\n${question.image_section_text ?? ''}`);
  }
  const imagePosition = new TextInputBuilder().setCustomId('position')
    .setLabel('Image placement')
    .setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(true)
    .setPlaceholder('disabled, title, description, or right')
    .setValue(question
      ? (question.image_section_enabled ? question.image_position || 'right' : 'disabled')
      : 'right');
  const dividers = new TextInputBuilder().setCustomId('dividers')
    .setLabel('Dividers (comma-separated)')
    .setStyle(TextInputStyle.Short).setMaxLength(32).setRequired(false)
    .setPlaceholder('title,image,description (blank=none)');
  if (question) {
    const enabledDividers = [
      question.divider_after_title ? 'title' : null,
      question.divider_after_image ? 'image' : null,
      question.divider_after_description ? 'description' : null,
    ].filter(Boolean);
    dividers.setValue(enabledDividers.join(','));
  } else {
    dividers.setValue('title,image,description');
  }
  return new ModalBuilder()
    .setCustomId(`mgmt:uf:modal:testing_question:${formId}:${question?.question_id ?? 'new'}`)
    .setTitle(question ? 'Edit Test Question' : 'Add Test Question')
    .addComponents(
      new ActionRowBuilder().addComponents(content),
      new ActionRowBuilder().addComponents(answers),
      new ActionRowBuilder().addComponents(imageInfo),
      new ActionRowBuilder().addComponents(imagePosition),
      new ActionRowBuilder().addComponents(dividers),
    );
}
function abcdQuestionModal(formId, question = null) {
  const options = Array.isArray(question?.options) ? question.options : [];
  const buttonLines = ['A', 'B', 'C', 'D'].map((letter, index) => {
    const option = options[index];
    return `${letter}|${option?.label || letter}|${option?.emoji || ''}|${option?.style || 'primary'}`;
  }).join('\n');
  const settings = [
    `multiple=${options[0]?.allowMultiple ? 'yes' : 'no'}`,
    `change=${options[0]?.allowChange === false ? 'no' : 'yes'}`,
    `title_divider=${question?.divider_after_title || options[0]?.dividerAfterTitle ? 'yes' : 'no'}`,
    `description_divider=${question?.divider_after_description || options[0]?.dividerAfterDescription ? 'yes' : 'no'}`,
    `options_divider=${question?.divider_after_options || options[0]?.dividerAfterOptions ? 'yes' : 'no'}`,
  ].join(',');
  return new ModalBuilder()
    .setCustomId(`mgmt:uf:modal:abcd:${formId}:${question?.question_id ?? 'new'}`)
    .setTitle('Easy A/B/C/D Reply Panel')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Question title')
        .setStyle(TextInputStyle.Short).setMaxLength(45).setRequired(true).setValue(question?.label ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false).setValue(question?.description_text ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('settings').setLabel('multiple/change/dividers (yes or no)')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(true).setValue(settings)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('required').setLabel('Required')
        .setStyle(TextInputStyle.Short).setMaxLength(8).setRequired(true).setValue(question ? (question.required ? 'yes' : 'no') : 'yes')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('buttons').setLabel('A|label|emoji|style (4 lines)')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true).setValue(buttonLines)),
    );
}

function normalizeAnswerType(value) {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[\s/-]+/g, '_');
  const aliases = {
    short_text: 'short',
    long_text: 'long',
    multiple_choice: 'choice',
    button_choice: 'choice',
    abcd: 'choice',
    choice_buttons: 'choice',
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
    SELECT s.*, f.name AS form_name, f.workflow_type, f.grant_certification_type,
      (SELECT COUNT(*) FROM universal_form_questions q WHERE q.form_id = f.form_id) AS question_count
    FROM universal_form_submissions s
    JOIN universal_forms f ON f.form_id = s.form_id WHERE s.submission_id = ?
  `).get(submissionId);
  if (!submission) return null;
  const driverLicenseLinked = submission.workflow_type === 'driver_license'
    || submission.grant_certification_type === 'driver_license'
    || Boolean(db.prepare(`
      SELECT 1 FROM universal_form_button_links
      WHERE guild_id = ? AND form_id = ? AND component_id = 'gv:application:driver_license'
    `).get(submission.guild_id, submission.form_id));
  const answers = JSON.parse(submission.answers_json);
  const fields = answerFields(answers);
  const embed = makeEmbed(
    status === 'accepted' ? config.EMBED_COLORS.active : status === 'declined' ? config.EMBED_COLORS.error : config.EMBED_COLORS.warning,
    `📨 ${submission.form_name} • ${submission.submission_id.slice(0, 8).toUpperCase()}`,
    `**Submitted by:** <@${submission.user_id}>\n**Status:** ${status.toUpperCase()}${submission.result_score == null
      ? ''
      : `\n**Assessment score:** ${submission.result_score}/${submission.workflow_type === 'testing' ? submission.question_count : 10} (${submission.result_status ?? 'pending'})`}\n**Submitted:** <t:${Math.floor(new Date(submission.created_at).getTime() / 1000)}:F>`,
  );
  if (driverLicenseLinked) {
    embed.addFields({
      name: 'Driver License approval check',
      value: 'Before accepting, verify the member has a valid driver license privately and confirm active vehicle insurance. Approval grants the configured Driver License role.',
    });
  }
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
  if (link) return openUniversalFormById(interaction, ctx, link.form_id);
  const direct = interaction.customId.match(/^gv:form:open:([a-f0-9]{32})$/);
  if (direct) return openUniversalFormById(interaction, ctx, direct[1]);
  return null;
}

function buttonChoicePagePayload(form, questions, draft, preferredQuestionId = null) {
  const pageSize = formPageSize(form);
  const start = draft.page * pageSize;
  const pageQuestions = questions.slice(start, start + pageSize);
  const answers = JSON.parse(draft.answers_json ?? '[]');
  const preferred = preferredQuestionId
    ? pageQuestions.find((item) => item.question_id === preferredQuestionId)
    : null;
  const question = preferred ?? pageQuestions.find((item) => item.answer_type === 'choice'
    && Array.isArray(item.options)
    && item.options.some((option) => option?.buttonChoice)
    && !answers.some((answer) => answer.question_id === item.question_id))
    ?? [...pageQuestions].reverse().find((item) => item.answer_type === 'choice'
      && Array.isArray(item.options)
      && item.options.some((option) => option?.buttonChoice)
      && answers.some((answer) => answer.question_id === item.question_id));
  if (!question) return null;
  const current = answers.find((answer) => answer.question_id === question.question_id);
  const selected = current ? String(current.value).split('\n').filter(Boolean) : [];
  const description = question.description_text || question.options.find((option) => option.description)?.description || form.description || 'Choose one of the available answers.';
  const titleDivider = question.divider_after_title || question.options.some((option) => option.dividerAfterTitle);
  const descriptionDivider = question.divider_after_description || question.options.some((option) => option.dividerAfterDescription);
  const optionsDivider = question.divider_after_options || question.options.some((option) => option.dividerAfterOptions);
  const body = [
    `${titleDivider ? '━━━━━━━━━━━━━━━━━━━━━━━━━━\n' : ''}${description}${descriptionDivider ? '\n━━━━━━━━━━━━━━━━━━━━━━━━━━' : ''}`,
    selected.length ? `**Your selection**\n${selected.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  const styleMap = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };
  const answerButtons = question.options.map((option, index) => {
    const button = new ButtonBuilder()
      .setCustomId(`gv:form:abcd:${draft.draft_id}:${draft.page}:${question.question_id}:${index}`)
      .setLabel(option.label)
      .setStyle(selected.includes(option.label) ? ButtonStyle.Success : styleMap[option.style] ?? ButtonStyle.Primary);
    if (option.emoji) {
      try { button.setEmoji(option.emoji); } catch {}
    }
    return button;
  });
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `## ${String(question.label).replace(/^#{1,6}\s*/, '')}\n${body || 'Choose one of the available answers.'}`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(optionsDivider)
    .setSpacing(SeparatorSpacingSize.Small));
  for (let offset = 0; offset < answerButtons.length; offset += 4) {
    container.addActionRowComponents(new ActionRowBuilder().addComponents(answerButtons.slice(offset, offset + 4)));
  }
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:form:abcd_continue:${draft.draft_id}:${draft.page}:${question.question_id}`)
      .setLabel(draft.page + pageSize < questions.length ? 'Continue' : 'Submit')
      .setStyle(ButtonStyle.Success),
  ));
  return { flags: MessageFlags.IsComponentsV2, embeds: [], components: [container], ephemeral: true };
}

function testingQuestionPanel(form, questions, draft) {
  const answers = JSON.parse(draft.answers_json ?? '[]');
  const questionIndex = questions.findIndex((question) =>
    !answers.some((answer) => answer.question_id === question.question_id));
  if (questionIndex < 0) return null;
  const question = questions[questionIndex];
  const normalizedOptions = question.options.map((option) =>
    typeof option === 'string'
      ? { label: option, emoji: '', style: 'primary', buttonChoice: true }
      : { ...option, buttonChoice: true });
  const styleMap = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };
  const buttons = normalizedOptions.map((option, index) => {
    const button = new ButtonBuilder()
      .setCustomId(`gv:form:testing:${draft.draft_id}:${question.question_id}:${index}`)
      .setLabel(option.label)
      .setStyle(styleMap[option.style] ?? ButtonStyle.Primary);
    if (option.emoji) {
      try { button.setEmoji(option.emoji); } catch {}
    }
    return button;
  });
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info);
  const imageSectionEnabled = Boolean(question.image_section_enabled);
  const imageUrl = question.image_url || roadSignPlaceholderUrl;
  const imageDescription = question.image_url
    ? `${question.label} image`
    : 'Road-sign image placeholder. Replace it in the form builder.';
  if (question.label) {
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent(`## ${String(question.label).replace(/^#{1,6}\s*/, '')}`));
  }
  if (question.divider_after_title) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }
  if (imageSectionEnabled && question.image_position === 'right') {
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder()
        .setContent(question.image_section_text
          || (question.image_url ? 'Optional supporting image.' : 'Road-sign image placeholder. Add an image or optional text in the builder.')))
      .setThumbnailAccessory(new ThumbnailBuilder()
        .setURL(imageUrl)
        .setDescription(imageDescription)));
  }
  if (imageSectionEnabled && question.image_position === 'title') {
    if (question.image_section_text) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(question.image_section_text));
    }
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(imageUrl).setDescription(imageDescription),
    ));
  }
  if (imageSectionEnabled && question.image_position !== 'description' && question.divider_after_image) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    [question.description_text || 'Choose one answer.', `**Question ${questionIndex + 1} of ${questions.length}**`].join('\n\n'),
  ));
  if (question.divider_after_description) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }
  if (imageSectionEnabled && question.image_position === 'description') {
    if (question.image_section_text) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(question.image_section_text));
    }
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(imageUrl).setDescription(imageDescription),
    ));
  }
  if (imageSectionEnabled && question.image_position === 'description' && question.divider_after_image) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }
  for (let offset = 0; offset < buttons.length; offset += 4) {
    container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons.slice(offset, offset + 4)));
  }
  return { flags: MessageFlags.IsComponentsV2, embeds: [], components: [container], ephemeral: true };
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
  if (link.workflow_type === 'testing') {
    const retryMinutes = Number(link.retry_cooldown_minutes ?? 0);
    if (!Number.isSafeInteger(retryMinutes) || retryMinutes < 0 || retryMinutes > 10080) {
      return interaction.reply({ content: 'This test’s retake cooldown is misconfigured. Please contact management.', ephemeral: true });
    }
    if (retryMinutes > 0) {
      const lastAttempt = ctx.db.prepare(`
        SELECT result_status, created_at FROM universal_form_submissions
        WHERE guild_id = ? AND form_id = ? AND user_id = ? AND result_status IS NOT NULL
        ORDER BY created_at DESC LIMIT 1
      `).get(interaction.guildId, link.form_id, interaction.user.id);
      if (lastAttempt?.result_status === 'failed') {
        const lastAttemptAt = Date.parse(lastAttempt.created_at);
        if (!Number.isFinite(lastAttemptAt)) {
          return interaction.reply({ content: 'The saved test attempt time is invalid. Please contact management.', ephemeral: true });
        }
        const nextAttemptAt = lastAttemptAt + retryMinutes * 60_000;
        if (Date.now() < nextAttemptAt) {
          return interaction.reply({
            content: `You can retake this test <t:${Math.floor(nextAttemptAt / 1000)}:R>.`,
            ephemeral: true,
          });
        }
      }
    }
  }
  const draft = startFormDraft(ctx.db, link, interaction.user.id);
  if (link.workflow_type === 'testing') {
    const testingPayload = testingQuestionPanel(link, draft.questions, draft);
    if (testingPayload) return interaction.reply(testingPayload);
  }
  const buttonChoicePayload = buttonChoicePagePayload(link, draft.questions, draft);
  if (buttonChoicePayload) {
    return interaction.reply(buttonChoicePayload);
  }
  return interaction.showModal(answerPageModal(link, draft.questions, draft));
}

async function handleTestingAnswer(interaction, ctx) {
  const match = interaction.customId.match(/^gv:form:testing:([a-f0-9]{32}):([a-f0-9]{32}):(\d)$/);
  if (!match) return null;
  const [, draftId, questionId, rawOption] = match;
  const draft = ctx.db.prepare('SELECT * FROM universal_form_drafts WHERE draft_id = ? AND user_id = ?').get(draftId, interaction.user.id);
  if (!draft) return interaction.reply({ content: 'This testing session expired or belongs to another member.', ephemeral: true });
  if (draft.guild_id !== interaction.guildId || draft.expires_at <= new Date().toISOString()) {
    ctx.db.prepare('DELETE FROM universal_form_drafts WHERE draft_id = ? AND user_id = ?').run(draftId, interaction.user.id);
    return interaction.reply({ content: 'This testing session expired. Start the test again.', ephemeral: true });
  }
  const form = ctx.db.prepare(`
    SELECT * FROM universal_forms
    WHERE form_id = ? AND guild_id = ? AND workflow_type = ? AND enabled = 1 AND deleted_at IS NULL
  `).get(draft.form_id, interaction.guildId, 'testing');
  if (!form) return interaction.reply({ content: 'This test is no longer available.', ephemeral: true });
  const questions = JSON.parse(draft.questions_json);
  const question = questions.find((item) => item.question_id === questionId);
  const optionIndex = Number(rawOption);
  if (!question || !Number.isInteger(optionIndex) || !question.options[optionIndex]) {
    return interaction.reply({ content: 'That answer option is no longer available.', ephemeral: true });
  }
  const answers = JSON.parse(draft.answers_json ?? '[]');
  if (answers.some((answer) => answer.question_id === questionId)) {
    return interaction.reply({ content: 'This question was already answered. The test will continue with the next question.', ephemeral: true });
  }
  answers.push({ question_id: questionId, label: question.label, value: String(question.options[optionIndex]?.label ?? '') });
  ctx.db.prepare('UPDATE universal_form_drafts SET answers_json = ? WHERE draft_id = ? AND user_id = ?')
    .run(JSON.stringify(answers), draftId, interaction.user.id);
  const draftWithAnswers = { ...draft, answers_json: JSON.stringify(answers) };
  const nextPanel = testingQuestionPanel(form, questions, draftWithAnswers);
  if (nextPanel) return interaction.update(nextPanel);

  if (typeof interaction.deferUpdate === 'function' && !interaction.deferred && !interaction.replied) {
    await interaction.deferUpdate();
  }

  const scoredQuestions = questions.filter((question) => Number.isSafeInteger(question.correct_option));
  let score = 0;
  const answerMap = new Map(answers.map((answer) => [answer.question_id, answer.value]));
  for (const question of scoredQuestions) {
    const correct = question.options[question.correct_option];
    if (answerMap.get(question.question_id) === (typeof correct === 'string' ? correct : correct?.label)) score += 1;
  }
  const passed = score >= form.passing_score;
  const submissionId = makeId();
  const now = new Date().toISOString();
  ctx.db.transaction(() => {
    ctx.db.prepare(`
      INSERT INTO universal_form_submissions
        (submission_id, draft_id, form_id, guild_id, user_id, answers_json, status, result_score, result_status,
         destination_channel_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
    `).run(submissionId, draftId, form.form_id, draft.guild_id, draft.user_id, JSON.stringify(answers),
      score, passed ? 'passed' : 'failed', form.destination_channel_id, now, now);
    ctx.db.prepare(`
      INSERT INTO universal_form_submission_history
        (submission_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, ?, '{}', ?)
    `).run(submissionId, draft.user_id, passed ? 'passed' : 'failed', now);
    ctx.db.prepare('DELETE FROM universal_form_drafts WHERE draft_id = ?').run(draftId);
  })();
  let passRoleGranted = false;
  if (passed && form.grant_role_id) {
    try {
      const role = await interaction.guild.roles.fetch(form.grant_role_id);
      const member = await interaction.guild.members.fetch(draft.user_id);
      const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
      if (!role || !member) throw new Error('The configured pass role or member could not be found.');
      if (!botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)) throw new Error('The bot is missing Manage Roles permission.');
      if (botMember.roles.highest.comparePositionTo(role) <= 0) throw new Error('The pass role is not below the bot’s highest role.');
      await member.roles.add(role, `Passed Testing form ${form.form_id}`);
      passRoleGranted = true;
    } catch (error) {
      console.error(`Could not grant Testing pass role ${form.grant_role_id}:`, error.message);
    }
  }
  let resultDelivered = false;
  if (form.destination_channel_id) {
    try {
      const channel = await interaction.client.channels.fetch(form.destination_channel_id);
      if (channel?.isTextBased() && channel.send) {
        const payload = reviewPayload(ctx.db, submissionId, 'pending');
        const messages = [];
        for (const [index, embed] of payload.embeds.entries()) {
          messages.push(await channel.send({
            content: index === 0
              ? `🧪 Testing result • ${passed ? 'PASSED' : 'FAILED'} • <@${draft.user_id}> • \`${submissionId.slice(0, 8)}\``
              : undefined,
            embeds: [embed],
            components: index === 0 ? payload.components : [],
            allowedMentions: { parse: [] },
          }));
        }
        if (messages[0]) {
          ctx.db.prepare('UPDATE universal_form_submissions SET review_message_id = ? WHERE submission_id = ?')
            .run(messages[0].id, submissionId);
          resultDelivered = messages.length === payload.embeds.length;
        }
      }
    } catch (error) {
      console.error(`Could not post Testing result ${submissionId}:`, error.message);
    }
  }
  const customMessage = form.confirmation_message
    ? form.confirmation_message
      .replaceAll('{{result}}', passed ? 'passed' : 'failed')
      .replaceAll('{{score}}', String(score))
      .replaceAll('{{total}}', String(questions.length))
      .replaceAll('{{passing_score}}', String(form.passing_score))
    : '';
  const receipt = [
    customMessage,
    `Your result was recorded. Reference: \`${submissionId.slice(0, 8)}\`.`,
    resultDelivered
      ? 'Staff were notified of your result.'
      : 'Staff could not be notified automatically; please contact staff with your reference.',
    passed && form.grant_role_id
      ? passRoleGranted
        ? 'Your pass role was granted.'
        : 'Your score passed, but the bot could not grant the configured role. Please contact staff.'
      : '',
  ].filter(Boolean).join('\n\n');
  const resultPanel = {
    panel_id: form.form_id,
    test_name: form.name,
    passing_score: form.passing_score,
    pass_message: passed ? receipt : '',
    fail_message: passed ? '' : receipt,
  };
  const result = require('./testingPanels').testingResultPayload(
    ctx.db,
    resultPanel,
    interaction.user.id,
    passed,
    score,
    questions.length,
    `gv:form:open:${form.form_id}`,
    `gv:testing_result:publish:${submissionId}`,
  );
  return interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(result)
    : interaction.update(result);
}

async function handleButtonChoiceAnswer(interaction, ctx) {
  const answerMatch = interaction.customId.match(/^gv:form:abcd:([a-f0-9]{32}):(\d+):([a-f0-9]{32}):(\d)$/);
  if (answerMatch) {
    const [, draftId, rawPage, questionId, rawOption] = answerMatch;
    const draft = ctx.db.prepare('SELECT * FROM universal_form_drafts WHERE draft_id = ? AND user_id = ?').get(draftId, interaction.user.id);
    if (!draft) return interaction.reply({ content: 'This form session expired. Start the form again.', ephemeral: true });
    const questions = JSON.parse(draft.questions_json);
    const question = questions.find((item) => item.question_id === questionId);
    const option = question?.options?.[Number(rawOption)];
    if (!option?.buttonChoice) return interaction.reply({ content: 'That answer option is no longer available.', ephemeral: true });
    const answers = JSON.parse(draft.answers_json);
    const existingIndex = answers.findIndex((answer) => answer.question_id === questionId);
    if (option.allowMultiple) {
      const existing = existingIndex >= 0 ? String(answers[existingIndex].value).split('\n').filter(Boolean) : [];
      const updated = existing.includes(option.label)
        ? existing.filter((label) => label !== option.label)
        : [...existing, option.label];
      const answer = { question_id: questionId, label: question.label, value: updated.join('\n') };
      if (existingIndex >= 0) answers[existingIndex] = answer;
      else answers.push(answer);
    } else if (existingIndex >= 0) {
      answers[existingIndex] = { question_id: questionId, label: question.label, value: option.label };
    } else {
      answers.push({ question_id: questionId, label: question.label, value: option.label });
    }
    ctx.db.prepare('UPDATE universal_form_drafts SET answers_json = ? WHERE draft_id = ? AND user_id = ?')
      .run(JSON.stringify(answers), draftId, interaction.user.id);
    const pageSize = formPageSize(ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(draft.form_id));
    const nextUnanswered = questions
      .slice(Number(rawPage) * pageSize, (Number(rawPage) + 1) * pageSize)
      .some((item) => item.answer_type === 'choice'
        && item.options?.some((choice) => choice?.buttonChoice)
        && !answers.some((answer) => answer.question_id === item.question_id));
    const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND enabled = 1 AND deleted_at IS NULL').get(draft.form_id);
    const payload = buttonChoicePagePayload(
      form,
      questions,
      { ...draft, page: Number(rawPage), answers_json: JSON.stringify(answers) },
      option.allowMultiple || !nextUnanswered ? questionId : null,
    );
    return payload ? interaction.update(payload) : interaction.reply({ content: 'That form page is no longer available.', ephemeral: true });
  }
  const continueMatch = interaction.customId.match(/^gv:form:abcd_continue:([a-f0-9]{32}):(\d+):([a-f0-9]{32})$/);
  if (continueMatch) {
    const [, draftId, rawPage, questionId] = continueMatch;
    const draft = ctx.db.prepare('SELECT * FROM universal_form_drafts WHERE draft_id = ? AND user_id = ?').get(draftId, interaction.user.id);
    if (!draft) return interaction.reply({ content: 'This form session expired. Start the form again.', ephemeral: true });
    const questions = JSON.parse(draft.questions_json);
    const question = questions.find((item) => item.question_id === questionId);
    const answers = JSON.parse(draft.answers_json);
    const selected = answers.find((answer) => answer.question_id === questionId)?.value;
    if (question?.required && !selected) {
      return interaction.reply({ content: `Choose an answer for **${question.label}**.`, ephemeral: true });
    }
    const page = Number(rawPage);
    const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(draft.form_id);
    const pageSize = formPageSize(form);
    const samePageRemaining = questions
      .slice(page * pageSize, (page + 1) * pageSize)
      .some((item) => item.answer_type === 'choice'
        && item.options?.some((option) => option?.buttonChoice)
        && !answers.some((answer) => answer.question_id === item.question_id));
    if (samePageRemaining) {
      const payload = buttonChoicePagePayload(form, questions, { ...draft, page, answers_json: JSON.stringify(answers) });
      if (payload) return interaction.update(payload);
    }
    const nextPage = page + formPageSize(ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ?').get(draft.form_id));
    if (nextPage < questions.length) {
      ctx.db.prepare('UPDATE universal_form_drafts SET page = ? WHERE draft_id = ? AND user_id = ?')
        .run(nextPage, draftId, interaction.user.id);
      const payload = buttonChoicePagePayload(form, questions, { ...draft, page: nextPage, answers_json: JSON.stringify(answers) });
      if (payload) return interaction.update(payload);
      return interaction.showModal(answerPageModal(form, questions, { draft_id: draftId, page: nextPage }));
    }
    const submissionId = makeId();
    const now = new Date().toISOString();
    ctx.db.transaction(() => {
      ctx.db.prepare(`
        INSERT INTO universal_form_submissions
          (submission_id, draft_id, form_id, guild_id, user_id, answers_json, status,
           destination_channel_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
      `).run(submissionId, draftId, draft.form_id, draft.guild_id, draft.user_id, JSON.stringify(answers),
        form.destination_channel_id, now, now);
      ctx.db.prepare(`
        INSERT INTO universal_form_submission_history
          (submission_id, actor_id, action, details_json, created_at)
        VALUES (?, ?, 'submitted', '{}', ?)
      `).run(submissionId, draft.user_id, now);
      ctx.db.prepare('DELETE FROM universal_form_drafts WHERE draft_id = ?').run(draftId);
    })();
    if (form.destination_channel_id) {
      try {
        const channel = await interaction.client.channels.fetch(form.destination_channel_id);
        if (channel?.isTextBased() && channel.send) await channel.send(reviewPayload(ctx.db, submissionId, 'pending'));
      } catch (error) {
        console.error(`Could not deliver A/B/C/D form submission ${submissionId}:`, error.message);
      }
    }
    return interaction.update({
      content: form.confirmation_message || 'Your response was submitted successfully.',
      embeds: [],
      components: [],
    });
  }
  return null;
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
  if (assessmentType === 'testing') {
    const scoredQuestions = questions.filter((question) => question.correct_option !== null);
    if (!scoredQuestions.length || scoredQuestions.some((question) =>
      question.answer_type !== 'choice'
      || !Number.isSafeInteger(question.correct_option)
      || question.correct_option < 0
      || question.correct_option >= question.options.length)) {
      console.error(`Testing form ${form.form_id} has invalid answer-key configuration.`);
      return interaction.reply({ content: 'This testing form is not configured correctly. Please contact staff; no submission was saved.', ephemeral: true });
    }
    const answerByQuestion = new Map(answers.map((answer) => [answer.question_id, answer.value]));
    resultScore = scoredQuestions.reduce((score, question) =>
      score + (answerByQuestion.get(question.question_id) === (
        typeof question.options[question.correct_option] === 'string'
          ? question.options[question.correct_option]
          : question.options[question.correct_option]?.label
      ) ? 1 : 0), 0);
    resultStatus = resultScore >= form.passing_score ? 'passed' : 'failed';
  } else if (assessmentType === 'atsv' || assessmentType === 'driver_license') {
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

  if (assessmentType === 'testing') {
    if (resultStatus === 'passed' && form.grant_role_id) {
      try {
        const role = await interaction.guild.roles.fetch(form.grant_role_id);
        const member = await interaction.guild.members.fetch(draft.user_id);
        const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
        if (role && member && botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)
          && botMember.roles.highest.comparePositionTo(role) > 0) {
          await member.roles.add(role, `Passed Testing form ${form.form_id}`);
        }
      } catch (error) {
        console.error(`Could not grant pass role for Testing form ${form.form_id}:`, error.message);
      }
    }
  }

  let delivered = false;
  const needsReview = ['driver_license', 'atsv', 'standard', 'role_grant', 'ticket', 'testing'].includes(assessmentType);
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
  } else if (assessmentType === 'testing') {
    outcomeNote = ` Your score is ${resultScore}/${questions.length} (${resultStatus === 'passed' ? 'passed' : 'did not pass'}).`;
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
    SELECT s.*, f.review_role_ids_json, f.grant_role_id, f.grant_certification_type, f.acceptance_message, f.workflow_type, f.name AS form_name FROM universal_form_submissions s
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
  const driverLicenseLinked = Boolean(ctx.db.prepare(`
    SELECT 1 FROM universal_form_button_links
    WHERE guild_id = ? AND form_id = ? AND component_id = 'gv:application:driver_license'
  `).get(interaction.guildId, submission.form_id));
  const isDriverLicenseVerification = driverLicenseLinked
    || submission.workflow_type === 'driver_license'
    || submission.grant_certification_type === 'driver_license';
  if (status === 'request_info') {
    return interaction.showModal(new ModalBuilder().setCustomId(`gv:formreview:note:${submissionId}`).setTitle('Request More Information')
      .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('note')
        .setLabel('What information is needed?').setStyle(TextInputStyle.Paragraph).setMinLength(1)
        .setMaxLength(1000).setRequired(true))));
  }
  let grantedRole = null;
  let grantedRoleIds = [];
  if (status === 'accepted' && isDriverLicenseVerification
    && !hasActiveInsurance(ctx.db, interaction.guildId, submission.user_id)) {
    return interaction.reply({
      content: 'This driver-license form cannot be approved until the member has active vehicle insurance.',
      ephemeral: true,
    });
  }
  if (status === 'accepted' && (submission.workflow_type === 'role_grant' || isDriverLicenseVerification)) {
    const result = await grantApprovedFormRole(interaction, submission, ctx.db, isDriverLicenseVerification);
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    grantedRole = result.role;
    grantedRoleIds = result.roleIds;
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
      JSON.stringify(grantedRole ? {
        roleId: submission.grant_role_id ?? grantedRole.id,
        ...(grantedRoleIds.length > 1
          ? { additionalRoleIds: grantedRoleIds.filter((roleId) => roleId !== grantedRole.id) }
          : {}),
      } : {}), now);
    const certificationType = submission.grant_certification_type
      || (['atsv', 'driver_license'].includes(submission.workflow_type) ? submission.workflow_type : null)
      || (driverLicenseLinked ? 'driver_license' : null);
    if (status === 'accepted' && certificationType) {
      ctx.db.prepare(`
        INSERT INTO driver_certifications
          (guild_id, user_id, certification_type, submission_id, issued_by, issued_at, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
        ON CONFLICT(guild_id, user_id, certification_type) DO UPDATE SET
          submission_id = excluded.submission_id, issued_by = excluded.issued_by,
          issued_at = excluded.issued_at, status = 'active', revoked_by = NULL, revoked_at = NULL
      `).run(submission.guild_id, submission.user_id, certificationType, submissionId, interaction.user.id, now);
    }
    return true;
  });
  if (!saveReview()) return interaction.reply({ content: 'This submission was already updated by another reviewer.', ephemeral: true });
  const payload = reviewPayload(ctx.db, submissionId, status);
  const response = await interaction.update({ embeds: payload.embeds, components: payload.components });
  if (status === 'accepted' || status === 'declined') {
    try {
      const user = await interaction.client.users.fetch(submission.user_id);
      const certificationType = submission.grant_certification_type
        || (['atsv', 'driver_license'].includes(submission.workflow_type) ? submission.workflow_type : null)
        || (driverLicenseLinked ? 'driver_license' : null);
      const defaultMessage = status === 'accepted' && grantedRole
        ? `Your **${submission.form_name}** form submission was accepted. You were granted the **${grantedRole.name}** role.${certificationType ? ` Your ${certificationType === 'atsv' ? 'ATSV' : 'Driver'} certification is now verified.` : ''}`
        : `Your **${submission.form_name}** form submission was ${status}.`;
      const message = status === 'accepted' && submission.acceptance_message
        ? submission.acceptance_message
          .replaceAll('{{form_name}}', submission.form_name)
          .replaceAll('{{submission_id}}', submissionId.slice(0, 8))
          .replaceAll('{{role}}', grantedRole?.name ?? '')
        : defaultMessage;
      await user.send({ content: message, allowedMentions: { parse: [] } });
    } catch (error) {
      console.error(`Could not notify the submitter of Universal Form submission ${submissionId}:`, error.message);
    }
  }
  return response;
}

async function grantApprovedFormRole(interaction, submission, db, isDriverLicenseVerification = false) {
  const configuredRoleIds = isDriverLicenseVerification ? getRoleIds(db, 'driver_license') : [];
  const roleIds = [...new Set([submission.grant_role_id, ...configuredRoleIds].filter(Boolean))];
  if (!roleIds.length) {
    return {
      error: isDriverLicenseVerification
        ? 'The Driver License role is not configured. Set it in Staff Config before approving this form.'
        : 'This form has no approval role configured. Update its settings before accepting submissions.',
    };
  }
  const guild = interaction.guild;
  const roles = [];
  let applicant;
  try {
    for (const roleId of roleIds) {
      const role = await guild?.roles?.fetch(roleId);
      if (!role) {
        return { error: `Role ${roleId} could not be found in this server. Check Staff Config and the form's grant role.` };
      }
      roles.push(role);
    }
    applicant = await fetchGuildMember(guild, submission.user_id);
  } catch (error) {
    console.error(`Could not load roles for form submission ${submission.submission_id}:`, error.message);
    return { error: 'The applicant or configured role could not be loaded. Check Staff Config, the form role, and bot permissions.' };
  }
  const botMember = guild?.members?.me;
  if (!applicant?.roles?.add) return { error: 'The applicant is no longer a member of this server, so the role was not granted.' };
  if (!botMember?.permissions?.has?.(PermissionFlagsBits.ManageRoles)) {
    return { error: 'The bot needs the Manage Roles permission to grant form roles.' };
  }
  const ungrantableRole = roles.find((role) => role.managed
    || role.permissions?.has(PermissionFlagsBits.Administrator)
    || !botMember.roles?.highest
    || botMember.roles.highest.comparePositionTo(role) <= 0);
  if (ungrantableRole) {
    return { error: `The configured role ${ungrantableRole.name || ungrantableRole.id} cannot be granted. Check that it is not managed or Administrator and is below the bot's highest role.` };
  }
  const rolesToAdd = roles.filter((role) => !applicant.roles.cache?.has(role.id));
  try {
    if (rolesToAdd.length) {
      await applicant.roles.add(rolesToAdd, `Approved ${submission.form_name} submission ${submission.submission_id}`);
    }
    const primaryRole = roles.find((role) => role.id === submission.grant_role_id) || roles[0];
    return { role: primaryRole, roleIds: roles.map((role) => role.id) };
  } catch (error) {
    console.error(`Could not grant approval roles for form submission ${submission.submission_id}:`, error.message);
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
  if (interaction.customId === 'mgmt:uf:create') {
    if (typeof interaction.deferReply === 'function') await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!await ensureManagement(interaction, ctx.db)) return;
    const payload = { ...formTypePickerPayload(), flags: MessageFlags.Ephemeral };
    return interaction.deferred ? interaction.editReply(payload) : interaction.reply(payload);
  }
  if (interaction.customId === 'mgmt:uf:dashboard') {
    if (typeof interaction.deferUpdate === 'function') await interaction.deferUpdate();
    if (!await ensureManagement(interaction, ctx.db)) return;
    const payload = formDashboardPayload(ctx.db, interaction.guildId);
    return interaction.deferred ? interaction.editReply(payload) : interaction.update(payload);
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  const abcdMatch = interaction.customId.match(/^mgmt:uf:abcd:([a-f0-9]{32}):(new|[a-f0-9]{32})$/);
  if (abcdMatch) {
    const [, formId, questionId] = abcdMatch;
    const question = questionId === 'new'
      ? null
      : ctx.db.prepare('SELECT * FROM universal_form_questions WHERE form_id = ? AND question_id = ?').get(formId, questionId);
    return interaction.showModal(abcdQuestionModal(formId, question ? { ...question, options: JSON.parse(question.options_json) } : null));
  }
  const testingMatch = interaction.customId.match(/^mgmt:uf:testing:([a-f0-9]{32})$/);
  if (testingMatch) {
    const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND guild_id = ? AND workflow_type = ? AND deleted_at IS NULL')
      .get(testingMatch[1], interaction.guildId, 'testing');
    if (!form) return interaction.reply({ content: 'This Testing form is no longer available.', ephemeral: true });
    return interaction.showModal(testingSetupModal(form));
  }
  const testingImageMatch = interaction.customId.match(/^mgmt:uf:testing_image:([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (testingImageMatch) {
    const [, formId, questionId] = testingImageMatch;
    const question = ctx.db.prepare(`
      SELECT q.* FROM universal_form_questions q
      JOIN universal_forms f ON f.form_id = q.form_id
      WHERE q.form_id = ? AND q.question_id = ? AND f.guild_id = ? AND f.workflow_type = 'testing' AND f.deleted_at IS NULL
    `).get(formId, questionId, interaction.guildId);
    if (!question) return interaction.reply({ content: 'This test question is no longer available.', ephemeral: true });
    return interaction.showModal(testingQuestionModal(formId, { ...question, options: JSON.parse(question.options_json) }));
  }
  const testingLayoutMatch = interaction.customId.match(/^mgmt:uf:testing_layout:([a-f0-9]{32})$/);
  if (testingLayoutMatch) {
    const formId = testingLayoutMatch[1];
    const form = ctx.db.prepare(`
      SELECT * FROM universal_forms
      WHERE form_id = ? AND guild_id = ? AND workflow_type = 'testing' AND deleted_at IS NULL
    `).get(formId, interaction.guildId);
    if (!form) return interaction.reply({ content: 'This Testing form is no longer available.', ephemeral: true });
    const questions = questionRows(ctx.db, formId);
    if (!questions.length) return interaction.reply({ content: 'Add a testing question before setting its image or dividers.', ephemeral: true });
    if (questions.length === 1) return interaction.showModal(testingQuestionModal(formId, questions[0]));
    return interaction.update(testingLayoutPickerPayload(ctx.db, formId));
  }
  const testingAddMatch = interaction.customId.match(/^mgmt:uf:testing_add:([a-f0-9]{32})$/);
  if (testingAddMatch) {
    const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND guild_id = ? AND workflow_type = ? AND deleted_at IS NULL')
      .get(testingAddMatch[1], interaction.guildId, 'testing');
    if (!form) return interaction.reply({ content: 'This Testing form is no longer available.', ephemeral: true });
    if (questionRows(ctx.db, form.form_id).length >= 25) {
      return interaction.reply({ content: 'This form already has the maximum of 25 questions.', ephemeral: true });
    }
    return interaction.showModal(testingQuestionModal(form.form_id));
  }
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
  const match = interaction.customId.match(/^mgmt:uf:(add|configure|grant_role|accept_dm|link|link_manual|toggle|enable|disable|duplicate|archive|submissions|open|preview):([a-f0-9]{32})$/);
  if (!match) return interaction.reply({ content: 'This form control is not recognized.', ephemeral: true });
  const [, action, formId] = match;
  const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND guild_id = ? AND deleted_at IS NULL')
    .get(formId, interaction.guildId);
  if (!form) return interaction.reply({ content: 'This form no longer exists.', ephemeral: true });
  if (action === 'add') {
    return interaction.showModal(questionModal(formId, null));
  }
  if (action === 'configure') return interaction.showModal(formSettingsModal(form));
  if (action === 'accept_dm') return interaction.showModal(acceptanceMessageModal(form));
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
  if (action === 'enable' || action === 'disable') {
    const shouldEnable = action === 'enable';
    const result = setFormEnabled(ctx.db, formId, shouldEnable);
    return interaction.update(formDetailsPayload(
      ctx.db,
      formId,
      result.error ?? (shouldEnable ? 'Form enabled and ready for submissions.' : 'Form disabled. Existing submissions are preserved.'),
    ));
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
    if (!['standard', 'role_grant', 'testing'].includes(workflowType)) {
      return interaction.reply({ content: 'Choose Regular Form, Review & Grant Role, or Auto-Graded Test.', ephemeral: true });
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
  const testingLayoutMatch = interaction.customId.match(/^mgmt:uf:testing_layout_select:([a-f0-9]{32})$/);
  if (testingLayoutMatch) {
    const question = ctx.db.prepare(`
      SELECT q.* FROM universal_form_questions q
      JOIN universal_forms f ON f.form_id = q.form_id
      WHERE q.form_id = ? AND q.question_id = ? AND f.guild_id = ?
        AND f.workflow_type = 'testing' AND f.deleted_at IS NULL
    `).get(testingLayoutMatch[1], interaction.values[0], interaction.guildId);
    if (!question) return interaction.reply({ content: 'This test question is no longer available.', ephemeral: true });
    return interaction.showModal(testingQuestionModal(testingLayoutMatch[1], question));
  }
  const questionMatch = interaction.customId.match(/^mgmt:uf:question:([a-f0-9]{32})$/);
  if (questionMatch) {
    const [questionId] = interaction.values;
    const question = ctx.db.prepare('SELECT * FROM universal_form_questions WHERE form_id = ? AND question_id = ?')
      .get(questionMatch[1], questionId);
    if (!question) return interaction.reply({ content: 'This question no longer exists.', ephemeral: true });
    const options = JSON.parse(question.options_json);
    const optionLabels = options.map((option) => typeof option === 'string' ? option : `${option.label}${option.emoji ? ` ${option.emoji}` : ''}`);
    const testing = ctx.db.prepare('SELECT workflow_type FROM universal_forms WHERE form_id = ? AND guild_id = ?')
      .get(questionMatch[1], interaction.guildId)?.workflow_type === 'testing';
    const imagePlacement = {
      title: 'Large image under title',
      description: 'Large image in description',
      right: 'Center-right thumbnail',
    }[question.image_position] || 'Large image in description';
    return interaction.update({
      embeds: [makeEmbed(config.EMBED_COLORS.info, `📝 ${question.label}`,
        `**Type:** ${question.answer_type.replace('_', ' ')}\n**Required:** ${question.required ? 'Yes' : 'No'}\n**Options:** ${optionLabels.join(', ') || 'None'}${testing ? `\n**Image section:** ${question.image_section_enabled ? 'Enabled' : 'Disabled'}\n**Image:** ${question.image_url ? imagePlacement : 'Road-sign placeholder'}\n**Left-side text:** ${question.image_section_text || 'None'}` : ''}`)],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(
            `${testing ? 'mgmt:uf:testing_edit' : 'mgmt:uf:editq'}:${questionMatch[1]}:${questionId}`,
          ).setLabel('Edit').setStyle(ButtonStyle.Primary),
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
  const createMatch = interaction.customId.match(/^mgmt:uf:modal:create(?::(standard|role_grant|testing))?$/);
  if (createMatch && typeof interaction.deferReply === 'function' && !interaction.deferred) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  const acceptanceDmMatch = interaction.customId.match(/^mgmt:uf:modal:accept_dm:([a-f0-9]{32})$/);
  if (acceptanceDmMatch) {
    const message = interaction.fields.getTextInputValue('message').trim();
    if (message.length > 1000) return interaction.reply({ content: 'Acceptance messages cannot exceed 1,000 characters.', ephemeral: true });
    const changed = ctx.db.prepare(`
      UPDATE universal_forms SET acceptance_message = ?, updated_at = ?
      WHERE form_id = ? AND guild_id = ? AND deleted_at IS NULL
    `).run(message, new Date().toISOString(), acceptanceDmMatch[1], interaction.guildId).changes;
    if (!changed) return interaction.reply({ content: 'This form no longer exists.', ephemeral: true });
    return interaction.reply({ ...formDetailsPayload(ctx.db, acceptanceDmMatch[1], message ? 'Acceptance DM saved.' : 'Acceptance DM cleared; the default message will be used.'), ephemeral: true });
  }
  const testingMatch = interaction.customId.match(/^mgmt:uf:modal:testing:([a-f0-9]{32})$/);
  if (testingMatch) {
    const formId = testingMatch[1];
    const form = ctx.db.prepare('SELECT * FROM universal_forms WHERE form_id = ? AND guild_id = ? AND workflow_type = ? AND deleted_at IS NULL')
      .get(formId, interaction.guildId, 'testing');
    if (!form) return interaction.reply({ content: 'This Testing form is no longer available.', ephemeral: true });
    const passing = Number(interaction.fields.getTextInputValue('passing').trim());
    const channelId = interaction.fields.getTextInputValue('channel').trim();
    const roleIds = interaction.fields.getTextInputValue('roles').split(/[\s,]+/).map((id) => id.trim()).filter(Boolean);
    const passRoleId = interaction.fields.getTextInputValue('pass-role').trim();
    const retryCooldownMinutes = Number(interaction.fields.getTextInputValue('cooldown').trim());
    if (!Number.isSafeInteger(passing) || passing < 1 || passing > 25) {
      return interaction.reply({ content: 'Passing score must be a whole number from 1 to 25.', ephemeral: true });
    }
    if (!Number.isSafeInteger(retryCooldownMinutes) || retryCooldownMinutes < 0 || retryCooldownMinutes > 10080) {
      return interaction.reply({ content: 'Failed-attempt cooldown must be a whole number from 0 to 10,080 minutes. Use 0 to disable it.', ephemeral: true });
    }
    if (!/^\d{17,20}$/.test(channelId)) return interaction.reply({ content: 'Enter a valid review channel ID.', ephemeral: true });
    if (roleIds.some((roleId) => !/^\d{17,20}$/.test(roleId))) return interaction.reply({ content: 'Every reviewer role must be a valid Discord role ID.', ephemeral: true });
    if (passRoleId && !/^\d{17,20}$/.test(passRoleId)) return interaction.reply({ content: 'The pass role must be a valid Discord role ID.', ephemeral: true });
    const save = ctx.db.transaction(() => {
      const now = new Date().toISOString();
      ctx.db.prepare(`
        UPDATE universal_forms SET destination_channel_id = ?, review_role_ids_json = ?, grant_role_id = ?, passing_score = ?, retry_cooldown_minutes = ?, updated_at = ?
        WHERE form_id = ? AND guild_id = ? AND workflow_type = 'testing' AND deleted_at IS NULL
      `).run(channelId, JSON.stringify([...new Set(roleIds)]), passRoleId || null, passing, retryCooldownMinutes, now, formId, interaction.guildId);
    });
    save();
    return interaction.reply({ ...formDetailsPayload(ctx.db, formId, 'Easy Testing setup saved.'), ephemeral: true });
  }
  const testingQuestionMatch = interaction.customId.match(/^mgmt:uf:modal:testing_question:([a-f0-9]{32}):(new|[a-f0-9]{32})$/);
  if (testingQuestionMatch) {
    const [, formId, questionId] = testingQuestionMatch;
    const form = ctx.db.prepare(`
      SELECT form_id FROM universal_forms
      WHERE form_id = ? AND guild_id = ? AND workflow_type = 'testing' AND deleted_at IS NULL
    `).get(formId, interaction.guildId);
    if (!form) return interaction.reply({ content: 'This Testing form is no longer available.', ephemeral: true });
    const rawContent = String(interaction.fields.getTextInputValue('content') ?? '').replace(/\r\n/g, '\n');
    const contentBreak = rawContent.indexOf('\n');
    const title = (contentBreak < 0 ? rawContent : rawContent.slice(0, contentBreak)).trim();
    const description = contentBreak < 0 ? '' : rawContent.slice(contentBreak + 1).trimEnd();
    const answersText = interaction.fields.getTextInputValue('answers').trim();
    const answerLines = answersText.split('\n').map((line) => line.trim()).filter(Boolean);
    const correctMatch = answerLines.pop()?.match(/^correct\s*=\s*([A-D])$/i);
    const correctLetter = correctMatch?.[1]?.toUpperCase() ?? '';
    const correct = ['A', 'B', 'C', 'D'].indexOf(correctLetter);
    const currentQuestion = questionId === 'new'
      ? null
      : ctx.db.prepare('SELECT * FROM universal_form_questions WHERE form_id = ? AND question_id = ?').get(formId, questionId);
    if (questionId !== 'new' && !currentQuestion) {
      return interaction.reply({ content: 'This test question is no longer available.', ephemeral: true });
    }
    const questionNumber = currentQuestion
      ? currentQuestion.position + 1
      : ctx.db.prepare('SELECT COUNT(*) AS count FROM universal_form_questions WHERE form_id = ?').get(formId).count + 1;
    const cleanTitle = title || `Question ${questionNumber}`;
    if (cleanTitle.length > 45) return interaction.reply({ content: 'Question titles can contain at most 45 characters.', ephemeral: true });
    if (description.length > 1000) return interaction.reply({ content: 'Question descriptions can contain at most 1,000 characters.', ephemeral: true });
    if (![0, 1, 2, 3].includes(correct)) return interaction.reply({ content: 'Add a final `correct=A`, `correct=B`, `correct=C`, or `correct=D` line.', ephemeral: true });
    if (answerLines.length !== 4) return interaction.reply({ content: 'Add exactly four answer lines followed by `correct=A`, `correct=B`, `correct=C`, or `correct=D`.', ephemeral: true });
    const options = [];
    const letters = ['A', 'B', 'C', 'D'];
    for (const [index, line] of answerLines.entries()) {
      const parts = line.split('|').map((part) => part.trim());
      const [letter, emoji, style] = parts;
      if (parts.length !== 3
        || letter?.toUpperCase() !== letters[index]
        || !['primary', 'secondary', 'success', 'danger'].includes((style || '').toLowerCase())) {
        return interaction.reply({ content: 'Use four lines in A, B, C, D order. Each line must be `letter|emoji|color`, where color is primary, secondary, success, or danger.', ephemeral: true });
      }
      options.push({
        label: letters[index],
        emoji: emoji || '',
        style: style.toLowerCase(),
        letter: letters[index],
        buttonChoice: true,
        allowChange: true,
        allowMultiple: false,
      });
    }
    const imageInfo = String(interaction.fields.getTextInputValue('image-info') ?? '').replace(/\r\n/g, '\n').split('\n');
    const imageUrl = (imageInfo.shift() ?? '').trim();
    const sideText = imageInfo.join('\n').trim();
    const imagePosition = interaction.fields.getTextInputValue('position').trim().toLowerCase();
    const dividerValue = interaction.fields.getTextInputValue('dividers').trim().toLowerCase();
    const layout = dividerValue && dividerValue !== 'none'
      ? [...new Set(dividerValue.split(/[\s,]+/).filter(Boolean))]
      : [];
    if (layout.some((divider) => !['title', 'image', 'description'].includes(divider))) {
      return interaction.reply({ content: 'Dividers must be title, image, and/or description, separated by commas. Leave blank or enter none to disable all dividers.', ephemeral: true });
    }
    if (sideText.length > 1000) return interaction.reply({ content: 'Image supporting text can contain at most 1,000 characters.', ephemeral: true });
    if (imageUrl.length > 500) return interaction.reply({ content: 'Question image URLs must be no longer than 500 characters.', ephemeral: true });
    if (imageUrl) {
      try {
        const url = new URL(imageUrl);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error('invalid URL');
      } catch {
        return interaction.reply({ content: 'Enter a valid HTTPS image URL on the first image line, or leave it blank to remove the image.', ephemeral: true });
      }
    }
    if (!['disabled', 'title', 'description', 'right'].includes(imagePosition)) {
      return interaction.reply({ content: 'Choose a valid image section placement.', ephemeral: true });
    }
    const rawOptions = [
      `settings:change=no,multiple=no,title_divider=${layout.includes('title') ? 'yes' : 'no'},description_divider=${layout.includes('description') ? 'yes' : 'no'}`,
      ...options.map((option, index) => `${letters[index]}|${option.label}|${option.emoji}|${option.style}`),
    ].join('\n');
    const save = ctx.db.transaction(() => {
      const result = addOrUpdateQuestion(ctx.db, formId, questionId === 'new' ? null : questionId, {
        label: cleanTitle,
        answerType: 'choice',
        required: true,
        options: rawOptions,
        correctOption: correct,
      });
      if (result.error) return result;
      ctx.db.prepare(`
        UPDATE universal_form_questions SET description_text = ?, image_url = ?, image_position = ?,
          image_section_enabled = ?, image_section_text = ?, divider_after_image = ?,
          divider_after_title = ?, divider_after_description = ?
        WHERE form_id = ? AND question_id = ?
      `).run(
        description,
        imageUrl,
        imagePosition === 'disabled' ? 'right' : imagePosition,
        Number(imagePosition !== 'disabled'),
        sideText,
        Number(layout.includes('image')),
        Number(layout.includes('title')),
        Number(layout.includes('description')),
        formId,
        result.questionId,
      );
      return result;
    });
    const result = save();
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.reply({ ...formDetailsPayload(ctx.db, formId, 'Testing question, answer key, image, and layout saved.'), ephemeral: true });
  }

  const testingImageMatch = interaction.customId.match(/^mgmt:uf:modal:testing_image:([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (testingImageMatch) {
    const [, formId, questionId] = testingImageMatch;
    const imageUrl = interaction.fields.getTextInputValue('image').trim();
    const sideText = interaction.fields.getTextInputValue('side-text').trim();
    const layout = interaction.fields.getCheckboxGroup('layout');
    const imagePosition = interaction.fields.getRadioGroup('position', true);
    if (imageUrl.length > 500) return interaction.reply({ content: 'Question image URLs must be no longer than 500 characters.', ephemeral: true });
    if (sideText.length > 1000) return interaction.reply({ content: 'Optional image text must be no longer than 1,000 characters.', ephemeral: true });
    if (imageUrl) {
      try {
        const url = new URL(imageUrl);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error('invalid URL');
      } catch {
        return interaction.reply({ content: 'Enter a valid HTTPS image URL, or leave it blank to remove the image.', ephemeral: true });
      }
    }
    if (!['title', 'description', 'right'].includes(imagePosition)) {
      return interaction.reply({ content: 'Choose a valid question image placement.', ephemeral: true });
    }
    const changed = ctx.db.prepare(`
      UPDATE universal_form_questions SET image_url = ?, image_position = ?, image_section_text = ?,
        image_section_enabled = ?, divider_after_title = ?, divider_after_image = ?, divider_after_description = ?
      WHERE form_id = ? AND question_id = ?
        AND EXISTS (SELECT 1 FROM universal_forms WHERE form_id = ? AND guild_id = ? AND workflow_type = 'testing' AND deleted_at IS NULL)
    `).run(
      imageUrl,
      imagePosition,
      sideText,
      Number(layout.includes('image_section')),
      Number(layout.includes('title')),
      Number(layout.includes('image')),
      Number(layout.includes('description')),
      formId,
      questionId,
      formId,
      interaction.guildId,
    ).changes;
    if (!changed) return interaction.reply({ content: 'This test question is no longer available.', ephemeral: true });
    return interaction.reply({ ...formDetailsPayload(ctx.db, formId, imageUrl ? 'Question image saved.' : 'Question image removed.'), ephemeral: true });
  }

  const abcdModalMatch = interaction.customId.match(/^mgmt:uf:modal:abcd:([a-f0-9]{32}):(new|[a-f0-9]{32})$/);
  if (abcdModalMatch) {
    const [, formId, questionId] = abcdModalMatch;
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const settingsText = interaction.fields.getTextInputValue('settings').trim();
    const requiredText = interaction.fields.getTextInputValue('required').trim().toLowerCase();
    const buttonLines = interaction.fields.getTextInputValue('buttons').split('\n').map((line) => line.trim()).filter(Boolean);
    if (!title || title.length > 45) return interaction.reply({ content: 'Enter a question title of 1–45 characters.', ephemeral: true });
    if (!['yes', 'no'].includes(requiredText)) return interaction.reply({ content: 'Required must be yes or no.', ephemeral: true });
    if (buttonLines.length !== 4) return interaction.reply({ content: 'Add exactly four lines: A|label|emoji|style.', ephemeral: true });
    const settings = Object.fromEntries(settingsText.split(',').map((entry) => {
      const [key, value] = entry.split('=').map((part) => part?.trim());
      return [key, value?.toLowerCase()];
    }).filter(([key]) => Boolean(key)));
    const normalizedSettings = [
      `change=${settings.change === 'no' ? 'no' : 'yes'}`,
      `multiple=${settings.multiple === 'yes' ? 'yes' : 'no'}`,
      `description=${description}`,
      `title_divider=${settings.title_divider === 'yes' ? 'yes' : 'no'}`,
      `description_divider=${settings.description_divider === 'yes' ? 'yes' : 'no'}`,
      `options_divider=${settings.options_divider === 'yes' ? 'yes' : 'no'}`,
    ].join(',');
    const options = ['settings:' + normalizedSettings, ...buttonLines.map((line) => {
      const [letter, label, emoji = '', style = 'primary'] = line.split('|').map((part) => part.trim());
      return `${letter || 'A'}|${label || letter}|${emoji}|${style}`;
    })].join('\n');
    const result = addOrUpdateQuestion(ctx.db, formId, questionId === 'new' ? null : questionId, {
      label: title,
      answerType: 'choice',
      required: requiredText === 'yes',
      options,
      correctOption: null,
    });
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.reply({ ...formDetailsPayload(ctx.db, formId, 'A/B/C/D reply panel saved.'), ephemeral: true });
  }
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
      const payload = { ...formDetailsPayload(ctx.db, formId,
        createMatch[1] === 'role_grant'
          ? 'Review & Grant Role form created. Set its approval role and review channel before enabling it.'
          : createMatch[1] === 'testing'
            ? 'Testing form created. Use Easy Testing Setup to add the pass score and questions.'
            : 'Regular form created. Add questions before enabling or linking it.'), flags: MessageFlags.Ephemeral };
      return interaction.deferred ? interaction.editReply(payload) : interaction.reply(payload);
    } catch (error) {
      const payload = { content: error.message, flags: MessageFlags.Ephemeral };
      return interaction.deferred ? interaction.editReply(payload) : interaction.reply(payload);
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
  const questionMatch = interaction.customId.match(/^mgmt:uf:(testing_edit|editq|move|deleteq):([a-f0-9]{32}):([a-f0-9]{32})(?::(up|down))?$/);
  if (questionMatch) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const [, action, formId, questionId, direction] = questionMatch;
    const form = ctx.db.prepare(`
      SELECT * FROM universal_forms
      WHERE form_id = ? AND guild_id = ? AND deleted_at IS NULL
    `).get(formId, interaction.guildId);
    if (!form) return interaction.reply({ content: 'This form is no longer available.', ephemeral: true });
    const question = ctx.db.prepare(`
      SELECT * FROM universal_form_questions
      WHERE form_id = ? AND question_id = ?
    `).get(formId, questionId);
    if (!question) return interaction.reply({ content: 'This question no longer exists.', ephemeral: true });
    if (action === 'testing_edit' && form.workflow_type !== 'testing') {
      return interaction.reply({ content: 'This is not an auto-graded test question.', ephemeral: true });
    }
    if (action === 'testing_edit' || action === 'editq') {
      const parsedQuestion = { ...question, options: JSON.parse(question.options_json) };
      if (form?.workflow_type === 'testing') {
        return interaction.showModal(testingQuestionModal(formId, parsedQuestion));
      }
      return interaction.showModal(
        parsedQuestion.answer_type === 'choice' && parsedQuestion.options.some((option) => option?.buttonChoice)
          ? abcdQuestionModal(formId, parsedQuestion)
          : questionModal(formId, parsedQuestion),
      );
    }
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
  handleButtonChoiceAnswer,
  handleTestingAnswer,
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
