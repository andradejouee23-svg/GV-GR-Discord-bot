const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ChannelSelectMenuBuilder,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { makeEmbed } = require('../utils/discord');

const buttonStyles = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};
const featureActionGuide = [
  {
    name: 'Economy actions',
    actions: [
      ['wallet', 'Show your wallet privately.'],
      ['work', 'Claim a reward with your enabled Town Job role.'],
      ['bank', 'Open private deposit and withdrawal controls.'],
      ['shop', 'Browse and buy available shop products.'],
      ['games', 'Open the economy games menu.'],
      ['leaderboard', 'Show the server economy leaderboard.'],
      ['transactions', 'Show your transaction history.'],
      ['give_money', 'Manager-only wallet credit or debit with a required audit reason.'],
      ['daily', 'Claim your daily reward.'],
      ['inventory', 'Show your purchased products.'],
      ['transfer', 'Start a private player-to-player transfer.'],
      ['delivery', 'Start a Delivery Rush game.'],
      ['tickets', 'View and pay your citations privately.'],
    ],
  },
  {
    name: 'Vehicles',
    actions: [
      ['vehicle_register', 'Open the vehicle registration form.'],
      ['vehicle_mine', 'Show your registered vehicles privately.'],
    ],
  },
];
const featureActions = new Set(featureActionGuide.flatMap(({ actions }) => actions.map(([value]) => value)));
const navigablePanels = new Set(['economy', 'economy_daily', 'shop', 'townjobs', 'vehicle']);
const panelActionGuide = [
  ['panel:economy', 'Open the Economy Panel.'],
  ['panel:economy_daily', 'Open the daily Economy Panel.'],
  ['panel:shop', 'Open the Economy Shop panel.'],
  ['panel:townjobs', 'Open the Town Jobs panel.'],
  ['panel:vehicle', 'Open the Vehicle Registration panel.'],
];

function makeId() {
  return randomUUID().replaceAll('-', '');
}

function panelLayoutPayload(panel, notice = '') {
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, `⚙️ ${panel.name} • Layout`,
      `${notice ? `${notice}\n\n` : ''}Choose button placement, divider visibility, and standard image display or accessible alt text. Add or edit the image description with **Edit Image**.`)],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:layout_position:${panel.panel_id}`)
        .setPlaceholder('Button placement')
        .addOptions([
          { label: 'Inside the panel', value: 'inside', default: panel.button_position === 'inside' },
          { label: 'Outside the panel', value: 'outside', default: panel.button_position !== 'inside' },
        ])),
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:layout_divider:${panel.panel_id}`)
        .setPlaceholder('Divider')
        .addOptions([
          { label: 'Show divider', value: 'on', default: Boolean(panel.divider_enabled) },
          { label: 'Hide divider', value: 'off', default: !panel.divider_enabled },
        ])),
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:layout_image:${panel.panel_id}`)
        .setPlaceholder('Image display')
        .addOptions([
          { label: 'Standard image', value: 'standard', default: panel.image_mode !== 'alt_text' },
          { label: 'Image with alt text', value: 'alt_text', default: panel.image_mode === 'alt_text' },
        ])),
      new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`gv:custom_panel:layout_back:${panel.panel_id}`)
        .setLabel('Back to Panel')
        .setStyle(ButtonStyle.Secondary)),
    ],
  };
}

function validImageUrl(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function panelById(db, panelId, guildId) {
  return db.prepare('SELECT * FROM custom_panels WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL')
    .get(panelId, guildId);
}

function panelButtons(db, panelId) {
  return db.prepare('SELECT * FROM custom_panel_buttons WHERE panel_id = ? ORDER BY position').all(panelId);
}

function panelDropdown(db, panelId) {
  const saved = db.prepare('SELECT * FROM custom_panel_dropdowns WHERE panel_id = ?').get(panelId);
  return saved ? { ...saved, options: JSON.parse(saved.options_json) } : null;
}

function dropdownButtonLimit(panel) {
  if (panel.button_position === 'inside') return 25;
  if (panel.divider_enabled || (panel.image_url && panel.image_mode === 'alt_text')) return 15;
  return 20;
}

function snapshotCustomPanel(db, panelId, actorId, reason) {
  const panel = db.prepare(`
    SELECT name, title, description, color_hex, footer_text, image_url, image_mode, image_alt_text,
      button_position, divider_enabled
    FROM custom_panels WHERE panel_id = ?
  `).get(panelId);
  if (!panel) throw new Error('This custom panel is not available.');
  db.prepare(`
    INSERT INTO custom_panel_versions (version_id, panel_id, reason, snapshot_json, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(makeId(), panelId, reason, JSON.stringify({ panel, buttons: panelButtons(db, panelId), dropdown: panelDropdown(db, panelId) }),
    actorId, new Date().toISOString());
}

function panelEmbed(panel) {
  const color = /^#?[0-9a-f]{6}$/i.test(panel.color_hex ?? '')
    ? Number.parseInt(panel.color_hex.replace(/^#/, ''), 16)
    : config.EMBED_COLORS.info;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setDescription(panel.description || ' ');
  if (panel.title) embed.setTitle(panel.title);
  if (panel.footer_text) embed.setFooter({ text: panel.footer_text });
  if (panel.image_url) embed.setImage(panel.image_url);
  return embed;
}

function customPanelComponents(db, panelId, { disabled = false } = {}) {
  const buttons = panelButtons(db, panelId);
  const rows = [];
  for (let offset = 0; offset < buttons.length; offset += 5) {
    const row = new ActionRowBuilder();
    for (const button of buttons.slice(offset, offset + 5)) {
      const linkUrl = button.action_type === 'panel' && button.action_value.startsWith('url:')
        ? button.action_value.slice(4)
        : null;
      const builder = new ButtonBuilder().setLabel(button.label);
      if (linkUrl && !disabled) {
        builder.setStyle(ButtonStyle.Link).setURL(linkUrl);
      } else {
        builder.setCustomId(disabled ? `gv:custom_panel:preview:${button.button_id}` : `gv:custom_panel:button:${button.button_id}`)
          .setStyle(buttonStyles[button.style] ?? ButtonStyle.Secondary)
          .setDisabled(disabled);
      }
      if (button.emoji) builder.setEmoji(button.emoji);
      row.addComponents(builder);
    }
    rows.push(row);
  }
  const dropdown = panelDropdown(db, panelId);
  if (dropdown) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(`gv:custom_panel:menu:${panelId}`)
      .setPlaceholder(dropdown.placeholder)
      .setDisabled(disabled)
      .addOptions(dropdown.options.map((option) => ({
        label: option.label,
        value: option.option_id,
        ...(option.description ? { description: option.description } : {}),
        ...(option.emoji ? { emoji: option.emoji } : {}),
      })));
    rows.push(new ActionRowBuilder().addComponents(menu));
  }
  return rows;
}

function splitPanelText(content) {
  const displays = [];
  let remaining = content;
  while (remaining.length > 4000) {
    let splitAt = remaining.lastIndexOf('\n', 4000);
    if (splitAt < 1) splitAt = 4000;
    displays.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining) displays.push(remaining);
  return displays;
}

function panelComponentsV2Payload(db, panel, actions, { disabled = false, includeActionDetails = false } = {}) {
  const color = /^#?[0-9a-f]{6}$/i.test(panel.color_hex ?? '')
    ? Number.parseInt(panel.color_hex.replace(/^#/, ''), 16)
    : config.EMBED_COLORS.info;
  const container = new ContainerBuilder().setAccentColor(color);
  if (panel.image_url) {
    const image = new MediaGalleryItemBuilder().setURL(panel.image_url);
    if (panel.image_mode === 'alt_text' && panel.image_alt_text) image.setDescription(panel.image_alt_text);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
  }
  const text = [
    panel.title ? `## ${panel.title}` : '',
    panel.description || ' ',
    panel.footer_text ? `-# ${panel.footer_text}` : '',
  ].filter(Boolean).join('\n\n');
  for (const display of splitPanelText(text)) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(display));
  }
  if (includeActionDetails) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Configured actions**\n${actions.length ? actions.join('\n') : 'No buttons configured yet.'}`.slice(0, 4000),
    ));
  }
  if (panel.divider_enabled) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  const rows = customPanelComponents(db, panel.panel_id, { disabled });
  if (panel.button_position === 'inside') {
    for (const row of rows) container.addActionRowComponents(row);
    return [container];
  }
  return [container, ...rows];
}

function panelPreviewPayload(db, panel, { disabled = false, includeActionDetails = false } = {}) {
  const buttons = panelButtons(db, panel.panel_id);
  const actions = buttons.map((button) => {
    const action = button.action_type === 'feature'
      ? button.action_value
      : button.action_type === 'form'
        ? 'Universal Form'
        : button.action_value.startsWith('url:')
          ? 'External link'
          : button.action_value.startsWith('replypanel:')
            ? 'Private custom panel'
            : button.action_value.startsWith('reply:')
              ? 'Private reply'
              : button.action_value.startsWith('dm:')
                ? 'Direct message'
                : `Panel ${button.action_value}`;
    return `${button.position + 1}. **${button.label}** → ${action}`;
  });
  const embed = panelEmbed(panel);
  if (panel.button_position === 'inside' || panel.divider_enabled
    || (panel.image_url && panel.image_mode === 'alt_text')) {
    return {
      flags: MessageFlags.IsComponentsV2,
      embeds: [],
      components: panelComponentsV2Payload(db, panel, actions, { disabled, includeActionDetails }),
      allowedMentions: { parse: [] },
    };
  }
  if (includeActionDetails && actions.length) {
    embed.addFields({ name: 'Configured actions', value: actions.join('\n').slice(0, 1024) });
  } else if (includeActionDetails) {
    embed.addFields({ name: 'Configured actions', value: 'No buttons configured yet.' });
  }
  return {
    embeds: [embed],
    components: customPanelComponents(db, panel.panel_id, { disabled }),
    allowedMentions: { parse: [] },
  };
}

function panelControls(panelId) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:custom_panel:edit:${panelId}`).setLabel('Edit Panel Details').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`gv:custom_panel:buttons:${panelId}`).setLabel('Edit Buttons').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:custom_panel:image:${panelId}`).setLabel('Edit Image').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:custom_panel:layout:${panelId}`).setLabel('Layout Options').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:custom_panel:preview:${panelId}`).setLabel('Preview').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:custom_panel:publish:${panelId}`).setLabel('Publish / Update').setEmoji('📣').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:custom_panel:dropdown:${panelId}`).setLabel('Edit Dropdown').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:custom_panel:versions:${panelId}`).setLabel('Versions / Rollback').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:custom_panel:archive:${panelId}`).setLabel('Archive').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:custom_panel:guide:${panelId}`).setLabel('Action Guide').setStyle(ButtonStyle.Primary),
    ),
  ];
}

function buttonGuidePayload() {
  const embed = makeEmbed(
    config.EMBED_COLORS.management,
    '🧭 Custom Panel Action Guide',
    'Use the exact action token after the final `|` in each button or dropdown option. Configure the target panel or form first.',
  );
  embed.addFields(...featureActionGuide.map((group) => ({
    name: group.name,
    value: group.actions.map(([token, description]) => `\`${token}\` — ${description}`).join('\n'),
  })));
  embed.addFields(
    {
      name: 'Open a panel',
      value: panelActionGuide.map(([token, description]) => `\`${token}\` — ${description}`).join('\n'),
    },
    {
      name: 'Other actions',
      value: [
        '`form:<form-id>` — Open an enabled Universal Form.',
        '`link:https://...` — Add a link button or dropdown option.',
        '`role:<role-id>` — Assign an eligible server role.',
        '`channel:<channel-id>` — Show a link to a server channel.',
        '`dm:<message>` — Send the user a private message.',
        '`reply:<message>` — Show a private reply.',
        '`replypanel:<panel-id>` — Show an editable custom panel privately.',
        '`give_money` — Open the manager-only, audited wallet adjustment form.',
      ].join('\n'),
    },
  );
  return { embeds: [embed], ephemeral: true };
}

function customPanelDetailsPayload(db, panel, notice = '') {
  const buttons = panelButtons(db, panel.panel_id);
  const dropdown = panelDropdown(db, panel.panel_id);
  const description = [
    notice,
    `**Panel ID:** \`${panel.panel_id}\``,
    `**Status:** ${panel.channel_id && panel.message_id ? `Published in <#${panel.channel_id}>` : 'Not published'}`,
    `**Buttons:** ${buttons.length}/25 · ${panel.button_position === 'inside' ? 'inside panel' : 'outside panel'}`,
    `**Dropdown:** ${dropdown ? `${dropdown.options.length} options` : 'None'}`,
    `**Divider:** ${panel.divider_enabled ? 'On' : 'Off'}`,
    `**Image display:** ${panel.image_mode === 'alt_text' ? 'Alt text' : 'Standard'}${panel.image_alt_text ? ' (description saved)' : ''}`,
    `**Saved versions:** ${db.prepare('SELECT COUNT(*) AS count FROM custom_panel_versions WHERE panel_id = ?').get(panel.panel_id).count}`,
    '',
    panel.description || 'No description set.',
  ].filter(Boolean).join('\n');
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, `🎨 ${panel.name}`, description)],
    components: panelControls(panel.panel_id),
    ephemeral: true,
  };
}

function createPanelModal() {
  return new ModalBuilder().setCustomId('gv:custom_panel:modal:create').setTitle('Create Custom Panel')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Panel name')
        .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Embed title (optional)')
        .setStyle(TextInputStyle.Short).setMaxLength(256).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Embed description')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('color').setLabel('HEX color (#RRGGBB)')
        .setStyle(TextInputStyle.Short).setMaxLength(7).setRequired(true).setValue('#4388D1')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Footer text (optional)')
        .setStyle(TextInputStyle.Short).setMaxLength(2048).setRequired(false)),
    );
}

function panelEditModal(panel) {
  const title = new TextInputBuilder().setCustomId('title').setLabel('Embed title (optional)')
    .setStyle(TextInputStyle.Short).setMaxLength(256).setRequired(false);
  if (panel.title) title.setValue(panel.title);
  return new ModalBuilder().setCustomId(`gv:custom_panel:modal:edit:${panel.panel_id}`).setTitle('Edit Custom Panel')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Panel name')
        .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true).setValue(panel.name)),
      new ActionRowBuilder().addComponents(title),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Embed description')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(false).setValue(panel.description)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('color').setLabel('HEX color (#RRGGBB)')
        .setStyle(TextInputStyle.Short).setMaxLength(7).setRequired(true).setValue(panel.color_hex)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Footer text (optional)')
        .setStyle(TextInputStyle.Short).setMaxLength(2048).setRequired(false).setValue(panel.footer_text)),
    );
}

function panelImageModal(panel) {
  return new ModalBuilder().setCustomId(`gv:custom_panel:modal:image:${panel.panel_id}`).setTitle('Custom Panel Image')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('image').setLabel('HTTPS image URL (blank removes image)')
        .setStyle(TextInputStyle.Short).setMaxLength(500).setRequired(false).setValue(panel.image_url ?? '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('alt').setLabel('Alt text (optional)')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false).setValue(panel.image_alt_text ?? '')
        .setPlaceholder('Describe the image for screen readers.')),
    );
}

function panelActionToken(actionType, actionValue) {
  if (actionType === 'feature') return actionValue;
  if (actionType === 'form') return `form:${actionValue}`;
  if (actionValue.startsWith('url:')) return `link:${actionValue.slice(4)}`;
  if (/^(?:dm|reply|replypanel):/.test(actionValue)) return actionValue;
  return `panel:${actionValue}`;
}

function buttonListModal(db, panel) {
  const rows = panelButtons(db, panel.panel_id);
  const value = rows.map((button) =>
    `${button.label}|${button.emoji}|${button.style}|${panelActionToken(button.action_type, button.action_value)}`)
    .join('\n');
  return new ModalBuilder().setCustomId(`gv:custom_panel:modal:buttons:${panel.panel_id}`).setTitle('Configure Panel Buttons')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('buttons')
      .setLabel('Button format: label|emoji|style|action').setStyle(TextInputStyle.Paragraph)
      .setMaxLength(4000).setRequired(false).setValue(value)
    .setPlaceholder('Wallet||secondary|wallet\nVehicles||secondary|vehicle_mine')));
}

function dropdownModal(db, panel) {
  const dropdown = panelDropdown(db, panel.panel_id);
  const options = dropdown?.options ?? [];
  const value = options.map((option) =>
    `${option.label}|${option.description}|${option.emoji}|${panelActionToken(option.action_type, option.action_value)}`)
    .join('\n');
  return new ModalBuilder().setCustomId(`gv:custom_panel:modal:dropdown:${panel.panel_id}`).setTitle('Configure Panel Dropdown')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('placeholder')
        .setLabel('Dropdown placeholder').setStyle(TextInputStyle.Short).setMaxLength(150)
        .setRequired(false).setValue(dropdown?.placeholder ?? 'Choose an action')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('options')
        .setLabel('Format: label|description|emoji|action').setStyle(TextInputStyle.Paragraph)
        .setMaxLength(4000).setRequired(false).setValue(value)
        .setPlaceholder('Wallet|View balance||wallet\nVehicles|My registrations||vehicle_mine')),
    );
}

function validateButtonAction(db, guildId, rawAction) {
  const action = String(rawAction ?? '').trim();
  if (featureActions.has(action)) return { type: 'feature', value: action };
  if (action.startsWith('link:')) {
    const url = action.slice(5).trim();
    if (url && url.length <= 512 && validImageUrl(url)) return { type: 'panel', value: `url:${url}` };
    return { error: 'External buttons must use a valid HTTPS URL.' };
  }
  if (action.startsWith('form:')) {
    const formId = action.slice(5);
    const form = db.prepare(`
      SELECT f.form_id FROM universal_forms f
      WHERE f.form_id = ? AND f.guild_id = ? AND f.enabled = 1 AND f.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM universal_form_questions q WHERE q.form_id = f.form_id)
    `).get(formId, guildId);
    if (form) return { type: 'form', value: formId };
    return { error: 'Choose an enabled Universal Form from this server.' };
  }
  if (action.startsWith('replypanel:')) {
    const panelId = action.slice('replypanel:'.length);
    const panel = db.prepare('SELECT panel_id FROM custom_panels WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL')
      .get(panelId, guildId);
    if (panel) return { type: 'panel', value: `replypanel:${panelId}` };
    return { error: 'Choose an active custom panel from this server to show privately.' };
  }
  if (action.startsWith('panel:')) {
    const panelKey = action.slice(6);
    if (navigablePanels.has(panelKey)) return { type: 'panel', value: panelKey };
    return { error: 'Choose a supported public panel to open.' };
  }
  if (action.startsWith('role:') && /^\d{17,20}$/.test(action.slice(5))) return { type: 'panel', value: action };
  if (action.startsWith('channel:') && /^\d{17,20}$/.test(action.slice(8))) return { type: 'panel', value: action };
  if (action.startsWith('dm:') && action.slice(3).trim().length > 0 && action.slice(3).length <= 2000) {
    return { type: 'panel', value: `dm:${action.slice(3).trim()}` };
  }
  if (action.startsWith('reply:') && action.slice(6).trim().length > 0 && action.slice(6).length <= 2000) {
    return { type: 'panel', value: `reply:${action.slice(6).trim()}` };
  }
  if ((action.startsWith('role:') && /^\d{17,20}$/.test(action.slice(5)))
    || (action.startsWith('channel:') && /^\d{17,20}$/.test(action.slice(8)))) {
    return { type: 'panel', value: action };
  }
  if (action.startsWith('dm:') && action.slice(3).trim().length > 0 && action.slice(3).length <= 2000) {
    return { type: 'panel', value: `dm:${action.slice(3).trim()}` };
  }
  if (action.startsWith('reply:') && action.slice(6).trim().length > 0 && action.slice(6).length <= 2000) {
    return { type: 'panel', value: `reply:${action.slice(6).trim()}` };
  }
  return { error: 'Choose a supported feature, enabled form ID, panel key, HTTPS link, role/channel ID, dm:message, or reply:message.' };
}

function parsePanelButtons(db, guildId, text) {
  const lines = String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length > 25) return { error: 'A panel can contain at most 25 buttons.' };
  const buttons = [];
  for (const [position, line] of lines.entries()) {
    const parts = line.split('|');
    if (parts.length > 4) return { error: `Button ${position + 1} has too many | separators.` };
    const [label = '', emoji = '', style = 'primary', rawAction = ''] = parts;
    const cleanLabel = label.trim();
    const cleanEmoji = emoji.trim();
    const cleanStyle = style.trim().toLowerCase();
    if (!cleanLabel || cleanLabel.length > 80 || cleanEmoji.length > 100 || !Object.hasOwn(buttonStyles, cleanStyle)) {
      return { error: `Button ${position + 1} needs a 1–80 character label, supported style, and valid emoji.` };
    }
    try {
      const testButton = new ButtonBuilder().setCustomId('gv:custom_panel:validate').setLabel(cleanLabel).setStyle(buttonStyles[cleanStyle]);
      if (cleanEmoji) testButton.setEmoji(cleanEmoji);
      testButton.toJSON();
    } catch {
      return { error: `Button ${position + 1} has an invalid label or emoji.` };
    }
    const action = validateButtonAction(db, guildId, rawAction);
    if (action.error) return { error: `Button ${position + 1}: ${action.error}` };
    buttons.push({ position, label: cleanLabel, emoji: cleanEmoji, style: cleanStyle, ...action });
  }
  return { buttons };
}

function parsePanelDropdown(db, guildId, placeholder, text) {
  const cleanPlaceholder = String(placeholder ?? '').trim() || 'Choose an action';
  if (cleanPlaceholder.length > 150) return { error: 'Dropdown placeholder must be 150 characters or fewer.' };
  const lines = String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length > 25) return { error: 'A dropdown can contain at most 25 options.' };
  const options = [];
  for (const [position, line] of lines.entries()) {
    const parts = line.split('|');
    if (parts.length > 4) return { error: `Dropdown option ${position + 1} has too many | separators.` };
    const [label = '', description = '', emoji = '', rawAction = ''] = parts;
    const cleanLabel = label.trim();
    const cleanDescription = description.trim();
    const cleanEmoji = emoji.trim();
    if (!cleanLabel || cleanLabel.length > 100 || cleanDescription.length > 100 || cleanEmoji.length > 100) {
      return { error: `Dropdown option ${position + 1} needs a 1–100 character label, optional 100-character description, and valid emoji.` };
    }
    const action = validateButtonAction(db, guildId, rawAction);
    if (action.error) return { error: `Dropdown option ${position + 1}: ${action.error}` };
    options.push({ option_id: makeId(), label: cleanLabel, description: cleanDescription, emoji: cleanEmoji,
      action_type: action.type, action_value: action.value });
  }
  if (options.length) {
    try {
      new StringSelectMenuBuilder().setCustomId('gv:custom_panel:validate')
        .setPlaceholder(cleanPlaceholder)
        .addOptions(options.map((option) => ({ label: option.label, value: option.option_id,
          ...(option.description ? { description: option.description } : {}),
          ...(option.emoji ? { emoji: option.emoji } : {}) }))).toJSON();
    } catch {
      return { error: 'The dropdown contains an invalid label, emoji, or option.' };
    }
  }
  return { placeholder: cleanPlaceholder, options };
}

function savePanelDropdown(db, panelId, dropdown, actorId) {
  snapshotCustomPanel(db, panelId, actorId, 'Dropdown configuration changed');
  if (!dropdown.options.length) {
    db.prepare('DELETE FROM custom_panel_dropdowns WHERE panel_id = ?').run(panelId);
    return;
  }
  const buttons = panelButtons(db, panelId);
  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  if (buttons.length > dropdownButtonLimit(panel)) {
    throw new Error(`A panel with this dropdown layout can have at most ${dropdownButtonLimit(panel)} buttons.`);
  }
  db.prepare(`
    INSERT INTO custom_panel_dropdowns (panel_id, placeholder, options_json) VALUES (?, ?, ?)
    ON CONFLICT(panel_id) DO UPDATE SET placeholder = excluded.placeholder, options_json = excluded.options_json
  `).run(panelId, dropdown.placeholder, JSON.stringify(dropdown.options));
  db.prepare('UPDATE custom_panels SET updated_at = ? WHERE panel_id = ?').run(new Date().toISOString(), panelId);
}

function savePanelButtons(db, panelId, buttons, actorId) {
  const save = db.transaction(() => {
    snapshotCustomPanel(db, panelId, actorId, 'Button configuration changed');
    const previous = db.prepare('SELECT * FROM custom_panel_buttons WHERE panel_id = ? ORDER BY position').all(panelId);
    const identity = (button) => JSON.stringify([
      button.label, button.emoji, button.style, button.action_type ?? button.type, button.action_value ?? button.value,
    ]);
    const oldByIdentity = new Map();
    previous.forEach((button) => {
      const key = identity(button);
      if (!oldByIdentity.has(key)) oldByIdentity.set(key, []);
      oldByIdentity.get(key).push(button.button_id);
    });
    const usedIds = new Set();
    const buttonIds = buttons.map((button) => {
      const matched = oldByIdentity.get(identity(button))?.find((id) => !usedIds.has(id));
      if (matched) usedIds.add(matched);
      return matched ?? null;
    });
    buttonIds.forEach((id, index) => {
      if (id) return;
      const samePosition = previous[index]?.button_id;
      if (samePosition && !usedIds.has(samePosition)) {
        buttonIds[index] = samePosition;
        usedIds.add(samePosition);
      }
    });
    buttonIds.forEach((id, index) => {
      if (id) return;
      buttonIds[index] = makeId();
    });
    db.prepare('DELETE FROM custom_panel_buttons WHERE panel_id = ?').run(panelId);
    const insert = db.prepare(`
      INSERT INTO custom_panel_buttons
        (button_id, panel_id, position, label, emoji, style, action_type, action_value)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    buttons.forEach((button, index) => insert.run(
      buttonIds[index],
      panelId,
      index,
      button.label,
      button.emoji,
      button.style,
      button.type,
      button.value,
    ));
    db.prepare('UPDATE custom_panels SET updated_at = ? WHERE panel_id = ?')
      .run(new Date().toISOString(), panelId);
  });
  save();
}

function panelVersionsPayload(db, panel) {
  const versions = db.prepare(`
    SELECT version_id, reason, created_at FROM custom_panel_versions
    WHERE panel_id = ? ORDER BY created_at DESC, version_id DESC LIMIT 25
  `).all(panel.panel_id);
  const components = [];
  if (versions.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`gv:custom_panel:version_select:${panel.panel_id}`)
      .setPlaceholder('Choose a saved version to review')
      .addOptions(versions.map((version) => ({
        label: `${new Date(version.created_at).toLocaleString()} • ${version.reason}`.slice(0, 100),
        value: version.version_id,
      })))));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:custom_panel:layout_back:${panel.panel_id}`).setLabel('Back to Panel').setStyle(ButtonStyle.Secondary),
  ));
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, `🕘 ${panel.name} • Saved Versions`,
      versions.length
        ? 'Select a saved configuration to preview it. Restoring changes the draft only; publish it separately to update the live panel.'
        : 'No prior configuration snapshots exist yet. A version is saved automatically before each edit.')],
    components,
  };
}

function panelVersionPreviewPayload(db, panel, version) {
  let snapshot;
  try {
    snapshot = JSON.parse(version.snapshot_json);
  } catch {
    return { content: 'This saved version is damaged and cannot be restored.', embeds: [], components: [] };
  }
  const title = typeof snapshot?.panel?.title === 'string' ? snapshot.panel.title : 'Untitled panel';
  const description = typeof snapshot?.panel?.description === 'string' ? snapshot.panel.description : '';
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.warning, 'Rollback Preview',
      `**Panel ID:** \`${panel.panel_id}\`\nRestore **${title}** from <t:${Math.floor(Date.parse(version.created_at) / 1000)}:f>?\n\n${description.slice(0, 900) || 'No description'}\n\n${version.reason}\n\nThis restores the editable draft, including button order and actions. It will not change the live message until you publish.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:custom_panel:restore:${panel.panel_id}:${version.version_id}`).setLabel('Restore Draft').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:custom_panel:versions:${panel.panel_id}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    )],
    allowedMentions: { parse: [] },
  };
}

function validStoredAction(db, guildId, actionType, actionValue) {
  if (typeof actionValue !== 'string') return false;
  if (actionType === 'feature') return featureActions.has(actionValue);
  if (actionType === 'form') {
    return /^[a-f0-9]{32}$/.test(actionValue)
      && Boolean(db.prepare('SELECT form_id FROM universal_forms WHERE form_id = ? AND guild_id = ?').get(actionValue, guildId));
  }
  if (actionType !== 'panel') return false;
  if (navigablePanels.has(actionValue)) return true;
  if (actionValue.startsWith('url:')) return validImageUrl(actionValue.slice(4));
  if (actionValue.startsWith('role:') || actionValue.startsWith('channel:')) {
    return /^\d{17,20}$/.test(actionValue.slice(actionValue.indexOf(':') + 1));
  }
  return (actionValue.startsWith('dm:') && actionValue.slice(3).trim().length > 0 && actionValue.length <= 2003)
    || (actionValue.startsWith('reply:') && actionValue.slice(6).trim().length > 0 && actionValue.length <= 2006);
}

function restorePanelVersion(db, panel, version, actorId) {
  let snapshot;
  try {
    snapshot = JSON.parse(version.snapshot_json);
  } catch {
    return { error: 'This saved version is damaged and cannot be restored.' };
  }
  const savedPanel = snapshot?.panel;
  const buttons = snapshot?.buttons;
  if (!savedPanel || !Array.isArray(buttons) || buttons.length > 25
    || typeof savedPanel.name !== 'string'
    || !['title', 'description', 'footer_text'].every((key) => savedPanel[key] === null || typeof savedPanel[key] === 'string')
    || typeof savedPanel.color_hex !== 'string'
    || !(savedPanel.image_url === null || typeof savedPanel.image_url === 'string')
    || (savedPanel.image_mode !== undefined && !['standard', 'alt_text'].includes(savedPanel.image_mode))
    || (savedPanel.image_alt_text !== undefined
      && (typeof savedPanel.image_alt_text !== 'string' || savedPanel.image_alt_text.length > 1000))
    || (savedPanel.image_mode === 'alt_text' && savedPanel.image_url
      && !savedPanel.image_alt_text?.trim())
    || (savedPanel.button_position !== undefined && !['inside', 'outside'].includes(savedPanel.button_position))
    || (savedPanel.divider_enabled !== undefined && ![0, 1, false, true].includes(savedPanel.divider_enabled))) {
    return { error: 'This saved version has an invalid structure and cannot be restored.' };
  }
  for (const [position, button] of buttons.entries()) {
    if (!button || !/^[a-f0-9]{32}$/.test(button.button_id) || typeof button.label !== 'string'
      || typeof button.emoji !== 'string' || !Object.hasOwn(buttonStyles, button.style)
      || !validStoredAction(db, panel.guild_id, button.action_type, button.action_value)) {
      return { error: `Saved version button ${position + 1} is invalid and cannot be restored.` };
    }
    try {
      const builder = new ButtonBuilder().setCustomId(`gv:custom_panel:button:${button.button_id}`)
        .setLabel(button.label).setStyle(buttonStyles[button.style]);
      if (button.emoji) builder.setEmoji(button.emoji);
      builder.toJSON();
    } catch {
      return { error: `Saved version button ${position + 1} has invalid Discord button data.` };
    }
  }
  const dropdown = snapshot.dropdown ?? null;
  if (dropdown && (typeof dropdown.placeholder !== 'string' || dropdown.placeholder.length > 150
    || !Array.isArray(dropdown.options) || dropdown.options.length > 25 || buttons.length > dropdownButtonLimit(savedPanel)
    || dropdown.options.some((option) => !option || !/^[a-f0-9]{32}$/.test(option.option_id)
      || typeof option.label !== 'string' || !option.label || option.label.length > 100
      || typeof option.description !== 'string' || option.description.length > 100
      || typeof option.emoji !== 'string' || option.emoji.length > 100
      || !validStoredAction(db, panel.guild_id, option.action_type, option.action_value)))) {
    return { error: 'This saved version has an invalid dropdown and cannot be restored.' };
  }
  const restore = db.transaction(() => {
    snapshotCustomPanel(db, panel.panel_id, actorId, 'Before version restore');
    db.prepare(`
      UPDATE custom_panels SET name = ?, title = ?, description = ?, color_hex = ?, footer_text = ?,
        image_url = ?, image_mode = ?, image_alt_text = ?, button_position = ?, divider_enabled = ?,
        updated_at = ? WHERE panel_id = ? AND guild_id = ?
    `).run(savedPanel.name, savedPanel.title ?? '', savedPanel.description ?? '', savedPanel.color_hex,
      savedPanel.footer_text ?? '', savedPanel.image_url, savedPanel.image_mode ?? 'standard', savedPanel.image_alt_text ?? '',
      savedPanel.button_position ?? 'outside', Number(Boolean(savedPanel.divider_enabled)),
      new Date().toISOString(), panel.panel_id, panel.guild_id);
    db.prepare('DELETE FROM custom_panel_buttons WHERE panel_id = ?').run(panel.panel_id);
    const insert = db.prepare(`
      INSERT INTO custom_panel_buttons
        (button_id, panel_id, position, label, emoji, style, action_type, action_value)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    buttons.forEach((button, position) => insert.run(button.button_id, panel.panel_id, position,
      button.label, button.emoji, button.style, button.action_type, button.action_value));
    if (dropdown) {
      db.prepare(`
        INSERT INTO custom_panel_dropdowns (panel_id, placeholder, options_json) VALUES (?, ?, ?)
        ON CONFLICT(panel_id) DO UPDATE SET placeholder = excluded.placeholder, options_json = excluded.options_json
      `).run(panel.panel_id, dropdown.placeholder, JSON.stringify(dropdown.options));
    } else {
      db.prepare('DELETE FROM custom_panel_dropdowns WHERE panel_id = ?').run(panel.panel_id);
    }
  });
  restore();
  return { ok: true };
}

function customPanelMenu(db, guildId) {
  const panels = db.prepare(`
    SELECT panel_id, name FROM custom_panels
    WHERE guild_id = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 25
  `).all(guildId);
  const rows = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gv:custom_panel:create').setLabel('Create Custom Panel').setEmoji('➕').setStyle(ButtonStyle.Success),
  )];
  if (panels.length) {
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('gv:custom_panel:select')
        .setPlaceholder('Manage a custom panel')
        .addOptions(panels.map((panel) => ({ label: panel.name.slice(0, 100), value: panel.panel_id }))),
    ));
  }
  return rows;
}

async function executePanelAction(interaction, ctx, actionType, actionValue) {
  if (actionType === 'form') {
    return require('./universalForms').openUniversalFormById(interaction, ctx, actionValue);
  }
  if (actionType === 'panel') {
    if (actionValue.startsWith('replypanel:')) {
      const panel = panelById(ctx.db, actionValue.slice('replypanel:'.length), interaction.guildId);
      if (!panel) return interaction.reply({ content: 'That private panel is no longer available.', ephemeral: true });
      return interaction.reply({
        ...panelPreviewPayload(ctx.db, panel, { disabled: true, includeActionDetails: false }),
        ephemeral: true,
      });
    }
    if (actionValue.startsWith('reply:')) {
      return interaction.reply({ content: actionValue.slice(6), ephemeral: true, allowedMentions: { parse: [] } });
    }
    if (actionValue.startsWith('dm:')) {
      try {
        await interaction.user.send({ content: actionValue.slice(3), allowedMentions: { parse: [] } });
        return interaction.reply({ content: 'I sent you a private message.', ephemeral: true });
      } catch {
        return interaction.reply({ content: 'I could not send you a DM. Check your server privacy settings and try again.', ephemeral: true });
      }
    }
    if (actionValue.startsWith('role:')) {
      const guild = interaction.guild;
      const role = await guild?.roles?.fetch(actionValue.slice(5)).catch(() => null);
      const botMember = guild?.members?.me;
      if (!role || role.managed || role.permissions?.has(PermissionFlagsBits.Administrator)
        || !botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)
        || botMember.roles.highest.comparePositionTo(role) <= 0) {
        return interaction.reply({ content: 'That role cannot be assigned by this panel.', ephemeral: true });
      }
      const member = interaction.member?.roles?.add
        ? interaction.member
        : await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member?.roles?.add) return interaction.reply({ content: 'I could not find your server membership.', ephemeral: true });
      try {
        await member.roles.add(role, 'Self-assigned through a configured GV GR panel');
        return interaction.reply({ content: `Added the **${role.name}** role.`, ephemeral: true });
      } catch {
        return interaction.reply({ content: 'I could not assign that role. Check the bot role hierarchy and permissions.', ephemeral: true });
      }
    }
    if (actionValue.startsWith('url:') || actionValue.startsWith('channel:')) {
      const url = actionValue.startsWith('url:')
        ? actionValue.slice(4)
        : `https://discord.com/channels/${interaction.guildId}/${actionValue.slice(8)}`;
      const label = actionValue.startsWith('url:') ? 'Open link' : 'Open channel';
      return interaction.reply({
        content: label,
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url),
        )],
        ephemeral: true,
      });
    }
    const payload = await require('./panelEditor').renderPanelPayload(ctx.db, actionValue, interaction.client);
    return payload
      ? interaction.reply({ ...payload, ephemeral: true })
      : interaction.reply({ content: 'That panel is no longer available.', ephemeral: true });
  }
  const routes = {
    wallet: ['economy', 'gv:economy:wallet'],
    work: ['economy', 'gv:economy:work'],
    bank: ['economy', 'gv:economy:bank'],
    shop: ['economy', 'gv:economy:shop'],
    games: ['economy', 'gv:economy:games'],
    leaderboard: ['economy', 'gv:economy:leaderboard'],
    give_money: ['economy_management', 'give_money'],
    transactions: ['economy', 'gv:economy:transactions'],
    daily: ['economy', 'gv:economy:daily'],
    inventory: ['economy', 'gv:economy:inventory'],
    transfer: ['economy', 'gv:economy:transfer'],
    delivery: ['economy', 'gv:economy:delivery:start'],
    tickets: ['police', 'gv:economy:tickets'],
    vehicle_register: ['vehicle', 'gv:vehicle:register'],
    vehicle_mine: ['vehicle', 'gv:vehicle:mine'],
    atsv: ['workflow', 'atsv'],
    driver_license: ['workflow', 'driver_license'],
  };
  const route = routes[actionValue];
  if (!route) return interaction.reply({ content: 'This configured panel action is not supported.', ephemeral: true });
  if (route[0] === 'economy') return require('./economy').handleEconomyButton(interaction, ctx, route[1]);
  if (route[0] === 'police') return require('./tickets').handlePoliceButton(interaction, ctx, route[1]);
  if (route[0] === 'vehicle') return require('./vehicles').handleVehicleButton(interaction, ctx, route[1]);
  if (route[0] === 'economy_management') return require('./economy').openEconomyBalanceAdjustment(interaction, ctx);
  const form = ctx.db.prepare('SELECT form_id FROM universal_forms WHERE guild_id = ? AND workflow_type = ? AND enabled = 1 AND deleted_at IS NULL')
    .get(interaction.guildId, route[1]);
  if (!form) return interaction.reply({ content: 'That application is not enabled yet.', ephemeral: true });
  return require('./universalForms').openUniversalFormById(interaction, ctx, form.form_id);
}

async function handleCustomPanelButton(interaction, ctx) {
  if (!interaction.customId.startsWith('gv:custom_panel:')) return null;
  if (interaction.customId.startsWith('gv:custom_panel:button:')) {
    const buttonId = interaction.customId.slice('gv:custom_panel:button:'.length);
    const button = ctx.db.prepare(`
      SELECT b.*, p.guild_id, p.archived_at FROM custom_panel_buttons b
      JOIN custom_panels p ON p.panel_id = b.panel_id
      WHERE b.button_id = ? AND p.guild_id = ?
    `).get(buttonId, interaction.guildId);
    if (!button || button.archived_at) return interaction.reply({ content: 'This panel action is no longer available.', ephemeral: true });
    return executePanelAction(interaction, ctx, button.action_type, button.action_value);
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'gv:custom_panel:create') return interaction.showModal(createPanelModal());
  const archiveConfirm = interaction.customId.match(/^gv:custom_panel:archive_confirm:([a-f0-9]{32})$/);
  if (archiveConfirm) {
    const panel = panelById(ctx.db, archiveConfirm[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const now = new Date().toISOString();
    ctx.db.prepare('UPDATE custom_panels SET archived_at = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL')
      .run(now, now, panel.panel_id, interaction.guildId);
    if (panel.channel_id && panel.message_id) {
      try {
        const channel = await interaction.client.channels.fetch(panel.channel_id);
        const message = channel?.isTextBased() ? await channel.messages.fetch(panel.message_id) : null;
        if (message?.author?.id === interaction.client.user?.id) {
          const archivedPanel = panelPreviewPayload(ctx.db, panel, { disabled: true });
          if (archivedPanel.flags & MessageFlags.IsComponentsV2) {
            archivedPanel.components[0].addTextDisplayComponents(
              new TextDisplayBuilder().setContent('-# GV GR • Archived panel'),
            );
          } else {
            archivedPanel.embeds = [panelEmbed(panel).setFooter({ text: 'GV GR • Archived panel' })];
            archivedPanel.components = [];
          }
          await message.edit(archivedPanel);
        }
      } catch (error) {
        console.error(`Could not disable archived custom panel ${panel.panel_id}:`, error.message);
      }
    }
    return interaction.update({ content: 'The custom panel was archived. Its data and submissions remain stored; its published controls are disabled.', embeds: [], components: [] });
  }
  if (interaction.customId.startsWith('gv:custom_panel:archive_cancel:')) {
    const panelId = interaction.customId.split(':').at(-1);
    const panel = panelById(ctx.db, panelId, interaction.guildId);
    return panel
      ? interaction.update(customPanelDetailsPayload(ctx.db, panel, 'Archive cancelled.'))
      : interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
  }
  const restore = interaction.customId.match(/^gv:custom_panel:restore:([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (restore) {
    const panel = panelById(ctx.db, restore[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const version = ctx.db.prepare('SELECT * FROM custom_panel_versions WHERE version_id = ? AND panel_id = ?')
      .get(restore[2], panel.panel_id);
    if (!version) return interaction.reply({ content: 'That saved panel version no longer exists.', ephemeral: true });
    const result = restorePanelVersion(ctx.db, panel, version, interaction.user.id);
    if (result.error) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.update(customPanelDetailsPayload(ctx.db, panelById(ctx.db, panel.panel_id, interaction.guildId),
      'Saved version restored to the draft. Publish / Update to apply it to the live panel.'));
  }
  const match = interaction.customId.match(/^gv:custom_panel:(edit|buttons|dropdown|image|layout|layout_back|preview|publish|archive|versions|guide):([a-f0-9]{32})$/);
  if (!match) return interaction.reply({ content: 'This custom panel control is not recognized.', ephemeral: true });
  const [, action, panelId] = match;
  const panel = panelById(ctx.db, panelId, interaction.guildId);
  if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
  if (action === 'guide') return interaction.reply(buttonGuidePayload());
  if (action === 'edit') return interaction.showModal(panelEditModal(panel));
  if (action === 'buttons') return interaction.showModal(buttonListModal(ctx.db, panel));
  if (action === 'dropdown') return interaction.showModal(dropdownModal(ctx.db, panel));
  if (action === 'image') return interaction.showModal(panelImageModal(panel));
  if (action === 'layout') return interaction.update(panelLayoutPayload(panel));
  if (action === 'layout_back') return interaction.update(customPanelDetailsPayload(ctx.db, panel));
  if (action === 'preview') return interaction.reply({ ...panelPreviewPayload(ctx.db, panel, { disabled: true, includeActionDetails: true }), ephemeral: true });
  if (action === 'versions') return interaction.update(panelVersionsPayload(ctx.db, panel));
  if (action === 'publish') {
    return interaction.reply({
      content: 'Choose the text channel where the panel should be posted or updated.',
      components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:channel:${panelId}`)
        .setChannelTypes(ChannelType.GuildText)
        .setMinValues(1)
        .setMaxValues(1))],
      ephemeral: true,
    });
  }
  return interaction.update({
    content: `Archive **${panel.name}**? This disables its published buttons but retains the panel and its records.`,
    embeds: [],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:custom_panel:archive_confirm:${panelId}`).setLabel('Confirm Archive').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:custom_panel:archive_cancel:${panelId}`).setLabel('Keep Panel').setStyle(ButtonStyle.Secondary),
    )],
  });
}

async function handleCustomPanelSelect(interaction, ctx) {
  if (!interaction.customId.startsWith('gv:custom_panel:')) return null;
  const menuMatch = interaction.customId.match(/^gv:custom_panel:menu:([a-f0-9]{32})$/);
  if (menuMatch) {
    const panel = panelById(ctx.db, menuMatch[1], interaction.guildId);
    const dropdown = panel && panelDropdown(ctx.db, panel.panel_id);
    const option = dropdown?.options.find((item) => item.option_id === interaction.values[0]);
    if (!option) return interaction.reply({ content: 'This panel option is no longer available.', ephemeral: true });
    return executePanelAction(interaction, ctx, option.action_type, option.action_value);
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  const layoutMatch = interaction.customId.match(/^gv:custom_panel:layout_(position|divider|image):([a-f0-9]{32})$/);
  if (layoutMatch) {
    const panel = panelById(ctx.db, layoutMatch[2], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const [value] = interaction.values;
    if (layoutMatch[1] === 'position' && !['inside', 'outside'].includes(value)) {
      return interaction.reply({ content: 'Choose a supported button placement.', ephemeral: true });
    }
    if (layoutMatch[1] === 'divider' && !['on', 'off'].includes(value)) {
      return interaction.reply({ content: 'Choose whether the divider should be on or off.', ephemeral: true });
    }
    if (layoutMatch[1] === 'image' && !['standard', 'alt_text'].includes(value)) {
      return interaction.reply({ content: 'Choose standard image display or alt text.', ephemeral: true });
    }
    if (layoutMatch[1] === 'image' && value === 'alt_text' && panel.image_url && !panel.image_alt_text.trim()) {
      return interaction.reply({ content: 'Add an image description with Edit Image before selecting alt-text display.', ephemeral: true });
    }
    const revisedLayout = { ...panel };
    if (layoutMatch[1] === 'position') revisedLayout.button_position = value;
    if (layoutMatch[1] === 'divider') revisedLayout.divider_enabled = value === 'on' ? 1 : 0;
    if (layoutMatch[1] === 'image') revisedLayout.image_mode = value;
    if (panelDropdown(ctx.db, panel.panel_id)
      && panelButtons(ctx.db, panel.panel_id).length > dropdownButtonLimit(revisedLayout)) {
      return interaction.reply({
        content: `This layout supports at most ${dropdownButtonLimit(revisedLayout)} buttons with a dropdown. Remove some buttons first.`,
        ephemeral: true,
      });
    }
    const save = ctx.db.transaction(() => {
      snapshotCustomPanel(ctx.db, panel.panel_id, interaction.user.id, 'Panel layout changed');
      if (layoutMatch[1] === 'position') {
        ctx.db.prepare('UPDATE custom_panels SET button_position = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
          .run(value, new Date().toISOString(), panel.panel_id, interaction.guildId);
      } else if (layoutMatch[1] === 'divider') {
        ctx.db.prepare('UPDATE custom_panels SET divider_enabled = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
          .run(value === 'on' ? 1 : 0, new Date().toISOString(), panel.panel_id, interaction.guildId);
      } else {
        ctx.db.prepare('UPDATE custom_panels SET image_mode = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
          .run(value, new Date().toISOString(), panel.panel_id, interaction.guildId);
      }
    });
    save();
    return interaction.update(panelLayoutPayload(
      panelById(ctx.db, panel.panel_id, interaction.guildId),
      'Layout saved as a draft.',
    ));
  }
  if (interaction.customId === 'gv:custom_panel:select') {
    const panel = panelById(ctx.db, interaction.values[0], interaction.guildId);
    return panel
      ? interaction.update(customPanelDetailsPayload(ctx.db, panel, 'Custom panel selected.'))
      : interaction.reply({ content: 'This custom panel is no longer available.', ephemeral: true });
  }
  const match = interaction.customId.match(/^gv:custom_panel:version_select:([a-f0-9]{32})$/);
  if (!match) return null;
  const panel = panelById(ctx.db, match[1], interaction.guildId);
  if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
  const version = ctx.db.prepare('SELECT * FROM custom_panel_versions WHERE version_id = ? AND panel_id = ?')
    .get(interaction.values[0], panel.panel_id);
  if (!version) return interaction.reply({ content: 'That saved panel version no longer exists.', ephemeral: true });
  return interaction.update(panelVersionPreviewPayload(ctx.db, panel, version));
}

async function handleCustomPanelModal(interaction, ctx) {
  if (!interaction.customId.startsWith('gv:custom_panel:modal:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'gv:custom_panel:modal:create') {
    const name = interaction.fields.getTextInputValue('name').trim();
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const colorHex = interaction.fields.getTextInputValue('color').trim().toUpperCase();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    if (!name || name.length > 80 || title.length > 256 || description.length > 4000
      || !/^#?[0-9A-F]{6}$/.test(colorHex) || footer.length > 2048) {
      return interaction.reply({ content: 'Provide a panel name, an optional title, description, a six-digit HEX color, and a footer of at most 2,048 characters.', ephemeral: true });
    }
    const panelId = makeId();
    const now = new Date().toISOString();
    ctx.db.prepare(`
      INSERT INTO custom_panels
        (panel_id, guild_id, name, title, description, color_hex, footer_text, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(panelId, interaction.guildId, name, title, description, colorHex.startsWith('#') ? colorHex : `#${colorHex}`,
      footer, interaction.user.id, now, now);
    return interaction.reply(customPanelDetailsPayload(ctx.db, panelById(ctx.db, panelId, interaction.guildId), 'Draft created. Configure buttons, preview, then publish when ready.'));
  }
  const edit = interaction.customId.match(/^gv:custom_panel:modal:edit:([a-f0-9]{32})$/);
  if (edit) {
    const panel = panelById(ctx.db, edit[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const name = interaction.fields.getTextInputValue('name').trim();
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const colorHex = interaction.fields.getTextInputValue('color').trim().toUpperCase();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    if (!name || name.length > 80 || title.length > 256 || description.length > 4000
      || !/^#?[0-9A-F]{6}$/.test(colorHex) || footer.length > 2048) {
      return interaction.reply({ content: 'Provide a panel name, an optional title, description, a six-digit HEX color, and a footer of at most 2,048 characters.', ephemeral: true });
    }
    const save = ctx.db.transaction(() => {
      snapshotCustomPanel(ctx.db, panel.panel_id, interaction.user.id, 'Panel details changed');
      ctx.db.prepare(`
        UPDATE custom_panels SET name = ?, title = ?, description = ?, color_hex = ?, footer_text = ?, updated_at = ?
        WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL
      `).run(name, title, description, colorHex.startsWith('#') ? colorHex : `#${colorHex}`,
        footer, new Date().toISOString(), panel.panel_id, interaction.guildId);
    });
    save();
    return interaction.reply(customPanelDetailsPayload(ctx.db, panelById(ctx.db, panel.panel_id, interaction.guildId), 'Panel details saved as a draft.'));
  }
  const image = interaction.customId.match(/^gv:custom_panel:modal:image:([a-f0-9]{32})$/);
  if (image) {
    const panel = panelById(ctx.db, image[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const imageUrl = interaction.fields.getTextInputValue('image').trim();
    const altText = interaction.fields.getTextInputValue('alt').trim();
    if (!validImageUrl(imageUrl)) return interaction.reply({ content: 'Panel images must be valid HTTPS URLs.', ephemeral: true });
    if (altText.length > 1000) return interaction.reply({ content: 'Image alt text must be 1,000 characters or fewer.', ephemeral: true });
    if (imageUrl && panel.image_mode === 'alt_text' && !altText) {
      return interaction.reply({ content: 'Alt-text display needs a short image description. Enter one or switch to standard image display.', ephemeral: true });
    }
    const save = ctx.db.transaction(() => {
      snapshotCustomPanel(ctx.db, panel.panel_id, interaction.user.id, 'Panel image changed');
      ctx.db.prepare('UPDATE custom_panels SET image_url = ?, image_alt_text = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
        .run(imageUrl || null, altText, new Date().toISOString(), panel.panel_id, interaction.guildId);
    });
    save();
    return interaction.reply(customPanelDetailsPayload(ctx.db, panelById(ctx.db, panel.panel_id, interaction.guildId), 'Panel image saved as a draft.'));
  }
  const buttonsMatch = interaction.customId.match(/^gv:custom_panel:modal:buttons:([a-f0-9]{32})$/);
  if (buttonsMatch) {
    const panel = panelById(ctx.db, buttonsMatch[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const parsed = parsePanelButtons(ctx.db, interaction.guildId, interaction.fields.getTextInputValue('buttons'));
    if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
    if (ctx.db.prepare('SELECT panel_id FROM custom_panel_dropdowns WHERE panel_id = ?').get(panel.panel_id)
      && parsed.buttons.length > dropdownButtonLimit(panel)) {
      return interaction.reply({ content: `A panel with this dropdown layout can have at most ${dropdownButtonLimit(panel)} buttons.`, ephemeral: true });
    }
    savePanelButtons(ctx.db, panel.panel_id, parsed.buttons, interaction.user.id);
    return interaction.reply(customPanelDetailsPayload(ctx.db, panelById(ctx.db, panel.panel_id, interaction.guildId), 'Button actions saved as a draft.'));
  }
  const dropdownMatch = interaction.customId.match(/^gv:custom_panel:modal:dropdown:([a-f0-9]{32})$/);
  if (dropdownMatch) {
    const panel = panelById(ctx.db, dropdownMatch[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const parsed = parsePanelDropdown(ctx.db, interaction.guildId,
      interaction.fields.getTextInputValue('placeholder'), interaction.fields.getTextInputValue('options'));
    if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
    if (parsed.options.length && panelButtons(ctx.db, panel.panel_id).length > dropdownButtonLimit(panel)) {
      return interaction.reply({ content: `A panel with this dropdown layout can have at most ${dropdownButtonLimit(panel)} buttons.`, ephemeral: true });
    }
    savePanelDropdown(ctx.db, panel.panel_id, parsed, interaction.user.id);
    return interaction.reply(customPanelDetailsPayload(ctx.db, panelById(ctx.db, panel.panel_id, interaction.guildId),
      parsed.options.length ? 'Dropdown saved as a draft.' : 'Dropdown removed from the draft.'));
  }
  return interaction.reply({ content: 'This custom panel form is not recognized.', ephemeral: true });
}

async function handleCustomPanelChannelSelect(interaction, ctx) {
  const match = interaction.customId.match(/^gv:custom_panel:channel:([a-f0-9]{32})$/);
  if (!match) return null;
  await interaction.deferUpdate();
  const finish = (payload) => interaction.editReply(payload);
  if (!await ensureManagement(interaction, ctx.db)) return;
  const panel = panelById(ctx.db, match[1], interaction.guildId);
  if (!panel) return finish({ content: 'This custom panel is not available.', embeds: [], components: [] });
  const channelId = interaction.values[0];
  const channel = await interaction.client.channels.fetch(channelId).catch((error) => {
    console.error(`Could not fetch custom panel destination ${channelId}:`, error.message);
    return null;
  });
  if (!channel?.isTextBased() || !channel.send || channel.guildId !== interaction.guildId) {
    return finish({ content: 'I could not access that text channel in this server.', embeds: [], components: [] });
  }
  let guildMember = interaction.guild?.members?.me;
  if (!guildMember && interaction.guild?.members?.fetchMe) {
    try {
      guildMember = await interaction.guild.members.fetchMe();
    } catch (error) {
      console.error('Could not fetch the bot member to check custom panel permissions:', error.message);
    }
  }
  if (!guildMember) {
    return finish({ content: 'I could not verify the bot permissions in that server.', embeds: [], components: [] });
  }
  const permissions = channel.permissionsFor(guildMember);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return finish({ content: 'I need View Channel, Send Messages, and Embed Links permissions in that channel.', embeds: [], components: [] });
  }
  let oldMessage;
  let publicationNotice = '';
  if (panel.channel_id && panel.message_id) {
    try {
      const oldChannel = await interaction.client.channels.fetch(panel.channel_id);
      oldMessage = oldChannel?.isTextBased() ? await oldChannel.messages.fetch(panel.message_id) : null;
      if (!oldMessage) publicationNotice = ' The previous message was not found, so a new one was posted.';
    } catch (error) {
      if (error.code === 10003 || error.code === 10008) {
        publicationNotice = ' The previous channel or message no longer exists, so a new one was posted.';
      } else {
        console.error(`Could not fetch previous custom panel message ${panel.message_id}:`, error.message);
        return finish({
          content: 'I could not access the existing panel message, so I did not publish a second copy. Check the bot’s access to the previous channel and try again.',
          embeds: [],
          components: [],
        });
      }
    }
  }
  const payload = panelPreviewPayload(ctx.db, panel);
  delete payload.allowedMentions;
  let published;
  if (oldMessage?.author?.id === interaction.client.user?.id && panel.channel_id === channelId) {
    published = await oldMessage.edit(payload);
  } else {
    published = await channel.send({ ...payload, allowedMentions: { parse: [] } });
    if (oldMessage?.author?.id === interaction.client.user?.id) {
      try {
        await oldMessage.delete();
      } catch (error) {
        console.error(`Could not remove previous custom panel message ${panel.message_id}:`, error.message);
        publicationNotice = ' The new panel was posted, but the previous message could not be removed; delete that old copy manually.';
      }
    } else if (oldMessage) {
      publicationNotice = ' The new panel was posted, but the previous message was not authored by this bot and was left unchanged.';
    }
  }
  ctx.db.prepare('UPDATE custom_panels SET channel_id = ?, message_id = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
    .run(channelId, published.id, new Date().toISOString(), panel.panel_id, interaction.guildId);
  return finish({
    content: `Custom panel **${panel.name}** was ${panel.message_id && panel.channel_id === channelId ? 'updated' : 'published'} in <#${channelId}>.${publicationNotice}`,
    embeds: [],
    components: [],
  });
}

async function openCustomPanels(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  return interaction.reply({
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🧩 GV GR • CUSTOM PANEL BUILDER',
      'Create custom embeds, configure safe buttons for existing features, link enabled Universal Forms, preview privately, and publish or update a single saved message.')],
    components: customPanelMenu(ctx.db, interaction.guildId),
    ephemeral: true,
  });
}

module.exports = {
  executePanelAction,
  handleCustomPanelButton,
  handleCustomPanelChannelSelect,
  handleCustomPanelModal,
  handleCustomPanelSelect,
  customPanelMenu,
  openCustomPanels,
  panelLayoutPayload,
  panelPreviewPayload,
  parsePanelButtons,
  parsePanelDropdown,
  validateButtonAction,
  panelVersionsPayload,
  restorePanelVersion,
};
