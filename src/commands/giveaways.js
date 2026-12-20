const { randomInt, randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
} = require('discord.js');
const { ensureManagement } = require('./staff');
const { appendPanelReactionGateButton, getPanelEditorConfig, renderPanelEmbed } = require('./panelEditor');
const {
  appendReviewButton,
  appendReviewFooter,
  getPanelReviewSettings,
  reviewTemplateVariables,
  reviewLine,
} = require('./panelReviews');
const { applyPanelButtonPosition } = require('../utils/panelLayout');
const config = require('../../config');

function giveawayVariables(giveaway, entryCount, winners = null) {
  const rewardRole = giveaway.reward_role_id ? `<@&${giveaway.reward_role_id}>` : 'None';
  const winnerTags = winners === null
    ? 'Not selected yet'
    : winners.length
      ? winners.map((id) => `<@${id}>`).join(', ')
      : 'No eligible entries';
  return {
    prize: giveaway.prize,
    winner_count: String(giveaway.winner_count),
    winner: winnerTags,
    winners: winnerTags,
    entries: String(entryCount),
    ends_at: `<t:${Math.floor(Date.parse(giveaway.ends_at) / 1000)}:R>`,
    status: giveaway.status === 'ended' ? 'Ended' : 'Open',
    role_id: giveaway.role_id ? `<@&${giveaway.role_id}>` : 'None',
    reward_type: giveaway.reward_type ?? 'text',
    reward_role: rewardRole,
    reward_amount: giveaway.reward_amount ? `$${Number(giveaway.reward_amount).toLocaleString('en-US')}` : 'None',
  };
}

function giveawayEntryButton(db, giveaway, disabled = false) {
  const config = getPanelEditorConfig(db, 'giveaway');
  const override = config.buttonLabels[0] ?? {};
  const button = new ButtonBuilder()
    .setCustomId(`gv:giveaway:enter:${giveaway.giveaway_id}`)
    .setLabel(override.label || 'Enter Giveaway')
    .setStyle(disabled ? ButtonStyle.Success : ButtonStyle.Primary)
    .setDisabled(disabled);
  button.setEmoji(override.emoji || '🎉');
  return button;
}

function giveawayPayload(db, giveaway, entries = null) {
  const entryCount = entries ?? db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?')
    .get(giveaway.giveaway_id).count;
  const embed = renderPanelEmbed(db, 'giveaway', {
    ...giveawayVariables(giveaway, entryCount),
    ...reviewTemplateVariables(db, config.SERVER_ID, 'giveaway', 'giveaway', giveaway.giveaway_id),
  });
  const footer = embed.data.footer?.text;
  embed.setFooter({ text: `${footer ? `${footer} • ` : ''}Giveaway ID: ${giveaway.giveaway_id}`.slice(0, 2048) });
  if (getPanelReviewSettings(db, config.SERVER_ID, 'giveaway').enabled) {
    appendReviewFooter(embed, reviewLine(db, config.SERVER_ID, 'giveaway', 'giveaway', giveaway.giveaway_id));
  }
  const panelConfig = getPanelEditorConfig(db, 'giveaway');
  const components = appendPanelReactionGateButton(db, 'giveaway', appendReviewButton(
    db, config.SERVER_ID, 'giveaway', 'giveaway', giveaway.giveaway_id, [
    new ActionRowBuilder().addComponents(giveawayEntryButton(db, giveaway)),
    ],
  ));
  return applyPanelButtonPosition({
    embeds: [embed],
    components,
    allowedMentions: { parse: [] },
  }, panelConfig.buttonPosition, panelConfig);
}

function giveawayEndedPayload(db, giveaway, winners) {
  const entryCount = db.prepare('SELECT COUNT(*) AS count FROM giveaway_entries WHERE giveaway_id = ?')
    .get(giveaway.giveaway_id).count;
  const variables = {
    ...giveawayVariables(giveaway, entryCount, winners),
    ...reviewTemplateVariables(db, config.SERVER_ID, 'giveaway', 'giveaway', giveaway.giveaway_id),
  };
  const embed = renderPanelEmbed(db, 'giveaway', variables);
  embed.setTitle(`${embed.data.title || 'Giveaway'} • Winners`.slice(0, 256));
  const endedDetails = [
    `🏆 **${winners.length ? `Winner${winners.length === 1 ? '' : 's'}` : 'Result'}:** ${variables.winners}`,
    `**Prize:** ${variables.prize}`,
    `**Winner slots:** ${variables.winner_count}`,
    `**Entries:** ${variables.entries}`,
    `**Status:** ${variables.status}`,
    `**Eligible role:** ${variables.role_id}`,
    `**Reward:** ${variables.reward_type} • ${variables.reward_role} • ${variables.reward_amount}`,
    `**Ended:** <t:${Math.floor(Date.parse(giveaway.ends_at) / 1000)}:F>`,
  ].join('\n');
  const descriptionBudget = Math.max(0, 4096 - endedDetails.length - 2);
  const configuredDescription = embed.data.description?.slice(0, descriptionBudget).trimEnd() ?? '';
  embed.setDescription(`${configuredDescription ? `${configuredDescription}\n\n` : ''}${endedDetails}`);
  embed.setColor(0x36A765);
  const footer = embed.data.footer?.text;
  embed.setFooter({ text: `${footer ? `${footer} • ` : ''}Giveaway ID: ${giveaway.giveaway_id}`.slice(0, 2048) });
  if (getPanelReviewSettings(db, config.SERVER_ID, 'giveaway').enabled) {
    appendReviewFooter(embed, reviewLine(db, config.SERVER_ID, 'giveaway', 'giveaway', giveaway.giveaway_id));
  }
  const panelConfig = getPanelEditorConfig(db, 'giveaway');
  const components = appendPanelReactionGateButton(db, 'giveaway', appendReviewButton(
    db, config.SERVER_ID, 'giveaway', 'giveaway', giveaway.giveaway_id, [
    new ActionRowBuilder().addComponents(giveawayEntryButton(db, giveaway, true)),
    ], true,
  ));
  return applyPanelButtonPosition({
    embeds: [embed],
    components,
    allowedMentions: { users: winners, parse: [] },
  }, panelConfig.buttonPosition, {
    ...panelConfig,
    titleDividerEnabled: true,
    buttonDividerEnabled: true,
  });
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

function markGiveawayMessageMissing(db, giveawayId, now = new Date().toISOString()) {
  db.prepare(`
    UPDATE giveaways SET ended_message_status = 'missing', updated_at = ?
    WHERE giveaway_id = ?
  `).run(now, giveawayId);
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
        db.prepare(`UPDATE giveaways
          SET ended_message_updated_at = ?, ended_message_status = 'updated'
          WHERE giveaway_id = ?`)
          .run(new Date().toISOString(), giveaway.giveaway_id);
      }
      refreshed += 1;
    } catch (error) {
      failed += 1;
      if (giveaway.status === 'ended' && error?.code === 10008) {
        markGiveawayMessageMissing(db, giveaway.giveaway_id);
        console.warn(`Giveaway ${giveaway.giveaway_id} has ended, but its Discord message no longer exists.`);
      } else {
        console.error(`Could not refresh giveaway ${giveaway.giveaway_id}:`, error.message);
      }
    }
  }
  return { refreshed, failed };
}

function rewardNeedsRole(rewardType) {
  return ['role', 'both'].includes(rewardType);
}

function rewardNeedsMoney(rewardType) {
  return ['money', 'both'].includes(rewardType);
}

async function validateRewardConfiguration(interaction, rewardType, rewardRoleId, rewardAmount, selectedRole = null) {
  if (!['text', 'role', 'money', 'both'].includes(rewardType)) {
    return 'Choose a valid giveaway reward type.';
  }
  if (rewardNeedsMoney(rewardType)
    && (!Number.isSafeInteger(rewardAmount) || rewardAmount < 1 || rewardAmount > 1_000_000_000)) {
    return 'Money rewards must be between $1 and $1,000,000,000 for each winner.';
  }
  if (!rewardNeedsMoney(rewardType) && rewardAmount !== 0) {
    return 'Only money rewards can have a reward amount.';
  }
  if (!rewardNeedsRole(rewardType)) return rewardRoleId ? 'Only role rewards can have a prize role.' : null;
  if (!rewardRoleId) return 'Choose the role that should be granted to each winner.';

  const guild = interaction.guild;
  let role = selectedRole ?? guild?.roles?.cache?.get(rewardRoleId);
  if (!role && guild?.roles?.fetch) {
    try {
      role = await guild.roles.fetch(rewardRoleId);
    } catch (error) {
      console.error(`Could not fetch giveaway prize role ${rewardRoleId}:`, error.message);
      return 'I could not access that prize role. Check the role and try again.';
    }
  }
  if (!role || role.id === interaction.guildId || role.managed) {
    return 'Choose a normal server role that the bot can grant.';
  }
  const botMember = guild?.members?.me;
  if (!botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)
    || !botMember.roles?.highest
    || botMember.roles.highest.comparePositionTo(role) <= 0) {
    return 'The bot needs Manage Roles permission and its highest role must be above the giveaway prize role.';
  }
  return null;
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
    const rewardType = interaction.options.getString('reward-type') ?? 'text';
    const rewardRole = interaction.options.getRole('reward-role');
    const rewardAmount = interaction.options.getInteger('reward-amount') ?? 0;
    if (!prize || prize.length > 256 || duration < 1 || duration > 10080 || winnerCount < 1 || winnerCount > 20
      || entryLimit < 0 || entryLimit > 100000) {
      return interaction.reply({ content: 'Prize, duration, and winner count are invalid.', ephemeral: true });
    }
    const rewardError = await validateRewardConfiguration(interaction, rewardType, rewardRole?.id ?? null,
      rewardAmount, rewardRole);
    if (rewardError) return interaction.reply({ content: rewardError, ephemeral: true });
    if (!channel?.send || (channel.guildId && channel.guildId !== interaction.guildId)
      || (channel.isTextBased && !channel.isTextBased())) {
      return interaction.reply({ content: 'Choose a text channel in this server for the giveaway.', ephemeral: true });
    }
    const now = new Date();
    const giveawayId = randomUUID();
    const endsAt = new Date(now.getTime() + duration * 60_000).toISOString();
    ctx.db.prepare(`
      INSERT INTO giveaways
        (giveaway_id, guild_id, channel_id, prize, winner_count, role_id, entry_limit, status, ends_at,
         winners_json, created_by, created_at, updated_at, reward_type, reward_role_id, reward_amount)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, '[]', ?, ?, ?, ?, ?, ?)
    `).run(giveawayId, interaction.guildId, channel.id, prize, winnerCount, role?.id ?? null,
      entryLimit, endsAt, interaction.user.id, now.toISOString(), now.toISOString(),
      rewardType, rewardRole?.id ?? null, rewardAmount);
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
  if (action === 'edit') {
    const giveawayId = interaction.options.getString('giveaway-id', true);
    const current = ctx.db.prepare("SELECT * FROM giveaways WHERE giveaway_id = ? AND guild_id = ? AND status = 'active'")
      .get(giveawayId, interaction.guildId);
    if (!current) return interaction.reply({ content: 'That active giveaway could not be found.', ephemeral: true });
    const prizeInput = interaction.options.getString('prize');
    const rewardTypeInput = interaction.options.getString('reward-type');
    const selectedRole = interaction.options.getRole('reward-role');
    const rewardAmountInput = interaction.options.getInteger('reward-amount');
    if (prizeInput === null && rewardTypeInput === null && !selectedRole && rewardAmountInput === null) {
      return interaction.reply({ content: 'Change the prize text, reward type, prize role, or reward amount.', ephemeral: true });
    }
    const rewardType = rewardTypeInput ?? current.reward_type;
    const rewardRoleId = rewardNeedsRole(rewardType)
      ? selectedRole?.id ?? (rewardNeedsRole(current.reward_type) ? current.reward_role_id : null)
      : null;
    const rewardAmount = rewardNeedsMoney(rewardType)
      ? rewardAmountInput ?? (rewardNeedsMoney(current.reward_type) ? current.reward_amount : 0)
      : 0;
    const rewardError = await validateRewardConfiguration(interaction, rewardType, rewardRoleId,
      rewardAmount, selectedRole);
    if (rewardError) return interaction.reply({ content: rewardError, ephemeral: true });
    const prize = prizeInput === null ? current.prize : prizeInput.trim();
    if (!prize || prize.length > 256) return interaction.reply({ content: 'Prize text must contain 1–256 characters.', ephemeral: true });
    ctx.db.prepare(`
      UPDATE giveaways
      SET prize = ?, reward_type = ?, reward_role_id = ?, reward_amount = ?, updated_at = ?
      WHERE giveaway_id = ? AND guild_id = ? AND status = 'active'
    `).run(prize, rewardType, rewardRoleId, rewardAmount, new Date().toISOString(), giveawayId, interaction.guildId);
    let panelUpdated = false;
    try {
      panelUpdated = await updateGiveawayMessage(interaction.client, ctx.db,
        ctx.db.prepare('SELECT * FROM giveaways WHERE giveaway_id = ?').get(giveawayId));
    } catch (error) {
      console.error(`Could not refresh edited giveaway ${giveawayId}:`, error.message);
    }
    return interaction.reply({
      content: `Giveaway ${giveawayId} reward settings saved.${panelUpdated ? ' The panel was refreshed.' : ' The settings were saved, but the live panel could not be refreshed.'}`,
      ephemeral: true,
    });
  }
  if (action === 'retry-rewards') {
    const giveawayId = interaction.options.getString('giveaway-id', true);
    const giveaway = ctx.db.prepare("SELECT * FROM giveaways WHERE giveaway_id = ? AND guild_id = ? AND status = 'ended'")
      .get(giveawayId, interaction.guildId);
    if (!giveaway) return interaction.reply({ content: 'That ended giveaway could not be found.', ephemeral: true });
    const result = await grantGiveawayRewards(interaction.client, ctx.db, giveaway,
      JSON.parse(giveaway.winners_json), { retryFailedNotifications: true });
    const hasAutomaticReward = rewardNeedsRole(giveaway.reward_type) || rewardNeedsMoney(giveaway.reward_type);
    return interaction.reply({
      content: `${result.failed
        ? `${result.completed} reward${result.completed === 1 ? '' : 's'} completed; ${result.failed} still need attention.`
        : `${result.completed} reward${result.completed === 1 ? '' : 's'} completed or were already granted.`}${result.notificationFailed
        ? ` Could not DM ${result.notificationFailed} winner(s); they can check their DM settings and staff can retry this command.`
        : hasAutomaticReward ? ' Winner reward notifications were sent or already delivered.' : ''}`,
      ephemeral: true,
    });
  }
  if (action === 'list') {
    const rows = ctx.db.prepare("SELECT * FROM giveaways WHERE guild_id = ? AND status = 'active' ORDER BY ends_at").all(interaction.guildId);
    return interaction.reply({
      content: rows.length
        ? rows.map((row) => `\`${row.giveaway_id}\` • ${row.prize} • ${row.reward_type} • <t:${Math.floor(Date.parse(row.ends_at) / 1000)}:R>`).join('\n')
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
    const now = new Date().toISOString();
    ctx.db.transaction(() => {
      ctx.db.prepare(`UPDATE giveaways
        SET winners_json = ?, ended_message_updated_at = NULL, ended_message_status = 'pending', updated_at = ?
        WHERE giveaway_id = ?`)
        .run(JSON.stringify(winners), now, giveawayId);
      recordWinnerHistory(ctx.db, giveawayId, winners, now);
    })();
    const rewardResult = await grantGiveawayRewards(interaction.client, ctx.db, row, winners);
    const updated = ctx.db.prepare('SELECT * FROM giveaways WHERE giveaway_id = ?').get(giveawayId);
    let panelUpdated = true;
    try {
      panelUpdated = await updateGiveawayMessage(interaction.client, ctx.db, updated);
      if (panelUpdated) {
        ctx.db.prepare(`UPDATE giveaways
          SET ended_message_updated_at = ?, ended_message_status = 'updated'
          WHERE giveaway_id = ?`)
          .run(new Date().toISOString(), giveawayId);
      } else {
        markGiveawayMessageMissing(ctx.db, giveawayId);
      }
    } catch (error) {
      panelUpdated = false;
      if (error?.code === 10008) {
        markGiveawayMessageMissing(ctx.db, giveawayId);
        console.warn(`Giveaway ${giveawayId} has ended, but its Discord message no longer exists.`);
      } else {
        console.error(`Could not update rerolled giveaway ${giveawayId}:`, error.message);
      }
    }
    return interaction.reply({
      content: `Reroll winner${winners.length === 1 ? '' : 's'}: ${winners.map((id) => `<@${id}>`).join(', ')}.${rewardResult.failed ? ` ${rewardResult.failed} reward(s) need retrying with /giveaway retry-rewards.` : ''}${rewardResult.notificationFailed ? ` Could not DM ${rewardResult.notificationFailed} winner(s); retry with /giveaway retry-rewards.` : ''}${panelUpdated ? '' : ' The result was saved, but the public giveaway message could not be refreshed yet.'}`,
      ephemeral: true,
      allowedMentions: { users: winners },
    });
  }
  return null;
}

function selectWinners(db, giveaway, excludedUsers = []) {
  const excluded = new Set([
    ...excludedUsers,
    ...db.prepare('SELECT user_id FROM giveaway_winner_history WHERE giveaway_id = ?')
      .all(giveaway.giveaway_id).map((row) => row.user_id),
  ]);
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

function recordWinnerHistory(db, giveawayId, winners, selectedAt) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO giveaway_winner_history (giveaway_id, user_id, selected_at)
    VALUES (?, ?, ?)
  `);
  for (const winnerId of winners) insert.run(giveawayId, winnerId, selectedAt);
}

function ensureGiveawayAward(db, giveawayId, userId, awardType, now) {
  db.prepare(`
    INSERT OR IGNORE INTO giveaway_awards (giveaway_id, user_id, award_type, status, updated_at)
    VALUES (?, ?, ?, 'pending', ?)
  `).run(giveawayId, userId, awardType, now);
  return db.prepare('SELECT status, notification_status FROM giveaway_awards WHERE giveaway_id = ? AND user_id = ? AND award_type = ?')
    .get(giveawayId, userId, awardType);
}

function setGiveawayAwardStatus(db, giveawayId, userId, awardType, status, error = null) {
  db.prepare(`
    UPDATE giveaway_awards SET status = ?, error = ?, updated_at = ?
    WHERE giveaway_id = ? AND user_id = ? AND award_type = ?
  `).run(status, error?.slice(0, 500) ?? null, new Date().toISOString(), giveawayId, userId, awardType);
}

async function notifyGiveawayAwards(client, db, giveaway, userId, retryFailed = false) {
  const completedAwards = db.prepare(`
    SELECT award_type, notification_status FROM giveaway_awards
    WHERE giveaway_id = ? AND user_id = ? AND status = 'completed'
  `).all(giveaway.giveaway_id, userId);
  const pending = completedAwards.filter((award) => award.notification_status === 'pending'
    || (retryFailed && award.notification_status === 'failed'));
  if (!pending.length) {
    return { failed: completedAwards.some((award) => award.notification_status === 'failed') };
  }
  try {
    if (typeof client.users?.fetch !== 'function') throw new Error('Discord user lookup is unavailable.');
    const user = await client.users.fetch(userId);
    const rewardDetails = pending.map(({ award_type: awardType }) => awardType === 'money'
      ? `✅ **$${Number(giveaway.reward_amount).toLocaleString('en-US')} Dollars** were added to your GV GR wallet.`
      : `✅ Your giveaway role reward (<@&${giveaway.reward_role_id}>) has been granted.`).join('\n');
    await user.send({
      content: `🎉 You won **${giveaway.prize}** in a GV GR giveaway!\n\n${rewardDetails}`,
      allowedMentions: { parse: [] },
    });
    const updateNotification = db.prepare(`
      UPDATE giveaway_awards SET notification_status = 'sent', notification_error = NULL, updated_at = ?
      WHERE giveaway_id = ? AND user_id = ? AND award_type = ?
    `);
    const now = new Date().toISOString();
    for (const { award_type: awardType } of pending) {
      updateNotification.run(now, giveaway.giveaway_id, userId, awardType);
    }
    return { failed: false };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const updateNotification = db.prepare(`
      UPDATE giveaway_awards SET notification_status = 'failed', notification_error = ?, updated_at = ?
      WHERE giveaway_id = ? AND user_id = ? AND award_type = ?
    `);
    const now = new Date().toISOString();
    for (const { award_type: awardType } of pending) {
      updateNotification.run(errorMessage.slice(0, 500), now, giveaway.giveaway_id, userId, awardType);
    }
    console.error(`Could not DM giveaway reward notification to ${userId} for ${giveaway.giveaway_id}:`, errorMessage);
    return { failed: true };
  }
}

function grantGiveawayMoney(db, giveaway, userId) {
  const now = new Date().toISOString();
  const award = ensureGiveawayAward(db, giveaway.giveaway_id, userId, 'money', now);
  if (award.status === 'completed') return true;
  try {
    db.transaction(() => {
      const current = db.prepare('SELECT status FROM giveaway_awards WHERE giveaway_id = ? AND user_id = ? AND award_type = ?')
        .get(giveaway.giveaway_id, userId, 'money');
      if (current.status === 'completed') return;
      const economy = require('./economy');
      const account = economy.getWallet(db, userId, now);
      const walletAfter = account.wallet_balance + giveaway.reward_amount;
      const lifetimeAfter = account.lifetime_earnings + giveaway.reward_amount;
      if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
        throw new Error('The winner wallet would exceed the safe balance limit.');
      }
      db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
        .run(walletAfter, lifetimeAfter, userId);
      economy.recordEconomyTransaction(db, {
        userId,
        type: 'giveaway_reward',
        amount: giveaway.reward_amount,
        walletAfter,
        bankAfter: account.bank_balance,
        description: `Giveaway reward: ${giveaway.prize}`,
        metadata: { giveawayId: giveaway.giveaway_id },
        idempotencyKey: `giveaway_reward:${giveaway.giveaway_id}:${userId}`,
        now,
      });
      setGiveawayAwardStatus(db, giveaway.giveaway_id, userId, 'money', 'completed');
    })();
    return true;
  } catch (error) {
    setGiveawayAwardStatus(db, giveaway.giveaway_id, userId, 'money', 'failed', error.message);
    console.error(`Could not grant giveaway money reward to ${userId} for ${giveaway.giveaway_id}:`, error.message);
    return false;
  }
}

async function grantGiveawayRole(client, db, giveaway, userId) {
  const now = new Date().toISOString();
  const award = ensureGiveawayAward(db, giveaway.giveaway_id, userId, 'role', now);
  if (award.status === 'completed') return true;
  try {
    const guild = client.guilds.cache.get(giveaway.guild_id) ?? await client.guilds.fetch(giveaway.guild_id);
    const role = guild.roles.cache.get(giveaway.reward_role_id) ?? await guild.roles.fetch(giveaway.reward_role_id);
    const botMember = guild.members.me ?? await guild.members.fetchMe();
    if (!role || role.managed || role.id === guild.id
      || !botMember.permissions.has(PermissionFlagsBits.ManageRoles)
      || botMember.roles.highest.comparePositionTo(role) <= 0) {
      throw new Error('The prize role is unavailable or the bot cannot grant it.');
    }
    const member = await guild.members.fetch(userId);
    await member.roles.add(role, `Giveaway reward for ${giveaway.giveaway_id}`);
    setGiveawayAwardStatus(db, giveaway.giveaway_id, userId, 'role', 'completed');
    return true;
  } catch (error) {
    setGiveawayAwardStatus(db, giveaway.giveaway_id, userId, 'role', 'failed', error.message);
    console.error(`Could not grant giveaway role to ${userId} for ${giveaway.giveaway_id}:`, error.message);
    return false;
  }
}

async function grantGiveawayRewards(client, db, giveaway, winners, { retryFailedNotifications = false } = {}) {
  let completed = 0;
  let failed = 0;
  let notificationFailed = 0;
  for (const userId of winners) {
    if (rewardNeedsRole(giveaway.reward_type)) {
      if (await grantGiveawayRole(client, db, giveaway, userId)) completed += 1;
      else failed += 1;
    }
    if (rewardNeedsMoney(giveaway.reward_type)) {
      if (grantGiveawayMoney(db, giveaway, userId)) completed += 1;
      else failed += 1;
    }
    const notification = await notifyGiveawayAwards(client, db, giveaway, userId, retryFailedNotifications);
    if (notification.failed) notificationFailed += 1;
  }
  return { completed, failed, notificationFailed };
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
      OR (status = 'ended' AND (
        ended_message_status = 'pending'
        OR EXISTS (
          SELECT 1 FROM giveaway_awards
          WHERE giveaway_awards.giveaway_id = giveaways.giveaway_id
            AND (
              giveaway_awards.status IN ('pending', 'failed')
              OR (giveaway_awards.status = 'completed' AND giveaway_awards.notification_status = 'pending')
            )
        )
      ))
    ORDER BY ends_at
  `).all(nowIso);
  for (const giveaway of rows) {
    if (giveaway.status === 'active') {
      const ending = db.transaction(() => {
        const winners = selectWinners(db, giveaway);
        const ended = db.prepare(`
          UPDATE giveaways SET status = 'ended', winners_json = ?, updated_at = ?
          WHERE giveaway_id = ? AND status = 'active'
        `).run(JSON.stringify(winners), nowIso, giveaway.giveaway_id).changes;
        if (!ended) return null;
        recordWinnerHistory(db, giveaway.giveaway_id, winners, nowIso);
        return winners;
      })();
      if (!ending) continue;
      giveaway.status = 'ended';
      giveaway.winners_json = JSON.stringify(ending);
      giveaway.ended_message_status = 'pending';
    }
    await grantGiveawayRewards(client, db, giveaway, JSON.parse(giveaway.winners_json));
    if (giveaway.ended_message_status !== 'pending') continue;
    try {
      const updated = await updateGiveawayMessage(client, db, giveaway);
      if (!updated) {
        markGiveawayMessageMissing(db, giveaway.giveaway_id, nowIso);
        console.warn(`Giveaway ${giveaway.giveaway_id} has ended, but its Discord message no longer exists.`);
        continue;
      }
      db.prepare(`UPDATE giveaways
        SET ended_message_updated_at = ?, ended_message_status = 'updated'
        WHERE giveaway_id = ?`)
        .run(nowIso, giveaway.giveaway_id);
    } catch (error) {
      if (error?.code === 10008) {
        markGiveawayMessageMissing(db, giveaway.giveaway_id, nowIso);
        console.warn(`Giveaway ${giveaway.giveaway_id} has ended, but its Discord message no longer exists.`);
      } else {
        console.error(`Could not end giveaway ${giveaway.giveaway_id}:`, error.message);
      }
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
