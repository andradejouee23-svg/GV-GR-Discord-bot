const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  CheckboxGroupBuilder,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  StickerFormatType,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { getConfigValue, makeEmbed, setConfigValue, validId } = require('../utils/discord');
const { parseDiscordEmoji } = require('../utils/emoji');
const { acquireEditLock, releaseEditLock } = require('../utils/editLocks');
const {
  getSocialLikeButtonSettings,
  getSocialLikeReply,
  getSocialLikeReward,
  socialLikeButtonSettingKeys,
  socialLikeReplyKey,
} = require('../utils/socialLikes');
const { applyPanelButtonPosition, convertEmbedPayload } = require('../utils/panelLayout');
const {
  appendReviewButton,
  appendReviewFooter,
  getPanelReviewSettings,
  reviewLine,
  reviewTemplateVariables,
  validateReviewEmoji,
} = require('./panelReviews');

function validHttpsUrl(value) {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' && url.hostname ? url.href : '';
  } catch {
    return '';
  }
}

const draftLifetimeMs = 30 * 60_000;
const panelDefinitions = {
  staff: { label: 'Staff Duty Panel', title: '🕐 GV GR STAFF DUTY', description: 'Clock in, clock out, or check who is currently on duty.', color: '#8B63C7', buttonPosition: 'inside' },
  economy: { label: 'Economy Panel', title: '💰 GV GR | ECONOMY', description: 'Manage your virtual roleplay money from one place.', color: '#1F7AE0', buttonDividerEnabled: true },
  economy_daily: { label: 'Daily Economy Panel', title: '💰 GV GR | DAILY ECONOMY', description: 'Wallet, games, and shop.', color: '#1F7AE0', buttonDividerEnabled: true },
  economy_leaderboard: { label: 'Public Economy Leaderboard', title: '🏆 GV GR • ECONOMY LEADERBOARD', description: 'Top players ranked by total wallet and bank wealth.', color: '#F1C40F', buttonDividerEnabled: true, buttonPosition: 'inside' },
  economy_games: { label: 'Games Arcade', title: '🎮 GV GR Games Arcade', description: 'Choose a game below. Wagers are limited to {{max_bet}}. Completed results are private unless you choose to share them.', color: '#1F7AE0' },
  economy_game_result: { label: 'Economy Game Results', title: '🎮 {{game_name}} Result', description: '<@{{player_id}}> {{result}}\n\n**Wager:** {{wager}}\n**Payout:** {{payout}}', color: '#1F7AE0' },
  session_quick_start: { label: 'Quick Start Session Defaults', title: '🎙️ Quick Start Session', description: 'Edit the defaults used by Quick Start and the Session Started announcement template.', color: '#4388D1', buttonPosition: 'inside', buttonDividerEnabled: true },
  giveaway: {
    label: 'Giveaway',
    title: '🎁 {{prize}}',
    description: '**Winners:** {{winner_count}}\n**Entries:** {{entries}}\n**Ends:** {{ends_at}}',
    color: '#F1C40F',
    titleDividerEnabled: true,
    buttonDividerEnabled: true,
    buttonPosition: 'inside',
  },
  connect_four_challenge: { label: 'Connect Four Challenge', title: '🟡 CONNECT FOUR CHALLENGE', description: 'A player is looking for an opponent!', color: '#F1C40F' },
  connect_four_active: { label: 'Connect Four Active Match', title: '🔴 CONNECT FOUR', description: 'Match in progress.', color: '#E74C3C' },
  connect_four_completed: { label: 'Connect Four Completed Match', title: '🏆 CONNECT FOUR COMPLETE', description: 'The match has finished.', color: '#36A765' },
  ticket_citation: { label: 'Public Citation Ticket', title: '🚔 Citation • Ticket #{{ticket_id}}', description: 'A citation was issued to {{member}}. Review the details below and pay using your GV GR wallet.', color: '#E6B83F', buttonDividerEnabled: true },
  police_dashboard: { label: 'Police Dashboard', title: '🚓 GV GR Police Dashboard', description: 'Public dashboard • Published by Management; Police and Management controls are role-restricted. Ticket results and lookups are private.', color: '#8B63C7', buttonDividerEnabled: true },
  shop: { label: 'Economy Shop', title: '🛍️ GV GR Shop', description: 'Browse available GV GR products.', color: '#9B5DE5', buttonPosition: 'inside' },
  townjobs: {
    label: 'Town Jobs Panel',
    title: 'GV GR | TOWN JOBS',
    description: 'Choose a Town Job below.',
    color: '#8B63C7',
    buttonDividerEnabled: true,
    headerImageUrl: 'https://placehold.co/1200x360/2B2D31/8B63C7.png?text=GV+GR+Town+Jobs',
  },
  vehicle: {
    label: 'Vehicle Registration Panel',
    title: '🚘 GV GR VEHICLE REGISTRATION',
    description: 'Register your roleplay vehicle before driving it in Greenville. Applications are reviewed by GV GR staff.',
    color: '#36A765',
    buttonDividerEnabled: true,
    headerImageUrl: 'https://placehold.co/1200x360/2B2D31/36A765.png?text=GV+GR+Vehicle+Registration',
  },
  atsv: { label: 'ATSV Traffic Test', title: '🚦 GV GR • ATSV TRAFFIC TEST', description: 'Complete the traffic knowledge test to receive ATSV certification.', color: '#4388D1' },
  driver_license: { label: 'Driver License Verification', title: '🪪 GV GR • DRIVER LICENSE & INSURANCE', description: 'Valid driver license and active 48-hour vehicle insurance are required. Staff verify licenses privately; the bot stores no license number or image.', color: '#4388D1' },
  insurance_notice: {
    label: 'Vehicle Insurance Notice',
    title: '🧾 VEHICLE INSURANCE • {{status}}',
    description: '{{member}} • {{amount}}\nPaid through: {{paid_until}}',
    color: '#36A765',
  },
  welcome: { label: 'Welcome Messages', title: 'WELCOME TO GV GR!', description: 'Welcome to Greenville RP. We are glad you are here.', color: '#36A765', buttonDividerEnabled: true },
  testing_pass_result: { label: 'Testing Pass Result', title: '🎉 {{test_name}} • PASSED', description: 'Congratulations, {{player}}! You passed.\n\n**Your score:** {{score}}/{{total}} ({{score_percent}}%)\n**Passing score:** {{passing_score}}/{{total}} ({{passing_percent}}%)', color: '#36A765', buttonPosition: 'inside', buttonDividerEnabled: true },
  testing_fail_result: { label: 'Testing Fail Result', title: '📝 {{test_name}} • NOT PASSED', description: '{{player}}, you did not pass this attempt.\n\n**Your score:** {{score}}/{{total}} ({{score_percent}}%)\n**Passing score:** {{passing_score}}/{{total}} ({{passing_percent}}%)\n\nReview the material and try again when you are ready.', color: '#E04B4B', buttonPosition: 'inside', buttonDividerEnabled: true },
  reaction_gate_denied: { label: 'Reaction Gate Not Reacted', title: '🔒 Reaction Required', description: '{{member}}, please react with {{required_reaction}} to [the required message]({{reaction_message_url}}) before viewing **{{destination_panel}}**. After reacting, press the panel button again.', color: '#E6B83F', buttonPosition: 'inside', buttonDividerEnabled: true },
  role_gate_denied: { label: 'Role Gate Denied', title: '🔒 Role Required', description: '{{member}}, you need the **{{required_role}}** role to use this action.', color: '#E04B4B', buttonPosition: 'inside' },
  social_update: { label: 'Social Update', title: '{{content_title}}', description: '{{social_status}} · {{channel_name}}', color: '#FF0000', buttonPosition: 'inside', buttonDividerEnabled: true },
  video_report: {
    label: 'YouTube Video Report',
    title: '🏆 VIDEO ACHIEVEMENT',
    description: '-# {{channel_name}} | {{content_title}}',
    color: '#FF0000',
    buttonPosition: 'inside',
    buttonDividerEnabled: true,
  },
  social_update_tiktok: { label: 'TikTok Social Update', title: '{{content_title}}', description: '{{social_status}} · {{channel_name}}', color: '#FF0000', buttonPosition: 'inside', buttonDividerEnabled: true },
  social_update_twitch: {
    label: 'Twitch Social Update',
    title: '{{content_title}}',
    description: '{{social_status}} · {{channel_name}}',
    color: '#9146FF',
    buttonPosition: 'inside',
    buttonDividerEnabled: true,
  },
  forms: { label: 'Forms', title: 'GV GR Forms', description: 'Select a form to submit.', color: '#4388D1' },
  business_hub: {
    label: 'Business Hub',
    title: '🏢 GV GR • BUSINESS HUB',
    description: 'Create a business, publish a listing, hire employees, manage payroll, and run a business shop.',
    color: '#4388D1',
    titleDividerEnabled: true,
    buttonDividerEnabled: true,
    buttonPosition: 'inside',
  },
  business_listing: {
    label: 'Business Listing',
    title: '{{business_name}}',
    description: '{{business_description}}',
    color: '#4388D1',
    titleDividerEnabled: true,
    imageDividerEnabled: true,
    buttonDividerEnabled: true,
    buttonPosition: 'inside',
  },
  business_open: {
    label: 'Business Open Announcement',
    title: '🟢 {{business_name}} is Open',
    description: 'Now open during **{{business_session_name}}**.\n**Industry:** {{business_industry}} • **Location:** {{business_location}}',
    color: '#36A765',
    titleDividerEnabled: true,
    imageDividerEnabled: true,
    buttonDividerEnabled: true,
    buttonPosition: 'inside',
  },
};
const reactionGatePanelKeys = new Set([
  'staff',
  'economy',
  'economy_daily',
  'economy_leaderboard',
  'giveaway',
  'ticket_citation',
  'police_dashboard',
  'shop',
  'townjobs',
  'vehicle',
  'atsv',
  'driver_license',
  'forms',
]);
const reviewablePanelKeys = new Set([...reactionGatePanelKeys, 'session_quick_start']);
const socialTemplateVariables = [
  '{{social_status}} — platform announcement heading, including the channel name separately',
  '{{channel_name}} — creator/channel display name (same as {{author_name}})',
  '{{author_name}} — creator/account name',
  '{{author_avatar}} — creator profile picture URL',
  '{{content_title}} — video, post, or live-stream title',
  '{{thumbnail_url}} — video/post/live thumbnail URL',
  '{{viewer_count}} — live viewers or video views (example: 1,234)',
  '{{like_count}} — available video likes (example: 456; not provided for Twitch)',
  '{{follower_count}} — available subscribers/followers (example: 7,890; hidden counts stay unavailable)',
  '{{game_name}} — stream category or game (example: Greenville)',
  '{{twitch_status}} — live or new-video announcement text',
  '{{social_like_progress}} — GV GR like meter (YouTube LIVE style is selectable)',
  '{{social_like_count}} — unique in-bot likes (example: 12)',
  '{{subscriber_count}} — YouTube channel subscribers (example: 7,890)',
  '{{platform}} — YouTube, TikTok, or Twitch',
  '{{content_url}} — post or stream link (Twitch example: https://www.twitch.tv/gvgr; YouTube example: https://www.youtube.com/watch?v=preview)',
  '{{content_type}} — LIVE or NEW VIDEO (example: LIVE)',
  '{{published_at}} — post time or stream start (example: Just now)',
];
const panelTemplateVariableGuide = {
  business_hub: [],
  business_listing: [
    '{{business_id}} — stable business ID',
    '{{business_name}} — business name',
    '{{business_desc}} — business description alias',
    '{{business_description}} — business description',
    '{{business_industry}} — industry',
    '{{business_location}} — Greenville location',
    '{{business_owner}} and {{business_owner_id}} — owner mention and ID',
    '{{business_employee_count}} and {{business_open_job_count}} — current team/job counts',
    '{{business_rating_percent}}, {{business_rating_stars}}, {{business_rating_count}} — editable star rating as a percentage and summary',
    '{{business_status}} — Open or Closed',
    '{{business_banner_url}}, {{business_logo_url}}, {{business_custom_info}} — business media and additional info',
    '{{business_shop_item_count}} — active shop items that are in stock or unlimited',
    '{{business_custom_<field_key>}} — value of a custom field; key is its lowercase label with spaces replaced by underscores',
  ],
  business_open: [
    '{{business_id}} — stable business ID',
    '{{business_name}} — business name',
    '{{business_desc}} and {{business_description}} — business description',
    '{{business_industry}} and {{business_location}} — industry and Greenville location',
    '{{business_owner}} and {{business_owner_id}} — owner mention and ID',
    '{{business_employee_count}} and {{business_open_job_count}} — current team/job counts',
    '{{business_rating_percent}}, {{business_rating_stars}}, {{business_rating_count}} — current rating',
    '{{business_status}} — Open or Closed',
    '{{business_banner_url}}, {{business_logo_url}}, {{business_custom_info}} — business media and additional info',
    '{{business_shop_item_count}} — active shop items that are in stock or unlimited',
    '{{business_session_name}} — active RP session name',
    '{{business_custom_<field_key>}} — value of a custom field',
  ],
  economy: ['{{currency}} — economy currency name'],
  economy_daily: ['{{currency}} — economy currency name'],
  economy_leaderboard: ['{{currency}} — economy currency name'],
  shop: ['{{currency}} — economy currency name'],
  economy_games: ['{{max_bet}} — maximum arcade wager', '{{currency}} — economy currency name'],
  economy_game_result: ['{{game_name}} — game name', '{{player_id}} — player mention ID', '{{result}} — outcome text', '{{wager}} — wager amount', '{{payout}} — payout amount'],
  giveaway: [
    '{{prize}} — displayed prize description',
    '{{winner_count}} — winner count',
    '{{winner}} — winner mention or no eligible entries',
    '{{winners}} — all winner mentions',
    '{{entries}} — current entry count',
    '{{ends_at}} — relative end time',
    '{{status}} — Open or Ended',
    '{{role_id}} — required entry role or None',
    '{{reward_type}} — text, role, money, or both',
    '{{reward_role}} — prize role or None',
    '{{reward_amount}} — money awarded to each winner',
  ],
  connect_four_challenge: ['{{game_name}} — game name', '{{host}} — host mention', '{{opponent}} — opponent mention or Waiting', '{{entry_fee}} — entry cost', '{{prize_pool}} — current prize pool', '{{potential_prize_pool}} — potential prize pool', '{{turn_timer}} — configured timer', '{{current_turn}} — current player mention', '{{game_status}} — match status', '{{winner}} — winner mention or None', '{{match_id}} — match identifier', '{{move_count}} — moves played'],
  connect_four_active: ['{{game_name}} — game name', '{{host}} — host mention', '{{opponent}} — opponent mention', '{{entry_fee}} — entry cost', '{{prize_pool}} — prize pool', '{{turn_timer}} — configured timer', '{{current_turn}} — current player mention', '{{game_status}} — Active', '{{winner}} — None while active', '{{match_id}} — match identifier', '{{move_count}} — moves played'],
  connect_four_completed: ['{{game_name}} — game name', '{{host}} — host mention', '{{opponent}} — opponent mention', '{{winner}} — winner mention or Draw', '{{entry_fee}} — entry cost', '{{prize_pool}} — prize pool', '{{match_id}} — match identifier', '{{move_count}} — moves played'],
  session_quick_start: [
    '{{checkin_count}} — session participant check-ins',
    '{{last_checkin}} — most recent participant check-in',
    '{{sent_at}} — message publish time',
    '{{host}} — session host mention',
    '{{time_started}} — session start time',
    '{{active_staff_checkins}} — staff currently checked into Staff Center (0 if none)',
  ],
  ticket_citation: ['{{ticket_id}} — citation number', '{{member}} — driver mention', '{{officer}} — issuing officer mention', '{{fine}} — fine amount', '{{reason}} — citation reason', '{{deadline}} — payment deadline', '{{status}} — citation status'],
  testing_pass_result: ['{{test_name}} — name of the test', '{{player}} — test taker mention', '{{score}} — score earned', '{{total}} — total questions', '{{score_percent}} — score percentage', '{{passing_score}} — score needed to pass', '{{passing_percent}} — passing percentage', '{{result}} — passed'],
  testing_fail_result: ['{{test_name}} — name of the test', '{{player}} — test taker mention', '{{score}} — score earned', '{{total}} — total questions', '{{score_percent}} — score percentage', '{{passing_score}} — score needed to pass', '{{passing_percent}} — passing percentage', '{{result}} — failed'],
  reaction_gate_denied: ['{{member}} — member mention', '{{required_reaction}} — exact required reaction', '{{reaction_message_url}} — clickable link to the required message', '{{destination_panel}} — destination custom panel name'],
  role_gate_denied: ['{{required_role}} — required role name', '{{required_role_id}} — required role ID', '{{action_name}} — protected action'],
  insurance_notice: [
    '{{member}} — member mention',
    '{{member_id}} — member ID',
    '{{amount}} — initial or renewal fee',
    '{{paid_until}} — membership expiration time',
    '{{status}} — ACTIVE, RENEWED, or PAYMENT DUE',
  ],
  social_update: socialTemplateVariables,
  video_report: socialTemplateVariables.filter((variable) => (
    !variable.startsWith('{{social_like_')
  )),
  social_update_tiktok: socialTemplateVariables,
  social_update_twitch: socialTemplateVariables,
};
const commonPanelVariables = [
  '{{member}} — member mention',
  '{{member_id}} — member ID',
  '{{member_name}} — member display name',
  '{{member_count}} — member count',
  '{{server_name}} — server name',
  '{{server_id}} — server ID',
  '{{current_time}} — current time',
  '{{review_rating}} — five-step review meter, ending with the configured success emoji',
  '{{review_count}} — number of unique thumbs-up ratings received',
];

function parseHex(value) {
  if (!/^#?[0-9a-f]{6}$/i.test(value ?? '')) return null;
  return Number.parseInt(value.replace(/^#/, ''), 16);
}

function isHttpsUrl(value) {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password; }
  catch { return false; }
}

async function validateEmojiAvailability(guild, emoji) {
  if (!emoji) return null;
  const parsed = parseDiscordEmoji(String(emoji));
  if (!parsed) return 'Enter one valid Unicode emoji or a custom emoji from this server.';
  if (parsed.type !== 'custom' || !guild?.emojis?.fetch) return null;
  try {
    const fetchedEmoji = await guild.emojis.fetch(parsed.id);
    if (!fetchedEmoji || fetchedEmoji.available === false) {
      return `The custom emoji ${emoji} is unavailable to this bot in the current server.`;
    }
    return null;
  } catch {
    return `The custom emoji ${emoji} is unavailable to this bot in the current server.`;
  }
}

function interpolatePanelText(value, variables = {}) {
  return String(value ?? '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (token, rawKey) => {
    const key = rawKey.toLowerCase();
    return Object.hasOwn(variables, key) ? String(variables[key]) : token;
  });
}

function panelVariables(variables = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    member: '',
    member_id: '',
    member_name: '',
    member_count: '',
    required_role: '',
    required_role_id: '',
    action_name: '',
    content_title: '',
    author_name: '',
    author_avatar: '',
    thumbnail_url: '',
    viewer_count: '',
    like_count: '',
    follower_count: '',
    platform: '',
    content_url: '',
    content_type: '',
    published_at: '',
    game_name: '',
    twitch_status: '',
    social_like_count: '0',
    social_like_progress: '▱▱▱▱▱▱▱▱▱▱ 0 likes',
    server_name: '',
    server_id: config.SERVER_ID,
    current_time: `<t:${now}:F>`,
    ...variables,
  };
}

function renderPanelEmbed(db, panelKey, variables = {}) {
  const data = getPanelEditorConfig(db, panelKey);
  const resolvedVariables = panelVariables({
    ...reviewTemplateVariables(db, config.SERVER_ID, panelKey, 'permanent', panelKey),
    ...variables,
  });
  const embed = makeEmbed(
    parseHex(data.colorHex) ?? config.EMBED_COLORS.info,
    interpolatePanelText(data.title, resolvedVariables),
    interpolatePanelText(data.description, resolvedVariables) || ' ',
  );
  if (data.authorText) embed.setAuthor({ name: interpolatePanelText(data.authorText, resolvedVariables) });
  if (data.footerText) embed.setFooter({ text: interpolatePanelText(data.footerText, resolvedVariables) });
  if (data.fields.length) {
    embed.addFields(data.fields.slice(0, 25).map((field) => ({
      name: interpolatePanelText(field.name, resolvedVariables),
      value: interpolatePanelText(field.value, resolvedVariables),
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
  const legacySocialDefaults = {
    social_update: {
      title: ['{{content_title}}'],
      description: ['{{author_name}} • {{content_type}}'],
      color: ['#4388D1'],
    },
    social_update_tiktok: {
      title: ['{{content_title}}'],
      description: ['{{author_name}} • {{content_type}}'],
      color: ['#FE2C55'],
    },
    social_update_twitch: {
      title: ['{{author_name}} {{twitch_status}}', '{{content_title}}'],
      description: [
        '{{content_title}}',
        '**{{content_title}}**\n{{game_name}}\n{{viewer_count}} watching\n{{social_like_progress}}',
        '{{social_status}} · {{channel_name}}',
      ],
      color: ['#9146FF', '#FF0000'],
    },
  }[panelKey];
  const useDefault = (field, value) => legacySocialDefaults?.[field]?.includes(value);
  const legacySocialDefaultsMatch = legacySocialDefaults
    && legacySocialDefaults.title.includes(row?.title)
    && legacySocialDefaults.description.includes(row?.description);
  return {
    panelKey,
    title: useDefault('title', row?.title) ? defaults.title
      : row?.title ?? (panelKey === 'townjobs' ? getConfigValue(db, 'TOWN_JOBS_PANEL_TITLE') : null) ?? defaults.title,
    description: useDefault('description', row?.description) ? defaults.description
      : row?.description ?? (panelKey === 'townjobs' ? getConfigValue(db, 'TOWN_JOBS_PANEL_DESCRIPTION') : null) ?? defaults.description,
    footerText: row?.footer_text ?? defaults.footerText ?? '',
    authorText: row?.author_text ?? '',
    colorHex: legacySocialDefaultsMatch && legacySocialDefaults.color.includes(row?.color_hex)
      ? defaults.color
      : row?.color_hex ?? defaults.color,
    headerImageUrl: row?.header_image_url ?? defaults.headerImageUrl ?? '',
    headerImageAltText: row?.header_image_alt_text ?? '',
    headerImagePosition: row?.header_image_position === 'bottom' ? 'bottom' : 'top',
    imageDividerEnabled: row?.image_divider_enabled == null
      ? Boolean(defaults.imageDividerEnabled)
      : Boolean(row.image_divider_enabled),
    titleDividerEnabled: row?.title_divider_enabled == null
      ? Boolean(defaults.titleDividerEnabled)
      : Boolean(row.title_divider_enabled),
    buttonDividerEnabled: row?.button_divider_enabled == null
      ? Boolean(defaults.buttonDividerEnabled)
      : Boolean(row.button_divider_enabled),
    buttonPosition: ['business_hub', 'business_listing'].includes(panelKey)
      ? 'inside'
      : ['inside', 'outside'].includes(row?.button_position) ? row.button_position : defaults.buttonPosition ?? 'auto',
    fields: row ? JSON.parse(row.fields_json ?? '[]') : [],
    fieldsReplace: Boolean(row?.fields_replace),
    buttonLabels: row ? JSON.parse(row.button_labels_json) : [],
    businessInfoTemplate: row?.business_info_template || (
      panelKey === 'business_listing' || panelKey === 'business_open'
        ? 'Owner: {{business_owner}}\nIndustry: {{business_industry}}\nLocation: {{business_location}}\nStatus: {{business_status}}\nEmployees: {{business_employee_count}}\nOpen jobs: {{business_open_job_count}}\nRating: {{business_rating_stars}} ({{business_rating_percent}}%)'
        : ''
    ),
    headerChannelId: row?.header_channel_id ?? null,
    headerMessageId: row?.header_message_id ?? null,
  };
}

function getPanelReactionGateButton(db, panelKey) {
  if (!reactionGatePanelKeys.has(panelKey)) return null;
  const gate = db.prepare(`
    SELECT * FROM panel_reaction_gate_actions
    WHERE guild_id = ? AND panel_key = ?
  `).get(config.SERVER_ID, panelKey);
  if (!gate) return null;
  const action = `reaction_gate:${gate.message_link};${gate.required_emoji};${gate.destination_panel_id}`;
  if (!require('./customPanels').parseReactionGateAction(db, gate.guild_id, action)) return null;
  const button = new ButtonBuilder()
    .setCustomId(`gv:reaction_gate:permanent:${panelKey}`)
    .setLabel(gate.button_label)
    .setStyle(ButtonStyle.Primary);
  if (gate.button_emoji) button.setEmoji(gate.button_emoji);
  return button;
}

function appendPanelReactionGateButton(db, panelKey, components = []) {
  const button = getPanelReactionGateButton(db, panelKey);
  if (!button) return components;
  const customId = button.data.custom_id;
  if (components.some((row) => row.components?.some((component) => component.data?.custom_id === customId))) {
    return components;
  }

  const availableRow = components.findLast((row) => row.components?.length < 5);
  if (availableRow) {
    availableRow.addComponents(button);
    return components;
  }
  if (components.length >= 5) throw new Error(`The ${panelKey} panel has no room for a reaction-gate button.`);
  components.push(new ActionRowBuilder().addComponents(button));
  return components;
}

function getPanelRoleGateButton(db, panelKey) {
  const gate = db.prepare(`
    SELECT * FROM panel_role_gate_actions
    WHERE guild_id = ? AND panel_key = ?
  `).get(config.SERVER_ID, panelKey);
  if (!gate) return null;
  const button = new ButtonBuilder()
    .setCustomId(`gv:role_gate:permanent:${panelKey}`)
    .setLabel(gate.button_label)
    .setStyle(ButtonStyle.Primary);
  if (gate.button_emoji) button.setEmoji(gate.button_emoji);
  return button;
}

function appendPanelRoleGateButton(db, panelKey, components = []) {
  const button = getPanelRoleGateButton(db, panelKey);
  if (!button) return components;
  const customId = button.data.custom_id;
  if (components.some((row) => row.components?.some((component) => component.data?.custom_id === customId))) {
    return components;
  }
  const availableRow = components.findLast((row) => row.components?.length < 5);
  if (availableRow) availableRow.addComponents(button);
  else if (components.length < 5) components.push(new ActionRowBuilder().addComponents(button));
  else throw new Error(`The ${panelKey} panel has no room for a role-gate button.`);
  return components;
}

function applyPanelCustomization(db, panelKey, embed, components = [], variables = {}) {
  const row = db.prepare('SELECT * FROM panel_editor_configs WHERE panel_key = ?').get(panelKey);
  if (!row) {
    const customizedEmbed = appendPermanentReviewMeter(db, panelKey, embed);
    return {
      embed: customizedEmbed,
      components: appendReviewButton(db, config.SERVER_ID, panelKey, 'permanent', panelKey,
        appendPanelRoleGateButton(db, panelKey,
          appendPanelReactionGateButton(db, panelKey, components))),
    };
  }
  variables = panelVariables({
    ...reviewTemplateVariables(db, config.SERVER_ID, panelKey, 'permanent', panelKey),
    ...variables,
  });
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
  const customizedEmbed = appendPermanentReviewMeter(db, panelKey, embed);
  return {
    embed: customizedEmbed,
    components: appendReviewButton(db, config.SERVER_ID, panelKey, 'permanent', panelKey,
      appendPanelRoleGateButton(db, panelKey,
        appendPanelReactionGateButton(db, panelKey, components))),
  };
}

function appendPermanentReviewMeter(db, panelKey, embed) {
  const settings = getPanelReviewSettings(db, config.SERVER_ID, panelKey);
  return settings.enabled
    ? appendReviewFooter(embed, reviewLine(db, config.SERVER_ID, panelKey, 'permanent', panelKey))
    : embed;
}

function createDraft(db, actorId, panelKey, now = new Date()) {
  const id = randomUUID().replaceAll('-', '');
  const data = panelKey === 'session_quick_start'
    ? require('./operations').getSessionQuickStartDefaults(db)
    : getPanelEditorConfig(db, panelKey);
  if (reviewablePanelKeys.has(panelKey)) {
    data.reviewStyle = getPanelReviewSettings(db, config.SERVER_ID, panelKey).displayStyle;
  }
  if (['business_listing', 'business_open'].includes(panelKey)) {
    data.businessRatingStyle = getConfigValue(db, 'BUSINESS_RATING_STYLE') === 'dropdown'
      ? 'dropdown'
      : 'buttons';
  }
  if (panelKey === 'social_update') {
    data.liveRatingStyle = getConfigValue(db, 'SOCIAL_YOUTUBE_LIVE_RATING_STYLE') === 'regular'
      ? 'regular'
      : 'live';
  }
  if (panelKey === 'session_quick_start') {
    data.headerImageUrl = data.imageUrl ?? '';
    data.headerImageAltText = data.headerImageAltText ?? '';
  }
  data.publishChannelId = panelTarget(db, panelKey)?.channelId ?? '';
  if (panelKey === 'business_open') {
    data.publishChannelId = getConfigValue(db, 'BUSINESS_OPEN_ALERT_CHANNEL_ID') ?? '';
  }
  if (['business_listing', 'business_open'].includes(panelKey)) {
    data.currentBusinessId = db.prepare(`
      SELECT business_id FROM businesses WHERE guild_id = ? ORDER BY name LIMIT 1
    `).get(config.SERVER_ID)?.business_id ?? '';
    data.businessPage = 0;
  }
  data.baseConfigUpdatedAt = db.prepare('SELECT updated_at FROM panel_editor_configs WHERE panel_key = ?')
    .get(panelKey)?.updated_at ?? null;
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
  const entries = Object.entries(panelDefinitions);
  return entries.reduce((rows, entry, index) => {
    const rowIndex = Math.floor(index / 25);
    if (!rows[rowIndex]) {
      rows[rowIndex] = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(rowIndex ? `gv:panel_editor:select:${rowIndex}` : 'gv:panel_editor:select')
        .setPlaceholder(rowIndex ? 'Choose another panel to customize' : 'Choose a panel to customize')
        .addOptions([]));
    }
    rows[rowIndex].components[0].addOptions({
      label: entry[1].label,
      value: entry[0],
      description: entry[1].title.slice(0, 100),
    });
    return rows;
  }, []);
}

function baseEditorButtons(draft) {
  if (draft.panel_key === 'ticket_citation') {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:panel_editor:text:${draft.draft_id}`).setLabel('Edit Title, Description & Footer').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`).setLabel(draft.data.headerImageUrl ? 'Replace / Remove Image' : 'Add Image').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:position:${draft.draft_id}`).setLabel(`Image: ${draft.data.headerImagePosition === 'bottom' ? 'Bottom' : 'Top'}`).setStyle(ButtonStyle.Secondary),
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
        new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`).setLabel(draft.data.headerImageUrl ? 'Replace / Remove Image' : 'Add Image').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:position:${draft.draft_id}`).setLabel(`Image: ${draft.data.headerImagePosition === 'bottom' ? 'Bottom' : 'Top'}`).setStyle(ButtonStyle.Secondary),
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
        new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`).setLabel('Replace / Remove Image').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:position:${draft.draft_id}`).setLabel(`Image: ${draft.data.headerImagePosition === 'bottom' ? 'Bottom' : 'Top'}`).setStyle(ButtonStyle.Secondary),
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
      new ButtonBuilder().setCustomId(`gv:panel_editor:color:${draft.draft_id}`).setLabel('Edit HEX Color').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`)
        .setLabel(draft.panel_key === 'business_listing'
          ? 'Edit Business Images'
          : (draft.data.headerImageUrl ? 'Replace / Remove Image' : 'Add Header Image'))
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:position:${draft.draft_id}`).setLabel(`Image: ${draft.data.headerImagePosition === 'bottom' ? 'Bottom' : 'Top'}`).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`gv:panel_editor:sections:${draft.draft_id}`).setLabel('Edit Sections').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:panel_editor:save:${draft.draft_id}`).setLabel('Save & Update Panel').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:panel_editor:cancel:${draft.draft_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
    ),
  ];
}

function panelLayoutMenu(draft) {
  const data = draft.data;
  const ratingLabel = [
    reviewablePanelKeys.has(draft.panel_key)
      ? `Rating: ${data.reviewStyle === 'bar' ? 'framed meter' : 'classic stars'}`
      : '',
    draft.panel_key === 'social_update'
      ? `YouTube LIVE: ${data.liveRatingStyle === 'regular' ? 'regular' : 'green meter'}`
      : '',
    ['business_listing', 'business_open'].includes(draft.panel_key)
      ? `Business ratings: ${data.businessRatingStyle === 'dropdown' ? 'dropdown' : 'star buttons'}`
      : '',
  ].filter(Boolean).join(' • ');
  const imageDividerLabel = ['business_hub', 'business_listing'].includes(draft.panel_key)
    ? 'Image'
    : 'Image divider';
  const options = [
    { label: 'Show divider after title', value: 'title_divider_on' },
    { label: 'Hide divider after title', value: 'title_divider_off' },
    { label: 'Show divider after image', value: 'image_divider_on' },
    { label: 'Hide divider after image', value: 'image_divider_off' },
    { label: 'Show divider before buttons', value: 'button_divider_on' },
    { label: 'Hide divider before buttons', value: 'button_divider_off' },
  ];
  if (['business_hub', 'business_listing', 'business_open'].includes(draft.panel_key)) {
    options.push({ label: 'Business buttons: inside panel', value: 'business_buttons_inside' });
  }
  if (reviewablePanelKeys.has(draft.panel_key)) {
    options.push(
      { label: 'Rating design: Classic Stars', value: 'review_style_stars' },
      { label: 'Rating design: Framed Meter', value: 'review_style_bar' },
    );
  }
  if (['business_listing', 'business_open'].includes(draft.panel_key)) {
    options.push(
      { label: 'Business ratings: Five star buttons', value: 'business_rating_buttons' },
      { label: 'Business ratings: Dropdown', value: 'business_rating_dropdown' },
    );
  }
  if (draft.panel_key === 'social_update') {
    options.push(
      { label: 'YouTube LIVE rating: Green goal meter', value: 'youtube_live_rating_green' },
      { label: 'YouTube LIVE rating: Regular post meter', value: 'youtube_live_rating_regular' },
    );
  }
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`gv:panel_editor:layout:${draft.draft_id}`)
    .setPlaceholder(`Dividers: ${imageDividerLabel} ${data.imageDividerEnabled ? 'on' : 'off'}${['business_hub', 'business_listing'].includes(draft.panel_key)
      ? ` • Buttons ${data.buttonPosition === 'outside' ? 'outside' : 'inside'}`
      : ''}${ratingLabel}`)
    .addOptions(options));
}

function editorButtons(draft) {
  const controls = baseEditorButtons(draft);
  const extraButtons = [];
  if (reactionGatePanelKeys.has(draft.panel_key)) {
    extraButtons.push(new ButtonBuilder()
      .setCustomId(`gv:panel_editor:reaction_gate:${draft.draft_id}`)
      .setLabel('Edit Reaction Gate')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Secondary));
  }
  if (['social_update', 'social_update_tiktok', 'social_update_twitch'].includes(draft.panel_key)) {
    extraButtons.push(new ButtonBuilder()
      .setCustomId(`gv:panel_editor:social_like:${draft.draft_id}`)
      .setLabel('Edit Like Button & Reward')
      .setEmoji('❤️')
      .setStyle(ButtonStyle.Secondary));
  }
  if (reactionGatePanelKeys.has(draft.panel_key)) {
    extraButtons.push(new ButtonBuilder()
      .setCustomId(`gv:panel_editor:role_gate:${draft.draft_id}`)
      .setLabel('Role Gate')
      .setEmoji('🛡️')
      .setStyle(ButtonStyle.Secondary));
  }
  if (reviewablePanelKeys.has(draft.panel_key)) {
    extraButtons.push(new ButtonBuilder()
      .setCustomId(`gv:panel_editor:review:${draft.draft_id}`)
      .setLabel('Review Rating')
      .setEmoji('⭐')
      .setStyle(ButtonStyle.Secondary));
  }
  for (const button of extraButtons) {
    const row = controls.findLast((component) => component.components?.length < 5);
    if (row) row.addComponents(button);
    else controls.push(new ActionRowBuilder().addComponents(button));
  }
  return controls;
}

function panelReviewModal(db, draft) {
  const settings = getPanelReviewSettings(db, config.SERVER_ID, draft.panel_key);
  const fields = [
    ['enabled', 'Enable review button (yes/no)', 3, settings.enabled ? 'yes' : 'no'],
    ['button-label', 'Review button label', 80, settings.buttonLabel],
    ['button-emoji', 'Review button emoji', 100, settings.buttonEmoji],
    ['rating-emojis', 'Filled and empty symbols, separated by |', 201, `${settings.filledEmoji}|${settings.emptyEmoji}`],
    ['success-emoji', 'Completed rating emoji', 100, settings.successEmoji],
  ];
  return new ModalBuilder()
    .setCustomId(`gv:panel_editor:modal:review:${draft.draft_id}`)
    .setTitle('Panel Review Rating')
    .addComponents(fields.map(([id, label, maxLength, value]) => new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(maxLength)
        .setValue(String(value)),
    )));
}

function reactionGateModal(db, draft) {
  const existing = db.prepare(`
    SELECT * FROM panel_reaction_gate_actions
    WHERE guild_id = ? AND panel_key = ?
  `).get(config.SERVER_ID, draft.panel_key);
  const fields = [
    ['message-link', 'Same-server Discord message link', 512, existing?.message_link ?? ''],
    ['reaction', 'Exact required emoji', 100, existing?.required_emoji ?? ''],
    ['panel-id', 'Destination Custom Panel ID', 32, existing?.destination_panel_id ?? ''],
    ['button-label', 'Gate button label', 80, existing?.button_label ?? 'View Panel'],
    ['button-emoji', 'Gate button emoji (optional)', 100, existing?.button_emoji ?? '🔒'],
  ];
  return new ModalBuilder()
    .setCustomId(`gv:panel_editor:modal:reaction_gate:${draft.draft_id}`)
    .setTitle('Reaction Gate Button')
    .addComponents(fields.map(([id, label, maxLength, value]) => {
      const input = new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(maxLength)
        .setPlaceholder(id === 'message-link'
          ? 'https://discord.com/channels/server/channel/message'
          : id === 'reaction' ? '✅ or <:rules:12345678901234567>' : '');
      if (value) input.setValue(String(value));
      return new ActionRowBuilder().addComponents(input);
    }));
}

function roleGateModal(db, draft) {
  const existing = db.prepare(`
    SELECT * FROM panel_role_gate_actions
    WHERE guild_id = ? AND panel_key = ?
  `).get(config.SERVER_ID, draft.panel_key);
  const fields = [
    ['role-id', 'Required role ID', 20, existing?.role_id ?? ''],
    ['action', 'Protected action', 512, existing?.action_token ?? ''],
    ['button-label', 'Role-gate button label', 80, existing?.button_label ?? 'Role-Only Action'],
    ['button-emoji', 'Role-gate button emoji', 100, existing?.button_emoji ?? '🛡️'],
  ];
  return new ModalBuilder()
    .setCustomId(`gv:panel_editor:modal:role_gate:${draft.draft_id}`)
    .setTitle('Role-Gated Panel Action')
    .addComponents(fields.map(([id, label, maxLength, value]) => {
      const input = new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setRequired(id !== 'button-emoji')
        .setMaxLength(maxLength)
        .setValue(String(value))
        .setPlaceholder(id === 'action'
          ? 'link:https://example.com, role:<role-id>, reward:500, or reply-panel:<panel-id>'
          : id === 'role-id' ? 'Paste the required role ID' : '');
      return new ActionRowBuilder().addComponents(input);
    }));
}

function socialLikeModal(db, draft) {
  const platform = ['social_update', 'video_report'].includes(draft.panel_key)
    ? 'youtube'
    : draft.panel_key === 'social_update_tiktok' ? 'tiktok' : 'twitch';
  const platformName = platform === 'youtube' ? 'YouTube' : platform === 'tiktok' ? 'TikTok' : 'Twitch';
  const reward = getSocialLikeReward(db);
  const reply = getSocialLikeReply(db, platform, reward);
  const button = getSocialLikeButtonSettings(db, platform);
  const buttonLabelInput = new TextInputBuilder()
    .setCustomId('button-label')
    .setLabel('Optional button label (blank = emoji only)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(80)
    .setPlaceholder('Leave blank to show only the emoji');
  if (button.label) buttonLabelInput.setValue(button.label);
  return new ModalBuilder()
    .setCustomId(`gv:panel_editor:modal:social_like:${draft.draft_id}`)
    .setTitle(`${platformName} Like Button & Reward`)
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reward')
          .setLabel('Reward per like ($)')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10)
          .setValue(String(reward)),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('button-emoji')
          .setLabel('Like button emoji')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(100)
          .setValue(button.emoji),
      ),
      new ActionRowBuilder().addComponents(
        buttonLabelInput,
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('reply')
          .setLabel('Custom thank-you reply')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(500)
          .setValue(reply),
      ),
    );
}

function normalizeEditorV2Payload(interaction, draft, payload) {
  const messageFlags = interaction.message?.flags;
  const messageFlagBits = Number(messageFlags?.bitfield ?? messageFlags ?? 0);
  const originalIsV2 = interaction.message?.flags?.has?.(MessageFlags.IsComponentsV2)
    || Boolean(messageFlagBits & MessageFlags.IsComponentsV2)
    || interaction.message?.components?.some((component) => (
      Number(component?.data?.type ?? component?.type) === 17
    ))
    || Boolean(payload?.flags & MessageFlags.IsComponentsV2);
  if (!originalIsV2) return payload;
  if (payload?.embeds?.length) {
    const buttonRows = payload.components?.filter((component) => component.data?.type === 1).length ?? 0;
    const position = draft?.data?.buttonPosition === 'outside' && buttonRows <= 4 ? 'outside' : 'inside';
    payload = convertEmbedPayload(payload, position, draft?.data ?? {});
  }
  const status = payload?.content;
  delete payload.content;
  delete payload.embeds;
  payload.flags = (payload.flags ?? 0) | MessageFlags.IsComponentsV2;
  if (status) {
    const container = payload.components?.find((component) =>
      component?.data?.type === 17 || component?.constructor?.name === 'ContainerBuilder');
    if (container) {
      container.components.unshift(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
        new TextDisplayBuilder().setContent(String(status).slice(0, 3500)),
      );
    } else {
      payload.components = [
        new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info)
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(String(status).slice(0, 3500))),
        ...(payload.components ?? []),
      ];
    }
  }
  return payload;
}

function editorMessageIsV2(interaction) {
  const messageFlags = interaction.message?.flags;
  const messageFlagBits = Number(messageFlags?.bitfield ?? messageFlags ?? 0);
  return Boolean(messageFlags?.has?.(MessageFlags.IsComponentsV2))
    || Boolean(messageFlagBits & MessageFlags.IsComponentsV2)
    || Boolean(interaction.message?.components?.some((component) => (
      Number(component?.data?.type ?? component?.type) === 17
    )));
}

async function clearLegacyEditorBeforeV2(interaction, payload) {
  if (editorMessageIsV2(interaction) || !(payload?.flags & MessageFlags.IsComponentsV2)) return;
  if (!interaction.deferred && !interaction.replied && typeof interaction.deferUpdate === 'function') {
    await interaction.deferUpdate();
    interaction.deferred = true;
  }
  if (typeof interaction.editReply === 'function') {
    await interaction.editReply({ content: 'Updating editor...', embeds: [], components: [] });
  }
}

async function editEditorReply(interaction, draft, payload) {
  await clearLegacyEditorBeforeV2(interaction, payload);
  return interaction.editReply(normalizeEditorV2Payload(interaction, draft, payload));
}

async function updateEditorMessage(interaction, draft, payload) {
  if (!editorMessageIsV2(interaction) && payload?.flags & MessageFlags.IsComponentsV2) {
    return editEditorReply(interaction, draft, payload);
  }
  const normalized = normalizeEditorV2Payload(interaction, draft, payload);
  return interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(normalized)
    : interaction.update(normalized);
}

async function panelEditorSelectNotice(interaction, content) {
  const payload = { content, embeds: [], components: [] };
  if (interaction.deferred && typeof interaction.editReply === 'function') {
    return editEditorReply(interaction, null, payload);
  }
  if (interaction.replied && typeof interaction.followUp === 'function') {
    return interaction.followUp({ content, ephemeral: true });
  }
  return interaction.reply({ content, ephemeral: true });
}

function businessEditorPreview(db, draft) {
  const data = draft.data;
  const selectedBusiness = data.currentBusinessId
    ? db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
      .get(data.currentBusinessId, config.SERVER_ID)
    : null;
  const panelSettings = {
    ...data,
    footer: data.footerText,
  };
  let payload;
  if (draft.panel_key === 'business_hub') {
    payload = require('./businesses').hubPayload(db, { preview: true, settingsOverride: panelSettings });
  } else if (draft.panel_key === 'business_open') {
    payload = require('./businesses').businessOpenPayload(db, selectedBusiness, 'Example RP Session', {
      preview: true,
      includeVariableGuide: true,
      settingsOverride: panelSettings,
    });
  } else {
    payload = require('./businesses').businessPublicPayload(db, data.currentBusinessId, {
      preview: true,
      includeVariableGuide: true,
      includeActions: false,
      variables: { guild_id: config.SERVER_ID },
      settingsOverride: panelSettings,
    });
  }
  if (!payload) {
    payload = {
      flags: MessageFlags.IsComponentsV2,
      components: [new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `## ${panelDefinitions[draft.panel_key].label} Preview\nCreate a business first to preview live business-specific variables and actions.`,
        ))],
    };
  }
  const businessListing = draft.panel_key === 'business_listing';
  const businessOpen = draft.panel_key === 'business_open';
  const businessPanel = businessListing || businessOpen;
  const editButtons = [
    new ButtonBuilder().setCustomId(`gv:panel_editor:text:${draft.draft_id}`).setLabel('Edit Text & Variables').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`gv:panel_editor:color:${draft.draft_id}`).setLabel('Edit HEX Color').setStyle(ButtonStyle.Secondary),
  ];
  if (draft.panel_key === 'business_hub') {
    editButtons.push(new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`)
      .setLabel(data.headerImageUrl ? 'Replace / Remove Header Image' : 'Add Header Image')
      .setStyle(ButtonStyle.Secondary));
    editButtons.push(new ButtonBuilder().setCustomId(`gv:panel_editor:hub_buttons:${draft.draft_id}`)
      .setLabel('Edit Hub Buttons & Presets').setStyle(ButtonStyle.Secondary));
  } else if (businessPanel) {
    editButtons.push(new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`)
      .setLabel(businessListing ? 'Edit Business Images' : (data.headerImageUrl ? 'Replace / Remove Header Image' : 'Add Header Image'))
      .setStyle(ButtonStyle.Secondary));
    if (businessListing) {
      editButtons.push(new ButtonBuilder().setCustomId(`gv:panel_editor:position:${draft.draft_id}`)
        .setLabel(`Banner: ${draft.data.headerImagePosition === 'bottom' ? 'Bottom' : 'Top'}`)
        .setStyle(ButtonStyle.Secondary));
    }
  }
  if (businessListing) {
    if (selectedBusiness) {
      editButtons.push(
        new ButtonBuilder().setCustomId(`gv:panel_editor:bf:${draft.draft_id}:${selectedBusiness.business_id}:${selectedBusiness.revision}`)
          .setLabel('Fields & Buttons').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:br:${draft.draft_id}:${selectedBusiness.business_id}:${selectedBusiness.revision}`)
          .setLabel('Employee Role ID').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:j:${draft.draft_id}:${selectedBusiness.business_id}:${selectedBusiness.revision}`)
          .setLabel('Job Required Roles').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:ep:${draft.draft_id}:${selectedBusiness.business_id}:${selectedBusiness.revision}`)
          .setLabel('Employee Panel').setEmoji('👷').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`gv:panel_editor:pl:${draft.draft_id}:${selectedBusiness.business_id}:${selectedBusiness.revision}`)
          .setLabel(selectedBusiness.public_thread_id ? 'Publish / Update Listing' : 'Publish Listing')
          .setEmoji('📣').setStyle(ButtonStyle.Success),
      );
    }
  }
  editButtons.push(
    new ButtonBuilder().setCustomId(`gv:panel_editor:reset:${draft.draft_id}`)
      .setLabel('Reset Draft').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gv:panel_editor:business_support:${draft.draft_id}`)
      .setLabel('Contact Admin').setEmoji('🎫').setStyle(ButtonStyle.Secondary),
  );
  editButtons.push(
    new ButtonBuilder().setCustomId(`gv:panel_editor:save:${draft.draft_id}`)
      .setLabel(businessListing ? 'Save & Update Listings' : businessOpen ? 'Save Open Panel' : 'Save & Update Hub').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`gv:panel_editor:cancel:${draft.draft_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
  );
  const controls = [];
  for (let index = 0; index < editButtons.length; index += 5) {
    controls.push(new ActionRowBuilder().addComponents(editButtons.slice(index, index + 5)));
  }
  controls.push(panelLayoutMenu(draft));
  const channelTypes = businessListing
    ? [ChannelType.GuildForum]
    : [ChannelType.GuildText, ChannelType.GuildAnnouncement];
  controls.push(new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
    .setCustomId(`gv:panel_editor:channel:${draft.draft_id}`)
    .setPlaceholder(businessListing ? 'Choose the business listing forum'
      : businessOpen ? 'Choose the open announcement channel' : 'Choose the Business Hub text channel')
    .setChannelTypes(...channelTypes)
    .setMinValues(1)
    .setMaxValues(1)));
  if (businessPanel) {
    const businesses = db.prepare(`
      SELECT business_id, name, industry FROM businesses
      WHERE guild_id = ? ORDER BY name
    `).all(config.SERVER_ID);
    if (businesses.length) {
      const pageSize = 23;
      const pageCount = Math.ceil(businesses.length / pageSize);
      const page = Math.min(Math.max(0, Number(data.businessPage) || 0), pageCount - 1);
      data.businessPage = page;
      const pageOptions = businesses.slice(page * pageSize, (page + 1) * pageSize)
        .map((business) => ({
          label: business.name.slice(0, 100),
          value: business.business_id,
          description: business.industry?.slice(0, 100) || 'Business listing',
          default: business.business_id === data.currentBusinessId,
        }));
      if (page > 0) pageOptions.push({ label: 'Previous businesses', value: '__page_prev__' });
      if (page + 1 < pageCount) pageOptions.push({ label: 'More businesses', value: '__page_next__' });
      controls.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`gv:panel_editor:business:${draft.draft_id}`)
        .setPlaceholder(`Select business to preview/edit (${page + 1}/${pageCount})`)
        .addOptions(pageOptions)));
    }
  }
  return {
    flags: payload.flags ?? MessageFlags.IsComponentsV2,
    components: [...payload.components, ...controls],
  };
}

function editorPreview(draft, db) {
  const data = draft.data;
  if (['business_hub', 'business_listing', 'business_open'].includes(draft.panel_key)) {
    return businessEditorPreview(db, draft);
  }
  if (draft.panel_key === 'session_quick_start') {
    const color = data.color;
    const operations = require('./operations');
    const previewTime = new Date().toISOString();
    const variables = operations.sessionVariableValues(12, previewTime, previewTime);
    const templates = [data.name, data.description, data.footer];
    const placedVariables = operations.sessionTemplateVariables(...templates);
    const title = operations.renderSessionTemplate(operations.sessionQuickStartTitle(data.name), variables);
    const description = operations.renderSessionTemplate(data.description, variables);
    const footer = operations.sessionFooterText(data.footer, 12, previewTime, previewTime, placedVariables);
    const embed = makeEmbed(color, title ? `Preview • ${title}` : 'Preview • No title', description || ' ')
      .setFooter({ text: footer });
    if (data.imageUrl && isHttpsUrl(data.imageUrl)) embed.setImage(data.imageUrl);
    embed.addFields(
      {
        name: 'Check-in & reward button',
        value: `${data.checkinButtonLabel || 'Check in'}${data.rewardAmount ? ` and claim $${data.rewardAmount.toLocaleString('en-US')}` : ' (reward disabled)'}\nReaction required: ${data.requireReaction ? `${data.requiredReactionEmoji} on configured message` : 'Off'}`,
        inline: true,
      },
      {
        name: 'Review rating',
        value: `${data.reviewEnabled ? 'Enabled' : 'Disabled'} • ${data.reviewStyle === 'bar' ? 'Framed Meter' : 'Classic Stars'}`,
        inline: true,
      },
      { name: 'Game link', value: data.buttonUrl ? `${data.buttonUrlEmoji} ${data.buttonUrlLabel}\n${data.buttonUrl}` : 'Disabled', inline: true },
      {
        name: 'Custom actions',
        value: data.extraButtons?.length
          ? data.extraButtons.map((button) => `${button.emoji ?? ''} **${button.label}** → \`${button.action_value ?? button.target ?? button.type}\``).join('\n').slice(0, 1000)
          : 'None configured. Add economy, form, panel, check-in counter, support ticket, reply, DM, reward, or link actions.',
        inline: false,
      },
      {
        name: 'Panel layout',
        value: [
          `Image: ${data.imageUrl ? `${data.headerImagePosition}${data.headerImageAltText ? ' (alt text set)' : ''}` : 'none'}`,
          `Divider after title: ${data.titleDividerEnabled ? 'On' : 'Off'}`,
          `Divider after image: ${data.imageDividerEnabled ? 'On' : 'Off'}`,
          `Divider before buttons: ${data.buttonDividerEnabled ? 'On' : 'Off'}`,
          `Buttons: ${data.buttonPosition === 'inside' ? 'inside panel' : 'outside panel'}`,
        ].join('\n'),
        inline: false,
      },
      {
        name: 'Template variables',
        value: 'Move these anywhere in title, description, or footer: {{checkin_count}}, {{last_checkin}}, {{sent_at}}, {{host}}, {{time_started}}, {{active_staff_checkins}}. Active staff check-ins is the current number of staff checked into Staff Center (0 if none). Variables placed outside the footer are removed from their default footer line.',
      },
    );
    return {
      embeds: [embed],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`gv:panel_editor:session_content:${draft.draft_id}`).setLabel('Edit Announcement').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`gv:panel_editor:image:${draft.draft_id}`).setLabel(data.imageUrl ? 'Edit Image & Alt Text' : 'Add Panel Image').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`gv:panel_editor:session_reward:${draft.draft_id}`).setLabel('Edit Join Reward').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`gv:panel_editor:review:${draft.draft_id}`).setLabel('Review Rating').setEmoji('⭐').setStyle(ButtonStyle.Secondary),
        ),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`gv:panel_editor:session_link:${draft.draft_id}`).setLabel('Edit Game Link').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`gv:panel_editor:session_actions:${draft.draft_id}`).setLabel('Edit Custom Actions').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`gv:panel_editor:position:${draft.draft_id}`).setLabel(`Image: ${data.headerImagePosition === 'bottom' ? 'Bottom' : 'Top'}`).setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(`gv:panel_editor:save:${draft.draft_id}`).setLabel('Save Panel Layout').setEmoji('✅').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`gv:panel_editor:cancel:${draft.draft_id}`).setLabel('Close').setStyle(ButtonStyle.Danger),
        ),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`gv:panel_editor:session_guide:${draft.draft_id}`).setLabel('Action Guide').setEmoji('📖').setStyle(ButtonStyle.Secondary),
        ),
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
          .setCustomId(`gv:panel_editor:button_position:${draft.draft_id}`)
          .setPlaceholder(`Buttons: ${data.buttonPosition === 'inside' ? 'inside panel' : 'outside panel'}`)
          .addOptions([
            { label: 'Inside the panel', value: 'inside', default: data.buttonPosition === 'inside' },
            { label: 'Outside the panel', value: 'outside', default: data.buttonPosition === 'outside' },
          ])),
        panelLayoutMenu(draft),
      ],
    };
  }
  const color = parseHex(data.colorHex);
  const isSocialPanel = ['social_update', 'video_report', 'social_update_tiktok', 'social_update_twitch']
    .includes(data.panelKey);
  const socialPlatform = data.panelKey === 'social_update_twitch' ? 'Twitch'
    : data.panelKey === 'social_update_tiktok' ? 'TikTok' : 'YouTube';
  const liveSocialPreview = data.panelKey === 'social_update_twitch';
  const previewVariables = {
    ticket_id: '1234',
    status: draft.panel_key === 'insurance_notice' ? 'PAYMENT DUE' : 'OPEN',
    member: '@Example Driver',
    member_id: '123456789012345678',
    amount: '250 Dollars',
    paid_until: 'January 3, 2027 12:00 AM',
    member_count: '123',
    required_role: 'Required Role',
    required_role_id: '123456789012345678',
    action_name: 'link:https://example.com',
    content_title: isSocialPanel && !liveSocialPreview ? 'Example new video' : 'Example livestream',
    channel_name: 'GV GR Creator',
    author_name: 'GV GR Creator',
    author_avatar: 'https://cdn.discordapp.com/embed/avatars/0.png',
    thumbnail_url: 'https://placehold.co/1200x675/1F1F1F/FFFFFF.png?text=Stream+Preview',
    viewer_count: '1,234',
    like_count: '456',
    follower_count: '7,890',
    subscriber_count: '7,890',
    platform: isSocialPanel ? socialPlatform : 'YouTube',
    content_url: socialPlatform === 'Twitch'
      ? 'https://www.twitch.tv/gvgr'
      : 'https://www.youtube.com/watch?v=preview',
    content_type: isSocialPanel && !liveSocialPreview ? 'NEW VIDEO' : 'LIVE',
    game_name: 'Greenville',
    social_status: liveSocialPreview ? `GV GR is now live on ${socialPlatform}` : 'GV GR New Video',
    twitch_status: liveSocialPreview
      ? `is now live on ${socialPlatform}!`
      : `posted a new video on ${socialPlatform}!`,
    published_at: 'Just now',
    social_like_count: '12',
    social_like_progress: draft.panel_key === 'video_report' ? '' : liveSocialPreview
      ? '💜 💜💜♡♡♡ ✦ 2 likes'
      : '▰▰▰▰▰▰▰▰▰▰ 12 likes',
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
    prize: 'Example Prize',
    winner_count: '1',
    entries: '12',
    ends_at: 'in 1 hour',
    role_id: 'None',
    reward_type: 'text',
    reward_role: 'None',
    reward_amount: 'None',
    checkin_count: '12',
    last_checkin: 'Not yet',
    sent_at: 'When published',
    host: '<@123456789012345678>',
    time_started: '<t:1766510000:f>',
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
  const footerText = interpolatePanelText(data.footerText, previewVariables);
  if (footerText) embed.setFooter({ text: footerText });
  if (data.fields?.length) embed.addFields(...data.fields.slice(0, 10).map((field) => ({
    name: interpolatePanelText(field.name, previewVariables),
    value: interpolatePanelText(field.value, previewVariables),
    inline: Boolean(field.inline),
  })));
  if (data.buttonLabels?.length && draft.panel_key !== 'welcome') embed.addFields({ name: 'Button labels', value: data.buttonLabels.map((button, index) => `${index + 1}. ${button.label || '(unchanged)'}`).join('\n').slice(0, 1000) });
  const templateVariables = panelTemplateVariableGuide[draft.panel_key] ?? [];
  if (['social_update', 'video_report', 'social_update_tiktok', 'social_update_twitch'].includes(draft.panel_key)) {
    const socialVariableGroups = [
      templateVariables.slice(0, 9),
      templateVariables.slice(9),
    ].filter((group) => group.length);
    embed.addFields(
      { name: 'Common template variables', value: commonPanelVariables.join('\n').slice(0, 1024) },
      ...socialVariableGroups.map((group, index) => ({
        name: `Social update variables (${index + 1}/${socialVariableGroups.length})`,
        value: group.join('\n'),
      })),
    );
  } else {
    embed.addFields({
      name: 'Supported template variables',
      value: [...commonPanelVariables, ...templateVariables].join('\n').slice(0, 1024),
    });
  }
  embed.addFields({
    name: 'Image layout',
    value: [
      `Divider after title: ${data.titleDividerEnabled ? 'On' : 'Off'}`,
      `Image: ${data.headerImageUrl ? `${data.headerImagePosition === 'bottom' ? 'bottom' : 'top'}${data.headerImageAltText ? ' (alt text set)' : ''}` : 'none'}`,
      `Divider after image: ${data.imageDividerEnabled ? 'On' : 'Off'}`,
      `Divider before buttons: ${data.buttonDividerEnabled ? 'On' : 'Off'}`,
      ...(draft.panel_key === 'social_update'
        ? [`YouTube LIVE rating: ${data.liveRatingStyle === 'regular' ? 'Regular post meter' : 'Green goal meter'}`]
        : []),
    ].join('\n'),
  });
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
  controls.push(panelLayoutMenu(draft));
  return {
    embeds,
    components: [
      ...controls,
      new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId(`gv:panel_editor:channel:${draft.draft_id}`)
        .setPlaceholder('Choose where to publish this panel')
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)
        .setMinValues(1)
        .setMaxValues(1)),
    ],
  };
}

function textModal(draft) {
  const data = draft.data;
  if (['business_hub', 'business_listing', 'business_open'].includes(draft.panel_key)) {
    const rows = [
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Panel title (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256).setValue(data.title)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Panel description').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000).setValue(data.description)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Footer text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(2048).setValue(data.footerText)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('author').setLabel('Author text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256).setValue(data.authorText)),
    ];
    if (['business_listing', 'business_open'].includes(draft.panel_key)) {
      rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('business_info').setLabel('Business information fields')
        .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000)
        .setValue(data.businessInfoTemplate)
        .setPlaceholder('Owner: {{business_owner}} | Variables: name, industry, location, status, employees, jobs, rating')));
    }
    return new ModalBuilder().setCustomId(`gv:panel_editor:modal:text:${draft.draft_id}`).setTitle(`Edit ${panelDefinitions[draft.panel_key].label}`)
      .addComponents(...rows);
  }
  if (draft.panel_key === 'welcome') {
    return new ModalBuilder().setCustomId(`gv:panel_editor:modal:text:${draft.draft_id}`).setTitle('Edit Welcome Panel Text')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('title').setLabel('Panel title').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(256).setValue(data.title)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Panel description').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000).setValue(data.description)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('footer').setLabel('Footer text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(2048).setValue(data.footerText)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('author').setLabel('Author text (blank removes it)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256).setValue(data.authorText)),
      );
  }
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
    giveaway: 'Tokens: {{prize}}, {{winner_count}}, {{winner}}, {{winners}}, {{entries}}, {{ends_at}}, {{status}}, {{role_id}}, {{reward_type}}, {{reward_role}}, {{reward_amount}}',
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

function sessionContentModal(draft) {
  const data = draft.data;
  const name = new TextInputBuilder().setCustomId('name').setLabel('Default session title (blank removes it)')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100)
    .setPlaceholder('Leave blank to remove the title.');
  if (data.name) name.setValue(data.name);
  const description = new TextInputBuilder().setCustomId('description').setLabel('Default description (blank clears it)')
    .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000);
  if (data.description) description.setValue(data.description);
  const image = new TextInputBuilder().setCustomId('image').setLabel('HTTPS image URL (blank removes it)')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500);
  if (data.imageUrl) image.setValue(data.imageUrl);
  const footer = new TextInputBuilder().setCustomId('footer').setLabel('Footer (blank clears it)')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(200);
  if (data.footer) footer.setValue(data.footer);
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:session_content:${draft.draft_id}`).setTitle('Quick Start Announcement')
    .addComponents(
      new ActionRowBuilder().addComponents(name),
      new ActionRowBuilder().addComponents(description),
      new ActionRowBuilder().addComponents(image),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('color').setLabel('HEX color (#RRGGBB)')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setValue(data.colorHex)),
      new ActionRowBuilder().addComponents(footer),
    );
}

function sessionJoinModal(draft) {
  const reward = new TextInputBuilder().setCustomId('reward')
    .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(10).setValue(String(draft.data.rewardAmount));
  const buttonLabel = new TextInputBuilder().setCustomId('button-label')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(80)
    .setValue(draft.data.checkinButtonLabel || 'Check in');
  const requireReaction = new CheckboxGroupBuilder()
    .setCustomId('require-reaction')
    .setOptions([{
      label: 'Require a reaction before check-in and reward',
      value: 'required',
      default: Boolean(draft.data.requireReaction),
    }])
    .setMinValues(0)
    .setMaxValues(1)
    .setRequired(false);
  const messageLink = new TextInputBuilder().setCustomId('reaction-message-link')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(512)
    .setPlaceholder('https://discord.com/channels/server/channel/message');
  if (draft.data.reactionMessageLink) messageLink.setValue(draft.data.reactionMessageLink);
  const reactionEmoji = new TextInputBuilder().setCustomId('reaction-emoji')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100)
    .setPlaceholder('✅ or <a:rules:12345678901234567>');
  if (draft.data.requiredReactionEmoji) reactionEmoji.setValue(draft.data.requiredReactionEmoji);
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:session_reward:${draft.draft_id}`).setTitle('Quick Start Join Reward')
    .addLabelComponents(
      new LabelBuilder().setLabel('Join reward (0 disables)').setTextInputComponent(reward),
      new LabelBuilder().setLabel('Check-in button label').setTextInputComponent(buttonLabel),
      new LabelBuilder()
        .setLabel('Reaction requirement')
        .setDescription('Checks the reaction before check-in or payout. The button never opens another panel.')
        .setCheckboxGroupComponent(requireReaction),
      new LabelBuilder().setLabel('Required Discord message link').setTextInputComponent(messageLink),
      new LabelBuilder().setLabel('Required reaction emoji').setTextInputComponent(reactionEmoji),
    );
}

function sessionLinkModal(draft) {
  const data = draft.data;
  const url = new TextInputBuilder().setCustomId('url').setLabel('HTTPS link URL (blank removes button)')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(512);
  if (data.buttonUrl) url.setValue(data.buttonUrl);
  const emoji = new TextInputBuilder().setCustomId('emoji').setLabel('Link button emoji (blank removes it)')
    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100);
  if (data.buttonUrlEmoji) emoji.setValue(data.buttonUrlEmoji);
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:session_link:${draft.draft_id}`).setTitle('Quick Start Link Button')
    .addComponents(
      new ActionRowBuilder().addComponents(url),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('label').setLabel('Link button label')
        .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(80).setValue(data.buttonUrlLabel)),
      new ActionRowBuilder().addComponents(emoji),
    );
}

function colorModal(draft) {
  return new ModalBuilder().setCustomId(`gv:panel_editor:modal:color:${draft.draft_id}`).setTitle('Preview Panel HEX Color')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('color').setLabel('Six-digit HEX color (#RRGGBB)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(7).setValue(draft.data.colorHex).setPlaceholder('Example: #21A67A.')));
}

function imageModal(draft, db) {
  if (draft.panel_key === 'session_quick_start') {
    return new ModalBuilder().setCustomId(`gv:panel_editor:modal:image:${draft.draft_id}`).setTitle('Quick Start Session Images')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('image').setLabel('Active session HTTPS image URL')
          .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(512).setValue(draft.data.imageUrl ?? '').setPlaceholder('https://example.com/session-active.png')),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('alt').setLabel('Active session image alt text')
          .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(1000).setValue(draft.data.headerImageAltText ?? '')),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ended-image').setLabel('Session-ended HTTPS image URL')
          .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(512).setValue(draft.data.endedImageUrl ?? '').setPlaceholder('https://example.com/session-ended.png')),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ended-alt').setLabel('Session-ended image alt text')
          .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(1000).setValue(draft.data.endedImageAltText ?? '')),
      );
  }
  if (draft.panel_key === 'business_listing') {
    const businessId = draft.data.currentBusinessId;
    const business = businessId
      ? db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
        .get(businessId, config.SERVER_ID)
      : null;
    if (!business) {
      return new ModalBuilder().setCustomId(`gv:panel_editor:modal:image:${draft.draft_id}`).setTitle('Business Images')
        .addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('banner').setLabel('Header image HTTPS URL (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(1024)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('logo').setLabel('Logo HTTPS URL (required)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(1024)),
        );
    }
    return new ModalBuilder().setCustomId(`gv:panel_editor:modal:image:${draft.draft_id}`).setTitle('Edit Business Images')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('banner').setLabel('Header image HTTPS URL (optional)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(1024).setValue(business.banner_url || '').setPlaceholder('https://example.com/header.png')),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('logo').setLabel('Logo HTTPS URL (required)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(1024).setValue(business.logo_url || '').setPlaceholder('https://example.com/logo.png')),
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
    forms: ['FORMS_PANEL_CHANNEL_ID', 'FORMS_PANEL_MESSAGE_ID'],
    economy: ['ECONOMY_PANEL_MESSAGE_CHANNEL_ID', 'ECONOMY_PANEL_MESSAGE_ID'],
    economy_daily: ['ECONOMY_DAILY_PANEL_MESSAGE_CHANNEL_ID', 'ECONOMY_DAILY_PANEL_MESSAGE_ID'],
    economy_leaderboard: ['ECONOMY_LEADERBOARD_PANEL_CHANNEL_ID', 'ECONOMY_LEADERBOARD_PANEL_MESSAGE_ID'],
    townjobs: ['TOWN_JOBS_PANEL_CHANNEL_ID', 'TOWN_JOBS_PANEL_MESSAGE_ID'],
    vehicle: ['VEHICLE_REGISTRATION_CHANNEL_ID', 'vehicle_panel_message_id'],
    atsv: ['ATSV_PANEL_CHANNEL_ID', 'ATSV_PANEL_MESSAGE_ID', 'ATSV_PANEL_MESSAGE_CHANNEL_ID'],
    driver_license: ['DRIVER_LICENSE_PANEL_CHANNEL_ID', 'DRIVER_LICENSE_PANEL_MESSAGE_ID', 'DRIVER_LICENSE_PANEL_MESSAGE_CHANNEL_ID'],
    business_hub: ['BUSINESS_HUB_PANEL_CHANNEL_ID', 'BUSINESS_HUB_PANEL_MESSAGE_ID'],
    business_listing: ['BUSINESS_LISTING_FORUM_ID', 'BUSINESS_LISTING_PANEL_MESSAGE_ID'],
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

async function renderPanelPayload(db, key, client, variables = {}) {
  const settings = getPanelEditorConfig(db, key);
  if (key === 'business_hub') return require('./businesses').hubPayload(db);
  if (key === 'business_listing' || key === 'business_open') {
    const businessId = variables.business_id ?? db.prepare(`
      SELECT business_id FROM businesses WHERE guild_id = ? ORDER BY updated_at DESC LIMIT 1
    `).get(config.SERVER_ID)?.business_id;
    const business = businessId
      ? db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
        .get(businessId, config.SERVER_ID)
      : null;
    if (key === 'business_open') {
      const session = db.prepare("SELECT * FROM sessions WHERE status = 'active' ORDER BY rowid DESC LIMIT 1").get();
      return require('./businesses').businessOpenPayload(db, business,
        session?.name ?? session?.session_name ?? 'Example RP Session', { preview: !business });
    }
    return business
      ? require('./businesses').businessPublicPayload(db, businessId, {
        variables: { guild_id: config.SERVER_ID, ...variables },
      })
      : null;
  }
  let guild = client.guilds?.cache?.get(config.SERVER_ID);
  if (!guild && client.guilds?.fetch) {
    try { guild = await client.guilds.fetch(config.SERVER_ID); } catch {}
  }
  const runtimeVariables = {
    member_count: Number.isSafeInteger(guild?.memberCount)
      ? guild.memberCount.toLocaleString('en-US')
      : '',
    server_name: guild?.name ?? '',
    server_id: config.SERVER_ID,
    ...variables,
  };
  if (key === 'townjobs') return require('./townJobs').townJobsPanelPayload(db, runtimeVariables);
  if (key === 'police_dashboard') return require('./tickets').policeDashboardPayload(db, runtimeVariables);
  if (key === 'economy_leaderboard') {
    return require('./economy').economyPublicLeaderboardPayload(db, 0, runtimeVariables);
  }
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
    return economy.economyPanelPayload(settings, db, runtimeVariables);
  } else if (key === 'economy_daily') {
    const economy = require('./economy');
    const settings = economy.getEconomySettings(db);
    return economy.economyDailyPanelPayload(settings, db, runtimeVariables);
  } else if (key === 'vehicle') {
    const vehicles = require('./vehicles');
    return vehicles.vehiclePanelPayload(db, runtimeVariables);
  } else if (key === 'atsv' || key === 'driver_license') {
    const applications = require('./applications');
    const payload = applications.applicationPanelPayload(key);
    embed = payload.embed;
    components = payload.components;
  } else if (key === 'forms') {
    embed = makeEmbed(config.EMBED_COLORS.info, '📝 GV GR • FORMS', 'Player reports, vehicle registration, and RP session forms. Customize this forms information panel through the editor.');
    components = [];
  } else if (key === 'role_gate_denied') {
    embed = renderPanelEmbed(db, key, runtimeVariables);
    components = [];
  } else if (key === 'insurance_notice') {
    embed = renderPanelEmbed(db, key, runtimeVariables);
    components = [];
  } else if (['social_update', 'video_report', 'social_update_tiktok', 'social_update_twitch'].includes(key)) {
    return require('./socialUpdates').socialUpdatePreviewPayload(
      db,
      runtimeVariables,
      key === 'social_update_tiktok' ? 'tiktok' : key === 'social_update_twitch' ? 'twitch' : 'youtube',
      key === 'video_report' ? 'video_report' : null,
    );
  } else if (key === 'giveaway') {
    return require('./giveaways').giveawayPayload(db, {
      giveaway_id: '00000000-0000-4000-8000-000000000000',
      prize: 'Example Prize',
      winner_count: 1,
      role_id: null,
      ends_at: new Date(Date.now() + 60 * 60_000).toISOString(),
    }, 0);
  } else {
    return null;
  }
  const customized = applyPanelCustomization(db, key, embed, components, runtimeVariables);
  return applyPanelButtonPosition({ embeds: [customized.embed], components: customized.components }, settings.buttonPosition, settings);
}

async function handlePermanentRoleGateButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:role_gate:permanent:([a-z0-9_-]+)$/);
  if (!match) return null;
  const gate = ctx.db.prepare(`
    SELECT * FROM panel_role_gate_actions
    WHERE guild_id = ? AND panel_key = ?
  `).get(interaction.guildId, match[1]);
  if (!gate) {
    return interaction.reply({ content: 'This role-gated action is no longer configured.', ephemeral: true });
  }
  return require('./customPanels').executeRoleGateAction(
    interaction,
    ctx,
    `role_gate:${gate.role_id};${gate.action_token}`,
    `permanent:${match[1]}`,
  );
}

async function refreshExistingPanel(client, db, panelKey, data) {
  if (panelKey === 'business_hub') {
    const result = await require('./businesses').publishBusinessHub(client, db, data.publishChannelId);
    return result.ok
      ? { refreshed: true, count: 1 }
      : { refreshed: false, reason: 'publish', error: result.error };
  }
  if (panelKey === 'business_listing') {
    const result = await require('./businesses').refreshBusinessListings(client, db, config.SERVER_ID);
    if (!result.total) return { refreshed: false, reason: 'no-existing-panel' };
    const failures = result.results.filter((entry) => !entry.ok);
    return {
      refreshed: result.failed < result.total,
      count: result.updated + result.published,
      failed: result.failed,
      reason: result.failed === result.total ? 'publish' : null,
      error: failures.map((entry) => entry.error).filter(Boolean).join('; '),
    };
  }
  if (panelKey === 'business_open') return { refreshed: false, reason: 'no-existing-panel' };
  if (panelKey === 'session_quick_start') {
    const sessions = db.prepare(`
      SELECT id, channel_id, message_id, panel_config_json, checkin_count,
        last_checkin_at, started_at
      FROM sessions
      WHERE status = 'active' AND panel_config_json IS NOT NULL
    `).all();
    let refreshed = 0;
    let failed = 0;
    for (const session of sessions) {
      try {
        const channel = await client.channels.fetch(session.channel_id);
        if (!channel?.isTextBased() || !channel.messages?.fetch || !session.message_id) {
          failed += 1;
          continue;
        }
        const message = await channel.messages.fetch(session.message_id);
        if (message?.author?.id !== client.user?.id || typeof message.edit !== 'function') {
          failed += 1;
          continue;
        }
        const payload = require('./operations').quickStartSessionPayload(
          db,
          session.id,
          JSON.parse(session.panel_config_json),
          session.checkin_count ?? 0,
          session.last_checkin_at,
          session.started_at,
        );
        await message.edit(payload);
        refreshed += 1;
      } catch (error) {
        failed += 1;
        console.error(`Could not refresh Quick Start session #${session.id}:`, error);
      }
    }
    return {
      refreshed: refreshed > 0,
      count: refreshed,
      failed,
      reason: refreshed > 0 ? null : 'no-existing-panel',
    };
  }
  if (panelKey === 'giveaway') {
    const result = await require('./giveaways').refreshExistingGiveawayPanels(client, db);
    return {
      refreshed: result.refreshed > 0,
      count: result.refreshed,
      failed: result.failed,
      reason: result.refreshed > 0 ? null : 'no-existing-panel',
    };
  }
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
  try { channel = await client.channels.fetch(target.channelId); }
  catch (error) { return { refreshed: false, reason: 'channel', error: error.message }; }
  const isForum = channel?.type === ChannelType.GuildForum;
  if ((!channel?.isTextBased() && !isForum) || (!channel.send && !isForum)) return { refreshed: false, reason: 'channel' };
  let payload;
  try { payload = await renderPanelPayload(db, panelKey, client); }
  catch (error) {
    console.error(`Could not render ${panelKey} panel:`, error);
    return { refreshed: false, reason: 'renderer', error: error.message };
  }
  if (!payload) return { refreshed: false, reason: 'renderer' };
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
  try {
    if (isForum) {
      let starterMessage = null;
      if (validId(target.messageId) && validId(target.messageChannelId)) {
        try {
          const thread = await channel.threads.fetch(target.messageChannelId);
          starterMessage = thread?.fetchStarterMessage ? await thread.fetchStarterMessage() : null;
        } catch {}
      }
      if (starterMessage?.author?.id === client.user?.id) {
        await starterMessage.edit(payload);
        setConfigValue(db, target.messageKey, starterMessage.id);
        if (target.messageChannelKey) setConfigValue(db, target.messageChannelKey, starterMessage.channel.id);
      } else {
        const thread = await channel.threads.create({
          name: panelDefinitions[panelKey]?.label?.slice(0, 100) || panelKey,
          message: { ...payload, allowedMentions: { parse: [] } },
          reason: `Publish panel ${panelKey}`,
        });
        const posted = await thread.fetchStarterMessage();
        setConfigValue(db, target.messageKey, posted.id);
        if (target.messageChannelKey) setConfigValue(db, target.messageChannelKey, thread.id);
      }
    } else if (oldMessage?.author?.id === client.user?.id) {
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
  } catch (error) {
    console.error(`Could not publish ${panelKey} panel:`, error);
    return { refreshed: false, reason: 'publish', error: error.message };
  }
  const headerRemoved = await removeStoredPanelHeader(client, db, panelKey);
  return { refreshed: true, headerRemoved };
}

function persistPanelEditorConfig(db, draft, actorId) {
  const { data } = draft;
  const previousUpdatedAt = db.prepare('SELECT updated_at FROM panel_editor_configs WHERE panel_key = ?')
    .get(draft.panel_key)?.updated_at;
  const now = new Date(Math.max(Date.now(), previousUpdatedAt ? Date.parse(previousUpdatedAt) + 1 : 0)).toISOString();
  db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, title, description, footer_text, author_text, color_hex,
      header_image_url, header_image_alt_text, header_image_position, image_divider_enabled, title_divider_enabled, button_divider_enabled, button_position,
      fields_json, fields_replace, button_labels_json, business_info_template, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(panel_key) DO UPDATE SET title = excluded.title, description = excluded.description,
      footer_text = excluded.footer_text, author_text = excluded.author_text, color_hex = excluded.color_hex,
      header_image_url = excluded.header_image_url, header_image_alt_text = excluded.header_image_alt_text,
      header_image_position = excluded.header_image_position, image_divider_enabled = excluded.image_divider_enabled,
      title_divider_enabled = excluded.title_divider_enabled,
      button_divider_enabled = excluded.button_divider_enabled, button_position = excluded.button_position,
      fields_json = excluded.fields_json, fields_replace = excluded.fields_replace,
      button_labels_json = excluded.button_labels_json,
      business_info_template = excluded.business_info_template,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(draft.panel_key, data.title, data.description, data.footerText, data.authorText, data.colorHex,
    data.headerImageUrl, data.headerImageAltText ?? '', data.headerImagePosition === 'bottom' ? 'bottom' : 'top',
    Number(Boolean(data.imageDividerEnabled)), Number(Boolean(data.titleDividerEnabled)), Number(Boolean(data.buttonDividerEnabled)),
    data.buttonPosition ?? 'auto', JSON.stringify(data.fields ?? []), data.fieldsReplace ? 1 : 0,
    JSON.stringify(data.buttonLabels ?? []), data.businessInfoTemplate ?? '', actorId, now);
  return now;
}

function persistPanelEditorCheckpoint(db, panelKey, actorId) {
  const row = db.prepare('SELECT * FROM panel_editor_configs WHERE panel_key = ?').get(panelKey);
  if (!row) return false;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO panel_editor_checkpoints (panel_key, config_json, saved_by, saved_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(panel_key) DO UPDATE SET
      config_json = excluded.config_json,
      saved_by = excluded.saved_by,
      saved_at = excluded.saved_at
  `).run(panelKey, JSON.stringify(row), actorId, now);
  return true;
}

function panelEditorStatus(db, guildId) {
  const now = new Date().toISOString();
  const savedRows = db.prepare('SELECT panel_key, updated_at FROM panel_editor_configs').all();
  const savedByKey = new Map(savedRows.map((row) => [row.panel_key, row]));
  const checkpoints = db.prepare('SELECT panel_key, saved_at FROM panel_editor_checkpoints').all();
  const checkpointsByKey = new Map(checkpoints.map((row) => [row.panel_key, row]));
  const drafts = db.prepare(`
    SELECT panel_key, COUNT(*) AS count
    FROM panel_editor_drafts
    WHERE expires_at > ?
    GROUP BY panel_key
  `).all(now);
  const draftsByKey = new Map(drafts.map((row) => [row.panel_key, row.count]));
  const locks = db.prepare(`
    SELECT target_id, COUNT(*) AS count
    FROM panel_edit_locks
    WHERE scope = 'panel_editor' AND expires_at > ?
    GROUP BY target_id
  `).all(now);
  const locksByKey = new Map(locks.map((row) => [row.target_id, row.count]));

  const builtIn = Object.entries(panelDefinitions).map(([key, definition]) => {
    const saved = savedByKey.get(key);
    const checkpoint = checkpointsByKey.get(key);
    const config = db.prepare('SELECT header_channel_id, header_message_id FROM panel_editor_configs WHERE panel_key = ?').get(key);
    return {
      key,
      label: definition.label,
      kind: 'Built-in',
      saved: Boolean(saved),
      savedAt: saved?.updated_at ?? null,
      checkpoint: Boolean(checkpoint),
      checkpointAt: checkpoint?.saved_at ?? null,
      drafts: draftsByKey.get(key) ?? 0,
      locks: locksByKey.get(key) ?? 0,
      published: Boolean(config?.header_channel_id && config?.header_message_id),
    };
  });

  const customPanels = guildId
    ? db.prepare(`
        SELECT panel_id, name, channel_id, message_id, archived_at, updated_at
        FROM custom_panels
        WHERE guild_id = ? AND archived_at IS NULL
        ORDER BY name
      `).all(guildId)
    : db.prepare(`
        SELECT panel_id, name, channel_id, message_id, archived_at, updated_at
        FROM custom_panels
        WHERE archived_at IS NULL
        ORDER BY name
      `).all();
  const custom = customPanels.map((panel) => ({
    key: panel.panel_id,
    label: panel.name,
    kind: 'Custom',
    saved: true,
    savedAt: panel.updated_at,
    checkpoint: false,
    checkpointAt: null,
    drafts: 0,
    locks: 0,
    published: Boolean(panel.channel_id && panel.message_id),
  }));
  return {
    generatedAt: now,
    builtIn,
    custom,
    totals: {
      builtIn: builtIn.length,
      custom: custom.length,
      saved: [...builtIn, ...custom].filter((panel) => panel.saved).length,
      checkpoints: builtIn.filter((panel) => panel.checkpoint).length,
      activeDrafts: [...builtIn, ...custom].reduce((sum, panel) => sum + panel.drafts, 0),
      activeLocks: [...builtIn, ...custom].reduce((sum, panel) => sum + panel.locks, 0),
      published: [...builtIn, ...custom].filter((panel) => panel.published).length,
    },
  };
}

function panelEditorStatusEmbeds(db, guildId) {
  const status = panelEditorStatus(db, guildId);
  const panels = [...status.builtIn, ...status.custom];
  const red = panels.filter((panel) => panel.drafts > 0 || panel.locks > 0);
  const yellow = panels.filter((panel) => !red.includes(panel) && (
    panel.kind === 'Custom'
      ? (!panel.saved || !panel.published)
      : (!panel.saved || !panel.checkpoint || !panel.published)
  ));
  const green = panels.filter((panel) => !red.includes(panel) && !yellow.includes(panel));
  const shortName = (panel) => panel.label.length > 24 ? `${panel.label.slice(0, 21)}…` : panel.label;
  const attention = red.slice(0, 3).map((panel) => `🔴 ${shortName(panel)}${panel.locks ? ' · lock' : ' · draft'}`);
  const warnings = yellow.slice(0, 3).map((panel) => `🟡 ${shortName(panel)} · ${[
    !panel.saved ? 'unsaved' : '',
    panel.kind !== 'Custom' && !panel.checkpoint ? 'no checkpoint' : '',
    !panel.published ? 'publish not detected' : '',
  ].filter(Boolean).join(', ')}`);
  const summary = makeEmbed(
    config.EMBED_COLORS.info,
    '📊 GV GR • Editor Health',
    `🟢 **Healthy:** ${green.length}\n🟡 **Needs review:** ${yellow.length}\n🔴 **Active draft/lock:** ${red.length}\n\n**Editors:** ${panels.length} • **Checkpoints:** ${status.totals.checkpoints}`,
  );
  const attentionEmbed = makeEmbed(
    red.length || yellow.length ? config.EMBED_COLORS.warning : config.EMBED_COLORS.active,
    '⚡ Attention',
    [...attention, ...warnings].slice(0, 6).join('\n') || '🟢 No editor issues detected.',
  );
  return [summary, attentionEmbed];
}

function listPanelEditorCheckpoints(db) {
  return db.prepare(`
    SELECT panel_key, saved_by, saved_at
    FROM panel_editor_checkpoints
    ORDER BY saved_at DESC
  `).all();
}

function restorePanelEditorCheckpoint(db, panelKey, actorId) {
  const checkpoint = db.prepare('SELECT * FROM panel_editor_checkpoints WHERE panel_key = ?').get(panelKey);
  if (!checkpoint) return { ok: false, error: 'No last-good Panel Editor checkpoint is available.' };
  let config;
  try { config = JSON.parse(checkpoint.config_json); } catch { return { ok: false, error: 'The saved Panel Editor checkpoint is corrupted.' }; }
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO panel_editor_configs (
      panel_key, title, description, footer_text, author_text, color_hex,
      header_image_url, header_image_alt_text, header_image_position,
      image_divider_enabled, title_divider_enabled, button_divider_enabled, button_position,
      fields_json, fields_replace, button_labels_json, business_info_template,
      header_channel_id, header_message_id, updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(panel_key) DO UPDATE SET
      title = excluded.title, description = excluded.description, footer_text = excluded.footer_text,
      author_text = excluded.author_text, color_hex = excluded.color_hex,
      header_image_url = excluded.header_image_url, header_image_alt_text = excluded.header_image_alt_text,
      header_image_position = excluded.header_image_position,
      image_divider_enabled = excluded.image_divider_enabled,
      title_divider_enabled = excluded.title_divider_enabled,
      button_divider_enabled = excluded.button_divider_enabled,
      button_position = excluded.button_position, fields_json = excluded.fields_json,
      fields_replace = excluded.fields_replace, button_labels_json = excluded.button_labels_json,
      business_info_template = excluded.business_info_template,
      header_channel_id = excluded.header_channel_id, header_message_id = excluded.header_message_id,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(
    panelKey, config.title ?? '', config.description ?? '', config.footer_text ?? '', config.author_text ?? '',
    config.color_hex ?? '#4388D1', config.header_image_url ?? '', config.header_image_alt_text ?? '',
    config.header_image_position ?? 'top', Number(Boolean(config.image_divider_enabled)),
    Number(Boolean(config.title_divider_enabled)), Number(Boolean(config.button_divider_enabled)),
    config.button_position ?? 'auto', config.fields_json ?? '[]', Number(Boolean(config.fields_replace)),
    config.button_labels_json ?? '[]', config.business_info_template ?? '',
    config.header_channel_id ?? null, config.header_message_id ?? null, actorId, now,
  );
  return { ok: true };
}

async function saveConfiguration(interaction, ctx, draft) {
  const data = draft.data;
  if (['business_hub', 'business_listing', 'business_open'].includes(draft.panel_key)) {
    const currentVersion = ctx.db.prepare('SELECT updated_at FROM panel_editor_configs WHERE panel_key = ?')
      .get(draft.panel_key)?.updated_at ?? null;
    if (currentVersion !== (data.baseConfigUpdatedAt ?? null)) {
      ctx.db.prepare('DELETE FROM panel_editor_drafts WHERE draft_id = ?').run(draft.draft_id);
      releaseEditLock(ctx.db, 'panel_editor', draft.panel_key, interaction.user.id);
      return editEditorReply(interaction, draft, {
        content: 'This editor is not the latest version. Your changes were not saved. Reopen `/panel-editor`, select the current panel, and submit again.',
        embeds: [],
        components: [],
      });
    }
  }
  if (draft.panel_key === 'session_quick_start') {
    for (const [key, value] of [
      ['SESSION_QUICK_START_IMAGE_POSITION', data.headerImagePosition === 'bottom' ? 'bottom' : 'top'],
      ['SESSION_QUICK_START_IMAGE_DIVIDER_ENABLED', Number(Boolean(data.imageDividerEnabled))],
      ['SESSION_QUICK_START_TITLE_DIVIDER_ENABLED', Number(Boolean(data.titleDividerEnabled))],
      ['SESSION_QUICK_START_BUTTON_DIVIDER_ENABLED', Number(Boolean(data.buttonDividerEnabled))],
      ['SESSION_QUICK_START_BUTTON_POSITION', data.buttonPosition === 'outside' ? 'outside' : 'inside'],
    ]) setConfigValue(ctx.db, key, value);
    ctx.db.prepare('DELETE FROM panel_editor_drafts WHERE draft_id = ?').run(draft.draft_id);
    releaseEditLock(ctx.db, 'panel_editor', draft.panel_key, interaction.user.id);
    const payload = {
      content: 'Quick Start session panel layout saved. These settings apply to the next session announcement.',
      embeds: [],
      components: [],
    };
    return interaction.deferred && typeof interaction.editReply === 'function'
      ? editEditorReply(interaction, draft, payload)
      : interaction.update(normalizeEditorV2Payload(interaction, draft, payload));
  }
  persistPanelEditorConfig(ctx.db, draft, interaction.user.id);
  ctx.db.prepare('DELETE FROM panel_editor_drafts WHERE draft_id = ?').run(draft.draft_id);
  releaseEditLock(ctx.db, 'panel_editor', draft.panel_key, interaction.user.id);
  const target = panelTarget(ctx.db, draft.panel_key);
  if (target && validId(data.publishChannelId)) setConfigValue(ctx.db, target.channelKey, data.publishChannelId);
  if (draft.panel_key === 'business_open' && validId(data.publishChannelId)) {
    setConfigValue(ctx.db, 'BUSINESS_OPEN_ALERT_CHANNEL_ID', data.publishChannelId);
  }
  let refreshed = { refreshed: false, reason: 'no-existing-panel' };
  try { refreshed = await refreshExistingPanel(interaction.client, ctx.db, draft.panel_key, data); }
  catch (error) {
    console.error(`Could not refresh edited ${draft.panel_key} panel:`, error.message);
    refreshed = { refreshed: false, reason: 'publish', error: error.message };
  }
  if (refreshed.refreshed || refreshed.reason === 'no-existing-panel') {
    persistPanelEditorCheckpoint(ctx.db, draft.panel_key, interaction.user.id);
  }
  const note = refreshed.refreshed
    ? ` Existing panel message${refreshed.count === 1 ? '' : 's'} refreshed${Number.isInteger(refreshed.count) ? ` (${refreshed.count})` : ''}.${refreshed.failed ? ` ${refreshed.failed} message(s) could not be refreshed.` : ''}${refreshed.headerRemoved === false ? ' An older standalone image message could not be removed.' : ''}`
    : ['publish', 'channel', 'renderer'].includes(refreshed.reason)
      ? ` Discord rejected the panel publish: ${refreshed.error ?? 'unknown error'}`
      : refreshed.reason === 'no-existing-panel'
      ? ' The customization will apply the next time this panel is generated.'
      : ' Settings were saved; refresh the panel after checking its channel and bot permissions.';
  const payload = {
    content: `${panelDefinitions[draft.panel_key].label} customization saved.${note} Reopen \`/panel-editor\` to make more changes.`,
    embeds: [],
    components: [],
  };
  return interaction.deferred && typeof interaction.editReply === 'function'
    ? editEditorReply(interaction, draft, payload)
    : interaction.update(normalizeEditorV2Payload(interaction, draft, payload));
}

async function openPanelEditor(interaction, ctx) {
  if (!interaction.deferred && !interaction.replied && typeof interaction.deferReply === 'function') {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    } catch (error) {
      if (error?.status !== 503 && error?.code !== 10062) throw error;
      if (typeof interaction.reply === 'function') {
        try {
          await interaction.reply({
            content: 'Discord is temporarily unavailable. Please retry `/panel-editor` in a moment.',
            flags: MessageFlags.Ephemeral,
          });
        } catch (replyError) {
          console.error('Could not acknowledge Panel Editor after Discord returned 503:', replyError);
        }
      }
      return;
    }
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  const customPanels = require('./customPanels');
  const payload = {
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🎨 GV GR • PANEL EDITOR',
      'Customize an existing panel or create a new custom panel. Custom panels support safe feature actions, Universal Form links, preview, and message updates.')],
    components: [
      ...panelMenu(),
      ...customPanels.customPanelMenu(ctx.db, interaction.guildId),
      new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId('gv:panel_editor:action_guide')
        .setLabel('Custom Panel Action Guide')
        .setEmoji('📖')
        .setStyle(ButtonStyle.Secondary)),
    ],
  };
  return interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(payload)
    : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

async function openPanelEditorForPanel(interaction, ctx, panelKey) {
  if (!interaction.deferred && !interaction.replied && typeof interaction.deferReply === 'function') {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    } catch (error) {
      if (error?.status !== 503 && error?.code !== 10062) throw error;
      if (typeof interaction.reply === 'function') {
        try {
          await interaction.reply({
            content: 'Discord is temporarily unavailable. Please retry this panel in a moment.',
            flags: MessageFlags.Ephemeral,
          });
        } catch (replyError) {
          console.error('Could not acknowledge the Panel Editor retry after Discord returned 503:', replyError);
        }
      }
      return;
    }
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (!panelDefinitions[panelKey]) {
    const payload = { content: 'That Panel Editor panel is not available.' };
    return interaction.deferred && typeof interaction.editReply === 'function'
      ? interaction.editReply(payload)
      : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
  }
  const lock = acquireEditLock(ctx.db, 'panel_editor', panelKey, interaction.user.id);
  if (!lock.acquired) {
    const payload = { content: 'Another manager is currently editing this panel. Wait for them to finish or choose another panel.', flags: MessageFlags.Ephemeral };
    return interaction.deferred && typeof interaction.editReply === 'function'
      ? interaction.editReply(payload)
      : interaction.reply(payload);
  }
  const draftId = createDraft(ctx.db, interaction.user.id, panelKey);
  const draft = getDraft(ctx.db, draftId, interaction.user.id);
  const payload = editorPreview(draft, ctx.db);
  return interaction.deferred && typeof interaction.editReply === 'function'
    ? interaction.editReply(payload)
    : interaction.reply({ ...payload, flags: payload.flags ? payload.flags | MessageFlags.Ephemeral : MessageFlags.Ephemeral });
}

async function handlePanelEditorCommand(interaction, ctx) {
  if (interaction.commandName !== 'panel-editor') return null;
  return openPanelEditor(interaction, ctx);
}

function sessionActionsModal(draft) {
  const actionToken = (button) => {
    const value = button.action_value ?? '';
    if (button.action_type === 'feature') return value;
    if (button.action_type === 'form') return `form:${value}`;
    if (button.action_type === 'panel' && value.startsWith('url:')) return `link:${value.slice(4)}`;
    if (button.action_type === 'panel'
      && !/^(reply-panel:|reaction_gate:|reward:|dm:|reply:|role:|channel:|checkin$|support_ticket$)/.test(value)) {
      return `panel:${value}`;
    }
    return value;
  };
  const actions = (draft.data.extraButtons ?? []).map((button) => (
    `${button.label ?? ''}|${button.emoji ?? ''}|${button.style ?? 'secondary'}|${actionToken(button)}`
  )).join('\n');
  const input = new TextInputBuilder()
    .setCustomId('actions')
    .setLabel('label|emoji|style|action per line')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(4000)
    .setPlaceholder(actions.length > 4000
      ? 'Saved action list too long. Blank removes it; add a shorter list.'
      : 'Wallet|💰|secondary|wallet. Gate: Read Rules||primary|reaction_gate:<link>;<emoji>;<panel-id>');
  if (actions && actions.length <= 4000) input.setValue(actions);
  return new ModalBuilder()
    .setCustomId(`gv:panel_editor:modal:session_actions:${draft.draft_id}`)
    .setTitle('Quick Start Custom Actions')
    .addComponents(new ActionRowBuilder().addComponents(input));
}

async function handlePanelEditorButton(interaction, ctx) {
  const publishListingMatch = interaction.customId.match(/^gv:panel_editor:pl:([a-f0-9]{32}):([a-f0-9]{32}):(\d+)$/);
  if (publishListingMatch) {
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      interaction.deferred = true;
    }
    if (!await ensureManagement(interaction, ctx.db)) return;
    const [, draftId, businessId, expectedRevision] = publishListingMatch;
    const draft = getDraft(ctx.db, draftId, interaction.user.id);
    if (!draft || draft.panel_key !== 'business_listing' || draft.data.currentBusinessId !== businessId) {
      return interaction.editReply({ content: 'This Business Listing editor is out of date. Reopen Panel Editor and select the business again.' });
    }
    const business = ctx.db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
      .get(businessId, config.SERVER_ID);
    if (!business || business.revision !== Number(expectedRevision)) {
      return interaction.editReply({ content: 'This business changed after the editor opened. Reopen Panel Editor and select the latest version before publishing.' });
    }
    const forumId = validId(draft.data.publishChannelId)
      ? draft.data.publishChannelId
      : getConfigValue(ctx.db, 'BUSINESS_LISTING_FORUM_ID');
    if (!validId(forumId)) {
      return interaction.editReply({ content: 'Choose a Business Listing Forum in this editor before publishing.' });
    }
    let forum;
    try {
      forum = await interaction.client.channels.fetch(forumId);
    } catch (error) {
      console.error(`Could not fetch Business Listing forum ${forumId}:`, error);
      return interaction.editReply({ content: `I could not access the selected listing forum. Check the bot's permissions and try again. (${error.message})` });
    }
    if (forum?.type !== ChannelType.GuildForum || forum.guildId !== interaction.guildId) {
      return interaction.editReply({ content: 'The selected channel is no longer a forum in this server. Choose the listing forum again.' });
    }
    const currentVersion = ctx.db.prepare('SELECT updated_at FROM panel_editor_configs WHERE panel_key = ?')
      .get('business_listing')?.updated_at ?? null;
    if (currentVersion !== (draft.data.baseConfigUpdatedAt ?? null)) {
      return interaction.editReply({ content: 'This editor is not the latest version. Reopen Panel Editor before publishing.' });
    }

    setConfigValue(ctx.db, 'BUSINESS_LISTING_FORUM_ID', forumId);
    draft.data.baseConfigUpdatedAt = persistPanelEditorConfig(ctx.db, draft, interaction.user.id);
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    try {
      const result = await require('./businesses').publishBusinessPanel(
        interaction.client, ctx.db, businessId, interaction.guildId,
      );
      return interaction.editReply({
        content: result.ok
          ? `**${business.name}** was ${result.updated ? 'updated' : 'published'} in <#${forumId}>.`
          : `Listing settings were saved, but publishing failed: ${result.error}`,
      });
    } catch (error) {
      console.error(`Could not publish business listing ${businessId} from Panel Editor:`, error);
      return interaction.editReply({ content: `Listing settings were saved, but publishing failed. Check the forum permissions and try again. (${error.message})` });
    }
  }
  const businessSupportMatch = interaction.customId.match(/^gv:panel_editor:business_support:([a-f0-9]{32})$/);
  if (businessSupportMatch) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const draft = getDraft(ctx.db, businessSupportMatch[1], interaction.user.id);
    if (!draft || !['business_hub', 'business_listing', 'business_open'].includes(draft.panel_key)) {
      return interaction.reply({ content: 'This business editor is out of date. Reopen Panel Editor and select it again.', ephemeral: true });
    }
    return require('./customPanels').openSupportTicket(interaction, ctx);
  }
  if (interaction.customId === 'gv:panel_editor:action_guide') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    return interaction.reply(require('./customPanels').buttonGuidePayload());
  }
  const businessConfigMatch = interaction.customId.match(/^gv:panel_editor:(bf|br|ep|j):([a-f0-9]{32}):([a-f0-9]{32}):(\d+)$/);
  if (businessConfigMatch) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const [, action, draftId, businessId, expectedRevision] = businessConfigMatch;
    const draft = getDraft(ctx.db, draftId, interaction.user.id);
    if (!draft || draft.panel_key !== 'business_listing' || draft.data.currentBusinessId !== businessId) {
      return interaction.reply({ content: 'This business editor is out of date. Reopen Panel Editor and select the business again.', ephemeral: true });
    }
    const business = ctx.db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
      .get(businessId, config.SERVER_ID);
    if (!business || business.revision !== Number(expectedRevision)) {
      return interaction.reply({ content: 'This business editor is not the latest version. Reopen Panel Editor and select the business again.', ephemeral: true });
    }
    if (action === 'br') {
      const modal = new ModalBuilder().setCustomId(`gv:panel_editor:modal:br:${draft.draft_id}:${business.business_id}:${business.revision}`)
        .setTitle('Configure Employee Role')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
          .setCustomId('role_id').setLabel('Employee role ID').setStyle(TextInputStyle.Short)
          .setRequired(false).setMaxLength(20).setValue(business.employee_role_id || '')
          .setPlaceholder('Paste the numeric Discord role ID')));
      return interaction.showModal(modal);
    }
    if (action === 'j') {
      const jobs = ctx.db.prepare(`
        SELECT job_id, title, role_id FROM business_jobs
        WHERE business_id = ? ORDER BY active DESC, created_at DESC LIMIT 25
      `).all(business.business_id);
      if (!jobs.length) {
        return interaction.reply({ content: 'Create at least one business job before configuring required roles.', ephemeral: true });
      }
      return interaction.reply({
        embeds: [makeEmbed(config.EMBED_COLORS.management, 'Job Required Roles',
          'Choose a job, then choose its required role in the next dropdown. Choose no role to clear it.')],
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
          .setCustomId(`gv:panel_editor:j_job:${draft.draft_id}:${business.business_id}:${business.revision}`)
          .setPlaceholder('Choose a job')
          .addOptions(jobs.slice(0, 25).map((job) => ({
            label: job.title.slice(0, 100),
            value: job.job_id,
            description: job.role_id ? 'Required role currently configured' : 'No required role',
          }))))],
        ephemeral: true,
      });
    }
    if (action === 'ep') {
      const businesses = require('./businesses');
      const workerConfig = businesses.businessWorkerPanelConfig(ctx.db, business.business_id);
      const buttonText = workerConfig.buttons.map((button) => businesses.businessWorkerStatusButton(button, business)).map((button) =>
        `${button.label}|${button.emoji || ''}|${button.style || 'secondary'}|${button.action}`,
      ).join('\n');
      const modal = new ModalBuilder().setCustomId(`gv:panel_editor:modal:ep:${draft.draft_id}:${business.business_id}:${business.revision}`)
        .setTitle('Edit Employee Panel')
        .addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder()
           .setCustomId('title').setLabel('Panel title').setStyle(TextInputStyle.Short)
           .setRequired(false).setMaxLength(256).setValue(workerConfig.title || '')
           .setPlaceholder('Employee panel')),
          new ActionRowBuilder().addComponents(new TextInputBuilder()
           .setCustomId('description').setLabel('Default explanatory text').setStyle(TextInputStyle.Paragraph)
           .setRequired(false).setMaxLength(1500).setValue(workerConfig.description || '')
           .setPlaceholder('Employee and worker tools')),
          new ActionRowBuilder().addComponents(new TextInputBuilder()
           .setCustomId('image').setLabel('HTTPS image URL (optional)').setStyle(TextInputStyle.Short)
           .setRequired(false).setMaxLength(1024).setValue(workerConfig.imageUrl || '')
           .setPlaceholder('https://example.com/image.png')),
          new ActionRowBuilder().addComponents(new TextInputBuilder()
           .setCustomId('position').setLabel('Button position: inside or outside').setStyle(TextInputStyle.Short)
           .setRequired(true).setMaxLength(7).setValue(workerConfig.buttonPosition || 'inside')),
          new ActionRowBuilder().addComponents(new TextInputBuilder()
           .setCustomId('buttons').setLabel('Actions: label|emoji|style|action').setStyle(TextInputStyle.Paragraph)
           .setRequired(true).setMaxLength(1000).setValue(buttonText)),
        );
      return interaction.showModal(modal);
    }
    const businesses = require('./businesses');
    const modal = new ModalBuilder().setCustomId(`gv:panel_editor:modal:bf:${draft.draft_id}:${business.business_id}:${business.revision}`)
      .setTitle('Listing Fields & Buttons')
      .addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder()
          .setCustomId('fields').setLabel('Small info fields: label | value (max 5)').setStyle(TextInputStyle.Paragraph)
          .setRequired(false).setMaxLength(4000).setValue(businesses.businessFieldsText(ctx.db, business.business_id))
          .setPlaceholder('Built-ins: Owner, Industry, Location, Status, Employees, Jobs, Rating. Custom: Phone | 555-0100')),
        new ActionRowBuilder().addComponents(new TextInputBuilder()
          .setCustomId('actions').setLabel('Buttons: label | emoji | style | action').setStyle(TextInputStyle.Paragraph)
          .setRequired(false).setMaxLength(1500).setValue(businesses.businessActionsText(ctx.db, business.business_id))
          .setPlaceholder('Apply for Work | 📝 | primary | apply')),
      );
    return interaction.showModal(modal);
  }
  if (/^gv:panel_editor:business_config:/.test(interaction.customId)) {
    return interaction.reply({ content: 'This business editor is an older version. Reopen `/panel-editor` and select the business again.', ephemeral: true });
  }
  const match = interaction.customId.match(/^gv:panel_editor:(text|color|image|position|sections|save|cancel|reset|hub_buttons|session_content|session_reward|session_link|session_actions|session_guide|reaction_gate|role_gate|social_like|review):([a-f0-9]{32})$/);
  if (!match) return null;
  if (match[1] === 'save' && typeof interaction.deferUpdate === 'function') {
    await interaction.deferUpdate();
    interaction.deferred = true;
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  const draft = getDraft(ctx.db, match[2], interaction.user.id);
  if (!draft) {
    const payload = { content: 'This panel edit expired. Reopen `/panel-editor` and submit the latest version.', ephemeral: true };
    return interaction.deferred && typeof interaction.editReply === 'function'
      ? interaction.editReply(payload)
      : interaction.reply(payload);
  }
  const lock = acquireEditLock(ctx.db, 'panel_editor', draft.panel_key, interaction.user.id);
  if (!lock.acquired) {
    return interaction.reply({ content: 'Another manager is currently editing this panel. Wait for them to finish or choose another panel.', ephemeral: true });
  }
  if (match[1] === 'session_guide') {
    return interaction.reply({
      embeds: [makeEmbed(config.EMBED_COLORS.info, '📖 Quick Start Action Guide',
        '**Join reward reaction check**\nUse **Edit Join Reward**. Set a reward amount, check the reaction option, then provide the Discord message link and exact emoji. Members react to that message and press the same check-in button again. Without the reaction, neither check-in nor reward is recorded. This check never opens another panel.\n\n**Rating**\nUse **Review Rating** to enable or disable a five-person rating button and meter. Disabling removes it from the active session announcement, or the next one if none is active.\n\n**Custom actions**\nUse **Edit Custom Actions** with one action per line: `label|emoji|style|action`. Example: `Wallet|💰|secondary|wallet`. Custom emojis can be used in the emoji field. The `reaction_gate:<message-link>;<emoji>;<panel-id>` action is a separate action that opens a destination panel.')],
      ephemeral: true,
    });
  }
  if (match[1] === 'reset') {
    if (!['business_hub', 'business_listing', 'business_open'].includes(draft.panel_key)) {
      return interaction.reply({ content: 'Draft reset is only available for business panels.', ephemeral: true });
    }
    const savedData = getPanelEditorConfig(ctx.db, draft.panel_key);
    const savedAt = ctx.db.prepare('SELECT updated_at FROM panel_editor_configs WHERE panel_key = ?')
      .get(draft.panel_key)?.updated_at ?? null;
    draft.data = {
      ...savedData,
      publishChannelId: draft.data.publishChannelId ?? savedData.publishChannelId ?? '',
      currentBusinessId: draft.data.currentBusinessId ?? savedData.currentBusinessId ?? '',
      businessPage: draft.data.businessPage ?? 0,
      baseConfigUpdatedAt: savedAt,
    };
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    return interaction.update(normalizeEditorV2Payload(interaction, draft, editorPreview(draft, ctx.db)));
  }
  if (draft.panel_key === 'townjobs' && ['color', 'sections'].includes(match[1])) {
    return interaction.reply({ content: 'Town Jobs only supports editing its display text and top image.', ephemeral: true });
  }
  if (match[1] === 'text') return interaction.showModal(textModal(draft));
  if (match[1] === 'hub_buttons') {
    if (draft.panel_key !== 'business_hub') {
      return interaction.reply({ content: 'Hub buttons are only available in the Business Hub editor.', ephemeral: true });
    }
    const current = Array.isArray(draft.data.fields) ? draft.data.fields : [];
    const defaultLines = [
      'Create Business||🏢|success|create',
      'Manage Business||🛠️|primary|manage',
    ].join('\n');
    const value = current.length
      ? current.map((item) => `${item.label ?? ''}|${item.description ?? ''}|${item.emoji ?? ''}|${item.style ?? 'secondary'}|${item.action ?? ''}`).join('\n')
      : defaultLines;
    const modal = new ModalBuilder().setCustomId(`gv:panel_editor:modal:hub_buttons:${draft.draft_id}`)
      .setTitle('Business Hub Buttons');
    return interaction.showModal(modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('buttons').setLabel('Presets and custom actions')
        .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000)
        .setValue(value)
        .setPlaceholder('label|description|emoji|style|action\nPremade: Create Business...; Manage Business...\nSupported: wallet, shop, support_ticket, link:https://example.com'),
    )));
  }
  if (match[1] === 'session_content') return interaction.showModal(sessionContentModal(draft));
  if (match[1] === 'session_reward') return interaction.showModal(sessionJoinModal(draft));
  if (match[1] === 'session_link') return interaction.showModal(sessionLinkModal(draft));
  if (match[1] === 'session_actions') return interaction.showModal(sessionActionsModal(draft));
  if (match[1] === 'review') {
    if (!reviewablePanelKeys.has(draft.panel_key)) {
      return interaction.reply({ content: 'This panel does not support review ratings.', ephemeral: true });
    }
    return interaction.showModal(panelReviewModal(ctx.db, draft));
  }
  if (match[1] === 'reaction_gate') {
    if (!reactionGatePanelKeys.has(draft.panel_key)) {
      return interaction.reply({ content: 'This panel does not support a reaction-gate button.', ephemeral: true });
    }
    return interaction.showModal(reactionGateModal(ctx.db, draft));
  }
  if (match[1] === 'role_gate') {
    if (!reactionGatePanelKeys.has(draft.panel_key)) {
      return interaction.reply({ content: 'This panel does not support role-gated actions.', ephemeral: true });
    }
    return interaction.showModal(roleGateModal(ctx.db, draft));
  }
  if (match[1] === 'social_like') {
    if (!['social_update', 'social_update_tiktok', 'social_update_twitch'].includes(draft.panel_key)) {
      return interaction.reply({ content: 'This action is only available for social update panels.', ephemeral: true });
    }
    return interaction.showModal(socialLikeModal(ctx.db, draft));
  }
  if (match[1] === 'color') return interaction.showModal(colorModal(draft));
  if (match[1] === 'image') return interaction.showModal(imageModal(draft, ctx.db));
  if (match[1] === 'position') {
    draft.data.headerImagePosition = draft.data.headerImagePosition === 'bottom' ? 'top' : 'bottom';
    if (draft.panel_key === 'business_listing' && draft.data.currentBusinessId) {
      ctx.db.prepare(`
        UPDATE businesses
        SET banner_position = ?, revision = revision + 1, updated_at = ?
        WHERE business_id = ? AND guild_id = ?
      `).run(draft.data.headerImagePosition, new Date().toISOString(), draft.data.currentBusinessId, config.SERVER_ID);
    }
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    return updateEditorMessage(interaction, draft, editorPreview(draft, ctx.db));
  }
  if (match[1] === 'sections') return interaction.showModal(sectionsModal(draft));
  if (match[1] === 'cancel') {
    ctx.db.prepare('DELETE FROM panel_editor_drafts WHERE draft_id = ?').run(draft.draft_id);
    releaseEditLock(ctx.db, 'panel_editor', draft.panel_key, interaction.user.id);
    return updateEditorMessage(interaction, draft, {
      flags: MessageFlags.IsComponentsV2,
      components: [new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info)
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('Panel customization cancelled. No saved configuration was changed.'))],
    });
  }
  return saveConfiguration(interaction, ctx, draft);
}

async function handlePanelEditorSelect(interaction, ctx) {
  if (!interaction.customId.startsWith('gv:panel_editor:select')
    && !interaction.customId.startsWith('gv:panel_editor:button_position:')
    && !interaction.customId.startsWith('gv:panel_editor:layout:')
    && !interaction.customId.startsWith('gv:panel_editor:j_job:')
    && !interaction.customId.startsWith('gv:panel_editor:business:')) return null;
  let selectionDeferred = Boolean(interaction.deferred);
  const opensModal = interaction.customId.startsWith('gv:panel_editor:j_job:');
  if (!opensModal && !interaction.deferred && !interaction.replied && typeof interaction.deferUpdate === 'function') {
    await interaction.deferUpdate();
    interaction.deferred = true;
    selectionDeferred = true;
  }
  const updateSelectionReply = (draft, payload) => selectionDeferred
    ? editEditorReply(interaction, draft, payload)
    : updateEditorMessage(interaction, draft, payload);
  if (!await ensureManagement(interaction, ctx.db)) return;
  const jobRoleMatch = interaction.customId.match(/^gv:panel_editor:j_job:([a-f0-9]{32}):([a-f0-9]{32}):(\d+)$/);
  if (jobRoleMatch) {
    const [, draftId, businessId, expectedRevision] = jobRoleMatch;
    const draft = getDraft(ctx.db, draftId, interaction.user.id);
    if (!draft || draft.panel_key !== 'business_listing' || draft.data.currentBusinessId !== businessId) {
      return panelEditorSelectNotice(interaction, 'This business listing edit expired. Run `/panel-editor` again.');
    }
    const business = ctx.db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ? AND revision = ?')
      .get(businessId, config.SERVER_ID, Number(expectedRevision));
    if (!business) return panelEditorSelectNotice(interaction, 'This business changed after the editor opened. Reopen `/panel-editor` and select the latest version.');
    const job = ctx.db.prepare('SELECT job_id, title, role_id FROM business_jobs WHERE job_id = ? AND business_id = ?')
      .get(interaction.values[0], businessId);
    if (!job) return panelEditorSelectNotice(interaction, 'That job is no longer available.');
    const roleSelect = new RoleSelectMenuBuilder()
      .setCustomId('role')
      .setMinValues(0)
      .setMaxValues(1);
    if (job.role_id) roleSelect.setDefaultRoles(job.role_id);
    const modal = new ModalBuilder()
      .setCustomId(`gv:panel_editor:modal:j:${draftId}:${job.job_id}`)
      .setTitle(`Required Role • ${job.title}`)
      .addLabelComponents(new LabelBuilder()
        .setLabel('Required role (none clears)')
        .setRoleSelectMenuComponent(roleSelect));
    return interaction.showModal(modal);
  }
  const businessMatch = interaction.customId.match(/^gv:panel_editor:business:([a-f0-9]{32})$/);
  if (businessMatch) {
    const draft = getDraft(ctx.db, businessMatch[1], interaction.user.id);
    if (!draft || !['business_listing', 'business_open'].includes(draft.panel_key)) {
      return panelEditorSelectNotice(interaction, 'This business listing edit expired. Run `/panel-editor` again.');
    }
    if (interaction.values[0] === '__page_prev__' || interaction.values[0] === '__page_next__') {
      draft.data.businessPage = Math.max(0, (Number(draft.data.businessPage) || 0)
        + (interaction.values[0] === '__page_next__' ? 1 : -1));
      saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
      return updateSelectionReply(draft, editorPreview(draft, ctx.db));
    }
    const business = ctx.db.prepare('SELECT business_id FROM businesses WHERE business_id = ? AND guild_id = ?')
      .get(interaction.values[0], config.SERVER_ID);
    if (!business) return panelEditorSelectNotice(interaction, 'That business is no longer available.');
    draft.data.currentBusinessId = business.business_id;
    const position = ctx.db.prepare(`
      SELECT COUNT(*) AS position FROM businesses
      WHERE guild_id = ? AND name < (SELECT name FROM businesses WHERE business_id = ?)
    `).get(config.SERVER_ID, business.business_id).position;
    draft.data.businessPage = Math.floor(position / 23);
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    return updateSelectionReply(draft, editorPreview(draft, ctx.db));
  }
  const layoutMatch = interaction.customId.match(/^gv:panel_editor:layout:([a-f0-9]{32})$/);
  if (layoutMatch) {
    const draft = getDraft(ctx.db, layoutMatch[1], interaction.user.id);
    if (!draft) return panelEditorSelectNotice(interaction, 'This panel edit expired. Run `/panel-editor` again.');
    const lock = acquireEditLock(ctx.db, 'panel_editor', draft.panel_key, interaction.user.id);
    if (!lock.acquired) {
      return panelEditorSelectNotice(interaction, 'Another manager is currently editing this panel. Wait for them to finish or choose another panel.');
    }
    const [option] = interaction.values;
    const liveRatingStyle = {
      youtube_live_rating_green: 'live',
      youtube_live_rating_regular: 'regular',
    }[option];
    if (liveRatingStyle) {
      if (draft.panel_key !== 'social_update') {
        return panelEditorSelectNotice(interaction, 'YouTube LIVE rating styles are only available in the YouTube Social Update editor.');
      }
      setConfigValue(ctx.db, 'SOCIAL_YOUTUBE_LIVE_RATING_STYLE', liveRatingStyle);
      draft.data.liveRatingStyle = liveRatingStyle;
      saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
      if (!interaction.deferred && typeof interaction.deferUpdate === 'function') {
        await interaction.deferUpdate();
        interaction.deferred = true;
      }
      const preview = editorPreview(draft, ctx.db);
      preview.content = `YouTube LIVE rating saved as ${liveRatingStyle === 'live' ? 'Green goal meter' : 'Regular post meter'}. It applies to future YouTube LIVE updates.`;
      return interaction.deferred && typeof interaction.editReply === 'function'
        ? editEditorReply(interaction, draft, preview)
        : updateSelectionReply(draft, preview);
    }
    const reviewStyle = {
      review_style_stars: 'stars',
      review_style_bar: 'bar',
    }[option];
    if (reviewStyle) {
      if (!reviewablePanelKeys.has(draft.panel_key)) {
        return panelEditorSelectNotice(interaction, 'This panel does not support review ratings.');
      }
      require('./panelReviews').setPanelReviewDisplayStyle(
        ctx.db, interaction.guildId ?? config.SERVER_ID, draft.panel_key, reviewStyle, interaction.user.id,
      );
      draft.data.reviewStyle = reviewStyle;
      saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
      if (!interaction.deferred && typeof interaction.deferUpdate === 'function') {
        await interaction.deferUpdate();
        interaction.deferred = true;
      }
      let refreshed = { refreshed: false };
      try {
        refreshed = await refreshExistingPanel(interaction.client, ctx.db, draft.panel_key, draft.data);
      } catch (error) {
        console.error(`Could not refresh ${draft.panel_key} rating design:`, error);
      }
      const preview = editorPreview(draft, ctx.db);
      preview.content = `Rating design saved as ${reviewStyle === 'bar' ? 'Framed Meter' : 'Classic Stars'}.${refreshed.refreshed
        ? ' The published panel was updated.'
        : ' It will appear when the panel is next published.'}`;
      if (typeof interaction.editReply === 'function') return editEditorReply(interaction, draft, preview);
      return updateSelectionReply(draft, preview);
    }
    if (!interaction.deferred && typeof interaction.deferUpdate === 'function') {
      await interaction.deferUpdate();
      interaction.deferred = true;
    }
    const businessRatingStyle = {
      business_rating_buttons: 'buttons',
      business_rating_dropdown: 'dropdown',
    }[option];
    if (businessRatingStyle) {
      if (!['business_listing', 'business_open'].includes(draft.panel_key)) {
        return panelEditorSelectNotice(interaction, 'Business rating styles are only available in Business Listing and Business Open editors.');
      }
      setConfigValue(ctx.db, 'BUSINESS_RATING_STYLE', businessRatingStyle);
      draft.data.businessRatingStyle = businessRatingStyle;
      saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
      const preview = editorPreview(draft, ctx.db);
      preview.content = `Business ratings saved as ${businessRatingStyle === 'buttons' ? 'five star buttons' : 'dropdown'}. The setting applies to businesses using the Panel Editor default.`;
      return updateSelectionReply(draft, preview);
    }
    const options = {
      title_divider_on: ['titleDividerEnabled', true],
      title_divider_off: ['titleDividerEnabled', false],
      image_divider_on: ['imageDividerEnabled', true],
      image_divider_off: ['imageDividerEnabled', false],
      button_divider_on: ['buttonDividerEnabled', true],
      button_divider_off: ['buttonDividerEnabled', false],
      business_buttons_inside: ['buttonPosition', 'inside'],
    };
    if (!options[option]) {
      return panelEditorSelectNotice(interaction, 'Choose a valid image or button divider option.');
    }
    const [key, value] = options[option];
    if (key === 'buttonPosition' && !['business_hub', 'business_listing'].includes(draft.panel_key)) {
      return editEditorReply(interaction, draft, {
        content: 'Button placement is not available for this panel.',
        embeds: [],
        components: [],
      });
    }
    draft.data[key] = value;
    try {
      const payload = await renderPanelPayload(ctx.db, draft.panel_key, interaction.client);
      if (payload) applyPanelButtonPosition(payload, draft.data.buttonPosition, draft.data);
    } catch (error) {
      return panelEditorSelectNotice(interaction, error.message);
    }
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    const payload = editorPreview(draft, ctx.db);
    return updateSelectionReply(draft, payload);
  }
  const positionMatch = interaction.customId.match(/^gv:panel_editor:button_position:([a-f0-9]{32})$/);
  if (positionMatch) {
    const draft = getDraft(ctx.db, positionMatch[1], interaction.user.id);
    if (!draft) return panelEditorSelectNotice(interaction, 'This panel edit expired. Run `/panel-editor` again.');
    const lock = acquireEditLock(ctx.db, 'panel_editor', draft.panel_key, interaction.user.id);
    if (!lock.acquired) {
      return panelEditorSelectNotice(interaction, 'Another manager is currently editing this panel. Wait for them to finish or choose another panel.');
    }
    const [position] = interaction.values;
    if (!['inside', 'outside'].includes(position)) {
      const payload = { content: 'Choose inside or outside placement.', ephemeral: true };
      return panelEditorSelectNotice(interaction, payload.content);
    }
    if (!interaction.deferred && typeof interaction.deferUpdate === 'function') {
      await interaction.deferUpdate();
      interaction.deferred = true;
    }
    try {
      const payload = await renderPanelPayload(ctx.db, draft.panel_key, interaction.client);
      if (payload) applyPanelButtonPosition(payload, position, draft.data);
    } catch (error) {
      return panelEditorSelectNotice(interaction, error.message);
    }
    draft.data.buttonPosition = position;
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    const payload = editorPreview(draft, ctx.db);
    return updateSelectionReply(draft, payload);
  }
  const panelKey = interaction.values[0];
  if (!panelDefinitions[panelKey]) return panelEditorSelectNotice(interaction, 'That panel type is not supported.');
  const lock = acquireEditLock(ctx.db, 'panel_editor', panelKey, interaction.user.id);
  if (!lock.acquired) {
    return panelEditorSelectNotice(interaction, 'Another manager is currently editing this panel. Wait for them to finish or choose another panel.');
  }
  const draftId = createDraft(ctx.db, interaction.user.id, panelKey);
  const draft = getDraft(ctx.db, draftId, interaction.user.id);
  const preview = editorPreview(draft, ctx.db);
  if (preview.flags & MessageFlags.IsComponentsV2) {
    await updateSelectionReply(draft, {
      content: `${panelDefinitions[panelKey].label} editor opened in a private panel below.`,
      embeds: [],
      components: [],
    });
    try {
      return await interaction.followUp({
        ...preview,
        flags: preview.flags | MessageFlags.Ephemeral,
      });
    } catch (error) {
      console.error(`Could not open the ${panelKey} Panel Editor:`, error);
      return interaction.editReply({
        content: `Could not open the ${panelDefinitions[panelKey].label} editor. Please retry; the error has been logged.`,
        embeds: [],
        components: [],
      });
    }
  }
  return updateSelectionReply(draft, preview);
}

async function handlePanelEditorChannelSelect(interaction, ctx) {
  const match = interaction.customId.match(/^gv:panel_editor:channel:([a-f0-9]{32})$/);
  if (!match) return null;
  await interaction.deferUpdate();
  interaction.deferred = true;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const draft = getDraft(ctx.db, match[1], interaction.user.id);
  if (!draft) {
    return editEditorReply(interaction, draft, {
      content: 'This panel edit expired. Run `/panel-editor` again.',
      embeds: [],
      components: [],
    });
  }
  const channelId = interaction.values[0];
  let channel;
  try { channel = await interaction.client.channels.fetch(channelId); } catch {}
  const isForum = channel?.type === ChannelType.GuildForum;
  const isTextChannel = Boolean(channel?.isTextBased() && !isForum);
  const validTargetType = draft.panel_key === 'business_listing'
    ? isForum
    : draft.panel_key === 'business_hub'
      ? isTextChannel
      : draft.panel_key === 'business_open'
        ? isTextChannel
        : Boolean(channel?.isTextBased() || isForum);
  if (!validTargetType || channel.guildId !== interaction.guildId) {
    const targetLabel = draft.panel_key === 'business_listing'
      ? 'Choose a forum channel in this server.'
      : draft.panel_key === 'business_hub'
        ? 'Choose a text or announcement channel in this server.'
        : draft.panel_key === 'business_open'
          ? 'Choose a text or announcement channel in this server.'
        : 'Choose a text, announcement, or forum channel in this server.';
    return editEditorReply(interaction, draft, {
      content: targetLabel,
      embeds: [],
      components: [],
    });
  }
  draft.data.publishChannelId = channel.id;
  saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
  return editEditorReply(interaction, draft, editorPreview(draft, ctx.db));
}

async function handlePanelEditorModal(interaction, ctx) {
  const jobRoleModalMatch = interaction.customId.match(/^gv:panel_editor:modal:j:([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (jobRoleModalMatch) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const [, draftId, jobId] = jobRoleModalMatch;
    const draft = getDraft(ctx.db, draftId, interaction.user.id);
    if (!draft || draft.panel_key !== 'business_listing' || !draft.data.currentBusinessId) {
      return interaction.reply({ content: 'This business editor is out of date. Reopen Panel Editor and select the business again.', ephemeral: true });
    }
    const businessId = draft.data.currentBusinessId;
    const business = ctx.db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
      .get(businessId, config.SERVER_ID);
    if (!business) return interaction.reply({ content: 'That business is no longer available.', ephemeral: true });
    const job = ctx.db.prepare('SELECT job_id, title FROM business_jobs WHERE job_id = ? AND business_id = ?')
      .get(jobId, businessId);
    if (!job) return interaction.reply({ content: 'That job is no longer available.', ephemeral: true });
    let roleId = '';
    if (typeof interaction.fields.getSelectedRoles === 'function') {
      try {
        const selectedRoles = interaction.fields.getSelectedRoles('role', true);
        roleId = selectedRoles?.first?.()?.id
          ?? (typeof selectedRoles?.values === 'function' ? [...selectedRoles.values()][0]?.id : '')
          ?? '';
      } catch {
        roleId = '';
      }
    }
    ctx.db.prepare('UPDATE business_jobs SET role_id = ?, updated_at = ? WHERE job_id = ? AND business_id = ?')
      .run(roleId, new Date().toISOString(), job.job_id, businessId);
    return interaction.reply({
      content: roleId ? `Required role for **${job.title}** set to <@&${roleId}>.` : `Required role cleared for **${job.title}**.`,
      ephemeral: true,
    });
  }
  const businessModalMatch = interaction.customId.match(/^gv:panel_editor:modal:(bf|br|ep):([a-f0-9]{32}):([a-f0-9]{32}):(\d+)$/);
  if (businessModalMatch) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const [, action, draftId, businessId, expectedRevision] = businessModalMatch;
    const draft = getDraft(ctx.db, draftId, interaction.user.id);
    if (!draft || draft.panel_key !== 'business_listing' || draft.data.currentBusinessId !== businessId) {
      return interaction.reply({ content: 'This business editor is out of date. Reopen Panel Editor and select the business again.', ephemeral: true });
    }
    const business = ctx.db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
      .get(businessId, config.SERVER_ID);
    if (!business || business.revision !== Number(expectedRevision)) {
      return interaction.reply({ content: 'This business changed after the editor opened. No changes were saved; reopen Panel Editor and select the latest version.', ephemeral: true });
    }
    if (action === 'br') {
      const roleId = interaction.fields.getTextInputValue('role_id').trim();
      if (roleId && !/^\d{17,20}$/.test(roleId)) {
        return interaction.reply({ content: 'Enter a numeric Discord role ID or leave it blank to clear it.', ephemeral: true });
      }
      const changed = ctx.db.prepare(`
        UPDATE businesses SET employee_role_id = ?, revision = revision + 1, updated_at = ?
        WHERE business_id = ? AND guild_id = ? AND revision = ?
      `).run(roleId, new Date().toISOString(), businessId, config.SERVER_ID, Number(expectedRevision));
      if (!changed.changes) {
        return interaction.reply({ content: 'This business changed after the editor opened. No changes were saved; reopen Panel Editor and select the latest version.', ephemeral: true });
      }
      let listingNote = '';
      try {
        const result = await require('./businesses').publishBusinessPanel(interaction.client, ctx.db, businessId, config.SERVER_ID);
        if (!result.ok) listingNote = ` Listing refresh failed: ${result.error}`;
      } catch (error) {
        console.error('Could not refresh business listing after employee role update:', error);
        listingNote = ` Listing refresh failed: ${error.message}`;
      }
      return interaction.reply({ content: `${roleId ? `Employee role set to <@&${roleId}>.` : 'Employee role cleared.'}${listingNote}`, ephemeral: true });
    }
    if (action === 'ep') {
      const title = interaction.fields.getTextInputValue('title').trim();
      const description = interaction.fields.getTextInputValue('description').trim();
      const imageText = interaction.fields.getTextInputValue('image').trim();
      const position = interaction.fields.getTextInputValue('position').trim().toLowerCase();
      const imageUrl = imageText ? validHttpsUrl(imageText) : '';
      if (imageText && !imageUrl) {
        return interaction.reply({ content: 'Employee Panel image must be a valid public HTTPS URL.', ephemeral: true });
      }
      if (!['inside', 'outside'].includes(position)) {
        return interaction.reply({ content: 'Employee Panel button position must be inside or outside.', ephemeral: true });
      }
      const allowedActions = new Set(['worker_orders', 'worker_shop', 'worker_open_request', 'worker_close_request', 'contact']);
      const allowedStyles = new Set(['primary', 'secondary', 'success', 'danger']);
      const buttons = [];
      for (const line of interaction.fields.getTextInputValue('buttons').split('\n').map((value) => value.trim()).filter(Boolean)) {
        const [label, emoji = '', style = 'secondary', actionName = '', ...extra] = line.split('|').map((value) => value.trim());
        if (extra.length || !label || !allowedActions.has(actionName) || !allowedStyles.has(style)) {
          return interaction.reply({
            content: 'Employee Panel actions must use label|emoji|style|action, with a supported action and primary/secondary/success/danger style.',
            ephemeral: true,
          });
        }
        buttons.push({
          label: label.slice(0, 80),
          emoji: emoji.slice(0, 32),
          style,
          action: actionName === 'worker_close_request' ? 'worker_open_request' : actionName,
        });
      }
      if (!buttons.length || buttons.length > 4) {
        return interaction.reply({ content: 'Configure between one and four Employee Panel actions.', ephemeral: true });
      }
      ctx.db.prepare(`
        INSERT INTO business_worker_panels
          (business_id, title, description, image_url, button_position, buttons_json, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(business_id) DO UPDATE SET
          title = excluded.title,
          description = excluded.description,
          image_url = excluded.image_url,
          button_position = excluded.button_position,
          buttons_json = excluded.buttons_json,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `).run(businessId, title, description, imageUrl, position, JSON.stringify(buttons), interaction.user.id, new Date().toISOString());
      return interaction.reply({ content: `Employee Panel settings saved for **${business.name}**.`, ephemeral: true });
    }
    const businesses = require('./businesses');
    const parsed = businesses.parseBusinessActions(interaction.fields.getTextInputValue('actions'));
    if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
    const rawFields = interaction.fields.getTextInputValue('fields');
    const fields = rawFields.split(/\r?\n/).map((line) => {
      const separatorIndex = line.indexOf('|');
      return separatorIndex === -1 ? { label: '', value: '' } : {
        label: line.slice(0, separatorIndex).trim(),
        value: line.slice(separatorIndex + 1).trim(),
      };
    }).filter((field) => field.label || field.value);
    let saveResult;
    try {
      saveResult = ctx.db.transaction(() => {
        const fieldResult = require('../services/businesses').saveBusinessCustomFields(ctx.db, {
          businessId,
          ownerId: business.owner_id,
          fields,
        });
        if (!fieldResult.ok) throw new Error(`BUSINESS_EDITOR_VALIDATION:${fieldResult.error}`);
        const actionResult = businesses.saveBusinessActions(ctx.db, businessId, business.owner_id, parsed.actions);
        if (!actionResult.ok) throw new Error(`BUSINESS_EDITOR_VALIDATION:${actionResult.error}`);
        return { ok: true };
      })();
    } catch (error) {
      if (!error.message.startsWith('BUSINESS_EDITOR_VALIDATION:')) throw error;
      return interaction.reply({ content: error.message.slice('BUSINESS_EDITOR_VALIDATION:'.length), ephemeral: true });
    }
    if (!saveResult.ok) return interaction.reply({ content: 'Business fields and buttons were not saved.', ephemeral: true });
    let listingNote = '';
    try {
      const result = await require('./businesses').publishBusinessPanel(interaction.client, ctx.db, businessId, config.SERVER_ID);
      if (!result.ok) listingNote = ` Listing refresh failed: ${result.error}`;
    } catch (error) {
      console.error('Could not refresh business listing after Panel Editor update:', error);
      listingNote = ` Listing refresh failed: ${error.message}`;
    }
    return interaction.reply({
      content: `Fields and buttons saved for **${business.name}**.${listingNote || ' The latest listing was refreshed.'}`,
      ephemeral: true,
    });
  }
  if (/^gv:panel_editor:modal:business_(?:fields|role):/.test(interaction.customId)) {
    return interaction.reply({ content: 'This business form is an older version. Reopen Panel Editor and submit the latest form.', ephemeral: true });
  }
  const match = interaction.customId.match(/^gv:panel_editor:modal:(text|color|image|sections|hub_buttons|session_content|session_reward|session_link|session_actions|reaction_gate|role_gate|social_like|review):([a-f0-9]{32})$/);
  if (!match) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const draft = getDraft(ctx.db, match[2], interaction.user.id);
  if (!draft) return interaction.reply({ content: 'This panel edit expired. Run `/panel-editor` again.', ephemeral: true });
  const data = draft.data;
  if (match[1] === 'hub_buttons') {
    if (draft.panel_key !== 'business_hub') {
      return interaction.reply({ content: 'Hub buttons are only available in the Business Hub editor.', ephemeral: true });
    }
    const text = interaction.fields.getTextInputValue('buttons').trim();
    if (!text) {
      data.fields = [{ action: '__clear' }];
      saveDraft(ctx.db, draft.draft_id, interaction.user.id, data);
      return interaction.update(normalizeEditorV2Payload(interaction, draft, editorPreview(draft, ctx.db)));
    }
    const actions = [];
    for (const line of text.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 25)) {
      const parts = line.split('|').map((part) => part.trim());
      if (parts.length < 5) return interaction.reply({ content: 'Use: label|description|emoji|style|action.', ephemeral: true });
      const [label, _description, emoji, style, action] = parts;
      if (!label || !['primary', 'secondary', 'success', 'danger'].includes(style)
        || action === 'demo'
        || !(['create', 'manage', 'demo'].includes(action)
          || !require('./customPanels').validateButtonAction(ctx.db, interaction.guildId, action).error)) {
        return interaction.reply({ content: `Invalid Hub button or unsupported action: ${action || '(missing)'}.`, ephemeral: true });
      }
      actions.push({ label: label.slice(0, 80), emoji: emoji.slice(0, 100), style, action });
    }
    data.fields = actions;
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, data);
    return interaction.update(normalizeEditorV2Payload(interaction, draft, editorPreview(draft, ctx.db)));
  }
  if (match[1].startsWith('session_')) {
    if (draft.panel_key !== 'session_quick_start') {
      return interaction.reply({ content: 'This Quick Start editor is no longer available.', ephemeral: true });
    }
    if (match[1] === 'session_content') {
      const name = require('./operations').normalizeSessionQuickStartName(interaction.fields.getTextInputValue('name'));
      const description = interaction.fields.getTextInputValue('description').trim();
      const imageUrl = interaction.fields.getTextInputValue('image').trim();
      const color = interaction.fields.getTextInputValue('color').trim();
      const footer = interaction.fields.getTextInputValue('footer').trim();
      if (name.length > 100 || description.length > 1000 || footer.length > 200
        || !parseHex(color) || !isHttpsUrl(imageUrl)) {
        return interaction.reply({ content: 'Check the session title, description, HTTPS image URL, HEX color, and footer lengths.', ephemeral: true });
      }
      setConfigValue(ctx.db, 'SESSION_QUICK_START_NAME', name);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_DESCRIPTION', description);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_IMAGE_URL', imageUrl || null);
      if (data.imageUrl !== imageUrl) data.headerImageAltText = '';
      data.imageUrl = imageUrl || null;
      data.headerImageUrl = data.imageUrl ?? '';
      setConfigValue(ctx.db, 'SESSION_QUICK_START_IMAGE_ALT_TEXT', data.headerImageAltText);
      data.name = name;
      data.description = description;
      data.colorHex = color.startsWith('#') ? color.toUpperCase() : `#${color.toUpperCase()}`;
      data.color = parseHex(data.colorHex);
      data.footer = footer;
      setConfigValue(ctx.db, 'SESSION_QUICK_START_COLOR', data.colorHex);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_FOOTER', footer);
    } else if (match[1] === 'session_reward') {
      const rawReward = interaction.fields.getTextInputValue('reward').trim();
      const reward = /^\d+$/.test(rawReward) ? Number(rawReward) : NaN;
      if (!Number.isSafeInteger(reward) || reward < 0 || reward > 1_000_000_000) {
        return interaction.reply({ content: 'Enter a whole-number join reward from 0 to 1,000,000,000.', ephemeral: true });
      }
      const rawButtonLabel = interaction.fields.getTextInputValue('button-label').trim();
      if (rawButtonLabel.length > 80) return interaction.reply({ content: 'The check-in button label must be 80 characters or fewer.', ephemeral: true });
      const buttonLabel = rawButtonLabel || 'Check in';
      const requireReaction = interaction.fields.getCheckboxGroup('require-reaction').includes('required');
      const reactionMessageLink = interaction.fields.getTextInputValue('reaction-message-link').trim();
      const requiredReactionEmoji = interaction.fields.getTextInputValue('reaction-emoji').trim();
      const emojiError = await validateEmojiAvailability(interaction.guild, requiredReactionEmoji);
      if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
      if (requireReaction && !require('./customPanels').parseReactionMessageTarget(
        interaction.guildId, reactionMessageLink, requiredReactionEmoji,
      )) {
        return interaction.reply({
          content: 'Enter a valid same-server Discord message link and the exact Unicode or custom reaction emoji, or turn off the reaction requirement.',
          ephemeral: true,
        });
      }
      setConfigValue(ctx.db, 'SESSION_QUICK_START_REWARD_AMOUNT', reward);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_CHECKIN_LABEL', buttonLabel);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_REQUIRE_REACTION', Number(requireReaction));
      setConfigValue(ctx.db, 'SESSION_QUICK_START_REACTION_MESSAGE_LINK', reactionMessageLink);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_REACTION_EMOJI', requiredReactionEmoji);
      data.rewardAmount = reward;
      data.checkinButtonLabel = buttonLabel;
      data.requireReaction = requireReaction;
      data.reactionMessageLink = reactionMessageLink;
      data.requiredReactionEmoji = requiredReactionEmoji;
    } else if (match[1] === 'session_actions') {
      const parsed = require('./customPanels').parsePanelButtons(
        ctx.db,
        interaction.guildId,
        interaction.fields.getTextInputValue('actions'),
      );
      if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
      for (const button of parsed.buttons) {
        const emojiError = await validateEmojiAvailability(interaction.guild, button.emoji);
        if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
      }
      const hasReviewAction = parsed.buttons.some((button) => (
        button.type === 'feature' && button.value === 'review'
      ));
      const fixedButtons = 1 + Number(Boolean(data.buttonUrl))
        + Number(Boolean(data.reviewEnabled && !hasReviewAction));
      if (parsed.buttons.length + fixedButtons > 25) {
        return interaction.reply({ content: 'Quick Start supports at most 25 buttons in total, including check-in/reward and link buttons.', ephemeral: true });
      }
      setConfigValue(ctx.db, 'SESSION_QUICK_START_EXTRA_BUTTONS', parsed.buttons.map((button) => ({
        label: button.label,
        emoji: button.emoji,
        style: button.style,
        action_type: button.type,
        action_value: button.value,
      })));
    } else {
      const url = interaction.fields.getTextInputValue('url').trim();
      const label = interaction.fields.getTextInputValue('label').trim();
      const emoji = interaction.fields.getTextInputValue('emoji').trim();
      if ((url && !isHttpsUrl(url)) || label.length > 80 || (url && !label)) {
        return interaction.reply({ content: 'Use a valid HTTPS URL and a non-empty link label (up to 80 characters).', ephemeral: true });
      }
      try {
        if (emoji) new ButtonBuilder().setEmoji(emoji).toJSON();
      } catch {
        return interaction.reply({ content: 'Enter a valid Discord emoji for the link button.', ephemeral: true });
      }
      const emojiError = await validateEmojiAvailability(interaction.guild, emoji);
      if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
      setConfigValue(ctx.db, 'SESSION_QUICK_START_BUTTON_URL', url || null);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_BUTTON_URL_LABEL', label);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_BUTTON_URL_EMOJI', emoji);
      data.buttonUrl = url || null;
      data.buttonUrlLabel = label;
      data.buttonUrlEmoji = emoji;
    }
    saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    return interaction.update(normalizeEditorV2Payload(interaction, draft, editorPreview(draft, ctx.db)));
  }
  if (match[1] === 'review') {
    if (!reviewablePanelKeys.has(draft.panel_key)) {
      return interaction.reply({ content: 'This panel does not support review ratings.', ephemeral: true });
    }
    const enabledInput = interaction.fields.getTextInputValue('enabled').trim().toLowerCase();
    const buttonLabel = interaction.fields.getTextInputValue('button-label').trim();
    const buttonEmoji = interaction.fields.getTextInputValue('button-emoji').trim();
    const ratingEmojis = interaction.fields.getTextInputValue('rating-emojis').split('|').map((emoji) => emoji.trim());
    const successEmoji = interaction.fields.getTextInputValue('success-emoji').trim();
    if (!['yes', 'no'].includes(enabledInput) || buttonLabel.length > 80
      || ratingEmojis.length !== 2 || !validateReviewEmoji(buttonEmoji)
      || !validateReviewEmoji(ratingEmojis[0]) || !validateReviewEmoji(ratingEmojis[1])
      || !validateReviewEmoji(successEmoji)) {
      return interaction.reply({
        content: 'Enter yes or no, an optional label up to 80 characters, and valid Unicode/custom emojis. The rating symbols must be two emojis separated by |.',
        ephemeral: true,
      });
    }
    for (const emoji of [buttonEmoji, ...ratingEmojis, successEmoji]) {
      const emojiError = await validateEmojiAvailability(interaction.guild, emoji);
      if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
    }
    const now = new Date().toISOString();
    ctx.db.prepare(`
      INSERT INTO panel_review_settings
        (guild_id, panel_key, enabled, button_label, button_emoji, filled_emoji,
         empty_emoji, success_emoji, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, panel_key) DO UPDATE SET
        enabled = excluded.enabled,
        button_label = excluded.button_label,
        button_emoji = excluded.button_emoji,
        filled_emoji = excluded.filled_emoji,
        empty_emoji = excluded.empty_emoji,
        success_emoji = excluded.success_emoji,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(interaction.guildId, draft.panel_key, Number(enabledInput === 'yes'), buttonLabel,
      buttonEmoji, ratingEmojis[0], ratingEmojis[1], successEmoji, interaction.user.id, now);
    if (draft.panel_key === 'session_quick_start') {
      draft.data.reviewEnabled = enabledInput === 'yes';
      saveDraft(ctx.db, draft.draft_id, interaction.user.id, draft.data);
    }
    await editEditorReply(interaction, draft, {
      content: `${draft.panel_key} review rating settings saved. Updating the published panel…`,
      embeds: [],
      components: [],
    });
    let refreshed = { refreshed: false };
    try { refreshed = await refreshExistingPanel(interaction.client, ctx.db, draft.panel_key, draft.data); }
    catch (error) { console.error(`Could not refresh ${draft.panel_key} review rating settings:`, error); }
    return editEditorReply(interaction, draft, {
      content: `${draft.panel_key} review rating settings saved.${refreshed.refreshed
        ? ' The published panel was updated.'
        : ' The change will appear the next time this panel is published.'}`,
      embeds: [],
      components: [],
    });
  }
  if (match[1] === 'role_gate') {
    if (!reactionGatePanelKeys.has(draft.panel_key)) {
      return interaction.reply({ content: 'This panel does not support role-gated actions.', ephemeral: true });
    }
    const roleId = interaction.fields.getTextInputValue('role-id').trim();
    const actionToken = interaction.fields.getTextInputValue('action').trim();
    const buttonLabel = interaction.fields.getTextInputValue('button-label').trim();
    const buttonEmoji = interaction.fields.getTextInputValue('button-emoji').trim();
    const emojiError = await validateEmojiAvailability(interaction.guild, buttonEmoji);
    if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
    const parsed = require('./customPanels').parseRoleGateAction(
      ctx.db, interaction.guildId, `role_gate:${roleId};${actionToken}`,
    );
    if (!parsed || !buttonLabel || buttonLabel.length > 80 || buttonEmoji.length > 100) {
      return interaction.reply({
        content: 'Enter a valid required role ID, a supported protected action, and a button label up to 80 characters.',
        ephemeral: true,
      });
    }
    try {
      const testButton = new ButtonBuilder()
        .setCustomId('gv:panel_editor:role_gate_validate')
        .setLabel(buttonLabel)
        .setStyle(ButtonStyle.Primary);
      if (buttonEmoji) testButton.setEmoji(buttonEmoji);
      testButton.toJSON();
    } catch {
      return interaction.reply({ content: 'Enter a valid Unicode or custom Discord emoji.', ephemeral: true });
    }
    const now = new Date().toISOString();
    ctx.db.prepare(`
      INSERT INTO panel_role_gate_actions
        (guild_id, panel_key, role_id, action_token, button_label, button_emoji, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id, panel_key) DO UPDATE SET
        role_id = excluded.role_id,
        action_token = excluded.action_token,
        button_label = excluded.button_label,
        button_emoji = excluded.button_emoji,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(interaction.guildId, draft.panel_key, roleId, actionToken, buttonLabel, buttonEmoji,
      interaction.user.id, now);
    await editEditorReply(interaction, draft, {
      content: `${draft.panel_key} role-gated action saved. Updating the published panel…`,
      embeds: [],
      components: [],
    });
    let refreshed = { refreshed: false };
    try { refreshed = await refreshExistingPanel(interaction.client, ctx.db, draft.panel_key, draft.data); }
    catch (error) { console.error(`Could not refresh ${draft.panel_key} role gate:`, error); }
    return editEditorReply(interaction, draft, {
      content: `${draft.panel_key} role-gated action saved.${refreshed.refreshed
        ? ' The published panel was updated.'
        : ' The change will appear the next time this panel is published.'}`,
      embeds: [],
      components: [],
    });
  }
  if (match[1] === 'social_like') {
    if (!['social_update', 'social_update_tiktok', 'social_update_twitch'].includes(draft.panel_key)) {
      return interaction.reply({ content: 'This action is only available for social update panels.', ephemeral: true });
    }
    const rawReward = interaction.fields.getTextInputValue('reward').trim();
    const reward = Number(rawReward);
    if (!/^[1-9]\d*$/.test(rawReward) || !Number.isSafeInteger(reward) || reward > 1_000_000_000) {
      return interaction.reply({ content: 'Enter a whole-number reward from $1 to $1,000,000,000.', ephemeral: true });
    }
    const reply = interaction.fields.getTextInputValue('reply').trim();
    if (!reply || reply.length > 500) {
      return interaction.reply({ content: 'Enter a thank-you reply of 1 to 500 characters.', ephemeral: true });
    }
    const buttonEmoji = interaction.fields.getTextInputValue('button-emoji').trim();
    const buttonLabel = interaction.fields.getTextInputValue('button-label').trim();
    if (!buttonLabel && !buttonEmoji) {
      return interaction.reply({ content: 'Enter an emoji for the like button.', ephemeral: true });
    }
    if (buttonLabel.length > 80) {
      return interaction.reply({ content: 'The optional button label must be 80 characters or fewer.', ephemeral: true });
    }
    const emojiError = await validateEmojiAvailability(interaction.guild, buttonEmoji);
    if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
    try {
      const button = new ButtonBuilder()
        .setCustomId('gv:panel_editor:like_emoji_validate')
        .setStyle(ButtonStyle.Primary)
        .setEmoji(buttonEmoji);
      if (buttonLabel) button.setLabel(buttonLabel);
      button.toJSON();
    } catch {
      return interaction.reply({ content: 'Enter a valid Discord emoji and an optional label up to 80 characters.', ephemeral: true });
    }
    const platform = draft.panel_key === 'social_update'
      ? 'youtube'
      : draft.panel_key === 'social_update_tiktok' ? 'tiktok' : 'twitch';
    setConfigValue(ctx.db, 'SOCIAL_LIKE_REWARD', reward);
    setConfigValue(ctx.db, socialLikeReplyKey(platform), reply);
    const buttonKeys = socialLikeButtonSettingKeys(platform);
    setConfigValue(ctx.db, buttonKeys.emoji, buttonEmoji);
    setConfigValue(ctx.db, buttonKeys.label, buttonLabel);
    return interaction.update(normalizeEditorV2Payload(interaction, draft, editorPreview(draft, ctx.db)));
  }
  if (match[1] === 'reaction_gate') {
    if (!reactionGatePanelKeys.has(draft.panel_key)) {
      return interaction.reply({ content: 'This panel does not support a reaction-gate button.', ephemeral: true });
    }
    const messageLink = interaction.fields.getTextInputValue('message-link').trim();
    const requiredEmoji = interaction.fields.getTextInputValue('reaction').trim();
    const destinationPanelId = interaction.fields.getTextInputValue('panel-id').trim();
    const buttonLabel = interaction.fields.getTextInputValue('button-label').trim();
    const buttonEmoji = interaction.fields.getTextInputValue('button-emoji').trim();
    const emojiError = await validateEmojiAvailability(interaction.guild, buttonEmoji);
    if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
    const requiredEmojiError = await validateEmojiAvailability(interaction.guild, requiredEmoji);
    if (requiredEmojiError) return interaction.reply({ content: requiredEmojiError, ephemeral: true });
    if (!messageLink && !requiredEmoji && !destinationPanelId) {
      ctx.db.prepare('DELETE FROM panel_reaction_gate_actions WHERE guild_id = ? AND panel_key = ?')
        .run(interaction.guildId, draft.panel_key);
    } else {
      const action = `reaction_gate:${messageLink};${requiredEmoji};${destinationPanelId}`;
      if (messageLink.length > 512 || !buttonLabel || buttonLabel.length > 80 || buttonEmoji.length > 100
        || !require('./customPanels').parseReactionGateAction(ctx.db, interaction.guildId, action)) {
        return interaction.reply({
          content: 'Enter a same-server Discord message link, exact valid emoji, active Custom Panel ID, and a button label up to 80 characters. Leave the message link, reaction, and panel ID blank to remove the gate.',
          ephemeral: true,
        });
      }
      try {
        const testButton = new ButtonBuilder().setCustomId('gv:reaction_gate:validate')
          .setLabel(buttonLabel).setStyle(ButtonStyle.Primary);
        if (buttonEmoji) testButton.setEmoji(buttonEmoji);
        testButton.toJSON();
      } catch {
        return interaction.reply({ content: 'Enter a valid button label and Unicode or custom Discord emoji.', ephemeral: true });
      }
      const now = new Date().toISOString();
      ctx.db.prepare(`
        INSERT INTO panel_reaction_gate_actions
          (guild_id, panel_key, message_link, required_emoji, destination_panel_id,
           button_label, button_emoji, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, panel_key) DO UPDATE SET
          message_link = excluded.message_link,
          required_emoji = excluded.required_emoji,
          destination_panel_id = excluded.destination_panel_id,
          button_label = excluded.button_label,
          button_emoji = excluded.button_emoji,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `).run(interaction.guildId, draft.panel_key, messageLink, requiredEmoji, destinationPanelId,
        buttonLabel, buttonEmoji, interaction.user.id, now);
    }
    await editEditorReply(interaction, draft, {
      content: `${draft.panel_key} reaction-gate action saved. Updating the published panel…`,
      embeds: [],
      components: [],
    });
    let refreshed = { refreshed: false, reason: 'no-existing-panel' };
    try { refreshed = await refreshExistingPanel(interaction.client, ctx.db, draft.panel_key, draft.data); }
    catch (error) { console.error(`Could not refresh ${draft.panel_key} reaction-gate action:`, error.message); }
    const note = refreshed.refreshed
      ? ' The published panel was updated.'
      : ' The change is saved and will appear the next time this panel is published.';
    return editEditorReply(interaction, draft, {
      content: `${draft.panel_key} reaction-gate action saved.${note}`,
      embeds: [],
      components: [],
    });
  }
  if (match[1] === 'text') {
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    if (title.length > 256 || description.length > 4096
      || (title.length === 0 && !['business_hub', 'business_listing'].includes(draft.panel_key))) {
      return interaction.reply({ content: 'Panel title or description is invalid.', ephemeral: true });
    }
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
    } else if (draft.panel_key === 'welcome') {
      Object.assign(data, {
        title,
        description,
        footerText: interaction.fields.getTextInputValue('footer').trim(),
        authorText: interaction.fields.getTextInputValue('author').trim(),
        buttonLabels: [],
      });
    } else if (['business_hub', 'business_listing', 'business_open'].includes(draft.panel_key)) {
      Object.assign(data, {
        title,
        description,
        footerText: interaction.fields.getTextInputValue('footer').trim(),
        authorText: interaction.fields.getTextInputValue('author').trim(),
        businessInfoTemplate: ['business_listing', 'business_open'].includes(draft.panel_key)
          ? interaction.fields.getTextInputValue('business_info').trim()
          : data.businessInfoTemplate,
      });
    } else {
      const buttonText = interaction.fields.getTextInputValue('buttons').trim();
      const buttonLabels = buttonText ? buttonText.split('\n').map((line) => {
        const [label = '', emoji = ''] = line.split('|');
        return { label: label.trim().slice(0, 80), emoji: emoji.trim().slice(0, 100) };
      }) : [];
      if (buttonLabels.some((item) => !item.label)) return interaction.reply({ content: 'Each button override line must include a label before the optional |emoji.', ephemeral: true });
      for (const item of buttonLabels) {
        const emojiError = await validateEmojiAvailability(interaction.guild, item.emoji);
        if (emojiError) return interaction.reply({ content: emojiError, ephemeral: true });
      }
      for (const item of buttonLabels) {
        if (!item.emoji) continue;
        try {
          new ButtonBuilder()
            .setCustomId('gv:panel_editor:emoji_validate')
            .setLabel(item.label)
            .setStyle(ButtonStyle.Primary)
            .setEmoji(item.emoji)
            .toJSON();
        } catch {
          return interaction.reply({ content: 'Each button emoji must be a valid Unicode or custom Discord emoji.', ephemeral: true });
        }
      }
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
    if (draft.panel_key === 'business_listing') {
      const businessId = draft.data.currentBusinessId;
      const business = businessId
        ? ctx.db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
          .get(businessId, config.SERVER_ID)
        : null;
      if (!business) {
        return interaction.reply({ content: 'Select a business in the Listing Editor before changing its images.', ephemeral: true });
      }
      const bannerUrl = interaction.fields.getTextInputValue('banner').trim();
      const logoUrl = interaction.fields.getTextInputValue('logo').trim();
      if (!logoUrl) {
        return interaction.reply({ content: 'A logo HTTPS URL is required for a business listing.', ephemeral: true });
      }
      if (!isHttpsUrl(logoUrl)) {
        return interaction.reply({ content: 'The business logo must use a valid public HTTPS URL.', ephemeral: true });
      }
      if (bannerUrl && !isHttpsUrl(bannerUrl)) {
        return interaction.reply({ content: 'The business header image must use a valid public HTTPS URL or be left blank.', ephemeral: true });
      }
      ctx.db.prepare(`
        UPDATE businesses
        SET banner_url = ?, logo_url = ?, banner_position = ?, revision = revision + 1, updated_at = ?
        WHERE business_id = ? AND guild_id = ?
      `).run(bannerUrl, logoUrl, draft.data.headerImagePosition === 'bottom' ? 'bottom' : 'top', new Date().toISOString(), businessId, config.SERVER_ID);
      data.headerImageUrl = bannerUrl;
      data.headerImageAltText = bannerUrl ? (data.headerImageAltText || `${business.name} header image`) : '';
      saveDraft(ctx.db, draft.draft_id, interaction.user.id, data);
      const preview = editorPreview({ ...draft, data }, ctx.db);
      return interaction.reply({
        ...preview,
        flags: (preview.flags ?? 0) | MessageFlags.Ephemeral,
        content: `${preview.content ? `${preview.content}\n` : ''}Business header and logo saved. Choose Save & Update Listings to refresh/publish.`,
      });
    }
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
    if (draft.panel_key === 'session_quick_start') {
      const endedImage = String(interaction.fields.getTextInputValue('ended-image') ?? '').trim();
      const endedAlt = String(interaction.fields.getTextInputValue('ended-alt') ?? '').trim();
      if (endedAlt.length > 1000) return interaction.reply({ content: 'Session-ended image alt text must be 1,000 characters or fewer.', ephemeral: true });
      if (endedImage && !isHttpsUrl(endedImage)) return interaction.reply({ content: 'The session-ended image must use a valid HTTPS URL.', ephemeral: true });
      data.endedImageUrl = endedImage;
      data.endedImageAltText = endedImage ? endedAlt : '';
      setConfigValue(ctx.db, 'SESSION_QUICK_START_ENDED_IMAGE_URL', endedImage || null);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_ENDED_IMAGE_ALT_TEXT', data.endedImageAltText);
    }
    if (image && !isHttpsUrl(image)) return interaction.reply({ content: 'Enter a valid HTTPS image URL or a sticker ID from this server.', ephemeral: true });
    data.headerImageUrl = image;
    data.headerImageAltText = image ? altText : '';
    if (draft.panel_key === 'session_quick_start') {
      data.imageUrl = image || null;
      setConfigValue(ctx.db, 'SESSION_QUICK_START_IMAGE_URL', data.imageUrl);
      setConfigValue(ctx.db, 'SESSION_QUICK_START_IMAGE_ALT_TEXT', data.headerImageAltText);
    }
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
  const preview = editorPreview({ ...draft, data }, ctx.db);
  return interaction.reply({
    ...preview,
    flags: (preview.flags ?? 0) | MessageFlags.Ephemeral,
  });
}

module.exports = {
  applyPanelCustomization,
  appendPanelReactionGateButton,
  appendPanelRoleGateButton,
  applyPanelButtonPosition,
  getPanelEditorConfig,
  normalizeEditorV2Payload,
  ensurePanelHeader,
  removeStoredPanelHeader,
  refreshExistingPanel,
  openPanelEditor,
  persistPanelEditorCheckpoint,
  panelEditorStatus,
  panelEditorStatusEmbeds,
  listPanelEditorCheckpoints,
  restorePanelEditorCheckpoint,
  handlePanelEditorButton,
  handlePanelEditorChannelSelect,
  handlePermanentRoleGateButton,
  openPanelEditorForPanel,
  handlePanelEditorCommand,
  handlePanelEditorModal,
  handlePanelEditorSelect,
  panelDefinitions,
  editorPreview,
  renderPanelPayload,
  interpolatePanelText,
  renderPanelEmbed,
};
