const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  CheckboxGroupBuilder,
  EmbedBuilder,
  ContainerBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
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
const { getConfigValue, makeEmbed, validId } = require('../utils/discord');
const { getPanelEditorConfig, renderPanelEmbed } = require('./panelEditor');

const draftLifetimeMs = 30 * 60_000;

function makeId() {
  return randomUUID().replaceAll('-', '');
}

function displayPanelTitle(panel) {
  return panel.title.trim() || 'Untitled Testing Panel';
}

function displayQuestionTitle(question, index) {
  return question.title.trim() || `Question ${index + 1}`;
}

function checkboxGroup(label, customId, options, selectedValues, minValues = 0, maxValues = options.length) {
  return new LabelBuilder()
    .setLabel(label)
    .setCheckboxGroupComponent(new CheckboxGroupBuilder()
      .setCustomId(customId)
      .setOptions(options.map(([value, optionLabel]) => ({
        value,
        label: optionLabel,
        default: selectedValues.includes(value),
      })))
      .setMinValues(minValues)
      .setMaxValues(maxValues));
}

function imageUrl(value, label) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} must be a valid HTTPS image URL.`);
  }
  if (raw.length > 500 || parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error(`${label} must be a valid HTTPS image URL no longer than 500 characters.`);
  }
  return raw;
}

function panelRows(db, guildId) {
  return db.prepare(`
    SELECT p.*, (SELECT COUNT(*) FROM testing_panel_questions q WHERE q.panel_id = p.panel_id) AS question_count
    FROM testing_panels p WHERE p.guild_id = ? AND p.deleted_at IS NULL ORDER BY p.updated_at DESC
  `).all(guildId);
}

function questionRows(db, panelId) {
  return db.prepare('SELECT * FROM testing_panel_questions WHERE panel_id = ? ORDER BY position')
    .all(panelId).map((question) => ({ ...question, answers: JSON.parse(question.answers_json) }));
}

function createTestingPanel(db, guildId, actorId, payload) {
  const title = String(payload.title ?? '').trim();
  const description = String(payload.description ?? '').trim();
  const passingScore = Number(payload.passingScore ?? 1);
  if (title.length > 256) throw new Error('Test titles cannot exceed 256 characters.');
  if (description.length > 1000) throw new Error('Test descriptions cannot exceed 1,000 characters.');
  if (!Number.isSafeInteger(passingScore) || passingScore < 1 || passingScore > 25) {
    throw new Error('Passing scores must be a whole number from 1 to 25.');
  }
  const channelId = String(payload.resultsChannelId ?? '').trim() || null;
  const roleId = String(payload.passRoleId ?? '').trim() || null;
  if (channelId && !validId(channelId)) throw new Error('Enter a valid results channel ID.');
  if (roleId && !validId(roleId)) throw new Error('Enter a valid pass-role ID.');
  const panelId = makeId();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO testing_panels
      (panel_id, guild_id, title, description, title_divider, description_divider, passing_score,
       results_channel_id, pass_role_id, confirmation_message, enabled, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).run(panelId, guildId, title, description, Number(Boolean(payload.titleDivider)),
    Number(Boolean(payload.descriptionDivider)), passingScore, channelId, roleId,
    String(payload.confirmationMessage ?? '').trim().slice(0, 1000), actorId, now, now);
  return panelId;
}

function configureTestingPanel(db, panelId, guildId, payload) {
  const title = String(payload.title ?? '').trim();
  const description = String(payload.description ?? '').trim();
  const passingScore = Number(payload.passingScore ?? 1);
  const channelId = String(payload.resultsChannelId ?? '').trim() || null;
  const roleId = String(payload.passRoleId ?? '').trim() || null;
  if (title.length > 256) return { error: 'Test titles cannot exceed 256 characters.' };
  if (description.length > 1000) return { error: 'Test descriptions cannot exceed 1,000 characters.' };
  if (!Number.isSafeInteger(passingScore) || passingScore < 1 || passingScore > 25) {
    return { error: 'Passing scores must be a whole number from 1 to 25.' };
  }
  if (channelId && !validId(channelId)) return { error: 'Enter a valid results channel ID.' };
  if (roleId && !validId(roleId)) return { error: 'Enter a valid pass-role ID.' };
  const changed = db.prepare(`
    UPDATE testing_panels SET title = ?, description = ?, passing_score = ?, results_channel_id = ?,
      pass_role_id = ?, confirmation_message = ?, updated_at = ?
    WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL
  `).run(title, description, passingScore, channelId, roleId,
    String(payload.confirmationMessage ?? '').trim().slice(0, 1000),
    new Date().toISOString(), panelId, guildId).changes;
  return changed ? { ok: true } : { error: 'This Testing Panel no longer exists.' };
}

function configureTestingPanelPresentation(db, panelId, guildId, payload) {
  let titleImageUrl;
  let descriptionImageUrl;
  try {
    titleImageUrl = imageUrl(payload.titleImageUrl, 'Title image');
    descriptionImageUrl = imageUrl(payload.descriptionImageUrl, 'Description image');
  } catch (error) {
    return { error: error.message };
  }
  const passMessage = String(payload.passMessage ?? '').trim();
  const failMessage = String(payload.failMessage ?? '').trim();
  if (passMessage.length > 1000 || failMessage.length > 1000) {
    return { error: 'Pass and fail messages cannot exceed 1,000 characters.' };
  }
  const changed = db.prepare(`
    UPDATE testing_panels SET title_image_url = ?, description_image_url = ?,
      title_divider = ?, description_divider = ?, pass_message = ?, fail_message = ?, updated_at = ?
    WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL
  `).run(titleImageUrl, descriptionImageUrl, Number(Boolean(payload.titleDivider)),
    Number(Boolean(payload.descriptionDivider)), passMessage, failMessage,
    new Date().toISOString(), panelId, guildId).changes;
  return changed ? { ok: true } : { error: 'This Testing Panel no longer exists.' };
}

function addOrUpdateTestingQuestion(db, panelId, questionId, payload) {
  const panel = db.prepare('SELECT panel_id FROM testing_panels WHERE panel_id = ? AND deleted_at IS NULL').get(panelId);
  if (!panel) return { error: 'This Testing Panel no longer exists.' };
  const title = String(payload.title ?? '').trim();
  const description = String(payload.description ?? '').trim();
  const answers = payload.answers;
  const correctAnswer = Number(payload.correctAnswer);
  if (title.length > 45) return { error: 'Question titles cannot exceed 45 characters.' };
  if (description.length > 1000) return { error: 'Question descriptions cannot exceed 1,000 characters.' };
  if (!Array.isArray(answers) || answers.length !== 4
    || answers.some((answer) => !answer || typeof answer.label !== 'string'
      || !answer.label.trim() || answer.label.length > 100)) {
    return { error: 'A Testing question needs exactly four answer labels.' };
  }
  if (!Number.isSafeInteger(correctAnswer) || correctAnswer < 0 || correctAnswer > 3) {
    return { error: 'Select a correct answer from A, B, C, or D.' };
  }
  const now = new Date().toISOString();
  if (questionId) {
    const changed = db.prepare(`
      UPDATE testing_panel_questions SET title = ?, description = ?, divider_after_title = ?,
        divider_after_description = ?, answers_json = ?, correct_answer = ?, updated_at = ?
      WHERE question_id = ? AND panel_id = ?
    `).run(title, description, Number(Boolean(payload.dividerAfterTitle)),
      Number(Boolean(payload.dividerAfterDescription)), JSON.stringify(answers), correctAnswer,
      now, questionId, panelId).changes;
    return changed ? { questionId } : { error: 'This question no longer exists.' };
  }
  const count = db.prepare('SELECT COUNT(*) AS count FROM testing_panel_questions WHERE panel_id = ?').get(panelId).count;
  if (count >= 25) return { error: 'A Testing Panel can contain at most 25 questions.' };
  const id = makeId();
  db.prepare(`
    INSERT INTO testing_panel_questions
      (question_id, panel_id, position, title, description, divider_after_title,
       divider_after_description, answers_json, correct_answer, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, panelId, count, title, description, Number(Boolean(payload.dividerAfterTitle)),
    Number(Boolean(payload.dividerAfterDescription)), JSON.stringify(answers), correctAnswer, now, now);
  return { questionId: id };
}

function configureTestingQuestionImage(db, panelId, questionId, imageValue) {
  let url;
  try {
    url = imageUrl(imageValue, 'Question image');
  } catch (error) {
    return { error: error.message };
  }
  const changed = db.prepare(`
    UPDATE testing_panel_questions SET image_url = ?, updated_at = ?
    WHERE panel_id = ? AND question_id = ?
      AND EXISTS (SELECT 1 FROM testing_panels WHERE panel_id = ? AND deleted_at IS NULL)
  `).run(url, new Date().toISOString(), panelId, questionId, panelId).changes;
  return changed ? { ok: true } : { error: 'This question no longer exists.' };
}

function deleteTestingQuestion(db, panelId, questionId) {
  return db.transaction(() => {
    const removed = db.prepare('DELETE FROM testing_panel_questions WHERE panel_id = ? AND question_id = ?')
      .run(panelId, questionId).changes;
    if (!removed) return false;
    const rows = questionRows(db, panelId);
    db.prepare('UPDATE testing_panel_questions SET position = position + 100 WHERE panel_id = ?').run(panelId);
    const update = db.prepare('UPDATE testing_panel_questions SET position = ? WHERE question_id = ?');
    rows.forEach((question, index) => update.run(index, question.question_id));
    return true;
  })();
}

function setTestingPanelEnabled(db, panelId, guildId, enabled) {
  const panel = db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL')
    .get(panelId, guildId);
  if (!panel) return { error: 'This Testing Panel no longer exists.' };
  if (enabled) {
    if (!validId(panel.results_channel_id)) return { error: 'Configure a valid results channel before enabling.' };
    const questions = questionRows(db, panelId);
    if (!questions.length) return { error: 'Add at least one question before enabling.' };
    if (panel.passing_score > questions.length) {
      return { error: `Passing score cannot exceed the ${questions.length} configured question${questions.length === 1 ? '' : 's'}.` };
    }
    if (questions.some((question) => question.answers.length !== 4
      || question.answers.some((answer) => !answer.label)
      || !Number.isSafeInteger(question.correct_answer)
      || question.correct_answer < 0 || question.correct_answer > 3)) {
      return { error: 'Every question needs exactly four answers and a valid correct answer.' };
    }
  }
  const changed = db.prepare(`
    UPDATE testing_panels SET enabled = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL
  `).run(Number(Boolean(enabled)), new Date().toISOString(), panelId, guildId).changes;
  return changed ? { enabled: Boolean(enabled) } : { error: 'This Testing Panel no longer exists.' };
}

function testingPanelDashboardPayload(db, guildId) {
  const panels = panelRows(db, guildId);
  const description = panels.length
    ? panels.map((panel) => `${panel.enabled ? '🟢' : '⚪'} **${displayPanelTitle(panel)}** • ID \`${panel.panel_id}\` • ${panel.question_count} questions`).join('\n')
    : 'No Testing Panels yet. Create one to configure a dedicated A/B/C/D test.';
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mgmt:testing:create').setLabel('Create Testing Panel').setEmoji('🧪').setStyle(ButtonStyle.Success),
  )];
  if (panels.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId('mgmt:testing:select')
      .setPlaceholder('Choose a Testing Panel')
      .addOptions(panels.slice(0, 25).map((panel) => ({
        label: displayPanelTitle(panel).slice(0, 100),
        value: panel.panel_id,
        description: `${panel.enabled ? 'Enabled' : 'Disabled'} • ${panel.question_count} questions`.slice(0, 100),
      })))));
  }
  return { embeds: [makeEmbed(config.EMBED_COLORS.management, '🧪 GV GR • TESTING PANEL BUILDER', description)], components };
}

function testingPanelDetailsPayload(db, panelId, notice = '') {
  const panel = db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND deleted_at IS NULL').get(panelId);
  if (!panel) return null;
  const questions = questionRows(db, panelId);
  const links = db.prepare('SELECT component_id FROM testing_panel_button_links WHERE panel_id = ?').all(panelId);
  const embed = makeEmbed(config.EMBED_COLORS.info, `🧪 ${displayPanelTitle(panel)}`,
    `${notice ? `${notice}\n\n` : ''}${panel.description || 'No description set.'}\n\n**Auto-grading:** On • Every question requires an answer\n**Panel ID:** \`${panel.panel_id}\`\n**Status:** ${panel.enabled ? 'Enabled' : 'Disabled'}\n**Passing score:** ${panel.passing_score}/${questions.length}\n**Results channel:** ${panel.results_channel_id ? `<#${panel.results_channel_id}>` : 'Not configured'}\n**Pass role:** ${panel.pass_role_id ? `<@&${panel.pass_role_id}>` : 'None'}\n**Linked buttons:** ${links.length ? links.map((link) => `\`${link.component_id}\``).join(', ') : 'None'}\n\n${questions.length ? questions.map((question, index) => `${index + 1}. **${displayQuestionTitle(question, index)}** • Correct ${String.fromCharCode(65 + question.correct_answer)}`).join('\n') : 'No questions yet.'}`);
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:testing:add:${panelId}`).setLabel('Add Question').setEmoji('➕').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`mgmt:testing:settings:${panelId}`).setLabel('Test Settings').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:testing:presentation:${panelId}`).setLabel('Presentation & Messages').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:testing:link:${panelId}`).setLabel('Link Button').setStyle(ButtonStyle.Primary),
  ), new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:testing:preview:${panelId}`).setLabel('Preview Test').setEmoji('👁️').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`mgmt:testing:${panel.enabled ? 'disable' : 'enable'}:${panelId}`).setLabel(panel.enabled ? 'Disable' : 'Enable').setStyle(panel.enabled ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder().setCustomId('mgmt:testing:dashboard').setLabel('All Testing Panels').setStyle(ButtonStyle.Secondary),
  )];
  if (questions.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`mgmt:testing:question:${panelId}`)
      .setPlaceholder('Select a question to edit or remove')
      .addOptions(questions.map((question, index) => ({
        label: `${index + 1}. ${displayQuestionTitle(question, index)}`.slice(0, 100),
        value: question.question_id,
      })))));
  }
  return { embeds: [embed], components };
}

function testingPanelCreateModal() {
  return new ModalBuilder().setCustomId('mgmt:testing:modal:create').setTitle('Create Testing Panel')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Test title (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)),
      checkboxGroup('Show dividers', 'dividers', [['title', 'Below title'], ['description', 'Below description']], ['title', 'description']),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('passing').setLabel('Passing score').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue('1')),
    );
}

function testingPanelSettingsModal(panel) {
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:settings:${panel.panel_id}`).setTitle('Testing Panel Settings')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Test title (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256).setValue(panel.title)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setValue(panel.description)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('passing').setLabel('Passing score').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue(String(panel.passing_score))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel').setLabel('Results channel ID').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20).setValue(panel.results_channel_id ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pass-role').setLabel('Pass role ID (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20).setValue(panel.pass_role_id ?? '')),
    );
}

function testingPanelPresentationModal(panel) {
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:presentation:${panel.panel_id}`).setTitle('Presentation & Messages')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title-image')
        .setLabel('Title image URL (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500)
        .setValue(panel.title_image_url ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description-image')
        .setLabel('Description image URL (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500)
        .setValue(panel.description_image_url ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pass-message')
        .setLabel('Message shown when they pass (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
        .setValue(panel.pass_message || panel.confirmation_message || '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('fail-message')
        .setLabel('Message shown when they fail (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
        .setValue(panel.fail_message ?? '')),
      checkboxGroup('Show dividers', 'dividers', [['title', 'Below title'], ['description', 'Below description']],
        [panel.title_divider ? 'title' : null, panel.description_divider ? 'description' : null].filter(Boolean)),
    );
}

function testingQuestionModal(panelId, question = null) {
  const answers = question?.answers ?? [];
  const title = new TextInputBuilder().setCustomId('title').setLabel('Question title (optional)')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(45)
    .setPlaceholder('Leave blank to use Question 1, Question 2, etc.');
  if (question?.title) title.setValue(question.title);
  const description = new TextInputBuilder().setCustomId('description').setLabel('Description (optional)')
    .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
    .setPlaceholder('Add a hint or context for the question.');
  if (question?.description) description.setValue(question.description);
  const answerInput = new TextInputBuilder().setCustomId('answers')
    .setLabel('Required A/B/C/D answer labels')
    .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
    .setPlaceholder('A|Stop sign||primary\nB|Yield sign||secondary\nC|No entry||success\nD|Speed limit||danger');
  if (answers.length) {
    answerInput.setValue(['A', 'B', 'C', 'D'].map((letter, index) =>
      `${letter}|${answers[index]?.label ?? ''}|${answers[index]?.emoji ?? ''}|${answers[index]?.style ?? ['primary', 'secondary', 'success', 'danger'][index]}`).join('\n'));
  }
  const correctAnswerOptions = ['A', 'B', 'C', 'D'].map((letter, index) => {
    const option = new RadioGroupOptionBuilder().setLabel(`Answer ${letter}`).setValue(letter);
    if (question?.correct_answer === index) option.setDefault(true);
    return option;
  });
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:question:${panelId}:${question?.question_id ?? 'new'}`).setTitle(question ? 'Edit Testing Question' : 'Add Testing Question')
    .addLabelComponents(
      new LabelBuilder().setLabel('Question title (optional)').setTextInputComponent(title),
      new LabelBuilder().setLabel('Description (optional)').setTextInputComponent(description),
      new LabelBuilder().setLabel('Required A/B/C/D answer labels').setTextInputComponent(answerInput),
      new LabelBuilder().setLabel('Correct answer (required for auto-grade)').setRadioGroupComponent(
        new RadioGroupBuilder().setCustomId('correct').setRequired(true).setOptions(correctAnswerOptions),
      ),
      checkboxGroup('Show dividers', 'dividers', [['title', 'Below question title'], ['description', 'Below description']],
        [question?.divider_after_title ? 'title' : null, question?.divider_after_description ? 'description' : null].filter(Boolean)),
    );
}

function testingQuestionImageModal(panelId, question) {
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:image:${panelId}:${question.question_id}`).setTitle('Question Image')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId('image')
      .setLabel('Question image URL (optional)')
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(500)
      .setValue(question.image_url ?? '')));
}

function testingPanelLinkPickerPayload(db, guildId, panelId) {
  const options = [
    ['gv:vehicle:register', 'Vehicle: Register'],
    ['gv:vehicle:mine', 'Vehicle: My Vehicles'],
    ['gv:economy:wallet', 'Economy: Wallet'],
    ['gv:economy:games', 'Economy: Games'],
  ];
  const components = [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`mgmt:testing:link_select:${panelId}`)
    .setPlaceholder('Choose a known button')
    .addOptions(options.map(([value, label]) => ({ label, value })))),
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:testing:link_manual:${panelId}`).setLabel('Enter Component ID').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:testing:open:${panelId}`).setLabel('Back').setStyle(ButtonStyle.Secondary),
  )];
  return { embeds: [makeEmbed(config.EMBED_COLORS.management, '🔗 Link Testing Panel', 'Choose a known button or enter the exact custom ID of any published button. Link-style URL buttons do not have custom IDs and cannot be linked.')], components };
}

function testingPanelLinkManualModal(panelId) {
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:link:${panelId}`).setTitle('Link Testing Panel')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId('component')
      .setLabel('Exact Discord button custom ID')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(100)));
}

function linkTestingPanel(db, guildId, componentId, panelId, actorId) {
  if (!validId(guildId) || !componentId || componentId.length > 100) return { error: 'Enter a valid component ID.' };
  const panel = db.prepare('SELECT enabled FROM testing_panels WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL')
    .get(panelId, guildId);
  if (!panel) return { error: 'This Testing Panel no longer exists.' };
  if (!panel.enabled) return { error: 'Enable this Testing Panel before linking it.' };
  db.prepare(`
    INSERT INTO testing_panel_button_links (guild_id, component_id, panel_id, created_by, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, component_id) DO UPDATE SET panel_id = excluded.panel_id, created_by = excluded.created_by, created_at = excluded.created_at
  `).run(guildId, componentId, panelId, actorId, new Date().toISOString());
  return { componentId };
}

function testingQuestionPayload(panel, questions, draft) {
  const question = questions[draft.question_index];
  if (!question) return null;
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info);
  if (panel.title_image_url) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(panel.title_image_url),
    ));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent(`## 🧪 ${displayPanelTitle(panel)}`));
  if (panel.title_divider) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  if (panel.description) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(panel.description));
  }
  if (panel.description_divider) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  const thumbnailUrl = question.image_url;
  if (thumbnailUrl) {
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder()
        .setContent(`## ${displayQuestionTitle(question, draft.question_index)}`))
      .setThumbnailAccessory(new ThumbnailBuilder()
        .setURL(thumbnailUrl)
        .setDescription(`${displayQuestionTitle(question, draft.question_index)} image`)));
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent(`## ${displayQuestionTitle(question, draft.question_index)}`));
  }
  if (question.divider_after_title) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent(`**Question ${draft.question_index + 1} of ${questions.length}**`));
  if (question.description) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(question.description));
  }
  if (question.divider_after_description) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  if (panel.description_image_url) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(panel.description_image_url),
    ));
  }
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(SeparatorSpacingSize.Small));
  const buttons = question.answers.map((answer, index) => {
    const button = new ButtonBuilder()
      .setCustomId(`gv:testing_panel:answer:${draft.draft_id}:${question.question_id}:${index}`)
      .setLabel(String.fromCharCode(65 + index))
      .setStyle({ primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger }[answer.style] ?? ButtonStyle.Primary);
    if (answer.emoji) {
      try { button.setEmoji(answer.emoji); } catch {}
    }
    return button;
  });
  container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons));
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    ephemeral: true,
  };
}

function testingResultPayload(
  db,
  panel,
  userId,
  passed,
  score,
  total,
  retakeCustomId = `gv:testing_panel:retake:${panel.panel_id}`,
  publishCustomId = null,
) {
  const resultPanelKey = passed ? 'testing_pass_result' : 'testing_fail_result';
  const testName = String(panel.test_name ?? panel.title ?? panel.name ?? 'Knowledge Test').trim() || 'Knowledge Test';
  const resultEmbed = renderPanelEmbed(db, resultPanelKey, {
    test_name: testName,
    player: `<@${userId}>`,
    score,
    total,
    passing_score: panel.passing_score,
    score_percent: total > 0 ? Math.round((score / total) * 100) : 0,
    passing_percent: total > 0 ? Math.ceil((panel.passing_score / total) * 100) : 0,
    result: passed ? 'passed' : 'failed',
  });
  const settings = getPanelEditorConfig(db, resultPanelKey);
  const savedMessage = passed
    ? panel.pass_message || panel.confirmation_message
    : panel.fail_message;
  const container = new ContainerBuilder().setAccentColor(resultEmbed.data.color ?? config.EMBED_COLORS.info);
  const headerImage = resultEmbed.data.image?.url;
  if (headerImage && settings.headerImagePosition === 'top') {
    const image = new MediaGalleryItemBuilder().setURL(headerImage);
    if (settings.headerImageAltText) image.setDescription(settings.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
    if (settings.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small));
    }
  }
  if (resultEmbed.data.author?.name) {
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent(`*${resultEmbed.data.author.name}*`));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent(`## ${resultEmbed.data.title ?? (passed ? '🎉 Test Passed!' : '📝 Keep Practicing')}`));
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(SeparatorSpacingSize.Small));
  if (resultEmbed.data.description) {
    for (let offset = 0; offset < resultEmbed.data.description.length; offset += 4000) {
      container.addTextDisplayComponents(new TextDisplayBuilder()
        .setContent(resultEmbed.data.description.slice(offset, offset + 4000)));
    }
  }
  if (savedMessage) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(savedMessage.slice(0, 4000)));
  }
  for (const field of resultEmbed.data.fields ?? []) {
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent(`**${field.name}**\n${field.value}`));
  }
  if (resultEmbed.data.footer?.text) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${resultEmbed.data.footer.text}`));
  }
  if (headerImage && settings.headerImagePosition === 'bottom') {
    const image = new MediaGalleryItemBuilder().setURL(headerImage);
    if (settings.headerImageAltText) image.setDescription(settings.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
    if (settings.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small));
    }
  }
  const resultButtons = [];
  if (publishCustomId) {
    resultButtons.push(new ButtonBuilder()
      .setCustomId(publishCustomId)
      .setLabel('Publish Your Results')
      .setEmoji('📣')
      .setStyle(ButtonStyle.Success));
  }
  if (passed && retakeCustomId) {
    resultButtons.push(new ButtonBuilder()
      .setCustomId(retakeCustomId)
      .setLabel('Take Test Again')
      .setStyle(ButtonStyle.Primary));
    resultButtons.push(new ButtonBuilder()
      .setCustomId('gv:vehicle:mine')
      .setLabel('See Status')
      .setEmoji('🚘')
      .setStyle(ButtonStyle.Success));
  } else if (!passed && retakeCustomId) {
    resultButtons.push(new ButtonBuilder()
      .setCustomId(retakeCustomId)
      .setLabel('Take Test Again')
      .setStyle(ButtonStyle.Primary));
  }
  if (resultButtons.length) {
    if (settings.buttonDividerEnabled || retakeCustomId) {
      container.addSeparatorComponents(new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small));
    }
    container.addActionRowComponents(new ActionRowBuilder().addComponents(resultButtons));
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function testingResultSubmission(db, submissionId, userId, guildId) {
  const panel = db.prepare(`
  SELECT s.submission_id, s.guild_id, s.user_id, s.result_score, s.result_status,
    p.panel_id, p.title AS test_name, p.passing_score,
    p.pass_message, p.fail_message, p.confirmation_message,
      (SELECT COUNT(*) FROM testing_panel_questions q WHERE q.panel_id = p.panel_id) AS total
    FROM testing_panel_submissions s
    JOIN testing_panels p ON p.panel_id = s.panel_id
    WHERE s.submission_id = ? AND s.guild_id = ? AND s.user_id = ?
  `).get(submissionId, guildId, userId);
  if (panel) return { ...panel, source_type: 'testing_panel' };
  const form = db.prepare(`
    SELECT s.submission_id, s.guild_id, s.user_id, s.result_score, s.result_status,
      f.form_id AS panel_id, f.name AS test_name, f.passing_score,
      '' AS pass_message, '' AS fail_message, f.confirmation_message,
      (SELECT COUNT(*) FROM universal_form_questions q WHERE q.form_id = f.form_id) AS total
    FROM universal_form_submissions s
    JOIN universal_forms f ON f.form_id = s.form_id
    WHERE s.submission_id = ? AND s.guild_id = ? AND s.user_id = ?
  `).get(submissionId, guildId, userId);
  return form ? { ...form, source_type: 'universal_form' } : null;
}

async function handleTestingResultPublishButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:testing_result:publish:([a-f0-9]{32})$/);
  if (!match) return null;
  const [, submissionId] = match;
  const submission = testingResultSubmission(ctx.db, submissionId, interaction.user.id, interaction.guildId);
  if (!submission || !['passed', 'failed'].includes(submission.result_status)) {
    return interaction.reply({ content: 'This result is not available to publish from your account.', ephemeral: true });
  }
  const channelId = getConfigValue(ctx.db, 'VEHICLE_MEDIA_CHANNEL_ID');
  if (!validId(channelId)) {
    return interaction.reply({ content: 'Approved Vehicle Media is not configured. Ask staff to set it with `/staffconfig channel` first.', ephemeral: true });
  }
  let channel;
  try {
    channel = await interaction.client.channels.fetch(channelId);
  } catch (error) {
    console.error(`Could not fetch result publication channel ${channelId}:`, error.message);
    return interaction.reply({ content: 'I could not access the configured Approved Vehicle Media channel.', ephemeral: true });
  }
  if (!channel?.isTextBased() || !channel.send || channel.guildId !== interaction.guildId) {
    return interaction.reply({ content: 'The configured Approved Vehicle Media channel is unavailable in this server.', ephemeral: true });
  }
  const permissions = channel.permissionsFor(interaction.guild?.members?.me);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.reply({ content: 'The bot needs View Channel, Send Messages, and Embed Links in Approved Vehicle Media.', ephemeral: true });
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const previous = ctx.db.prepare(`
    SELECT status, attempt_count, last_attempt_at FROM testing_result_publications
    WHERE source_type = ? AND submission_id = ?
  `).get(submission.source_type, submissionId);
  if (previous?.status === 'published') {
    return interaction.reply({ content: 'You have already published this test result.', ephemeral: true });
  }
  if (previous?.status === 'publishing') {
    return interaction.reply({ content: 'This result is already being published. Please wait for it to finish.', ephemeral: true });
  }
  if (previous?.attempt_count >= 3) {
    return interaction.reply({ content: 'This result has reached its safe retry limit. Please contact staff if it still needs to be published.', ephemeral: true });
  }
  const recentAttempt = ctx.db.prepare(`
    SELECT last_attempt_at FROM testing_result_publications
    WHERE guild_id = ? AND user_id = ? ORDER BY last_attempt_at DESC LIMIT 1
  `).get(interaction.guildId, interaction.user.id);
  if (recentAttempt && now.getTime() - Date.parse(recentAttempt.last_attempt_at) < 15_000) {
    return interaction.reply({ content: 'Please wait a few seconds before publishing another test result.', ephemeral: true });
  }
  const claim = ctx.db.prepare(`
    INSERT INTO testing_result_publications
      (source_type, submission_id, guild_id, user_id, status, attempt_count, last_attempt_at)
    VALUES (?, ?, ?, ?, 'publishing', 1, ?)
    ON CONFLICT(source_type, submission_id) DO UPDATE SET
      status = 'publishing', attempt_count = attempt_count + 1, last_attempt_at = excluded.last_attempt_at
    WHERE status = 'failed' AND attempt_count < 3
      AND last_attempt_at <= ?
  `).run(submission.source_type, submissionId, interaction.guildId, interaction.user.id, nowIso,
    new Date(now.getTime() - 60_000).toISOString());
  if (!claim.changes) {
    return interaction.reply({ content: 'This result has reached its safe retry limit. Please contact staff if it still needs to be published.', ephemeral: true });
  }

  const passed = submission.result_status === 'passed';
  const score = submission.result_score;
  const total = submission.total;
  try {
    const payload = testingResultPayload(
      ctx.db,
      submission,
      interaction.user.id,
      passed,
      score,
      total,
      submission.source_type === 'testing_panel'
        ? `gv:testing_panel:retake:${submission.panel_id}`
        : `gv:form:open:${submission.panel_id}`,
      null,
    );
    const message = await channel.send({ ...payload, allowedMentions: { parse: [] } });
    ctx.db.prepare(`
      UPDATE testing_result_publications
      SET status = 'published', published_at = ?, channel_id = ?, message_id = ?
      WHERE source_type = ? AND submission_id = ? AND status = 'publishing'
    `).run(new Date().toISOString(), channel.id, message.id, submission.source_type, submissionId);
    return interaction.reply({ content: `Your test result was published to <#${channel.id}>.`, ephemeral: true });
  } catch (error) {
    ctx.db.prepare(`
      UPDATE testing_result_publications SET status = 'failed'
      WHERE source_type = ? AND submission_id = ? AND status = 'publishing'
    `).run(submission.source_type, submissionId);
    console.error(`Could not publish test result ${submissionId}:`, error.message);
    return interaction.reply({ content: 'I could not publish this result. Please try again later.', ephemeral: true });
  }
}

async function openTestingPanelById(interaction, ctx, panelId, { preview = false } = {}) {
  const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND guild_id = ? AND enabled = 1 AND deleted_at IS NULL')
    .get(panelId, interaction.guildId);
  const selectedPanel = panel ?? (preview
    ? ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL')
      .get(panelId, interaction.guildId)
    : null);
  if (!selectedPanel) return interaction.reply({ content: 'This Testing Panel is not currently enabled.', ephemeral: true });
  const questions = questionRows(ctx.db, panelId);
  if (!questions.length) return interaction.reply({ content: 'This Testing Panel has no questions.', ephemeral: true });
  const draftId = makeId();
  const now = new Date();
  ctx.db.prepare(`
    INSERT INTO testing_panel_drafts
      (draft_id, panel_id, guild_id, user_id, question_index, answers_json, questions_json, is_preview, expires_at, created_at)
    VALUES (?, ?, ?, ?, 0, '[]', ?, ?, ?, ?)
  `).run(draftId, panelId, interaction.guildId, interaction.user.id, JSON.stringify(questions),
    Number(preview),
    new Date(now.getTime() + draftLifetimeMs).toISOString(), now.toISOString());
  return interaction.reply(testingQuestionPayload(selectedPanel, questions, { draft_id: draftId, question_index: 0 }));
}

async function handleTestingPanelLinkedButton(interaction, ctx) {
  const link = ctx.db.prepare(`
    SELECT panel_id FROM testing_panel_button_links
    WHERE guild_id = ? AND component_id = ?
  `).get(interaction.guildId, interaction.customId);
  if (!link) return null;
  return openTestingPanelById(interaction, ctx, link.panel_id);
}

async function handleTestingPanelAnswer(interaction, ctx) {
  const retakeMatch = interaction.customId.match(/^gv:testing_panel:retake:([a-f0-9]{32})$/);
  if (retakeMatch) return openTestingPanelById(interaction, ctx, retakeMatch[1]);
  const match = interaction.customId.match(/^gv:testing_panel:answer:([a-f0-9]{32}):([a-f0-9]{32}):([0-3])$/);
  if (!match) return null;
  const [, draftId, questionId, rawAnswer] = match;
  const draft = ctx.db.prepare('SELECT * FROM testing_panel_drafts WHERE draft_id = ? AND user_id = ?').get(draftId, interaction.user.id);
  if (!draft || draft.guild_id !== interaction.guildId || draft.expires_at <= new Date().toISOString()) {
    return interaction.reply({ content: 'This Testing Panel session expired.', ephemeral: true });
  }
  const questions = JSON.parse(draft.questions_json);
  const question = questions.find((item) => item.question_id === questionId);
  if (!question || question.position !== draft.question_index) {
    return interaction.reply({ content: 'This answer is no longer available.', ephemeral: true });
  }
  const answerIndex = Number(rawAnswer);
  const answers = JSON.parse(draft.answers_json);
  answers.push({
    question_id: questionId,
    title: displayQuestionTitle(question, draft.question_index),
    value: question.answers[answerIndex].label,
    answer_index: answerIndex,
  });
  const nextIndex = draft.question_index + 1;
  if (nextIndex < questions.length) {
    ctx.db.prepare('UPDATE testing_panel_drafts SET question_index = ?, answers_json = ? WHERE draft_id = ?')
      .run(nextIndex, JSON.stringify(answers), draftId);
    const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ?').get(draft.panel_id);
    return interaction.update(testingQuestionPayload(panel, questions, { draft_id: draftId, question_index: nextIndex }));
  }
  const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND deleted_at IS NULL').get(draft.panel_id);
  if (!panel || (!draft.is_preview && !panel.enabled)) {
    ctx.db.prepare('DELETE FROM testing_panel_drafts WHERE draft_id = ?').run(draftId);
    return interaction.update({
      flags: MessageFlags.IsComponentsV2,
      embeds: [],
      components: [new ContainerBuilder().setAccentColor(config.EMBED_COLORS.warning)
        .addTextDisplayComponents(new TextDisplayBuilder()
          .setContent('## This Testing Panel is no longer available.'))],
    });
  }
  const score = answers.reduce((total, answer) => {
    const current = questions.find((item) => item.question_id === answer.question_id);
    return total + (answer.answer_index === current.correct_answer ? 1 : 0);
  }, 0);
  const passed = score >= panel.passing_score;
  if (draft.is_preview) {
    ctx.db.prepare('DELETE FROM testing_panel_drafts WHERE draft_id = ?').run(draftId);
    return interaction.update({
      flags: MessageFlags.IsComponentsV2,
      embeds: [],
      components: [new ContainerBuilder().setAccentColor(passed ? config.EMBED_COLORS.active : config.EMBED_COLORS.error)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `## Preview complete: ${passed ? 'PASS' : 'FAIL'}\n\nScore ${score}/${questions.length} • Passing score ${panel.passing_score}. No result was recorded and no role was granted.`,
        ))],
    });
  }
  if (typeof interaction.deferUpdate === 'function' && !interaction.deferred && !interaction.replied) {
    await interaction.deferUpdate();
  }
  const submissionId = makeId();
  const now = new Date().toISOString();
  ctx.db.transaction(() => {
    ctx.db.prepare(`
      INSERT INTO testing_panel_submissions
        (submission_id, draft_id, panel_id, guild_id, user_id, answers_json, result_score, result_status,
         results_channel_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(submissionId, draftId, panel.panel_id, draft.guild_id, draft.user_id, JSON.stringify(answers),
      score, passed ? 'passed' : 'failed', panel.results_channel_id, now, now);
    ctx.db.prepare('DELETE FROM testing_panel_drafts WHERE draft_id = ?').run(draftId);
  })();
  if (passed && panel.pass_role_id) {
    try {
      const role = await interaction.guild.roles.fetch(panel.pass_role_id);
      const member = await interaction.guild.members.fetch(interaction.user.id);
      const bot = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
      if (role && member && bot?.permissions?.has(PermissionFlagsBits.ManageRoles)
        && bot.roles.highest.comparePositionTo(role) > 0) {
        await member.roles.add(role, `Passed Testing Panel ${panel.panel_id}`);
      }
    } catch (error) {
      console.error(`Could not grant Testing Panel pass role ${panel.pass_role_id}:`, error.message);
    }
  }
  if (panel.results_channel_id) {
    try {
      const channel = await interaction.client.channels.fetch(panel.results_channel_id);
      if (channel?.isTextBased() && channel.send) {
        const answerText = answers.map((answer) => `• ${answer.title}: ${answer.value}`).join('\n');
        const message = await channel.send({
          embeds: [makeEmbed(passed ? config.EMBED_COLORS.active : config.EMBED_COLORS.error,
            `🧪 ${displayPanelTitle(panel)} • ${passed ? 'PASSED' : 'FAILED'}`,
            `**Participant:** <@${interaction.user.id}>\n**Score:** ${score}/${questions.length}\n**Passing score:** ${panel.passing_score}\n\n${answerText}`)],
          allowedMentions: { parse: [] },
        });
        ctx.db.prepare('UPDATE testing_panel_submissions SET review_message_id = ? WHERE submission_id = ?')
          .run(message.id, submissionId);
      }
    } catch (error) {
      console.error(`Could not deliver Testing Panel result ${submissionId}:`, error.message);
    }
  }
  const result = testingResultPayload(ctx.db, panel, interaction.user.id, passed, score, questions.length,
    undefined, `gv:testing_result:publish:${submissionId}`);
  return interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(result)
    : interaction.update(result);
}

async function handleTestingPanelButton(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:testing:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'mgmt:testing:dashboard') {
    return interaction.update(testingPanelDashboardPayload(ctx.db, interaction.guildId));
  }
  if (interaction.customId === 'mgmt:testing:create') {
    return interaction.showModal(testingPanelCreateModal());
  }
  const match = interaction.customId.match(/^mgmt:testing:(add|settings|presentation|link|link_manual|open|preview|enable|disable):([a-f0-9]{32})$/);
  if (!match) return null;
  const [, action, panelId] = match;
  const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL')
    .get(panelId, interaction.guildId);
  if (!panel) return interaction.reply({ content: 'This Testing Panel no longer exists.', ephemeral: true });
  if (action === 'add') return interaction.showModal(testingQuestionModal(panelId));
  if (action === 'settings') return interaction.showModal(testingPanelSettingsModal(panel));
  if (action === 'presentation') return interaction.showModal(testingPanelPresentationModal(panel));
  if (action === 'preview') return openTestingPanelById(interaction, ctx, panelId, { preview: true });
  if (action === 'link') return interaction.update(testingPanelLinkPickerPayload(ctx.db, interaction.guildId, panelId));
  if (action === 'link_manual') return interaction.showModal(testingPanelLinkManualModal(panelId));
  if (action === 'open') return interaction.update(testingPanelDetailsPayload(ctx.db, panelId));
  const result = setTestingPanelEnabled(ctx.db, panelId, interaction.guildId, action === 'enable');
  return interaction.update(testingPanelDetailsPayload(ctx.db, panelId, result.error ?? `Testing Panel ${result.enabled ? 'enabled' : 'disabled'}.`));
}

async function handleTestingPanelSelect(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:testing:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'mgmt:testing:select') {
    return interaction.update(testingPanelDetailsPayload(ctx.db, interaction.values[0]));
  }
  const linkMatch = interaction.customId.match(/^mgmt:testing:link_select:([a-f0-9]{32})$/);
  if (linkMatch) {
    const result = linkTestingPanel(ctx.db, interaction.guildId, interaction.values[0], linkMatch[1], interaction.user.id);
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.update(testingPanelDetailsPayload(ctx.db, linkMatch[1], `Linked to \`${result.componentId}\`.`));
  }
  const questionMatch = interaction.customId.match(/^mgmt:testing:question:([a-f0-9]{32})$/);
  if (questionMatch) {
    const question = ctx.db.prepare('SELECT * FROM testing_panel_questions WHERE panel_id = ? AND question_id = ?')
      .get(questionMatch[1], interaction.values[0]);
    if (!question) return interaction.reply({ content: 'This question no longer exists.', ephemeral: true });
    const parsed = { ...question, answers: JSON.parse(question.answers_json) };
    return interaction.update({
      embeds: [makeEmbed(config.EMBED_COLORS.info, `🧪 ${displayQuestionTitle(parsed, parsed.position)}`, `${parsed.description || 'No description.'}\n\nCorrect answer: ${String.fromCharCode(65 + parsed.correct_answer)}`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mgmt:testing:edit:${questionMatch[1]}:${question.question_id}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`mgmt:testing:image:${questionMatch[1]}:${question.question_id}`).setLabel('Set Image').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`mgmt:testing:delete:${questionMatch[1]}:${question.question_id}`).setLabel('Remove').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`mgmt:testing:open:${questionMatch[1]}`).setLabel('Back').setStyle(ButtonStyle.Secondary),
      )],
    });
  }
  return null;
}

async function handleTestingPanelModal(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:testing:modal:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'mgmt:testing:modal:create') {
    try {
      const dividers = interaction.fields.getCheckboxGroup('dividers');
      const panelId = createTestingPanel(ctx.db, interaction.guildId, interaction.user.id, {
        title: interaction.fields.getTextInputValue('title'),
        description: interaction.fields.getTextInputValue('description'),
        titleDivider: dividers.includes('title'),
        descriptionDivider: dividers.includes('description'),
        passingScore: interaction.fields.getTextInputValue('passing'),
      });
      return interaction.reply({ ...testingPanelDetailsPayload(ctx.db, panelId, 'Testing Panel created.'), ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  const settingsMatch = interaction.customId.match(/^mgmt:testing:modal:settings:([a-f0-9]{32})$/);
  if (settingsMatch) {
    const result = configureTestingPanel(ctx.db, settingsMatch[1], interaction.guildId, {
      title: interaction.fields.getTextInputValue('title'),
      description: interaction.fields.getTextInputValue('description'),
      passingScore: interaction.fields.getTextInputValue('passing'),
      resultsChannelId: interaction.fields.getTextInputValue('channel'),
      passRoleId: interaction.fields.getTextInputValue('pass-role'),
    });
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.reply({ ...testingPanelDetailsPayload(ctx.db, settingsMatch[1], 'Settings saved.'), ephemeral: true });
  }
  const presentationMatch = interaction.customId.match(/^mgmt:testing:modal:presentation:([a-f0-9]{32})$/);
  if (presentationMatch) {
    const dividers = interaction.fields.getCheckboxGroup('dividers');
    const result = configureTestingPanelPresentation(ctx.db, presentationMatch[1], interaction.guildId, {
      titleImageUrl: interaction.fields.getTextInputValue('title-image'),
      descriptionImageUrl: interaction.fields.getTextInputValue('description-image'),
      passMessage: interaction.fields.getTextInputValue('pass-message'),
      failMessage: interaction.fields.getTextInputValue('fail-message'),
      titleDivider: dividers.includes('title'),
      descriptionDivider: dividers.includes('description'),
    });
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.reply({ ...testingPanelDetailsPayload(ctx.db, presentationMatch[1], 'Presentation and messages saved.'), ephemeral: true });
  }
  const linkMatch = interaction.customId.match(/^mgmt:testing:modal:link:([a-f0-9]{32})$/);
  if (linkMatch) {
    const result = linkTestingPanel(ctx.db, interaction.guildId,
      interaction.fields.getTextInputValue('component').trim(), linkMatch[1], interaction.user.id);
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.reply({ ...testingPanelDetailsPayload(ctx.db, linkMatch[1], `Linked to \`${result.componentId}\`.`), ephemeral: true });
  }
  const questionMatch = interaction.customId.match(/^mgmt:testing:modal:question:([a-f0-9]{32}):(new|[a-f0-9]{32})$/);
  if (questionMatch) {
    const answerLines = interaction.fields.getTextInputValue('answers').split('\n').map((line) => line.trim()).filter(Boolean);
    if (answerLines.length !== 4) return interaction.reply({ content: 'Add exactly four A/B/C/D answer lines.', ephemeral: true });
    const answers = answerLines.map((line, index) => {
      const [letter, label, emoji = '', style = 'primary'] = line.split('|').map((part) => part.trim());
      return { letter, label, emoji, style: ['primary', 'secondary', 'success', 'danger'].includes(style) ? style : 'primary' };
    });
    if (answers.some((answer, index) => answer.letter !== String.fromCharCode(65 + index))) {
      return interaction.reply({ content: 'Answer lines must be in A, B, C, D order.', ephemeral: true });
    }
    const correctAnswer = interaction.fields.getRadioGroup('correct', true);
    const dividers = interaction.fields.getCheckboxGroup('dividers');
    const result = addOrUpdateTestingQuestion(ctx.db, questionMatch[1], questionMatch[2] === 'new' ? null : questionMatch[2], {
      title: interaction.fields.getTextInputValue('title'),
      description: interaction.fields.getTextInputValue('description'),
      answers,
      correctAnswer: ['A', 'B', 'C', 'D'].indexOf(correctAnswer),
      dividerAfterTitle: dividers.includes('title'),
      dividerAfterDescription: dividers.includes('description'),
    });
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.reply({ ...testingPanelDetailsPayload(ctx.db, questionMatch[1], 'Question saved.'), ephemeral: true });
  }
  const imageMatch = interaction.customId.match(/^mgmt:testing:modal:image:([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (imageMatch) {
    const result = configureTestingQuestionImage(ctx.db, imageMatch[1], imageMatch[2],
      interaction.fields.getTextInputValue('image'));
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.reply({ ...testingPanelDetailsPayload(ctx.db, imageMatch[1], 'Question image saved.'), ephemeral: true });
  }
  return null;
}

async function handleTestingPanelAction(interaction, ctx) {
  const editMatch = interaction.customId.match(/^mgmt:testing:(edit|image|delete):([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (!editMatch) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const [, action, panelId, questionId] = editMatch;
  if (action === 'delete') {
    deleteTestingQuestion(ctx.db, panelId, questionId);
    return interaction.update(testingPanelDetailsPayload(ctx.db, panelId, 'Question removed.'));
  }
  const question = ctx.db.prepare('SELECT * FROM testing_panel_questions WHERE panel_id = ? AND question_id = ?')
    .get(panelId, questionId);
  if (!question) return interaction.reply({ content: 'This question no longer exists.', ephemeral: true });
  if (action === 'image') return interaction.showModal(testingQuestionImageModal(panelId, question));
  return interaction.showModal(testingQuestionModal(panelId, { ...question, answers: JSON.parse(question.answers_json) }));
}

module.exports = {
  createTestingPanel,
  configureTestingPanel,
  configureTestingPanelPresentation,
  testingResultPayload,
  handleTestingResultPublishButton,
  addOrUpdateTestingQuestion,
  configureTestingQuestionImage,
  deleteTestingQuestion,
  setTestingPanelEnabled,
  testingPanelDashboardPayload,
  testingPanelDetailsPayload,
  linkTestingPanel,
  openTestingPanelById,
  handleTestingPanelLinkedButton,
  handleTestingPanelAnswer,
  handleTestingPanelButton,
  handleTestingPanelSelect,
  handleTestingPanelModal,
  handleTestingPanelAction,
};
