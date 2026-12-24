const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ChannelSelectMenuBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../../config');
const {
  fetchGuildMember,
  getConfigValue,
  getStaffRoleName,
  logStaffAction,
  makeEmbed,
  setConfigValue,
  unixTime,
  validId,
} = require('../utils/discord');
const { applyPanelButtonPosition } = require('../utils/panelLayout');
const { ensureManagement } = require('./staff');

const draftLifetimeMs = 15 * 60 * 1000;
const templateLabels = {
  session_started: 'Session Started',
  upcoming_session: 'Upcoming Session',
  special_event: 'Special Event',
  custom: 'Custom Announcement',
};

function templateMenu(draftId) {
  return [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`gv:ann:template:${draftId}`)
    .setPlaceholder('Choose an announcement template')
    .addOptions(
      { label: 'Session Started', value: 'session_started', description: 'Announce a live RP session' },
      { label: 'Upcoming Session', value: 'upcoming_session', description: 'Share details for a future session' },
      { label: 'Special Event', value: 'special_event', description: 'Announce a special event' },
      { label: 'Custom Announcement', value: 'custom', description: 'Start with an empty announcement' },
    ))];
}

function newDraftData(hostId = null) {
  return {
    template: null,
    hostId,
    title: '',
    description: '',
    imageUrl: '',
    color: '#4388D1',
    sections: [],
    buttons: [],
    destinationChannelId: null,
    mentionEveryone: false,
    buttonPosition: 'outside',
    imageDividerEnabled: false,
    buttonDividerEnabled: false,
  };
}

function createDraft(db, actorId, hostId = null, now = Date.now()) {
  const id = randomUUID().replaceAll('-', '');
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + draftLifetimeMs).toISOString();
  db.prepare(`
    INSERT INTO announcement_drafts (id, actor_id, data_json, status, created_at, expires_at)
    VALUES (?, ?, ?, 'draft', ?, ?)
  `).run(id, actorId, JSON.stringify(newDraftData(hostId)), createdAt, expiresAt);
  return id;
}

function getDraft(db, id) {
  if (!/^[a-f0-9]{32}$/.test(id ?? '')) return null;
  const row = db.prepare('SELECT * FROM announcement_drafts WHERE id = ?').get(id);
  if (!row) return null;
  return { ...row, data: JSON.parse(row.data_json) };
}

function saveDraft(db, draft) {
  db.prepare('UPDATE announcement_drafts SET data_json = ? WHERE id = ? AND status = \'draft\'')
    .run(JSON.stringify(draft.data), draft.id);
}

function announcementDefaultsKey(template) {
  return `ANNOUNCEMENT_DEFAULTS_${template.toUpperCase()}`;
}

function applySavedTemplateDefaults(db, template, data) {
  const saved = getConfigValue(db, announcementDefaultsKey(template));
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return data;
  const merged = { ...data, ...saved, template };
  return validateDraft(merged).length ? data : merged;
}

function templateData(template, data, ctx) {
  const result = { ...data, template };
  const sessionChannel = getConfigValue(ctx.db, 'SESSION_CHANNEL_ID');
  const eventChannel = getConfigValue(ctx.db, 'EVENT_CHANNEL_ID');

  if (template === 'session_started') {
    const defaults = require('./operations').getSessionQuickStartDefaults(ctx.db);
    const launch = {
      type: 'link',
      label: defaults.buttonUrl ? defaults.buttonUrlLabel : 'Launch Greenville RP',
      emoji: defaults.buttonUrl ? defaults.buttonUrlEmoji : '🎮',
      target: defaults.buttonUrl ?? '',
      optional: true,
    };
    return {
      ...result,
      title: defaults.name,
      description: defaults.description,
      imageUrl: defaults.imageUrl ?? '',
      color: defaults.colorHex,
      destinationChannelId: sessionChannel,
      buttons: [launch],
      sessionFooter: defaults.footer,
      sessionRewardAmount: defaults.rewardAmount,
    };
  }
  const launch = { type: 'link', label: 'Launch Greenville RP', emoji: '🎮', target: '', optional: true };
  if (template === 'upcoming_session') {
    return applySavedTemplateDefaults(ctx.db, template, {
      ...result,
      title: '📅 Upcoming RP Session',
      description: 'A Greenville RP session is coming up. Add the date, time, host, and any details before publishing.',
      destinationChannelId: sessionChannel,
      buttons: [launch, ...(validId(sessionChannel) ? [{ type: 'channel', label: 'View Session Channel', emoji: '📍', target: sessionChannel }] : [])],
    });
  }
  if (template === 'special_event') {
    return applySavedTemplateDefaults(ctx.db, template, {
      ...result,
      title: '🎉 Special Greenville RP Event',
      description: 'Join us for a special Greenville RP event. Add the event time and details before publishing.',
      destinationChannelId: eventChannel,
      buttons: validId(eventChannel) ? [{ type: 'channel', label: 'View Event Channel', emoji: '📍', target: eventChannel }] : [],
    });
  }
  return applySavedTemplateDefaults(ctx.db, template, {
    ...result,
    title: '',
    description: '',
    imageUrl: '',
    color: '#4388D1',
    sections: [],
    buttons: [],
    destinationChannelId: getConfigValue(ctx.db, 'STAFF_ANNOUNCEMENT_CHANNEL_ID'),
  });
}

async function openAnnouncementManager(interaction, ctx, { hostId = null, authorized = false } = {}) {
  if (!authorized && !await ensureManagement(interaction, ctx.db)) return;
  if (hostId) {
    const host = await fetchGuildMember(interaction.guild, hostId);
    if (!host || !getStaffRoleName(host, ctx.db)) {
      return interaction.reply({ content: 'The session host must be a current member of a configured staff role.', ephemeral: true });
    }
  }
  const id = createDraft(ctx.db, interaction.user.id, hostId);
  return interaction.reply({
    content: 'Choose a template to start building your announcement. Saved defaults are shared with all managers and prefill future drafts. This draft expires after 15 minutes.',
    components: templateMenu(id),
    ephemeral: true,
  });
}

function isHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > 512) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function parseColor(value) {
  if (!/^#?[0-9a-f]{6}$/i.test(value ?? '')) return null;
  return Number.parseInt(value.replace(/^#/, ''), 16);
}

function parseSections(value) {
  if (!value.trim()) return [];
  return value.split('\n').map((line) => {
    const separator = line.indexOf('|');
    if (separator < 0) return { name: 'Details', value: line.trim() };
    return { name: line.slice(0, separator).trim(), value: line.slice(separator + 1).trim() };
  }).filter((section) => section.value);
}

function customButtonLimit(data) {
  if (data.template !== 'session_started') return 5;
  return 4;
}

function emojiIsValid(value) {
  if (!value) return true;
  if (value.length > 100 || /\s/.test(value)) return false;
  if (/^<(a?):[A-Za-z0-9_]{2,32}:\d{17,20}>$/.test(value)) return true;
  return /\p{Extended_Pictographic}/u.test(value);
}

function validateDraft(data) {
  const errors = [];
  if (!data.title.trim() && data.template !== 'session_started') errors.push('Add an embed title before publishing.');
  if (data.title.length > 256) errors.push('Embed titles must be 256 characters or fewer.');
  if (data.description.length > 4096) errors.push('Descriptions must be 4,096 characters or fewer.');
  if (data.imageUrl && !isHttpsUrl(data.imageUrl)) errors.push('Header images must use a valid HTTPS URL.');
  if (parseColor(data.color) === null) errors.push('Embed color must be a six-digit HEX value, such as #4388D1.');
  if (data.sections.length + (data.template === 'session_started' ? 3 : 0) > 25) {
    errors.push(`This embed can contain at most ${data.template === 'session_started' ? 22 : 25} additional sections.`);
  }
  for (const section of data.sections) {
    if (!section.name.trim() || section.name.length > 256) errors.push('Section headings must contain 1 to 256 characters.');
    if (!section.value.trim() || section.value.length > 1024) errors.push('Section text must contain 1 to 1,024 characters.');
  }
  const buttonLimit = customButtonLimit(data);
  if (data.buttons.length > buttonLimit) {
    errors.push(`This template supports at most ${buttonLimit} custom buttons${data.template === 'session_started' ? ' plus its session controls' : ''}.`);
  }
  for (const button of data.buttons) {
    if (!button.label?.trim() || button.label.length > 80) errors.push('Button labels must contain 1 to 80 characters.');
    if (!emojiIsValid(button.emoji ?? '')) errors.push(`The emoji on “${button.label || 'a button'}” is not valid.`);
    if (!['link', 'channel', 'role', 'private', 'reward', 'feature'].includes(button.type)) errors.push(`“${button.label || 'A button'}” has an unsupported action.`);
    if (button.type === 'link' && button.target && !isHttpsUrl(button.target)) errors.push(`“${button.label}” must use a valid HTTPS URL.`);
    if (button.type === 'channel' && !validId(button.target)) errors.push(`Choose a valid channel destination for “${button.label}”.`);
    if (button.type === 'role' && !validId(button.target)) errors.push(`Choose a valid role destination for “${button.label}”.`);
    if (button.type === 'private' && (!button.message?.trim() || button.message.length > 2000)) {
      errors.push(`“${button.label}” needs a private message of 1–2,000 characters.`);
    }
    if (button.type === 'reward' && (!Number.isSafeInteger(button.amount) || button.amount < 1 || button.amount > 1_000_000_000
      || !Number.isSafeInteger(button.cooldownMinutes) || button.cooldownMinutes < 1 || button.cooldownMinutes > 10080)) {
      errors.push(`“${button.label}” needs a reward from 1 to 1,000,000,000 and a cooldown from 1 to 10,080 minutes.`);
    }
    if (button.type === 'feature') {
      if (!button.action?.trim()) {
        errors.push(`“${button.label}” needs a Custom Panel feature action.`);
      } else if (!require('./customPanels').isSupportedFeatureAction(button.action)) {
        errors.push(`“${button.label}” has an unsupported Custom Panel feature action.`);
      }
    }
  }
  const embedCharacters = data.title.length + data.description.length
    + data.sections.reduce((total, section) => total + section.name.length + section.value.length, 0)
    + (data.template === 'session_started' ? 100 : 0);
  if (embedCharacters > 6000) errors.push('The combined embed text must be 6,000 characters or fewer.');
  return [...new Set(errors)];
}

function setButtonEmoji(button, emoji) {
  if (!emoji) return button;
  const custom = emoji.match(/^<(a?):([A-Za-z0-9_]{2,32}):(\d{17,20})>$/);
  return button.setEmoji(custom
    ? { id: custom[3], name: custom[2], animated: custom[1] === 'a' }
    : { name: emoji });
}

function buildAnnouncementEmbed(data, { guildId, sessionId, startedAt } = {}) {
  const embed = data.template === 'session_started' && !data.title.trim()
    ? new EmbedBuilder().setColor(parseColor(data.color) ?? config.EMBED_COLORS.info).setDescription(data.description || ' ')
    : makeEmbed(parseColor(data.color) ?? config.EMBED_COLORS.info,
      data.title || 'Untitled Announcement', data.description || ' ');
  if (data.imageUrl && isHttpsUrl(data.imageUrl)) embed.setImage(data.imageUrl);
  if (data.template === 'session_started') {
    const hostValue = data.hostId ? `<@${data.hostId}>` : 'Host not selected';
    embed.addFields(
      { name: 'Host', value: hostValue, inline: true },
      { name: 'Started', value: startedAt ? unixTime(startedAt) : 'At publication', inline: true },
    );
    if (sessionId) embed.addFields({ name: 'Session', value: `#${sessionId}`, inline: true });
  }
  if (data.sections.length) embed.addFields(...data.sections);
  embed.setFooter({ text: data.template === 'session_started' && data.sessionFooter
    ? data.sessionFooter
    : `GV GR • ${templateLabels[data.template] ?? 'Custom Announcement'}` });
  if (data.template === 'session_started' && sessionId) {
    embed.setFooter({
      text: require('./operations').sessionFooterText(data.sessionFooter, 0, null, startedAt),
    });
  }
  return embed;
}

function buildCustomButtons(data, draftId, guildId) {
  return data.buttons.flatMap((item, index) => {
    if (item.type === 'link' && !item.target) return [];
    let button = new ButtonBuilder().setLabel(item.label);
    button = setButtonEmoji(button, item.emoji ?? '');
    if (item.type === 'link') {
      return [button.setStyle(ButtonStyle.Link).setURL(item.target)];
    }
    if (item.type === 'channel') {
      return [button.setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${guildId}/${item.target}`)];
    }
    if (item.type === 'role') {
      return [button.setStyle(ButtonStyle.Secondary).setCustomId(`gv:ann:role:${draftId}:${item.target}`)];
    }
    if (item.type === 'private') {
      return [button.setStyle(ButtonStyle.Primary).setCustomId(`gv:ann:private:${draftId}:${index}`)];
    }
    if (item.type === 'reward') {
      return [button.setStyle(ButtonStyle.Success).setCustomId(`gv:ann:reward:${draftId}:${index}`)];
    }
    if (item.type === 'feature') {
      return [button.setStyle(ButtonStyle.Primary).setCustomId(`gv:ann:feature:${draftId}:${index}`)];
    }
    return [];
  });
}

function buildAnnouncementComponents(data, draftId, guildId, { preview = false, sessionId = null } = {}) {
  const buttons = buildCustomButtons(data, draftId, guildId);
  if (data.template === 'session_started') {
    const checkin = new ButtonBuilder()
      .setCustomId(preview ? 'gv:ann:preview_checkin' : `gv:session_checkin_reward:${sessionId}`)
      .setLabel('Check in')
      .setEmoji('💵')
      .setStyle(ButtonStyle.Success)
      .setDisabled(preview);
    buttons.push(checkin);
  }
  return buttons.length ? [new ActionRowBuilder().addComponents(...buttons.slice(0, 5))] : [];
}

function announcementLayoutPayload(draft) {
  const data = draft.data;
  return {
    content: 'Choose how the announcement panel should be laid out.',
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:ann:layout_position:${draft.id}`)
        .setPlaceholder('Button placement')
        .addOptions([
          { label: 'Inside the panel', value: 'inside', default: data.buttonPosition === 'inside' },
          { label: 'Outside the panel', value: 'outside', default: data.buttonPosition !== 'inside' },
        ])),
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:ann:layout_image_divider:${draft.id}`)
        .setPlaceholder('Divider after image')
        .addOptions([
          { label: 'Show divider', value: 'on', default: Boolean(data.imageDividerEnabled) },
          { label: 'No divider', value: 'off', default: !data.imageDividerEnabled },
        ])),
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:ann:layout_button_divider:${draft.id}`)
        .setPlaceholder('Divider before buttons')
        .addOptions([
          { label: 'Show divider', value: 'on', default: Boolean(data.buttonDividerEnabled) },
          { label: 'No divider', value: 'off', default: !data.buttonDividerEnabled },
        ])),
      new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`gv:ann:edit:${draft.id}`)
        .setLabel('Back to Editor')
        .setStyle(ButtonStyle.Secondary)),
    ],
    ephemeral: true,
  };
}

function buttonTargetSummary(button) {
  if (button.type === 'link') return button.target || 'URL not set';
  if (button.type === 'channel') return `<#${button.target}>`;
  if (button.type === 'role') return `<@&${button.target}>`;
  if (button.type === 'private') return 'Private DM';
  if (button.type === 'feature') return button.action || 'Feature action not set';
  return `${button.amount} reward • ${button.cooldownMinutes} min cooldown`;
}

function editorPayload(draft) {
  const data = draft.data;
  const destination = data.destinationChannelId ? `<#${data.destinationChannelId}>` : 'Not selected';
  const pending = data.buttons.filter((button) => button.type === 'link' && !button.target).length;
  const buttonSummary = data.buttons.length
    ? data.buttons.map((button, index) => `${index + 1}. ${button.emoji ? `${button.emoji} ` : ''}**${button.label}** · ${buttonTargetSummary(button)}`).join('\n')
    : 'No custom buttons';
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`gv:ann:edit:${draft.id}`)
    .setPlaceholder('Choose what to edit')
    .addOptions(
      { label: 'Edit title, description, image, and color', value: 'content' },
      { label: 'Edit additional sections', value: 'sections' },
      { label: 'Manage buttons', value: 'buttons' },
      { label: 'Add a button', value: 'add_button' },
      { label: 'Choose panel layout', value: 'layout' },
      { label: 'Set destination channel', value: 'destination' },
      { label: `Toggle @everyone (${data.mentionEveryone ? 'on' : 'off'})`, value: 'mention' },
    );
  const controls = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:ann:add_button:${draft.id}`).setLabel('Add Button').setEmoji('➕').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:ann:preview:${draft.id}`).setLabel('Preview').setEmoji('👁️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:ann:publish:${draft.id}`).setLabel('Review & Publish').setEmoji('📣').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`gv:ann:save_defaults:${draft.id}`).setLabel('Save as Default').setEmoji('💾').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:ann:cancel:${draft.id}`).setLabel('Discard').setStyle(ButtonStyle.Danger),
    ),
    new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`gv:ann:action_guide:${draft.id}`)
      .setLabel('Button Action Guide')
      .setEmoji('📖')
      .setStyle(ButtonStyle.Secondary)),
  ];
  return {
    content: `**${templateLabels[data.template] ?? 'Announcement'} draft** · Expires in 15 minutes`,
    embeds: [makeEmbed(config.EMBED_COLORS.info, data.title || 'Untitled Announcement',
      `**Destination:** ${destination}\n**@everyone:** ${data.mentionEveryone ? 'Enabled' : 'Disabled'}\n**Buttons:**\n${buttonSummary}${pending ? `\n\n${pending} optional link button(s) need a URL or can be removed.` : ''}`)],
    components: [new ActionRowBuilder().addComponents(menu), ...controls],
    ephemeral: true,
  };
}

function editorButtonMenu(draft) {
  const options = [
    { label: 'Add link button', value: 'add_link', description: 'Open an HTTPS destination.' },
    { label: 'Add channel button', value: 'add_channel', description: 'Link to a text channel in this server.' },
    { label: 'Add role contact button', value: 'add_role', description: 'Grant an eligible server role.' },
    { label: 'Add private DM button', value: 'add_private', description: 'Send a private message to the clicker.' },
    { label: 'Add economy reward button', value: 'add_reward', description: 'Give a cooldown-limited economy reward.' },
    { label: 'Add custom panel feature', value: 'add_feature', description: 'Run a supported Custom Panel feature action.' },
  ];
  draft.data.buttons.forEach((button, index) => {
    options.push({ label: `Edit ${index + 1}: ${button.label}`.slice(0, 100), value: `edit_${index}` });
    options.push({ label: `Remove ${index + 1}: ${button.label}`.slice(0, 100), value: `remove_${index}` });
  });
  const select = new StringSelectMenuBuilder()
    .setCustomId(`gv:ann:buttons:${draft.id}`)
    .setPlaceholder('Add, edit, or remove a button')
    .addOptions(options.slice(0, 25));
  return {
    content: `**Button editor** · ${draft.data.buttons.length} of ${customButtonLimit(draft.data)} custom buttons`,
    embeds: [],
    components: [
      new ActionRowBuilder().addComponents(select),
      new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`gv:ann:edit:${draft.id}`).setLabel('Back to Editor').setStyle(ButtonStyle.Secondary)),
    ],
    ephemeral: true,
  };
}

function announcementButtonGuidePayload() {
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.info, '📖 Announcement Button Guide',
      '**Link** — opens a valid HTTPS URL.\n**Channel** — links to a text channel in this server.\n**Role contact** — grants the selected eligible role (the bot needs Manage Roles and a higher role).\n**Private DM** — sends the configured message only to the person who clicks.\n**Economy reward** — grants the configured amount after its per-user cooldown.\n\nUse **Add Button** or **Choose what to edit → Add a button** to start with a supported preset. You can edit or remove buttons from **Manage buttons**.')],
    ephemeral: true,
  };
}

function editorModal(draft, type, buttonIndex = null) {
  const data = draft.data;
  if (type === 'content') {
    const modal = new ModalBuilder().setCustomId(`gv:ann:content:${draft.id}`).setTitle('Edit Announcement');
    const fields = [
      ['title', 'Embed title', TextInputStyle.Short, 256, data.title],
      ['description', 'Description', TextInputStyle.Paragraph, 4000, data.description],
      ['image', 'Header image HTTPS URL (optional)', TextInputStyle.Short, 500, data.imageUrl],
      ['color', 'Embed color HEX, e.g. #4388D1', TextInputStyle.Short, 7, data.color],
    ];
    return modal.addComponents(...fields.map(([id, label, style, maxLength, value]) => {
      const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style)
        .setMaxLength(maxLength).setRequired(false);
      const placeholders = {
        title: 'Example: Community Update.',
        description: 'Include the key announcement details.',
        image: 'https://example.com/announcement.png',
        color: 'Example: #4388D1.',
      };
      input.setPlaceholder(placeholders[id]);
      if (value) input.setValue(value.slice(0, maxLength));
      return new ActionRowBuilder().addComponents(input);
    }));
  }
  if (type === 'sections') {
    const value = data.sections.map((section) => `${section.name} | ${section.value}`).join('\n');
    const input = new TextInputBuilder().setCustomId('sections').setLabel('One section per line: Heading | Text')
      .setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(false)
      .setPlaceholder('Example: Rules | Follow the server rules.');
    if (value) input.setValue(value.slice(0, 4000));
    return new ModalBuilder().setCustomId(`gv:ann:sections:${draft.id}`).setTitle('Edit Additional Sections')
      .addComponents(new ActionRowBuilder().addComponents(input));
  }
  const current = buttonIndex === null ? null : data.buttons[buttonIndex];
  const buttonType = current?.type ?? type;
  const buttonLabel = new TextInputBuilder().setCustomId('label').setLabel('Button label')
    .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true).setPlaceholder('Example: Read the rules.');
  const emoji = new TextInputBuilder().setCustomId('emoji').setLabel('Emoji (optional)')
    .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(false).setPlaceholder('Example: 📋.');
  if (current?.label) buttonLabel.setValue(current.label);
  if (current?.emoji) emoji.setValue(current.emoji);
  const rows = [new ActionRowBuilder().addComponents(buttonLabel), new ActionRowBuilder().addComponents(emoji)];
  if (buttonType === 'link') {
    const url = new TextInputBuilder().setCustomId('url').setLabel('HTTPS URL (blank skips this button)')
      .setStyle(TextInputStyle.Short).setMaxLength(512).setRequired(false).setPlaceholder('https://example.com/page');
    if (current?.target) url.setValue(current.target);
    rows.push(new ActionRowBuilder().addComponents(url));
  } else if (buttonType === 'private') {
    const message = new TextInputBuilder().setCustomId('message').setLabel('Private DM message')
      .setStyle(TextInputStyle.Paragraph).setMaxLength(2000).setRequired(true)
      .setPlaceholder('This text will be sent only to the person who clicks the button.');
    if (current?.message) message.setValue(current.message);
    rows.push(new ActionRowBuilder().addComponents(message));
  } else if (buttonType === 'reward') {
    const amount = new TextInputBuilder().setCustomId('amount').setLabel('Reward amount (whole number)')
      .setStyle(TextInputStyle.Short).setMaxLength(10).setRequired(true).setValue(String(current?.amount ?? 100));
    const cooldown = new TextInputBuilder().setCustomId('cooldown').setLabel('Cooldown in minutes (1-10080)')
      .setStyle(TextInputStyle.Short).setMaxLength(5).setRequired(true).setValue(String(current?.cooldownMinutes ?? 60));
    rows.push(new ActionRowBuilder().addComponents(amount), new ActionRowBuilder().addComponents(cooldown));
  } else if (buttonType === 'feature') {
    const action = new TextInputBuilder().setCustomId('action').setLabel('Custom Panel feature action')
    .setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(true)
    .setPlaceholder('Example: wallet, support_ticket, vehicle_mine');
    if (current?.action) action.setValue(current.action);
    rows.push(new ActionRowBuilder().addComponents(action));
  }
  const action = buttonIndex === null ? `add_${buttonType}` : `edit_${buttonIndex}`;
  return new ModalBuilder().setCustomId(`gv:ann:button:${draft.id}:${action}`).setTitle('Edit Announcement Button')
    .addComponents(...rows);
}

function response(payload) {
  return { ...payload, ephemeral: true };
}

async function replyOrUpdate(interaction, payload) {
  const messageFlags = interaction.message?.flags;
  const messageIsComponentsV2 = typeof messageFlags?.has === 'function'
    ? messageFlags.has(MessageFlags.IsComponentsV2)
    : Boolean((Number(messageFlags?.bitfield ?? messageFlags ?? 0) & MessageFlags.IsComponentsV2) !== 0);
  if (messageIsComponentsV2 && !(payload.flags & MessageFlags.IsComponentsV2)) {
    payload = applyPanelButtonPosition(payload, 'inside', { compactText: true });
  }
  if (interaction.deferred && typeof interaction.editReply === 'function') return interaction.editReply(payload);
  if (interaction.replied && typeof interaction.followUp === 'function') return interaction.followUp(response(payload));
  if (typeof interaction.update === 'function' && interaction.message) return interaction.update(payload);
  return interaction.reply(response(payload));
}

async function requireDraft(interaction, ctx, draftId) {
  if (!await ensureManagement(interaction, ctx.db)) return null;
  const draft = getDraft(ctx.db, draftId);
  if (!draft) {
    await replyOrUpdate(interaction, { content: 'This announcement draft was not found. Open the manager again to start a new draft.', components: [], embeds: [] });
    return null;
  }
  if (draft.actor_id !== interaction.user.id) {
    await replyOrUpdate(interaction, { content: 'This announcement draft belongs to another manager.', components: [], embeds: [] });
    return null;
  }
  if (draft.expires_at <= new Date().toISOString()) {
    ctx.db.prepare("UPDATE announcement_drafts SET status = 'expired' WHERE id = ? AND status = 'draft'").run(draft.id);
    await replyOrUpdate(interaction, { content: 'This announcement draft expired. Open the manager again to start a new draft.', components: [], embeds: [] });
    return null;
  }
  if (draft.status !== 'draft') {
    await replyOrUpdate(interaction, { content: draft.status === 'published'
      ? 'This announcement has already been published.'
      : 'This announcement draft can no longer be changed.', components: [], embeds: [] });
    return null;
  }
  return draft;
}

function buttonSelectionPrompt(draft, targetType) {
  const label = new TextInputBuilder().setCustomId('label').setLabel('Button label')
    .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true).setPlaceholder('Example: Read the rules.');
  const emoji = new TextInputBuilder().setCustomId('emoji').setLabel('Emoji (optional)')
    .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(false).setPlaceholder('Example: 📋.');
  return new ModalBuilder().setCustomId(`gv:ann:button:${draft.id}:add_${targetType}`).setTitle('Add Announcement Button')
    .addComponents(new ActionRowBuilder().addComponents(label), new ActionRowBuilder().addComponents(emoji));
}

function previewPayload(draft, guildId) {
  const data = draft.data;
  const announcementButtons = buildAnnouncementComponents(data, draft.id, guildId, { preview: true });
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:ann:edit:${draft.id}`).setLabel('Edit').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gv:ann:publish:${draft.id}`).setLabel('Publish').setEmoji('📣').setStyle(ButtonStyle.Primary),
  );
  let payload = {
    content: `**Preview** · ${templateLabels[data.template] ?? 'Announcement'} · Destination: ${data.destinationChannelId ? `<#${data.destinationChannelId}>` : 'not selected'}${data.mentionEveryone ? ' · @everyone enabled' : ''}`,
    embeds: [buildAnnouncementEmbed(data, { guildId })],
    components: [...announcementButtons, controls],
    ephemeral: true,
  };
  payload = applyPanelButtonPosition(payload, draft.data.buttonPosition ?? 'outside', {
    headerImageUrl: draft.data.imageUrl ?? '',
    headerImageAltText: '',
    headerImagePosition: 'top',
    imageDividerEnabled: Boolean(draft.data.imageDividerEnabled),
    buttonDividerEnabled: Boolean(draft.data.buttonDividerEnabled),
  });
  payload.ephemeral = true;
  return payload;
}

function confirmationPayload(draft, guildId) {
  const payload = {
    content: `Confirm publishing this announcement to <#${draft.data.destinationChannelId}>?${draft.data.mentionEveryone ? ' This will notify @everyone.' : ''}`,
    embeds: [buildAnnouncementEmbed(draft.data, { guildId })],
    components: [
      ...buildAnnouncementComponents(draft.data, draft.id, guildId, { preview: true }),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:ann:confirm:${draft.id}`).setLabel('Confirm Publish').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`gv:ann:edit:${draft.id}`).setLabel('Edit').setStyle(ButtonStyle.Secondary),
      ),
    ],
    ephemeral: true,
  };
  return applyPanelButtonPosition(payload, draft.data.buttonPosition ?? 'outside', {
    headerImageUrl: draft.data.imageUrl ?? '',
    headerImageAltText: '',
    headerImagePosition: 'top',
    imageDividerEnabled: Boolean(draft.data.imageDividerEnabled),
    buttonDividerEnabled: Boolean(draft.data.buttonDividerEnabled),
  });
}

function applyButton(data, pending, target = '') {
  const button = { ...pending, target };
  if (pending.index === null) data.buttons.push(button);
  else data.buttons[pending.index] = button;
  delete data.pendingButton;
}

function saveSessionStartedDefaults(db, data) {
  if (data.template !== 'session_started') throw new Error('Only Session Started announcements can be saved as defaults.');
  const errors = validateDraft(data);
  const launch = data.buttons.find((button) => button.type === 'link');
  const rewardAmount = Number(data.sessionRewardAmount ?? 0);
  if (!Number.isSafeInteger(rewardAmount) || rewardAmount < 0 || rewardAmount > 1_000_000_000) {
    errors.push('The saved session join reward is invalid.');
  }
  if (errors.length) throw new Error(errors.join('\n'));

  for (const [key, value] of [
    ['SESSION_QUICK_START_NAME', data.title.trim()],
    ['SESSION_QUICK_START_DESCRIPTION', data.description],
    ['SESSION_QUICK_START_IMAGE_URL', data.imageUrl || null],
    ['SESSION_QUICK_START_COLOR', data.color.startsWith('#') ? data.color.toUpperCase() : `#${data.color.toUpperCase()}`],
    ['SESSION_QUICK_START_FOOTER', data.sessionFooter ?? ''],
    ['SESSION_QUICK_START_IMAGE_ALT_TEXT', ''],
    ['SESSION_QUICK_START_BUTTON_URL', launch?.target || null],
    ['SESSION_QUICK_START_BUTTON_URL_LABEL', launch?.label ?? 'Open Greenville RP'],
    ['SESSION_QUICK_START_BUTTON_URL_EMOJI', launch?.emoji ?? '🎮'],
    ['SESSION_QUICK_START_REWARD_AMOUNT', rewardAmount],
  ]) setConfigValue(db, key, value);
}

function saveAnnouncementTemplateDefaults(db, data) {
  if (data.template === 'session_started') return saveSessionStartedDefaults(db, data);
  if (!['upcoming_session', 'special_event', 'custom'].includes(data.template)) {
    throw new Error('Choose a supported announcement template before saving defaults.');
  }
  const errors = validateDraft(data);
  if (errors.length) throw new Error(errors.join('\n'));
  setConfigValue(db, announcementDefaultsKey(data.template), {
    title: data.title.trim(),
    description: data.description,
    imageUrl: data.imageUrl || '',
    color: data.color.startsWith('#') ? data.color.toUpperCase() : `#${data.color.toUpperCase()}`,
    sections: data.sections,
    buttons: data.buttons,
    destinationChannelId: data.destinationChannelId,
    mentionEveryone: Boolean(data.mentionEveryone),
  });
}

async function handleTemplateSelect(interaction, ctx, draft) {
  const template = interaction.values[0];
  if (!templateLabels[template]) {
    return replyOrUpdate(interaction, { content: 'Choose one of the available announcement templates.', components: [] });
  }
  if (template === 'session_started' && ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) {
    return replyOrUpdate(interaction, { content: 'A session is already active. End it before creating another Session Started announcement.', components: [] });
  }
  draft.data = templateData(template, draft.data, ctx);
  saveDraft(ctx.db, draft);
  if (template === 'session_started' && !draft.data.hostId) {
    const hostSelect = new UserSelectMenuBuilder().setCustomId(`gv:ann:host:${draft.id}`)
      .setPlaceholder('Choose the session host').setMinValues(1).setMaxValues(1);
    return replyOrUpdate(interaction, {
      content: 'Choose the staff member hosting this session.',
      embeds: [],
      components: [new ActionRowBuilder().addComponents(hostSelect)],
    });
  }
  return replyOrUpdate(interaction, editorPayload(draft));
}

async function handleEditorSelect(interaction, ctx, draft) {
  const selection = interaction.values[0];
  if (selection === 'content') return interaction.showModal(editorModal(draft, 'content'));
  if (selection === 'sections') return interaction.showModal(editorModal(draft, 'sections'));
  if (selection === 'buttons') return replyOrUpdate(interaction, editorButtonMenu(draft));
  if (selection === 'add_button') return replyOrUpdate(interaction, editorButtonMenu(draft));
  if (selection === 'layout') return replyOrUpdate(interaction, announcementLayoutPayload(draft));
  if (selection === 'destination') {
    const channelMenu = new ChannelSelectMenuBuilder().setCustomId(`gv:ann:destination:${draft.id}`)
      .setPlaceholder('Choose the announcement channel').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setMinValues(1).setMaxValues(1);
    return replyOrUpdate(interaction, {
      content: 'Select the destination channel.', embeds: [],
      components: [new ActionRowBuilder().addComponents(channelMenu), new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:ann:edit:${draft.id}`).setLabel('Back to Editor').setStyle(ButtonStyle.Secondary),
      )],
    });
  }
  if (selection === 'mention') {
    draft.data.mentionEveryone = !draft.data.mentionEveryone;
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, editorPayload(draft));
  }
  return replyOrUpdate(interaction, { content: 'That editor option is not recognized.', components: [] });
}

async function handleButtonMenu(interaction, ctx, draft) {
  const selection = interaction.values[0];
  if (selection.startsWith('remove_')) {
    const index = Number(selection.slice('remove_'.length));
    if (!Number.isSafeInteger(index) || !draft.data.buttons[index]) {
      return replyOrUpdate(interaction, { content: 'That button is no longer available.', components: [] });
    }
    draft.data.buttons.splice(index, 1);
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, editorButtonMenu(draft));
  }
  const isEdit = selection.startsWith('edit_');
  const index = isEdit ? Number(selection.slice('edit_'.length)) : null;
  if (isEdit && (!Number.isSafeInteger(index) || !draft.data.buttons[index])) {
    return replyOrUpdate(interaction, { content: 'That button is no longer available.', components: [] });
  }
  const type = isEdit ? draft.data.buttons[index].type : selection.slice('add_'.length);
  if (!['link', 'channel', 'role', 'private', 'reward', 'feature'].includes(type)) {
    return replyOrUpdate(interaction, { content: 'Choose a supported button action.', components: [] });
  }
  const limit = customButtonLimit(draft.data);
  if (!isEdit && draft.data.buttons.length >= limit) {
    return replyOrUpdate(interaction, { content: `This template already has the maximum of ${limit} custom buttons.`, components: [] });
  }
  return interaction.showModal(editorModal(draft, type, index));
}

async function getDestination(interaction, ctx, data) {
  if (!validId(data.destinationChannelId)) return { error: 'Select a destination channel before publishing.' };
  let channel;
  try {
    channel = await interaction.client.channels.fetch(data.destinationChannelId);
  } catch {
    return { error: 'The destination channel could not be found.' };
  }
  if (!channel || channel.guildId !== interaction.guild.id || !channel.isTextBased() || !channel.send) {
    return { error: 'Choose a text channel in this server.' };
  }
  const botMember = interaction.guild.members.me;
  const permissions = botMember && channel.permissionsFor(botMember);
  if (!permissions || !permissions.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return { error: 'I need View Channel, Send Messages, and Embed Links permissions in the destination channel.' };
  }
  if (data.mentionEveryone && !permissions.has(PermissionFlagsBits.MentionEveryone)) {
    return { error: 'I need Mention Everyone permission in the destination channel to send this notification.' };
  }
  return { channel };
}

async function validateButtonDestinations(interaction, data) {
  for (const button of data.buttons) {
    if (button.type === 'channel') {
      try {
        const channel = await interaction.guild.channels.fetch(button.target);
        if (!channel || !channel.isTextBased()) return `Choose a text channel for “${button.label}”.`;
      } catch {
        return `The channel for “${button.label}” could not be found.`;
      }
    }
    if (button.type === 'role') {
      try {
        const role = await interaction.guild.roles.fetch(button.target);
        if (!role) return `The role for “${button.label}” could not be found.`;
      } catch {
        return `The role for “${button.label}” could not be found.`;
      }
    }
  }
  return null;
}

async function publishAnnouncement(interaction, ctx, draft) {
  const errors = validateDraft(draft.data);
  if (errors.length) {
    return replyOrUpdate(interaction, { content: errors.join('\n'), embeds: [], components: [
      new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`gv:ann:edit:${draft.id}`).setLabel('Edit Draft').setStyle(ButtonStyle.Secondary)),
    ] });
  }
  const destination = await getDestination(interaction, ctx, draft.data);
  if (destination.error) return replyOrUpdate(interaction, { content: destination.error, embeds: [], components: [] });
  const buttonDestinationError = await validateButtonDestinations(interaction, draft.data);
  if (buttonDestinationError) return replyOrUpdate(interaction, { content: buttonDestinationError, embeds: [], components: [] });

  let host;
  if (draft.data.template === 'session_started') {
    host = await fetchGuildMember(interaction.guild, draft.data.hostId);
    if (!host || !getStaffRoleName(host, ctx.db)) {
      return replyOrUpdate(interaction, { content: 'The selected session host no longer has a configured staff role.', embeds: [], components: [] });
    }
    if (ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) {
      return replyOrUpdate(interaction, { content: 'Another RP session is already active. This announcement was not published.', embeds: [], components: [] });
    }
  }

  const claimed = ctx.db.prepare("UPDATE announcement_drafts SET status = 'publishing' WHERE id = ? AND actor_id = ? AND status = 'draft'")
    .run(draft.id, interaction.user.id);
  if (!claimed.changes) {
    return replyOrUpdate(interaction, { content: 'This draft has already been submitted and cannot be published twice.', embeds: [], components: [] });
  }

  let sessionId = null;
  let startedAt = null;
  if (host) {
    startedAt = new Date().toISOString();
    try {
      const createSession = ctx.db.transaction(() => {
        if (ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) throw new Error('An RP session is already active.');
        const rewardAmount = Number.isSafeInteger(draft.data.sessionRewardAmount)
          && draft.data.sessionRewardAmount > 0 && draft.data.sessionRewardAmount <= 1_000_000_000
          ? draft.data.sessionRewardAmount : 0;
        const result = ctx.db.prepare(`
          INSERT INTO sessions (name, description, host_id, host_name, started_at, reward_amount)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(draft.data.title.trim() || 'Greenville RP Session', draft.data.description, host.id, host.user.username, startedAt, rewardAmount);
        const id = Number(result.lastInsertRowid);
        ctx.db.prepare('INSERT INTO session_participants (session_id, user_id, username, joined_at) VALUES (?, ?, ?, ?)')
          .run(id, host.id, host.user.username, startedAt);
        return id;
      });
      sessionId = createSession();
    } catch (error) {
      ctx.db.prepare("UPDATE announcement_drafts SET status = 'failed' WHERE id = ?").run(draft.id);
      return replyOrUpdate(interaction, { content: `The session could not be started: ${error.message}`, embeds: [], components: [] });
    }
  }

  let payload = {
    content: draft.data.mentionEveryone ? '@everyone' : undefined,
    allowedMentions: { parse: draft.data.mentionEveryone ? ['everyone'] : [] },
    embeds: [buildAnnouncementEmbed(draft.data, { guildId: interaction.guild.id, sessionId, startedAt })],
    components: buildAnnouncementComponents(draft.data, draft.id, interaction.guild.id, { sessionId }),
  };
  if (sessionId) {
    if (payload.content) {
      const embed = payload.embeds[0];
      embed.setDescription(`@everyone\n\n${embed.data.description ?? ''}`);
      payload.content = undefined;
    }
    const defaults = require('./operations').getSessionQuickStartDefaults(ctx.db);
    payload = applyPanelButtonPosition(payload, draft.data.buttonPosition ?? defaults.buttonPosition, {
      headerImageUrl: draft.data.imageUrl ?? '',
      headerImageAltText: defaults.imageUrl === draft.data.imageUrl ? defaults.headerImageAltText : '',
      headerImagePosition: defaults.headerImagePosition,
      imageDividerEnabled: draft.data.imageDividerEnabled ?? defaults.imageDividerEnabled,
      buttonDividerEnabled: draft.data.buttonDividerEnabled ?? defaults.buttonDividerEnabled,
      compactText: defaults.compactText,
    });
  } else {
    payload = applyPanelButtonPosition(payload, draft.data.buttonPosition ?? 'outside', {
      headerImageUrl: draft.data.imageUrl ?? '',
      headerImageAltText: '',
      headerImagePosition: 'top',
      imageDividerEnabled: Boolean(draft.data.imageDividerEnabled),
      buttonDividerEnabled: Boolean(draft.data.buttonDividerEnabled),
    });
  }
  let message;
  try {
    message = await destination.channel.send(payload);
  } catch (error) {
    ctx.db.prepare("UPDATE announcement_drafts SET status = 'failed' WHERE id = ? AND status = 'publishing'").run(draft.id);
    console.error('Could not publish announcement:', error.message);
    return replyOrUpdate(interaction, { content: 'The announcement could not be delivered. This draft is locked to prevent an accidental duplicate; open a new draft to retry.', embeds: [], components: [] });
  }

  ctx.db.prepare(`
    UPDATE announcement_drafts SET status = 'published', channel_id = ?, message_id = ? WHERE id = ?
  `).run(message.channelId, message.id, draft.id);
  if (sessionId) {
    ctx.db.prepare('UPDATE sessions SET channel_id = ?, message_id = ? WHERE id = ?')
      .run(message.channelId, message.id, sessionId);
  }
  const logEmbed = makeEmbed(config.EMBED_COLORS.management, '📣 Announcement Published',
    `**${draft.data.title}**\nPosted by <@${interaction.user.id}> in <#${message.channelId}>.`);
  logStaffAction(interaction.client, ctx.db, { embeds: [logEmbed] }).catch(() => {});
  return replyOrUpdate(interaction, { content: `Announcement published in <#${message.channelId}>.`, embeds: [], components: [] });
}

async function handleButtonInteraction(interaction, ctx, draft) {
  const [,, action] = interaction.customId.split(':');
  if (action === 'preview') return replyOrUpdate(interaction, previewPayload(draft, interaction.guild.id));
  if (action === 'edit') return replyOrUpdate(interaction, editorPayload(draft));
  if (action === 'add_button') return replyOrUpdate(interaction, editorButtonMenu(draft));
  if (action === 'action_guide') return interaction.reply(response(announcementButtonGuidePayload()));
  if (action === 'save_defaults') {
    try {
      saveAnnouncementTemplateDefaults(ctx.db, draft.data);
    } catch (error) {
      return replyOrUpdate(interaction, { content: `Announcement defaults were not saved: ${error.message}`, embeds: [], components: [] });
    }
    return replyOrUpdate(interaction, {
      ...editorPayload(draft),
      content: `${templateLabels[draft.data.template] ?? 'Announcement'} defaults saved for all managers. New drafts will use this content.`,
    });
  }
  if (action === 'publish') {
    const errors = validateDraft(draft.data);
    if (errors.length) return replyOrUpdate(interaction, {
      content: errors.join('\n'), embeds: [],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`gv:ann:edit:${draft.id}`).setLabel('Edit Draft').setStyle(ButtonStyle.Secondary))],
    });
    const destination = await getDestination(interaction, ctx, draft.data);
    if (destination.error) return replyOrUpdate(interaction, { content: destination.error, embeds: [], components: [] });
    const buttonError = await validateButtonDestinations(interaction, draft.data);
    if (buttonError) return replyOrUpdate(interaction, { content: buttonError, embeds: [], components: [] });
    return replyOrUpdate(interaction, confirmationPayload(draft, interaction.guild.id));
  }
  if (action === 'confirm') return publishAnnouncement(interaction, ctx, draft);
  if (action === 'cancel') {
    ctx.db.prepare("UPDATE announcement_drafts SET status = 'cancelled' WHERE id = ? AND status = 'draft'").run(draft.id);
    return replyOrUpdate(interaction, { content: 'Announcement draft discarded.', embeds: [], components: [] });
  }
  return replyOrUpdate(interaction, { content: 'That announcement control is not recognized.', embeds: [], components: [] });
}

async function handleSelectInteraction(interaction, ctx, draft) {
  const customId = interaction.customId;
  if (customId.startsWith('gv:ann:layout_position:')) {
    const position = interaction.values[0];
    if (!['inside', 'outside'].includes(position)) return replyOrUpdate(interaction, { content: 'Choose inside or outside button placement.', components: [] });
    draft.data.buttonPosition = position;
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, announcementLayoutPayload(draft));
  }
  if (customId.startsWith('gv:ann:layout_image_divider:')) {
    draft.data.imageDividerEnabled = interaction.values[0] === 'on';
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, announcementLayoutPayload(draft));
  }
  if (customId.startsWith('gv:ann:layout_button_divider:')) {
    draft.data.buttonDividerEnabled = interaction.values[0] === 'on';
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, announcementLayoutPayload(draft));
  }
  if (customId.startsWith('gv:ann:template:')) return handleTemplateSelect(interaction, ctx, draft);
  if (customId.startsWith('gv:ann:host:')) {
    const hostId = interaction.values[0];
    const host = await fetchGuildMember(interaction.guild, hostId);
    if (!host || !getStaffRoleName(host, ctx.db)) {
      return replyOrUpdate(interaction, { content: 'Choose a current member of a configured staff role.', components: [] });
    }
    draft.data.hostId = hostId;
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, editorPayload(draft));
  }
  if (customId.startsWith('gv:ann:destination:')) {
    const channelId = interaction.values[0];
    const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      return replyOrUpdate(interaction, { content: 'Choose a text channel in this server.', components: [] });
    }
    draft.data.destinationChannelId = channelId;
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, editorPayload(draft));
  }
  if (customId.startsWith('gv:ann:buttonchannel:') || customId.startsWith('gv:ann:buttonrole:')) {
    const target = interaction.values[0];
    if (!draft.data.pendingButton) return replyOrUpdate(interaction, { content: 'That button edit expired.', components: [] });
    applyButton(draft.data, draft.data.pendingButton, target);
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, editorPayload(draft));
  }
  if (customId.startsWith('gv:ann:edit:')) return handleEditorSelect(interaction, ctx, draft);
  if (customId.startsWith('gv:ann:buttons:')) return handleButtonMenu(interaction, ctx, draft);
  return replyOrUpdate(interaction, { content: 'That announcement selection is not recognized.', components: [] });
}

async function handleModalSubmit(interaction, ctx, draft) {
  const [, , type] = interaction.customId.split(':');
  if (type === 'content') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description');
    const imageUrl = interaction.fields.getTextInputValue('image').trim();
    const color = interaction.fields.getTextInputValue('color').trim().toUpperCase();
    if (title.length > 256 || description.length > 4096 || (imageUrl && !isHttpsUrl(imageUrl)) || parseColor(color) === null) {
      return interaction.reply(response({ content: 'Check the title, description, HTTPS image URL, and six-digit HEX color, then submit again.' }));
    }
    draft.data.title = title;
    draft.data.description = description;
    draft.data.imageUrl = imageUrl;
    draft.data.color = color.startsWith('#') ? color : `#${color}`;
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, editorPayload(draft));
  }
  if (type === 'sections') {
    const sections = parseSections(interaction.fields.getTextInputValue('sections'));
    if (sections.length > 25 || sections.some((section) => !section.name || section.name.length > 256 || !section.value || section.value.length > 1024)) {
      return interaction.reply(response({ content: 'Use up to 25 sections. Each heading must be 1–256 characters and each section text 1–1,024 characters.' }));
    }
    draft.data.sections = sections;
    saveDraft(ctx.db, draft);
    return replyOrUpdate(interaction, editorPayload(draft));
  }
  if (type === 'button') {
    const action = interaction.customId.split(':').at(-1);
    const editing = action.startsWith('edit_');
    const index = editing ? Number(action.slice(5)) : null;
    const targetType = editing ? draft.data.buttons[index]?.type : action.slice(4);
    if (!['link', 'channel', 'role', 'private', 'reward', 'feature'].includes(targetType) || (editing && !draft.data.buttons[index])) {
      return interaction.reply(response({ content: 'That button edit is no longer available.' }));
    }
    const label = interaction.fields.getTextInputValue('label').trim();
    const emoji = interaction.fields.getTextInputValue('emoji').trim();
    if (!label || label.length > 80 || !emojiIsValid(emoji)) {
      return interaction.reply(response({ content: 'Enter a button label of 1–80 characters and a valid optional emoji.' }));
    }
    const pending = { index, type: targetType, label, emoji, target: editing ? draft.data.buttons[index].target : '' };
    if (targetType === 'link') {
      const url = interaction.fields.getTextInputValue('url').trim();
      if (url && !isHttpsUrl(url)) return interaction.reply(response({ content: 'Button links must use a valid HTTPS URL.' }));
      applyButton(draft.data, pending, url);
      saveDraft(ctx.db, draft);
      return replyOrUpdate(interaction, editorPayload(draft));
    }
    if (targetType === 'private') {
      const message = interaction.fields.getTextInputValue('message').trim();
      if (!message || message.length > 2000) {
        return interaction.reply(response({ content: 'Enter a private DM message of 1–2,000 characters.' }));
      }
      applyButton(draft.data, { ...pending, message });
      saveDraft(ctx.db, draft);
      return replyOrUpdate(interaction, editorPayload(draft));
    }
    if (targetType === 'reward') {
      const amount = Number(interaction.fields.getTextInputValue('amount').trim());
      const cooldownMinutes = Number(interaction.fields.getTextInputValue('cooldown').trim());
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000_000
        || !Number.isSafeInteger(cooldownMinutes) || cooldownMinutes < 1 || cooldownMinutes > 10080) {
        return interaction.reply(response({ content: 'Enter a whole-number reward from 1 to 1,000,000,000 and a cooldown from 1 to 10,080 minutes.' }));
      }
      applyButton(draft.data, { ...pending, amount, cooldownMinutes });
      saveDraft(ctx.db, draft);
      return replyOrUpdate(interaction, editorPayload(draft));
    }
    if (targetType === 'feature') {
      const action = interaction.fields.getTextInputValue('action').trim();
      if (!require('./customPanels').isSupportedFeatureAction(action)) {
        return interaction.reply(response({ content: 'Choose a supported Custom Panel feature action.' }));
      }
      applyButton(draft.data, { ...pending, action });
      saveDraft(ctx.db, draft);
      return replyOrUpdate(interaction, editorPayload(draft));
    }
    draft.data.pendingButton = pending;
    saveDraft(ctx.db, draft);
    const selector = targetType === 'channel'
      ? new ChannelSelectMenuBuilder().setCustomId(`gv:ann:buttonchannel:${draft.id}`).setPlaceholder('Choose a text channel')
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(1).setMaxValues(1)
      : new RoleSelectMenuBuilder().setCustomId(`gv:ann:buttonrole:${draft.id}`).setPlaceholder('Choose a role').setMinValues(1).setMaxValues(1);
    return replyOrUpdate(interaction, {
      content: targetType === 'channel' ? 'Choose the channel this button should open.' : 'Choose the role this contact button should reference.',
      embeds: [], components: [new ActionRowBuilder().addComponents(selector)],
    });
  }
  return interaction.reply(response({ content: 'That announcement form is not recognized.' }));
}

async function handleRoleButton(interaction, ctx) {
  const [, , , draftId, roleId] = interaction.customId.split(':');
  const draft = getDraft(ctx.db, draftId);
  const roleConfigured = draft?.status === 'published'
    && draft.data.buttons.some((button) => button.type === 'role' && button.target === roleId);
  const role = roleConfigured ? await interaction.guild.roles.fetch(roleId).catch(() => null) : null;
  if (!role) return interaction.reply(response({ content: 'This role contact action is no longer available.' }));
  if (!interaction.guild.members.me?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    return interaction.reply({ content: 'I need the Manage Roles permission to grant this role.', ephemeral: true });
  }
  if (interaction.guild.members.me.roles.highest.comparePositionTo(role) <= 0) {
    return interaction.reply({ content: 'My highest role must be above this role to grant it.', ephemeral: true });
  }
  try {
    const member = interaction.member ?? await interaction.guild.members.fetch(interaction.user.id);
    await member.roles.add(role, `Announcement role button ${draftId}`);
  } catch (error) {
    console.error(`Could not grant announcement role ${roleId}:`, error.message);
    return interaction.reply({ content: 'I could not grant that role. Check the bot permissions and role position.', ephemeral: true });
  }
  return interaction.reply({ content: `Role granted: <@&${roleId}>`, allowedMentions: { parse: [] }, ephemeral: true });
}

function publishedButtonDraft(db, draftId, buttonIndex, expectedType) {
  const draft = getDraft(db, draftId);
  const button = draft?.data?.buttons?.[buttonIndex];
  if (!draft || draft.status !== 'published' || button?.type !== expectedType) return null;
  return { draft, button };
}

async function handlePrivateMessageButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:ann:private:([a-f0-9]{32}):(\d{1,2})$/);
  if (!match) return interaction.reply(response({ content: 'This private message button is invalid.' }));
  const action = publishedButtonDraft(ctx.db, match[1], Number(match[2]), 'private');
  if (!action?.button.message?.trim()) return interaction.reply(response({ content: 'This private message is no longer available.' }));
  if (interaction.message && (interaction.message.id !== action.draft.message_id
    || interaction.channelId !== action.draft.channel_id)) {
    return interaction.reply(response({ content: 'This private message button is no longer active.' }));
  }
  try {
    await interaction.user.send({ content: action.button.message, allowedMentions: { parse: [] } });
  } catch (error) {
    console.error(`Could not DM announcement message to ${interaction.user.id}:`, error.message);
    return interaction.reply(response({ content: 'I could not send you a DM. Check that you allow direct messages from this server, then try again.' }));
  }
  return interaction.reply(response({ content: 'I sent you a private message.' }));
}

function claimPublishedReward(db, draftId, buttonIndex, userId, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Invalid reward claim time.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    const action = publishedButtonDraft(db, draftId, buttonIndex, 'reward');
    if (!action || !Number.isSafeInteger(action.button.amount) || action.button.amount < 1 || action.button.amount > 1_000_000_000
      || !Number.isSafeInteger(action.button.cooldownMinutes) || action.button.cooldownMinutes < 1 || action.button.cooldownMinutes > 10080) {
      return { claimed: false, reason: 'unavailable' };
    }
    const { button } = action;
    const cooldownMs = button.cooldownMinutes * 60_000;
    const previous = db.prepare(`
      SELECT claimed_at FROM announcement_button_claims
      WHERE announcement_id = ? AND button_index = ? AND user_id = ?
    `).get(draftId, buttonIndex, userId);
    if (previous) {
      const lastClaimAt = Date.parse(previous.claimed_at);
      if (!Number.isFinite(lastClaimAt)) throw new Error('Stored announcement reward cooldown is invalid.');
      const nextClaimAt = new Date(lastClaimAt + cooldownMs);
      if (nowDate < nextClaimAt) return { claimed: false, reason: 'cooldown', nextClaimAt };
    }
    const economy = require('./economy');
    const account = economy.getWallet(db, userId, nowIso);
    const walletAfter = account.wallet_balance + button.amount;
    const lifetimeAfter = account.lifetime_earnings + button.amount;
    if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
      return { claimed: false, reason: 'balance-limit' };
    }
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
      .run(walletAfter, lifetimeAfter, userId);
    economy.recordEconomyTransaction(db, {
      userId,
      type: 'announcement_reward',
      amount: button.amount,
      walletAfter,
      bankAfter: account.bank_balance,
      description: `Announcement reward: ${button.label}`,
      metadata: { announcementId: draftId, buttonIndex },
      now: nowIso,
    });
    db.prepare(`
      INSERT INTO announcement_button_claims (announcement_id, button_index, user_id, claimed_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(announcement_id, button_index, user_id) DO UPDATE SET claimed_at = excluded.claimed_at
    `).run(draftId, buttonIndex, userId, nowIso);
    return { claimed: true, amount: button.amount, nextClaimAt: new Date(nowDate.getTime() + cooldownMs) };
  })();
}

async function handleRewardButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:ann:reward:([a-f0-9]{32}):(\d{1,2})$/);
  if (!match) return interaction.reply(response({ content: 'This reward button is invalid.' }));
  const buttonIndex = Number(match[2]);
  const action = publishedButtonDraft(ctx.db, match[1], buttonIndex, 'reward');
  if (!action) return interaction.reply(response({ content: 'This reward is no longer available.' }));
  if (interaction.message && (interaction.message.id !== action.draft.message_id
    || interaction.channelId !== action.draft.channel_id)) {
    return interaction.reply(response({ content: 'This reward button is no longer active.' }));
  }
  const result = claimPublishedReward(ctx.db, match[1], buttonIndex, interaction.user.id);
  if (!result.claimed) {
    if (result.reason === 'cooldown') {
      const readyAt = Math.floor(result.nextClaimAt.getTime() / 1000);
      return interaction.reply(response({ content: `You have already claimed this reward. You can claim again <t:${readyAt}:R>.` }));
    }
    if (result.reason === 'balance-limit') {
      return interaction.reply(response({ content: 'Your wallet is at its safe balance limit; this reward was not added.' }));
    }
    return interaction.reply(response({ content: 'This reward is no longer available.' }));
  }
  const currency = require('./economy').getEconomySettings(ctx.db).currencyName;
  const formattedAmount = new Intl.NumberFormat('en-US').format(result.amount);
  const nextClaim = Math.floor(result.nextClaimAt.getTime() / 1000);
  return interaction.reply(response({ content: `You received **${formattedAmount} ${currency}**. You can claim this reward again <t:${nextClaim}:R>.` }));
}

async function handleAnnouncementManagerInteraction(interaction, ctx) {
  const featureMatch = interaction.customId.match(/^gv:ann:feature:([a-f0-9]{32}):(\d{1,2})$/);
  if (featureMatch) {
    const [, draftId, indexText] = featureMatch;
    const draft = getDraft(ctx.db, draftId);
    const index = Number(indexText);
    const button = draft?.status === 'published' ? draft.data.buttons[index] : null;
    if (!button || button.type !== 'feature' || !button.action) {
      return interaction.reply({ content: 'This feature action is no longer available.', ephemeral: true });
    }
    if (!require('./customPanels').isSupportedFeatureAction(button.action)) {
      return interaction.reply({ content: 'This feature action is not supported.', ephemeral: true });
    }
    return require('./customPanels').executePanelAction(interaction, ctx, 'feature', button.action, interaction.customId, draftId);
  }
  if (interaction.customId.startsWith('gv:ann:role:')) return handleRoleButton(interaction, ctx);
  if (interaction.customId.startsWith('gv:ann:private:')) return handlePrivateMessageButton(interaction, ctx);
  if (interaction.customId.startsWith('gv:ann:reward:')) return handleRewardButton(interaction, ctx);
  if (/^gv:ann:open(?::|$)/.test(interaction.customId)) return openAnnouncementManager(interaction, ctx);
  if (/^gv:ann:(?:publish|confirm):/.test(interaction.customId)
    && !interaction.deferred
    && !interaction.replied
    && typeof interaction.deferUpdate === 'function') {
    await interaction.deferUpdate();
  }
  const parts = interaction.customId.split(':');
  const draftId = parts[3];
  const draft = await requireDraft(interaction, ctx, draftId);
  if (!draft) return null;
  if (interaction.isButton()) return handleButtonInteraction(interaction, ctx, draft);
  if (interaction.isModalSubmit()) return handleModalSubmit(interaction, ctx, draft);
  return handleSelectInteraction(interaction, ctx, draft);
}

module.exports = {
  buildAnnouncementComponents,
  buildAnnouncementEmbed,
  claimPublishedReward,
  createDraft,
  handleAnnouncementManagerInteraction,
  isHttpsUrl,
  openAnnouncementManager,
  parseColor,
  parseSections,
  saveSessionStartedDefaults,
  saveAnnouncementTemplateDefaults,
  templateData,
  templateLabels,
  templateMenu,
  validateDraft,
};