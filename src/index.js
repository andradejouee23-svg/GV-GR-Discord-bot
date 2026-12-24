require('dotenv').config();

const {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
} = require('discord.js');
const config = require('../config');
const { createDatabase } = require('./database');
const { commands } = require('./commands/definitions');
const { handleButton } = require('./buttons');
const { handleClockCommand } = require('./commands/clock');
const { handleClearBotMessagesButton, handleClearBotMessagesCommand, handleClearBotMessagesSelect } = require('./commands/clearBotMessages');
const { handleOperationsCommand, handleSessionPanelModal, submitSessionModal } = require('./commands/operations');
const { handleAnnouncementManagerInteraction } = require('./commands/announcementManager');
const { handleVehicleCommand, handleVehicleModal, processVehicleExpirations } = require('./commands/vehicles');
const {
  handleInsuranceButton,
  handleInsuranceCommand,
  handleInsuranceModal,
  processDriverLicenseExpirations,
  processInsuranceBilling,
} = require('./commands/insurance');
const {
  handleApplicationsCommand,
  handleApplicationsDashboardButton,
  handleApplicationsDashboardChannelSelect,
} = require('./commands/applications');
const {
  handleTownJobsCommand,
  handleTownJobsManagementButton,
  handleTownJobsManagementChannelSelect,
  handleTownJobsManagementModal,
  handleTownJobsManagementSelect,
} = require('./commands/townJobs');
const { handleEconomyCommand, handleEconomyGameSelect, handleEconomyManagementButton, handleEconomyManagementSelect, handleEconomyModal, handleEconomyUserSelect, handleShopPurchaseRoleSelect, processConnectFourTimers, processDailyStartupBonus, processEconomyCashDrops, processEconomyDailyPanel } = require('./commands/economy');
const { handleGiveawayButton, handleGiveawayCommand, processGiveaways } = require('./commands/giveaways');
const {
  handleTestingPanelAnswer,
  handleTestingPanelAction,
  handleTestingPanelButton,
  handleTestingPanelLinkedButton,
  handleTestingPanelModal,
  handleTestingPanelSelect,
  handleTestingResultPublishButton,
  openTestingPanelById,
} = require('./commands/testingPanels');
const { handleEmergencyCommand } = require('./commands/emergencyRecovery');
const { handleMemberCountCommand } = require('./commands/memberCount');
const {
  handleSocialCommand,
  handleVideoReportCommand,
  handleVideoReportAutocomplete,
  handleSocialManagementButton,
  handleSocialManagementModal,
  processSocialUpdates,
} = require('./commands/socialUpdates');
const { handlePanelEditorButton, handlePanelEditorChannelSelect, handlePanelEditorCommand, handlePanelEditorModal, handlePanelEditorSelect } = require('./commands/panelEditor');
const { handlePanelReviewButton } = require('./commands/panelReviews');
const {
  handleBusinessButton,
  handleBusinessCommand,
  handleBusinessModal,
  handleBusinessSelect,
} = require('./commands/businesses');
const {
  handleCustomPanelButton,
  handleCustomPanelChannelSelect,
  handleCustomPanelModal,
  handleCustomPanelSelect,
} = require('./commands/customPanels');
const { handleFormsCommand, handleFormsModal, handleFormsSelect } = require('./commands/forms');
const {
  handleFormReviewButton,
  handleFormReviewModal,
  handleLinkedFormButton,
  handleUniversalFormsButton,
  handleUniversalFormsButtonAction,
  handleUniversalFormsModal,
  handleUniversalFormsSelect,
  handleTestingAnswer,
  handleButtonChoiceAnswer,
  submitFormPage,
} = require('./commands/universalForms');
const { handleSalaryCommand } = require('./commands/salaries');
const { processTownJobsSalaries } = require('./services/economySalaries');
const { handleSafetyCommand, submitReport } = require('./commands/safety');
const { handleStaffCommand } = require('./commands/staff');
const { createTikTokOAuthServer } = require('./services/tiktokDisplayApi');
const {
  handlePoliceModal,
  handlePoliceUserSelect,
  handleTicketCommandRouter,
  handleTicketModal,
  processTicketDeadlines,
  processTicketRetention,
} = require('./commands/tickets');
const {
  handleStaffCenterCommand,
  handleShiftReminder,
  processShiftReminders,
  processStaffOfWeek,
  processWeeklyGoalReminders,
} = require('./commands/staffCenter');
const {
  handleManagementButton,
  handleManagementSelect,
  handleManagementShiftActionSelect,
  handleManagementShiftConfirm,
  handleManagementShiftModal,
  handleOwnerActionModal,
  handleOwnerActionSelect,
  handleOwnerButton,
  handleOwnerConfirm,
  handleOwnerHistorySelect,
} = require('./commands/staffManagement');
const { logMessageDeletion } = require('./events/messageDelete');
const { welcomeNewMember } = require('./events/memberJoin');
const { acknowledgeModalSubmit } = require('./utils/interaction');

function requireSetup() {
  const missing = [];
  if (!process.env.DISCORD_TOKEN || process.env.DISCORD_TOKEN === 'put_your_bot_token_here') missing.push('DISCORD_TOKEN in .env');
  if (!/^\d{17,20}$/.test(process.env.DISCORD_CLIENT_ID ?? '')) missing.push('DISCORD_CLIENT_ID in .env');
  if (!/^\d{17,20}$/.test(config.SERVER_ID)) missing.push('SERVER_ID in config.js');
  if (missing.length) {
    console.error(`Bot setup is incomplete. Configure: ${missing.join(', ')}.`);
    process.exitCode = 1;
    return false;
  }
  return true;
}

if (requireSetup()) {
  const db = createDatabase(config.DATABASE_PATH);
  const tiktokOAuthServer = createTikTokOAuthServer(db);
  const storageVerification = db._gvStorageVerification;
  console.log(`SQLite storage: ${storageVerification.databasePath}`);
  console.log(`SQLite verification: ${storageVerification.quickCheck}; ${storageVerification.tableCount} tables; persistentVolume=${storageVerification.persistentVolume}`);
  const completePastEvents = () => {
    db.prepare("UPDATE events SET status = 'completed' WHERE status = 'scheduled' AND starts_at <= ?")
      .run(new Date().toISOString());
  };
  const runStaffTasks = async () => {
    try {
      await processTicketDeadlines(client, db);
    } catch (error) {
      console.error('Ticket deadline processing failed:', error);
    }
    try {
      await processTicketRetention(client, db);
    } catch (error) {
      console.error('Ticket retention processing failed:', error);
    }
    try {
      await processShiftReminders(client, db);
      await processWeeklyGoalReminders(client, db);
      await processStaffOfWeek(client, db);
      processVehicleExpirations(db);
      await processTownJobsSalaries(client, db);
      await processEconomyCashDrops(client, db);
      await processEconomyDailyPanel(client, db);
    } catch (error) {
      console.error('Staff background task failed:', error);
    }
    try {
      await processInsuranceBilling(client, db);
      await processDriverLicenseExpirations(client, db);
    } catch (error) {
      console.error('Insurance or driver-license background task failed:', error);
    }
  };
  completePastEvents();
  const eventStatusTimer = setInterval(completePastEvents, 60_000);
  eventStatusTimer.unref();
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.GuildMessages,
  ];
  if (process.env.ENABLE_MESSAGE_CONTENT_INTENT === 'true') intents.push(GatewayIntentBits.MessageContent);
  const client = new Client({
    intents,
    partials: [Partials.Message],
  });
  const context = { client, db, config };
  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  context.rest = rest;
  let isClosing = false;
  let staffTaskTimer;
  let giveawayTaskTimer;
  let connectFourTimerTask;
  let socialTaskTimer;
  let socialTaskRunning = false;

  async function closeBot() {
    if (isClosing) return;
    isClosing = true;
    try {
      clearInterval(eventStatusTimer);
      if (staffTaskTimer) clearInterval(staffTaskTimer);
      if (giveawayTaskTimer) clearInterval(giveawayTaskTimer);
      if (connectFourTimerTask) clearInterval(connectFourTimerTask);
      if (socialTaskTimer) clearInterval(socialTaskTimer);
      if (tiktokOAuthServer?.listening) {
        await new Promise((resolve) => tiktokOAuthServer.close(resolve));
      }
      client.destroy();
      db.close();
    } catch (error) {
      console.error('Error while shutting down:', error);
      process.exitCode = 1;
    }
  }

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`${config.BOT_NAME} connected as ${readyClient.user.tag} (${readyClient.user.id}).`);
    if (!readyClient.guilds.cache.has(config.SERVER_ID)) {
      console.warn(`The bot is not currently a member of configured server ${config.SERVER_ID}. Slash commands can still register while the bot user is absent.`);
    } else {
      try {
        const result = await processDailyStartupBonus(readyClient, db, config.SERVER_ID);
        console.log(`Daily startup bonuses: ${result.granted} granted, ${result.skipped} already granted or bot accounts, ${result.failed} failed.`);
      } catch (error) {
        console.error('Daily startup bonus processing failed:', error);
      }
    }
    let giveawayTaskRunning = false;
    const runGiveawayTasks = async () => {
      if (giveawayTaskRunning) return;
      giveawayTaskRunning = true;
      try {
        await processGiveaways(client, db);
      } catch (error) {
        console.error('Giveaway processing failed:', error);
      } finally {
        giveawayTaskRunning = false;
      }
    };
    await runGiveawayTasks();
    giveawayTaskTimer = setInterval(runGiveawayTasks, 5_000);
    giveawayTaskTimer.unref();
    await runStaffTasks();
    await processSocialUpdates(client, db).catch((error) => {
      console.error('Initial social update processing failed:', error);
    });
    staffTaskTimer = setInterval(runStaffTasks, 15 * 60 * 1000);
    staffTaskTimer.unref();
    connectFourTimerTask = setInterval(() => {
      processConnectFourTimers(client, db).catch((error) => console.error('Connect Four timer processing failed:', error));
    }, 10_000);
    connectFourTimerTask.unref();
    const runSocialTasks = async () => {
      if (socialTaskRunning) return;
      socialTaskRunning = true;
      try {
        await processSocialUpdates(client, db);
      } catch (error) {
        console.error('Social update processing failed:', error);
      } finally {
        socialTaskRunning = false;
      }
    };
    socialTaskTimer = setInterval(runSocialTasks, 30_000);
    socialTaskTimer.unref();
    try {
      await rest.put(
        Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, config.SERVER_ID),
        { body: commands },
      );
      console.log(`Registered ${commands.length} slash commands in the configured server.`);
    } catch (error) {
      console.error('Could not register slash commands. Check DISCORD_CLIENT_ID, SERVER_ID, and the bot application:', error);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (!interaction.inGuild()) {
        if (interaction.isRepliable()) {
          await interaction.reply({ content: 'This bot can only be used inside the Greenville RP server.', ephemeral: true });
        }
        return;
      }

      if (interaction.isAutocomplete()) {
        if (interaction.commandName === 'video-report') {
          return handleVideoReportAutocomplete(interaction, context);
        }
        return interaction.respond([]);
      }

      if (interaction.isChatInputCommand()) {
        const handlers = [handleClockCommand, handleClearBotMessagesCommand, handleStaffCenterCommand, handleStaffCommand, handleOperationsCommand, handleVehicleCommand, handleApplicationsCommand, handleInsuranceCommand, handleTicketCommandRouter, handleFormsCommand, handlePanelEditorCommand, handleBusinessCommand, handleTownJobsCommand, handleEconomyCommand, handleSalaryCommand, handleGiveawayCommand, handleEmergencyCommand, handleMemberCountCommand, handleSocialCommand, handleVideoReportCommand, handleSafetyCommand];
        for (const handler of handlers) {
          const result = await handler(interaction, context);
          if (result !== null && result !== undefined) return;
          if (interaction.replied || interaction.deferred) return;
        }
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({ content: 'That command is not available.', ephemeral: true });
        }
        return;
      }

      if (interaction.isButton()) {
        if (interaction.customId.startsWith('gv:business:')) return handleBusinessButton(interaction, context);
        if (interaction.customId.startsWith('gv:insurance:')) {
          return handleInsuranceButton(interaction, context);
        }
        if (interaction.customId.startsWith('mgmt:social:')) {
          return handleSocialManagementButton(interaction, context);
        }
        if (interaction.customId.startsWith('gv:panel_review:vote:')) {
          return handlePanelReviewButton(interaction, context);
        }
        if (interaction.customId.startsWith('gv:testing_result:publish:')) {
          return handleTestingResultPublishButton(interaction, context);
        }
        if (interaction.customId.startsWith('mgmt:uf:')) {
          const result = await handleUniversalFormsButtonAction(interaction, context);
          if (result !== null) return result;
          return handleUniversalFormsButton(interaction, context);
        }
        if (interaction.customId.startsWith('gv:testing_panel:')) {
          const testingAnswer = await handleTestingPanelAnswer(interaction, context);
          if (testingAnswer !== null && testingAnswer !== undefined) return testingAnswer;
        }
        if (interaction.customId.startsWith('gv:testing_panel:open:')) {
          const panelId = interaction.customId.split(':').at(-1);
          return openTestingPanelById(interaction, context, panelId);
        }
        const testingPanelLink = await handleTestingPanelLinkedButton(interaction, context);
        if (testingPanelLink !== null && testingPanelLink !== undefined) return testingPanelLink;
        const giveawayResult = await handleGiveawayButton(interaction, context);
        if (giveawayResult !== null && giveawayResult !== undefined) return giveawayResult;
        if (interaction.customId.startsWith('gv:form:testing:')) {
          const testingResult = await handleTestingAnswer(interaction, context);
          if (testingResult !== null && testingResult !== undefined) return testingResult;
        }
        if (interaction.customId.startsWith('gv:form:abcd')) {
          const abcdResult = await handleButtonChoiceAnswer(interaction, context);
          if (abcdResult !== null && abcdResult !== undefined) return abcdResult;
        }
        if (interaction.customId.startsWith('gv:testing_panel:')) {
          return handleTestingPanelAnswer(interaction, context);
        }
        const linkedFormResult = await handleLinkedFormButton(interaction, context);
        if (linkedFormResult !== null) return linkedFormResult;
        if (interaction.customId.startsWith('gv:custom_panel:')
          || interaction.customId.startsWith('gv:support_ticket:')
          || interaction.customId.startsWith('gv:reaction_gate:permanent:')) {
          return handleCustomPanelButton(interaction, context);
        }
        if (interaction.customId.startsWith('gv:formreview:')) return handleFormReviewButton(interaction, context);
        if (interaction.customId.startsWith('gv:panel_editor:')) return handlePanelEditorButton(interaction, context);
        if (interaction.customId.startsWith('gv:clear-bots:')) return handleClearBotMessagesButton(interaction, context);
        if (interaction.customId.startsWith('mgmt:testing:')) {
          const actionResult = await handleTestingPanelAction(interaction, context);
          if (actionResult !== null && actionResult !== undefined) return actionResult;
          return handleTestingPanelButton(interaction, context);
        }
        if (interaction.customId === 'mgmt:economy') return handleEconomyManagementButton(interaction, context);
        if (interaction.customId.startsWith('mgmt:applications:')) return handleApplicationsDashboardButton(interaction, context);
        if (interaction.customId.startsWith('mgmt:townjobs:')) return handleTownJobsManagementButton(interaction, context);
        if (interaction.customId.startsWith('mgmt:shift_confirm:') || interaction.customId.startsWith('mgmt:shift_cancel:')) {
          return handleManagementShiftConfirm(interaction, context);
        }
        if (interaction.customId.startsWith('mgmt:')) return handleManagementButton(interaction, context);
        if (interaction.customId.startsWith('owner:confirm:') || interaction.customId.startsWith('owner:cancel:')) {
          return handleOwnerConfirm(interaction, context);
        }
        if (interaction.customId.startsWith('owner:')) return handleOwnerButton(interaction, context);
        return handleButton(interaction, context);
      }
      if (interaction.customId?.startsWith('gv:ann:') && (
        interaction.isStringSelectMenu()
        || interaction.isUserSelectMenu()
        || interaction.isChannelSelectMenu()
        || interaction.isRoleSelectMenu()
      )) {
        return handleAnnouncementManagerInteraction(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('gv:panel_editor:')) {
        return handlePanelEditorSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('gv:business:')) {
        return handleBusinessSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('gv:economy:staff:')) {
        return handleEconomyManagementSelect(interaction, context);
      }
      if (interaction.isRoleSelectMenu() && interaction.customId.startsWith('gv:economy:purchase:role:')) {
        return handleShopPurchaseRoleSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('mgmt:forms:')) {
        return handleFormsSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('mgmt:businesses:')) {
        return handleManagementSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId === 'mgmt:townjobs:select') {
        return handleTownJobsManagementSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('mgmt:uf:')) {
        return handleUniversalFormsSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('mgmt:testing:')) {
        return handleTestingPanelSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('gv:custom_panel:')) {
        return handleCustomPanelSelect(interaction, context);
      }
      if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('gv:custom_panel:channel:')) {
        return handleCustomPanelChannelSelect(interaction, context);
      }
      if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('gv:panel_editor:channel:')) {
        return handlePanelEditorChannelSelect(interaction, context);
      }
      if (interaction.isChannelSelectMenu() && interaction.customId === 'mgmt:townjobs:channel') {
        return handleTownJobsManagementChannelSelect(interaction, context);
      }
      if (interaction.isChannelSelectMenu() && interaction.customId.startsWith('mgmt:applications:channel:')) {
        return handleApplicationsDashboardChannelSelect(interaction, context);
      }
      if (interaction.isChannelSelectMenu() && interaction.customId === 'mgmt:clear-bots:channel') {
        return handleClearBotMessagesSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && (
        interaction.customId === 'gv:economy:games:select'
        || interaction.customId.startsWith('gv:economy:c4_menu:')
      )) {
        return handleEconomyGameSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && ['gv:police:notify_select', 'gv:police:revoke_select'].includes(interaction.customId)) {
        return require('./commands/tickets').handlePoliceSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('mgmt:vehicle:')) {
        return require('./commands/vehicles').handleVehicleManagementSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('owner:action:')) {
        return handleOwnerActionSelect(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId === 'owner:emergency_restore_select') {
        return handleOwnerButton(interaction, context);
      }
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith('mgmt:shift_action:')) {
        return handleManagementShiftActionSelect(interaction, context);
      }
      if (interaction.isUserSelectMenu()) {
        if (interaction.customId.startsWith('mgmt:businesses:')) {
          return handleManagementSelect(interaction, context);
        }
        if (interaction.customId.startsWith('gv:business:')) {
          return handleBusinessSelect(interaction, context);
        }
        if (interaction.customId === 'gv:economy:transfer:recipient'
          || interaction.customId === 'gv:economy:staff:reset-person-select') {
          return handleEconomyUserSelect(interaction, context);
        }
        if (['gv:police:license:select', 'gv:police:create_ticket:select'].includes(interaction.customId)) {
          return handlePoliceUserSelect(interaction, context);
        }
        if (interaction.customId === 'mgmt:staff_history') return handleManagementSelect(interaction, context);
        if (interaction.customId === 'mgmt:vehicle:member') return handleManagementSelect(interaction, context);
        if (interaction.customId === 'owner:select_staff') return handleOwnerHistorySelect(interaction, context);
      }
      if (interaction.isModalSubmit()) {
        await acknowledgeModalSubmit(interaction);
        if (interaction.customId.startsWith('gv:insurance:')) return handleInsuranceModal(interaction, context);
        if (interaction.customId.startsWith('mgmt:social:')) return handleSocialManagementModal(interaction, context);
        if (interaction.customId.startsWith('mgmt:testing:modal:')) return handleTestingPanelModal(interaction, context);
        if (interaction.customId.startsWith('gv:ticket:')) return handleTicketModal(interaction, context);
        if (interaction.customId.startsWith('gv:police:')) return handlePoliceModal(interaction, context);
        if (interaction.customId.startsWith('gv:form:submit:')) return submitFormPage(interaction, context);
        if (interaction.customId.startsWith('gv:formreview:note:')) return handleFormReviewModal(interaction, context);
        if (interaction.customId.startsWith('mgmt:uf:modal:')) return handleUniversalFormsModal(interaction, context);
        if (interaction.customId.startsWith('gv:custom_panel:modal:')) return handleCustomPanelModal(interaction, context);
        if (interaction.customId.startsWith('gv:panel_editor:')) return handlePanelEditorModal(interaction, context);
        if (interaction.customId.startsWith('gv:business:')) return handleBusinessModal(interaction, context);
        if (interaction.customId.startsWith('mgmt:forms:')) return handleFormsModal(interaction, context);
        if (interaction.customId.startsWith('gv:economy:')) return handleEconomyModal(interaction, context);
        if (interaction.customId === 'gv:report_submit') return submitReport(interaction, context);
        if (interaction.customId.startsWith('gv:session_start:')) return submitSessionModal(interaction, context);
        if (interaction.customId.startsWith('gv:session_panel_start:')) return handleSessionPanelModal(interaction, context);
        if (interaction.customId.startsWith('gv:ann:')) return handleAnnouncementManagerInteraction(interaction, context);
        if (interaction.customId.startsWith('gv:vehicle:')) return handleVehicleModal(interaction, context);
        if (interaction.customId.startsWith('owner:modal:')) return handleOwnerActionModal(interaction, context);
        if (interaction.customId.startsWith('mgmt:vehicle:')) return require('./commands/vehicles').handleVehicleManagementModal(interaction, context);
        if (interaction.customId.startsWith('mgmt:townjobs:modal:')) return handleTownJobsManagementModal(interaction, context);
        if (interaction.customId.startsWith('mgmt:shift_modal:')) return handleManagementShiftModal(interaction, context);
      }
    } catch (error) {
      if (error?.code === 10062) {
        console.warn('Discord interaction expired before it could be acknowledged.');
        return;
      }
      console.error('Interaction failed:', error);
      if (!interaction.isRepliable() || interaction.replied || interaction.deferred) {
        if (interaction.isRepliable() && (interaction.replied || interaction.deferred)) {
          await interaction.followUp({ content: 'Something went wrong while handling that request. The error has been logged.', ephemeral: true }).catch(() => {});
        }
        return;
      }
      await interaction.reply({ content: 'Something went wrong while handling that request. The error has been logged.', ephemeral: true }).catch(() => {});
    }
  });

  client.on(Events.MessageDelete, async (message) => {
    try {
      await logMessageDeletion(message, client, db);
    } catch (error) {
      console.error('Message deletion logging failed:', error);
    }
  });

  client.on(Events.GuildMemberAdd, async (member) => {
    try {
      await welcomeNewMember(member, db, client);
    } catch (error) {
      console.error('Welcome message delivery failed:', error);
    }
  });

  client.on(Events.Error, (error) => console.error('Discord client error:', error));
  client.on(Events.Warn, (message) => console.warn('Discord.js warning:', message));
  client.on(Events.GuildCreate, (guild) => {
    console.info(`Bot joined server "${guild.name}" (${guild.id}).`);
  });
  client.on(Events.GuildDelete, (guild) => {
    console.warn(`Bot lost access to server "${guild.name}" (${guild.id}). Check that server's Audit Log for a removal event.`);
  });
  process.on('SIGINT', closeBot);
  process.on('SIGTERM', closeBot);
  process.on('uncaughtException', (error) => {
    console.error('Uncaught exception:', error);
    process.exitCode = 1;
    closeBot();
  });
  process.on('unhandledRejection', (error) => console.error('Unhandled promise rejection:', error));

  client.login(process.env.DISCORD_TOKEN).catch((error) => {
    console.error(
      'Could not log in. Verify DISCORD_TOKEN. If Discord reports "Used disallowed intents", enable Server Members and Presence intents under Developer Portal → Bot → Privileged Gateway Intents.',
      error.message,
    );
    process.exitCode = 1;
    closeBot();
  });
}