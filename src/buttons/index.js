const { handleClockButton } = require('../commands/clock');
const { handleSessionJoin, handleSessionPanelButton, handleSessionReward } = require('../commands/operations');
const { handleAnnouncementManagerInteraction } = require('../commands/announcementManager');
const { handleVehicleButton } = require('../commands/vehicles');
const { handleTownJobButton } = require('../commands/townJobs');
const { handleEconomyButton } = require('../commands/economy');
const { handlePoliceButton } = require('../commands/tickets');
const { updateReport } = require('../commands/safety');
const { handleStaffCenterButton, handleShiftReminder } = require('../commands/staffCenter');
const { handleSocialLikeButton, handleSocialOpenButton } = require('../commands/socialUpdates');
const { handlePermanentRoleGateButton } = require('../commands/panelEditor');

async function handleButton(interaction, ctx) {
  if (interaction.customId.startsWith('gv:social:like:')) {
    return handleSocialLikeButton(interaction, ctx);
  }
  if (interaction.customId.startsWith('gv:social:open:youtube:')) {
    return handleSocialOpenButton(interaction, ctx);
  }
  if (interaction.customId.startsWith('gv:role_gate:permanent:')) {
    return handlePermanentRoleGateButton(interaction, ctx);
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
    || interaction.customId.startsWith('gv:session_extra:')
    || interaction.customId.startsWith('gv:session_checkin_reward:')) {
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