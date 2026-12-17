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

function makeSessionButtons(sessionId, defaults = getSessionQuickStartDefaultsFromConfig()) {
  const buttons = [];
  if (defaults.joinEnabled !== false) {
    buttons.push(new ButtonBuilder().setCustomId(`gv:session_join:${sessionId}`).setLabel(defaults.buttonLabel).setEmoji(defaults.buttonEmoji).setStyle(ButtonStyle.Primary));
  }
  if (defaults.buttonUrl) {
    const linkButton = new ButtonBuilder().setLabel(defaults.buttonUrlLabel).setStyle(ButtonStyle.Link).setURL(defaults.buttonUrl);
    if (defaults.buttonUrlEmoji) linkButton.setEmoji(defaults.buttonUrlEmoji);
    buttons.push(linkButton);
  }
  if (Number.isSafeInteger(defaults.rewardAmount) && defaults.rewardAmount > 0 && defaults.rewardAmount <= 1_000_000_000) {
    buttons.push(new ButtonBuilder()
      .setCustomId(`gv:session_reward:${sessionId}`)
      .setLabel(`Claim $${new Intl.NumberFormat('en-US').format(defaults.rewardAmount)}`)
      .setEmoji('💵')
      .setStyle(ButtonStyle.Success));
  }
  const extraButtons = Array.isArray(defaults.extraButtons) ? defaults.extraButtons.slice(0, 20) : [];
  for (const [index, button] of extraButtons.entries()) {
    const type = String(button.type || (button.url ? 'link' : 'reply')).toLowerCase();
    const label = String(button.label || 'Open').slice(0, 80);
    let extra;
    if (type === 'link' && /^https:\/\/[^ ]+$/i.test(String(button.url || button.target || ''))) {
      extra = new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(button.url || button.target);
    } else if (type === 'reward') {
      const amount = Number(button.amount ?? button.target);
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000_000) continue;
      extra = new ButtonBuilder()
        .setCustomId(`gv:session_extra_reward:${sessionId}:${amount}:${index}`)
        .setLabel(label || `Claim $${new Intl.NumberFormat('en-US').format(amount)}`)
        .setStyle(ButtonStyle.Success);
    } else if (type === 'economy') {
      const action = String(button.target || '').toLowerCase();
      const economyIds = {
        wallet: 'gv:economy:wallet',
        work: 'gv:economy:work',
        bank: 'gv:economy:bank',
        shop: 'gv:economy:shop',
        games: 'gv:economy:games',
        leaderboard: 'gv:economy:leaderboard',
        transactions: 'gv:economy:transactions',
      };
      if (!economyIds[action]) continue;
      extra = new ButtonBuilder().setCustomId(economyIds[action]).setLabel(label).setStyle(ButtonStyle.Primary);
    } else if (type === 'custom' && String(button.target || '').length <= 100) {
      extra = new ButtonBuilder()
        .setCustomId(button.target)
        .setLabel(label)
        .setStyle(['secondary', 'success', 'danger'].includes(button.style) ? ({
          secondary: ButtonStyle.Secondary,
          success: ButtonStyle.Success,
          danger: ButtonStyle.Danger,
        }[button.style]) : ButtonStyle.Primary);
    } else {
      extra = new ButtonBuilder()
        .setCustomId(`gv:session_action:${sessionId}:${index}`)
        .setLabel(label)
        .setStyle(['secondary', 'success', 'danger'].includes(button.style) ? ({
          secondary: ButtonStyle.Secondary,
          success: ButtonStyle.Success,
          danger: ButtonStyle.Danger,
        }[button.style]) : ButtonStyle.Primary);
    }
    if (extra && button.emoji) {
      try { extra.setEmoji(button.emoji); } catch {}
    }
    if (extra) buttons.push(extra);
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

function getSessionQuickStartDefaultsFromConfig() {
  return {
    name: config.SESSION_QUICK_START_NAME ?? 'Greenville RP Session',
    titleTemplate: config.SESSION_QUICK_START_TITLE ?? '🎙️ GV GR • {{name}}',
    description: config.SESSION_QUICK_START_DESCRIPTION ?? 'A new Greenville RP session is now live. Staff can join using the button below.',
    imageUrl: null,
    color: config.EMBED_COLORS.info,
    footer: 'GREENVILLE ROLEPLAY • Staff can join this active session below',
    buttonLabel: 'Join Session',
    buttonEmoji: '🎙️',
    buttonUrl: null,
    buttonUrlLabel: 'Open Greenville RP',
    buttonUrlEmoji: '🎮',
    rewardAmount: 50,
    joinEnabled: true,
  };
}

function getSessionQuickStartDefaults(db) {
  const defaults = getSessionQuickStartDefaultsFromConfig();
  const rawExtraButtons = getConfigValue(db, 'SESSION_QUICK_START_EXTRA_BUTTONS');
  let extraButtons = [];
  if (Array.isArray(rawExtraButtons)) extraButtons = rawExtraButtons;
  else if (typeof rawExtraButtons === 'string') {
    try { extraButtons = JSON.parse(rawExtraButtons); } catch { extraButtons = []; }
  }
  const saved = {
    name: getConfigValue(db, 'SESSION_QUICK_START_NAME'),
    titleTemplate: getConfigValue(db, 'SESSION_QUICK_START_TITLE'),
    description: getConfigValue(db, 'SESSION_QUICK_START_DESCRIPTION'),
    imageUrl: getConfigValue(db, 'SESSION_QUICK_START_IMAGE_URL'),
    colorHex: getConfigValue(db, 'SESSION_QUICK_START_COLOR'),
    footer: getConfigValue(db, 'SESSION_QUICK_START_FOOTER'),
    buttonLabel: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_LABEL'),
    buttonEmoji: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_EMOJI'),
    buttonUrl: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL'),
    buttonUrlLabel: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL_LABEL'),
    buttonUrlEmoji: getConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL_EMOJI'),
    rewardAmount: getConfigValue(db, 'SESSION_QUICK_START_REWARD_AMOUNT'),
    dividerEnabled: getConfigValue(db, 'SESSION_QUICK_START_DIVIDER_ENABLED'),
    joinEnabled: getConfigValue(db, 'SESSION_QUICK_START_JOIN_ENABLED'),
  };
  const colorHex = saved.colorHex ?? `#${defaults.color.toString(16).padStart(6, '0')}`;
  const color = /^#?[0-9a-f]{6}$/i.test(colorHex) ? Number.parseInt(colorHex.replace(/^#/, ''), 16) : defaults.color;
  const rewardAmount = saved.rewardAmount === null ? defaults.rewardAmount : Number(saved.rewardAmount);
  return {
    name: saved.name ?? defaults.name,
    titleTemplate: typeof saved.titleTemplate === 'string' ? saved.titleTemplate : defaults.titleTemplate,
    description: saved.description ?? defaults.description,
    imageUrl: saved.imageUrl ?? defaults.imageUrl,
    color,
    colorHex,
    footer: saved.footer ?? defaults.footer,
    buttonLabel: saved.buttonLabel ?? defaults.buttonLabel,
    buttonEmoji: saved.buttonEmoji ?? defaults.buttonEmoji,
    buttonUrl: saved.buttonUrl ?? defaults.buttonUrl,
    buttonUrlLabel: saved.buttonUrlLabel ?? defaults.buttonUrlLabel,
    buttonUrlEmoji: saved.buttonUrlEmoji ?? defaults.buttonUrlEmoji,
    rewardAmount: Number.isSafeInteger(rewardAmount) && rewardAmount >= 0 ? rewardAmount : defaults.rewardAmount,
    extraButtons: extraButtons.filter((button) => button && (button.type || button.url)).slice(0, 20),
    dividerEnabled: saved.dividerEnabled === true,
    joinEnabled: saved.joinEnabled !== false,
  };
}

async function configureSessionQuickStart(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const options = interaction.options;
  const imageUrl = options.getString('image-url');
  const removeImage = options.getBoolean('remove-image') === true;
  const buttonUrl = options.getString('button-url');
  const removeButtonUrl = options.getBoolean('remove-button-url') === true;
  const rewardAmount = options.getInteger('reward-amount');
  const joinEnabled = options.getBoolean('join-enabled');
  if (imageUrl && removeImage) return interaction.reply({ content: 'Choose a new image URL or remove the saved image, not both.', ephemeral: true });
  if (imageUrl && !/^https:\/\//i.test(imageUrl)) return interaction.reply({ content: 'The session image must use an HTTPS URL.', ephemeral: true });
  if (buttonUrl && removeButtonUrl) return interaction.reply({ content: 'Choose a new button URL or remove the saved link button, not both.', ephemeral: true });
  if (buttonUrl && !validHttpsUrl(buttonUrl.trim())) return interaction.reply({ content: 'The Quick Start link button must use a valid HTTPS URL.', ephemeral: true });
  if (rewardAmount !== null && (!Number.isSafeInteger(rewardAmount) || rewardAmount < 0 || rewardAmount > 1_000_000_000)) {
    return interaction.reply({ content: 'Set the join reward to a whole-number amount from $0 to $1,000,000,000; $0 disables it.', ephemeral: true });
  }
  const color = options.getString('color');
  if (color && !/^#?[0-9a-f]{6}$/i.test(color)) return interaction.reply({ content: 'Enter a six-digit HEX color, such as #36A765.', ephemeral: true });
  const buttonEmoji = options.getString('button-emoji');
  if (buttonEmoji) {
    try { new ButtonBuilder().setEmoji(buttonEmoji).toJSON(); }
    catch { return interaction.reply({ content: 'Enter a valid Discord emoji for the join button.', ephemeral: true }); }
  }
  const buttonUrlEmoji = options.getString('button-url-emoji');
  if (buttonUrlEmoji) {
    try { new ButtonBuilder().setEmoji(buttonUrlEmoji).toJSON(); }
    catch { return interaction.reply({ content: 'Enter a valid Discord emoji for the Quick Start link button.', ephemeral: true }); }
  }
  const buttonUrlLabel = options.getString('button-url-label');
  if (buttonUrlLabel !== null && !buttonUrlLabel.trim()) {
    return interaction.reply({ content: 'The Quick Start link button label cannot be empty.', ephemeral: true });
  }
  const changes = [];
  for (const [option, key] of [
    ['name', 'SESSION_QUICK_START_NAME'],
    ['title', 'SESSION_QUICK_START_TITLE'],
    ['description', 'SESSION_QUICK_START_DESCRIPTION'],
    ['footer', 'SESSION_QUICK_START_FOOTER'],
    ['button-label', 'SESSION_QUICK_START_BUTTON_LABEL'],
    ['button-emoji', 'SESSION_QUICK_START_BUTTON_EMOJI'],
    ['button-url-label', 'SESSION_QUICK_START_BUTTON_URL_LABEL'],
    ['button-url-emoji', 'SESSION_QUICK_START_BUTTON_URL_EMOJI'],
  ]) {
    const value = options.getString(option);
    if (value !== null) changes.push([key, value.trim()]);
  }
  if (color) changes.push(['SESSION_QUICK_START_COLOR', color.startsWith('#') ? color.toUpperCase() : `#${color.toUpperCase()}`]);
  if (imageUrl) changes.push(['SESSION_QUICK_START_IMAGE_URL', imageUrl.trim()]);
  if (removeImage) changes.push(['SESSION_QUICK_START_IMAGE_URL', null]);
  if (buttonUrl) changes.push(['SESSION_QUICK_START_BUTTON_URL', buttonUrl.trim()]);
  if (removeButtonUrl) changes.push(['SESSION_QUICK_START_BUTTON_URL', null]);
  if (rewardAmount !== null) changes.push(['SESSION_QUICK_START_REWARD_AMOUNT', rewardAmount]);
  if (typeof joinEnabled === 'boolean') changes.push(['SESSION_QUICK_START_JOIN_ENABLED', joinEnabled]);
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
  const rewardAmount = Number.isSafeInteger(defaults.rewardAmount)
    && defaults.rewardAmount > 0 && defaults.rewardAmount <= 1_000_000_000
    ? defaults.rewardAmount
    : 0;
  const sessionId = ctx.db.transaction(() => {
    if (ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) return null;
    const result = ctx.db.prepare(`
      INSERT INTO sessions (name, description, host_id, host_name, started_at, reward_amount)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(name, description, host.id, host.user.username, now, rewardAmount);
    const id = Number(result.lastInsertRowid);
    ctx.db.prepare('INSERT INTO session_participants (session_id, user_id, username, joined_at) VALUES (?, ?, ?, ?)')
      .run(id, host.id, host.user.username, now);
    return id;
  })();
  if (!sessionId) return interaction.reply({ content: 'Another RP session is already active. End it before starting a new one.', ephemeral: true });

  const liveDetails = `${description ? `${description}\n\n` : ''}**SESSION LIVE**\n\n👤 **Host**\n<@${host.id}>\n\n🕒 **Started**\n${unixTime(now)}\n\n🆔 **Session**\n#${sessionId}${rewardAmount ? `\n\n💵 Use **Claim $${new Intl.NumberFormat('en-US').format(rewardAmount)}** for a one-time session reward.` : ''}`;
  const quickDescription = defaults.dividerEnabled
    ? `${description || ' '}\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━`
    : (description || ' ');
  const titleTemplate = String(defaults.titleTemplate ?? '🎙️ GV GR • {{name}}');
  const title = titleTemplate.replace(/\{\{\s*name\s*\}\}/gi, name).trim() || name;
  const checkedIn = ctx.db.prepare('SELECT COUNT(*) AS count FROM session_participants WHERE session_id = ?').get(sessionId).count;
  const footer = `${defaults.footer || 'GV GR • RP Session'} • ${checkedIn} checked in`;
  const embed = makeEmbed(defaults.color, title, quickStart ? quickDescription : liveDetails)
    .setFooter({ text: footer })
    .setTimestamp(new Date(now));
  if (defaults.imageUrl) embed.setImage(defaults.imageUrl);
  if (interaction.guild?.iconURL()) embed.setAuthor({ name: 'GV GR • GREENVILLE ROLEPLAY', iconURL: interaction.guild.iconURL() });
  const channelId = getConfigValue(ctx.db, 'SESSION_CHANNEL_ID');
  let message;
  if (channelId) {
    try {
      const channel = await interaction.client.channels.fetch(channelId);
      if (channel?.isTextBased() && channel.send) message = await channel.send({ embeds: [embed], components: makeSessionButtons(sessionId, defaults) });
    } catch (error) {
      console.error('Could not announce the RP session:', error.message);
    }
  }
  if (message) {
    ctx.db.prepare('UPDATE sessions SET channel_id = ?, message_id = ? WHERE id = ?').run(message.channelId, message.id, sessionId);
  }

  await logStaffAction(interaction.client, ctx.db, {
    embeds: [makeEmbed(config.EMBED_COLORS.info, '🎙️ RP Session Started', `**${name}** • Host: <@${host.id}>\nStarted: ${unixTime(now)}\nSession #${sessionId}`)],
  });
  return interaction.reply({
    content: message ? `Session #${sessionId} started in <#${message.channelId}>.`
      : `Session #${sessionId} was saved, but I could not announce it. Configure SESSION_CHANNEL_ID and check my channel permissions.`,
    ephemeral: true,
  });
}

async function handleSessionPanelButton(interaction, ctx) {
  const extraRewardMatch = interaction.customId.match(/^gv:session_extra_reward:(\d{1,12}):(\d{1,10}):(\d{1,2})$/);
  if (extraRewardMatch) {
    const sessionId = Number(extraRewardMatch[1]);
    const amount = Number(extraRewardMatch[2]);
    const buttonIndex = Number(extraRewardMatch[3]);
    const session = ctx.db.prepare("SELECT id, name FROM sessions WHERE id = ? AND status = 'active'").get(sessionId);
    if (!session) return interaction.reply({ content: 'This reward is no longer available because the session ended.', ephemeral: true });
    const existing = ctx.db.prepare(`
      SELECT 1 FROM session_extra_reward_claims
      WHERE session_id = ? AND button_index = ? AND user_id = ?
    `).get(sessionId, buttonIndex, interaction.user.id);
    if (existing) return interaction.reply({ content: 'You have already claimed this session reward button.', ephemeral: true });
    const now = new Date().toISOString();
    const result = ctx.db.transaction(() => {
      const economy = require('./economy');
      const account = economy.getWallet(ctx.db, interaction.user.id, now);
      const walletAfter = account.wallet_balance + amount;
      if (!Number.isSafeInteger(walletAfter)) return { ok: false };
      ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
        .run(walletAfter, account.lifetime_earnings + amount, interaction.user.id);
      economy.recordEconomyTransaction(ctx.db, {
        userId: interaction.user.id,
        type: 'session_extra_reward',
        amount,
        walletAfter,
        bankAfter: account.bank_balance,
        description: `Extra RP session reward: ${session.name}`,
        metadata: { sessionId, buttonIndex },
        idempotencyKey: `session_extra_reward:${sessionId}:${buttonIndex}:${interaction.user.id}`,
        now,
      });
      ctx.db.prepare(`
        INSERT INTO session_extra_reward_claims
          (session_id, button_index, user_id, amount, claimed_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(sessionId, buttonIndex, interaction.user.id, amount, now);
      return { ok: true, walletAfter };
    })();
    if (!result.ok) return interaction.reply({ content: 'Your wallet is at its safe balance limit.', ephemeral: true });
    const currencyName = require('./economy').getEconomySettings(ctx.db).currencyName;
    return interaction.reply({
      content: `You received **$${new Intl.NumberFormat('en-US').format(amount)} ${currencyName}**.`,
      ephemeral: true,
    });
  }
  const actionMatch = interaction.customId.match(/^gv:session_action:(\d{1,12}):(\d{1,2})$/);
  if (actionMatch) {
    const sessionId = Number(actionMatch[1]);
    const buttonIndex = Number(actionMatch[2]);
    const session = ctx.db.prepare("SELECT id FROM sessions WHERE id = ? AND status = 'active'").get(sessionId);
    if (!session) return interaction.reply({ content: 'This session action is no longer available.', ephemeral: true });
    const defaults = getSessionQuickStartDefaults(ctx.db);
    const button = defaults.extraButtons[buttonIndex];
    if (!button) return interaction.reply({ content: 'This button is no longer configured.', ephemeral: true });
    const type = String(button.type || 'reply');
    if (type === 'panel') {
      const payload = await require('./panelEditor').renderPanelPayload(ctx.db, button.target, interaction.client);
      return payload
        ? interaction.reply({ ...payload, ephemeral: true })
        : interaction.reply({ content: 'That panel is no longer available.', ephemeral: true });
    }
    if (type === 'form') {
      return require('./universalForms').openUniversalFormById(interaction, ctx, button.target);
    }
    if (type === 'dm') {
      try {
        await interaction.user.send({ content: button.target, allowedMentions: { parse: [] } });
        return interaction.reply({ content: 'I sent you a private message.', ephemeral: true });
      } catch {
        return interaction.reply({ content: 'I could not send you a DM. Check your server privacy settings.', ephemeral: true });
      }
    }
    if (type === 'custom') {
      return require('../buttons').handleButton(interaction, ctx);
    }
    return interaction.reply({ content: button.target || 'No action is configured for this button.', ephemeral: true, allowedMentions: { parse: [] } });
  }
  if (interaction.customId === 'gv:session_panel:quick-start') {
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
  if (interaction.customId === 'gv:session_panel:start') {
    const host = await fetchGuildMember(interaction.guild, interaction.user.id);
    if (!host || !getStaffRoleName(host, ctx.db)) {
      return interaction.reply({ content: 'Starting a GV GR session is available to configured staff members only.', ephemeral: true });
    }
    if (ctx.db.prepare("SELECT id FROM sessions WHERE status = 'active'").get()) {
      return interaction.reply({ content: 'An RP session is already active. End it before starting another.', ephemeral: true });
    }
    return interaction.showModal(makeSessionPanelModal(interaction.user.id, ctx.db));
  }
  if (interaction.customId === 'gv:session_panel:end') return endSession(interaction, ctx);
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

  const embed = makeEmbed(config.EMBED_COLORS.info, '🎙️ RP Session Ended',
    `**SESSION CONCLUDED**\n\n🎙️ **${session.name}**\n👤 **Host:** <@${session.host_id}>\n🕒 **Started:** ${unixTime(session.started_at)}\n🏁 **Ended:** ${unixTime(endedAt)}\n⏱️ **Duration:** ${formatDuration(durationSeconds)}`)
    .setFooter({ text: 'GREENVILLE ROLEPLAY • Session announcement' })
    .setTimestamp(new Date(endedAt));
  let originalUpdated = false;
  if (session.channel_id && session.message_id) {
    try {
      const channel = await interaction.client.channels.fetch(session.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(session.message_id) : null;
      if (message && message.author?.id === interaction.client.user?.id) {
        await message.edit({ embeds: [embed], components: [] });
        originalUpdated = true;
      }
    } catch (error) {
      console.error(`Could not update session #${session.id} announcement:`, error.message);
    }
  }
  if (!originalUpdated) {
    await sendToChannel(interaction.client, getConfigValue(ctx.db, 'SESSION_CHANNEL_ID'), { embeds: [embed] });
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
      if (!message || message.author?.id !== interaction.client.user?.id || !message.embeds?.[0]) {
        throw new Error('The active session announcement is missing or is not owned by this bot.');
      }
      const embed = EmbedBuilder.from(message.embeds[0]);
      const fields = [...(embed.data.fields ?? [])];
      const fieldIndex = fields.findIndex((field) => field.name === 'Players in game');
      const playerField = { name: 'Players in game', value: String(count), inline: true };
      if (fieldIndex === -1) fields.push(playerField);
      else fields[fieldIndex] = playerField;
      await message.edit({ embeds: [embed.setFields(fields)] });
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
  if (result.changes) {
    const fullSession = ctx.db.prepare('SELECT channel_id, message_id FROM sessions WHERE id = ?').get(sessionId);
    if (fullSession?.channel_id && fullSession.message_id) {
      try {
        const channel = await interaction.client.channels.fetch(fullSession.channel_id);
        const message = channel?.isTextBased() ? await channel.messages.fetch(fullSession.message_id) : null;
        if (message?.embeds?.[0]) {
          const count = ctx.db.prepare('SELECT COUNT(*) AS count FROM session_participants WHERE session_id = ?').get(sessionId).count;
          const defaults = getSessionQuickStartDefaults(ctx.db);
          const updatedEmbed = EmbedBuilder.from(message.embeds[0])
            .setFooter({ text: `${defaults.footer || 'GV GR • RP Session'} • ${count} checked in` });
          await message.edit({ embeds: [updatedEmbed], components: message.components });
        }
      } catch {}
    }
  }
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
  getSessionQuickStartDefaults,
  publishSessionAnnouncement,
  configureSessionQuickStart,
  submitSessionModal,
  claimSessionReward,
  handleSessionReward,
  setSessionPlayerCount,
};