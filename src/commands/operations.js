const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { formatDuration } = require('../utils/format');
const { applyPanelButtonPosition } = require('../utils/panelLayout');
const {
  fetchGuildMember,
  getConfigValue,
  getStaffRoleName,
  hasRoleGroup,
  logStaffAction,
  makeEmbed,
  setConfigValue,
  sendToChannel,
  unixTime,
} = require('../utils/discord');
const { ensureManagement } = require('./staff');
const { openAnnouncementManager } = require('./announcementManager');
const { getFormQuestion } = require('./forms');

function makeSessionModal(host, db) {
  const name = getFormQuestion(db, 'session', 'name');
  const description = getFormQuestion(db, 'session', 'description');
  return new ModalBuilder()
    .setCustomId(`gv:session_start:${host.id}`)
    .setTitle('Start an RP Session')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('name').setLabel(name.label).setStyle(TextInputStyle.Short)
        .setMaxLength(100).setRequired(true).setPlaceholder(name.placeholder)),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('description').setLabel(description.label).setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000).setRequired(false).setPlaceholder(description.placeholder)),
    );
}

function makeSessionPanelModal(hostId, db) {
  const name = getFormQuestion(db, 'session', 'name');
  const description = getFormQuestion(db, 'session', 'description');
  return new ModalBuilder()
    .setCustomId(`gv:session_panel_start:${hostId}`)
    .setTitle('GV GR • Start RP Session')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('name').setLabel(name.label).setStyle(TextInputStyle.Short)
        .setMaxLength(100).setRequired(true).setPlaceholder(name.placeholder)),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('description').setLabel(description.label).setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000).setRequired(false).setPlaceholder(description.placeholder)),
    );
}

function makeSessionButtons(sessionId, defaults = getSessionQuickStartDefaultsFromConfig(), db = null, includeReview = false) {
  const buttons = [];
  if (defaults.buttonUrl) {
    const linkButton = new ButtonBuilder().setLabel(defaults.buttonUrlLabel).setStyle(ButtonStyle.Link).setURL(defaults.buttonUrl);
    if (defaults.buttonUrlEmoji) linkButton.setEmoji(defaults.buttonUrlEmoji);
    buttons.push(linkButton);
  }
  if (Number.isSafeInteger(defaults.rewardAmount) && defaults.rewardAmount > 0 && defaults.rewardAmount <= 1_000_000_000) {
    buttons.push(new ButtonBuilder()
      .setCustomId(`gv:session_checkin_reward:${sessionId}`)
      .setLabel(defaults.checkinButtonLabel || 'Check in')
      .setEmoji('💵')
      .setStyle(ButtonStyle.Success));
  } else {
    buttons.push(new ButtonBuilder()
      .setCustomId(`gv:session_checkin_reward:${sessionId}`)
      .setLabel(defaults.checkinButtonLabel || 'Check in')
      .setEmoji('💵')
      .setStyle(ButtonStyle.Success));
  }
  for (const [extraIndex, extra] of (defaults.extraButtons ?? []).entries()) {
    if (extra.action_type) {
      if (extra.action_type === 'panel' && extra.action_value?.startsWith('url:')) {
        const button = new ButtonBuilder()
          .setLabel(extra.label)
          .setStyle(ButtonStyle.Link)
          .setURL(extra.action_value.slice(4));
        if (extra.emoji) button.setEmoji(extra.emoji);
        buttons.push(button);
        continue;
      }
      const styleMap = {
        primary: ButtonStyle.Primary,
        secondary: ButtonStyle.Secondary,
        success: ButtonStyle.Success,
        danger: ButtonStyle.Danger,
      };
      const button = new ButtonBuilder()
        .setCustomId(`gv:session_extra:${sessionId}:action:${extraIndex}`)
        .setLabel(extra.label)
        .setStyle(styleMap[extra.style] ?? ButtonStyle.Secondary);
      if (extra.emoji) button.setEmoji(extra.emoji);
      buttons.push(button);
      continue;
    }
    const type = extra.type ?? (extra.url ? 'link' : 'reply');
    if (type === 'link' && extra.url) {
      const button = new ButtonBuilder().setLabel(extra.label).setStyle(ButtonStyle.Link).setURL(extra.url);
      if (extra.emoji) button.setEmoji(extra.emoji);
      buttons.push(button);
    } else if (type === 'reward' && Number.isSafeInteger(extra.amount) && extra.amount > 0) {
      buttons.push(new ButtonBuilder()
        .setCustomId(`gv:session_reward:${sessionId}`)
        .setLabel(extra.label)
        .setEmoji(extra.emoji || '💵')
        .setStyle(ButtonStyle.Success));
    } else if (type === 'economy') {
      buttons.push(new ButtonBuilder()
        .setCustomId(`gv:economy:${extra.target || 'wallet'}`)
        .setLabel(extra.label)
        .setEmoji(extra.emoji || '💰')
        .setStyle(ButtonStyle.Secondary));
    } else if (type === 'panel') {
      buttons.push(new ButtonBuilder()
        .setCustomId(`gv:premade_action:session:${buttons.length}`)
        .setLabel(extra.label)
        .setEmoji(extra.emoji || '📋')
        .setStyle(ButtonStyle.Secondary));
    } else if (type === 'form') {
      buttons.push(new ButtonBuilder()
        .setCustomId(`gv:form:open:${extra.target}`)
        .setLabel(extra.label)
        .setEmoji(extra.emoji || '📝')
        .setStyle(ButtonStyle.Primary));
    } else if (type === 'reply' || type === 'dm') {
      buttons.push(new ButtonBuilder()
        .setCustomId(`gv:session_extra:${sessionId}:${type}:${extraIndex}`)
        .setLabel(extra.label)
        .setEmoji(extra.emoji || 'ℹ️')
        .setStyle(ButtonStyle.Secondary));
    }
  }
  const hasReviewAction = defaults.extraButtons?.some((button) => (
    button.action_type === 'feature' && button.action_value === 'review'
  ));
  if (includeReview && db && defaults.reviewEnabled && !hasReviewAction) {
    buttons.push(require('./panelReviews').reviewButton(
      db, config.SERVER_ID, 'session_quick_start', 'session', sessionId,
    ));
  }
  const rows = [];
  for (let offset = 0; offset < buttons.length; offset += 5) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(offset, offset + 5)));
  }
  return rows;
}

function validHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function normalizeSessionQuickStartName(value) {
  return String(value ?? '')
    .trim()
    .replace(/^(?:(?:🎙️?\s*)?GV\s*GR\s*(?:[|•·—:-]\s*)?)+/i, '')
    .trim();
}

function sessionQuickStartTitle(value) {
  return normalizeSessionQuickStartName(value);
}

function activeStaffCheckinCount(db) {
  return db.prepare("SELECT COUNT(*) AS count FROM shifts WHERE status = 'active'").get().count;
}

function sessionVariableValues(
  checkinCount,
  lastCheckinAt,
  sentAt = null,
  hostId = null,
  startedAt = null,
  activeStaffCheckins = 0,
) {
  const lastCheckin = lastCheckinAt
    ? new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(lastCheckinAt))
    : 'Not yet';
  const sentTimestamp = sentAt ? Math.floor(Date.parse(sentAt) / 1000) : null;
  const sentTime = Number.isSafeInteger(sentTimestamp) ? `<t:${sentTimestamp}:f>` : 'When published';
  const startedTimestamp = startedAt ? Math.floor(Date.parse(startedAt) / 1000) : null;
  const startedTime = Number.isSafeInteger(startedTimestamp) ? `<t:${startedTimestamp}:f>` : 'When started';
  return {
    checkin_count: Number(checkinCount || 0).toLocaleString('en-US'),
    last_checkin: lastCheckin,
    sent_at: sentTime,
    host: hostId ? `<@${hostId}>` : 'When started',
    time_started: startedTime,
    active_staff_checkins: Number(activeStaffCheckins || 0).toLocaleString('en-US'),
  };
}

function renderSessionTemplate(template, variables) {
  return String(template ?? '').replace(/\{\{\s*(checkin_count|last_checkin|sent_at|host|time_started|active_staff_checkins)\s*\}\}/gi,
    (_token, name) => variables[name.toLowerCase()]);
}

function sessionTemplateVariables(...templates) {
  const source = templates.join('\n');
  return new Set([...source.matchAll(/\{\{\s*(checkin_count|last_checkin|sent_at|host|time_started|active_staff_checkins)\s*\}\}/gi)]
    .map((match) => match[1].toLowerCase()));
}

function sessionFooterText(
  baseFooter,
  checkinCount,
  lastCheckinAt,
  sentAt = null,
  placedVariables = new Set(),
  hostId = null,
  startedAt = null,
  activeStaffCheckins = 0,
) {
  const base = String(baseFooter ?? '').split('\n\nCheck-ins:')[0].trim();
  const variables = sessionVariableValues(
    checkinCount, lastCheckinAt, sentAt, hostId, startedAt, activeStaffCheckins,
  );
  const footer = renderSessionTemplate(base, variables);
  const lines = [];
  if (!placedVariables.has('checkin_count')) lines.push(`Check-ins: ${variables.checkin_count}`);
  if (!placedVariables.has('last_checkin')) lines.push(`Last check-in: ${variables.last_checkin}`);
  if (!placedVariables.has('sent_at')) lines.push(`Sent: ${variables.sent_at}`);
  return [footer, lines.join('\n')].filter(Boolean).join('\n\n').slice(0, 2048);
}

function updateSessionCheckinFooter(embed, count, lastCheckinAt, sentAt) {
  const legacyFields = (embed.data.fields ?? []).filter((field) => field.name !== 'Check-ins');
  embed.setFields(legacyFields);
  embed.setFooter({
    text: sessionFooterText(embed.data.footer?.text, count, lastCheckinAt, sentAt),
  });
  return embed;
}

async function updateSessionCheckinPanel(interaction, db, session, result) {
  if (session.panel_config_json) {
    const panelConfig = JSON.parse(session.panel_config_json);
    await interaction.message.edit(quickStartSessionPayload(
      db,
      session.id,
      panelConfig,
      result.count,
      result.lastCheckinAt,
      result.startedAt,
    ));
    return;
  }
  if (isComponentsV2Message(interaction.message)) {
    await updateComponentsV2CheckinFooter(interaction.message, result.count, result.lastCheckinAt, result.startedAt);
    return;
  }
  const embed = EmbedBuilder.from(interaction.message.embeds[0]);
  await interaction.message.edit({
    embeds: [updateSessionCheckinFooter(embed, result.count, result.lastCheckinAt, result.startedAt)],
  });
}

function isComponentsV2Message(message) {
  return message.components?.some((component) => (component.data?.type ?? component.type ?? component.toJSON?.().type) === 17);
}

function editComponentsV2Container(message, update) {
  const components = message.components.map((component) => component.toJSON?.() ?? component);
  const container = components.find((component) => component.type === 17);
  if (!container) throw new Error('The active session panel container could not be found.');
  update(container);
  return message.edit({ components });
}

function updateComponentsV2CheckinFooter(message, count, lastCheckinAt, sentAt) {
  return editComponentsV2Container(message, (container) => {
    const text = container.components.find((component) => component.type === 10
      && component.content.includes('\n\nCheck-ins:'));
    if (!text) throw new Error('The active session check-in counter could not be found.');
    const marker = text.content.lastIndexOf('\n\nCheck-ins:');
    const footerStart = text.content.lastIndexOf('-# ', marker);
    if (footerStart < 0) throw new Error('The active session footer could not be found.');
    const baseFooter = text.content.slice(footerStart + 3, marker);
    text.content = `${text.content.slice(0, footerStart)}-# ${sessionFooterText(baseFooter, count, lastCheckinAt, sentAt)}`;
  });
}

function updateComponentsV2PlayerCount(message, count) {
  return editComponentsV2Container(message, (container) => {
    const text = container.components.find((component) => component.type === 10
      && component.content.includes('**Players in game**'));
    if (text) {
      text.content = text.content.replace(/\*\*Players in game\*\*\n[^\n]*/, `**Players in game**\n${count}`);
      return;
    }
    const buttonIndex = container.components.findIndex((component) => component.type === 1);
    const insertIndex = buttonIndex === -1 ? container.components.length : buttonIndex;
    container.components.splice(insertIndex, 0, { type: 10, content: `**Players in game**\n${count}` });
  });
}

function getSessionQuickStartDefaultsFromConfig() {
  return {
    name: config.SESSION_QUICK_START_NAME ?? 'Greenville RP Session',
    description: config.SESSION_QUICK_START_DESCRIPTION ?? 'A new Greenville RP session is now live. Staff can check in using the button below.',
    imageUrl: null,
    color: config.EMBED_COLORS.info,
    footer: 'GREENVILLE ROLEPLAY • Staff can join this active session below',
    buttonUrl: null,
    buttonUrlLabel: 'Open Greenville RP',
    buttonUrlEmoji: '🎮',
    checkinButtonLabel: 'Check in',
    rewardAmount: 50,
    extraButtons: [],
    titleTemplate: '{{name}}',
    dividerEnabled: false,
    joinEnabled: true,
    headerImageAltText: '',
    endedImageUrl: '',
    endedImageAltText: '',
    headerImagePosition: 'top',
    imageDividerEnabled: false,
    titleDividerEnabled: false,
    buttonDividerEnabled: true,
    buttonPosition: 'inside',
    compactText: true,
  };
}

function getSessionQuickStartDefaults(db) {
  const defaults = getSessionQuickStartDefaultsFromConfig();
  const saved = {
    name: getConfigValue(db, 'SESSION_QUICK_START_NAME'),
    description: getConfigValue(db, 'SESSION_QUICK_START_DESCRIPTION'),
    imageUrl: getConfigValue(db, 'SESSION_QUICK_START_IMAGE_URL'),
    colorHex: getConfigValue(db, 'SESSION_QUICK_START_COLOR'),
    footer: getConfigValue(db, 'SESSION_QUICK_START_FOOTER'),
    buttonUrl: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL'),
    buttonUrlLabel: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL_LABEL'),
    buttonUrlEmoji: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL_EMOJI'),
    checkinButtonLabel: getConfigValue(db, 'SESSION_QUICK_START_CHECKIN_LABEL'),
    rewardAmount: getConfigValue(db, 'SESSION_QUICK_START_REWARD_AMOUNT'),
    requireReaction: getConfigValue(db, 'SESSION_QUICK_START_REQUIRE_REACTION'),
    reactionMessageLink: getConfigValue(db, 'SESSION_QUICK_START_REACTION_MESSAGE_LINK'),
    requiredReactionEmoji: getConfigValue(db, 'SESSION_QUICK_START_REACTION_EMOJI'),
    extraButtons: getConfigValue(db, 'SESSION_QUICK_START_EXTRA_BUTTONS'),
    titleTemplate: getConfigValue(db, 'SESSION_QUICK_START_TITLE'),
    dividerEnabled: getConfigValue(db, 'SESSION_QUICK_START_DIVIDER_ENABLED'),
    joinEnabled: getConfigValue(db, 'SESSION_QUICK_START_JOIN_ENABLED'),
    headerImageAltText: getConfigValue(db, 'SESSION_QUICK_START_IMAGE_ALT_TEXT'),
    endedImageUrl: getConfigValue(db, 'SESSION_QUICK_START_ENDED_IMAGE_URL'),
    endedImageAltText: getConfigValue(db, 'SESSION_QUICK_START_ENDED_IMAGE_ALT_TEXT'),
    headerImagePosition: getConfigValue(db, 'SESSION_QUICK_START_IMAGE_POSITION'),
    imageDividerEnabled: getConfigValue(db, 'SESSION_QUICK_START_IMAGE_DIVIDER_ENABLED'),
    titleDividerEnabled: getConfigValue(db, 'SESSION_QUICK_START_TITLE_DIVIDER_ENABLED'),
    buttonDividerEnabled: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_DIVIDER_ENABLED'),
    buttonPosition: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_POSITION'),
  };
  const colorHex = saved.colorHex ?? `#${defaults.color.toString(16).padStart(6, '0')}`;
  const color = /^#?[0-9a-f]{6}$/i.test(colorHex) ? Number.parseInt(colorHex.replace(/^#/, ''), 16) : defaults.color;
  const rewardAmount = saved.rewardAmount === null ? defaults.rewardAmount : Number(saved.rewardAmount);
  return {
    name: saved.name ?? defaults.name,
    description: saved.description ?? defaults.description,
    imageUrl: saved.imageUrl ?? defaults.imageUrl,
    color,
    colorHex,
    footer: saved.footer ?? defaults.footer,
    buttonUrl: saved.buttonUrl ?? defaults.buttonUrl,
    buttonUrlLabel: saved.buttonUrlLabel ?? defaults.buttonUrlLabel,
    buttonUrlEmoji: saved.buttonUrlEmoji ?? defaults.buttonUrlEmoji,
    checkinButtonLabel: String(saved.checkinButtonLabel ?? defaults.checkinButtonLabel).slice(0, 80) || defaults.checkinButtonLabel,
    rewardAmount: Number.isSafeInteger(rewardAmount) && rewardAmount >= 0 ? rewardAmount : defaults.rewardAmount,
    extraButtons: Array.isArray(saved.extraButtons) ? saved.extraButtons : defaults.extraButtons,
    titleTemplate: saved.titleTemplate ?? defaults.titleTemplate,
    dividerEnabled: saved.dividerEnabled === null ? defaults.dividerEnabled : Boolean(saved.dividerEnabled),
    joinEnabled: saved.joinEnabled === null ? defaults.joinEnabled : Boolean(saved.joinEnabled),
    headerImageAltText: saved.headerImageAltText ?? defaults.headerImageAltText,
    endedImageUrl: String(saved.endedImageUrl ?? '').trim(),
    endedImageAltText: String(saved.endedImageAltText ?? '').trim(),
    headerImagePosition: ['top', 'bottom'].includes(saved.headerImagePosition) ? saved.headerImagePosition : defaults.headerImagePosition,
    imageDividerEnabled: saved.imageDividerEnabled === null ? defaults.imageDividerEnabled : Boolean(saved.imageDividerEnabled),
    titleDividerEnabled: saved.titleDividerEnabled === null ? defaults.titleDividerEnabled : Boolean(saved.titleDividerEnabled),
    buttonDividerEnabled: saved.buttonDividerEnabled === null ? defaults.buttonDividerEnabled : Boolean(saved.buttonDividerEnabled),
    buttonPosition: ['inside', 'outside'].includes(saved.buttonPosition) ? saved.buttonPosition : defaults.buttonPosition,
    requireReaction: saved.requireReaction === null ? false : Boolean(saved.requireReaction),
    reactionMessageLink: String(saved.reactionMessageLink ?? ''),
    requiredReactionEmoji: String(saved.requiredReactionEmoji ?? ''),
    reviewEnabled: require('./panelReviews').getPanelReviewSettings(
      db, config.SERVER_ID, 'session_quick_start',
    ).enabled,
    compactText: defaults.compactText,
  };
}

function quickStartSessionPayload(db, sessionId, panelConfig, checkinCount, lastCheckinAt, sentAt) {
  const session = db.prepare('SELECT host_id, started_at FROM sessions WHERE id = ?').get(sessionId);
  const activeStaffCheckins = activeStaffCheckinCount(db);
  const variables = {
    ...sessionVariableValues(
      checkinCount,
      lastCheckinAt,
      sentAt,
      session?.host_id,
      session?.started_at ?? sentAt,
      activeStaffCheckins,
    ),
    ...require('./panelReviews').reviewTemplateVariables(
      db, config.SERVER_ID, 'session_quick_start', 'session', sessionId,
    ),
  };
  const templates = [
    panelConfig.titleTemplate,
    panelConfig.descriptionTemplate,
    panelConfig.footerTemplate,
  ];
  const placedVariables = sessionTemplateVariables(...templates);
  const title = renderSessionTemplate(panelConfig.titleTemplate, variables);
  const description = renderSessionTemplate(panelConfig.descriptionTemplate, variables);
  const hasReviewAction = panelConfig.extraButtons?.some((button) => (
    button.action_type === 'feature' && button.action_value === 'review'
  ));
  const reviewEnabled = require('./panelReviews').getPanelReviewSettings(
    db, config.SERVER_ID, 'session_quick_start',
  ).enabled;
  const review = hasReviewAction || reviewEnabled
    ? require('./panelReviews').reviewLine(db, config.SERVER_ID, 'session_quick_start', 'session', sessionId)
    : '';
  const footer = sessionFooterText(
    [panelConfig.footerTemplate, review].filter(Boolean).join('\n'),
    checkinCount,
    lastCheckinAt,
    sentAt,
    placedVariables,
    session?.host_id,
    session?.started_at ?? sentAt,
    activeStaffCheckins,
  );
  const embed = (title
    ? makeEmbed(panelConfig.color, title, description || ' ')
    : new EmbedBuilder().setColor(panelConfig.color).setDescription(description || ' '))
    .setTimestamp(new Date(sentAt));
  if (footer) embed.setFooter({ text: footer });
  if (panelConfig.imageUrl) embed.setImage(panelConfig.imageUrl);
  if (panelConfig.authorIconUrl) {
    embed.setAuthor({ name: 'GV GR • GREENVILLE ROLEPLAY', iconURL: panelConfig.authorIconUrl });
  }
  return applyPanelButtonPosition({
    embeds: [embed],
    components: makeSessionButtons(sessionId, { ...panelConfig, reviewEnabled }, db, true),
  }, panelConfig.buttonPosition, {
    headerImageUrl: panelConfig.imageUrl ?? '',
    headerImageAltText: panelConfig.headerImageAltText,
    headerImagePosition: panelConfig.headerImagePosition,
    imageDividerEnabled: panelConfig.imageDividerEnabled,
    titleDividerEnabled: panelConfig.titleDividerEnabled,
    buttonDividerEnabled: panelConfig.buttonDividerEnabled,
    compactText: panelConfig.compactText,
  });
}

function sessionEndedPayload(db, session, { buttonPosition } = {}) {
  const endedAt = session.ended_at ?? new Date().toISOString();
  const durationSeconds = Number.isSafeInteger(session.duration_seconds)
    ? session.duration_seconds
    : Math.max(0, Math.floor((Date.parse(endedAt) - new Date(session.started_at).getTime()) / 1000));
  const host = session.host_id ? `<@${session.host_id}>` : session.host_name || 'Unknown host';
  const embed = makeEmbed(config.EMBED_COLORS.info, '🎙️ RP Session Ended',
    `**SESSION CONCLUDED**\n\n🎙️ **${session.name}**\n👤 **Host:** ${host}\n🕒 **Started:** ${unixTime(session.started_at)}\n🏁 **Ended:** ${unixTime(endedAt)}\n⏱️ **Duration:** ${formatDuration(durationSeconds)}`)
    .setTimestamp(new Date(endedAt));
  const defaults = getSessionQuickStartDefaults(db);
  const panelReviews = require('./panelReviews');
  const reviewSettings = panelReviews.getPanelReviewSettings(db, config.SERVER_ID, 'session_quick_start');
  if (reviewSettings.enabled) {
    panelReviews.appendReviewFooter(embed, panelReviews.reviewLine(
      db, config.SERVER_ID, 'session_quick_start', 'session', String(session.id),
    ));
  }
  embed.setFooter({
    text: [embed.data.footer?.text, 'GREENVILLE ROLEPLAY • Session announcement'].filter(Boolean).join(' • '),
  });
  if (defaults.endedImageUrl) embed.setImage(defaults.endedImageUrl);
  const reviewComponents = reviewSettings.enabled
    ? [new ActionRowBuilder().addComponents(panelReviews.reviewButton(
      db, config.SERVER_ID, 'session_quick_start', 'session', String(session.id),
    ))]
    : [];
  return applyPanelButtonPosition({ embeds: [embed], components: reviewComponents },
    buttonPosition ?? defaults.buttonPosition, {
      headerImageUrl: defaults.imageUrl ?? '',
      headerImageAltText: defaults.headerImageAltText,
      headerImagePosition: defaults.headerImagePosition,
      imageDividerEnabled: defaults.imageDividerEnabled,
      buttonDividerEnabled: false,
      compactText: defaults.compactText,
    });
}

async function configureSessionQuickStart(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const options = interaction.options;
  const name = options.getString('name');
  const removeTitle = options.getBoolean('remove-title') === true;
  const imageUrl = options.getString('image-url');
  const removeImage = options.getBoolean('remove-image') === true;
  const buttonUrl = options.getString('button-url');
  const removeButtonUrl = options.getBoolean('remove-button-url') === true;
  const rewardAmount = options.getInteger('reward-amount');
  if (name?.trim() && removeTitle) {
    return interaction.reply({ content: 'Choose a session title or remove the saved title, not both.', ephemeral: true });
  }
  if (imageUrl && removeImage) return interaction.reply({ content: 'Choose a new image URL or remove the saved image, not both.', ephemeral: true });
  if (imageUrl && !/^https:\/\//i.test(imageUrl)) return interaction.reply({ content: 'The session image must use an HTTPS URL.', ephemeral: true });
  if (buttonUrl && removeButtonUrl) return interaction.reply({ content: 'Choose a new button URL or remove the saved link button, not both.', ephemeral: true });
  if (buttonUrl && !validHttpsUrl(buttonUrl.trim())) return interaction.reply({ content: 'The Quick Start link button must use a valid HTTPS URL.', ephemeral: true });
  if (rewardAmount !== null && (!Number.isSafeInteger(rewardAmount) || rewardAmount < 0 || rewardAmount > 1_000_000_000)) {
    return interaction.reply({ content: 'Set the join reward to a whole-number amount from $0 to $1,000,000,000; $0 disables it.', ephemeral: true });
  }
  const color = options.getString('color');
  if (color && !/^#?[0-9a-f]{6}$/i.test(color)) return interaction.reply({ content: 'Enter a six-digit HEX color, such as #36A765.', ephemeral: true });
  const buttonUrlEmoji = options.getString('button-url-emoji');
  if (buttonUrlEmoji) {
    try { new ButtonBuilder().setEmoji(buttonUrlEmoji).toJSON(); }
    catch { return interaction.reply({ content: 'Enter a valid Discord emoji for the Quick Start link button.', ephemeral: true }); }
  }
  const buttonUrlLabel = options.getString('button-url-label');
  if (buttonUrlLabel !== null && !buttonUrlLabel.trim()) {
    return interaction.reply({ content: 'The Quick Start link button label cannot be empty.', ephemeral: true });
  }
  const customActions = options.getString('custom-actions');
  let parsedActions;
  if (customActions !== null && customActions !== undefined) {
    parsedActions = require('./customPanels').parsePanelButtons(ctx.db, interaction.guildId, customActions);
    if (parsedActions.error) return interaction.reply({ content: `Custom actions: ${parsedActions.error}`, ephemeral: true });
    const defaults = getSessionQuickStartDefaults(ctx.db);
    const nextUrl = removeButtonUrl ? null : buttonUrl ?? defaults.buttonUrl;
    const hasReviewAction = parsedActions.buttons.some((button) => (
      button.type === 'feature' && button.value === 'review'
    ));
    const fixedButtons = 1 + Number(Boolean(nextUrl))
      + Number(Boolean(defaults.reviewEnabled && !hasReviewAction));
    if (parsedActions.buttons.length + fixedButtons > 25) {
      return interaction.reply({ content: 'Quick Start supports at most 25 buttons in total, including check-in/reward and link buttons.', ephemeral: true });
    }
  }
  const changes = [];
  for (const [option, key] of [
    ['description', 'SESSION_QUICK_START_DESCRIPTION'],
    ['footer', 'SESSION_QUICK_START_FOOTER'],
    ['button-url-label', 'SESSION_QUICK_START_BUTTON_URL_LABEL'],
    ['button-url-emoji', 'SESSION_QUICK_START_BUTTON_URL_EMOJI'],
  ]) {
    const value = options.getString(option);
    if (value !== null) changes.push([key, value.trim()]);
  }
  if (removeTitle || (name !== null && !name.trim())) {
    changes.push(['SESSION_QUICK_START_NAME', '']);
  } else if (name !== null) {
    changes.push(['SESSION_QUICK_START_NAME', name.trim()]);
  }
  if (color) changes.push(['SESSION_QUICK_START_COLOR', color.startsWith('#') ? color.toUpperCase() : `#${color.toUpperCase()}`]);
  if (imageUrl) changes.push(['SESSION_QUICK_START_IMAGE_URL', imageUrl.trim()]);
  if (removeImage) changes.push(['SESSION_QUICK_START_IMAGE_URL', null]);
  if (buttonUrl) changes.push(['SESSION_QUICK_START_BUTTON_URL', buttonUrl.trim()]);
  if (removeButtonUrl) changes.push(['SESSION_QUICK_START_BUTTON_URL', null]);
  if (rewardAmount !== null) changes.push(['SESSION_QUICK_START_REWARD_AMOUNT', rewardAmount]);
  if (parsedActions) {
    changes.push(['SESSION_QUICK_START_EXTRA_BUTTONS', parsedActions.buttons.map((button) => ({
      label: button.label,
      emoji: button.emoji,
      style: button.style,
      action_type: button.type,
      action_value: button.value,
    }))]);
  }
  if (!changes.length) return interaction.reply({ content: 'Provide at least one Quick Start default to change.', ephemeral: true });
  for (const [key, value] of changes) setConfigValue(ctx.db, key, value);
  return interaction.reply({ content: `Saved Quick Start Session defaults: ${changes.map(([key]) => `**${key.replace('SESSION_QUICK_START_', '').replaceAll('_', ' ').toLowerCase()}**`).join(', ')}.`, ephemeral: true });
}

async function startSessionCommand(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const host = interaction.options.getUser('host', true);
  const hostMember = await fetchGuildMember(interaction.guild, host.id);
  if (!hostMember || !getStaffRoleName(hostMember, ctx.db)) {
    return interaction.reply({ content: 'The session host must be a current member of a configured staff role.', ephemeral: true });
  }
  const current = ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get();
  if (current) return interaction.reply({ content: `Session #${current.id} is already active. End it before starting another.`, ephemeral: true });
  return openAnnouncementManager(interaction, ctx, { hostId: host.id, authorized: true });
}

async function submitSessionModal(interaction, ctx) {
  const manager = await fetchGuildMember(interaction.guild, interaction.user.id);
  if (!manager || !hasRoleGroup(manager, ctx.db, 'management')) {
    return interaction.reply({ content: 'Your management role is required to start an RP session.', ephemeral: true });
  }

  const hostId = interaction.customId.split(':').at(-1);
  const host = await fetchGuildMember(interaction.guild, hostId);
  if (!host || !getStaffRoleName(host, ctx.db)) {
    return interaction.reply({ content: 'The selected host no longer has a configured staff role.', ephemeral: true });
  }
  const name = interaction.fields.getTextInputValue('name').trim();
  const description = interaction.fields.getTextInputValue('description').trim();
  if (!name) return interaction.reply({ content: 'Enter a session name before starting.', ephemeral: true });
  return publishSessionAnnouncement(interaction, ctx, host, name, description);
}

async function publishSessionAnnouncement(interaction, ctx, host, name, description, defaults = getSessionQuickStartDefaults(ctx.db), quickStart = false) {
  const now = new Date().toISOString();
  const title = sessionQuickStartTitle(name);
  const variablesAtStart = sessionVariableValues(
    0, null, now, host.id, now, activeStaffCheckinCount(ctx.db),
  );
  const sessionName = (quickStart ? renderSessionTemplate(title, variablesAtStart) : title) || 'Greenville RP Session';
  const rewardAmount = Number.isSafeInteger(defaults.rewardAmount)
    && defaults.rewardAmount > 0 && defaults.rewardAmount <= 1_000_000_000
    ? defaults.rewardAmount
    : 0;
  const panelConfig = quickStart ? {
    titleTemplate: title,
    descriptionTemplate: description,
    footerTemplate: defaults.footer ?? '',
    color: defaults.color,
    imageUrl: defaults.imageUrl,
    headerImageAltText: defaults.headerImageAltText,
    headerImagePosition: defaults.headerImagePosition,
    imageDividerEnabled: defaults.imageDividerEnabled,
    titleDividerEnabled: defaults.titleDividerEnabled,
    buttonDividerEnabled: defaults.buttonDividerEnabled,
    buttonPosition: defaults.buttonPosition,
    compactText: defaults.compactText,
    buttonUrl: defaults.buttonUrl,
    buttonUrlLabel: defaults.buttonUrlLabel,
    buttonUrlEmoji: defaults.buttonUrlEmoji,
    checkinButtonLabel: defaults.checkinButtonLabel,
    rewardAmount,
    requireReaction: defaults.requireReaction,
    reactionMessageLink: defaults.reactionMessageLink,
    requiredReactionEmoji: defaults.requiredReactionEmoji,
    reviewEnabled: defaults.reviewEnabled,
    extraButtons: defaults.extraButtons,
    authorIconUrl: interaction.guild?.iconURL() ?? null,
  } : null;
  const sessionId = ctx.db.transaction(() => {
    if (ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) return null;
    const result = ctx.db.prepare(`
      INSERT INTO sessions (name, description, host_id, host_name, started_at, reward_amount, panel_config_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(sessionName, description, host.id, host.user.username, now, rewardAmount,
      panelConfig ? JSON.stringify(panelConfig) : null);
    const id = Number(result.lastInsertRowid);
    ctx.db.prepare('INSERT INTO session_participants (session_id, user_id, username, joined_at) VALUES (?, ?, ?, ?)')
      .run(id, host.id, host.user.username, now);
    return id;
  })();
  if (!sessionId) return interaction.reply({ content: 'Another RP session is already active. End it before starting a new one.', ephemeral: true });

  const liveDetails = `${description ? `${description}\n\n` : ''}**SESSION LIVE**\n\n👤 **Host**\n<@${host.id}>\n\n🕒 **Started**\n${unixTime(now)}\n\n🆔 **Session**\n#${sessionId}${rewardAmount ? `\n\n💵 Use **${defaults.checkinButtonLabel || 'Check in'}** for a one-time session reward.` : ''}`;
  let payload;
  if (panelConfig) {
    payload = quickStartSessionPayload(ctx.db, sessionId, panelConfig, 0, null, now);
  } else {
    const embed = (title
      ? makeEmbed(defaults.color, title, liveDetails)
      : new EmbedBuilder().setColor(defaults.color).setDescription(liveDetails))
      .setFooter({ text: sessionFooterText(defaults.footer, 0, null, now) })
      .setTimestamp(new Date(now));
    if (defaults.imageUrl) embed.setImage(defaults.imageUrl);
    if (interaction.guild?.iconURL()) embed.setAuthor({ name: 'GV GR • GREENVILLE ROLEPLAY', iconURL: interaction.guild.iconURL() });
    payload = applyPanelButtonPosition({
      embeds: [embed],
      components: makeSessionButtons(sessionId, defaults),
    }, defaults.buttonPosition, {
      headerImageUrl: defaults.imageUrl ?? '',
      headerImageAltText: defaults.headerImageAltText,
      headerImagePosition: defaults.headerImagePosition,
      imageDividerEnabled: defaults.imageDividerEnabled,
      titleDividerEnabled: defaults.titleDividerEnabled,
      buttonDividerEnabled: defaults.buttonDividerEnabled,
      compactText: defaults.compactText,
    });
  }
  const channelId = getConfigValue(ctx.db, 'SESSION_CHANNEL_ID');
  let message;
  if (channelId) {
    try {
      const channel = await interaction.client.channels.fetch(channelId);
      if (channel?.isTextBased() && channel.send) message = await channel.send(payload);
    } catch (error) {
      console.error('Could not announce the RP session:', error.message);
    }
  }
  if (message) {
    ctx.db.prepare('UPDATE sessions SET channel_id = ?, message_id = ? WHERE id = ?').run(message.channelId, message.id, sessionId);
  }

  await logStaffAction(interaction.client, ctx.db, {
    embeds: [makeEmbed(config.EMBED_COLORS.info, '🎙️ RP Session Started', `**${sessionName}** • Host: <@${host.id}>\nStarted: ${unixTime(now)}\nSession #${sessionId}`)],
  });
  return interaction.reply({
    content: message ? `Session #${sessionId} started in <#${message.channelId}>.`
      : `Session #${sessionId} was saved, but I could not announce it. Configure SESSION_CHANNEL_ID and check my channel permissions.`,
    ephemeral: true,
  });
}

async function recordSessionCheckin(interaction, ctx, session) {
  if (session.message_id && (interaction.message?.id !== session.message_id
    || interaction.message?.channelId !== session.channel_id)) {
    return interaction.reply({ content: 'This check-in button is not attached to the active session panel.', ephemeral: true });
  }
  await interaction.deferReply({ ephemeral: true });
  const result = ctx.db.transaction(() => {
    const current = ctx.db.prepare(`
      SELECT checkin_count, last_checkin_at, started_at
      FROM sessions WHERE id = ? AND status = 'active'
    `).get(session.id);
    if (!current) return { recorded: false, reason: 'ended' };
    if (ctx.db.prepare('SELECT 1 FROM session_checkins WHERE session_id = ? AND user_id = ?').get(session.id, interaction.user.id)) {
      return { recorded: false, reason: 'duplicate' };
    }
    if (!Number.isSafeInteger(current.checkin_count) || current.checkin_count >= Number.MAX_SAFE_INTEGER) {
      return { recorded: false, reason: 'limit' };
    }
    const checkedInAt = new Date().toISOString();
    ctx.db.prepare('INSERT INTO session_checkins (session_id, user_id, checked_in_at) VALUES (?, ?, ?)')
      .run(session.id, interaction.user.id, checkedInAt);
    const updated = ctx.db.prepare(`
      UPDATE sessions SET checkin_count = checkin_count + 1, last_checkin_at = ?
      WHERE id = ? AND status = 'active'
    `).run(checkedInAt, session.id);
    return updated.changes
      ? { recorded: true, count: current.checkin_count + 1, lastCheckinAt: checkedInAt, startedAt: current.started_at }
      : { recorded: false, reason: 'ended' };
  })();
  if (!result.recorded) {
    return interaction.editReply({
      content: result.reason === 'limit'
        ? 'The session check-in counter reached its safe limit.'
        : result.reason === 'duplicate'
          ? 'You have already checked in for this session.'
        : 'This session has ended.',
    });
  }
  try {
    await updateSessionCheckinPanel(interaction, ctx.db, session, result);
  } catch (error) {
    console.error(`Could not update check-in count for session #${session.id}:`, error.message);
    return interaction.editReply({
      content: `Your check-in was recorded (${result.count.toLocaleString('en-US')} total), but I could not refresh the session panel.`,
    });
  }
  return interaction.editReply({
    content: `You are checked in! **Check-ins:** ${result.count.toLocaleString('en-US')}.`,
  });
}

async function handleSessionPanelButton(interaction, ctx, routedCustomId = interaction.customId) {
  const checkinRewardMatch = routedCustomId.match(/^gv:session_checkin_reward:(\d{1,12})$/);
  if (checkinRewardMatch) {
    const sessionId = Number(checkinRewardMatch[1]);
    const session = ctx.db.prepare(`
      SELECT id, channel_id, message_id, name, reward_amount, started_at, panel_config_json
      FROM sessions WHERE id = ? AND status = 'active'
    `).get(sessionId);
    if (!session) return interaction.reply({ content: 'This session has ended.', ephemeral: true });
    if (interaction.channelId !== session.channel_id || interaction.message?.id !== session.message_id) {
      return interaction.reply({ content: 'This button is not attached to the active session announcement.', ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    let panelConfig = null;
    try {
      panelConfig = session.panel_config_json ? JSON.parse(session.panel_config_json) : null;
    } catch (error) {
      console.error(`Could not read Quick Start configuration for session #${session.id}:`, error);
      return interaction.editReply({
        content: 'This session configuration could not be read. No check-in or reward was recorded; please contact staff.',
      });
    }
    if (panelConfig?.requireReaction) {
      const reactionHelpers = require('./customPanels');
      const gate = reactionHelpers.parseReactionMessageTarget(
        interaction.guildId ?? config.SERVER_ID,
        panelConfig.reactionMessageLink,
        panelConfig.requiredReactionEmoji,
      );
      if (!gate) {
        console.error(`Quick Start session #${session.id} has an invalid saved reaction requirement.`);
        return interaction.editReply({
          content: 'This session’s reaction requirement is misconfigured. No check-in or reward was recorded; please contact staff.',
        });
      }
      let verification;
      try {
        verification = await reactionHelpers.verifyRequiredReaction(interaction, gate);
      } catch (error) {
        console.error(`Could not verify Quick Start reaction for session #${session.id}:`, error);
        return interaction.editReply({
          content: 'I could not verify the required reaction right now. No check-in or reward was recorded; please try again later.',
        });
      }
      if (verification.error) return interaction.editReply({ content: verification.error });
      if (!verification.reacted) {
        return interaction.editReply(reactionHelpers.reactionClaimPromptPayload(gate));
      }
    }
    const result = checkInAndClaimSessionReward(ctx.db, sessionId, interaction.user.id);
    if (!result.recorded) {
      return interaction.editReply({
        content: result.reason === 'duplicate'
          ? 'You have already checked in for this session.'
          : result.reason === 'balance-limit'
            ? 'Your wallet is at its safe balance limit; your check-in and reward were not recorded.'
            : result.reason === 'limit'
              ? 'The session check-in counter reached its safe limit.'
              : 'This session has ended.',
      });
    }

    try {
      await updateSessionCheckinPanel(interaction, ctx.db, session, result);
    } catch (error) {
      console.error(`Could not update check-in count for session #${session.id}:`, error.message);
      return interaction.editReply({
        content: `Your check-in was recorded (${result.count.toLocaleString('en-US')} total), but I could not refresh the session panel.`,
      });
    }

    const economy = require('./economy');
    const currencyName = economy.getEconomySettings(ctx.db).currencyName;
    const rewardMessage = result.rewardAmount
      ? ` You received **$${new Intl.NumberFormat('en-US').format(result.rewardAmount)} ${currencyName}**.`
      : result.rewardAlreadyClaimed
        ? ' Your reward for this session was already claimed.'
        : '';
    return interaction.editReply({
      content: `${result.alreadyCheckedIn ? 'You were already checked in.' : 'You are checked in!'} **Check-ins:** ${result.count.toLocaleString('en-US')}.${rewardMessage}`,
      allowedMentions: { parse: [] },
    });
  }

  const extraMatch = routedCustomId.match(/^gv:session_extra:(\d+):(reply|dm|action):(\d+)$/);
  if (extraMatch) {
    const [, sessionId, type, rawIndex] = extraMatch;
    const defaults = getSessionQuickStartDefaults(ctx.db);
    const extra = defaults.extraButtons[Number(rawIndex)];
    if (!extra || (type !== 'action' && extra.type !== type)) {
      return interaction.reply({ content: 'This session button is no longer available.', ephemeral: true });
    }
    const session = ctx.db.prepare('SELECT * FROM sessions WHERE id = ? AND status = ?').get(Number(sessionId), 'active');
    if (!session) return interaction.reply({ content: 'This session has ended.', ephemeral: true });
    if (type === 'action') {
      if (!extra.action_type || typeof extra.action_value !== 'string') {
        return interaction.reply({ content: 'This session action is no longer configured.', ephemeral: true });
      }
      if (extra.action_type === 'panel' && extra.action_value === 'checkin') {
        return recordSessionCheckin(interaction, ctx, session);
      }
      return require('./customPanels').executePanelAction(
        interaction,
        ctx,
        extra.action_type,
        extra.action_value,
        `session:${sessionId}:${rawIndex}`,
      );
    }
    if (type === 'dm') {
      try {
        await interaction.user.send({ content: extra.target, allowedMentions: { parse: [] } });
        return interaction.reply({ content: 'I sent you a private message.', ephemeral: true });
      } catch {
        return interaction.reply({ content: 'I could not send you a DM. Check your server privacy settings.', ephemeral: true });
      }
    }
    return interaction.reply({ content: extra.target, ephemeral: true, allowedMentions: { parse: [] } });
  }
  if (routedCustomId === 'gv:session_panel:quick-start') {
    const host = await fetchGuildMember(interaction.guild, interaction.user.id);
    if (!host || !getStaffRoleName(host, ctx.db)) {
      return interaction.reply({ content: 'Starting a GV GR session is available to configured staff members only.', ephemeral: true });
    }
    if (ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) {
      return interaction.reply({ content: 'An RP session is already active. End it before starting another.', ephemeral: true });
    }
    const defaults = getSessionQuickStartDefaults(ctx.db);
    return publishSessionAnnouncement(interaction, ctx, host, defaults.name, defaults.description, defaults, true);
  }
  if (routedCustomId === 'gv:session_panel:start') {
    const host = await fetchGuildMember(interaction.guild, interaction.user.id);
    if (!host || !getStaffRoleName(host, ctx.db)) {
      return interaction.reply({ content: 'Starting a GV GR session is available to configured staff members only.', ephemeral: true });
    }
    if (ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) {
      return interaction.reply({ content: 'An RP session is already active. End it before starting another.', ephemeral: true });
    }
    return interaction.showModal(makeSessionPanelModal(interaction.user.id, ctx.db));
  }
  if (routedCustomId === 'gv:session_panel:end') return endSession(interaction, ctx);
  return null;
}

async function handleSessionPanelModal(interaction, ctx) {
  const match = interaction.customId.match(/^gv:session_panel_start:(\d{17,20})$/);
  if (!match) return null;
  if (match[1] !== interaction.user.id) return interaction.reply({ content: 'Only the staff member who opened this session form can submit it.', ephemeral: true });
  const host = await fetchGuildMember(interaction.guild, interaction.user.id);
  if (!host || !getStaffRoleName(host, ctx.db)) return interaction.reply({ content: 'Your configured GV GR staff role is required to start a session.', ephemeral: true });
  const name = interaction.fields.getTextInputValue('name').trim();
  const description = interaction.fields.getTextInputValue('description').trim();
  if (!name) return interaction.reply({ content: 'Enter a session name before publishing.', ephemeral: true });
  return publishSessionAnnouncement(interaction, ctx, host, name, description);
}

async function endSession(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const session = ctx.db.prepare("SELECT * FROM sessions WHERE status = 'active' ORDER BY id DESC LIMIT 1").get();
  if (!session) return interaction.reply({ content: 'There is no active RP session to end.', ephemeral: true });

  const endedAt = new Date().toISOString();
  const durationSeconds = Math.max(0, Math.floor((Date.parse(endedAt) - new Date(session.started_at).getTime()) / 1000));
  const claimed = ctx.db.prepare("UPDATE sessions SET ended_at = ?, duration_seconds = ?, status = 'completed' WHERE id = ? AND status = 'active'")
    .run(endedAt, durationSeconds, session.id);
  if (!claimed.changes) return interaction.reply({ content: 'This RP session was already ended.', ephemeral: true });

  const defaults = getSessionQuickStartDefaults(ctx.db);
  const endedPanel = sessionEndedPayload(ctx.db, { ...session, ended_at: endedAt, duration_seconds: durationSeconds });
  let originalUpdated = false;
  if (session.channel_id && session.message_id) {
    try {
      const channel = await interaction.client.channels.fetch(session.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(session.message_id) : null;
      if (message && message.author?.id === interaction.client.user?.id) {
        const payload = sessionEndedPayload(ctx.db, { ...session, ended_at: endedAt, duration_seconds: durationSeconds }, {
          buttonPosition: isComponentsV2Message(message) ? 'inside' : defaults.buttonPosition,
        });
        await message.edit(payload);
        originalUpdated = true;
      }
    } catch (error) {
      console.error(`Could not update session #${session.id} announcement:`, error.message);
    }
  }
  if (!originalUpdated) {
    await sendToChannel(interaction.client, getConfigValue(ctx.db, 'SESSION_CHANNEL_ID'), endedPanel);
  }
  return interaction.reply({ content: `Session #${session.id} ended. Duration: **${formatDuration(durationSeconds)}**.`, ephemeral: true });
}

async function setSessionPlayerCount(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const count = interaction.options.getInteger('count', true);
  if (!Number.isSafeInteger(count) || count < 0 || count > 10000) {
    return interaction.reply({ content: 'Enter a player count from 0 to 10,000.', ephemeral: true });
  }
  const session = ctx.db.prepare("SELECT * FROM sessions WHERE status = 'active' ORDER BY id DESC LIMIT 1").get();
  if (!session) return interaction.reply({ content: 'There is no active RP session to update.', ephemeral: true });

  ctx.db.prepare('UPDATE sessions SET display_player_count = ? WHERE id = ? AND status = ?')
    .run(count, session.id, 'active');
  let updatedAnnouncement = false;
  if (session.channel_id && session.message_id) {
    try {
      const channel = await interaction.client.channels.fetch(session.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(session.message_id) : null;
      if (!message || message.author?.id !== interaction.client.user?.id
        || (!message.embeds?.[0] && !isComponentsV2Message(message))) {
        throw new Error('The active session announcement is missing or is not owned by this bot.');
      }
      if (isComponentsV2Message(message)) {
        await updateComponentsV2PlayerCount(message, count);
      } else {
        const embed = EmbedBuilder.from(message.embeds[0]);
        const fields = [...(embed.data.fields ?? [])];
        const fieldIndex = fields.findIndex((field) => field.name === 'Players in game');
        const playerField = { name: 'Players in game', value: String(count), inline: true };
        if (fieldIndex === -1) fields.push(playerField);
        else fields[fieldIndex] = playerField;
        await message.edit({ embeds: [embed.setFields(fields)] });
      }
      updatedAnnouncement = true;
    } catch (error) {
      console.error(`Could not update the player count on session #${session.id}:`, error.message);
    }
  }

  const result = updatedAnnouncement
    ? `Updated the active session announcement to show **${count} players in game**.`
    : `Saved the count (**${count}**), but could not refresh the public announcement. Check its channel and bot permissions.`;
  return interaction.reply({ content: result, ephemeral: true });
}

async function sessionStatus(interaction, ctx) {
  const session = ctx.db.prepare("SELECT * FROM sessions WHERE status = 'active' ORDER BY id DESC LIMIT 1").get();
  if (!session) return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.info, '🎙️ RP Session Status', 'There is no active RP session.')], ephemeral: true });
  const participants = ctx.db.prepare('SELECT COUNT(*) AS count FROM session_participants WHERE session_id = ?').get(session.id).count;
  const elapsed = Math.max(0, Math.floor((Date.now() - new Date(session.started_at).getTime()) / 1000));
  const embed = makeEmbed(config.EMBED_COLORS.info, `🎙️ RP Session: ${session.name}`,
    `${session.description ? `${session.description}\n\n` : ''}**Host:** <@${session.host_id}>\n**Started:** ${unixTime(session.started_at)}\n**Duration:** ${formatDuration(elapsed)}\n**Staff Participating:** ${participants}${session.display_player_count === null ? '' : `\n**Players in game (manual):** ${session.display_player_count}`}`);
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

async function createEvent(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const name = interaction.options.getString('name', true).trim();
  const datetime = interaction.options.getString('datetime', true).trim();
  if (!/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(datetime)) {
    return interaction.reply({ content: 'Include a timezone in the date/time, such as `2026-10-04T18:00:00Z` or `2026-10-04T18:00:00-04:00`.', ephemeral: true });
  }
  const startsAtDate = new Date(datetime);
  if (!Number.isFinite(startsAtDate.getTime())) {
    return interaction.reply({ content: 'That date/time could not be read. Use an ISO 8601 date with a timezone.', ephemeral: true });
  }
  if (startsAtDate.getTime() <= Date.now()) {
    return interaction.reply({ content: 'Choose a future date/time for the event.', ephemeral: true });
  }

  const description = interaction.options.getString('description')?.trim() ?? '';
  const startsAt = startsAtDate.toISOString();
  const createdAt = new Date().toISOString();
  const result = ctx.db.prepare(`
    INSERT INTO events (name, description, host_id, host_name, starts_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(name, description, interaction.user.id, interaction.user.username, startsAt, createdAt);
  const eventId = Number(result.lastInsertRowid);
  const embed = makeEmbed(config.EMBED_COLORS.management, `🎉 ${name}`,
    `${description ? `${description}\n\n` : ''}**Host:** <@${interaction.user.id}>\n**When:** ${unixTime(startsAt)}\n**Event:** #${eventId}`)
    .setFooter({ text: 'GV GR Staff Event' })
    .setTimestamp(startsAtDate);
  const sent = await sendToChannel(interaction.client, getConfigValue(ctx.db, 'EVENT_CHANNEL_ID'), { embeds: [embed] });
  await logStaffAction(interaction.client, ctx.db, {
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🎉 Staff Event Created', `**${name}** • Host: <@${interaction.user.id}>\nWhen: ${unixTime(startsAt)}\nEvent #${eventId}`)],
  });
  return interaction.reply({ content: sent ? `Event #${eventId} scheduled and announced.` : `Event #${eventId} was saved, but I could not announce it. Check EVENT_CHANNEL_ID and my channel permissions.`, ephemeral: true });
}

async function listEvents(interaction, ctx) {
  const now = new Date().toISOString();
  const events = ctx.db.prepare(`
    SELECT id, name, host_id, starts_at, description FROM events
    WHERE status = 'scheduled' AND starts_at >= ? ORDER BY starts_at ASC LIMIT 10
  `).all(now);
  const description = events.length
    ? events.map((event) => `**#${event.id} • ${event.name}**\n${unixTime(event.starts_at)} • Host: <@${event.host_id}>${event.description ? `\n${event.description}` : ''}`).join('\n\n')
    : 'No upcoming events are scheduled.';
  return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.info, '🎉 Upcoming GV GR Events', description)], ephemeral: true });
}

async function cancelEvent(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const eventId = interaction.options.getInteger('id', true);
  const result = ctx.db.prepare("UPDATE events SET status = 'cancelled' WHERE id = ? AND status = 'scheduled'").run(eventId);
  if (!result.changes) return interaction.reply({ content: `Scheduled event #${eventId} was not found.`, ephemeral: true });
  const event = ctx.db.prepare('SELECT name FROM events WHERE id = ?').get(eventId);
  const embed = makeEmbed(config.EMBED_COLORS.error, 'Event Cancelled', `**${event.name}** • Event #${eventId}\nCancelled by <@${interaction.user.id}>.`);
  await sendToChannel(interaction.client, getConfigValue(ctx.db, 'EVENT_CHANNEL_ID'), { embeds: [embed] });
  await logStaffAction(interaction.client, ctx.db, { embeds: [embed] });
  return interaction.reply({ content: `Event #${eventId} cancelled.`, ephemeral: true });
}

async function handleOperationsCommand(interaction, ctx) {
  if (interaction.commandName === 'session') {
    const action = interaction.options.getSubcommand();
    if (action === 'configure') return configureSessionQuickStart(interaction, ctx);
    if (action === 'players') return setSessionPlayerCount(interaction, ctx);
    if (action === 'start') return startSessionCommand(interaction, ctx);
    if (action === 'end') return endSession(interaction, ctx);
    return sessionStatus(interaction, ctx);
  }
  if (interaction.commandName === 'event') {
    const action = interaction.options.getSubcommand();
    if (action === 'create') return createEvent(interaction, ctx);
    if (action === 'cancel') return cancelEvent(interaction, ctx);
    return listEvents(interaction, ctx);
  }
  return null;
}

async function handleSessionJoin(interaction, ctx, sessionId) {
  const member = await fetchGuildMember(interaction.guild, interaction.user.id);
  if (!member || !getStaffRoleName(member, ctx.db)) {
    return interaction.reply({ content: 'Joining RP sessions is available to configured staff members only.', ephemeral: true });
  }
  const session = ctx.db.prepare("SELECT id FROM sessions WHERE id = ? AND status = 'active'").get(sessionId);
  if (!session) return interaction.reply({ content: 'This RP session has ended or is no longer available.', ephemeral: true });
  const result = ctx.db.prepare(`
    INSERT OR IGNORE INTO session_participants (session_id, user_id, username, joined_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, interaction.user.id, interaction.user.username, new Date().toISOString());
  return interaction.reply({ content: result.changes ? 'You joined the RP session.' : 'You are already marked as participating in this session.', ephemeral: true });
}

function claimSessionReward(db, sessionId, userId, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Invalid session reward claim time.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    const session = db.prepare("SELECT name, reward_amount FROM sessions WHERE id = ? AND status = 'active'").get(sessionId);
    if (!session || !Number.isSafeInteger(session.reward_amount) || session.reward_amount < 1 || session.reward_amount > 1_000_000_000) {
      return { claimed: false, reason: 'unavailable' };
    }
    if (db.prepare('SELECT 1 FROM session_reward_claims WHERE session_id = ? AND user_id = ?').get(sessionId, userId)) {
      return { claimed: false, reason: 'duplicate' };
    }

    const economy = require('./economy');
    const account = economy.getWallet(db, userId, nowIso);
    const walletAfter = account.wallet_balance + session.reward_amount;
    const lifetimeAfter = account.lifetime_earnings + session.reward_amount;
    if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
      return { claimed: false, reason: 'balance-limit' };
    }
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
      .run(walletAfter, lifetimeAfter, userId);
    economy.recordEconomyTransaction(db, {
      userId,
      type: 'session_join_reward',
      amount: session.reward_amount,
      walletAfter,
      bankAfter: account.bank_balance,
      description: `RP session join reward: ${session.name}`,
      metadata: { sessionId },
      idempotencyKey: `session_join_reward:${sessionId}:${userId}`,
      now: nowIso,
    });
    db.prepare(`
      INSERT INTO session_reward_claims (session_id, user_id, amount, claimed_at)
      VALUES (?, ?, ?, ?)
    `).run(sessionId, userId, session.reward_amount, nowIso);
    return { claimed: true, amount: session.reward_amount, sessionName: session.name };
  })();
}

function checkInAndClaimSessionReward(db, sessionId, userId, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Invalid session check-in time.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    const session = db.prepare(`
      SELECT name, reward_amount, checkin_count, started_at
      FROM sessions WHERE id = ? AND status = 'active'
    `).get(sessionId);
    if (!session) return { recorded: false, reason: 'ended' };
    const previousCheckin = db.prepare('SELECT checked_in_at FROM session_checkins WHERE session_id = ? AND user_id = ?')
      .get(sessionId, userId);
    const previousClaim = db.prepare('SELECT 1 FROM session_reward_claims WHERE session_id = ? AND user_id = ?')
      .get(sessionId, userId);
    const rewardAvailable = Number.isSafeInteger(session.reward_amount)
      && session.reward_amount > 0 && session.reward_amount <= 1_000_000_000;
    if (previousCheckin && (!rewardAvailable || previousClaim)) {
      return { recorded: false, reason: 'duplicate' };
    }
    if (!previousCheckin && (!Number.isSafeInteger(session.checkin_count)
      || session.checkin_count >= Number.MAX_SAFE_INTEGER)) {
      return { recorded: false, reason: 'limit' };
    }

    let rewardAmount = 0;
    if (rewardAvailable && !previousClaim) {
      const economy = require('./economy');
      const account = economy.getWallet(db, userId, nowIso);
      const walletAfter = account.wallet_balance + session.reward_amount;
      const lifetimeAfter = account.lifetime_earnings + session.reward_amount;
      if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
        return { recorded: false, reason: 'balance-limit' };
      }
      db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
        .run(walletAfter, lifetimeAfter, userId);
      economy.recordEconomyTransaction(db, {
        userId,
        type: 'session_join_reward',
        amount: session.reward_amount,
        walletAfter,
        bankAfter: account.bank_balance,
        description: `RP session join reward: ${session.name}`,
        metadata: { sessionId },
        idempotencyKey: `session_join_reward:${sessionId}:${userId}`,
        now: nowIso,
      });
      db.prepare(`
        INSERT INTO session_reward_claims (session_id, user_id, amount, claimed_at)
        VALUES (?, ?, ?, ?)
      `).run(sessionId, userId, session.reward_amount, nowIso);
      rewardAmount = session.reward_amount;
    }

    if (!previousCheckin) {
      db.prepare('INSERT INTO session_checkins (session_id, user_id, checked_in_at) VALUES (?, ?, ?)')
        .run(sessionId, userId, nowIso);
      const updated = db.prepare(`
        UPDATE sessions
        SET checkin_count = checkin_count + 1, last_checkin_at = ?
        WHERE id = ? AND status = 'active'
      `).run(nowIso, sessionId);
      if (!updated.changes) return { recorded: false, reason: 'ended' };
    }
    return {
      recorded: true,
      count: session.checkin_count + Number(!previousCheckin),
      lastCheckinAt: previousCheckin?.checked_in_at ?? nowIso,
      startedAt: session.started_at,
      rewardAmount,
      rewardAlreadyClaimed: Boolean(previousClaim),
      alreadyCheckedIn: Boolean(previousCheckin),
    };
  })();
}

async function handleSessionReward(interaction, ctx, sessionId) {
  const session = ctx.db.prepare(`
    SELECT id, channel_id, message_id, reward_amount
    FROM sessions WHERE id = ? AND status = 'active'
  `).get(sessionId);
  if (!session || session.reward_amount < 1) {
    return interaction.reply({ content: 'This session reward is unavailable or the session has ended.', ephemeral: true });
  }
  if (interaction.channelId !== session.channel_id || interaction.message?.id !== session.message_id) {
    return interaction.reply({ content: 'This reward button is not attached to the active session announcement.', ephemeral: true });
  }

  const result = claimSessionReward(ctx.db, sessionId, interaction.user.id);
  if (!result.claimed) {
    if (result.reason === 'duplicate') {
      return interaction.reply({ content: 'You have already claimed this session’s join reward.', ephemeral: true });
    }
    if (result.reason === 'balance-limit') {
      return interaction.reply({ content: 'Your wallet is at its safe balance limit; this reward was not added.', ephemeral: true });
    }
    return interaction.reply({ content: 'This session reward is unavailable or the session has ended.', ephemeral: true });
  }

  const economy = require('./economy');
  const currencyName = economy.getEconomySettings(ctx.db).currencyName;
  const amount = new Intl.NumberFormat('en-US').format(result.amount);
  return interaction.reply({
    content: `You received **$${amount} ${currencyName}** for joining **${result.sessionName}**. This reward can only be claimed once per session.`,
    ephemeral: true,
    allowedMentions: { parse: [] },
  });
}

module.exports = {
  handleSessionPanelButton,
  handleSessionPanelModal,
  handleOperationsCommand,
  handleSessionJoin,
  makeSessionModal,
  makeSessionButtons,
  makeSessionPanelModal,
  normalizeSessionQuickStartName,
  sessionQuickStartTitle,
  sessionFooterText,
  sessionTemplateVariables,
  sessionVariableValues,
  renderSessionTemplate,
  getSessionQuickStartDefaults,
  quickStartSessionPayload,
  sessionEndedPayload,
  publishSessionAnnouncement,
  configureSessionQuickStart,
  submitSessionModal,
  claimSessionReward,
  checkInAndClaimSessionReward,
  handleSessionReward,
  setSessionPlayerCount,
};