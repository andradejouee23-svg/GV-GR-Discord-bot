const { randomInt, randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { renderPanelEmbed } = require('./panelEditor');

function giveawayPayload(db, giveaway, entries = 0) {
  const embed = renderPanelEmbed(db, 'giveaway', {
    prize: giveaway.prize,
    winner_count: String(giveaway.winner_count),
    entries: String(entries),
    ends_at: `<t:${Math.floor(Date.parse(giveaway.ends_at) / 1000)}:R>`,
    role_id: giveaway.role_id ? `<@&${giveaway.role_id}>` : 'None',
  })
    .setFooter({ text: `Giveaway ID: ${giveaway.giveaway_id}` });
  return {
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:giveaway:enter:${giveaway.giveaway_id}`).setLabel('Enter Giveaway').setEmoji('🎉').setStyle(ButtonStyle.Primary),
    )],
  };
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
    const winners = selectWinners(ctx.db, row);
    ctx.db.prepare('UPDATE giveaways SET winners_json = ?, updated_at = ? WHERE giveaway_id = ?')
      .run(JSON.stringify(winners), new Date().toISOString(), giveawayId);
    return interaction.reply({ content: winners.length ? `Reroll winners: ${winners.map((id) => `<@${id}>`).join(', ')}` : 'No eligible entries were available.', ephemeral: true });
  }
  return null;
}

function selectWinners(db, giveaway) {
  const entries = db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?').all(giveaway.giveaway_id).map((row) => row.user_id);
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
    if (giveaway.entry_limit > 0
      && db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?').get(giveaway.giveaway_id).count >= giveaway.entry_limit) {
      return interaction.reply({ content: 'This giveaway has reached its entry limit.', ephemeral: true });
    }
  }
  const entered = ctx.db.prepare(`
    INSERT OR IGNORE INTO giveaway_entries (giveaway_id, user_id, entered_at) VALUES (?, ?, ?)
  `).run(giveaway.giveaway_id, interaction.user.id, new Date().toISOString()).changes;
  return interaction.reply({
    content: entered ? 'You entered the giveaway.' : 'You already entered this giveaway.',
    ephemeral: true,
  });
}

async function processGiveaways(client, db, now = new Date()) {
  const rows = db.prepare("SELECT * FROM giveaways WHERE status = 'active' AND ends_at <= ?").all(now.toISOString());
  for (const giveaway of rows) {
    const winners = selectWinners(db, giveaway);
    const ended = db.prepare("UPDATE giveaways SET status = 'ended', winners_json = ?, updated_at = ? WHERE giveaway_id = ? AND status = 'active'")
      .run(JSON.stringify(winners), now.toISOString(), giveaway.giveaway_id).changes;
    if (!ended) continue;
    try {
      const channel = await client.channels.fetch(giveaway.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(giveaway.message_id) : null;
      if (message) {
        await message.edit({
          embeds: [new EmbedBuilder().setColor(config.EMBED_COLORS.active).setTitle(`🎁 ${giveaway.prize} — Ended`)
            .setDescription(winners.length ? `Winners: ${winners.map((id) => `<@${id}>`).join(', ')}` : 'No eligible entries.')],
          components: [],
        });
      }
    } catch (error) {
      console.error(`Could not end giveaway ${giveaway.giveaway_id}:`, error.message);
    }
  }
}

module.exports = { giveawayPayload, handleGiveawayButton, handleGiveawayCommand, processGiveaways, selectWinners };
