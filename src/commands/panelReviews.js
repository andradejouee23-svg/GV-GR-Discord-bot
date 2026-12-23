const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const config = require('../../config');
const { parseDiscordEmoji } = require('../utils/emoji');

const reviewLimit = 5;
const defaultReviewSettings = {
  enabled: false,
  buttonLabel: 'Rate this panel',
  buttonEmoji: '👍',
  filledEmoji: '⭐',
  emptyEmoji: '☆',
  successEmoji: '🏆',
  displayStyle: 'stars',
};

function getPanelReviewSettings(db, guildId, panelKey) {
  const row = db.prepare(`
    SELECT * FROM panel_review_settings
    WHERE guild_id = ? AND panel_key = ?
  `).get(guildId, panelKey);
  return {
    enabled: Boolean(row?.enabled),
    buttonLabel: row?.button_label ?? defaultReviewSettings.buttonLabel,
    buttonEmoji: row?.button_emoji ?? defaultReviewSettings.buttonEmoji,
    filledEmoji: row?.filled_emoji ?? defaultReviewSettings.filledEmoji,
    emptyEmoji: row?.empty_emoji ?? defaultReviewSettings.emptyEmoji,
    successEmoji: row?.success_emoji ?? defaultReviewSettings.successEmoji,
    displayStyle: ['stars', 'bar'].includes(row?.display_style)
      ? row.display_style
      : defaultReviewSettings.displayStyle,
  };
}

function setPanelReviewDisplayStyle(db, guildId, panelKey, displayStyle, updatedBy) {
  if (!['stars', 'bar'].includes(displayStyle)) throw new Error('Choose a supported panel rating design.');
  db.prepare(`
    INSERT INTO panel_review_settings (guild_id, panel_key, display_style, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, panel_key) DO UPDATE SET
      display_style = excluded.display_style,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(guildId, panelKey, displayStyle, updatedBy, new Date().toISOString());
}

function getReviewCount(db, guildId, targetType, targetId) {
  return db.prepare(`
    SELECT COUNT(*) AS count FROM panel_review_votes
    WHERE guild_id = ? AND target_type = ? AND target_id = ?
  `).get(guildId, targetType, String(targetId)).count;
}

function reviewMeter(settings, count) {
  if (count >= reviewLimit) return settings.successEmoji;
  const symbols = `${settings.filledEmoji.repeat(count)}${settings.emptyEmoji.repeat(reviewLimit - count)}`;
  return settings.displayStyle === 'bar' ? `▰ ${symbols} ▰` : symbols;
}

function reviewLine(db, guildId, panelKey, targetType, targetId) {
  const settings = getPanelReviewSettings(db, guildId, panelKey);
  const count = getReviewCount(db, guildId, targetType, targetId);
  return `Rating: ${reviewMeter(settings, count)} (${Math.min(count, reviewLimit)}/${reviewLimit})`;
}

function reviewTemplateVariables(db, guildId, panelKey, targetType, targetId) {
  const settings = getPanelReviewSettings(db, guildId, panelKey);
  const count = getReviewCount(db, guildId, targetType, targetId);
  return {
    review_count: String(count),
    review_rating: reviewMeter(settings, count),
  };
}

function appendReviewFooter(embed, line) {
  const previous = embed.data.footer?.text ?? '';
  embed.setFooter({ text: [previous, line].filter(Boolean).join(' • ').slice(0, 2048) });
  return embed;
}

function reviewButton(db, guildId, panelKey, targetType, targetId, disabled = false) {
  const settings = getPanelReviewSettings(db, guildId, panelKey);
  const count = getReviewCount(db, guildId, targetType, targetId);
  const complete = count >= reviewLimit;
  const button = new ButtonBuilder()
    .setCustomId(`gv:panel_review:vote:${targetType}:${targetId}`)
    .setStyle(complete ? ButtonStyle.Success : ButtonStyle.Primary)
    .setDisabled(disabled || complete);
  const label = complete ? 'Rating Complete' : settings.buttonLabel;
  if (label) button.setLabel(label);
  const emoji = complete ? settings.successEmoji : settings.buttonEmoji;
  if (emoji) button.setEmoji(emoji);
  return button;
}

function appendReviewButton(db, guildId, panelKey, targetType, targetId, components = [], disabled = false) {
  const settings = getPanelReviewSettings(db, guildId, panelKey);
  if (!settings.enabled) return components;
  const button = reviewButton(db, guildId, panelKey, targetType, targetId, disabled);
  const customId = button.data.custom_id;
  if (components.some((row) => row.components?.some((component) => component.data?.custom_id === customId))) {
    return components;
  }
  const row = components.findLast((component) => component.components?.length < 5);
  if (row) row.addComponents(button);
  else if (components.length < 5) components.push(new ActionRowBuilder().addComponents(button));
  else throw new Error(`The ${panelKey} panel has no room for its review button.`);
  return components;
}

function validateReviewEmoji(value) {
  if (typeof value !== 'string' || !value || value.length > 100) return false;
  if (!parseDiscordEmoji(value)) return false;
  try {
    new ButtonBuilder()
      .setCustomId('gv:panel_review:validate')
      .setLabel('Rate')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(value)
      .toJSON();
    return true;
  } catch {
    return false;
  }
}

async function refreshRatedPanel(interaction, ctx, targetType, targetId) {
  const guildId = interaction.guildId ?? config.SERVER_ID;
  if (targetType === 'custom') {
    const panel = ctx.db.prepare(`
      SELECT * FROM custom_panels
      WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL
    `).get(targetId, guildId);
    if (!panel) throw new Error('The Custom Panel is no longer available.');
    return interaction.message.edit(require('./customPanels').panelPreviewPayload(ctx.db, panel));
  }
  if (targetType === 'session') {
    const session = ctx.db.prepare(`
      SELECT id, name, host_id, host_name, channel_id, message_id, started_at, panel_config_json, status,
        ended_at, duration_seconds, checkin_count, last_checkin_at
      FROM sessions WHERE id = ?
    `).get(Number(targetId));
    if (!session?.panel_config_json) throw new Error('The Quick Start session has no saved panel.');
    if (session.status === 'completed') {
      const operations = require('./operations');
      const components = interaction.message.components ?? [];
      const container = components.find((component) => (component.toJSON?.() ?? component).type === 17);
      const containerData = container?.toJSON?.() ?? container;
      const buttonPosition = containerData?.components?.some((component) => component.type === 1)
        ? 'inside'
        : container ? 'outside' : operations.getSessionQuickStartDefaults(ctx.db).buttonPosition;
      return interaction.message.edit(operations.sessionEndedPayload(ctx.db, session, { buttonPosition }));
    }
    const operations = require('./operations');
    const payload = operations.quickStartSessionPayload(
      ctx.db,
      session.id,
      JSON.parse(session.panel_config_json),
      session.checkin_count ?? 0,
      session.last_checkin_at,
      session.started_at,
    );
    return interaction.message.edit(payload);
  }
  if (targetType === 'giveaway') {
    const giveaway = ctx.db.prepare('SELECT * FROM giveaways WHERE giveaway_id = ? AND guild_id = ?')
      .get(targetId, guildId);
    if (!giveaway) throw new Error('The giveaway is no longer available.');
    const giveaways = require('./giveaways');
    const payload = giveaway.status === 'ended'
      ? giveaways.giveawayEndedPayload(ctx.db, giveaway, JSON.parse(giveaway.winners_json ?? '[]'))
      : giveaways.giveawayPayload(ctx.db, giveaway);
    return interaction.message.edit(payload);
  }
  if (targetType === 'permanent' && targetId === 'ticket_citation') {
    const result = await require('./tickets').refreshTicketMessages(interaction.client, ctx.db);
    if (!result.count) throw new Error('No public citation messages could be refreshed.');
    return result;
  }
  const panelEditor = require('./panelEditor');
  let payload;
  if (targetId === 'economy_leaderboard') {
    const pageButton = interaction.message.components
      .flatMap((component) => component.components ?? [])
      .find((component) => component.label?.startsWith('Page ')
        && /^gv:economy:public_leaderboard:page:\d+$/.test(component.customId ?? ''));
    payload = require('./economy').economyPublicLeaderboardPayload(ctx.db,
      Math.max(0, Number(pageButton?.label?.match(/^Page (\d+)\//)?.[1] ?? 1) - 1));
  } else if (targetId === 'shop') {
    const pageButton = interaction.message.components
      .flatMap((component) => component.components ?? [])
      .find((component) => component.label?.startsWith('Page ')
        && /^gv:economy:shop:page:\d+$/.test(component.customId ?? ''));
    payload = require('./economy').shopPagePayload(ctx.db,
      Math.max(0, Number(pageButton?.label?.match(/^Page (\d+)\//)?.[1] ?? 1) - 1));
  } else {
    payload = await panelEditor.renderPanelPayload(ctx.db, targetId, interaction.client);
  }
  if (!payload) throw new Error(`Could not rebuild the ${targetId} panel.`);
  delete payload.ephemeral;
  return interaction.message.edit(payload);
}

async function recordPanelReview(interaction, ctx, targetType, targetId) {
  const guildId = interaction.guildId ?? config.SERVER_ID;
  const panelKey = targetType === 'custom' ? targetId
    : targetType === 'session' ? 'session_quick_start'
      : targetType === 'giveaway' ? 'giveaway' : targetId;
  if (targetType === 'permanent' && !getPanelReviewSettings(ctx.db, guildId, panelKey).enabled) {
    return interaction.reply({ content: 'Reviews are not enabled for this panel.', ephemeral: true });
  }
  if (targetType === 'custom') {
    const configured = ctx.db.prepare(`
      SELECT 1 FROM custom_panel_buttons
      WHERE panel_id = ? AND action_type = 'feature' AND action_value = 'review'
      UNION ALL
      SELECT 1 FROM custom_panel_dropdowns d, json_each(d.options_json) o
      WHERE d.panel_id = ? AND json_extract(o.value, '$.action_type') = 'feature'
        AND json_extract(o.value, '$.action_value') = 'review'
      LIMIT 1
    `).get(targetId, targetId);
    if (!configured) return interaction.reply({ content: 'This panel no longer accepts reviews.', ephemeral: true });
  }
  if (targetType === 'session') {
    const session = ctx.db.prepare('SELECT status, panel_config_json FROM sessions WHERE id = ?').get(Number(targetId));
    const hasReviewAction = session?.panel_config_json
      && JSON.parse(session.panel_config_json).extraButtons?.some((button) => button.action_value === 'review');
    if (!session || !['active', 'completed'].includes(session.status) || !session.panel_config_json
      || (!hasReviewAction && !getPanelReviewSettings(ctx.db, guildId, panelKey).enabled)) {
      return interaction.reply({ content: 'This session no longer accepts reviews.', ephemeral: true });
    }
  }
  if (targetType === 'giveaway') {
    const giveaway = ctx.db.prepare('SELECT status FROM giveaways WHERE giveaway_id = ? AND guild_id = ?')
      .get(targetId, guildId);
    if (!giveaway || giveaway.status === 'ended') {
      return interaction.reply({ content: 'This giveaway no longer accepts reviews.', ephemeral: true });
    }
  }

  await interaction.deferReply({ ephemeral: true });
  const now = new Date().toISOString();
  const outcome = ctx.db.transaction(() => {
    const count = getReviewCount(ctx.db, guildId, targetType, targetId);
    if (count >= reviewLimit) return { full: true, count };
    const inserted = ctx.db.prepare(`
      INSERT OR IGNORE INTO panel_review_votes
        (guild_id, target_type, target_id, user_id, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(guildId, targetType, String(targetId), interaction.user.id, now);
    return {
      added: inserted.changes > 0,
      count: getReviewCount(ctx.db, guildId, targetType, targetId),
    };
  })();
  if (!outcome.added) {
    return interaction.editReply({
      content: outcome.full ? 'This panel has reached its maximum rating.' : 'You have already rated this panel.',
    });
  }

  let refreshError = null;
  try {
    await refreshRatedPanel(interaction, ctx, targetType, targetId);
  } catch (error) {
    refreshError = error;
    console.error(`Could not refresh ${targetType} panel review ${targetId}:`, error);
  }
  const settings = getPanelReviewSettings(ctx.db, guildId, panelKey);
  const meter = reviewMeter(settings, outcome.count);
  return interaction.editReply({
    content: refreshError
      ? `Your rating was saved (${meter}), but the panel display could not refresh. Please contact staff.`
      : `Thanks for rating this panel: ${meter}`,
  });
}

async function handlePanelReviewButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:panel_review:vote:(permanent|giveaway|session):([a-z0-9_-]+)$/);
  if (!match) return null;
  if (!interaction.message || !interaction.message.edit) {
    return interaction.reply({ content: 'I could not update this panel. Please try again later.', ephemeral: true });
  }
  return recordPanelReview(interaction, ctx, match[1], match[2]);
}

module.exports = {
  appendReviewButton,
  appendReviewFooter,
  defaultReviewSettings,
  getPanelReviewSettings,
  getReviewCount,
  handlePanelReviewButton,
  recordPanelReview,
  reviewButton,
  reviewLine,
  reviewLimit,
  setPanelReviewDisplayStyle,
  reviewMeter,
  reviewTemplateVariables,
  validateReviewEmoji,
};
