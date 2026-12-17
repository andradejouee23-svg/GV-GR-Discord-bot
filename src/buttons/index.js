const { handleClockButton } = require('../commands/clock');
const { handleSessionJoin, handleSessionPanelButton, handleSessionReward } = require('../commands/operations');
const { handleAnnouncementManagerInteraction } = require('../commands/announcementManager');
const { handleVehicleButton } = require('../commands/vehicles');
const { handleTownJobButton } = require('../commands/townJobs');
const { handleEconomyButton } = require('../commands/economy');
const { handlePoliceButton } = require('../commands/tickets');
const { updateReport } = require('../commands/safety');
const { handleStaffCenterButton, handleShiftReminder } = require('../commands/staffCenter');

async function handleButton(interaction, ctx) {
  const premadeMatch = interaction.customId.match(/^gv:premade_action:([^:]+):(\d+)$/);
  if (premadeMatch) {
    const [, panelKey, rawIndex] = premadeMatch;
    const row = ctx.db.prepare('SELECT button_config_json FROM panel_editor_configs WHERE panel_key = ?').get(panelKey);
    let config = [];
    try { config = JSON.parse(row?.button_config_json || '[]'); } catch {}
    const button = config[Number(rawIndex)];
    if (!button) return interaction.reply({ content: 'This button action is no longer available.', ephemeral: true });
    const action = String(button.action || '').trim();
    if (action.startsWith('form:')) {
      return require('../commands/universalForms').openUniversalFormById(interaction, ctx, action.slice(5));
    }
    if (action.startsWith('panel:')) {
      const payload = await require('../commands/panelEditor').renderPanelPayload(ctx.db, action.slice(6), interaction.client);
      return payload ? interaction.reply({ ...payload, ephemeral: true }) : interaction.reply({ content: 'That panel is unavailable.', ephemeral: true });
    }
    if (action.startsWith('reply:')) return interaction.reply({ content: action.slice(6), ephemeral: true, allowedMentions: { parse: [] } });
    if (action.startsWith('dm:')) {
      try { await interaction.user.send({ content: action.slice(3), allowedMentions: { parse: [] } }); return interaction.reply({ content: 'Sent privately.', ephemeral: true }); }
      catch { return interaction.reply({ content: 'Could not send a DM.', ephemeral: true }); }
    }
    if (action.startsWith('role:') && /^role:\d{17,20}$/.test(action)) {
      return require('../commands/customPanels').executePanelAction(interaction, ctx, 'panel', action);
    }
    if (action.startsWith('channel:') && /^channel:\d{17,20}$/.test(action)) {
      return require('../commands/customPanels').executePanelAction(interaction, ctx, 'panel', action);
    }
    return require('../commands/customPanels').executePanelAction(interaction, ctx, 'feature', action);
  }
  const application = interaction.customId.match(/^gv:application:(atsv|driver_license)$/);
  if (application) {
    const form = ctx.db.prepare('SELECT form_id FROM universal_forms WHERE guild_id = ? AND workflow_type = ? AND enabled = 1 AND deleted_at IS NULL')
      .get(interaction.guildId, application[1]);
    if (!form) return interaction.reply({ content: 'That application is not enabled yet.', ephemeral: true });
    return require('../commands/universalForms').openUniversalFormById(interaction, ctx, form.form_id);
  }
  if (interaction.customId.startsWith('gv:ticket:')
    || interaction.customId.startsWith('gv:police:')
    || interaction.customId === 'gv:economy:tickets') {
    return handlePoliceButton(interaction, ctx);
  }
  if (interaction.customId.startsWith('gv:economy:')) {
    return handleEconomyButton(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:session_panel:')
    || interaction.customId.startsWith('gv:session_action:')
    || interaction.customId.startsWith('gv:session_extra_reward:')) {
    return handleSessionPanelButton(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:townjobs:')) {
    return handleTownJobButton(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:vehicle:')) {
    return handleVehicleButton(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:ann:')) {
    return handleAnnouncementManagerInteraction(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:center:')) {
    return handleStaffCenterButton(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:shiftrem:')) {
    return handleShiftReminder(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:clock_')
    || interaction.customId === 'gv:status'
    || interaction.customId === 'gv:activity') {
    return handleClockButton(interaction, ctx);
  }

  if (interaction.customId.startsWith('gv:session_join:')) {
    const sessionId = Number(interaction.customId.split(':').at(-1));
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
      return interaction.reply({ content: 'That session button is invalid.', ephemeral: true });
    }
    return handleSessionJoin(interaction, ctx, sessionId);
  }

  if (interaction.customId.startsWith('gv:session_reward:')) {
    const match = interaction.customId.match(/^gv:session_reward:(\d{1,12})$/);
    if (!match) return interaction.reply({ content: 'That session reward button is invalid.', ephemeral: true });
    return handleSessionReward(interaction, ctx, Number(match[1]));
  }

  if (interaction.customId.startsWith('gv:report:')) return updateReport(interaction, ctx);
  return interaction.reply({ content: 'This button is not recognized. Run `/staff-panel` for a current panel.', ephemeral: true });
}

module.exports = { handleButton };