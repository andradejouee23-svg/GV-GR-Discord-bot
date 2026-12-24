const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../../config');
const {
  addStaffNote,
  addStaffWarning,
  adjustStaffPoints,
  applyStaffStatus,
  closeShiftByManagement,
  correctCompletedShift,
  getAuditLogs,
  getManagementRoster,
  getPointsLeaderboard,
  getPunishments,
  getRecentShiftActivity,
  getStaffStats,
  getWeekStart,
  logAudit,
  resetStaffStreak,
} = require('../services/staffRewards');
const { formatDuration } = require('../utils/format');
const {
  fetchGuildMember,
  getConfigValue,
  getInteractionMember,
  hasRoleGroup,
  makeEmbed,
  setConfigValue,
  unixTime,
} = require('../utils/discord');
const { isManagement, isOwner } = require('./staffCenter');
const { refreshExistingPanel, openPanelEditor, listPanelEditorCheckpoints, restorePanelEditorCheckpoint, panelEditorStatusEmbeds } = require('./panelEditor');

const pendingDuration = 5 * 60 * 1000;
const actionLabels = {
  add_points: 'Add Staff Points',
  remove_points: 'Remove Staff Points',
  warning: 'Staff Warning',
  break_1d: 'Take a 1-day Admin Break',
  break_3d: 'Take a 3-day Admin Break',
  break_7d: 'Take a 7-day Admin Break',
  suspend_7d: 'Suspend Staff for 7 days',
  demote: 'Demote Staff',
  remove: 'Remove From Staff',
  note: 'Add Private Note',
  reset_streak: 'Reset Staff Streak',
  close_shift: 'Close Active Shift',
  correct_shift: 'Correct Most Recent Shift',
};

function memberIsManager(member, guild, db) {
  return isManagement(member, guild, db);
}

function memberIsOwner(member, guild, db) {
  return isOwner(member, guild, db);
}

function managementComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:overview').setLabel('Overview').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('mgmt:activity').setLabel('Recent Activity').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:leaderboard').setLabel('Weekly Leaderboard').setEmoji('🏆').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:economy').setLabel('Economy').setEmoji('💰').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mgmt:vehicles').setLabel('Member Vehicle Management').setEmoji('🚘').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder().setCustomId('mgmt:staff_history').setPlaceholder('View a staff member’s history'),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:forms').setLabel('Forms').setEmoji('📝').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:townjobs').setLabel('Jobs & Payroll').setEmoji('🏢').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:universal_forms').setLabel('Universal Forms').setEmoji('📋').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:panel_editor').setLabel('Panels').setEmoji('🎨').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:applications').setLabel('Applications').setEmoji('🪪').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:police_dashboard').setLabel('Police Dashboard').setEmoji('🚓').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:social').setLabel('Social Updates').setEmoji('📡').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:businesses').setLabel('Businesses').setEmoji('🏢').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:emergency_status').setLabel('Editor Status').setEmoji('📊').setStyle(ButtonStyle.Success),
    ),
  ];
}

function ownerComponents(db) {
  const deletionLoggingEnabled = Boolean(getConfigValue(db, 'MESSAGE_DELETE_LOGGING_ENABLED'));
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('owner:overview').setLabel('Overview').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('owner:audit').setLabel('Audit Log').setEmoji('📚').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('owner:activity').setLabel('Recent Activity').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('owner:toggle_message_delete_logging')
        .setLabel(deletionLoggingEnabled ? 'Disable Delete Logs' : 'Enable Delete Logs')
        .setEmoji('🗑️').setStyle(deletionLoggingEnabled ? ButtonStyle.Danger : ButtonStyle.Success),
    ),
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder().setCustomId('owner:select_staff').setPlaceholder('Select a staff member for owner actions'),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('owner:reset_economy')
        .setLabel('Reset Economy Balances')
        .setEmoji('💸')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId('owner:emergency')
        .setLabel('Emergency Recovery')
        .setEmoji('🛡️')
        .setStyle(ButtonStyle.Primary),
    ),
  ];
}

function rosterEmbed(db, owner = false) {
  const roster = getManagementRoster(db);
  const active = roster.filter((row) => row.active_started_at);
  const body = roster.slice(0, 18).map((row) => {
    const shift = row.active_started_at
      ? `On duty since ${unixTime(row.active_started_at, 'R')}`
      : `Last active ${row.last_active_at ? unixTime(row.last_active_at, 'R') : 'never'}`;
    return `<@${row.user_id}> • ${row.role_name} • ${row.status ?? 'active'}\n${shift} • ${formatDuration(row.completed_seconds)} • ${row.total_points} points • ${row.current_streak}-day streak`;
  });
  const leaderboard = getPointsLeaderboard(db, { start: `${getWeekStart()}T00:00:00.000Z`, end: `${new Date(Date.parse(`${getWeekStart()}T00:00:00.000Z`) + 7 * 86400_000).toISOString().slice(0, 10)}T00:00:00.000Z` });
  const weekRanks = leaderboard.slice(0, 5).map((row, index) => `${index + 1}. <@${row.user_id}> • ${row.points} points`).join('\n') || 'No weekly points yet.';
  const embed = makeEmbed(owner ? config.EMBED_COLORS.management : config.EMBED_COLORS.info,
    owner ? '👑 GV GR Owner Dashboard' : '🛡️ GV GR Management Dashboard',
    `Staff on duty: **${active.length}**\nStaff in database: **${roster.length}**\nWeekly goal: **${config.WEEKLY_GOAL_HOURS} hours**${owner ? `\nMessage deletion logs: **${getConfigValue(db, 'MESSAGE_DELETE_LOGGING_ENABLED') ? 'Enabled' : 'Disabled'}**` : ''}\n\n${body.join('\n\n') || 'No staff records yet.'}`)
    .addFields({ name: 'Weekly Points Leaders', value: weekRanks });
  if (roster.length > 18) embed.setFooter({ text: `Showing 18 of ${roster.length} staff records. Select a member for full history.` });
  return embed;
}

function activityEmbed(db) {
  const rows = getRecentShiftActivity(db, 12);
  const text = rows.map((row) => {
    const status = row.status === 'active'
      ? `checked in ${unixTime(row.started_at, 'R')}`
      : `checked out ${unixTime(row.ended_at, 'R')} • ${formatDuration(row.duration_seconds)}`;
    return `<@${row.user_id}> • ${status}`;
  }).join('\n');
  return makeEmbed(config.EMBED_COLORS.info, '📈 Recent Staff Activity', text || 'No shifts have been recorded.');
}

function weeklyLeaderboardEmbed(db) {
  const weekStart = getWeekStart();
  const weekEndDate = new Date(`${weekStart}T00:00:00.000Z`);
  weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 7);
  const rows = getPointsLeaderboard(db, { start: `${weekStart}T00:00:00.000Z`, end: weekEndDate.toISOString() });
  const medals = ['🥇', '🥈', '🥉'];
  const description = rows.map((row, index) => `${medals[index] ?? `${index + 1}.`} <@${row.user_id}> • **${row.points} points**`).join('\n');
  return makeEmbed(config.EMBED_COLORS.info, '🏆 Weekly Staff Points', description || 'No points have been earned this week.');
}

function staffHistoryEmbed(db, userId) {
  const staff = db.prepare('SELECT * FROM staff WHERE user_id = ?').get(userId);
  if (!staff) return makeEmbed(config.EMBED_COLORS.warning, 'Staff History', 'This member does not have a staff record.');
  const stats = getStaffStats(db, userId);
  const actions = getPunishments(db, userId, 5);
  const notes = db.prepare('SELECT author_id, note, created_at FROM staff_notes WHERE user_id = ? ORDER BY id DESC LIMIT 5').all(userId);
  const recentActions = actions.map((row) => `${row.action} • ${unixTime(row.created_at, 'd')} • ${row.reason || 'No reason recorded'}`).join('\n') || 'None';
  const recentNotes = notes.map((row) => `${unixTime(row.created_at, 'd')} by <@${row.author_id}>: ${row.note}`).join('\n') || 'None';
  return makeEmbed(config.EMBED_COLORS.management, `Staff History • ${staff.username}`,
    `**Role:** ${staff.role_name}\n**Points:** ${stats.totalPoints}\n**Total hours:** ${formatDuration(stats.totalSeconds)}\n**Weekly hours:** ${formatDuration(stats.weeklySeconds)}\n**Streak:** ${stats.currentStreak} days\n**Status:** ${require('../services/staffRewards').currentStatus(db, userId).status}`)
    .addFields(
      { name: 'Warnings and Actions', value: recentActions.slice(0, 1024) },
      { name: 'Management Notes', value: recentNotes.slice(0, 1024) },
    );
}

  function managementShiftActions(db, userId) {
    const choices = [];
    if (db.prepare("SELECT id FROM shifts WHERE user_id = ? AND status = 'active'").get(userId)) {
      choices.push({ label: 'Close Active Shift', value: 'close_shift', emoji: '🔴' });
    }
    if (db.prepare('SELECT id FROM shifts WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId)) {
      choices.push({ label: 'Correct Most Recent Shift', value: 'correct_shift', emoji: '🕒' });
    }
    if (!choices.length) return [];
    return [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`mgmt:shift_action:${userId}`)
      .setPlaceholder('Close or correct this staff member’s shift')
      .addOptions(choices))];
  }

function auditEmbed(db) {
  const rows = getAuditLogs(db, 12);
  const description = rows.map((row) =>
    `**${row.action}** • ${unixTime(row.created_at, 'R')}\nActor <@${row.actor_id}> → <@${row.target_id}>${row.reason ? ` • ${row.reason}` : ''}${row.previous_value != null || row.new_value != null ? `\n${row.previous_value ?? '—'} → ${row.new_value ?? '—'}` : ''}`)
    .join('\n\n');
  return makeEmbed(config.EMBED_COLORS.management, '📚 Staff Audit Log', description || 'No audited management actions yet.');
}

async function openManagementDashboard(interaction, ctx) {
  return interaction.reply({ embeds: [rosterEmbed(ctx.db)], components: managementComponents(), ephemeral: true });
}

async function openOwnerDashboard(interaction, ctx) {
  return interaction.reply({ embeds: [rosterEmbed(ctx.db, true)], components: ownerComponents(ctx.db), ephemeral: true });
}

async function requireManagerInteraction(interaction, ctx, ownerOnly = false) {
  const member = await getInteractionMember(interaction);
  const allowed = ownerOnly
    ? memberIsOwner(member, interaction.guild, ctx.db)
    : memberIsManager(member, interaction.guild, ctx.db);
  if (allowed) return true;
  await interaction.reply({ content: ownerOnly ? 'Only the server owner or a configured Owner role can use this control.' : 'A configured management role is required for this control.', ephemeral: true });
  return false;
}

function businessManagementPayload(db, guildId, selectedBusinessId = null) {
  const businesses = db.prepare(`
    SELECT business_id, name, owner_id, status FROM businesses
    WHERE guild_id = ? ORDER BY name
  `).all(guildId);
  const select = new StringSelectMenuBuilder()
    .setCustomId('mgmt:businesses:select')
    .setPlaceholder('Select a business')
    .addOptions(businesses.slice(0, 25).map((business) => ({
      label: business.name.slice(0, 100),
      description: `${business.status} • Owner ${business.owner_id}`.slice(0, 100),
      value: business.business_id,
      default: business.business_id === selectedBusinessId,
    })));
  const components = [new ActionRowBuilder().addComponents(select)];
  if (selectedBusinessId) {
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`mgmt:businesses:transfer:${selectedBusinessId}`).setLabel('Transfer Ownership').setEmoji('👤').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`mgmt:businesses:delete:${selectedBusinessId}`).setLabel('Delete Listing & Business').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
    ));
  }
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🏢 Business Management',
      businesses.length ? 'Select a business to transfer ownership or permanently delete the business and listing.' : 'There are no registered businesses.')],
    components,
  };
}

async function handleManagementButton(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:')) return null;
  if (!await requireManagerInteraction(interaction, ctx)) return;
  switch (interaction.customId) {
    case 'mgmt:overview': return interaction.update({ embeds: [rosterEmbed(ctx.db)], components: managementComponents() });
    case 'mgmt:activity': return interaction.update({ embeds: [activityEmbed(ctx.db)], components: managementComponents() });
    case 'mgmt:leaderboard': return interaction.update({ embeds: [weeklyLeaderboardEmbed(ctx.db)], components: managementComponents() });
    case 'mgmt:vehicles': return interaction.reply({
      ...require('../commands/vehicles').vehicleMemberPickerPayload(),
      ephemeral: true,
    });
    case 'mgmt:clear-bots': return require('./clearBotMessages').openCleanupChannelPicker(interaction, ctx);
    case 'mgmt:forms': return require('./forms').openFormsDashboard(interaction, ctx);
    case 'mgmt:townjobs': return require('./townJobs').openTownJobsManagementDashboard(interaction, ctx);
    case 'mgmt:universal_forms': return interaction.update({
      ...require('./universalForms').formDashboardPayload(ctx.db, interaction.guildId),
    });
    case 'mgmt:panel_editor': return require('./panelEditor').openPanelEditor(interaction, ctx);
    case 'mgmt:emergency_status':
      return interaction.update({
        embeds: panelEditorStatusEmbeds(ctx.db, interaction.guildId),
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('mgmt:overview').setLabel('Back to Management').setEmoji('🛡️').setStyle(ButtonStyle.Primary),
        )],
      });
    case 'mgmt:applications': return require('./applications').openApplicationsManagementDashboard(interaction, ctx);
    case 'mgmt:police_dashboard': return require('./tickets').openPoliceDashboard(interaction, ctx);
    case 'mgmt:social': return require('./socialUpdates').openSocialDashboard(interaction, ctx);
    case 'mgmt:businesses': return interaction.update(businessManagementPayload(ctx.db, interaction.guildId));
    case 'mgmt:businesses:delete_confirm':
      break;
    default:
      if (interaction.customId.startsWith('mgmt:businesses:delete:')) {
        const businessId = interaction.customId.split(':')[3];
        return interaction.update({
          embeds: [makeEmbed(config.EMBED_COLORS.danger, 'Delete Business',
            'Confirm permanent deletion. This removes the business, listing, jobs, employees, applications, shop records, and tracked announcements.')],
          components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`mgmt:businesses:delete_confirm:${businessId}`).setLabel('Confirm Delete').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`mgmt:businesses:delete_cancel:${businessId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
          )],
        });
      }
      if (interaction.customId.startsWith('mgmt:businesses:delete_cancel:')) {
        const businessId = interaction.customId.split(':')[3];
        return interaction.update(businessManagementPayload(ctx.db, interaction.guildId, businessId));
      }
      if (interaction.customId.startsWith('mgmt:businesses:delete_confirm:')) {
        const businessId = interaction.customId.split(':')[3];
        const businesses = require('./businesses');
        const business = ctx.db.prepare('SELECT * FROM businesses WHERE business_id = ? AND guild_id = ?')
          .get(businessId, interaction.guildId);
        if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
        await businesses.removeBusinessPublishedMessages(interaction.client, ctx.db, business).catch((error) => {
          console.error(`Could not remove published business messages ${businessId}:`, error);
        });
        const result = require('../services/businesses').removeBusinessByStaff(ctx.db, {
          businessId,
          guildId: interaction.guildId,
        });
        return result.ok
          ? interaction.update(businessManagementPayload(ctx.db, interaction.guildId))
          : interaction.reply({ content: result.error, ephemeral: true });
      }
      if (interaction.customId.startsWith('mgmt:businesses:transfer:')) {
        const businessId = interaction.customId.split(':')[3];
        return interaction.reply({
          embeds: [makeEmbed(config.EMBED_COLORS.management, 'Transfer Business Ownership',
            'Select the member who should become the new owner.')],
          components: [new ActionRowBuilder().addComponents(
            new UserSelectMenuBuilder().setCustomId(`mgmt:businesses:transfer_user:${businessId}`)
              .setPlaceholder('Select new owner').setMinValues(1).setMaxValues(1),
          )],
          ephemeral: true,
        });
      }
      if (interaction.customId.startsWith('mgmt:vehicle:')) {
        return require('./vehicles').handleVehicleManagementButton(interaction, ctx);
      }
      return interaction.reply({ content: 'Unknown management control.', ephemeral: true });
  }
}

async function handleManagementSelect(interaction, ctx) {
  if (interaction.customId === 'mgmt:businesses:select') {
    if (!await requireManagerInteraction(interaction, ctx)) return;
    return interaction.update(businessManagementPayload(ctx.db, interaction.guildId, interaction.values[0]));
  }
  if (interaction.customId.startsWith('mgmt:businesses:transfer_user:')) {
    if (!await requireManagerInteraction(interaction, ctx)) return;
    const businessId = interaction.customId.split(':')[3];
    const result = require('../services/businesses').transferBusinessOwner(ctx.db, {
      businessId,
      guildId: interaction.guildId,
      newOwnerId: interaction.values[0],
    });
    return result.ok
      ? interaction.update(businessManagementPayload(ctx.db, interaction.guildId, businessId))
      : interaction.reply({ content: result.error, ephemeral: true });
  }
  if (!['mgmt:staff_history', 'mgmt:vehicle:member'].includes(interaction.customId)) return null;
  if (!await requireManagerInteraction(interaction, ctx)) return;
  const userId = interaction.values[0];
  if (interaction.customId === 'mgmt:vehicle:member') {
    return require('./vehicles').showMemberVehicles(interaction, ctx, userId);
  }
  return interaction.update({
    embeds: [staffHistoryEmbed(ctx.db, userId)],
    components: [...managementComponents(), ...managementShiftActions(ctx.db, userId)],
  });
}

async function handleManagementShiftActionSelect(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:shift_action:')) return null;
  if (!await requireManagerInteraction(interaction, ctx)) return;
  const userId = interaction.customId.split(':').at(-1);
  const action = interaction.values[0];
  if (!['close_shift', 'correct_shift'].includes(action)
    || !ctx.db.prepare('SELECT user_id FROM staff WHERE user_id = ?').get(userId)) {
    return interaction.reply({ content: 'Invalid staff shift action.', ephemeral: true });
  }
  if (action === 'close_shift' && !ctx.db.prepare("SELECT id FROM shifts WHERE user_id = ? AND status = 'active'").get(userId)) {
    return interaction.reply({ content: 'That active shift has already ended.', ephemeral: true });
  }
  if (action === 'correct_shift' && !ctx.db.prepare('SELECT id FROM shifts WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId)) {
    return interaction.reply({ content: 'This staff member has no shift to correct.', ephemeral: true });
  }
  const modal = new ModalBuilder()
    .setCustomId(`mgmt:shift_modal:${userId}:${action}`)
    .setTitle(action === 'close_shift' ? 'Close Active Staff Shift' : 'Correct Staff Shift');
  if (action === 'correct_shift') {
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('started_at').setLabel('Correct start time (ISO 8601)').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true).setPlaceholder('Example: 2026-11-01T10:00:00Z.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ended_at').setLabel('Correct end time (ISO 8601)').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true).setPlaceholder('Example: 2026-11-01T12:00:00Z.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason for correction').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true).setPlaceholder('Explain why the recorded time needs correction.')),
    );
  } else {
    modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId('reason').setLabel('Reason for closing').setStyle(TextInputStyle.Paragraph)
      .setMaxLength(1000).setRequired(true).setPlaceholder('Explain why management is closing this shift.')));
  }
  return interaction.showModal(modal);
}

async function handleManagementShiftModal(interaction, ctx) {
  const [, , userId, action] = interaction.customId.split(':');
  if (!await requireManagerInteraction(interaction, ctx)) return;
  if (!['close_shift', 'correct_shift'].includes(action)
    || !ctx.db.prepare('SELECT user_id FROM staff WHERE user_id = ?').get(userId)) {
    return interaction.reply({ content: 'Invalid staff shift action.', ephemeral: true });
  }
  const reason = interaction.fields.getTextInputValue('reason').trim();
  if (!reason) return interaction.reply({ content: 'A reason is required to change a shift.', ephemeral: true });
  const data = action === 'correct_shift' ? {
    startedAt: interaction.fields.getTextInputValue('started_at').trim(),
    endedAt: interaction.fields.getTextInputValue('ended_at').trim(),
  } : {};
  const actionId = randomUUID();
  const now = new Date().toISOString();
  ctx.db.prepare(`
    INSERT INTO staff_pending_actions (action_id, actor_id, target_id, action, reason, data_json, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(actionId, interaction.user.id, userId, action, reason, JSON.stringify(data), new Date(Date.now() + pendingDuration).toISOString(), now);
  const staff = ctx.db.prepare('SELECT username FROM staff WHERE user_id = ?').get(userId);
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`mgmt:shift_confirm:${actionId}`).setLabel('Confirm').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`mgmt:shift_cancel:${actionId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );
  return interaction.reply({
    embeds: [makeEmbed(config.EMBED_COLORS.warning, 'Confirm Staff Shift Change',
      `**Action:** ${actionLabels[action]}\n**Member:** ${staff.username} (<@${userId}>)\n**Reason:** ${reason}\n\nThis confirmation expires in 5 minutes.`)],
    components: [buttons], ephemeral: true,
  });
}

async function handleManagementShiftConfirm(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:shift_confirm:')
    && !interaction.customId.startsWith('mgmt:shift_cancel:')) return null;
  if (!await requireManagerInteraction(interaction, ctx)) return;
  const [, verb, actionId] = interaction.customId.split(':');
  const pending = ctx.db.prepare('SELECT * FROM staff_pending_actions WHERE action_id = ?').get(actionId);
  if (!pending || pending.actor_id !== interaction.user.id || !['close_shift', 'correct_shift'].includes(pending.action)) {
    return interaction.reply({ content: 'This shift confirmation is missing or belongs to another manager.', ephemeral: true });
  }
  if (pending.status !== 'pending') return interaction.reply({ content: 'This shift action was already processed.', ephemeral: true });
  if (pending.expires_at <= new Date().toISOString()) {
    ctx.db.prepare("UPDATE staff_pending_actions SET status = 'expired' WHERE action_id = ? AND status = 'pending'").run(actionId);
    return interaction.reply({ content: 'This confirmation expired; create a new shift action if needed.', ephemeral: true });
  }
  if (verb === 'shift_cancel') {
    ctx.db.prepare("UPDATE staff_pending_actions SET status = 'cancelled' WHERE action_id = ? AND status = 'pending'").run(actionId);
    return interaction.update({ content: 'Shift action cancelled.', embeds: [], components: [] });
  }

  try {
    ctx.db.transaction(() => {
      const claimed = ctx.db.prepare("UPDATE staff_pending_actions SET status = 'confirmed' WHERE action_id = ? AND status = 'pending'").run(actionId);
      if (!claimed.changes) throw new Error('This shift action has already been processed.');
      const data = JSON.parse(pending.data_json);
      if (pending.action === 'close_shift') {
        const shift = ctx.db.prepare("SELECT id FROM shifts WHERE user_id = ? AND status = 'active'").get(pending.target_id);
        if (!shift) throw new Error('The active shift has already ended.');
        closeShiftByManagement(ctx.db, { shiftId: shift.id, actorId: interaction.user.id, reason: pending.reason });
      } else {
        const shift = ctx.db.prepare('SELECT id FROM shifts WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(pending.target_id);
        if (!shift) throw new Error('No shift exists to correct.');
        correctCompletedShift(ctx.db, {
          shiftId: shift.id, actorId: interaction.user.id,
          startedAt: data.startedAt, endedAt: data.endedAt, reason: pending.reason,
        });
      }
    })();
    return interaction.update({ content: 'The shift change was applied and saved to the audit log.', embeds: [], components: [] });
  } catch (error) {
    console.error('Management shift action failed:', error);
    return interaction.reply({ content: `Shift change was not applied: ${error.message}`, ephemeral: true });
  }
}

function ownerActionComponents(userId, hasActiveShift) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`owner:action:${userId}`)
    .setPlaceholder('Choose a confirmed Owner action')
    .addOptions(
      { label: 'Add Staff Points', value: 'add_points', emoji: '⭐' },
      { label: 'Remove Staff Points', value: 'remove_points', emoji: '⭐' },
      { label: 'Issue Warning', value: 'warning', emoji: '⚠️' },
      { label: 'Admin Break (1 day)', value: 'break_1d', emoji: '⏸️' },
      { label: 'Admin Break (3 days)', value: 'break_3d', emoji: '⏸️' },
      { label: 'Admin Break (7 days)', value: 'break_7d', emoji: '⏸️' },
      { label: 'Suspend Staff (7 days)', value: 'suspend_7d', emoji: '🚫' },
      { label: 'Demote Staff', value: 'demote', emoji: '🔻' },
      { label: 'Remove From Staff', value: 'remove', emoji: '❌' },
      { label: 'Add Management Note', value: 'note', emoji: '📝' },
      { label: 'Reset Streak', value: 'reset_streak', emoji: '🔥' },
      { label: 'Correct Most Recent Shift', value: 'correct_shift', emoji: '🕒' },
      ...(hasActiveShift ? [{ label: 'Close Active Shift', value: 'close_shift', emoji: '🔴' }] : []),
    );
  return [
    new ActionRowBuilder().addComponents(menu),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('owner:overview').setLabel('Back to Owner Dashboard').setStyle(ButtonStyle.Secondary)),
  ];
}

async function handleOwnerSelect(interaction, ctx) {
  if (interaction.customId !== 'owner:select_staff') return null;
  if (!await requireManagerInteraction(interaction, ctx, true)) return;
  const userId = interaction.values[0];
  const staff = ctx.db.prepare('SELECT * FROM staff WHERE user_id = ?').get(userId);
  if (!staff) return interaction.reply({ content: 'That member does not have a staff record.', ephemeral: true });
  const stats = getStaffStats(ctx.db, userId);
  const active = Boolean(stats.activeShift);
  const embed = makeEmbed(config.EMBED_COLORS.management, `👑 Owner Actions • ${staff.username}`,
    `**Role:** ${staff.role_name}\n**Status:** ${require('../services/staffRewards').currentStatus(ctx.db, userId).status}\n**Points:** ${stats.totalPoints}\n**Total hours:** ${formatDuration(stats.totalSeconds)}\n**Current streak:** ${stats.currentStreak} days\n**Active shift:** ${active ? formatDuration(stats.activeShift.durationSeconds) : 'No active shift'}\n\nChoose an action below. Important actions require confirmation.`);
  return interaction.update({ embeds: [embed], components: ownerActionComponents(userId, active) });
}

function createActionModal(userId, action) {
  const modal = new ModalBuilder()
    .setCustomId(`owner:modal:${userId}:${action}`)
    .setTitle(actionLabels[action].slice(0, 45));
  if (action === 'correct_shift') {
    return modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('started_at').setLabel('Correct start time (ISO 8601)').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true).setPlaceholder('Example: 2026-11-01T10:00:00Z.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('ended_at').setLabel('Correct end time (ISO 8601)').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true).setPlaceholder('Example: 2026-11-01T12:00:00Z.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason for correction').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true).setPlaceholder('Explain why the recorded time needs correction.')),
    );
  }
  const rows = [];
  if (['add_points', 'remove_points'].includes(action)) {
    rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('amount').setLabel('Whole number of points').setStyle(TextInputStyle.Short).setMaxLength(6).setRequired(true).setPlaceholder('Example: 5.')));
  }
  rows.push(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason (required)').setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true).setPlaceholder('Add the context for this management action.')));
  return modal.addComponents(...rows);
}

async function handleOwnerActionSelect(interaction, ctx) {
  if (!interaction.customId.startsWith('owner:action:')) return null;
  if (!await requireManagerInteraction(interaction, ctx, true)) return;
  const userId = interaction.customId.split(':').at(-1);
  const action = interaction.values[0];
  if (!actionLabels[action] || !ctx.db.prepare('SELECT user_id FROM staff WHERE user_id = ?').get(userId)) {
    return interaction.reply({ content: 'Invalid staff action or staff member.', ephemeral: true });
  }
  if (action === 'close_shift' && !ctx.db.prepare("SELECT id FROM shifts WHERE user_id = ? AND status = 'active'").get(userId)) {
    return interaction.reply({ content: 'This staff member has no active shift to close.', ephemeral: true });
  }
  return interaction.showModal(createActionModal(userId, action));
}

async function handleOwnerActionModal(interaction, ctx) {
  const [, , userId, action] = interaction.customId.split(':');
  if (!await requireManagerInteraction(interaction, ctx, true)) return;
  if (!actionLabels[action] || !ctx.db.prepare('SELECT user_id FROM staff WHERE user_id = ?').get(userId)) {
    return interaction.reply({ content: 'Invalid staff action or staff member.', ephemeral: true });
  }
  const reason = interaction.fields.getTextInputValue('reason').trim();
  if (!reason) return interaction.reply({ content: 'A reason is required.', ephemeral: true });
  const data = {};
  data.actorName = interaction.user.username;
  if (['add_points', 'remove_points'].includes(action)) {
    const amount = Number(interaction.fields.getTextInputValue('amount'));
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000) {
      return interaction.reply({ content: 'Enter a whole number from 1 to 10000.', ephemeral: true });
    }
    data.amount = action === 'remove_points' ? -amount : amount;
  }
  if (action === 'correct_shift') {
    data.startedAt = interaction.fields.getTextInputValue('started_at').trim();
    data.endedAt = interaction.fields.getTextInputValue('ended_at').trim();
  }
  const now = new Date().toISOString();
  const actionId = randomUUID();
  ctx.db.prepare(`
    INSERT INTO staff_pending_actions (action_id, actor_id, target_id, action, reason, data_json, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(actionId, interaction.user.id, userId, action, reason, JSON.stringify(data), new Date(Date.now() + pendingDuration).toISOString(), now);

  const staff = ctx.db.prepare('SELECT username FROM staff WHERE user_id = ?').get(userId);
  const currentPoints = getStaffStats(ctx.db, userId).totalPoints;
  const pointLine = data.amount
    ? `\n**Points:** ${currentPoints} → ${currentPoints + data.amount}`
    : '';
  const confirm = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`owner:confirm:${actionId}`).setLabel('Confirm').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`owner:cancel:${actionId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );
  const embed = makeEmbed(config.EMBED_COLORS.warning, `Confirm: ${actionLabels[action]}`,
    `**Member:** ${staff.username} (<@${userId}>)${pointLine}\n**Reason:** ${reason}\n\nThis confirmation expires in 5 minutes.`);
  return interaction.reply({ embeds: [embed], components: [confirm], ephemeral: true });
}

function executeOwnerAction(db, pending, actorId) {
  const data = JSON.parse(pending.data_json);
  const common = { userId: pending.target_id, actorId, reason: pending.reason };
  switch (pending.action) {
    case 'reset_economy': {
      const count = db.prepare('UPDATE economy_accounts SET wallet_balance = 0, bank_balance = 0').run().changes;
      logAudit(db, {
        action: 'economy_balances_reset',
        targetId: 'economy',
        actorId,
        reason: pending.reason,
        previousValue: 'wallet and bank balances',
        newValue: `0 for ${count} account(s)`,
      });
      return { resetEconomyCount: count };
    }
    case 'add_points':
    case 'remove_points':
      return adjustStaffPoints(db, { ...common, amount: data.amount });
    case 'warning': {
      const staff = db.prepare('SELECT username FROM staff WHERE user_id = ?').get(pending.target_id);
      return addStaffWarning(db, { ...common, username: staff.username, actorName: data.actorName });
    }
    case 'break_1d':
    case 'break_3d':
    case 'break_7d':
      return applyStaffStatus(db, { ...common, action: 'break', durationSeconds: Number(pending.action.split('_')[1]) * 86400 });
    case 'suspend_7d':
      return applyStaffStatus(db, { ...common, action: 'suspend', durationSeconds: 7 * 86400 });
    case 'demote':
      return applyStaffStatus(db, { ...common, action: 'demote' });
    case 'remove':
      return applyStaffStatus(db, { ...common, action: 'remove' });
    case 'note': {
      const staff = db.prepare('SELECT username FROM staff WHERE user_id = ?').get(pending.target_id);
      return addStaffNote(db, { ...common, username: staff.username, actorName: data.actorName, note: pending.reason });
    }
    case 'reset_streak':
      return resetStaffStreak(db, common);
    case 'close_shift': {
      const shift = db.prepare("SELECT id FROM shifts WHERE user_id = ? AND status = 'active'").get(pending.target_id);
      if (!shift) throw new Error('The active shift has already ended.');
      return closeShiftByManagement(db, { shiftId: shift.id, actorId, reason: pending.reason });
    }
    case 'correct_shift': {
      const shift = db.prepare('SELECT id FROM shifts WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(pending.target_id);
      if (!shift) throw new Error('No shift exists to correct.');
      return correctCompletedShift(db, { shiftId: shift.id, actorId, startedAt: data.startedAt, endedAt: data.endedAt, reason: pending.reason });
    }
    default:
      throw new Error('This action is not supported.');
  }
}

async function handleOwnerConfirm(interaction, ctx) {
  const [namespace, verb, actionId] = interaction.customId.split(':');
  if (namespace !== 'owner' || !['confirm', 'cancel'].includes(verb)) return null;
  if (!await requireManagerInteraction(interaction, ctx, true)) return;
  const pending = ctx.db.prepare('SELECT * FROM staff_pending_actions WHERE action_id = ?').get(actionId);
  if (!pending || pending.actor_id !== interaction.user.id) {
    return interaction.reply({ content: 'This confirmation is missing, expired, or belongs to another Owner.', ephemeral: true });
  }
  if (pending.status !== 'pending') return interaction.reply({ content: 'This action was already confirmed or cancelled.', ephemeral: true });
  if (pending.expires_at <= new Date().toISOString()) {
    ctx.db.prepare("UPDATE staff_pending_actions SET status = 'expired' WHERE action_id = ? AND status = 'pending'").run(actionId);
    return interaction.reply({ content: 'This confirmation expired. Start the action again if it is still needed.', ephemeral: true });
  }
  if (verb === 'cancel') {
    ctx.db.prepare("UPDATE staff_pending_actions SET status = 'cancelled' WHERE action_id = ? AND status = 'pending'").run(actionId);
    return interaction.update({ content: 'Action cancelled.', embeds: [], components: [] });
  }

  try {
    const result = ctx.db.transaction(() => {
      const claimed = ctx.db.prepare("UPDATE staff_pending_actions SET status = 'confirmed' WHERE action_id = ? AND status = 'pending'").run(actionId);
      if (!claimed.changes) throw new Error('This action has already been processed.');
      return executeOwnerAction(ctx.db, pending, interaction.user.id);
    })();
    const confirmation = pending.action === 'reset_economy'
      ? 'Economy reset confirmed. All player wallet and bank balances are now zero. Economy history, shop items, jobs, and settings were preserved.'
      : `**${actionLabels[pending.action]}** confirmed for <@${pending.target_id}>. The action and audit record were saved.`;
    return interaction.update({ content: confirmation, embeds: [], components: [] });
  } catch (error) {
    console.error('Owner action failed:', error);
    return interaction.reply({ content: `Action was not applied: ${error.message}`, ephemeral: true });
  }
}

async function handleOwnerButton(interaction, ctx) {
  if (!interaction.customId.startsWith('owner:')) return null;
  if (!await requireManagerInteraction(interaction, ctx, true)) return;
  if (interaction.customId === 'owner:emergency_restore_select') {
    const panelKey = interaction.values?.[0];
    if (!panelKey) return interaction.reply({ content: 'Choose a panel checkpoint to restore.', ephemeral: true });
    return interaction.update({
      embeds: [makeEmbed(config.EMBED_COLORS.error, '🛡️ Confirm Panel Editor Recovery',
        `Restore the last known-good saved Editor checkpoint for **${panelKey}**?\n\nThis changes only that Panel Editor configuration. It does not factory-reset settings or other panels.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`owner:emergency_restore_confirm:${panelKey}`).setLabel('Restore Last Good Checkpoint').setEmoji('✅').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('owner:emergency').setLabel('Cancel').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
      )],
    });
  }
  if (interaction.customId.startsWith('owner:emergency_restore_confirm:')) {
    let deferred = false;
    if (typeof interaction.deferUpdate === 'function') {
      await interaction.deferUpdate();
      deferred = true;
    }
    const panelKey = interaction.customId.slice('owner:emergency_restore_confirm:'.length);
    const restored = restorePanelEditorCheckpoint(ctx.db, panelKey, interaction.user.id);
    if (!restored.ok) {
      return deferred && typeof interaction.editReply === 'function'
        ? interaction.editReply({ content: restored.error, embeds: [], components: [] })
        : interaction.reply({ content: restored.error, ephemeral: true });
    }
    let refresh;
    try { refresh = await refreshExistingPanel(ctx.client, ctx.db, panelKey); }
    catch (error) { refresh = { refreshed: false, reason: 'publish', error: error.message }; }
    const refreshText = refresh?.refreshed
      ? ` Published panel refresh completed (${refresh.count ?? 0}).`
      : refresh?.reason === 'no-existing-panel'
        ? ' No existing published panel was found; it will use this checkpoint the next time it is generated.'
        : ` Checkpoint restored, but published-panel refresh failed: ${refresh?.error ?? 'unknown error'}`;
    const payload = {
      embeds: [makeEmbed(config.EMBED_COLORS.active, '✅ Panel Editor Checkpoint Restored',
        `Restored the last known-good saved checkpoint for **${panelKey}**.${refreshText}`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('owner:emergency').setLabel('Emergency Recovery').setEmoji('🛡️').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('owner:overview').setLabel('Owner Dashboard').setEmoji('👑').setStyle(ButtonStyle.Secondary),
      )],
    };
    return deferred && typeof interaction.editReply === 'function'
      ? interaction.editReply(payload)
      : interaction.update(payload);
  }
  if (interaction.customId === 'owner:emergency') {
    const checkpoints = listPanelEditorCheckpoints(ctx.db);
    const checkpointText = checkpoints.length
      ? checkpoints.slice(0, 12).map((checkpoint) => `• **${checkpoint.panel_key}** — <t:${Math.floor(Date.parse(checkpoint.saved_at) / 1000)}:R>`).join('\n')
      : 'No successful saved checkpoints are available yet.';
    const panel = makeEmbed(config.EMBED_COLORS.management, '🛡️ GV GR • PREMIUM EMERGENCY RECOVERY',
      `Owner/co-owner recovery controls.\n\n**Last-good Editor checkpoints**\n${checkpointText}\n\nRestore changes only Panel Editor configuration; it never performs a settings or economy reset.`);
    const rows = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('owner:emergency_editor').setLabel('Reload Panel Editor').setEmoji('🎨').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('owner:emergency_refresh').setLabel('Refresh Published Panels').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('owner:emergency_status').setLabel('Recovery Status').setEmoji('📊').setStyle(ButtonStyle.Success),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('owner:emergency_restore').setLabel('Restore Last Good Editor').setEmoji('✅').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('owner:overview').setLabel('Owner Dashboard').setEmoji('👑').setStyle(ButtonStyle.Secondary),
      ),
    ];
    return interaction.update({ embeds: [panel], components: rows });
  }
  if (interaction.customId === 'owner:emergency_restore') {
    const checkpoints = listPanelEditorCheckpoints(ctx.db);
    if (!checkpoints.length) {
      return interaction.reply({ content: 'No successful saved Panel Editor checkpoints are available yet.', ephemeral: true });
    }
    return interaction.update({
      embeds: [makeEmbed(config.EMBED_COLORS.management, '🛡️ Choose Panel Editor Checkpoint',
        'Select a panel to restore. This restores its saved Editor configuration only; settings and other panels are preserved.')],
      components: [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('owner:emergency_restore_select')
          .setPlaceholder('Choose a panel checkpoint')
          .addOptions(checkpoints.slice(0, 25).map((checkpoint) => ({
            label: checkpoint.panel_key.slice(0, 100),
            value: checkpoint.panel_key,
            description: `Saved ${new Date(checkpoint.saved_at).toLocaleString('en-US')}`.slice(0, 100),
          }))),
      )],
    });
  }
  if (interaction.customId === 'owner:emergency_editor') {
    return openPanelEditor(interaction, ctx);
  }
  if (interaction.customId === 'owner:emergency_status') {
    const quickCheck = ctx.db.pragma('quick_check')[0]?.quick_check ?? 'unknown';
    const checkpointCount = ctx.db.prepare('SELECT COUNT(*) AS count FROM panel_editor_checkpoints').get().count;
    return interaction.update({
      embeds: [
        makeEmbed(config.EMBED_COLORS.info, '📊 Emergency Recovery Status',
          `Database: **${quickCheck}**\nPanel Editor checkpoints: **${checkpointCount}**\nBot: **${ctx.client.user?.tag ?? 'connected'}**\nNo recovery or restart action is available from this read-only status view.`),
        ...panelEditorStatusEmbeds(ctx.db, interaction.guildId),
      ],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('owner:emergency').setLabel('Back to Emergency Recovery').setEmoji('🛡️').setStyle(ButtonStyle.Primary),
      )],
    });
  }
  if (interaction.customId === 'owner:emergency_refresh') {
    let deferred = false;
    if (typeof interaction.deferUpdate === 'function') {
      await interaction.deferUpdate();
      deferred = true;
    }
    const keys = ['staff', 'economy', 'economy_daily', 'economy_games', 'economy_game_result',
      'ticket_citation', 'police_dashboard', 'shop', 'townjobs', 'vehicle', 'welcome', 'forms'];
    let refreshed = 0;
    let failed = 0;
    for (const key of keys) {
      try {
        const result = await refreshExistingPanel(ctx.client, ctx.db, key);
        if (result?.refreshed) refreshed += result.count ?? 1;
        else if (!['no-existing-panel'].includes(result?.reason)) failed += 1;
      } catch { failed += 1; }
    }
    const payload = {
      embeds: [makeEmbed(config.EMBED_COLORS.info, '🔄 Published Panel Refresh',
        `Existing published messages refreshed: **${refreshed}**\nFailed: **${failed}**`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('owner:emergency').setLabel('Back to Emergency Recovery').setEmoji('🛡️').setStyle(ButtonStyle.Primary),
      )],
    };
    return deferred && typeof interaction.editReply === 'function'
      ? interaction.editReply(payload)
      : interaction.update(payload);
  }
  if (interaction.customId === 'owner:reset_economy') {
    const actionId = randomUUID();
    const now = new Date().toISOString();
    ctx.db.prepare(`
      INSERT INTO staff_pending_actions (action_id, actor_id, target_id, action, reason, data_json, expires_at, created_at)
      VALUES (?, ?, 'economy', 'reset_economy', ?, '{}', ?, ?)
    `).run(actionId, interaction.user.id, 'Reset every player wallet and bank balance from the Owner Dashboard.', new Date(Date.now() + pendingDuration).toISOString(), now);
    return interaction.update({
      content: 'Confirm resetting every player wallet and bank balance to zero? Economy history, shop items, jobs, and settings will be preserved.',
      embeds: [],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`owner:confirm:${actionId}`).setLabel('Confirm Reset Economy').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`owner:cancel:${actionId}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      )],
    });
  }
  if (interaction.customId === 'owner:toggle_message_delete_logging') {
    const previous = Boolean(getConfigValue(ctx.db, 'MESSAGE_DELETE_LOGGING_ENABLED'));
    const enabled = !previous;
    setConfigValue(ctx.db, 'MESSAGE_DELETE_LOGGING_ENABLED', enabled);
    logAudit(ctx.db, {
      action: 'message_delete_logging_toggle',
      targetId: interaction.user.id,
      actorId: interaction.user.id,
      reason: `Message deletion logging ${enabled ? 'enabled' : 'disabled'} from the Owner Dashboard.`,
      previousValue: previous ? 'enabled' : 'disabled',
      newValue: enabled ? 'enabled' : 'disabled',
    });
    return interaction.update({
      embeds: [rosterEmbed(ctx.db, true)],
      components: ownerComponents(ctx.db),
    });
  }
  switch (interaction.customId) {
    case 'owner:overview': return interaction.update({ embeds: [rosterEmbed(ctx.db, true)], components: ownerComponents(ctx.db) });
    case 'owner:audit': return interaction.update({ embeds: [auditEmbed(ctx.db)], components: ownerComponents(ctx.db) });
    case 'owner:activity': return interaction.update({ embeds: [activityEmbed(ctx.db)], components: ownerComponents(ctx.db) });
    default: return null;
  }
}

async function handleOwnerHistorySelect(interaction, ctx) {
  if (!interaction.customId.startsWith('owner:')) return null;
  if (!await requireManagerInteraction(interaction, ctx, true)) return;
  if (interaction.customId !== 'owner:select_staff') return null;
  const userId = interaction.values[0];
  if (!ctx.db.prepare('SELECT user_id FROM staff WHERE user_id = ?').get(userId)) {
    return interaction.reply({ content: 'That member does not have a staff record.', ephemeral: true });
  }
  return interaction.update({ embeds: [staffHistoryEmbed(ctx.db, userId)], components: [
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`owner:action:${userId}`)
      .setPlaceholder('Choose an Owner-only staff action')
      .addOptions(Object.entries(actionLabels).map(([value, label]) => ({ label, value })))),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('owner:overview').setLabel('Back to Owner Dashboard').setStyle(ButtonStyle.Secondary)),
  ] });
}

module.exports = {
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
  openManagementDashboard,
  openOwnerDashboard,
};
