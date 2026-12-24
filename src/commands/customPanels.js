const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  CheckboxGroupBuilder,
  ChannelType,
  ChannelSelectMenuBuilder,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  LabelBuilder,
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
const { getConfigValue, getRoleIds, makeEmbed, memberRoleIds, validId } = require('../utils/discord');
const { parseDiscordEmoji } = require('../utils/emoji');
const { acquireEditLock, releaseEditLock } = require('../utils/editLocks');
const { applyPanelButtonPosition } = require('../utils/panelLayout');

const buttonStyles = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};
const featureActionGuide = [
  {
    name: 'Staff actions',
    actions: [
      ['staff_checkin', 'Check in the staff member and start a shift.'],
      ['staff_checkout', 'Check out the staff member and end the active shift.'],
      ['staff_stats', 'Show the staff member’s private stats.'],
      ['staff_leaderboard', 'Show the permanent Staff Points leaderboard.'],
      ['staff_weekly', 'Show the staff member’s weekly goal progress.'],
      ['staff_streak', 'Show the staff member’s current streak.'],
    ],
  },
  {
    name: 'Staff management actions',
    actions: [
      ['announcement', 'Open the announcement manager.'],
      ['economy_management', 'Open economy management controls.'],
      ['forms_management', 'Open the forms management dashboard.'],
      ['vehicles_management', 'Open the member vehicle picker.'],
      ['clear_bot_messages', 'Open the bot-message cleanup channel picker.'],
      ['session_quick_start', 'Publish the configured Quick Start session.'],
      ['session_start', 'Open the RP session-start form.'],
      ['session_end', 'End the active RP session.'],
    ],
  },
  {
    name: 'Economy actions',
    actions: [
      ['wallet', 'Show your wallet privately.'],
      ['work', 'Claim a reward with your enabled Town Job role.'],
      ['bank', 'Open private deposit and withdrawal controls.'],
      ['shop', 'Browse and buy available shop products.'],
      ['games', 'Open the economy games menu.'],
      ['leaderboard', 'Show the server economy leaderboard.'],
      ['public_leaderboard', 'Open the published public Economy Leaderboard panel.'],
      ['reaction_gate:<message-link>;<emoji>;<panel-id>', 'Require the member’s exact reaction before privately opening a custom panel.'],
      ['review', 'Cast one thumbs-up review for this panel; the five-symbol meter advances to its success emoji.'],
      ['transactions', 'Show your transaction history.'],
      ['daily', 'Claim your daily reward.'],
      ['inventory', 'Show your purchased products.'],
      ['transfer', 'Start a private player-to-player transfer.'],
      ['delivery', 'Start a Delivery Rush game.'],
      ['tickets', 'View and pay your citations privately.'],
    ],
  },
  {
    name: 'Vehicles and applications',
    actions: [
      ['vehicle_register', 'Open the vehicle registration form.'],
      ['vehicle_mine', 'Show your registered vehicles privately.'],
      ['atsv', 'Open the ATSV traffic test.'],
      ['driver_license', 'Open the driver application form.'],
    ],
  },
];
const featureActions = new Set(featureActionGuide.flatMap(({ actions }) => actions.map(([value]) => value)));
const navigablePanels = new Set(['economy', 'economy_daily', 'economy_leaderboard', 'shop', 'townjobs', 'vehicle', 'atsv', 'driver_license']);
const panelActionGuide = [
  ['panel:economy', 'Open the Economy Panel.'],
  ['panel:economy_daily', 'Open the daily Economy Panel.'],
  ['panel:economy_leaderboard', 'Preview the Economy Leaderboard.'],
  ['panel:shop', 'Open the Economy Shop panel.'],
  ['panel:townjobs', 'Open the Town Jobs panel.'],
  ['panel:vehicle', 'Open the Vehicle Registration panel.'],
  ['panel:atsv', 'Open the ATSV panel.'],
  ['panel:driver_license', 'Open the Driver Application panel.'],
];
const otherActionGuide = [
  ['form:PASTE_FORM_ID', 'Open an enabled Universal Form.'],
  ['link:https://example.com', 'Open an HTTPS link.'],
  ['role:PASTE_ROLE_ID', 'Grant an eligible server role.'],
  ['channel:PASTE_CHANNEL_ID', 'Open a server text channel.'],
  ['dm:Write a private message', 'Send a private direct message.'],
  ['reply:Write a private reply', 'Show a private confirmation.'],
  ['reply-panel:PASTE_32_CHAR_PANEL_ID', 'Reply privately with another Custom Panel.'],
  ['reward:100', 'Credit a fixed reward once per action.'],
  ['checkin', 'Confirm check-in and increment this panel counter.'],
  ['support_ticket', 'Open a private support ticket.'],
  ['reaction_gate:MESSAGE_LINK;EMOJI;PANEL_ID', 'Require a message reaction before opening a Custom Panel.'],
  ['role_gate:ROLE_ID;reward:100', 'Require a role before running a protected action.'],
];
const actionPresetGroups = [
  ...featureActionGuide.map((group, index) => ({
    key: `feature_${index}`,
    name: group.name,
    actions: group.actions.map(([token, description]) => ({
      token,
      description,
      label: token.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()),
    })),
  })),
  {
    key: 'panel_navigation',
    name: 'Open another panel',
    actions: panelActionGuide.map(([token, description]) => ({
      token,
      description,
      label: description.replace(/^Open (?:the )?/, '').replace(/\.$/, ''),
    })),
  },
  {
    key: 'other_actions',
    name: 'Links, forms, rewards & replies',
    actions: otherActionGuide.map(([token, description]) => ({
      token,
      description,
      label: token.split(':')[0].replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()),
    })),
  },
];
const allActionPresets = actionPresetGroups.flatMap((group) => group.actions);

function makeId() {
  return randomUUID().replaceAll('-', '');
}

function panelLayoutPayload(panel, notice = '') {
  return applyPanelButtonPosition({
    embeds: [makeEmbed(config.EMBED_COLORS.management, `⚙️ ${panel.name} • Layout`,
      `${notice ? `${notice}\n\n` : ''}Choose button placement, the divider after an image, the divider before buttons, and standard image display or accessible alt text.`)],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:layout_position:${panel.panel_id}`)
        .setPlaceholder('Button placement')
        .addOptions([
          { label: 'Inside the panel', value: 'inside', default: panel.button_position === 'inside' },
          { label: 'Outside the panel', value: 'outside', default: panel.button_position !== 'inside' },
        ])),
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:layout_image_divider:${panel.panel_id}`)
        .setPlaceholder('Divider after image')
        .addOptions([
          { label: 'Show after image', value: 'on', default: Boolean(panel.image_divider_enabled) },
          { label: 'Hide after image', value: 'off', default: !panel.image_divider_enabled },
        ])),
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:layout_button_divider:${panel.panel_id}`)
        .setPlaceholder('Divider before buttons')
        .addOptions([
          { label: 'Show before buttons', value: 'on', default: Boolean(panel.button_divider_enabled ?? panel.divider_enabled) },
          { label: 'Hide before buttons', value: 'off', default: !Boolean(panel.button_divider_enabled ?? panel.divider_enabled) },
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
  }, 'inside');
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
  return panel.button_position === 'inside'
    ? customPanelButtonLimit(panel, true, true)
    : 20;
}

function panelTextComponentCount(panel, includeActionDetails = false) {
  const text = [
    panel.title ? `## ${panel.title}` : '',
    panel.description || '',
    panel.footer_text ? `-# ${panel.footer_text}` : '',
  ].filter(Boolean).join('\n\n');
  return splitPanelText(text).length + Number(includeActionDetails);
}

function customPanelButtonLimit(panel, hasDropdown = false, includeActionDetails = false) {
  if (panel.button_position !== 'inside') return hasDropdown ? 20 : 25;
  const fixedComponents = panelTextComponentCount(panel, includeActionDetails)
    + Number(Boolean(panel.image_url))
    + Number(Boolean(panel.image_url && panel.image_divider_enabled))
    + Number(Boolean(panel.button_divider_enabled ?? panel.divider_enabled))
    + Number(hasDropdown);
  return Math.min(25, Math.max(0, (10 - fixedComponents) * 5));
}

function panelEmbed(panel, variables) {
  const color = /^#?[0-9a-f]{6}$/i.test(panel.color_hex ?? '')
    ? Number.parseInt(panel.color_hex.replace(/^#/, ''), 16)
    : config.EMBED_COLORS.info;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setDescription(interpolateCustomPanelText(panel.description, variables) || ' ');
  if (panel.title) embed.setTitle(interpolateCustomPanelText(panel.title, variables));
  if (panel.footer_text) embed.setFooter({ text: interpolateCustomPanelText(panel.footer_text, variables) });
  if (panel.image_url) embed.setImage(panel.image_url);
  return embed;
}

function panelTitleText(title, variables) {
  const resolvedTitle = interpolateCustomPanelText(title, variables);
  return /^#{1,3}\s/.test(resolvedTitle) ? resolvedTitle : `## ${resolvedTitle}`;
}

function customPanelComponents(db, panelId, { disabled = false } = {}) {
  const buttons = panelButtons(db, panelId);
  const guildId = db.prepare('SELECT guild_id FROM custom_panels WHERE panel_id = ?').get(panelId)?.guild_id
    ?? config.SERVER_ID;
  const rows = [];
  for (let offset = 0; offset < buttons.length; offset += 5) {
    const row = new ActionRowBuilder();
    for (const button of buttons.slice(offset, offset + 5)) {
      const isReview = button.action_type === 'feature' && button.action_value === 'review';
      const reviewSettings = isReview
        ? require('./panelReviews').getPanelReviewSettings(db, guildId, panelId)
        : null;
      const reviewComplete = isReview
        && require('./panelReviews').getReviewCount(db, guildId, 'custom', panelId)
          >= require('./panelReviews').reviewLimit;
      const linkUrl = button.action_type === 'panel' && button.action_value.startsWith('url:')
        ? button.action_value.slice(4)
        : null;
      const builder = new ButtonBuilder()
        .setLabel(reviewComplete ? 'Rating Complete' : button.label)
        .setStyle(reviewComplete ? ButtonStyle.Success : buttonStyles[button.style] ?? ButtonStyle.Secondary)
        .setDisabled(disabled || reviewComplete);
      if (linkUrl && !disabled) {
        builder.setStyle(ButtonStyle.Link).setURL(linkUrl);
      } else {
        builder.setCustomId(disabled ? `gv:custom_panel:preview:${button.button_id}` : `gv:custom_panel:button:${button.button_id}`)
          .setDisabled(disabled || reviewComplete);
      }
      const emoji = reviewComplete ? reviewSettings.successEmoji : button.emoji;
      if (emoji) builder.setEmoji(emoji);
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
    const segment = remaining.slice(0, splitAt);
    if (segment.trim()) displays.push(segment);
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining.trim()) displays.push(remaining);
  return displays;
}

function panelComponentsV2Payload(db, panel, actions, { disabled = false, includeActionDetails = false, variables } = {}) {
  const color = /^#?[0-9a-f]{6}$/i.test(panel.color_hex ?? '')
    ? Number.parseInt(panel.color_hex.replace(/^#/, ''), 16)
    : config.EMBED_COLORS.info;
  const container = new ContainerBuilder().setAccentColor(color);
  if (panel.image_url) {
    const image = new MediaGalleryItemBuilder().setURL(panel.image_url);
    if (panel.image_mode === 'alt_text' && panel.image_alt_text) image.setDescription(panel.image_alt_text);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
  }
  if (panel.image_url && panel.image_divider_enabled) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  const buttons = panelButtons(db, panel.panel_id);
  const dropdown = panelDropdown(db, panel.panel_id);
  const hasReviewAction = buttons.some((button) => button.action_type === 'feature' && button.action_value === 'review')
    || Boolean(dropdown?.options.some((option) => option.action_type === 'feature' && option.action_value === 'review'));
  const checkinCount = Number(variables.checkin_count ?? 0);
  const hasCheckinAction = buttons.some((button) => button.action_type === 'panel'
    && (button.action_value === 'checkin' || button.action_value.startsWith('reaction_checkin_reward:')))
    || Boolean(dropdown?.options.some((option) => option.action_type === 'panel'
      && (option.action_value === 'checkin' || option.action_value.startsWith('reaction_checkin_reward:'))));
  const statusText = [
    hasCheckinAction ? `Check-ins: ${checkinCount.toLocaleString('en-US')}` : '',
    hasReviewAction ? require('./panelReviews').reviewLine(db, panel.guild_id, panel.panel_id, 'custom', panel.panel_id) : '',
  ].filter(Boolean);
  const text = [
    panel.title ? panelTitleText(panel.title, variables) : '',
    interpolateCustomPanelText(panel.description, variables) || '',
    panel.footer_text ? `-# ${interpolateCustomPanelText(panel.footer_text, variables)}` : '',
    statusText.length ? `-# ${statusText.join(' • ')}` : '',
  ].filter(Boolean).join('\n\n');
  for (const display of splitPanelText(text)) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(display));
  }
  if (includeActionDetails) {
    const actionDetails = `**Configured actions**\n${actions.length ? actions.join('\n') : 'No buttons configured yet.'}`.slice(0, 4000);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(actionDetails));
  }
  if (panel.button_divider_enabled ?? panel.divider_enabled) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  const rows = customPanelComponents(db, panel.panel_id, { disabled });
  if (panel.button_position === 'inside') {
    for (const row of rows) container.addActionRowComponents(row);
  }
  if (container.components.every((component) => component.data?.type === 14)) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('This panel has no text or image content configured.'));
  }
  if (panel.button_position === 'inside') {
    return [container];
  }
  return [container, ...rows];
}

function panelPreviewPayload(db, panel, { disabled = false, includeActionDetails = false, variables: overrides = {} } = {}) {
  const variables = customPanelVariables(db, panel, overrides);
  const buttons = panelButtons(db, panel.panel_id);
  const actions = buttons.map((button) => {
    const action = button.action_type === 'feature'
      ? button.action_value
      : button.action_type === 'form'
        ? 'Universal Form'
        : button.action_value.startsWith('url:')
          ? 'External link'
          : `Panel ${button.action_value}`;
    return `${button.position + 1}. **${button.label}** → ${action}`;
  });
  return {
    flags: MessageFlags.IsComponentsV2,
    components: panelComponentsV2Payload(db, panel, actions, { disabled, includeActionDetails, variables }),
    allowedMentions: { parse: [] },
  };
}

function panelControls(db, panel) {
  const panelId = panel.panel_id;
  const reviewStyle = require('./panelReviews').getPanelReviewSettings(db, panel.guild_id, panelId).displayStyle;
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
      new ButtonBuilder().setCustomId(`gv:custom_panel:archive:${panelId}`).setLabel('Archive').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:custom_panel:delete:${panelId}`).setLabel('Delete Panel').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:custom_panel:guide:${panelId}`).setLabel('Action Guide').setStyle(ButtonStyle.Primary),
    ),
    new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`gv:custom_panel:add_action:${panelId}`)
      .setLabel('Add Action')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Success)),
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`gv:custom_panel:rating_style:${panelId}`)
      .setPlaceholder(`Rating design: ${reviewStyle === 'bar' ? 'Framed Meter' : 'Classic Stars'}`)
      .addOptions([
        { label: 'Classic Stars', value: 'stars', default: reviewStyle === 'stars' },
        { label: 'Framed Meter', value: 'bar', default: reviewStyle === 'bar' },
      ])),
  ];
}

function actionPresetGroupsPayload(panelId) {
  return {
    content: 'Choose an action group to add a prefilled button. Target-specific examples can be edited before saving.',
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`gv:custom_panel:add_action_group:${panelId}`)
      .setPlaceholder('Choose a button action group')
      .addOptions(actionPresetGroups.map((group) => ({
        label: group.name,
        value: group.key,
        description: `${group.actions.length} prefilled actions`,
      }))))],
    ephemeral: true,
  };
}

function actionPresetPayload(panelId, group) {
  return {
    content: `Choose a prefilled action from **${group.name}**.`,
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`gv:custom_panel:add_action:${group.key}:${panelId}`)
      .setPlaceholder('Choose an action to add')
      .addOptions(group.actions.map((action) => ({
        label: action.label.slice(0, 100),
        value: action.token,
        description: action.description.slice(0, 100),
      }))))],
    ephemeral: true,
  };
}

function actionPresetModal(panelId, presetIndex) {
  const preset = allActionPresets[presetIndex];
  if (!preset) return null;
  const fields = [
    ['label', 'Button label', TextInputStyle.Short, 80, preset.label],
    ['emoji', 'Emoji (optional)', TextInputStyle.Short, 100, ''],
    ['style', 'Style: primary/secondary/success/danger', TextInputStyle.Short, 9, 'secondary'],
    ['action', 'Action token (edit sample IDs)', TextInputStyle.Short, 512, preset.token],
  ];
  return new ModalBuilder()
    .setCustomId(`gv:custom_panel:modal:add_action_${presetIndex}:${panelId}`)
    .setTitle('Add Prefilled Panel Action')
    .addComponents(fields.map(([id, label, style, maxLength, value]) => {
      const input = new TextInputBuilder().setCustomId(id).setLabel(label)
        .setStyle(style).setMaxLength(maxLength).setRequired(id !== 'emoji');
      if (value) input.setValue(value);
      if (id === 'action') input.setPlaceholder('Replace any sample IDs or message content before saving.');
      return new ActionRowBuilder().addComponents(input);
    }));
}

function buttonGuidePayload() {
  const embed = makeEmbed(
    config.EMBED_COLORS.management,
    '🧭 Custom Panel Action Guide',
    'Use the exact action token after the final `|` in each button or dropdown option. Configure the target panel or form first. Text supports `{{member}}`, `{{member_name}}`, `{{member_id}}`, `{{server_name}}`, `{{server_id}}`, `{{current_time}}`, `{{checkin_count}}`, `{{review_rating}}`, and `{{review_count}}`; available game-template variables appear in Panel Editor.',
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
        '`reply-panel:<panel-id>` — Privately reply with a custom panel.',
        '`reward:<amount>` — Credit the player a fixed amount once per action.',
        '`checkin` — Privately confirm check-in and increment the panel counter.',
        '**Reaction-gated rewards:** In **Edit Buttons**, check **Require a reaction before a reward can be claimed**, then set the exact message link and emoji. Reward buttons verify the reaction, grant the prize once, and increment the check-in counter from that same button.',
        '`support_ticket` — Open a private support channel with a close button.',
        '`reaction_gate:<message-link>;<emoji>;<panel-id>` — Require that exact reaction before privately opening the destination custom panel.',
      ].join('\n'),
    },
    {
      name: 'Role-gated actions',
      value: '`role_gate:<role-id>;<action>` — Require that role before running a protected link, role grant, money reward, or reply-panel action.',
    },
  );
  return { embeds: [embed], ephemeral: true };
}

function customPanelDetailsPayload(db, panel, notice = '') {
  const buttons = panelButtons(db, panel.panel_id);
  const dropdown = panelDropdown(db, panel.panel_id);
  const reviewStyle = require('./panelReviews').getPanelReviewSettings(db, panel.guild_id, panel.panel_id).displayStyle;
  const description = [
    notice,
    `**Panel ID:** \`${panel.panel_id}\``,
    `**Status:** ${panel.channel_id && panel.message_id ? `Published in <#${panel.channel_id}>` : 'Not published'}`,
    `**Buttons:** ${buttons.length}/25 · ${panel.button_position === 'inside' ? 'inside panel' : 'outside panel'}`,
    `**Dropdown:** ${dropdown ? `${dropdown.options.length} options` : 'None'}`,
    `**Rating design:** ${reviewStyle === 'bar' ? 'Framed Meter' : 'Classic Stars'}`,
    `**Divider after image:** ${panel.image_divider_enabled ? 'On' : 'Off'}`,
    `**Divider before buttons:** ${(panel.button_divider_enabled ?? panel.divider_enabled) ? 'On' : 'Off'}`,
    `**Image display:** ${panel.image_mode === 'alt_text' ? 'Alt text' : 'Standard'}${panel.image_alt_text ? ' (description saved)' : ''}`,
    '',
    panel.description || 'No description set.',
  ].filter(Boolean).join('\n');
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, `🎨 ${panel.name}`, description)],
    components: panelControls(db, panel),
    ephemeral: true,
  };
}

function customPanelDetailsUpdatePayload(interaction, db, panel, notice = '') {
  const payload = customPanelDetailsPayload(db, panel, notice);
  return interaction.message?.flags?.has?.(MessageFlags.IsComponentsV2)
    ? applyPanelButtonPosition(payload, 'inside')
    : payload;
}

function customPanelInteractionUpdatePayload(interaction, content, rows = []) {
  if (interaction.message?.flags?.has?.(MessageFlags.IsComponentsV2)) {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    rows.forEach((row) => container.addActionRowComponents(row));
    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
    };
  }
  return { content, embeds: [], components: rows };
}

async function removePublishedCustomPanel(interaction, panel) {
  if (!panel.channel_id || !panel.message_id) return;
  let message;
  try {
    const channel = await interaction.client.channels.fetch(panel.channel_id);
    if (!channel?.isTextBased()) {
      throw new Error('The saved panel channel is no longer a text channel.');
    }
    message = await channel.messages.fetch(panel.message_id);
  } catch (error) {
    if ([10003, 10008].includes(Number(error.code))) return;
    throw error;
  }
  if (message.author?.id !== interaction.client.user?.id) {
    throw new Error('The saved published message was not created by this bot.');
  }
  await message.delete();
}

function deleteCustomPanel(db, panel) {
  return db.transaction(() => {
    db.prepare('DELETE FROM custom_panel_versions WHERE panel_id = ?').run(panel.panel_id);
    db.prepare('DELETE FROM panel_review_settings WHERE guild_id = ? AND panel_key = ?')
      .run(panel.guild_id, panel.panel_id);
    db.prepare("DELETE FROM panel_review_votes WHERE guild_id = ? AND target_type = 'custom' AND target_id = ?")
      .run(panel.guild_id, panel.panel_id);
    db.prepare("DELETE FROM panel_edit_locks WHERE scope = 'custom_panel' AND target_id = ?")
      .run(panel.panel_id);
    return db.prepare('DELETE FROM custom_panels WHERE panel_id = ? AND guild_id = ?')
      .run(panel.panel_id, panel.guild_id).changes;
  })();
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

function interpolateCustomPanelText(value, variables) {
  return String(value ?? '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (token, rawKey) => {
    const key = rawKey.toLowerCase();
    return Object.hasOwn(variables, key) ? String(variables[key]) : token;
  });
}

function customPanelVariables(db, panel, overrides = {}) {
  const checkinCount = db.prepare('SELECT COALESCE(SUM(count), 0) AS count FROM custom_panel_checkins WHERE panel_id = ?')
    .get(panel.panel_id).count;
  return {
    checkin_count: checkinCount,
    member_count: '',
    current_time: `<t:${Math.floor(Date.now() / 1000)}:F>`,
    server_id: panel.guild_id,
    ...require('./panelReviews').reviewTemplateVariables(
      db, panel.guild_id, panel.panel_id, 'custom', panel.panel_id,
    ),
    ...overrides,
  };
}

function serializePanelAction(actionType, actionValue) {
  if (actionType === 'feature') return actionValue;
  if (actionType === 'form') return `form:${actionValue}`;
  if (actionType === 'panel' && actionValue.startsWith('reaction_checkin_reward:')) {
    const reward = actionValue.match(/^reaction_checkin_reward:[^;]+;[^;]+;(\d+)$/);
    if (reward) return `reward:${reward[1]}`;
  }
  if (actionValue.startsWith('url:')) return `link:${actionValue.slice(4)}`;
  return actionValue;
}

function buttonListModal(db, panel) {
  const rows = panelButtons(db, panel.panel_id);
  const configuredGate = rows.map((button) => (
    button.action_type === 'panel'
      ? parseReactionCheckinRewardAction(panel.guild_id, button.action_value)
      : null
  )).find(Boolean);
  const value = rows.map((button) =>
    `${button.label}|${button.emoji}|${button.style}|${serializePanelAction(button.action_type, button.action_value)}`)
    .join('\n');
  const buttonsInput = new TextInputBuilder().setCustomId('buttons')
    .setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(false)
    .setPlaceholder('Wallet||secondary|wallet\nPrize|🎁|success|reward:500');
  if (value) buttonsInput.setValue(value);
  const requiredReaction = new CheckboxGroupBuilder()
    .setCustomId('require-reaction')
    .setOptions([{
      label: 'Require a reaction before a reward can be claimed',
      value: 'required',
      default: Boolean(configuredGate),
    }])
    .setMinValues(0)
    .setMaxValues(1)
    .setRequired(false);
  const messageLinkInput = new TextInputBuilder().setCustomId('reaction-message-link')
    .setStyle(TextInputStyle.Short).setMaxLength(512).setRequired(false)
    .setPlaceholder('https://discord.com/channels/server/channel/message');
  if (configuredGate) messageLinkInput.setValue(configuredGate.messageLink);
  const reactionEmojiInput = new TextInputBuilder().setCustomId('reaction-emoji')
    .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(false)
    .setPlaceholder('✅ or <a:rules:12345678901234567>');
  if (configuredGate) reactionEmojiInput.setValue(configuredGate.requiredEmoji);
  return new ModalBuilder()
    .setCustomId(`gv:custom_panel:modal:buttons:${panel.panel_id}`)
    .setTitle('Configure Panel Buttons')
    .addLabelComponents(
      new LabelBuilder().setLabel('Buttons: label|emoji|style|action').setTextInputComponent(buttonsInput),
      new LabelBuilder()
        .setLabel('Reaction requirement')
        .setDescription('When checked, each reward action also checks in the member after the required reaction.')
        .setCheckboxGroupComponent(requiredReaction),
      new LabelBuilder().setLabel('Required Discord message link').setTextInputComponent(messageLinkInput),
      new LabelBuilder().setLabel('Required reaction emoji').setTextInputComponent(reactionEmojiInput),
    );
}

function dropdownModal(db, panel) {
  const dropdown = panelDropdown(db, panel.panel_id);
  const options = dropdown?.options ?? [];
  const value = options.map((option) =>
    `${option.label}|${option.description}|${option.emoji}|${serializePanelAction(option.action_type, option.action_value)}`)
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

function parseRoleGateAction(db, guildId, action) {
  const match = String(action ?? '').match(/^role_gate:(\d{17,20});(.+)$/);
  if (!match) return null;
  const nested = validateButtonAction(db, guildId, match[2]);
  if (nested.error || nested.type !== 'panel'
    || !/^(url:|role:|reward:|reply-panel:)/.test(nested.value)) {
    return null;
  }
  return {
    roleId: match[1],
    actionType: nested.type,
    actionValue: nested.value,
    actionToken: match[2],
  };
}

function validateButtonAction(db, guildId, rawAction) {
  const action = String(rawAction ?? '').trim();
  if (featureActions.has(action)) return { type: 'feature', value: action };
  if (action.startsWith('reaction_checkin_reward:')) {
    return parseReactionCheckinRewardAction(guildId, action)
      ? { type: 'panel', value: action }
      : { error: 'Use the reaction checkbox with a reward action, a same-server message link, and an exact emoji.' };
  }
  if (action.startsWith('reaction_gate:')) {
    return parseReactionGateAction(db, guildId, action)
      ? { type: 'panel', value: action }
      : { error: 'Use reaction_gate:<same-server-message-link>;<exact-emoji>;<active-custom-panel-id>.' };
  }
  if (action.startsWith('role_gate:')) {
    return parseRoleGateAction(db, guildId, action)
      ? { type: 'panel', value: action }
      : { error: 'Use role_gate:<role-id>;link:<https-url>, role:<role-id>, reward:<amount>, or reply-panel:<panel-id>.' };
  }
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
  if (/^reply-panel:[a-f0-9]{32}$/.test(action)) {
    const panelId = action.slice(12);
    const panel = db.prepare('SELECT panel_id FROM custom_panels WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL')
      .get(panelId, guildId);
    if (panel) return { type: 'panel', value: `reply-panel:${panelId}` };
    return { error: 'Choose an active Custom Panel ID from this server.' };
  }
  if (action.startsWith('reward:')) {
    const rawAmount = action.slice(7).trim();
    if (/^\d+$/.test(rawAmount)) {
      const amount = Number(rawAmount);
      if (Number.isSafeInteger(amount) && amount >= 1 && amount <= 1_000_000_000) {
        return { type: 'panel', value: `reward:${amount}` };
      }
    }
    return { error: 'Reward amounts must be whole numbers from 1 to 1,000,000,000.' };
  }
  if (action === 'checkin') return { type: 'panel', value: 'checkin' };
  if (action === 'support_ticket') return { type: 'panel', value: 'support_ticket' };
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
  return { error: 'Choose a supported feature, enabled form ID, panel key, HTTPS link, role/channel ID, dm:message, reply:message, reply-panel:<panel-id>, reward:<amount>, checkin, or support_ticket.' };
}

function isSupportedFeatureAction(action) {
  return featureActions.has(String(action ?? '').trim());
}

function parseReactionMessageTarget(guildId, messageLink, requiredEmoji) {
  let url;
  try { url = new URL(messageLink); } catch { return null; }
  if (url.protocol !== 'https:' || !['discord.com', 'www.discord.com', 'discordapp.com', 'www.discordapp.com'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) return null;
  const messageMatch = url.pathname.match(/^\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/);
  if (!messageMatch || messageMatch[1] !== guildId) return null;
  try {
    new ButtonBuilder().setCustomId('gv:reaction_gate:validate').setLabel('Verify')
      .setStyle(ButtonStyle.Secondary).setEmoji(requiredEmoji).toJSON();
  } catch {
    return null;
  }
  return {
    guildId: messageMatch[1],
    channelId: messageMatch[2],
    messageId: messageMatch[3],
    messageLink,
    requiredEmoji,
  };
}

function parseReactionCheckinRewardAction(guildId, actionValue) {
  const match = actionValue.match(/^reaction_checkin_reward:([^;]+);([^;]+);(\d+)$/i);
  if (!match) return null;
  const [, messageLink, requiredEmoji, rawAmount] = match;
  const message = parseReactionMessageTarget(guildId, messageLink, requiredEmoji);
  const amount = Number(rawAmount);
  if (!message || !Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000_000) return null;
  return { ...message, amount };
}

function parseReactionGateAction(db, guildId, actionValue) {
  const match = actionValue.match(/^reaction_gate:([^;]+);([^;]+);([a-f0-9]{32})$/i);
  if (!match) return null;
  const [, messageLink, requiredEmoji, destinationPanelId] = match;
  const message = parseReactionMessageTarget(guildId, messageLink, requiredEmoji);
  if (!message) return null;
  const destination = db.prepare(`
    SELECT panel_id, name FROM custom_panels
    WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL
  `).get(destinationPanelId, guildId);
  if (!destination) return null;
  return {
    ...message,
    destinationPanelId,
    destinationPanelName: destination.name,
  };
}

async function validatePanelEmojiAvailability(db, guild, panel) {
  const emojiValues = [
    ...panelButtons(db, panel.panel_id).map((button) => button.emoji),
    ...(panelDropdown(db, panel.panel_id)?.options ?? []).map((option) => option.emoji),
  ];
  const reviewSettings = require('./panelReviews').getPanelReviewSettings(db, panel.guild_id, panel.panel_id);
  emojiValues.push(reviewSettings.buttonEmoji, reviewSettings.filledEmoji,
    reviewSettings.emptyEmoji, reviewSettings.successEmoji);
  for (const value of emojiValues) {
    if (!value) continue;
    const emoji = parseDiscordEmoji(String(value));
    if (!emoji) return `The emoji ${value} is not a valid Discord Unicode or custom emoji. Edit the panel and choose a valid emoji.`;
    if (emoji.type !== 'custom' || !guild?.emojis?.fetch) continue;
    try {
      const fetchedEmoji = await guild.emojis.fetch(emoji.id);
      if (!fetchedEmoji || fetchedEmoji.available === false) {
        return `The custom emoji ${value} is unavailable to this bot in the current server. Use an emoji from this server or a Unicode emoji.`;
      }
    } catch {
      return `The custom emoji ${value} is unavailable to this bot in the current server. Use an emoji from this server or a Unicode emoji.`;
    }
  }
  return null;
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
    if (cleanEmoji && !parseDiscordEmoji(cleanEmoji)) {
      return { error: `Button ${position + 1} has an invalid emoji. Use one Unicode emoji or a custom emoji from this server.` };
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
    if (cleanEmoji && !parseDiscordEmoji(cleanEmoji)) {
      return { error: `Dropdown option ${position + 1} has an invalid emoji. Use one Unicode emoji or a custom emoji from this server.` };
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
  if (!dropdown.options.length) {
    db.prepare('DELETE FROM custom_panel_dropdowns WHERE panel_id = ?').run(panelId);
    return;
  }
  const buttons = panelButtons(db, panelId);
  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  const buttonLimit = customPanelButtonLimit(panel, true, true);
  if (buttons.length > buttonLimit) {
    throw new Error(`A panel with this dropdown layout can have at most ${buttonLimit} buttons.`);
  }
  db.prepare(`
    INSERT INTO custom_panel_dropdowns (panel_id, placeholder, options_json) VALUES (?, ?, ?)
    ON CONFLICT(panel_id) DO UPDATE SET placeholder = excluded.placeholder, options_json = excluded.options_json
  `).run(panelId, dropdown.placeholder, JSON.stringify(dropdown.options));
  db.prepare('UPDATE custom_panels SET updated_at = ? WHERE panel_id = ?').run(new Date().toISOString(), panelId);
}

function savePanelButtons(db, panelId, buttons, actorId) {
  const save = db.transaction(() => {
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

function formatRequiredReaction(emoji) {
  const custom = emoji.match(/^<a?:[a-zA-Z0-9_]+:(\d{17,20})>$/);
  return custom ? custom[1] : emoji;
}

async function memberHasRequiredReaction(reaction, userId) {
  let after;
  while (true) {
    const users = await reaction.users.fetch({ limit: 100, ...(after ? { after } : {}) });
    if (users.has(userId)) return true;
    if (users.size < 100) return false;
    after = [...users.values()].at(-1)?.id;
    if (!after) return false;
  }
}

function reactionEmojiMatches(candidate, requiredEmoji) {
  const customEmoji = requiredEmoji.match(/^<a?:[a-zA-Z0-9_]+:(\d{17,20})>$/);
  if (customEmoji) return candidate.emoji.id === customEmoji[1];
  const normalize = (emoji) => String(emoji ?? '').normalize('NFC').replace(/[\uFE0E\uFE0F]/g, '');
  return !candidate.emoji.id && normalize(candidate.emoji.name) === normalize(requiredEmoji);
}

async function verifyRequiredReaction(interaction, gate) {
  const channel = await interaction.client.channels.fetch(gate.channelId);
  if (!channel?.isTextBased() || channel.guildId !== interaction.guildId || !channel.messages?.fetch) {
    return { error: 'I could not access the configured reaction message in this server.' };
  }
  const botMember = interaction.guild?.members?.me
    ?? (interaction.guild?.members?.fetchMe ? await interaction.guild.members.fetchMe() : null);
  const permissions = botMember ? channel.permissionsFor(botMember) : null;
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.ReadMessageHistory)) {
    return { error: 'The bot needs View Channel and Read Message History access to check the required reaction.' };
  }
  const message = await channel.messages.fetch({ message: gate.messageId, force: true });
  if (message.guildId !== interaction.guildId) {
    return { error: 'The configured reaction message is not in this server.' };
  }
  const reaction = message.reactions.cache.find((candidate) => reactionEmojiMatches(candidate, gate.requiredEmoji));
  return { reacted: Boolean(reaction && await memberHasRequiredReaction(reaction, interaction.user.id)) };
}

function reactionGatePromptPayload(db, gate, interaction) {
  const panelEditor = require('./panelEditor');
  const embed = panelEditor.renderPanelEmbed(db, 'reaction_gate_denied', {
    member: `<@${interaction.user.id}>`,
    required_reaction: gate.requiredEmoji,
    reaction_message_url: `https://discord.com/channels/${gate.guildId}/${gate.channelId}/${gate.messageId}`,
    destination_panel: gate.destinationPanelName,
  });
  const settings = panelEditor.getPanelEditorConfig(db, 'reaction_gate_denied');
  const container = new ContainerBuilder().setAccentColor(embed.data.color ?? config.EMBED_COLORS.warning);
  const image = embed.data.image?.url;
  if (image && settings.headerImagePosition === 'top') {
    const galleryItem = new MediaGalleryItemBuilder().setURL(image);
    if (settings.headerImageAltText) galleryItem.setDescription(settings.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(galleryItem));
    if (settings.imageDividerEnabled) container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }
  if (embed.data.author?.name) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`*${embed.data.author.name}*`));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${embed.data.title ?? '🔒 Reaction Required'}`));
  if (settings.titleDividerEnabled) container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  if (embed.data.description) {
    for (let offset = 0; offset < embed.data.description.length; offset += 4000) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(embed.data.description.slice(offset, offset + 4000)));
    }
  }
  for (const field of embed.data.fields ?? []) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${field.name}**\n${field.value}`));
  }
  if (embed.data.footer?.text) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${embed.data.footer.text}`));
  if (image && settings.headerImagePosition === 'bottom') {
    const galleryItem = new MediaGalleryItemBuilder().setURL(image);
    if (settings.headerImageAltText) galleryItem.setDescription(settings.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(galleryItem));
    if (settings.imageDividerEnabled) container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }
  if (settings.buttonDividerEnabled) container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  const linkButton = new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(settings.buttonLabels[0]?.label || 'React to the message')
    .setURL(`https://discord.com/channels/${gate.guildId}/${gate.channelId}/${gate.messageId}`);
  if (settings.buttonLabels[0]?.emoji) linkButton.setEmoji(settings.buttonLabels[0].emoji);
  container.addActionRowComponents(new ActionRowBuilder().addComponents(linkButton));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    ephemeral: true,
    allowedMentions: { parse: [] },
  };
}

async function handleReactionGate(interaction, ctx, actionValue) {
  const gate = parseReactionGateAction(ctx.db, interaction.guildId, actionValue);
  if (!gate) {
    return interaction.reply({ content: 'This reaction gate is no longer configured correctly.', ephemeral: true });
  }
  if (typeof interaction.deferReply === 'function' && !interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ ephemeral: true });
  }
  const respond = (payload) => interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(payload)
    : interaction.reply({ ...payload, ephemeral: true });

  try {
    const verification = await verifyRequiredReaction(interaction, gate);
    if (verification.error) return respond({ content: verification.error });
    if (!verification.reacted) {
      return respond(reactionGatePromptPayload(ctx.db, gate, interaction));
    }
    const destination = panelById(ctx.db, gate.destinationPanelId, interaction.guildId);
    if (!destination) {
      return respond({ content: 'The destination custom panel is no longer available. Ask staff to configure the gate again.' });
    }
    return respond({
      ...panelPreviewPayload(ctx.db, destination, {
        variables: {
          member: `<@${interaction.user.id}>`,
          member_id: interaction.user.id,
          member_name: interaction.user.globalName ?? interaction.user.username ?? '',
          member_count: interaction.guild?.memberCount ?? '',
          server_name: interaction.guild?.name ?? '',
          server_id: interaction.guildId,
        },
      }),
      ephemeral: true,
    });
  } catch (error) {
    console.error(`Could not verify reaction gate for message ${gate.messageId}:`, error.message);
    return respond({ content: 'I could not verify the required reaction right now. Please try again later.' });
  }
}

function reactionClaimPromptPayload(gate) {
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.warning)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `React with ${gate.requiredEmoji} to [the required message](https://discord.com/channels/${gate.guildId}/${gate.channelId}/${gate.messageId}), then press this button again to claim your reward and check in.`,
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Open Required Message')
        .setURL(`https://discord.com/channels/${gate.guildId}/${gate.channelId}/${gate.messageId}`),
    ));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

async function claimReactionCheckinReward(interaction, ctx, actionValue, actionId, panelId) {
  if (!actionId || !panelId) {
    return interaction.reply({ content: 'This reaction-gated reward is not attached to a valid panel action.', ephemeral: true });
  }
  const gate = parseReactionCheckinRewardAction(interaction.guildId, actionValue);
  if (!gate) {
    return interaction.reply({ content: 'This reaction-gated reward is no longer configured correctly.', ephemeral: true });
  }
  if (typeof interaction.deferReply === 'function' && !interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ ephemeral: true });
  }
  const respond = (payload) => interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(payload)
    : interaction.reply({ ...payload, ephemeral: true });
  let verification;
  try {
    verification = await verifyRequiredReaction(interaction, gate);
  } catch (error) {
    console.error(`Could not verify reaction for custom panel reward ${panelId}:`, error.message);
    return respond({ content: 'I could not verify the required reaction right now. Your check-in and reward were not recorded.' });
  }
  if (verification.error) return respond({ content: verification.error });
  if (!verification.reacted) return respond(reactionClaimPromptPayload(gate));

  const economy = require('./economy');
  const now = new Date().toISOString();
  const actionKey = interaction.values?.[0] ?? interaction.customId;
  const idempotencyKey = `custom_panel_reaction_reward:${interaction.guildId}:${interaction.user.id}:${actionKey}`;
  let result;
  try {
    result = ctx.db.transaction(() => {
      if (ctx.db.prepare('SELECT 1 FROM economy_transactions WHERE idempotency_key = ?').get(idempotencyKey)) {
        return { alreadyClaimed: true };
      }
      const account = economy.ensureEconomyAccount(ctx.db, interaction.user.id, now);
      const walletAfter = account.wallet_balance + gate.amount;
      const lifetimeAfter = account.lifetime_earnings + gate.amount;
      if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
        throw new Error('This reward would exceed the safe account balance limit.');
      }
      ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
        .run(walletAfter, lifetimeAfter, interaction.user.id);
      ctx.db.prepare(`
        INSERT INTO custom_panel_checkins (panel_id, action_id, count) VALUES (?, ?, 1)
        ON CONFLICT(panel_id, action_id) DO UPDATE SET count = count + 1
      `).run(panelId, actionId);
      const checkinCount = ctx.db.prepare(
        'SELECT COALESCE(SUM(count), 0) AS count FROM custom_panel_checkins WHERE panel_id = ?',
      ).get(panelId).count;
      economy.recordEconomyTransaction(ctx.db, {
        userId: interaction.user.id,
        type: 'custom_panel_reward',
        amount: gate.amount,
        walletAfter,
        bankAfter: account.bank_balance,
        description: 'Reaction-gated custom panel check-in reward',
        metadata: { panelAction: actionValue },
        idempotencyKey,
        now,
      });
      return { alreadyClaimed: false, walletAfter, checkinCount };
    })();
  } catch (error) {
    console.error(`Could not grant reaction-gated custom panel reward for ${panelId}:`, error);
    return respond({ content: 'I could not grant this reward. Your check-in was not recorded; please try again or contact staff.' });
  }
  if (result.alreadyClaimed) {
    return respond({ content: 'You already claimed this reward and checked in.' });
  }

  let refreshFailed = false;
  const panel = panelById(ctx.db, panelId, interaction.guildId);
  if (panel?.channel_id && panel.message_id) {
    try {
      const channel = await interaction.client.channels.fetch(panel.channel_id);
      if (!channel?.isTextBased() || channel.guildId !== interaction.guildId) {
        throw new Error('The published custom panel channel is unavailable.');
      }
      const message = await channel.messages.fetch(panel.message_id);
      if (!message) throw new Error('The published custom panel message is unavailable.');
      await message.edit(panelPreviewPayload(ctx.db, panel));
    } catch (error) {
      refreshFailed = true;
      console.error(`Could not refresh check-in counter for custom panel ${panelId}:`, error.message);
    }
  }
  const currencyName = economy.getEconomySettings(ctx.db).currencyName;
  return respond({
    content: `You are checked in! **Check-ins:** ${result.checkinCount.toLocaleString('en-US')}. You received **${gate.amount.toLocaleString('en-US')} ${currencyName}**.${refreshFailed ? ' Your reward was granted, but the panel counter could not refresh; please contact staff.' : ''}`,
    allowedMentions: { parse: [] },
  });
}

async function executePanelAction(interaction, ctx, actionType, actionValue, actionId = null, panelId = null) {
  if (actionType === 'panel' && actionValue.startsWith('role_gate:')) {
    return executeRoleGateAction(interaction, ctx, actionValue, actionId, panelId);
  }
  if (actionType === 'feature' && actionValue === 'review') {
    if (panelId) return require('./panelReviews').recordPanelReview(interaction, ctx, 'custom', panelId);
    const sessionMatch = String(actionId ?? '').match(/^session:(\d+):\d+$/);
    if (sessionMatch) return require('./panelReviews').recordPanelReview(interaction, ctx, 'session', sessionMatch[1]);
    return interaction.reply({ content: 'This review button is not attached to a supported panel.', ephemeral: true });
  }

  if (actionType === 'form') {
    return require('./universalForms').openUniversalFormById(interaction, ctx, actionValue);
  }
  if (actionType === 'panel') {
    if (actionValue.startsWith('reaction_gate:')) {
      return handleReactionGate(interaction, ctx, actionValue);
    }
    if (actionValue.startsWith('reaction_checkin_reward:')) {
      return claimReactionCheckinReward(interaction, ctx, actionValue, actionId, panelId);
    }
    if (actionValue === 'support_ticket') return openSupportTicket(interaction, ctx);
    if (actionValue.startsWith('reply-panel:')) {
      const panelId = actionValue.slice(12);
      const panel = panelById(ctx.db, panelId, interaction.guildId);
      if (!panel) return interaction.reply({ content: 'That custom panel is no longer available.', ephemeral: true });
      return interaction.reply({
        ...panelPreviewPayload(ctx.db, panel, {
          variables: {
            member: `<@${interaction.user.id}>`,
            member_id: interaction.user.id,
            member_name: interaction.user.globalName ?? interaction.user.username ?? '',
            member_count: interaction.guild?.memberCount ?? '',
            server_name: interaction.guild?.name ?? '',
            server_id: interaction.guildId,
          },
        }),
        ephemeral: true,
      });
    }
    if (actionValue === 'checkin') {
      if (!actionId || !panelId) {
        return interaction.reply({ content: 'This check-in action is not configured correctly.', ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      let count;
      try {
        count = ctx.db.transaction(() => {
          ctx.db.prepare(`
            INSERT INTO custom_panel_checkins (panel_id, action_id, count) VALUES (?, ?, 1)
            ON CONFLICT(panel_id, action_id) DO UPDATE SET count = count + 1
          `).run(panelId, actionId);
          return ctx.db.prepare('SELECT COALESCE(SUM(count), 0) AS count FROM custom_panel_checkins WHERE panel_id = ?')
            .get(panelId).count;
        })();
      } catch (error) {
        console.error(`Could not record custom panel check-in for ${panelId}:`, error);
        return interaction.editReply({ content: 'I could not record your check-in. Please try again later.' });
      }
      const panel = panelById(ctx.db, panelId, interaction.guildId);
      if (panel?.channel_id && panel.message_id) {
        try {
          const channel = await interaction.client.channels.fetch(panel.channel_id);
          const message = channel?.isTextBased() ? await channel.messages.fetch(panel.message_id) : null;
          if (message) await message.edit(panelPreviewPayload(ctx.db, panel));
        } catch (error) {
          console.error(`Could not refresh custom panel check-in counter for ${panelId}:`, error.message);
        }
      }
      return interaction.editReply({
        content: `You are checked in! **Check-ins:** ${count.toLocaleString('en-US')}.`,
        allowedMentions: { parse: [] },
      });
    }
    if (actionValue.startsWith('reward:')) {
      const amount = Number(actionValue.slice(7));
      const economy = require('./economy');
      const now = new Date();
      const actionKey = interaction.values?.[0] ?? interaction.customId;
      const idempotencyKey = `custom_panel_reward:${interaction.guildId}:${interaction.user.id}:${actionKey}`;
      if (ctx.db.prepare('SELECT 1 FROM economy_transactions WHERE idempotency_key = ?').get(idempotencyKey)) {
        return interaction.reply({ content: 'You already received this panel reward.', ephemeral: true });
      }
      try {
        const result = ctx.db.transaction(() => {
          const account = economy.ensureEconomyAccount(ctx.db, interaction.user.id, now.toISOString());
          const walletAfter = account.wallet_balance + amount;
          const lifetimeAfter = account.lifetime_earnings + amount;
          if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
            throw new Error('This reward would exceed the safe account balance limit.');
          }
          ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
            .run(walletAfter, lifetimeAfter, interaction.user.id);
          economy.recordEconomyTransaction(ctx.db, {
            userId: interaction.user.id,
            type: 'custom_panel_reward',
            amount,
            walletAfter,
            bankAfter: account.bank_balance,
            description: 'Custom panel reward',
            metadata: { panelAction: actionValue },
            idempotencyKey,
            now: now.toISOString(),
          });
          return walletAfter;
        })();
        const currencyName = economy.getEconomySettings(ctx.db).currencyName;
        const displayAmount = `${amount.toLocaleString('en-US')} ${currencyName}`;
        return interaction.reply({
          content: `You received **${displayAmount}**.\n**Wallet:** ${(result).toLocaleString('en-US')} ${currencyName}`,
          ephemeral: true,
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        console.error('Could not credit custom panel reward:', error);
        return interaction.reply({ content: 'I could not credit this panel reward. Please try again later.', ephemeral: true });
      }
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
  const staffRoutes = {
    staff_checkin: 'gv:center:checkin',
    staff_checkout: 'gv:center:checkout',
    staff_stats: 'gv:center:stats',
    staff_leaderboard: 'gv:center:leaderboard',
    staff_weekly: 'gv:center:weekly',
    staff_streak: 'gv:center:streak',
  };
  if (staffRoutes[actionValue]) {
    const staffCenter = require('./staffCenter');
    return staffCenter.handleStaffCenterButton(
      interaction,
      ctx,
      staffRoutes[actionValue],
    );
  }
  if (actionValue === 'announcement') {
    return require('./announcementManager').openAnnouncementManager(interaction, ctx);
  }
  if (actionValue === 'economy_management') {
    return require('./economy').handleEconomyManagementButton(
      interaction,
      ctx,
      'mgmt:economy',
    );
  }
  if (actionValue === 'forms_management') {
    return require('./forms').openFormsDashboard(interaction, ctx);
  }
  if (actionValue === 'vehicles_management') {
    if (!await require('./staff').ensureManagement(interaction, ctx.db)) return;
    return interaction.reply({
      ...require('./vehicles').vehicleMemberPickerPayload(),
      ephemeral: true,
    });
  }
  if (actionValue === 'clear_bot_messages') {
    return require('./clearBotMessages').openCleanupChannelPicker(interaction, ctx);
  }
  if (['session_quick_start', 'session_start', 'session_end'].includes(actionValue)) {
    const sessionActions = {
      session_quick_start: 'gv:session_panel:quick-start',
      session_start: 'gv:session_panel:start',
      session_end: 'gv:session_panel:end',
    };
    return require('./operations').handleSessionPanelButton(
      interaction,
      ctx,
      sessionActions[actionValue],
    );
  }
  if (actionValue === 'public_leaderboard') {
    const channelId = getConfigValue(ctx.db, 'ECONOMY_LEADERBOARD_PANEL_CHANNEL_ID');
    const messageId = getConfigValue(ctx.db, 'ECONOMY_LEADERBOARD_PANEL_MESSAGE_ID');
    if (!validId(channelId) || !validId(messageId)) {
      return interaction.reply({
        content: 'The public Economy Leaderboard has not been published yet. Staff can publish it from Panel Editor.',
        ephemeral: true,
      });
    }
    return interaction.reply({
      content: 'Open the public Economy Leaderboard:',
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel('View Leaderboard')
          .setEmoji('🏆')
          .setURL(`https://discord.com/channels/${interaction.guildId}/${channelId}/${messageId}`),
      )],
      ephemeral: true,
    });
  }
  const routes = {
    wallet: ['economy', 'gv:economy:wallet'],
    work: ['economy', 'gv:economy:work'],
    bank: ['economy', 'gv:economy:bank'],
    shop: ['economy', 'gv:economy:shop'],
    games: ['economy', 'gv:economy:games'],
    leaderboard: ['economy', 'gv:economy:leaderboard'],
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
  const form = ctx.db.prepare('SELECT form_id FROM universal_forms WHERE guild_id = ? AND workflow_type = ? AND enabled = 1 AND deleted_at IS NULL')
    .get(interaction.guildId, route[1]);
  if (!form) return interaction.reply({ content: 'That application is not enabled yet.', ephemeral: true });
  return require('./universalForms').openUniversalFormById(interaction, ctx, form.form_id);
}

async function executeRoleGateAction(interaction, ctx, actionValue, actionId = null, panelId = null) {
  const gate = parseRoleGateAction(ctx.db, interaction.guildId, actionValue);
  if (!gate) {
    return interaction.reply({ content: 'This role-gated action is no longer configured.', ephemeral: true });
  }
  let member = interaction.member;
  if (!member?.roles) {
    member = await interaction.guild?.members?.fetch(interaction.user.id).catch(() => null);
  }
  if (!member || !memberRoleIds(member).includes(gate.roleId)) {
    const role = await interaction.guild?.roles?.fetch(gate.roleId).catch(() => null);
    const variables = {
      member: `<@${interaction.user.id}>`,
      member_id: interaction.user.id,
      member_name: interaction.user.globalName ?? interaction.user.username ?? '',
      member_count: interaction.guild?.memberCount ?? '',
      server_name: interaction.guild?.name ?? '',
      server_id: interaction.guildId,
      required_role: role?.name ?? 'the required role',
      required_role_id: gate.roleId,
      action_name: gate.actionToken,
    };
    const payload = await require('./panelEditor').renderPanelPayload(
      ctx.db, 'role_gate_denied', interaction.client, variables,
    );
    return interaction.reply({
      ...(payload ?? {
        embeds: [makeEmbed(config.EMBED_COLORS.warning, 'Role Required',
          `You need the **${role?.name ?? 'required'}** role to use this button.`)],
      }),
      ephemeral: true,
    });
  }
  return executePanelAction(interaction, ctx, gate.actionType, gate.actionValue, actionId, panelId);
}

function supportTicketPayload(ticket, staffRoleIds, disabled = false) {
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    disabled
      ? `## GV GR Support • Ticket #${ticket.ticket_id}\nThis support ticket is closed. The channel remains available as read-only history.`
      : `## GV GR Support • Ticket #${ticket.ticket_id}\n<@${ticket.user_id}> Your private support channel is ready. Describe what you need help with here.${staffRoleIds.length ? `\n\n${staffRoleIds.map((id) => `<@&${id}>`).join(' ')}` : ''}`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(SeparatorSpacingSize.Small));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`gv:support_ticket:close:${ticket.ticket_id}`)
      .setLabel(disabled ? 'Ticket Closed' : 'Close Ticket')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
  ));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { users: [ticket.user_id], roles: staffRoleIds },
  };
}

async function openSupportTicket(interaction, ctx) {
  if (!interaction.guild || !interaction.guildId) {
    return interaction.reply({ content: 'Support tickets can only be opened inside the server.', ephemeral: true });
  }
  try {
    await interaction.deferReply({ ephemeral: true });
  } catch (error) {
    console.error('Could not acknowledge support ticket interaction:', error);
    return null;
  }
  const now = new Date().toISOString();
  let ticket;
  try {
    ticket = ctx.db.transaction(() => {
      let existing = ctx.db.prepare(`
        SELECT * FROM support_tickets WHERE guild_id = ? AND user_id = ? AND status = 'open'
      `).get(interaction.guildId, interaction.user.id);
      if (existing?.channel_id === 'creating') {
        const reservationAge = Date.parse(now) - Date.parse(existing.created_at);
        if (Number.isFinite(reservationAge) && reservationAge < 5 * 60_000) {
          return { ticket: existing, isNew: false };
        }
        ctx.db.prepare("DELETE FROM support_tickets WHERE ticket_id = ? AND status = 'open'").run(existing.ticket_id);
        existing = null;
      }
      if (existing) return { ticket: existing, isNew: false };
      const result = ctx.db.prepare(`
        INSERT INTO support_tickets (guild_id, user_id, channel_id, created_at)
        VALUES (?, ?, 'creating', ?)
      `).run(interaction.guildId, interaction.user.id, now);
      return {
        ticket: ctx.db.prepare('SELECT * FROM support_tickets WHERE ticket_id = ?').get(result.lastInsertRowid),
        isNew: true,
      };
    })();
  } catch (error) {
    console.error('Could not reserve a support ticket:', error);
    return interaction.editReply({ content: 'I could not start a support ticket. Please try again later.' });
  }
  if (!ticket.isNew) {
    return interaction.editReply({
      content: ticket.ticket.channel_id === 'creating'
        ? 'Your support ticket is already being created. Please wait a moment before trying again.'
        : `You already have an open support ticket: <#${ticket.ticket.channel_id}>.`,
    });
  }
  const ticketId = ticket.ticket.ticket_id;
  const reservedTicket = ticket.ticket;

  const ticketViewerRoleIds = [...new Set([
    ...getRoleIds(ctx.db, 'management'),
    ...getRoleIds(ctx.db, 'owners'),
    ...getRoleIds(ctx.db, 'support_admin'),
  ])].filter((roleId) => validId(roleId) && interaction.guild.roles?.cache?.has(roleId));
  let channel;
  try {
    const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
    const permissionOverwrites = [
      { id: interaction.guildId, deny: [PermissionFlagsBits.ViewChannel] },
      { id: interaction.guild.ownerId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
      {
        id: interaction.user.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
      },
      {
        id: botMember.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels],
      },
      ...ticketViewerRoleIds.map((id) => ({
        id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
      })),
    ];
    const categoryId = getConfigValue(ctx.db, 'SUPPORT_TICKET_CATEGORY_ID');
    const parent = validId(categoryId) ? categoryId : undefined;
    channel = await interaction.guild.channels.create({
      name: `support-${ticketId}-${String(interaction.user.username ?? 'member').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40)}`,
      type: ChannelType.GuildText,
      ...(parent ? { parent } : {}),
      permissionOverwrites,
      reason: `Support ticket #${ticketId}`,
    });
    ctx.db.prepare('UPDATE support_tickets SET channel_id = ? WHERE ticket_id = ? AND status = ?')
      .run(channel.id, ticketId, 'open');
    const supportAdminRoleIds = getRoleIds(ctx.db, 'support_admin')
      .filter((roleId) => validId(roleId) && interaction.guild.roles?.cache?.has(roleId));
    await channel.send(supportTicketPayload({ ...reservedTicket, channel_id: channel.id }, supportAdminRoleIds));
    return interaction.editReply({ content: `Your private support ticket is open: <#${channel.id}>.` });
  } catch (error) {
    console.error(`Could not create support ticket #${ticketId}:`, error);
    ctx.db.prepare("DELETE FROM support_tickets WHERE ticket_id = ? AND status = 'open'").run(ticketId);
    if (channel) {
      try {
        await channel.delete('Support ticket setup failed');
      } catch (deleteError) {
        console.error(`Could not remove incomplete support channel ${channel.id}:`, deleteError);
      }
    }
    return interaction.editReply({ content: 'I could not create your private support channel. Please contact server staff or try again later.' });
  }
}

async function handleSupportTicketClose(interaction, ctx) {
  const match = interaction.customId.match(/^gv:support_ticket:close:(\d+)$/);
  if (!match) return null;
  const ticketId = Number(match[1]);
  const ticket = ctx.db.prepare('SELECT * FROM support_tickets WHERE ticket_id = ? AND guild_id = ?')
    .get(ticketId, interaction.guildId);
  if (!ticket || ticket.channel_id !== interaction.channelId) {
    return interaction.reply({ content: 'This support ticket is no longer available.', ephemeral: true });
  }
  if (ticket.status !== 'open') {
    return interaction.reply({ content: 'This support ticket is already closed.', ephemeral: true });
  }
  const memberRoles = interaction.member?.roles?.cache;
  const ticketViewerRoleIds = [
    ...getRoleIds(ctx.db, 'management'),
    ...getRoleIds(ctx.db, 'owners'),
    ...getRoleIds(ctx.db, 'support_admin'),
  ].filter(validId);
  const isViewer = interaction.guild?.ownerId === interaction.user.id
    || ticketViewerRoleIds.some((roleId) => memberRoles?.has(roleId));
  if (interaction.user.id !== ticket.user_id && !isViewer) {
    return interaction.reply({ content: 'Only the ticket owner or configured owners/admins can close this support ticket.', ephemeral: true });
  }
  const now = new Date().toISOString();
  const closed = ctx.db.prepare(`
    UPDATE support_tickets SET status = 'closed', closed_at = ?, closed_by = ?
    WHERE ticket_id = ? AND status = 'open'
  `).run(now, interaction.user.id, ticketId);
  if (!closed.changes) return interaction.reply({ content: 'This support ticket is already closed.', ephemeral: true });
  await interaction.reply({ content: `Support ticket #${ticketId} has been closed.`, ephemeral: true });
  try {
    if (interaction.message) {
      await interaction.message.edit(supportTicketPayload(ticket, [], true));
    }
  } catch (error) {
    console.error(`Could not update closed support ticket #${ticketId}:`, error);
  }
  try {
    await interaction.channel.delete(`Support ticket #${ticketId} closed`);
  } catch (error) {
    console.error(`Could not delete closed support ticket channel #${ticketId}:`, error);
    try {
      await interaction.channel.permissionOverwrites.edit(ticket.user_id, { SendMessages: false });
      for (const roleId of new Set(ticketViewerRoleIds)) {
        await interaction.channel.permissionOverwrites.edit(roleId, { SendMessages: false });
      }
    } catch (lockError) {
      console.error(`Could not lock support ticket channel #${ticketId} after delete failure:`, lockError);
    }
  }
  return null;
}

async function handleCustomPanelButton(interaction, ctx) {
  if (interaction.customId.startsWith('gv:support_ticket:')) return handleSupportTicketClose(interaction, ctx);
  const permanentGate = interaction.customId.match(/^gv:reaction_gate:permanent:([a-z_]+)$/);
  if (permanentGate) {
    const gate = ctx.db.prepare(`
      SELECT * FROM panel_reaction_gate_actions
      WHERE guild_id = ? AND panel_key = ?
    `).get(interaction.guildId, permanentGate[1]);
    if (!gate) return interaction.reply({ content: 'This reaction gate is no longer configured.', ephemeral: true });
    return handleReactionGate(interaction, ctx,
      `reaction_gate:${gate.message_link};${gate.required_emoji};${gate.destination_panel_id}`);
  }
  if (!interaction.customId.startsWith('gv:custom_panel:')) return null;
  if (interaction.customId.startsWith('gv:custom_panel:button:')) {
    const buttonId = interaction.customId.slice('gv:custom_panel:button:'.length);
    const button = ctx.db.prepare(`
      SELECT b.*, p.guild_id, p.archived_at FROM custom_panel_buttons b
      JOIN custom_panels p ON p.panel_id = b.panel_id
      WHERE b.button_id = ? AND p.guild_id = ?
    `).get(buttonId, interaction.guildId);
    if (!button || button.archived_at) return interaction.reply({ content: 'This panel action is no longer available.', ephemeral: true });
    return executePanelAction(interaction, ctx, button.action_type, button.action_value, button.button_id, button.panel_id);
  }
  const isPreview = interaction.customId.match(/^gv:custom_panel:preview:([a-f0-9]{32})$/);
  const isLayout = interaction.customId.match(/^gv:custom_panel:layout:([a-f0-9]{32})$/);
  if (isPreview) {
    await interaction.deferReply({ ephemeral: true });
    interaction.deferred = true;
  } else if (isLayout) {
    await interaction.deferUpdate();
    interaction.deferred = true;
  }
  const forumMode = interaction.customId.match(/^gv:custom_panel:forum_mode:([a-f0-9]{32}):(\d{17,20}):(create|existing)$/);
  if (forumMode && !interaction.deferred && !interaction.replied) {
    await interaction.deferUpdate();
    interaction.deferred = true;
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (forumMode) {
    const [, panelId, forumId, mode] = forumMode;
    const panel = panelById(ctx.db, panelId, interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const forum = await interaction.client.channels.fetch(forumId).catch((error) => {
      console.error(`Could not fetch custom panel forum ${forumId}:`, error.message);
      return null;
    });
    if (forum?.type !== ChannelType.GuildForum || forum.guildId !== interaction.guildId) {
      return interaction.editReply({ content: 'That forum is no longer available in this server.', embeds: [], components: [] });
    }
    if (mode === 'existing') {
      return interaction.editReply({
        content: 'Choose an existing post inside the selected forum.',
        embeds: [],
        components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
          .setCustomId(`gv:custom_panel:forum_post:${panelId}:${forumId}`)
          .setChannelTypes(ChannelType.PublicThread)
          .setMinValues(1)
          .setMaxValues(1))],
      });
    }
    return publishCustomPanelToDestination(interaction, ctx, panel, forum, async (payload) => {
      try {
        return await interaction.editReply(payload);
      } catch (error) {
        console.error('Could not update the custom panel publishing response:', error);
        return null;
      }
    });
  }
  if (interaction.customId === 'gv:custom_panel:create') return interaction.showModal(createPanelModal());
  const archiveConfirm = interaction.customId.match(/^gv:custom_panel:archive_confirm:([a-f0-9]{32})$/);
  if (archiveConfirm) {
    const panel = panelById(ctx.db, archiveConfirm[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    releaseEditLock(ctx.db, 'custom_panel', panel.panel_id, interaction.user.id);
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
    return interaction.update(customPanelInteractionUpdatePayload(
      interaction,
      'The custom panel was archived. Its data and submissions remain stored; its published controls are disabled.',
    ));
  }
  const deleteConfirm = interaction.customId.match(/^gv:custom_panel:delete_confirm:([a-f0-9]{32})$/);
  if (deleteConfirm) {
    const panel = panelById(ctx.db, deleteConfirm[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    try {
      await removePublishedCustomPanel(interaction, panel);
    } catch (error) {
      console.error(`Could not delete custom panel ${panel.panel_id}:`, error);
      return interaction.reply({
        content: `Could not remove the published panel, so its saved configuration was kept. Check the bot's channel permissions and try again. (${error.message})`,
        ephemeral: true,
      });
    }
    const removed = deleteCustomPanel(ctx.db, panel);
    if (!removed) return interaction.reply({ content: 'This custom panel is no longer available.', ephemeral: true });
    return interaction.update(customPanelInteractionUpdatePayload(
      interaction,
      `Custom panel **${panel.name}** and its saved configuration were permanently deleted.`,
    ));
  }
  if (interaction.customId.startsWith('gv:custom_panel:archive_cancel:')) {
    const panelId = interaction.customId.split(':').at(-1);
    const panel = panelById(ctx.db, panelId, interaction.guildId);
    return panel
      ? interaction.update(interaction.message?.flags?.has?.(MessageFlags.IsComponentsV2)
        ? customPanelInteractionUpdatePayload(interaction, 'Archive cancelled.')
        : customPanelDetailsPayload(ctx.db, panel, 'Archive cancelled.'))
      : interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
  }
  if (interaction.customId.startsWith('gv:custom_panel:delete_cancel:')) {
    const panelId = interaction.customId.split(':').at(-1);
    const panel = panelById(ctx.db, panelId, interaction.guildId);
    return panel
      ? interaction.update(interaction.message?.flags?.has?.(MessageFlags.IsComponentsV2)
        ? customPanelInteractionUpdatePayload(interaction, 'Panel deletion cancelled.')
        : customPanelDetailsPayload(ctx.db, panel, 'Panel deletion cancelled.'))
      : interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
  }
  const match = interaction.customId.match(/^gv:custom_panel:(edit|buttons|dropdown|image|layout|layout_back|preview|publish|archive|delete|guide|add_action):([a-f0-9]{32})$/);
  if (!match) return interaction.reply({ content: 'This custom panel control is not recognized.', ephemeral: true });
  const [, action, panelId] = match;
  const panel = panelById(ctx.db, panelId, interaction.guildId);
  if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
  if (['edit', 'buttons', 'dropdown', 'image', 'layout'].includes(action)) {
    const lock = acquireEditLock(ctx.db, 'custom_panel', panel.panel_id, interaction.user.id);
    if (!lock.acquired) {
      return interaction.reply({
        content: 'Another manager is currently editing this custom panel. Wait for them to finish or choose another panel.',
        ephemeral: true,
      });
    }
  }
  if (action === 'guide') return interaction.reply(buttonGuidePayload());
  if (action === 'add_action') return interaction.reply(actionPresetGroupsPayload(panel.panel_id));
  if (action === 'edit') return interaction.showModal(panelEditModal(panel));
  if (action === 'buttons') return interaction.showModal(buttonListModal(ctx.db, panel));
  if (action === 'dropdown') return interaction.showModal(dropdownModal(ctx.db, panel));
  if (action === 'image') return interaction.showModal(panelImageModal(panel));
  if (action === 'layout') {
    const payload = panelLayoutPayload(panel);
    return interaction.deferred ? interaction.editReply(payload) : interaction.update(payload);
  }
  if (action === 'layout_back') {
    return interaction.update(customPanelDetailsUpdatePayload(interaction, ctx.db, panel));
  }
  if (action === 'preview') {
    const emojiError = await validatePanelEmojiAvailability(ctx.db, interaction.guild, panel);
    if (emojiError) {
      return interaction.deferred
        ? interaction.editReply({ content: emojiError, embeds: [], components: [] })
        : interaction.reply({ content: emojiError, ephemeral: true });
    }
    const payload = panelPreviewPayload(ctx.db, panel, {
      disabled: true,
      includeActionDetails: true,
      variables: { member_count: interaction.guild?.memberCount ?? '' },
    });
    return interaction.deferred
      ? interaction.editReply(payload)
      : interaction.reply({ ...payload, ephemeral: true });
  }
  if (action === 'publish') {
    return interaction.reply({
      content: 'Choose a text channel, forum, or existing forum post where the panel should be posted or updated.',
      components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId(`gv:custom_panel:channel:${panelId}`)
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildForum)
        .setMinValues(1)
        .setMaxValues(1))],
      ephemeral: true,
    });
  }
  if (action === 'delete') {
    const rows = [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:custom_panel:delete_confirm:${panelId}`).setLabel('Permanently Delete').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:custom_panel:delete_cancel:${panelId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    )];
    return interaction.update(customPanelInteractionUpdatePayload(
      interaction,
      `Permanently delete **${panel.name}**? This removes its saved configuration, ratings, and history, and deletes its published message.`,
      rows,
    ));
  }
  return interaction.update(customPanelInteractionUpdatePayload(
    interaction,
    `Archive **${panel.name}**? This disables its published buttons but retains the panel and its records.`,
    [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:custom_panel:archive_confirm:${panelId}`).setLabel('Confirm Archive').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`gv:custom_panel:archive_cancel:${panelId}`).setLabel('Keep Panel').setStyle(ButtonStyle.Secondary),
    )],
  ));
}

async function handleCustomPanelSelect(interaction, ctx) {
  if (!interaction.customId.startsWith('gv:custom_panel:')) return null;
  const menuMatch = interaction.customId.match(/^gv:custom_panel:menu:([a-f0-9]{32})$/);
  if (menuMatch) {
    const panel = panelById(ctx.db, menuMatch[1], interaction.guildId);
    const dropdown = panel && panelDropdown(ctx.db, panel.panel_id);
    const option = dropdown?.options.find((item) => item.option_id === interaction.values[0]);
    if (!option) return interaction.reply({ content: 'This panel option is no longer available.', ephemeral: true });
    return executePanelAction(interaction, ctx, option.action_type, option.action_value, option.option_id, panel.panel_id);
  }
  const actionPresetMatch = interaction.customId.match(/^gv:custom_panel:add_action:([a-z0-9_]+):([a-f0-9]{32})$/);
  const opensActionModal = Boolean(actionPresetMatch);
  if (!opensActionModal && !interaction.deferred && !interaction.replied
    && typeof interaction.deferUpdate === 'function') {
    await interaction.deferUpdate();
    interaction.deferred = true;
  }
  const updateSelection = (payload) => interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(payload)
    : interaction.update(payload);
  const selectNotice = (content) => {
    const payload = customPanelInteractionUpdatePayload(interaction, content);
    return interaction.deferred && typeof interaction.editReply === 'function'
      ? interaction.editReply(payload)
      : interaction.reply({ content, ephemeral: true });
  };
  if (!await ensureManagement(interaction, ctx.db)) return;
  const actionGroupMatch = interaction.customId.match(/^gv:custom_panel:add_action_group:([a-f0-9]{32})$/);
  if (actionGroupMatch) {
    const panel = panelById(ctx.db, actionGroupMatch[1], interaction.guildId);
    if (!panel) return selectNotice('This custom panel is not available.');
    const group = actionPresetGroups.find((entry) => entry.key === interaction.values[0]);
    if (!group) return selectNotice('Choose a supported action group.');
    return updateSelection(actionPresetPayload(panel.panel_id, group));
  }
  if (actionPresetMatch) {
    const panel = panelById(ctx.db, actionPresetMatch[2], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const group = actionPresetGroups.find((entry) => entry.key === actionPresetMatch[1]);
    const preset = group?.actions.find((entry) => entry.token === interaction.values[0]);
    if (!preset) return interaction.reply({ content: 'Choose a supported action from this group.', ephemeral: true });
    return interaction.showModal(actionPresetModal(panel.panel_id, allActionPresets.indexOf(preset)));
  }
  const ratingStyleMatch = interaction.customId.match(/^gv:custom_panel:rating_style:([a-f0-9]{32})$/);
  if (ratingStyleMatch) {
    const panel = panelById(ctx.db, ratingStyleMatch[1], interaction.guildId);
    if (!panel) return selectNotice('This custom panel is not available.');
    const [ratingStyle] = interaction.values;
    if (!['stars', 'bar'].includes(ratingStyle)) {
      return selectNotice('Choose a supported rating design.');
    }
    require('./panelReviews').setPanelReviewDisplayStyle(
      ctx.db, panel.guild_id, panel.panel_id, ratingStyle, interaction.user.id,
    );
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferUpdate();
      interaction.deferred = true;
    }
    let refreshNote = ' It will appear when the panel is next published.';
    if (panel.channel_id && panel.message_id) {
      try {
        const channel = await interaction.client.channels.fetch(panel.channel_id);
        const message = channel?.isTextBased() ? await channel.messages.fetch(panel.message_id) : null;
        if (message?.author?.id === interaction.client.user?.id) {
          await message.edit(panelPreviewPayload(ctx.db, panel));
          refreshNote = ' The published panel was updated.';
        }
      } catch (error) {
        console.error(`Could not refresh custom panel ${panel.panel_id} rating design:`, error.message);
        refreshNote = ' The setting was saved, but the published panel could not be refreshed; use Publish / Update to apply it.';
      }
    }
    return interaction.editReply(customPanelDetailsUpdatePayload(
      interaction,
      ctx.db, panelById(ctx.db, panel.panel_id, interaction.guildId),
      `Rating design saved as ${ratingStyle === 'bar' ? 'Framed Meter' : 'Classic Stars'}.${refreshNote}`,
    ));
  }
  const layoutMatch = interaction.customId.match(/^gv:custom_panel:layout_(position|divider|image_divider|button_divider|image):([a-f0-9]{32})$/);
  if (layoutMatch) {
    const panel = panelById(ctx.db, layoutMatch[2], interaction.guildId);
    if (!panel) return selectNotice('This custom panel is not available.');
    const lock = acquireEditLock(ctx.db, 'custom_panel', panel.panel_id, interaction.user.id);
    if (!lock.acquired) {
      return selectNotice('Another manager is currently editing this custom panel. Wait for them to finish or choose another panel.');
    }
    const [value] = interaction.values;
    const layoutType = layoutMatch[1] === 'divider' ? 'button_divider' : layoutMatch[1];
    if (layoutType === 'position' && !['inside', 'outside'].includes(value)) {
      return selectNotice('Choose a supported button placement.');
    }
    if (['image_divider', 'button_divider'].includes(layoutType) && !['on', 'off'].includes(value)) {
      return selectNotice('Choose whether the divider should be on or off.');
    }
    if (layoutType === 'image' && !['standard', 'alt_text'].includes(value)) {
      return selectNotice('Choose standard image display or alt text.');
    }
    if (layoutType === 'image' && value === 'alt_text' && panel.image_url && !panel.image_alt_text.trim()) {
      return selectNotice('Add an image description with Edit Image before selecting alt-text display.');
    }
    const revisedLayout = { ...panel };
    if (layoutType === 'position') revisedLayout.button_position = value;
    if (layoutType === 'image_divider') revisedLayout.image_divider_enabled = value === 'on' ? 1 : 0;
    if (layoutType === 'button_divider') {
      revisedLayout.divider_enabled = value === 'on' ? 1 : 0;
      revisedLayout.button_divider_enabled = revisedLayout.divider_enabled;
    }
    if (layoutType === 'image') revisedLayout.image_mode = value;
    const hasDropdown = Boolean(panelDropdown(ctx.db, panel.panel_id));
    const buttonLimit = customPanelButtonLimit(revisedLayout, hasDropdown, true);
    if (panelButtons(ctx.db, panel.panel_id).length > buttonLimit) {
      return selectNotice(`This layout supports at most ${buttonLimit} buttons. Remove some buttons or choose a simpler layout.`);
    }
    const save = ctx.db.transaction(() => {
      if (layoutType === 'position') {
        ctx.db.prepare('UPDATE custom_panels SET button_position = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
          .run(value, new Date().toISOString(), panel.panel_id, interaction.guildId);
      } else if (layoutType === 'button_divider') {
        ctx.db.prepare('UPDATE custom_panels SET divider_enabled = ?, button_divider_enabled = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
          .run(value === 'on' ? 1 : 0, value === 'on' ? 1 : 0, new Date().toISOString(), panel.panel_id, interaction.guildId);
      } else if (layoutType === 'image_divider') {
        ctx.db.prepare('UPDATE custom_panels SET image_divider_enabled = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
          .run(value === 'on' ? 1 : 0, new Date().toISOString(), panel.panel_id, interaction.guildId);
      } else {
        ctx.db.prepare('UPDATE custom_panels SET image_mode = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
          .run(value, new Date().toISOString(), panel.panel_id, interaction.guildId);
      }
    });
    save();
    return updateSelection(panelLayoutPayload(
      panelById(ctx.db, panel.panel_id, interaction.guildId),
      'Layout saved as a draft.',
    ));
  }
  if (interaction.customId === 'gv:custom_panel:select') {
    const panel = panelById(ctx.db, interaction.values[0], interaction.guildId);
    if (panel) {
      const lock = acquireEditLock(ctx.db, 'custom_panel', panel.panel_id, interaction.user.id);
      if (!lock.acquired) {
        return selectNotice('Another manager is currently editing this custom panel. Wait for them to finish or choose another panel.');
      }
    }
    if (!panel) return selectNotice('This custom panel is no longer available.');
    const preview = panelPreviewPayload(ctx.db, panel, {
      disabled: true,
      includeActionDetails: true,
      variables: { member_count: interaction.guild?.memberCount ?? '' },
    });
    const container = preview.components.find(component => component.data?.type === 17);
    if (!container) return selectNotice('Could not build the custom panel editor. Please retry.');
    container.components = container.components.filter(component => component.data?.type !== 1);
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
    container.addActionRowComponents(...panelControls(ctx.db, panel));
    await updateSelection(customPanelInteractionUpdatePayload(
      interaction, `${panel.name} editor opened in a private panel below.`,
    ));
    try {
      return await interaction.followUp({
        ...preview,
        components: [container],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    } catch (error) {
      console.error(`Could not open custom panel editor ${panel.panel_id}:`, error);
      return interaction.editReply(customPanelInteractionUpdatePayload(
        interaction,
        `Could not open the ${panel.name} editor. Please retry; the error has been logged.`,
      ));
    }
  }
  return selectNotice('This custom panel control is no longer available. Reopen the Panel Editor and try again.');
}

async function handleCustomPanelModal(interaction, ctx) {
  if (!interaction.customId.startsWith('gv:custom_panel:modal:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const modalPanelMatch = interaction.customId.match(/^gv:custom_panel:modal:[^:]+:([a-f0-9]{32})$/);
  if (modalPanelMatch) {
    const lock = acquireEditLock(ctx.db, 'custom_panel', modalPanelMatch[1], interaction.user.id);
    if (!lock.acquired) {
      return interaction.reply({
        content: 'Another manager is currently editing this custom panel. Wait for them to finish or choose another panel.',
        ephemeral: true,
      });
    }
  }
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
    const revisedPanel = { ...panel, image_url: imageUrl || null };
    const buttonLimit = customPanelButtonLimit(revisedPanel, Boolean(panelDropdown(ctx.db, panel.panel_id)), true);
    if (panelButtons(ctx.db, panel.panel_id).length > buttonLimit) {
      return interaction.reply({ content: `This image layout supports at most ${buttonLimit} buttons. Remove buttons or choose outside placement.`, ephemeral: true });
    }
    const save = ctx.db.transaction(() => {
      ctx.db.prepare('UPDATE custom_panels SET image_url = ?, image_alt_text = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
        .run(imageUrl || null, altText, new Date().toISOString(), panel.panel_id, interaction.guildId);
    });
    save();
    return interaction.reply(customPanelDetailsPayload(ctx.db, panelById(ctx.db, panel.panel_id, interaction.guildId), 'Panel image saved as a draft.'));
  }
  const addAction = interaction.customId.match(/^gv:custom_panel:modal:add_action_(\d+):([a-f0-9]{32})$/);
  if (addAction) {
    const panel = panelById(ctx.db, addAction[2], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const line = [
      interaction.fields.getTextInputValue('label').trim(),
      interaction.fields.getTextInputValue('emoji').trim(),
      interaction.fields.getTextInputValue('style').trim().toLowerCase(),
      interaction.fields.getTextInputValue('action').trim(),
    ].join('|');
    const parsed = parsePanelButtons(ctx.db, interaction.guildId, line);
    if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
    const existingButtons = panelButtons(ctx.db, panel.panel_id).map((button) => ({
      label: button.label,
      emoji: button.emoji,
      style: button.style,
      type: button.action_type,
      value: button.action_value,
    }));
    const nextButtons = [...existingButtons, ...parsed.buttons];
    const buttonLimit = customPanelButtonLimit(
      panel,
      Boolean(panelDropdown(ctx.db, panel.panel_id)),
      true,
    );
    if (nextButtons.length > buttonLimit) {
      return interaction.reply({
        content: `This layout supports at most ${buttonLimit} buttons. Remove a button or choose a simpler layout before adding this action.`,
        ephemeral: true,
      });
    }
    savePanelButtons(ctx.db, panel.panel_id, nextButtons, interaction.user.id);
    return interaction.reply(customPanelDetailsPayload(
      ctx.db,
      panelById(ctx.db, panel.panel_id, interaction.guildId),
      'Prefilled action added as a draft. Edit Buttons to reorder or change its style.',
    ));
  }
  const buttonsMatch = interaction.customId.match(/^gv:custom_panel:modal:buttons:([a-f0-9]{32})$/);
  if (buttonsMatch) {
    const panel = panelById(ctx.db, buttonsMatch[1], interaction.guildId);
    if (!panel) return interaction.reply({ content: 'This custom panel is not available.', ephemeral: true });
    const parsed = parsePanelButtons(ctx.db, interaction.guildId, interaction.fields.getTextInputValue('buttons'));
    if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
    const requireReaction = interaction.fields.getCheckboxGroup('require-reaction').includes('required');
    let buttons = parsed.buttons;
    if (requireReaction) {
      const messageLink = interaction.fields.getTextInputValue('reaction-message-link').trim();
      const requiredEmoji = interaction.fields.getTextInputValue('reaction-emoji').trim();
      if (!parseReactionMessageTarget(interaction.guildId, messageLink, requiredEmoji)) {
        return interaction.reply({
          content: 'Enter a valid same-server Discord message link and the exact Unicode or custom reaction emoji.',
          ephemeral: true,
        });
      }
      const rewardButtons = buttons.filter((button) => (
        button.type === 'panel' && /^reward:\d+$/.test(button.value)
      ));
      if (!rewardButtons.length) {
        return interaction.reply({
          content: 'Add at least one `reward:<amount>` button action before enabling the reaction requirement.',
          ephemeral: true,
        });
      }
      buttons = buttons.map((button) => (
        button.type === 'panel' && /^reward:\d+$/.test(button.value)
          ? {
            ...button,
            value: `reaction_checkin_reward:${messageLink};${requiredEmoji};${button.value.slice(7)}`,
          }
          : button
      ));
    }
    const hasDropdown = Boolean(panelDropdown(ctx.db, panel.panel_id));
    const buttonLimit = customPanelButtonLimit(panel, hasDropdown, true);
    if (buttons.length > buttonLimit) {
      return interaction.reply({ content: `This layout supports at most ${buttonLimit} buttons. Remove some buttons or choose a simpler layout.`, ephemeral: true });
    }
    savePanelButtons(ctx.db, panel.panel_id, buttons, interaction.user.id);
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
  const forumPostMatch = interaction.customId.match(/^gv:custom_panel:forum_post:([a-f0-9]{32}):(\d{17,20})$/);
  if (!match && !forumPostMatch) return null;
  await interaction.deferUpdate();
  interaction.deferred = true;
  const finish = async (payload) => {
    try {
      return await interaction.followUp({ ...payload, ephemeral: true });
    } catch (error) {
      console.error('Could not send the custom panel publishing response:', error);
      return null;
    }
  };
  if (!await ensureManagement(interaction, ctx.db)) return;
  const panelId = match?.[1] ?? forumPostMatch[1];
  const panel = panelById(ctx.db, panelId, interaction.guildId);
  if (!panel) return finish({ content: 'This custom panel is not available.', embeds: [], components: [] });
  const emojiError = await validatePanelEmojiAvailability(ctx.db, interaction.guild, panel);
  if (emojiError) return finish({ content: emojiError, embeds: [], components: [] });
  const channelId = interaction.values[0];
  const channel = await interaction.client.channels.fetch(channelId).catch((error) => {
    console.error(`Could not fetch custom panel destination ${channelId}:`, error.message);
    return null;
  });
  const isForum = channel?.type === ChannelType.GuildForum;
  const isForumPost = channel?.type === ChannelType.PublicThread;
  if (match && isForum) {
    return finish({
      content: `Choose how to publish **${panel.name}** in this forum.`,
      embeds: [],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`gv:custom_panel:forum_mode:${panel.panel_id}:${channelId}:create`)
          .setLabel('Create a new post')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`gv:custom_panel:forum_mode:${panel.panel_id}:${channelId}:existing`)
          .setLabel('Add to an existing post')
          .setStyle(ButtonStyle.Secondary),
      )],
    });
  }
  if (!channel || (!channel.isTextBased?.() && !isForum) || (!channel.send && !isForum) || channel.guildId !== interaction.guildId) {
    return finish({ content: 'I could not access that text or forum channel in this server.', embeds: [], components: [] });
  }
  if (isForumPost) {
    const parentForum = await interaction.client.channels.fetch(channel.parentId).catch((error) => {
      console.error(`Could not fetch forum parent for custom panel destination ${channelId}:`, error.message);
      return null;
    });
    if (parentForum?.type !== ChannelType.GuildForum
      || (forumPostMatch && parentForum.id !== forumPostMatch[2])) {
      return finish({ content: 'Choose a forum channel or an existing post inside a forum channel.', embeds: [], components: [] });
    }
  }
  return publishCustomPanelToDestination(interaction, ctx, panel, channel, finish);
}

async function publishCustomPanelToDestination(interaction, ctx, panel, channel, finish) {
  const channelId = channel.id;
  const isForum = channel.type === ChannelType.GuildForum;
  const emojiError = await validatePanelEmojiAvailability(ctx.db, interaction.guild, panel);
  if (emojiError) return finish({ content: emojiError, embeds: [], components: [] });
  await finish({ content: 'Publishing custom panel…', embeds: [], components: [] });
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
        publicationNotice = ' The previous message could not be verified, so this is a new published copy.';
      }
    }
  }
  let payload;
  try {
    payload = panelPreviewPayload(ctx.db, panel, {
      variables: { member_count: interaction.guild?.memberCount ?? '' },
    });
  } catch (error) {
    console.error(`Could not render custom panel ${panel.panel_id}:`, error);
    return finish({
      content: `I could not render that custom panel. Discord returned: ${error?.message ?? 'unknown render error'}`,
      embeds: [],
      components: [],
    });
  }
  delete payload.allowedMentions;
  let published;
  let publishedChannelId = channelId;
  try {
    const oldChannelMatchesForum = isForum && oldMessage && oldMessage.channel?.parentId === channelId;
    if (oldMessage?.author?.id === interaction.client.user?.id
      && (panel.channel_id === channelId || oldChannelMatchesForum)) {
      published = await oldMessage.edit(payload);
      if (oldChannelMatchesForum) publishedChannelId = oldMessage.channel.id;
    } else if (isForum) {
      const thread = await channel.threads.create({
        name: panel.name,
        message: { ...payload, allowedMentions: { parse: [] } },
        reason: `Publish custom panel ${panel.panel_id}`,
      });
      published = await thread.fetchStarterMessage();
      publishedChannelId = thread.id;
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
  } catch (error) {
    console.error(`Could not publish custom panel ${panel.panel_id}:`, error);
    return finish({
      content: `I could not publish that custom panel. Discord returned: ${error?.message ?? 'unknown publish error'}`,
      embeds: [],
      components: [],
    });
  }
  if (!published?.id) {
    return finish({
      content: 'Discord did not return a published message ID. The panel was not recorded as published.',
      embeds: [],
      components: [],
    });
  }
  ctx.db.prepare('UPDATE custom_panels SET channel_id = ?, message_id = ?, updated_at = ? WHERE panel_id = ? AND guild_id = ?')
    .run(publishedChannelId, published.id, new Date().toISOString(), panel.panel_id, interaction.guildId);
  releaseEditLock(ctx.db, 'custom_panel', panel.panel_id, interaction.user.id);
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
  handleCustomPanelButton,
  handleCustomPanelChannelSelect,
  handleCustomPanelModal,
  handleCustomPanelSelect,
  customPanelMenu,
  executePanelAction,
  executeRoleGateAction,
  openSupportTicket,
  openCustomPanels,
  panelById,
  buttonGuidePayload,
  panelLayoutPayload,
  panelPreviewPayload,
  parsePanelButtons,
  parseRoleGateAction,
  parseReactionGateAction,
  parsePanelDropdown,
  parseReactionMessageTarget,
  verifyRequiredReaction,
  reactionClaimPromptPayload,
  supportTicketPayload,
  validateButtonAction,
  isSupportedFeatureAction,
};
