const { randomInt, randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const { ensureManagement } = require('./staff');
const { getPanelEditorConfig, renderPanelEmbed } = require('./panelEditor');
const { applyPanelButtonPosition } = require('../utils/panelLayout');

function giveawayPayload(db, giveaway, entries = null) {
  const entryCount = entries ?? db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?')
    .get(giveaway.giveaway_id).count;
  const embed = renderPanelEmbed(db, 'giveaway', {
    prize: giveaway.prize,
    winner_count: String(giveaway.winner_count),
    entries: String(entryCount),
    ends_at: `<t:${Math.floor(Date.parse(giveaway.ends_at) / 1000)}:R>`,
    role_id: giveaway.role_id ? `<@&${giveaway.role_id}>` : 'None',
  });
  const footer = embed.data.footer?.text;
  embed.setFooter({ text: `${footer ? `${footer} • ` : ''}Giveaway ID: ${giveaway.giveaway_id}`.slice(0, 2048) });
  const buttonOverride = getPanelEditorConfig(db, 'giveaway').buttonLabels[0] ?? {};
  const button = new ButtonBuilder()
    .setCustomId(`gv:giveaway:enter:${giveaway.giveaway_id}`)
    .setLabel(buttonOverride.label || 'Enter Giveaway')
    .setStyle(ButtonStyle.Primary)
    .setEmoji(buttonOverride.emoji || '🎉');
  return applyPanelButtonPosition({
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [] },
  }, getPanelEditorConfig(db, 'giveaway').buttonPosition, getPanelEditorConfig(db, 'giveaway'));
}

function giveawayEndedPayload(db, giveaway, winners) {
  const entryCount = db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?')
    .get(giveaway.giveaway_id).count;
  const embed = renderPanelEmbed(db, 'giveaway', {
    prize: giveaway.prize,
    winner_count: String(giveaway.winner_count),
    entries: String(entryCount),
    ends_at: `<t:${Math.floor(Date.parse(giveaway.ends_at) / 1000)}:R>`,
    role_id: giveaway.role_id ? `<@&${giveaway.role_id}>` : 'None',
  });
  embed.setTitle(`${embed.data.title || 'Giveaway'} • Ended`.slice(0, 256));
  const result = winners.length
    ? `**Winner${winners.length === 1 ? '' : 's'}:** ${winners.map((id) => `<@${id}>`).join(', ')}`
    : '**Result:** No eligible entries.';
  embed.setDescription(`${embed.data.description || ''}\n\n${result}`.trim().slice(0, 4096));
  const footer = embed.data.footer?.text;
  embed.setFooter({ text: `${footer ? `${footer} • ` : ''}Giveaway ID: ${giveaway.giveaway_id}`.slice(0, 2048) });
  return { embeds: [embed], components: [], allowedMentions: { users: winners } };
}

async function updateGiveawayMessage(client, db, giveaway) {
  if (!giveaway.message_id) return false;
  const channel = await client.channels.fetch(giveaway.channel_id);
  const message = channel?.isTextBased() ? await channel.messages.fetch(giveaway.message_id) : null;
  if (!message) return false;
  if (giveaway.status === 'ended') {
    await message.edit(giveawayEndedPayload(db, giveaway, JSON.parse(giveaway.winners_json)));
  } else {
    const entries = db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?')
      .get(giveaway.giveaway_id).count;
    await message.edit(giveawayPayload(db, giveaway, entries));
  }
  return true;
}

async function refreshExistingGiveawayPanels(client, db) {
  const rows = db.prepare(`
    SELECT * FROM giveaways WHERE status IN ('active', 'ended') AND message_id IS NOT NULL
    ORDER BY created_at
  `).all();
  let refreshed = 0;
  let failed = 0;
  for (const giveaway of rows) {
    try {
      if (!await updateGiveawayMessage(client, db, giveaway)) {
        failed += 1;
        continue;
      }
      if (giveaway.status === 'ended') {
        db.prepare('UPDATE giveaways SET ended_message_updated_at = ? WHERE giveaway_id = ?')
          .run(new Date().toISOString(), giveaway.giveaway_id);
      }
      refreshed += 1;
    } catch (error) {
      failed += 1;
      console.error(`Could not refresh giveaway ${giveaway.giveaway_id}:`, error.message);
    }
  }
  return { refreshed, failed };
}

async function handleGiveawayCommand(interaction, ctx) {
  if (interaction.commandName !== 'giveaway') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const action = interaction.options.getSubcommand();
  if (action === 'create') {
    const channel = interaction.options.getChannel('channel', true);
    const prize = interaction.options.getString('prize', true).trim();
    const duration = interaction.options.getInteger('duration', true);
    const winnerCount = interaction.options.getInteger('winners', true);
    const entryLimit = interaction.options.getInteger('entry-limit') ?? 0;
    const role = interaction.options.getRole('role');
    if (!prize || prize.length > 256 || duration < 1 || duration > 10080 || winnerCount < 1 || winnerCount > 20
      || entryLimit < 0 || entryLimit > 100000) {
      return interaction.reply({ content: 'Prize, duration, and winner count are invalid.', ephemeral: true });
    }
    if (!channel?.send || (channel.guildId && channel.guildId !== interaction.guildId)
      || (channel.isTextBased && !channel.isTextBased())) {
      return interaction.reply({ content: 'Choose a text channel in this server for the giveaway.', ephemeral: true });
    }
    const now = new Date();
    const giveawayId = randomUUID();
    const endsAt = new Date(now.getTime() + duration * 60_000).toISOString();
    ctx.db.prepare(`
      INSERT INTO giveaways
        (giveaway_id, guild_id, channel_id, prize, winner_count, role_id, entry_limit, status, ends_at, winners_json, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, '[]', ?, ?, ?)
    `).run(giveawayId, interaction.guildId, channel.id, prize, winnerCount, role?.id ?? null,
      entryLimit, endsAt, interaction.user.id, now.toISOString(), now.toISOString());
    const giveaway = ctx.db.prepare('SELECT * FROM giveaways WHERE giveaway_id = ?').get(giveawayId);
    try {
      const message = await channel.send(giveawayPayload(ctx.db, giveaway));
      ctx.db.prepare('UPDATE giveaways SET message_id = ?, updated_at = ? WHERE giveaway_id = ?')
        .run(message.id, new Date().toISOString(), giveawayId);
      return interaction.reply({ content: `Giveaway created in <#${channel.id}>.`, ephemeral: true });
    } catch (error) {
      console.error(`Could not post giveaway ${giveawayId}:`, error.message);
      ctx.db.prepare("UPDATE giveaways SET status = 'cancelled', updated_at = ? WHERE giveaway_id = ?")
        .run(new Date().toISOString(), giveawayId);
      return interaction.reply({ content: 'The giveaway could not be posted. Check channel permissions.', ephemeral: true });
    }
  }
  if (action === 'list') {
    const rows = ctx.db.prepare("SELECT * FROM giveaways WHERE guild_id = ? AND status = 'active' ORDER BY ends_at").all(interaction.guildId);
    return interaction.reply({
      content: rows.length
        ? rows.map((row) => `\`${row.giveaway_id.slice(0, 8)}\` • ${row.prize} • <t:${Math.floor(Date.parse(row.ends_at) / 1000)}:R>`).join('\n')
        : 'No active giveaways.',
      ephemeral: true,
    });
  }
  if (action === 'reroll') {
    const giveawayId = interaction.options.getString('giveaway-id', true);
    const row = ctx.db.prepare("SELECT * FROM giveaways WHERE giveaway_id = ? AND guild_id = ? AND status = 'ended'")
      .get(giveawayId, interaction.guildId);
    if (!row) return interaction.reply({ content: 'That ended giveaway could not be found.', ephemeral: true });
    const previousWinners = JSON.parse(row.winners_json);
    const winners = selectWinners(ctx.db, row, previousWinners);
    if (!winners.length) return interaction.reply({ content: 'No new eligible entries were available to reroll.', ephemeral: true });
    ctx.db.prepare('UPDATE giveaways SET winners_json = ?, ended_message_updated_at = NULL, updated_at = ? WHERE giveaway_id = ?')
      .run(JSON.stringify(winners), new Date().toISOString(), giveawayId);
    const updated = ctx.db.prepare('SELECT * FROM giveaways WHERE giveaway_id = ?').get(giveawayId);
    let panelUpdated = true;
    try {
      panelUpdated = await updateGiveawayMessage(interaction.client, ctx.db, updated);
      if (panelUpdated) {
        ctx.db.prepare('UPDATE giveaways SET ended_message_updated_at = ? WHERE giveaway_id = ?')
          .run(new Date().toISOString(), giveawayId);
      }
    } catch (error) {
      panelUpdated = false;
      console.error(`Could not update rerolled giveaway ${giveawayId}:`, error.message);
    }
    return interaction.reply({
      content: `Reroll winner${winners.length === 1 ? '' : 's'}: ${winners.map((id) => `<@${id}>`).join(', ')}.${panelUpdated ? '' : ' The result was saved, but the public giveaway message could not be refreshed yet.'}`,
      ephemeral: true,
      allowedMentions: { users: winners },
    });
  }
  return null;
}

function selectWinners(db, giveaway, excludedUsers = []) {
  const excluded = new Set(excludedUsers);
  const entries = db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?').all(giveaway.giveaway_id)
    .map((row) => row.user_id)
    .filter((userId) => !excluded.has(userId));
  const winners = [];
  while (entries.length && winners.length < giveaway.winner_count) {
    const index = randomInt(entries.length);
    winners.push(entries.splice(index, 1)[0]);
  }
  return winners;
}

async function handleGiveawayButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:giveaway:enter:([a-f0-9-]{36})$/);
  if (!match) return null;
  const giveaway = ctx.db.prepare("SELECT * FROM giveaways WHERE giveaway_id = ? AND guild_id = ? AND status = 'active'")
    .get(match[1], interaction.guildId);
  if (!giveaway) return interaction.reply({ content: 'This giveaway is no longer active.', ephemeral: true });
  if (giveaway.ends_at <= new Date().toISOString()) return interaction.reply({ content: 'This giveaway has ended.', ephemeral: true });
  if (giveaway.role_id) {
    const member = interaction.member;
    if (!member?.roles?.cache?.has(giveaway.role_id)) {
      return interaction.reply({ content: 'You do not have the required role to enter.', ephemeral: true });
    }
  }
  await interaction.deferReply({ ephemeral: true });
  const entry = ctx.db.transaction(() => {
    const current = ctx.db.prepare('SELECT status, ends_at, entry_limit FROM giveaways WHERE giveaway_id = ?')
      .get(giveaway.giveaway_id);
    if (!current || current.status !== 'active' || current.ends_at <= new Date().toISOString()) {
      return { entered: false, reason: 'ended' };
    }
    if (ctx.db.prepare('SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?')
      .get(giveaway.giveaway_id, interaction.user.id)) {
      return { entered: false, reason: 'duplicate' };
    }
    if (current.entry_limit > 0
      && ctx.db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?')
        .get(giveaway.giveaway_id).count >= current.entry_limit) {
      return { entered: false, reason: 'limit' };
    }
    ctx.db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id, entered_at) VALUES (?, ?, ?)')
      .run(giveaway.giveaway_id, interaction.user.id, new Date().toISOString());
    return { entered: true };
  })();
  if (!entry.entered) {
    return interaction.editReply({
      content: entry.reason === 'limit'
        ? 'This giveaway has reached its entry limit.'
        : entry.reason === 'duplicate'
          ? 'You already entered this giveaway.'
          : 'This giveaway is no longer active.',
    });
  }
  let panelUpdated = true;
  try {
    panelUpdated = await updateGiveawayMessage(interaction.client, ctx.db, giveaway);
  } catch (error) {
    panelUpdated = false;
    console.error(`Could not refresh giveaway entry count for ${giveaway.giveaway_id}:`, error.message);
  }
  return interaction.editReply({
    content: panelUpdated
      ? 'You entered the giveaway.'
      : 'Your entry was saved, but I could not refresh the public entry count. Staff can refresh it from Panel Editor.',
  });
}

async function processGiveaways(client, db, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Giveaway processing time is invalid.');
  const nowIso = nowDate.toISOString();
  const rows = db.prepare(`
    SELECT * FROM giveaways
    WHERE (status = 'active' AND ends_at <= ?)
      OR (status = 'ended' AND ended_message_updated_at IS NULL)
    ORDER BY ends_at
  `).all(nowIso);
  for (const giveaway of rows) {
    if (giveaway.status === 'active') {
      const winners = selectWinners(db, giveaway);
      const ended = db.prepare(`
        UPDATE giveaways SET status = 'ended', winners_json = ?, updated_at = ?
        WHERE giveaway_id = ? AND status = 'active'
      `).run(JSON.stringify(winners), nowIso, giveaway.giveaway_id).changes;
      if (!ended) continue;
      giveaway.status = 'ended';
      giveaway.winners_json = JSON.stringify(winners);
    }
    try {
      const updated = await updateGiveawayMessage(client, db, giveaway);
      if (!updated) throw new Error('The giveaway message could not be found.');
      db.prepare('UPDATE giveaways SET ended_message_updated_at = ? WHERE giveaway_id = ?')
        .run(nowIso, giveaway.giveaway_id);
    } catch (error) {
      console.error(`Could not end giveaway ${giveaway.giveaway_id}:`, error.message);
    }
  }
}

module.exports = {
  giveawayEndedPayload,
  giveawayPayload,
  handleGiveawayButton,
  handleGiveawayCommand,
  processGiveaways,
  refreshExistingGiveawayPanels,
  selectWinners,
  updateGiveawayMessage,
};
