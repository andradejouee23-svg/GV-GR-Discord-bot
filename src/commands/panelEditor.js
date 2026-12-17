const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  StickerFormatType,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { getConfigValue, makeEmbed, setConfigValue, validId } = require('../utils/discord');
const { applyPanelButtonPosition } = require('../utils/panelLayout');

const draftLifetimeMs = 30 * 60_000;
const panelDefinitions = {
  staff: { label: 'Staff Duty Panel', title: '🕐 GV GR STAFF DUTY', description: 'Clock in, clock out, or check who is currently on duty.', color: '#8B63C7', buttonPosition: 'inside' },
  economy: { label: 'Economy Panel', title: '💰 GV GR | ECONOMY', description: 'Manage your virtual roleplay money from one place.', color: '#1F7AE0' },
  economy_daily: { label: 'Daily Economy Panel', title: '💰 GV GR | DAILY ECONOMY', description: 'Wallet, games, and shop.', color: '#1F7AE0' },
  economy_games: { label: 'Games Arcade', title: '🎮 GV GR Games Arcade', description: 'Choose a game below. Wagers are limited to {{max_bet}}. Completed results are private unless you choose to share them.', color: '#1F7AE0' },
  economy_game_result: { label: 'Economy Game Results', title: '🎮 {{game_name}} Result', description: '<@{{player_id}}> {{result}}\n\n**Wager:** {{wager}}\n**Payout:** {{payout}}', color: '#1F7AE0' },
  connect_four_challenge: { label: 'Connect Four Challenge', title: '🟡 CONNECT FOUR CHALLENGE', description: 'A player is looking for an opponent!', color: '#F1C40F' },
  connect_four_active: { label: 'Connect Four Active Match', title: '🔴 CONNECT FOUR', description: 'Match in progress.', color: '#E74C3C' },
  connect_four_completed: { label: 'Connect Four Completed Match', title: '🏆 CONNECT FOUR COMPLETE', description: 'The match has finished.', color: '#36A765' },
  connect_four_victory: { label: 'Connect Four Victory Post', title: '🏆 {{winner}} WINS!', description: 'Connect Four\n\nWinner: {{winner}}\nOpponent: {{opponent}}', color: '#F1C40F' },
  ticket_citation: { label: 'Public Citation Ticket', title: '🚔 Citation • Ticket #{{ticket_id}}', description: 'A citation was issued to {{member}}. Review the details below and pay using your GV GR wallet.', color: '#E6B83F', buttonPosition: 'inside' },
  police_dashboard: { label: 'Police Dashboard', title: '🚓 GV GR Police Dashboard', description: 'Public dashboard • Police and Management controls are role-restricted. Ticket results and lookups are private.', color: '#8B63C7' },
  shop: { label: 'Economy Shop', title: '🛍️ GV GR Shop', description: 'Browse available GV GR products.', color: '#9B5DE5', buttonPosition: 'inside' },
  townjobs: {
    label: 'Town Jobs Panel',
    title: 'GV GR | TOWN JOBS',
    description: 'Choose a Town Job below.',
    color: '#8B63C7',
    headerImageUrl: 'https://placehold.co/1200x360/2B2D31/8B63C7.png?text=GV+GR+Town+Jobs',
  },
  vehicle: {
    label: 'Vehicle Registration Panel',
    title: '🚘 GV GR VEHICLE REGISTRATION',
    description: 'Register your roleplay vehicle before driving it in Greenville. Applications are reviewed by GV GR staff.',
    color: '#36A765',
    headerImageUrl: 'https://placehold.co/1200x360/2B2D31/36A765.png?text=GV+GR+Vehicle+Registration',
  },
  welcome: { label: 'Welcome Messages', title: 'WELCOME TO GV GR!', description: 'Welcome to Greenville RP. We are glad you are here.', color: '#36A765' },
  forms: { label: 'Forms', title: 'GV GR Forms', description: 'Select a form to submit.', color: '#4388D1' },
};

function parseHex(value) {
  if (!/^#?[0-9a-f]{6}$/i.test(value ?? '')) return null;
  return Number.parseInt(value.replace(/^#/, ''), 16);
}

function isHttpsUrl(value) {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password; }
  catch { return false; }
}

function interpolatePanelText(value, variables = {}) {
  return String(value ?? '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (token, key) => (
    Object.hasOwn(variables, key) ? String(variables[key]) : token
  ));
}

function renderPanelEmbed(db, panelKey, variables = {}) {
  const data = getPanelEditorConfig(db, panelKey);
  const embed = makeEmbed(
    parseHex(data.colorHex) ?? config.EMBED_COLORS.info,
    interpolatePanelText(data.title, variables),
    interpolatePanelText(data.description, variables) || ' ',
  );
  if (data.authorText) embed.setAuthor({ name: interpolatePanelText(data.authorText, variables) });
  if (data.footerText) embed.setFooter({ text: interpolatePanelText(data.footerText, variables) });
  if (data.fields.length) {
    embed.addFields(data.fields.slice(0, 25).map((field) => ({
      name: interpolatePanelText(field.name, variables),
      value: interpolatePanelText(field.value, variables),
      inline: Boolean(field.inline),
    })));
  }
  if (data.headerImageUrl) embed.setImage(data.headerImageUrl);
  return embed;
}

function getPanelEditorConfig(db, panelKey) {
  const defaults = panelDefinitions[panelKey];
  if (!defaults) throw new Error('Unknown panel type.');
  const row = db.prepare('SELECT * FROM panel_editor_configs WHERE panel_key = ?').get(panelKey);
  return {
    panelKey,
    title: row?.title ?? (panelKey === 'townjobs' ? getConfigValue(db, 'TOWN_JOBS_PANEL_TITLE') : null) ?? defaults.title,
    description: row?.description ?? (panelKey === 'townjobs' ? getConfigValue(db, 'TOWN_JOBS_PANEL_DESCRIPTION') : null) ?? defaults.description,
    footerText: row?.footer_text ?? '',
    authorText: row?.author_text ?? '',
    colorHex: row?.color_hex ?? defaults.color,
    headerImageUrl: row?.header_image_url ?? defaults.headerImageUrl ?? '',
    headerImageAltText: row?.header_image_alt_text ?? '',
    headerImagePosition: row?.header_image_position === 'bottom' ? 'bottom' : 'top',
    buttonPosition: ['inside', 'outside'].includes(row?.button_position) ? row.button_position : defaults.buttonPosition ?? 'auto',
    fields: row ? JSON.parse(row.fields_json ?? '[]') : [],
    fieldsReplace: Boolean(row?.fields_replace),
    buttonLabels: row ? JSON.parse(row.button_labels_json) : [],
    buttonConfig: row?.button_config_json ? JSON.parse(row.button_config_json) : [],
    keepDefaultButtons: row?.keep_default_buttons !== 0,
    headerChannelId: row?.header_channel_id ?? null,
    headerMessageId: row?.header_message_id ?? null,
  };
}

function applyPanelCustomization(db, panelKey, embed, components = [], variables = {}) {
  const row = db.prepare('SELECT * FROM panel_editor_configs WHERE panel_key = ?').get(panelKey);
  variables = {
    member: variables.member ?? (variables.member_id ? `<@${variables.member_id}>` : '@Example Member'),
    member_id: variables.member_id ?? variables.player_id ?? '',
    member_name: variables.member_name ?? '',
    member_count: variables.member_count ?? '',
    server_name: variables.server_name ?? '',
    server_id: variables.server_id ?? config.SERVER_ID,
    current_time: variables.current_time ?? `<t:${Math.floor(Date.now() / 1000)}:F>`,
    ...variables,
  };
  if (!row) return { embed, components };
  const color = parseHex(row.color_hex);
  if (row.title) embed.setTitle(interpolatePanelText(row.title, variables));
  if (row.description != null) embed.setDescription(interpolatePanelText(row.description, variables) || ' ');
  if (color !== null) embed.setColor(color);
  embed.setFooter(row.footer_text ? { text: interpolatePanelText(row.footer_text, variables) } : null);
  embed.setAuthor(row.author_text ? { name: interpolatePanelText(row.author_text, variables) } : null);
  if (row.header_image_url && row.header_image_position === 'bottom') embed.setImage(row.header_image_url);
  const fieldOverrides = JSON.parse(row.fields_json ?? '[]');
  if (row.fields_replace) {
    embed.setFields(fieldOverrides
      .slice()
      .sort((left, right) => left.index - right.index)
      .map((field) => ({
        name: interpolatePanelText(field.name, variables),
        value: interpolatePanelText(field.value, variables),
        inline: Boolean(field.inline),
      })));
  } else if (fieldOverrides.length) {
    const fields = (embed.data.fields ?? []).map((field) => ({ name: field.name, value: field.value, inline: Boolean(field.inline) }));
    fieldOverrides.forEach((field, position) => {
      const index = Number.isSafeInteger(field.index) ? field.index : position;
      const current = fields[index] ?? { name: `Section ${index + 1}`, value: ' ' };
      fields[index] = {
        ...current,
        name: field.name ? interpolatePanelText(field.name, variables) : current.name,
        value: field.value ? interpolatePanelText(field.value, variables) : current.value,
        inline: field.inline ?? current.inline,
      };
    });
    embed.setFields(fields.slice(0, 25));
  }
  const labels = JSON.parse(row.button_labels_json || '[]');
  let buttonIndex = 0;
  for (const rowBuilder of components) {
    for (const component of rowBuilder.components ?? []) {
      const override = labels[buttonIndex++];
      if (!override) continue;
      if (override.label) component.setLabel(interpolatePanelText(override.label, variables));
      if (override.emoji) component.setEmoji(interpolatePanelText(override.emoji, variables));
    }
  }
  let buttonConfig = [];
  try { buttonConfig = JSON.parse(row.button_config_json || '[]'); } catch {}
  if (buttonConfig.length || row.keep_default_buttons === 0) {
    if (row.keep_default_buttons === 0) components = [];
    const styleMap = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };
    const rows = [];
    for (let offset = 0; offset < buttonConfig.length; offset += 5) {
      const rowBuilder = new ActionRowBuilder();
      for (const [index, button] of buttonConfig.slice(offset, offset + 5).entries()) {
        const actualIndex = offset + index;
        if (String(button.action || '').startsWith('link:')) {
          const url = button.action.slice(5);
          try {
            rowBuilder.addComponents(new ButtonBuilder().setLabel(interpolatePanelText(button.label, variables)).setEmoji(button.emoji).setStyle(ButtonStyle.Link).setURL(url));
          } catch {}
        } else {
          rowBuilder.addComponents(new ButtonBuilder()
            .setCustomId(`gv:premade_action:${panelKey}:${actualIndex}`)
            .setLabel(interpolatePanelText(button.label, variables))
            .setStyle(styleMap[button.style] ?? ButtonStyle.Primary));
        }
      }
      if (rowBuilder.components.length) rows.push(rowBuilder);
    }
    components = [...components, ...rows];
  }
  return { embed, components };
}

function createDraft(db, actorId, panelKey, now = new Date()) {
  const id = randomUUID().replaceAll('-', '');
  const data = getPanelEditorConfig(db, panelKey);
  data.publishChannelId = panelTarget(db, panelKey)?.channelId ?? '';
  const createdAt = now.toISOString();
  db.prepare('INSERT INTO panel_editor_drafts (draft_id, actor_id, panel_key, data_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, actorId, panelKey, JSON.stringify(data), new Date(now.getTime() + draftLifetimeMs).toISOString(), createdAt);
  return id;
}

function getDraft(db, draftId, actorId, now = new Date()) {
  const row = db.prepare('SELECT * FROM panel_editor_drafts WHERE draft_id = ? AND actor_id = ?').get(draftId, actorId);
  if (!row) return null;
  if (row.expires_at <= now.toISOString()) {
    db.prepare('DELETE FROM panel_editor_drafts WHERE draft_id = ?').run(draftId);
    return null;
  }
  return { ...row, data: JSON.parse(row.data_json) };
}

function saveDraft(db, draftId, actorId, data) {
  return db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ? AND actor_id = ?')
    .run(JSON.stringify(data), draftId, actorId).changes > 0;
}

function panelMenu() {
  return [
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId('gv:panel_editor:select')
      .setPlaceholder('Choose a panel to customize')
      .addOptions(Object.entries(panelDefinitions).map(([value, panel]) => ({ label: panel.label, value, description: panel.title.slice(0, 100) })))),
    new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId('gv:panel_editor:session_extra_buttons')
      .setLabel('Quick Start Defaults, Buttons & Divider')
      .setStyle(ButtonStyle.Secondary)),
  ];
}

function sessionExtraButtonsModal(db) {
  const defaults = require('./operations').getSessionQuickStartDefaults(db);
  const lines = defaults.extraButtons.map((button) => [
    button.type || (button.url ? 'link' : 'reply'),
    button.label,
    button.emoji || '',
    button.url || button.target || button.amount || '',
    button.style || 'primary',
  ].join('|')).join('\n');
  return new ModalBuilder().setCustomId('gv:panel_editor:modal:session_extra_buttons').setTitle('Quick Start Buttons')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title')
        .setLabel('Session title (use {{name}} for session name)')
        .setStyle(TextInputStyle.Short).setMaxLength(256).setRequired(false)
        .setPlaceholder('🎙️ GV GR • {{name}}').setValue(defaults.titleTemplate || '')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('buttons')
        .setLabel('Button format: type | label | emoji | target')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(4000).setRequired(false)
        .setPlaceholder('link|Discord|🎮|https://discord.gg/example\nreward|Claim Money|💵|500\neconomy|Wallet|💰|wallet')
        .setValue(lines)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('divider')
        .setLabel('Divider enabled? (yes or no)')
        .setStyle(TextInputStyle.Short).setMaxLength(3).setRequired(true)
        .setPlaceholder('yes').setValue(defaults.dividerEnabled ? 'yes' : 'no')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('join_enabled')
        .setLabel('Check-in button enabled? (yes or no)')
        .setStyle(TextInputStyle.Short).setMaxLength(3).setRequired(true)
        .setPlaceholder('yes').setValue(defaults.joinEnabled ? 'yes' : 'no')),
    );
}

function sessionDefaultsModal(db) {
  const defaults = require('./operations').getSessionQuickStartDefaults(db);
  return new ModalBuilder().setCustomId('gv:panel_editor:modal:session_defaults').setTitle('Quick Start Session Defaults')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Default session name')
        .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true).setValue(defaults.name)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Default announcement text')
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(false).setValue(defaults.description)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Announcement footer')
        .setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(false).setValue(defaults.footer)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('button-label').setLabel('Check-in button label')
        .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true).setValue(defaults.buttonLabel)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('button-emoji').setLabel('Check-in button emoji')
        .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(false).setValue(defaults.buttonEmoji)),
    );
}

function editorButtons(draft) {
  if (draft.panel_key === 'ticket_citation') {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:panel_editor:text:${draft.draft_id}`).setLabel('Edit Title, Description & Footer').setStyle(ButtonStyle.Primary),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:panel_editor:save:${draft.draft_id}`).setLabel('Save & Update Citations').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`gv:panel_editor:cancel:${draft.draft_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
      ),
    ];
  }
  if (draft.panel_key === 'police_dashboard') {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:panel_editor:text:${draft.draft_id}`).setLabel('Edit Title, Description & Footer').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:color:${draft.draft_id}`).setLabel('Edit HEX Color').setStyle(ButtonStyle.Secondary),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:panel_editor:save:${draft.draft_id}`).setLabel('Save & Update Dashboard').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`gv:panel_editor:cancel:${draft.draft_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
      ),
    ];
  }
  if (draft.panel_key === 'townjobs') {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:panel_editor:text:${draft.draft_id}`).setLabel('Edit Text Display').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`).setLabel('Replace / Remove Top Image').setStyle(ButtonStyle.Secondary),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:panel_editor:save:${draft.draft_id}`).setLabel('Save & Update Panel').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`gv:panel_editor:cancel:${draft.draft_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
      ),
    ];
  }
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:panel_editor:text:${draft.draft_id}`).setLabel('Edit Text & Buttons').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:actions:${draft.draft_id}`).setLabel('Edit Button Actions').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:color:${draft.draft_id}`).setLabel('Edit HEX Color').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`).setLabel(draft.data.headerImageUrl ? 'Replace / Remove Image' : 'Add Header Image').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:position:${draft.draft_id}`).setLabel(`Image: ${draft.data.headerImagePosition === 'bottom' ? 'Bottom' : 'Top'}`).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:sections:${draft.draft_id}`).setLabel('Edit Sections').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:panel_editor:save:${draft.draft_id}`).setLabel('Save & Update Panel').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:panel_editor:cancel:${draft.draft_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
    ),
  ];
}

function panelEditorGuides(panelKey) {
  const variableGuide = [
    '{{member}}', '{{member_id}}', '{{member_name}}', '{{member_count}}',
    '{{server_name}}', '{{server_id}}', '{{current_time}}',
  ].join(' • ');
  const actionIds = {
    welcome: [
      'Welcome uses Discord link buttons; no custom form action ID is available for link buttons.',
    ],
    staff: ['gv:clock_in', 'gv:clock_out', 'gv:status', 'gv:activity', 'gv:center:checkin', 'gv:ann:open'],
    economy: ['gv:economy:wallet', 'gv:economy:work', 'gv:economy:bank', 'gv:economy:shop', 'gv:economy:games', 'gv:economy:leaderboard', 'gv:economy:transactions'],
    economy_daily: ['gv:economy:wallet', 'gv:economy:games', 'gv:economy:shop'],
    vehicle: ['gv:vehicle:register', 'gv:vehicle:mine'],
    townjobs: ['gv:townjobs:role:<job-id>'],
    police_dashboard: ['gv:police:create_ticket', 'gv:police:tickets', 'gv:police:vehicle', 'gv:police:license'],
  };
  return {
    variableGuide,
    actionGuide: (actionIds[panelKey] ?? ['No custom action overrides are available for this preview template.'])
      .join('\n'),
  };
}

function editorPreview(draft) {
  const data = draft.data;
  const color = parseHex(data.colorHex);
  const previewVariables = {
    ticket_id: '1234',
    status: 'OPEN',
    member: '@Example Driver',
    member_id: '123456789012345678',
    officer: '@Example Officer',
    officer_id: '234567890123456789',
    fine: '$500 Dollars',
    reason: 'Example citation reason',
    deadline: 'in 48 hours',
    game_name: 'Blackjack',
    player_id: '123456789012345678',
    result: 'won a Blackjack hand.',
    wager: '$50 Dollars',
    payout: '$100 Dollars',
    max_bet: '$500 Dollars',
    currency: 'Dollars',
    member: '@Example Member',
    member_id: '123456789012345678',
    member_name: 'Example Member',
    server_name: 'GV GR',
    server_id: config.SERVER_ID,
    member_count: '150',
    current_time: '<t:1766000000:F>',
  };
  let description = interpolatePanelText(data.description, previewVariables);
  if (draft.panel_key === 'ticket_citation') {
    description = [
      description,
      '**Status:** OPEN',
      '**Driver:** @Example Driver',
      '**Officer:** @Example Officer',
      '**Fine:** $500',
      '**Reason:** Example citation reason',
      '**Payment deadline:** in 48 hours',
    ].filter(Boolean).join('\n\n');
  }
  const embed = makeEmbed(color ?? config.EMBED_COLORS.info,
    `Preview • ${interpolatePanelText(data.title, previewVariables)}`,
    description || ' ');
  if (data.authorText) embed.setAuthor({ name: interpolatePanelText(data.authorText, previewVariables) });
  if (data.footerText) embed.setFooter({ text: interpolatePanelText(data.footerText, previewVariables) });
  if (data.fields?.length) embed.addFields(...data.fields.slice(0, 10).map((field) => ({
    name: interpolatePanelText(field.name, previewVariables),
    value: interpolatePanelText(field.value, previewVariables),
    inline: Boolean(field.inline),
  })));
  const guides = panelEditorGuides(draft.panel_key);
  embed.addFields(
    { name: 'Available variables', value: guides.variableGuide, inline: false },
    { name: 'Action / button IDs', value: guides.actionGuide.slice(0, 1024), inline: false },
  );
  if (data.buttonLabels?.length) embed.addFields({ name: 'Button labels', value: data.buttonLabels.map((button, index) => `${index + 1}. ${button.label || '(unchanged)'}`).join('\n').slice(0, 1000) });
  const embeds = data.headerImageUrl && isHttpsUrl(data.headerImageUrl)
    ? [embed.setImage(data.headerImageUrl)]
    : [embed];
  const controls = editorButtons(draft);
  controls.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`gv:panel_editor:button_position:${draft.draft_id}`)
    .setPlaceholder(`Buttons: ${data.buttonPosition === 'inside' ? 'inside panel' : data.buttonPosition === 'outside' ? 'outside panel' : 'current layout'}`)
    .addOptions([
      { label: 'Inside the panel', value: 'inside', default: data.buttonPosition === 'inside' },
      { label: 'Outside the panel', value: 'outside', default: data.buttonPosition === 'outside' },
    ])));
  return {
    embeds,
    components: [
      ...controls,
      new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId(`gv:panel_editor:channel:${draft.draft_id}`)
        .setPlaceholder('Choose where to publish this panel')
        .setChannelTypes(ChannelType.GuildText)
        .setMinValues(1)
        .setMaxValues(1)),
    ],
  };
}

function textModal(draft) {
  const data = draft.data;
  if (draft.panel_key === 'townjobs') {
    return new ModalBuilder().setCustomId(`gv:panel_editor:modal:text:${draft.draft_id}`).setTitle('Edit Town Jobs Text')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Panel title').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(256).setValue(data.title)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Display text').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000).setValue(data.description)),
      );
  }
  if (draft.panel_key === 'ticket_citation') {
    return new ModalBuilder().setCustomId(`gv:panel_editor:modal:text:${draft.draft_id}`).setTitle('Edit Citation Display Text')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Citation title').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(256).setValue(data.title).setPlaceholder('Use {{ticket_id}} for the ticket number.')),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description above the citation details').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setValue(data.description)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Bottom text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500).setValue(data.footerText)),
      );
  }
  if (draft.panel_key === 'police_dashboard') {
    return new ModalBuilder().setCustomId(`gv:panel_editor:modal:text:${draft.draft_id}`).setTitle('Edit Police Dashboard Text')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Panel title').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(256).setValue(data.title)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Panel description').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000).setValue(data.description)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Bottom text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500).setValue(data.footerText)),
      );
  }
  const templateHints = {
    economy_games: 'Tokens: {{max_bet}}, {{currency}}',
    economy_game_result: 'Tokens: {{game_name}}, {{player_id}}, {{result}}, {{wager}}, {{payout}}',
    welcome: 'Tokens: {{member}}, {{player_id}}, {{member_count}}, {{current_time}}',
    staff: 'Token: {{checkin_count}} (staff currently checked in)',
  };
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:text:${draft.draft_id}`).setTitle(`Edit ${panelDefinitions[draft.panel_key].label}`)
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Panel title').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(256).setValue(data.title).setPlaceholder(templateHints[draft.panel_key] ?? 'Write the title players should see.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Panel description').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000).setValue(data.description).setPlaceholder(templateHints[draft.panel_key] ?? 'Add player-facing instructions and details.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Footer text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(2048).setValue(data.footerText)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('author').setLabel('Author text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256).setValue(data.authorText)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('buttons').setLabel('Button label|emoji per line, in order').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setValue(data.buttonLabels.map((item) => `${item.label ?? ''}|${item.emoji ?? ''}`).join('\n')).setPlaceholder('Example: Register|📝. Leave blank for defaults.')),
    );
}

function actionModal(draft) {
  const value = (draft.data.buttonConfig ?? []).map((button) =>
    `${button.label}|${button.emoji || ''}|${button.style || 'primary'}|${button.action || ''}`)
    .join('\n');
  return new ModalBuilder()
    .setCustomId(`gv:panel_editor:modal:actions:${draft.draft_id}`)
    .setTitle('Premade Panel Button Actions')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('keep')
        .setLabel('Keep default buttons? yes or no').setStyle(TextInputStyle.Short)
        .setMaxLength(3).setRequired(true).setValue(draft.data.keepDefaultButtons === false ? 'no' : 'yes')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('buttons')
        .setLabel('Format: label|emoji|style|action').setStyle(TextInputStyle.Paragraph)
        .setMaxLength(4000).setRequired(false).setValue(value)
        .setPlaceholder('Wallet||primary|wallet\nApply||success|form:FORM_ID\nWebsite||link|link:https://example.com')),
    );
}

function colorModal(draft) {
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:color:${draft.draft_id}`).setTitle('Preview Panel HEX Color')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('color').setLabel('Six-digit HEX color (#RRGGBB)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setValue(draft.data.colorHex).setPlaceholder('Example: #21A67A.')));
}

function imageModal(draft) {

  function sessionQuickStartDefaultsModal(db) {
    const defaults = require('./operations').getSessionQuickStartDefaults(db);
    return new ModalBuilder().setCustomId('gv:panel_editor:modal:session_defaults').setTitle('Quick Start Session Defaults')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Default session name')
          .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100).setValue(defaults.name)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Default announcement text')
          .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000).setValue(defaults.description)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Announcement footer')
          .setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(false).setValue(defaults.footer)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('button-label').setLabel('Join button label')
          .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80).setValue(defaults.buttonLabel)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reward-amount').setLabel('Join reward amount')
          .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(10).setValue(String(defaults.rewardAmount))
          .setPlaceholder('Whole currency amount; 0 disables the reward.')),
      );
  }
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:image:${draft.draft_id}`).setTitle(draft.panel_key === 'townjobs' ? 'Town Jobs Top Image' : 'Panel Header Image')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('image').setLabel('Image URL or server sticker ID').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(512).setValue(draft.data.headerImageUrl).setPlaceholder('https://example.com/header.png or sticker ID')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('alt').setLabel('Image alt text (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(1000).setValue(draft.data.headerImageAltText).setPlaceholder('Describe the image for screen readers')),
    );
}

function sectionsModal(draft) {
  const value = (draft.data.fields ?? []).map((field, index) => `${field.index ?? index + 1}|${field.name}|${field.value}${field.inline ? '|inline' : ''}`).join('\n');
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:sections:${draft.draft_id}`).setTitle('Edit Panel Sections')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('fields').setLabel('Field number|heading|description|inline').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000).setValue(value).setPlaceholder('Example: 1|Job name|Player-facing job details|inline')));
}

function panelTarget(db, key) {
  const targets = {
    police_dashboard: ['POLICE_DASHBOARD_PANEL_CHANNEL_ID', 'POLICE_DASHBOARD_PANEL_MESSAGE_ID'],
    staff: ['STAFF_ACTIVITY_CHANNEL_ID', 'panel_message'],
    economy: ['ECONOMY_PANEL_MESSAGE_CHANNEL_ID', 'ECONOMY_PANEL_MESSAGE_ID'],
    economy_daily: ['ECONOMY_DAILY_PANEL_MESSAGE_CHANNEL_ID', 'ECONOMY_DAILY_PANEL_MESSAGE_ID'],
    townjobs: ['TOWN_JOBS_PANEL_CHANNEL_ID', 'TOWN_JOBS_PANEL_MESSAGE_ID'],
    vehicle: ['VEHICLE_REGISTRATION_CHANNEL_ID', 'vehicle_panel_message_id'],
  };
  if (!targets[key]) return null;
  const [channelKey, messageKey, messageChannelKey] = targets[key];
  return {
    channelId: getConfigValue(db, channelKey),
    messageId: getConfigValue(db, messageKey),
    messageChannelId: messageChannelKey ? getConfigValue(db, messageChannelKey) : getConfigValue(db, channelKey),
    channelKey,
    messageKey,
    messageChannelKey,
  };
}

async function ensurePanelHeader(client, db, panelKey, channel) {
  const removed = await removeStoredPanelHeader(client, db, panelKey);
  return { created: false, messageId: null, removed };
}

async function removeStoredPanelHeader(client, db, panelKey) {
  const saved = db.prepare('SELECT header_channel_id, header_message_id FROM panel_editor_configs WHERE panel_key = ?').get(panelKey);
  if (!saved?.header_channel_id || !saved.header_message_id) return true;
  try {
    const channel = await client.channels.fetch(saved.header_channel_id);
    if (!channel?.isTextBased()) return false;
    const message = await channel.messages.fetch(saved.header_message_id);
    if (message.author?.id !== client.user?.id) return false;
    await message.delete();
  } catch (error) {
    if (error.code !== 10003 && error.code !== 10008) {
      console.error(`Could not remove the previous ${panelKey} panel header:`, error.message);
      return false;
    }
  }
  db.prepare('UPDATE panel_editor_configs SET header_channel_id = NULL, header_message_id = NULL WHERE panel_key = ?').run(panelKey);
  return true;
}

async function renderPanelPayload(db, key, client) {
  const settings = getPanelEditorConfig(db, key);
  if (key === 'townjobs') return applyPanelButtonPosition(require('./townJobs').townJobsPanelPayload(db), settings.buttonPosition, settings);
  if (key === 'police_dashboard') return applyPanelButtonPosition(require('./tickets').policeDashboardPayload(db), settings.buttonPosition, settings);
  let embed;
  let components;
  if (key === 'staff') {
    const guild = client.guilds.cache.get(config.SERVER_ID) ?? await client.guilds.fetch(config.SERVER_ID);
    const clock = require('./clock');
    embed = await clock.buildPanelEmbed(db, guild);
    components = clock.createPanelComponents();
  } else if (key === 'economy') {
    const economy = require('./economy');
    const settings = economy.getEconomySettings(db);
    return applyPanelButtonPosition(economy.economyPanelPayload(settings, db), getPanelEditorConfig(db, key).buttonPosition, getPanelEditorConfig(db, key));
  } else if (key === 'economy_daily') {
    const economy = require('./economy');
    const settings = economy.getEconomySettings(db);
    return applyPanelButtonPosition(economy.economyDailyPanelPayload(settings, db), getPanelEditorConfig(db, key).buttonPosition, getPanelEditorConfig(db, key));
  } else if (key === 'vehicle') {
    const vehicles = require('./vehicles');
    return applyPanelButtonPosition(vehicles.vehiclePanelPayload(db), settings.buttonPosition, settings);
  } else if (key === 'forms') {
    embed = makeEmbed(config.EMBED_COLORS.info, '📝 GV GR • FORMS', 'Player reports, vehicle registration, and RP session forms. Customize this forms information panel through the editor.');
    components = [];
  } else {
    return null;
  }
  let guild = client.guilds.cache.get(config.SERVER_ID);
  if (!guild) {
    try { guild = await client.guilds.fetch(config.SERVER_ID); } catch {}
  }
  const variables = {
    member_count: guild?.memberCount ?? '',
    server_name: guild?.name ?? '',
    server_id: guild?.id ?? config.SERVER_ID,
    current_time: `<t:${Math.floor(Date.now() / 1000)}:F>`,
    ...(key === 'staff' ? { checkin_count: require('../services/clock').getOnDuty(db).length } : {}),
  };
  const customized = applyPanelCustomization(db, key, embed, components, variables);
  return applyPanelButtonPosition({ embeds: [customized.embed], components: customized.components }, settings.buttonPosition, settings);
}

async function refreshExistingPanel(client, db, panelKey, data) {
  if (panelKey === 'ticket_citation') {
    const refreshed = await require('./tickets').refreshTicketMessages(client, db);
    return {
      refreshed: refreshed.count > 0,
      count: refreshed.count,
      failed: refreshed.failed,
      reason: refreshed.count > 0 ? null : 'no-existing-panel',
    };
  }
  const target = panelTarget(db, panelKey);
  if (!target || !validId(target.channelId)) return { refreshed: false, reason: 'no-existing-panel' };
  let channel;
  try { channel = await client.channels.fetch(target.channelId); } catch { return { refreshed: false, reason: 'channel' }; }
  if (!channel?.isTextBased() || !channel.send) return { refreshed: false, reason: 'channel' };
  let guild = client.guilds.cache.get(config.SERVER_ID);
  if (!guild) {
    try { guild = await client.guilds.fetch(config.SERVER_ID); } catch { return { refreshed: false, reason: 'guild' }; }
  }
  const permissions = channel.permissionsFor(guild.members.me);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages)) {
    return { refreshed: false, reason: 'permissions' };
  }
  const payload = await renderPanelPayload(db, panelKey, client);
  if (!payload) return { refreshed: false, reason: 'renderer' };
  if ((!payload.flags || data.headerImageUrl) && !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return { refreshed: false, reason: 'permissions' };
  }
  if (data.headerImageUrl && panelKey !== 'townjobs') {
    if (payload.flags & MessageFlags.IsComponentsV2) {
      const container = payload.components?.find((component) => typeof component.addMediaGalleryComponents === 'function');
      if (container) {
        const galleries = container.components.filter((component) => component.data?.type === 12);
        for (const gallery of galleries) {
          gallery.data.items = (gallery.data.items ?? [])
            .filter((item) => item.data?.media?.url !== data.headerImageUrl);
        }
        container.components = container.components.filter((component) => component.data?.type !== 12
          || (component.data.items ?? []).length > 0);
        const alreadyPresent = container.components.some((component) => component.data?.type === 12
          && component.data.items?.some((item) => item.data?.media?.url === data.headerImageUrl));
        if (!alreadyPresent) {
        const item = new MediaGalleryItemBuilder().setURL(data.headerImageUrl);
        if (data.headerImageAltText) item.setDescription(data.headerImageAltText);
        const gallery = new MediaGalleryBuilder().addItems(item);
        if (panelKey === 'vehicle' && data.headerImagePosition === 'bottom') container.addMediaGalleryComponents(gallery);
        else container.components.unshift(gallery);
        }
      }
    } else if (!(payload.embeds ?? []).some((embed) => embed.data?.image?.url === data.headerImageUrl)) {
      payload.embeds = [...(payload.embeds ?? []), new EmbedBuilder()
        .setColor(parseHex(data.colorHex) ?? config.EMBED_COLORS.info)
        .setImage(data.headerImageUrl)];
    }
  }
  let oldMessage;
  let oldMessageChannel = channel;
  if (validId(target.messageId)) {
    if (validId(target.messageChannelId) && target.messageChannelId !== channel.id) {
      try { oldMessageChannel = await client.channels.fetch(target.messageChannelId); } catch {}
    }
    if (oldMessageChannel?.isTextBased()) {
      try { oldMessage = await oldMessageChannel.messages.fetch(target.messageId); } catch {}
    }
  }
  if (oldMessage?.author?.id === client.user?.id) {
    if (oldMessageChannel.id === channel.id) {
      await oldMessage.edit(payload);
    } else {
      const newMessage = await channel.send(payload);
      await oldMessage.delete().catch(() => {});
      setConfigValue(db, target.messageKey, newMessage.id);
    }
    if (target.messageChannelKey) setConfigValue(db, target.messageChannelKey, channel.id);
  } else {
    const newMessage = await channel.send(payload);
    setConfigValue(db, target.messageKey, newMessage.id);
    if (target.messageChannelKey) setConfigValue(db, target.messageChannelKey, channel.id);
  }
  const headerRemoved = await removeStoredPanelHeader(client, db, panelKey);
  return { refreshed: true, headerRemoved };
}

async function saveConfiguration(interaction, ctx, draft) {
  const data = draft.data;
  const now = new Date().toISOString();
  ctx.db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, title, description, footer_text, author_text, color_hex,
      header_image_url, header_image_alt_text, header_image_position, button_position,
      fields_json, fields_replace, button_labels_json, button_config_json, keep_default_buttons, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(panel_key) DO UPDATE SET title = excluded.title, description = excluded.description,
      footer_text = excluded.footer_text, author_text = excluded.author_text, color_hex = excluded.color_hex,
      header_image_url = excluded.header_image_url, header_image_alt_text = excluded.header_image_alt_text,
      header_image_position = excluded.header_image_position, button_position = excluded.button_position,
      fields_json = excluded.fields_json, fields_replace = excluded.fields_replace,
      button_labels_json = excluded.button_labels_json,
      button_config_json = excluded.button_config_json, keep_default_buttons = excluded.keep_default_buttons,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(draft.panel_key, data.title, data.description, data.footerText, data.authorText, data.colorHex,
    data.headerImageUrl, data.headerImageAltText ?? '', data.headerImagePosition === 'bottom' ? 'bottom' : 'top',
    data.buttonPosition ?? 'auto', JSON.stringify(data.fields ?? []), data.fieldsReplace ? 1 : 0,
    JSON.stringify(data.buttonLabels), JSON.stringify(data.buttonConfig ?? []),
    data.keepDefaultButtons === false ? 0 : 1, interaction.user.id, now);
  ctx.db.prepare('DELETE FROM panel_editor_drafts WHERE draft_id = ?').run(draft.draft_id);
  const target = panelTarget(ctx.db, draft.panel_key);
  if (target && validId(data.publishChannelId)) setConfigValue(ctx.db, target.channelKey, data.publishChannelId);
  let refreshed = { refreshed: false, reason: 'no-existing-panel' };
  try { refreshed = await refreshExistingPanel(interaction.client, ctx.db, draft.panel_key, data); }
  catch (error) { console.error(`Could not refresh edited ${draft.panel_key} panel:`, error.message); }
  const note = refreshed.refreshed
    ? ` Existing panel message${refreshed.count === 1 ? '' : 's'} refreshed${Number.isInteger(refreshed.count) ? ` (${refreshed.count})` : ''}.${refreshed.failed ? ` ${refreshed.failed} message(s) could not be refreshed.` : ''}${refreshed.headerRemoved === false ? ' An older standalone image message could not be removed.' : ''}`
    : refreshed.reason === 'no-existing-panel'
      ? ' The customization will apply the next time this panel is generated.'
      : ' Settings were saved; refresh the panel after checking its channel and bot permissions.';
  return interaction.update({ content: `${panelDefinitions[draft.panel_key].label} customization saved.${note}`, embeds: [], components: [] });
}

async function openPanelEditor(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const customPanels = require('./customPanels');
  return interaction.reply({
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🎨 GV GR • PANEL EDITOR',
      'Customize an existing panel or create a new custom panel. Custom panels support safe feature actions, Universal Form links, preview, and message updates.')],
    components: [
      ...panelMenu(),
      ...customPanels.customPanelMenu(ctx.db, interaction.guildId),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

async function handlePanelEditorCommand(interaction, ctx) {
  if (interaction.commandName !== 'panel-editor') return null;
  return openPanelEditor(interaction, ctx);
}

async function handlePanelEditorButton(interaction, ctx) {
  if (interaction.customId === 'gv:panel_editor:session_extra_buttons') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    return interaction.showModal(sessionExtraButtonsModal(ctx.db));
  }
  if (interaction.customId === 'gv:panel_editor:session_defaults') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    return interaction.showModal(sessionDefaultsModal(ctx.db));
  }
  if (interaction.customId === 'gv:panel_editor:session_defaults') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    return interaction.showModal(sessionQuickStartDefaultsModal(ctx.db));
  }
  const match = interaction.customId.match(/^gv:panel_editor:(text|color|image|position|sections|actions|save|cancel):([a-f0-9]{32})$/);
  if (!match) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const draft = getDraft(ctx.db, match[2], interaction.user.id);
  if (!draft) return interaction.reply({ content: 'This panel edit expired. Run `/panel-editor` again.', ephemeral: true });
  if (draft.panel_key === 'townjobs' && ['color', 'position', 'sections'].includes(match[1])) {
    return interaction.reply({ content: 'Town Jobs only supports editing its display text and top image.', ephemeral: true });
  }
  if (match[1] === 'text') return interaction.showModal(textModal(draft));
  if (match[1] === 'color') return interaction.showModal(colorModal(draft));
  if (match[1] === 'image') return interaction.showModal(imageModal(draft));
  if (match[1] === 'position') {
    draft.data.headerImagePosition = draft.data.headerImagePosition === 'bottom' ? 'top' : 'bottom';
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    return interaction.update(editorPreview(draft));
  }
  if (match[1] === 'sections') return interaction.showModal(sectionsModal(draft));
  if (match[1] === 'actions') return interaction.showModal(actionModal(draft));
  if (match[1] === 'cancel') {
    ctx.db.prepare('DELETE FROM panel_editor_drafts WHERE draft_id = ?').run(draft.draft_id);
    return interaction.update({ content: 'Panel customization cancelled. No saved configuration was changed.', embeds: [], components: [] });
  }
  return saveConfiguration(interaction, ctx, draft);
}

async function handlePanelEditorSelect(interaction, ctx) {
  if (interaction.customId !== 'gv:panel_editor:select'
    && !interaction.customId.startsWith('gv:panel_editor:button_position:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const positionMatch = interaction.customId.match(/^gv:panel_editor:button_position:([a-f0-9]{32})$/);
  if (positionMatch) {
    const draft = getDraft(ctx.db, positionMatch[1], interaction.user.id);
    if (!draft) return interaction.reply({ content: 'This panel edit expired. Run `/panel-editor` again.', ephemeral: true });
    const [position] = interaction.values;
    if (!['inside', 'outside'].includes(position)) return interaction.reply({ content: 'Choose inside or outside placement.', ephemeral: true });
    try {
      const payload = await renderPanelPayload(ctx.db, draft.panel_key, interaction.client);
      if (payload) applyPanelButtonPosition(payload, position, draft.data);
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
    draft.data.buttonPosition = position;
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    return interaction.update(editorPreview(draft));
  }
  const panelKey = interaction.values[0];
  if (!panelDefinitions[panelKey]) return interaction.reply({ content: 'That panel type is not supported.', ephemeral: true });
  const draftId = createDraft(ctx.db, interaction.user.id, panelKey);
  const draft = getDraft(ctx.db, draftId, interaction.user.id);
  return interaction.update(editorPreview(draft));
}

async function handlePanelEditorChannelSelect(interaction, ctx) {
  const match = interaction.customId.match(/^gv:panel_editor:channel:([a-f0-9]{32})$/);
  if (!match) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const draft = getDraft(ctx.db, match[1], interaction.user.id);
  if (!draft) return interaction.reply({ content: 'This panel edit expired. Run `/panel-editor` again.', ephemeral: true });
  const channelId = interaction.values[0];
  let channel;
  try { channel = await interaction.client.channels.fetch(channelId); } catch {}
  if (!channel?.isTextBased() || channel.guildId !== interaction.guildId) {
    return interaction.reply({ content: 'Choose a text channel in this server.', ephemeral: true });
  }
  draft.data.publishChannelId = channel.id;
  saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
  return interaction.update(editorPreview(draft));
}

async function handlePanelEditorModal(interaction, ctx) {
  if (interaction.customId === 'gv:panel_editor:modal:session_extra_buttons') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    let title = '';
    let dividerValue = 'no';
    try { title = interaction.fields.getTextInputValue('title').trim(); } catch {}
    try { dividerValue = interaction.fields.getTextInputValue('divider').trim().toLowerCase(); } catch {}
    let joinValue = 'yes';
    try { joinValue = interaction.fields.getTextInputValue('join_enabled').trim().toLowerCase(); } catch {}
    if (!['yes', 'no'].includes(dividerValue)) {
      return interaction.reply({ content: 'Set the divider to yes or no.', ephemeral: true });
    }
    if (!['yes', 'no'].includes(joinValue)) {
      return interaction.reply({ content: 'Set the check-in button to yes or no.', ephemeral: true });
    }
    let buttonText = '';
    try { buttonText = String(interaction.fields.getTextInputValue('buttons') ?? ''); } catch {}
    const rawLines = buttonText.split('\n').map((line) => line.trim()).filter(Boolean);
    if (rawLines.length > 20) {
      return interaction.reply({ content: 'A Quick Start panel can have up to 20 link buttons.', ephemeral: true });
    }
    const extraButtons = [];
    for (const line of rawLines) {
      const parts = line.split('|').map((part) => part.trim());
      if (parts.length < 4 || parts.length > 5) {
        return interaction.reply({ content: 'Use: type | label | emoji | target | style.', ephemeral: true });
      }
      const [type, label, emoji, target, style = 'primary'] = parts;
      if (!label || label.length > 80) {
        return interaction.reply({ content: 'Every button needs a label no longer than 80 characters.', ephemeral: true });
      }
      if (emoji) {
        try { new ButtonBuilder().setEmoji(emoji).toJSON(); }
        catch { return interaction.reply({ content: `The emoji "${emoji}" is invalid.`, ephemeral: true }); }
      }
      const normalizedType = ['link', 'url', 'panel', 'form', 'reply', 'dm', 'economy', 'reward', 'custom'].includes(type.toLowerCase()) ? type.toLowerCase() : null;
      if (!normalizedType) {
        return interaction.reply({ content: 'Button types: link, panel, form, reply, dm, economy, reward, or custom.', ephemeral: true });
      }
      if (normalizedType === 'link' && !/^https:\/\/[^ ]+$/i.test(target)) {
        return interaction.reply({ content: 'Link buttons require a valid HTTPS URL.', ephemeral: true });
      }
      if (normalizedType === 'reward') {
        const amount = Number(target);
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000_000) {
          return interaction.reply({ content: 'Reward target must be a whole amount from 1 to 1,000,000,000.', ephemeral: true });
        }
      }
      extraButtons.push({
        type: normalizedType,
        label,
        emoji: emoji || '',
        target: normalizedType === 'link' ? target : target,
        url: normalizedType === 'link' ? target : '',
        amount: normalizedType === 'reward' ? Number(target) : undefined,
        style: ['primary', 'secondary', 'success', 'danger', 'link'].includes(style) ? style : 'primary',
      });
    }
    setConfigValue(ctx.db, 'SESSION_QUICK_START_EXTRA_BUTTONS', extraButtons);
    setConfigValue(ctx.db, 'SESSION_QUICK_START_DIVIDER_ENABLED', dividerValue === 'yes');
    setConfigValue(ctx.db, 'SESSION_QUICK_START_TITLE', title || '{{name}}');
    setConfigValue(ctx.db, 'SESSION_QUICK_START_JOIN_ENABLED', joinValue === 'yes');
    return interaction.reply({ content: `Quick Start buttons saved (${extraButtons.length} action button${extraButtons.length === 1 ? '' : 's'}).`, ephemeral: true });
  }
  if (interaction.customId === 'gv:panel_editor:modal:session_defaults') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const name = interaction.fields.getTextInputValue('name').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    const buttonLabel = interaction.fields.getTextInputValue('button-label').trim();
    const buttonEmoji = interaction.fields.getTextInputValue('button-emoji').trim();
    if (!name || !buttonLabel) return interaction.reply({ content: 'Enter a default session name and check-in button label.', ephemeral: true });
    if (buttonEmoji) {
      try { new ButtonBuilder().setEmoji(buttonEmoji).toJSON(); }
      catch { return interaction.reply({ content: 'Enter a valid Discord emoji for the check-in button.', ephemeral: true }); }
    }
    for (const [key, value] of [
      ['SESSION_QUICK_START_NAME', name],
      ['SESSION_QUICK_START_DESCRIPTION', description],
      ['SESSION_QUICK_START_FOOTER', footer],
      ['SESSION_QUICK_START_BUTTON_LABEL', buttonLabel],
      ['SESSION_QUICK_START_BUTTON_EMOJI', buttonEmoji],
    ]) setConfigValue(ctx.db, key, value);
    return interaction.reply({ content: 'Quick Start Session defaults saved. New announcements will use these values.', ephemeral: true });
  }
  if (interaction.customId === 'gv:panel_editor:modal:session_defaults') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const name = interaction.fields.getTextInputValue('name').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const footer = interaction.fields.getTextInputValue('footer').trim();
    const buttonLabel = interaction.fields.getTextInputValue('button-label').trim();
    const rawReward = interaction.fields.getTextInputValue('reward-amount').trim();
    const rewardAmount = Number(rawReward);
    if (!name || name.length > 100 || description.length > 1000 || footer.length > 200
      || !buttonLabel || buttonLabel.length > 80 || !/^\d{1,10}$/.test(rawReward)
      || !Number.isSafeInteger(rewardAmount) || rewardAmount > 1_000_000_000) {
      return interaction.reply({ content: 'Enter a session name, valid announcement text and button label, and a whole-number reward from 0 to 1,000,000,000.', ephemeral: true });
    }
    for (const [key, value] of [
      ['SESSION_QUICK_START_NAME', name],
      ['SESSION_QUICK_START_DESCRIPTION', description],
      ['SESSION_QUICK_START_FOOTER', footer],
      ['SESSION_QUICK_START_BUTTON_LABEL', buttonLabel],
      ['SESSION_QUICK_START_REWARD_AMOUNT', rewardAmount],
    ]) setConfigValue(ctx.db, key, value);
    return interaction.reply({ content: 'Quick Start Session defaults saved. The staff panel will use them the next time a session starts.', ephemeral: true });
  }
  const match = interaction.customId.match(/^gv:panel_editor:modal:(text|color|image|sections|actions):([a-f0-9]{32})$/);
  if (!match) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const draft = getDraft(ctx.db, match[2], interaction.user.id);
  if (!draft) return interaction.reply({ content: 'This panel edit expired. Run `/panel-editor` again.', ephemeral: true });
  const data = draft.data;
  if (match[1] === 'actions') {
    const keep = interaction.fields.getTextInputValue('keep').trim().toLowerCase();
    if (!['yes', 'no'].includes(keep)) return interaction.reply({ content: 'Enter yes or no for keeping default buttons.', ephemeral: true });
    const lines = interaction.fields.getTextInputValue('buttons').split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length > 25) return interaction.reply({ content: 'A panel can have at most 25 custom buttons.', ephemeral: true });
    const buttons = [];
    for (const line of lines) {
      const [label, emoji = '', style = 'primary', action = ''] = line.split('|').map((part) => part.trim());
      if (!label || label.length > 80 || !['primary', 'secondary', 'success', 'danger', 'link'].includes(style)) {
        return interaction.reply({ content: 'Use label|emoji|style|action with a supported style.', ephemeral: true });
      }
      buttons.push({ label, emoji, style, action });
    }
    data.keepDefaultButtons = keep === 'yes';
    data.buttonConfig = buttons;
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, data);
    return interaction.reply(editorPreview(draft));
  }
  if (match[1] === 'text') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    if (!title || title.length > 256 || description.length > 4096) return interaction.reply({ content: 'Panel title or description is invalid.', ephemeral: true });
    if (draft.panel_key === 'ticket_citation') {
      Object.assign(data, {
        title,
        description,
        footerText: interaction.fields.getTextInputValue('footer').trim(),
      });
    } else if (draft.panel_key === 'police_dashboard') {
      Object.assign(data, {
        title,
        description,
        footerText: interaction.fields.getTextInputValue('footer').trim(),
      });
    } else if (draft.panel_key === 'townjobs') {
      Object.assign(data, { title, description, footerText: '', authorText: '', buttonLabels: [], headerImagePosition: 'top' });
    } else {
      const buttonText = interaction.fields.getTextInputValue('buttons').trim();
      const buttonLabels = buttonText ? buttonText.split('\n').map((line) => {
        const [label = '', emoji = ''] = line.split('|');
        return { label: label.trim().slice(0, 80), emoji: emoji.trim().slice(0, 100) };
      }) : [];
      if (buttonLabels.some((item) => !item.label)) return interaction.reply({ content: 'Each button override line must include a label before the optional |emoji.', ephemeral: true });
      Object.assign(data, {
        title,
        description,
        footerText: interaction.fields.getTextInputValue('footer').trim(),
        authorText: interaction.fields.getTextInputValue('author').trim(),
        buttonLabels,
      });
      if (['economy', 'economy_daily'].includes(draft.panel_key) && !data.fieldsReplace) {
        data.fields = [];
        data.fieldsReplace = true;
      }
    }
  } else if (match[1] === 'color') {
    const color = interaction.fields.getTextInputValue('color').trim();
    if (parseHex(color) === null) return interaction.reply({ content: 'Enter a valid six-digit HEX color, such as #5865F2.', ephemeral: true });
    data.colorHex = color.startsWith('#') ? color.toUpperCase() : `#${color.toUpperCase()}`;
  } else if (match[1] === 'image') {
    let image = interaction.fields.getTextInputValue('image').trim();
    const altText = interaction.fields.getTextInputValue('alt').trim();
    if (altText.length > 1000) return interaction.reply({ content: 'Image alt text must be 1,000 characters or fewer.', ephemeral: true });
    if (/^\d{17,20}$/.test(image)) {
      let sticker;
      try {
        sticker = await interaction.guild.stickers.fetch(image);
      } catch (error) {
        console.error(`Could not fetch Discord sticker ${image} for panel editor:`, error.message);
        return interaction.reply({ content: 'I could not find that sticker in this server. Check its ID and make sure the sticker is available.', ephemeral: true });
      }
      if (sticker.available === false) {
        return interaction.reply({ content: 'That sticker is currently unavailable in this server.', ephemeral: true });
      }
      if (![StickerFormatType.PNG, StickerFormatType.APNG, StickerFormatType.GIF].includes(sticker.format)) {
        return interaction.reply({ content: 'That sticker format cannot be displayed as a panel image. Use a PNG, APNG, or GIF sticker; Lottie stickers must be converted first.', ephemeral: true });
      }
      image = sticker.url;
    }
    if (!isHttpsUrl(image)) return interaction.reply({ content: 'Enter a valid HTTPS image URL or a sticker ID from this server.', ephemeral: true });
    data.headerImageUrl = image;
    data.headerImageAltText = image ? altText : '';
    if (draft.panel_key === 'townjobs') data.headerImagePosition = 'top';
  } else {
    const raw = interaction.fields.getTextInputValue('fields').trim();
    const fields = raw ? raw.split('\n').map((line) => {
      const [index = '', name = '', value = '', inline = ''] = line.split('|');
      return { index: Number(index.trim()) - 1, name: name.trim(), value: value.trim(), inline: inline.trim().toLowerCase() === 'inline' };
    }) : [];
    if (fields.some((field) => !Number.isSafeInteger(field.index) || field.index < 0 || field.index >= 25 || !field.name || !field.value || field.name.length > 256 || field.value.length > 1024) || fields.length > 25) {
      return interaction.reply({ content: 'Sections need a field number from 1–25, a 1–256 character heading, and a 1–1,024 character description.', ephemeral: true });
    }
    data.fields = fields;
    data.fieldsReplace = true;
  }
  saveDraft(ctx.db, draft.draft_id, interaction.user.id, data);
  return interaction.reply({ ...editorPreview({ ...draft, data }), ephemeral: true });
}

module.exports = {
  applyPanelCustomization,
  applyPanelButtonPosition,
  getPanelEditorConfig,
  ensurePanelHeader,
  removeStoredPanelHeader,
  refreshExistingPanel,
  openPanelEditor,
  handlePanelEditorButton,
  handlePanelEditorChannelSelect,
  handlePanelEditorCommand,
  handlePanelEditorModal,
  handlePanelEditorSelect,
  panelDefinitions,
  renderPanelPayload,
  interpolatePanelText,
  renderPanelEmbed,
};
