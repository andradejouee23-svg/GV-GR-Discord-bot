const { REST, Routes } = require('discord.js');
const config = require('../../config');
const { commands } = require('./definitions');
const { ensureManagement } = require('./staff');
const { refreshExistingPanel, panelEditorStatusEmbeds } = require('./panelEditor');
const { makeEmbed } = require('../utils/discord');

async function handleEmergencyCommand(interaction, ctx) {
  if (interaction.commandName !== 'emergency') return null;
  const action = interaction.options.getSubcommand();
  if (!await ensureManagement(interaction, ctx.db, action !== 'status')) return;
  if (action === 'status') {
    const quickCheck = ctx.db.pragma('quick_check')[0]?.quick_check ?? 'unknown';
    const tableCount = ctx.db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'").get().count;
    const statusEmbed = makeEmbed(config.EMBED_COLORS.info, '📊 Emergency Recovery Status',
      `Database: \`${config.DATABASE_PATH}\`\nSQLite check: **${quickCheck}**\nTables: **${tableCount}**\nBot: **${ctx.client.user?.tag ?? 'connected'}**\nNo recovery or restart action is started by this status command.`);
    return interaction.reply({
      embeds: [statusEmbed, ...panelEditorStatusEmbeds(ctx.db, interaction.guildId)],
      ephemeral: true,
    });
  }
  if (action === 'reset-commands') {
    try {
      const rest = ctx.rest ?? new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
      await rest.put(Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, config.SERVER_ID), { body: commands });
      return interaction.reply({ content: 'Slash commands were re-registered.', ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: `Command reset failed: ${error.message}`, ephemeral: true });
    }
  }
  if (action === 'reload-panels') {
    const keys = ['staff', 'economy', 'economy_daily', 'economy_games', 'economy_game_result',
      'ticket_citation', 'police_dashboard', 'shop', 'townjobs', 'vehicle', 'welcome', 'forms'];
    let refreshed = 0;
    let failed = 0;
    for (const key of keys) {
      try {
        const result = await refreshExistingPanel(ctx.client, ctx.db, key);
        if (result?.refreshed) refreshed += result.count ?? 1;
        else if (result?.reason !== 'no-existing-panel') failed += 1;
      } catch {
        failed += 1;
      }
    }
    return interaction.reply({
      content: `Panel reload complete: **${refreshed}** existing message(s) refreshed; **${failed}** failed.`,
      ephemeral: true,
    });
  }
  if (action === 'reload-settings') {
    const settingCount = ctx.db.prepare('SELECT COUNT(*) AS count FROM settings').get().count;
    const quickCheck = ctx.db.pragma('quick_check')[0]?.quick_check ?? 'unknown';
    return interaction.reply({
      content: `Settings reloaded from SQLite: **${settingCount}** saved setting(s). Database check: **${quickCheck}**.`,
      ephemeral: true,
    });
  }
  if (action === 'restart') {
    if (!interaction.options.getBoolean('confirm')) {
      return interaction.reply({ content: 'Set confirm:true to restart the bot process.', ephemeral: true });
    }
    await interaction.reply({ content: 'Emergency restart requested. The bot process will exit and Railway will restart it.', ephemeral: true });
    setTimeout(() => process.exit(0), 500);
    return;
  }
  return null;
}

module.exports = { handleEmergencyCommand };
