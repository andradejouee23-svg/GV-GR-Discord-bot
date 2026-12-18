const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { makeEmbed, validId } = require('../utils/discord');

const draftLifetimeMs = 30 * 60_000;

function makeId() {
  return randomUUID().replaceAll('-', '');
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
  if (!title || title.length > 256) throw new Error('Test titles must contain 1–256 characters.');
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
  if (!title || title.length > 256) return { error: 'Test titles must contain 1–256 characters.' };
  if (description.length > 1000) return { error: 'Test descriptions cannot exceed 1,000 characters.' };
  if (!Number.isSafeInteger(passingScore) || passingScore < 1 || passingScore > 25) {
    return { error: 'Passing scores must be a whole number from 1 to 25.' };
  }
  if (channelId && !validId(channelId)) return { error: 'Enter a valid results channel ID.' };
  if (roleId && !validId(roleId)) return { error: 'Enter a valid pass-role ID.' };
  const changed = db.prepare(`
    UPDATE testing_panels SET title = ?, description = ?, title_divider = ?, description_divider = ?,
      passing_score = ?, results_channel_id = ?, pass_role_id = ?, confirmation_message = ?, updated_at = ?
    WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL
  `).run(title, description, Number(Boolean(payload.titleDivider)), Number(Boolean(payload.descriptionDivider)),
    passingScore, channelId, roleId, String(payload.confirmationMessage ?? '').trim().slice(0, 1000),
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
  if (!title || title.length > 45) return { error: 'Question titles must contain 1–45 characters.' };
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
    ? panels.map((panel) => `${panel.enabled ? '🟢' : '⚪'} **${panel.title}** • ID \`${panel.panel_id}\` • ${panel.question_count} questions`).join('\n')
    : 'No Testing Panels yet. Create one to configure a dedicated A/B/C/D test.';
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mgmt:testing:create').setLabel('Create Testing Panel').setEmoji('🧪').setStyle(ButtonStyle.Success),
  )];
  if (panels.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId('mgmt:testing:select')
      .setPlaceholder('Choose a Testing Panel')
      .addOptions(panels.slice(0, 25).map((panel) => ({
        label: panel.title.slice(0, 100),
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
  const embed = makeEmbed(config.EMBED_COLORS.info, `🧪 ${panel.title}`,
    `${notice ? `${notice}\n\n` : ''}${panel.description || 'No description set.'}\n\n**Panel ID:** \`${panel.panel_id}\`\n**Status:** ${panel.enabled ? 'Enabled' : 'Disabled'}\n**Passing score:** ${panel.passing_score}/${questions.length}\n**Results channel:** ${panel.results_channel_id ? `<#${panel.results_channel_id}>` : 'Not configured'}\n**Pass role:** ${panel.pass_role_id ? `<@&${panel.pass_role_id}>` : 'None'}\n**Linked buttons:** ${links.length ? links.map((link) => `\`${link.component_id}\``).join(', ') : 'None'}\n\n${questions.length ? questions.map((question, index) => `${index + 1}. **${question.title}** • Correct ${String.fromCharCode(65 + question.correct_answer)}`).join('\n') : 'No questions yet.'}`);
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:testing:add:${panelId}`).setLabel('Add Question').setEmoji('➕').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`mgmt:testing:settings:${panelId}`).setLabel('Test Settings').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:testing:dividers:${panelId}`).setLabel('Title Dividers').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`mgmt:testing:link:${panelId}`).setLabel('Link Button').setStyle(ButtonStyle.Primary),
  ), new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:testing:${panel.enabled ? 'disable' : 'enable'}:${panelId}`).setLabel(panel.enabled ? 'Disable' : 'Enable').setStyle(panel.enabled ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder().setCustomId('mgmt:testing:dashboard').setLabel('All Testing Panels').setStyle(ButtonStyle.Secondary),
  )];
  if (questions.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`mgmt:testing:question:${panelId}`)
      .setPlaceholder('Select a question to edit or remove')
      .addOptions(questions.map((question, index) => ({
        label: `${index + 1}. ${question.title}`.slice(0, 100),
        value: question.question_id,
      })))));
  }
  return { embeds: [embed], components };
}

function testingPanelCreateModal() {
  return new ModalBuilder().setCustomId('mgmt:testing:modal:create').setTitle('Create Testing Panel')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Test title').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(256)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title-divider').setLabel('Divider below title? yes/no').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3).setValue('yes')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description-divider').setLabel('Divider below description? yes/no').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3).setValue('yes')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('passing').setLabel('Passing score').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue('1')),
    );
}

function testingPanelSettingsModal(panel) {
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:settings:${panel.panel_id}`).setTitle('Testing Panel Settings')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Test title').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(256).setValue(panel.title)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setValue(panel.description)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('passing').setLabel('Passing score').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue(String(panel.passing_score))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('channel').setLabel('Results channel ID').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20).setValue(panel.results_channel_id ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('pass-role').setLabel('Pass role ID (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20).setValue(panel.pass_role_id ?? '')),
    );
}

function testingPanelDividersModal(panel) {
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:dividers:${panel.panel_id}`).setTitle('Testing Panel Dividers')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('title-divider')
        .setLabel('Divider below title? yes/no')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3)
        .setValue(panel.title_divider ? 'yes' : 'no')),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('description-divider')
        .setLabel('Divider below description? yes/no')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3)
        .setValue(panel.description_divider ? 'yes' : 'no')),
    );
}

function testingQuestionModal(panelId, question = null) {
  const answers = question?.answers ?? [];
  return new ModalBuilder().setCustomId(`mgmt:testing:modal:question:${panelId}:${question?.question_id ?? 'new'}`).setTitle(question ? 'Edit Testing Question' : 'Add Testing Question')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Question').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(45).setValue(question?.title ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setValue(question?.description ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('answers').setLabel('A|label|emoji|style / B / C / D').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
        .setValue(['A', 'B', 'C', 'D'].map((letter, index) => `${letter}|${answers[index]?.label ?? ''}|${answers[index]?.emoji ?? ''}|${answers[index]?.style ?? ['primary', 'secondary', 'success', 'danger'][index]}`).join('\n'))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('correct').setLabel('Correct answer (1–4)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(1).setValue(question ? String(question.correct_answer + 1) : '1')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('dividers').setLabel('Dividers below title and description? yes/no').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(30)
        .setValue(`${question?.divider_after_title ? 'yes' : 'no'},${question?.divider_after_description ? 'yes' : 'no'}`)),
    );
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
  return { embeds: [makeEmbed(config.EMBED_COLORS.management, '🔗 Link Testing Panel', 'Choose a known button or enter a supported component ID.')], components };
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
  const parts = [];
  if (question.divider_after_title) parts.push('━━━━━━━━━━━━━━━━━━━━━━━━━━');
  if (question.description) parts.push(question.description);
  if (question.divider_after_description) parts.push('━━━━━━━━━━━━━━━━━━━━━━━━━━');
  const embed = makeEmbed(config.EMBED_COLORS.info, `🧪 ${panel.title}`,
    `${panel.title_divider ? '━━━━━━━━━━━━━━━━━━━━━━━━━━\n' : ''}${panel.description}${panel.description_divider ? '\n━━━━━━━━━━━━━━━━━━━━━━━━━━' : ''}\n\n**Question ${draft.question_index + 1} of ${questions.length}**\n## ${question.title}\n${parts.join('\n')}`);
  const buttons = question.answers.map((answer, index) => {
    const button = new ButtonBuilder()
      .setCustomId(`gv:testing_panel:answer:${draft.draft_id}:${question.question_id}:${index}`)
      .setLabel(answer.label)
      .setStyle({ primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger }[answer.style] ?? ButtonStyle.Primary);
    if (answer.emoji) {
      try { button.setEmoji(answer.emoji); } catch {}
    }
    return button;
  });
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(buttons)], ephemeral: true };
}

async function openTestingPanelById(interaction, ctx, panelId) {
  const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND guild_id = ? AND enabled = 1 AND deleted_at IS NULL')
    .get(panelId, interaction.guildId);
  if (!panel) return interaction.reply({ content: 'This Testing Panel is not currently enabled.', ephemeral: true });
  const questions = questionRows(ctx.db, panelId);
  if (!questions.length) return interaction.reply({ content: 'This Testing Panel has no questions.', ephemeral: true });
  const draftId = makeId();
  const now = new Date();
  ctx.db.prepare(`
    INSERT INTO testing_panel_drafts
      (draft_id, panel_id, guild_id, user_id, question_index, answers_json, questions_json, expires_at, created_at)
    VALUES (?, ?, ?, ?, 0, '[]', ?, ?, ?)
  `).run(draftId, panelId, interaction.guildId, interaction.user.id, JSON.stringify(questions),
    new Date(now.getTime() + draftLifetimeMs).toISOString(), now.toISOString());
  return interaction.reply(testingQuestionPayload(panel, questions, { draft_id: draftId, question_index: 0 }));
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
  answers.push({ question_id: questionId, title: question.title, value: question.answers[answerIndex].label, answer_index: answerIndex });
  const nextIndex = draft.question_index + 1;
  if (nextIndex < questions.length) {
    ctx.db.prepare('UPDATE testing_panel_drafts SET question_index = ?, answers_json = ? WHERE draft_id = ?')
      .run(nextIndex, JSON.stringify(answers), draftId);
    const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ?').get(draft.panel_id);
    return interaction.update(testingQuestionPayload(panel, questions, { draft_id: draftId, question_index: nextIndex }));
  }
  const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND enabled = 1').get(draft.panel_id);
  const score = answers.reduce((total, answer) => {
    const current = questions.find((item) => item.question_id === answer.question_id);
    return total + (answer.answer_index === current.correct_answer ? 1 : 0);
  }, 0);
  const passed = score >= panel.passing_score;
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
            `🧪 ${panel.title} • ${passed ? 'PASSED' : 'FAILED'}`,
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
  return interaction.update({
    content: `${panel.confirmation_message || 'Testing complete.'}\n**Result:** ${passed ? 'PASSED' : 'FAILED'} • Score ${score}/${questions.length}.`,
    embeds: [],
    components: [],
  });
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
  const match = interaction.customId.match(/^mgmt:testing:(add|settings|dividers|link|link_manual|open|enable|disable):([a-f0-9]{32})$/);
  if (!match) return null;
  const [, action, panelId] = match;
  const panel = ctx.db.prepare('SELECT * FROM testing_panels WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL')
    .get(panelId, interaction.guildId);
  if (!panel) return interaction.reply({ content: 'This Testing Panel no longer exists.', ephemeral: true });
  if (action === 'add') return interaction.showModal(testingQuestionModal(panelId));
  if (action === 'settings') return interaction.showModal(testingPanelSettingsModal(panel));
  if (action === 'dividers') return interaction.showModal(testingPanelDividersModal(panel));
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
      embeds: [makeEmbed(config.EMBED_COLORS.info, `🧪 ${parsed.title}`, `${parsed.description || 'No description.'}\n\nCorrect answer: ${String.fromCharCode(65 + parsed.correct_answer)}`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mgmt:testing:edit:${questionMatch[1]}:${question.question_id}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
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
      const yes = (key) => interaction.fields.getTextInputValue(key).trim().toLowerCase() === 'yes';
      const panelId = createTestingPanel(ctx.db, interaction.guildId, interaction.user.id, {
        title: interaction.fields.getTextInputValue('title'),
        description: interaction.fields.getTextInputValue('description'),
        titleDivider: yes('title-divider'),
        descriptionDivider: yes('description-divider'),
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
  const dividersMatch = interaction.customId.match(/^mgmt:testing:modal:dividers:([a-f0-9]{32})$/);
  if (dividersMatch) {
    const titleDivider = interaction.fields.getTextInputValue('title-divider').trim().toLowerCase();
    const descriptionDivider = interaction.fields.getTextInputValue('description-divider').trim().toLowerCase();
    if (![titleDivider, descriptionDivider].every((value) => ['yes', 'no'].includes(value))) {
      return interaction.reply({ content: 'Set each divider to yes or no.', ephemeral: true });
    }
    ctx.db.prepare(`
      UPDATE testing_panels SET title_divider = ?, description_divider = ?, updated_at = ?
      WHERE panel_id = ? AND guild_id = ? AND deleted_at IS NULL
    `).run(titleDivider === 'yes' ? 1 : 0, descriptionDivider === 'yes' ? 1 : 0,
      new Date().toISOString(), dividersMatch[1], interaction.guildId);
    return interaction.reply({ ...testingPanelDetailsPayload(ctx.db, dividersMatch[1], 'Dividers saved.'), ephemeral: true });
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
      return { letter: letter || String.fromCharCode(65 + index), label, emoji, style: ['primary', 'secondary', 'success', 'danger'].includes(style) ? style : 'primary' };
    });
    const dividers = interaction.fields.getTextInputValue('dividers').split(',').map((value) => value.trim().toLowerCase());
    const result = addOrUpdateTestingQuestion(ctx.db, questionMatch[1], questionMatch[2] === 'new' ? null : questionMatch[2], {
      title: interaction.fields.getTextInputValue('title'),
      description: interaction.fields.getTextInputValue('description'),
      answers,
      correctAnswer: Number(interaction.fields.getTextInputValue('correct')) - 1,
      dividerAfterTitle: dividers[0] === 'yes',
      dividerAfterDescription: dividers[1] === 'yes',
    });
    return result.error
      ? interaction.reply({ content: result.error, ephemeral: true })
      : interaction.reply({ ...testingPanelDetailsPayload(ctx.db, questionMatch[1], 'Question saved.'), ephemeral: true });
  }
  return null;
}

async function handleTestingPanelAction(interaction, ctx) {
  const editMatch = interaction.customId.match(/^mgmt:testing:(edit|delete):([a-f0-9]{32}):([a-f0-9]{32})$/);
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
  return interaction.showModal(testingQuestionModal(panelId, { ...question, answers: JSON.parse(question.answers_json) }));
}

module.exports = {
  createTestingPanel,
  configureTestingPanel,
  addOrUpdateTestingQuestion,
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
