const {
  ChannelType,
  SlashCommandBuilder,
} = require('discord.js');
const { applicationCommands } = require('./applications');

const commandBuilders = [
  new SlashCommandBuilder()
    .setName('business')
    .setDescription('Publish business panels and listings (management).')
    .addSubcommand((subcommand) => subcommand.setName('panel').setDescription('Publish or refresh the public Business Create / Manage Hub.'))
    .addSubcommand((subcommand) => subcommand.setName('publish').setDescription('Publish or refresh a business listing in the configured forum.')
      .addStringOption((option) => option.setName('business').setDescription('Exact business name').setRequired(true).setMaxLength(80))),
  new SlashCommandBuilder()
    .setName('staff-panel')
    .setDescription('Post or refresh the GV GR staff duty panel.'),
  new SlashCommandBuilder()
    .setName('staff-center')
    .setDescription('Open your private GV GR Staff Center.'),
  new SlashCommandBuilder()
    .setName('clear-bot-messages')
    .setDescription('Clear recent bot messages from a channel (management).')
    .addChannelOption((option) => option.setName('channel').setDescription('Channel to inspect').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addIntegerOption((option) => option.setName('amount').setDescription('Number of recent messages to inspect').setRequired(true).setMinValue(1).setMaxValue(100)),
  new SlashCommandBuilder()
    .setName('management-dashboard')
    .setDescription('Open the private staff and system management dashboard.'),
  new SlashCommandBuilder()
    .setName('panel-editor')
    .setDescription('Customize existing panels or create custom panels (management).'),
  new SlashCommandBuilder()
    .setName('forms')
    .setDescription('Manage GV GR forms and reusable form workflows (management).')
    .addSubcommand((subcommand) => subcommand.setName('builder').setDescription('Create reusable forms and link them to Discord buttons.'))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('List form questions or inspect one form.')
      .addStringOption((option) => option.setName('form').setDescription('Form to inspect').addChoices(
        { name: 'Player Report', value: 'report' },
        { name: 'Vehicle Registration', value: 'vehicle_registration' },
        { name: 'RP Session', value: 'session' },
      )))
    .addSubcommand((subcommand) => subcommand.setName('edit').setDescription('Edit a question label or placeholder example.')
      .addStringOption((option) => option.setName('form').setDescription('Form to edit').setRequired(true).addChoices(
        { name: 'Player Report', value: 'report' },
        { name: 'Vehicle Registration', value: 'vehicle_registration' },
        { name: 'RP Session', value: 'session' },
      ))
      .addStringOption((option) => option.setName('question').setDescription('Question key shown by /forms list').setRequired(true).setMaxLength(32))
      .addStringOption((option) => option.setName('label').setDescription('New modal label').setMaxLength(45))
      .addStringOption((option) => option.setName('placeholder').setDescription('New example or input hint').setMaxLength(100))),
  new SlashCommandBuilder()
    .setName('owner-dashboard')
    .setDescription('Open the private owner control dashboard.'),
  new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('View staff hours ranked on the leaderboard.')
    .addStringOption((option) => option.setName('period').setDescription('Hours to compare').setRequired(true)
      .addChoices(
        { name: 'This week', value: 'weekly' },
        { name: 'This month', value: 'monthly' },
        { name: 'All time', value: 'alltime' },
      )),
  new SlashCommandBuilder()
    .setName('member-count')
    .setDescription('Show the current server member count publicly.'),
  new SlashCommandBuilder()
    .setName('session')
    .setDescription('Manage Greenville RP staff sessions.')
    .addSubcommand((subcommand) => subcommand.setName('configure').setDescription('Edit the saved Quick Start Session announcement defaults (management).')
      .addStringOption((option) => option.setName('name').setDescription('Default session title (blank removes it)').setMaxLength(100))
      .addBooleanOption((option) => option.setName('remove-title').setDescription('Remove the saved session title'))
      .addStringOption((option) => option.setName('description').setDescription('Default announcement text').setMaxLength(1000))
      .addStringOption((option) => option.setName('image-url').setDescription('HTTPS image URL').setMaxLength(500))
      .addBooleanOption((option) => option.setName('remove-image').setDescription('Remove the saved image'))
      .addStringOption((option) => option.setName('color').setDescription('Embed HEX color, such as #36A765').setMaxLength(7))
      .addStringOption((option) => option.setName('footer').setDescription('Announcement footer text').setMaxLength(200))
      .addStringOption((option) => option.setName('button-url').setDescription('Optional HTTPS link button URL').setMaxLength(512))
      .addStringOption((option) => option.setName('button-url-label').setDescription('Link button label').setMaxLength(80))
      .addStringOption((option) => option.setName('button-url-emoji').setDescription('Link button emoji').setMaxLength(100))
      .addIntegerOption((option) => option.setName('reward-amount').setDescription('Join reward in dollars; default 50, 0 disables it').setMinValue(0).setMaxValue(1_000_000_000))
      .addBooleanOption((option) => option.setName('remove-button-url').setDescription('Remove the optional link button'))
      .addStringOption((option) => option.setName('custom-actions').setDescription('Custom buttons: label|emoji|style|action per line; blank clears all').setMaxLength(4000)))
    .addSubcommand((subcommand) => subcommand.setName('players').setDescription('Set the displayed in-game player count (management).')
      .addIntegerOption((option) => option.setName('count').setDescription('Manual count, including unregistered players').setRequired(true).setMinValue(0).setMaxValue(10000)))
    .addSubcommand((subcommand) => subcommand.setName('start').setDescription('Start an RP session.')
      .addUserOption((option) => option.setName('host').setDescription('Staff member hosting the session').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('end').setDescription('End the active RP session.'))
    .addSubcommand((subcommand) => subcommand.setName('status').setDescription('View the active RP session.')),
  new SlashCommandBuilder()
    .setName('event')
    .setDescription('Create and manage staff events.')
    .addSubcommand((subcommand) => subcommand.setName('create').setDescription('Schedule an event.')
      .addStringOption((option) => option.setName('name').setDescription('Event name').setRequired(true).setMaxLength(100))
      .addStringOption((option) => option.setName('datetime').setDescription('Date/time with a timezone, e.g. 2026-10-04T18:00:00Z').setRequired(true).setMaxLength(50))
      .addStringOption((option) => option.setName('description').setDescription('Event details').setMaxLength(1000)))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('List upcoming events.'))
    .addSubcommand((subcommand) => subcommand.setName('cancel').setDescription('Cancel an event.')
      .addIntegerOption((option) => option.setName('id').setDescription('Event number').setRequired(true).setMinValue(1))),
  new SlashCommandBuilder()
    .setName('staffwarn')
    .setDescription('Record a staff warning.')
    .addUserOption((option) => option.setName('member').setDescription('Staff member').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason for the warning').setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName('staffnotes')
    .setDescription('Add or view private staff notes.')
    .addSubcommand((subcommand) => subcommand.setName('add').setDescription('Add a staff note.')
      .addUserOption((option) => option.setName('member').setDescription('Staff member').setRequired(true))
      .addStringOption((option) => option.setName('note').setDescription('Private note').setRequired(true).setMaxLength(1000)))
    .addSubcommand((subcommand) => subcommand.setName('view').setDescription('View staff notes.')
      .addUserOption((option) => option.setName('member').setDescription('Staff member').setRequired(true))),
  new SlashCommandBuilder()
    .setName('staffhistory')
    .setDescription('View warnings, notes, and shift history for a staff member.')
    .addUserOption((option) => option.setName('member').setDescription('Staff member').setRequired(true)),
  new SlashCommandBuilder()
    .setName('report')
    .setDescription('Submit a private player report to staff.'),
  new SlashCommandBuilder()
    .setName('staffannounce')
    .setDescription('Send an announcement to the staff channel.')
    .addStringOption((option) => option.setName('title').setDescription('Announcement title').setRequired(true).setMaxLength(200))
    .addStringOption((option) => option.setName('message').setDescription('Announcement').setRequired(true).setMaxLength(3000)),
  new SlashCommandBuilder()
    .setName('mod')
    .setDescription('Record or perform a player moderation action.')
    .addSubcommand((subcommand) => subcommand.setName('warn').setDescription('Record a player warning.')
      .addUserOption((option) => option.setName('member').setDescription('Player').setRequired(true))
      .addStringOption((option) => option.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(1000)))
    .addSubcommand((subcommand) => subcommand.setName('kick').setDescription('Kick a player.')
      .addUserOption((option) => option.setName('member').setDescription('Player').setRequired(true))
      .addStringOption((option) => option.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(1000)))
    .addSubcommand((subcommand) => subcommand.setName('ban').setDescription('Ban a player.')
      .addUserOption((option) => option.setName('member').setDescription('Player').setRequired(true))
      .addStringOption((option) => option.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(1000)))
    .addSubcommand((subcommand) => subcommand.setName('timeout').setDescription('Timeout a player.')
      .addUserOption((option) => option.setName('member').setDescription('Player').setRequired(true))
      .addIntegerOption((option) => option.setName('minutes').setDescription('Timeout length in minutes').setRequired(true).setMinValue(1).setMaxValue(40320))
      .addStringOption((option) => option.setName('reason').setDescription('Reason').setRequired(true).setMaxLength(1000))),
  new SlashCommandBuilder()
    .setName('staffconfig')
    .setDescription('Configure bot channels and staff roles.')
    .addSubcommand((subcommand) => subcommand.setName('channel').setDescription('Set a bot channel.')
      .addStringOption((option) => option.setName('setting').setDescription('Channel setting').setRequired(true)
        .addChoices(
          { name: 'Staff activity and panel', value: 'STAFF_ACTIVITY_CHANNEL_ID' },
          { name: 'Staff announcements', value: 'STAFF_ANNOUNCEMENT_CHANNEL_ID' },
          { name: 'Staff log', value: 'STAFF_LOG_CHANNEL_ID' },
          { name: 'Private reports', value: 'REPORT_CHANNEL_ID' },
          { name: 'RP sessions', value: 'SESSION_CHANNEL_ID' },
          { name: 'Events', value: 'EVENT_CHANNEL_ID' },
          { name: 'Vehicle registration panel', value: 'VEHICLE_REGISTRATION_CHANNEL_ID' },
          { name: 'Vehicle application review', value: 'VEHICLE_REVIEW_CHANNEL_ID' },
          { name: 'Insurance notifications', value: 'INSURANCE_NOTIFICATION_CHANNEL_ID' },
          { name: 'Business open announcements', value: 'BUSINESS_OPEN_ALERT_CHANNEL_ID' },
          { name: 'Business open review', value: 'BUSINESS_OPEN_REVIEW_CHANNEL_ID' },
          { name: 'Business Listing Forum', value: 'BUSINESS_LISTING_FORUM_ID' },
          { name: 'Approved vehicle media', value: 'VEHICLE_MEDIA_CHANNEL_ID' },
          { name: 'Public citation tickets', value: 'TICKET_CHANNEL_ID' },
          { name: 'Welcome messages', value: 'WELCOME_CHANNEL_ID' },
          { name: 'How to Join channel', value: 'HOW_TO_JOIN_CHANNEL_ID' },
          { name: 'Server Rules channel', value: 'SERVER_RULES_CHANNEL_ID' },
        ))
      .addChannelOption((option) => option.setName('channel').setDescription('Text channel or Business Listing Forum').setRequired(true)
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum))
      .addStringOption((option) => option.setName('button-label').setDescription('Welcome button label (How to Join / Server Rules only)').setMaxLength(80))
      .addStringOption((option) => option.setName('button-emoji').setDescription('Welcome button emoji (How to Join / Server Rules only)').setMaxLength(100))
      .addBooleanOption((option) => option.setName('button-enabled').setDescription('Show this button in welcome messages (defaults off for How to Join)')))
    .addSubcommand((subcommand) => subcommand.setName('role').setDescription('Add or remove a configured role.')
      .addStringOption((option) => option.setName('group').setDescription('Role group').setRequired(true)
        .addChoices(
          { name: 'Staff', value: 'staff' },
          { name: 'Police', value: 'police' },
          { name: 'Management', value: 'management' },
          { name: 'Owners', value: 'owners' },
          { name: 'Driver License', value: 'driver_license' },
          { name: 'Business Employee', value: 'business_employee' },
          { name: 'Support Admin', value: 'support_admin' },
        ))
      .addStringOption((option) => option.setName('action').setDescription('Add or remove this role').setRequired(true)
        .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }))
      .addRoleOption((option) => option.setName('role').setDescription('Role to update').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('toggle').setDescription('Enable or disable a bot system.')
      .addStringOption((option) => option.setName('setting').setDescription('System setting').setRequired(true)
        .addChoices({ name: 'Ticket system', value: 'TICKET_SYSTEM_ENABLED' }))
      .addBooleanOption((option) => option.setName('enabled').setDescription('Enable or disable the system').setRequired(true))),
  new SlashCommandBuilder()
    .setName('vehicle')
    .setDescription('Register and manage GV GR roleplay vehicles.')
    .addSubcommand((subcommand) => subcommand.setName('panel').setDescription('Post or refresh the vehicle registration panel.'))
    .addSubcommand((subcommand) => subcommand.setName('mine').setDescription('View your active registered vehicles.'))
    .addSubcommand((subcommand) => subcommand.setName('search').setDescription('Search vehicle registrations by plate (management).')
      .addStringOption((option) => option.setName('plate').setDescription('License plate to search for').setRequired(true).setMaxLength(16)))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('View a player’s active registered vehicles (management).')
      .addUserOption((option) => option.setName('member').setDescription('Player').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('history').setDescription('View a player’s registration history (management).')
      .addUserOption((option) => option.setName('member').setDescription('Player').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('update').setDescription('Update an approved vehicle registration (management).')
      .addIntegerOption((option) => option.setName('id').setDescription('Application ID').setRequired(true).setMinValue(1))
      .addStringOption((option) => option.setName('roblox').setDescription('Roblox username').setMaxLength(20))
      .addStringOption((option) => option.setName('vehicle').setDescription('Vehicle make and model').setMaxLength(4000))
      .addStringOption((option) => option.setName('plate').setDescription('License plate').setMaxLength(16))
      .addStringOption((option) => option.setName('state').setDescription('Registration state').setMaxLength(32))
      .addStringOption((option) => option.setName('color').setDescription('Vehicle color').setMaxLength(4000))
      .addStringOption((option) => option.setName('trim').setDescription('Optional vehicle trim').setMaxLength(4000))
      .addIntegerOption((option) => option.setName('year').setDescription('Vehicle year').setMinValue(1900).setMaxValue(2100))
      .addStringOption((option) => option.setName('image-url').setDescription('HTTPS vehicle picture URL').setMaxLength(500))
      .addBooleanOption((option) => option.setName('remove-image').setDescription('Remove the current vehicle picture')))
    .addSubcommand((subcommand) => subcommand.setName('revoke').setDescription('Revoke an approved registration (management).')
      .addIntegerOption((option) => option.setName('id').setDescription('Application ID').setRequired(true).setMinValue(1))
      .addStringOption((option) => option.setName('reason').setDescription('Reason for revocation').setRequired(true).setMaxLength(500)))
    .addSubcommand((subcommand) => subcommand.setName('expiration').setDescription('Set or clear a registration expiration (management).')
      .addIntegerOption((option) => option.setName('id').setDescription('Application ID').setRequired(true).setMinValue(1))
      .addStringOption((option) => option.setName('expires-at').setDescription('Future ISO date/time; omit to clear').setMaxLength(40))),
  new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Manage traffic citations and fine payments.')
    .addSubcommand((subcommand) => subcommand.setName('issue').setDescription('Post a public citation with wallet payment controls (police).')
      .addUserOption((option) => option.setName('member').setDescription('Player receiving the citation').setRequired(true))
      .addIntegerOption((option) => option.setName('fine').setDescription('Fine in virtual dollars').setRequired(true).setMinValue(1).setMaxValue(1000000000))
      .addStringOption((option) => option.setName('reason').setDescription('Citation reason').setRequired(true).setMaxLength(500)))
    .addSubcommand((subcommand) => subcommand.setName('mine').setDescription('View and pay your outstanding citations.'))
    .addSubcommand((subcommand) => subcommand.setName('pay').setDescription('Pay an outstanding citation from your wallet.')
      .addIntegerOption((option) => option.setName('ticket-id').setDescription('Ticket number').setRequired(true).setMinValue(1)))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('View recent open citations (police).'))
    .addSubcommand((subcommand) => subcommand.setName('cancel').setDescription('Void an unpaid citation (police).')
      .addIntegerOption((option) => option.setName('ticket-id').setDescription('Ticket number').setRequired(true).setMinValue(1))
      .addStringOption((option) => option.setName('reason').setDescription('Reason for voiding').setRequired(true).setMaxLength(500)))
    .addSubcommand((subcommand) => subcommand.setName('delete').setDescription('Delete a paid or void citation (police).')
      .addIntegerOption((option) => option.setName('ticket-id').setDescription('Ticket number').setRequired(true).setMinValue(1))),
  new SlashCommandBuilder()
    .setName('police-dashboard')
    .setDescription('Post or refresh the public Police Dashboard (management).')
    .addChannelOption((option) => option.setName('channel').setDescription('Public panel channel; defaults to this channel').addChannelTypes(ChannelType.GuildText)),
  new SlashCommandBuilder()
    .setName('townjobs')
    .setDescription('Configure the GV GR Town Jobs role panel.')
    .addSubcommand((subcommand) => subcommand.setName('configure').setDescription('Set the panel title, description, or destination channel.')
      .addStringOption((option) => option.setName('title').setDescription('Panel title').setMaxLength(256))
      .addStringOption((option) => option.setName('description').setDescription('Panel instructions').setMaxLength(4000))
      .addChannelOption((option) => option.setName('channel').setDescription('Panel destination channel').addChannelTypes(ChannelType.GuildText, ChannelType.GuildForum)))
    .addSubcommand((subcommand) => subcommand.setName('add').setDescription('Add a configurable job role button.')
      .addStringOption((option) => option.setName('label').setDescription('Button label').setRequired(true).setMaxLength(80))
      .addRoleOption((option) => option.setName('role').setDescription('Discord role to assign').setRequired(true))
      .addStringOption((option) => option.setName('description').setDescription('Job description').setMaxLength(200))
      .addStringOption((option) => option.setName('emoji').setDescription('Button emoji').setMaxLength(100))
      .addStringOption((option) => option.setName('action').setDescription('Role behavior').addChoices(
        { name: 'Give role', value: 'give' },
        { name: 'Give or remove on repeat click', value: 'toggle' },
        { name: 'Remove role', value: 'remove' },
      ))
      .addStringOption((option) => option.setName('style').setDescription('Button color').addChoices(
        { name: 'Blue', value: 'primary' },
        { name: 'Gray', value: 'secondary' },
        { name: 'Green', value: 'success' },
        { name: 'Red', value: 'danger' },
      )))
    .addSubcommand((subcommand) => subcommand.setName('edit').setDescription('Edit a configured job button.')
      .addStringOption((option) => option.setName('id').setDescription('Job button ID from /townjobs list').setRequired(true).setMaxLength(12))
      .addStringOption((option) => option.setName('label').setDescription('New button label').setMaxLength(80))
      .addRoleOption((option) => option.setName('role').setDescription('New Discord role'))
      .addStringOption((option) => option.setName('description').setDescription('New job description').setMaxLength(200))
      .addStringOption((option) => option.setName('emoji').setDescription('New button emoji').setMaxLength(100))
      .addStringOption((option) => option.setName('action').setDescription('New role behavior').addChoices(
        { name: 'Give role', value: 'give' },
        { name: 'Give or remove on repeat click', value: 'toggle' },
        { name: 'Remove role', value: 'remove' },
      ))
      .addStringOption((option) => option.setName('style').setDescription('New button color').addChoices(
        { name: 'Blue', value: 'primary' },
        { name: 'Gray', value: 'secondary' },
        { name: 'Green', value: 'success' },
        { name: 'Red', value: 'danger' },
      )))
    .addSubcommand((subcommand) => subcommand.setName('remove').setDescription('Remove a job button.')
      .addStringOption((option) => option.setName('id').setDescription('Job button ID from /townjobs list').setRequired(true).setMaxLength(12)))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('List configured job buttons.'))
    .addSubcommand((subcommand) => subcommand.setName('panel').setDescription('Publish or update the Town Jobs panel.')
      .addChannelOption((option) => option.setName('channel').setDescription('Override the configured panel channel').addChannelTypes(ChannelType.GuildText))),
  new SlashCommandBuilder()
    .setName('insurance')
    .setDescription('Configure vehicle insurance membership billing.')
    .addSubcommand((subcommand) => subcommand.setName('configure').setDescription('Set the initial and 48-hour renewal fee (management).')
      .addIntegerOption((option) => option.setName('amount').setDescription('Membership fee in Dollars').setRequired(true).setMinValue(1).setMaxValue(1000000000))),
  new SlashCommandBuilder()
    .setName('economy')
    .setDescription('Open your GV GR virtual economy account.')
    .addSubcommand((subcommand) => subcommand.setName('access-role').setDescription('Set the one role allowed to manage the economy (management).')
      .addRoleOption((option) => option.setName('role').setDescription('Economy management role').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('panel').setDescription('Post or refresh the Economy Panel (management).'))
    .addSubcommand((subcommand) => subcommand.setName('leaderboard-panel').setDescription('Post or refresh the public Economy Leaderboard (management).')
      .addChannelOption((option) => option.setName('channel').setDescription('Public channel; defaults to this channel')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((subcommand) => subcommand.setName('daily-panel').setDescription('Publish the compact daily Economy Panel now (management).'))
    .addSubcommand((subcommand) => subcommand.setName('configure').setDescription('Configure economy rewards, drops, and colors (management).')
      .addChannelOption((option) => option.setName('channel').setDescription('Economy panel channel'))
      .addChannelOption((option) => option.setName('drop-channel').setDescription('Automatic cash drop channel'))
      .addChannelOption((option) => option.setName('victory-channel').setDescription('Public channel for player-shared game results'))
      .addChannelOption((option) => option.setName('purchase-log-channel').setDescription('Staff channel for completed shop purchases')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addIntegerOption((option) => option.setName('minimum-reward').setDescription('Minimum Work reward').setMinValue(1).setMaxValue(1000000))
      .addIntegerOption((option) => option.setName('maximum-reward').setDescription('Maximum Work reward').setMinValue(1).setMaxValue(1000000))
      .addIntegerOption((option) => option.setName('cooldown-minutes').setDescription('Work cooldown in minutes').setMinValue(1).setMaxValue(10080))
      .addIntegerOption((option) => option.setName('delivery-minimum').setDescription('Minimum Delivery Rush reward').setMinValue(1).setMaxValue(1000000))
      .addIntegerOption((option) => option.setName('delivery-maximum').setDescription('Maximum Delivery Rush reward').setMinValue(1).setMaxValue(1000000))
      .addIntegerOption((option) => option.setName('delivery-cooldown-minutes').setDescription('Delivery Rush cooldown').setMinValue(1).setMaxValue(10080))
      .addIntegerOption((option) => option.setName('maximum-bet').setDescription('Maximum wager allowed in economy games').setMinValue(1).setMaxValue(50000000000))
      .addBooleanOption((option) => option.setName('drop-enabled').setDescription('Enable or disable automatic cash drops'))
      .addIntegerOption((option) => option.setName('drop-amount').setDescription('Cash drop amount per player').setMinValue(1).setMaxValue(50000000000))
      .addIntegerOption((option) => option.setName('drop-claims').setDescription('Maximum players per drop').setMinValue(1).setMaxValue(100))
      .addIntegerOption((option) => option.setName('drop-interval-minutes').setDescription('Minutes between drops').setMinValue(1).setMaxValue(1440))
      .addIntegerOption((option) => option.setName('drop-lifetime-minutes').setDescription('Minutes before a drop expires').setMinValue(1).setMaxValue(1440))
      .addStringOption((option) => option.setName('panel-color').setDescription('Panel HEX color, for example #1F7AE0').setMaxLength(7))
      .addStringOption((option) => option.setName('shop-color').setDescription('Shop HEX color, for example #9B5DE5').setMaxLength(7)))
    .addSubcommand((subcommand) => subcommand.setName('wallet').setDescription('View your private economy wallet.'))
    .addSubcommand((subcommand) => subcommand.setName('work').setDescription('Work for a virtual-money reward.'))
    .addSubcommand((subcommand) => subcommand.setName('daily').setDescription('Claim your daily reward.'))
    .addSubcommand((subcommand) => subcommand.setName('deposit').setDescription('Deposit wallet money into your bank.')
      .addIntegerOption((option) => option.setName('amount').setDescription('Amount to deposit').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('withdraw').setDescription('Withdraw bank money into your wallet.')
      .addIntegerOption((option) => option.setName('amount').setDescription('Amount to withdraw').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('transfer').setDescription('Transfer wallet money to another player.')
      .addUserOption((option) => option.setName('member').setDescription('Player receiving money').setRequired(true))
      .addIntegerOption((option) => option.setName('amount').setDescription('Amount to transfer').setRequired(true).setMinValue(1).setMaxValue(50000000000))
      .addStringOption((option) => option.setName('description').setDescription('Transfer note').setMaxLength(100)))
    .addSubcommand((subcommand) => subcommand.setName('shop').setDescription('Browse and buy from the GV GR shop.'))
    .addSubcommand((subcommand) => subcommand.setName('inventory').setDescription('View your shop inventory.'))
    .addSubcommand((subcommand) => subcommand.setName('history').setDescription('View your purchase history.'))
    .addSubcommand((subcommand) => subcommand.setName('purchase').setDescription('Purchase a shop item by name.')
      .addStringOption((option) => option.setName('product').setDescription('Product name shown in the shop').setRequired(true))
      .addIntegerOption((option) => option.setName('quantity').setDescription('Quantity').setMinValue(1).setMaxValue(100)))
    .addSubcommand((subcommand) => subcommand.setName('leaderboard').setDescription('Rank players by wallet, bank, total wealth, or lifetime earnings.')
      .addStringOption((option) => option.setName('ranking').setDescription('Balance or earnings to rank').setRequired(false)
        .addChoices(
          { name: 'Total wealth', value: 'wealth' },
          { name: 'Wallet balance', value: 'wallet' },
          { name: 'Bank balance', value: 'bank' },
          { name: 'Lifetime earnings', value: 'earnings' },
        )))
    .addSubcommand((subcommand) => subcommand.setName('transactions').setDescription('View your recent economy transactions.')
      .addUserOption((option) => option.setName('member').setDescription('Player (management only)')))
    .addSubcommand((subcommand) => subcommand.setName('admin').setDescription('Adjust a player wallet balance (management).')
      .addUserOption((option) => option.setName('member').setDescription('Player').setRequired(true))
      .addIntegerOption((option) => option.setName('amount').setDescription('Positive to credit, negative to debit').setRequired(true).setMinValue(-50000000000).setMaxValue(50000000000))
      .addStringOption((option) => option.setName('reason').setDescription('Audit reason').setRequired(true).setMaxLength(500)))
    .addSubcommand((subcommand) => subcommand.setName('item-add').setDescription('Add a shop item (management).')
      .addStringOption((option) => option.setName('name').setDescription('Product name').setRequired(true).setMaxLength(80))
      .addIntegerOption((option) => option.setName('price').setDescription('Price in dollars').setRequired(true).setMinValue(1).setMaxValue(50000000000))
      .addIntegerOption((option) => option.setName('stock').setDescription('Available quantity').setRequired(true).setMinValue(0).setMaxValue(1000000))
      .addStringOption((option) => option.setName('description').setDescription('Product description').setMaxLength(500))
      .addStringOption((option) => option.setName('category').setDescription('Product category').setMaxLength(50))
      .addStringOption((option) => option.setName('image').setDescription('Product image URL').setMaxLength(500))
      .addIntegerOption((option) => option.setName('purchase-limit').setDescription('Maximum lifetime purchases per player').setMinValue(1).setMaxValue(100000))
      .addRoleOption((option) => option.setName('fulfillment-role').setDescription('Role to notify when this product is purchased')))
    .addSubcommand((subcommand) => subcommand.setName('item-edit').setDescription('Edit a shop item (management).')
      .addStringOption((option) => option.setName('item-id').setDescription('Item ID').setRequired(true))
      .addStringOption((option) => option.setName('name').setDescription('New name').setMaxLength(80))
      .addIntegerOption((option) => option.setName('price').setDescription('New price').setMinValue(1).setMaxValue(50000000000))
      .addIntegerOption((option) => option.setName('stock').setDescription('New stock').setMinValue(0).setMaxValue(1000000))
      .addStringOption((option) => option.setName('description').setDescription('New description').setMaxLength(500))
      .addStringOption((option) => option.setName('category').setDescription('New category').setMaxLength(50))
      .addStringOption((option) => option.setName('image').setDescription('New image URL').setMaxLength(500))
      .addIntegerOption((option) => option.setName('purchase-limit').setDescription('New lifetime purchase limit').setMinValue(1).setMaxValue(100000))
      .addRoleOption((option) => option.setName('fulfillment-role').setDescription('Role to notify when this product is purchased'))
      .addBooleanOption((option) => option.setName('remove-fulfillment-role').setDescription('Remove the saved fulfillment role')))
    .addSubcommand((subcommand) => subcommand.setName('item-remove').setDescription('Remove a shop item without deleting history (management).')
      .addStringOption((option) => option.setName('item-id').setDescription('Item ID').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('item-toggle').setDescription('Enable or disable a shop item (management).')
      .addStringOption((option) => option.setName('item-id').setDescription('Item ID').setRequired(true))
      .addBooleanOption((option) => option.setName('enabled').setDescription('Enable item for purchase').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('manage').setDescription('View economy management controls and shop inventory (management).')),
  new SlashCommandBuilder()
    .setName('game')
    .setDescription('Play GV GR economy games.')
    .addSubcommand((subcommand) => subcommand.setName('blackjack').setDescription('Play blackjack for dollars.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('coinflip').setDescription('Bet dollars on heads or tails.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000))
      .addStringOption((option) => option.setName('choice').setDescription('Your call').setRequired(true)
        .addChoices({ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' })))
    .addSubcommand((subcommand) => subcommand.setName('roulette').setDescription('Bet dollars on an American roulette color.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000))
      .addStringOption((option) => option.setName('choice').setDescription('Red/black pay 2x; zero pays 36x').setRequired(true)
        .addChoices({ name: 'Red', value: 'red' }, { name: 'Black', value: 'black' }, { name: 'Green (0)', value: 'green' })))
    .addSubcommand((subcommand) => subcommand.setName('chicken').setDescription('Play Chicken Road with dollar wagers.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('dice').setDescription('Play Dice Duel for dollars.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000))
      .addStringOption((option) => option.setName('choice').setDescription('Choose high (4–6) or low (1–3)').setRequired(true)
        .addChoices({ name: 'High', value: 'high' }, { name: 'Low', value: 'low' })))
    .addSubcommand((subcommand) => subcommand.setName('scratch').setDescription('Buy a Scratch Card with a dollar wager.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('slots').setDescription('Play Lucky Slots for dollars.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('mines').setDescription('Play Mines on a 4×4 field.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000))
      .addIntegerOption((option) => option.setName('mine-count').setDescription('Number of mines (defaults to 3)').setMinValue(1).setMaxValue(15)))
    .addSubcommand((subcommand) => subcommand.setName('lucky-draw').setDescription('Pick safe tokens and cash out before the hidden hazard.')
      .addIntegerOption((option) => option.setName('bet').setDescription('Wager from your wallet').setRequired(true).setMinValue(1).setMaxValue(50000000000))),
  new SlashCommandBuilder()
    .setName('salary')
    .setDescription('Configure automatic Town Jobs salaries (management).')
    .addSubcommand((subcommand) => subcommand.setName('add').setDescription('Set an eligible Town Job salary.')
      .addRoleOption((option) => option.setName('role').setDescription('Configured Town Job role').setRequired(true))
      .addIntegerOption((option) => option.setName('amount').setDescription('Amount paid every 30 minutes').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('set').setDescription('Change an eligible role salary.')
      .addRoleOption((option) => option.setName('role').setDescription('Town Job role').setRequired(true))
      .addIntegerOption((option) => option.setName('amount').setDescription('Amount paid every 30 minutes').setRequired(true).setMinValue(1).setMaxValue(50000000000)))
    .addSubcommand((subcommand) => subcommand.setName('remove').setDescription('Remove a role from salary eligibility.')
      .addRoleOption((option) => option.setName('role').setDescription('Town Job role').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('toggle').setDescription('Enable or disable a role salary.')
      .addRoleOption((option) => option.setName('role').setDescription('Town Job role').setRequired(true))
      .addBooleanOption((option) => option.setName('enabled').setDescription('Enable this salary').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('View configured Town Jobs salaries.'))
    .addSubcommand((subcommand) => subcommand.setName('policy').setDescription('Choose how multiple job salaries are paid.')
      .addStringOption((option) => option.setName('mode').setDescription('Salary policy').setRequired(true)
        .addChoices({ name: 'Highest eligible salary', value: 'highest' }, { name: 'Combine all eligible salaries', value: 'combined' })))
    .addSubcommand((subcommand) => subcommand.setName('pause').setDescription('Pause automatic Town Jobs salaries.'))
    .addSubcommand((subcommand) => subcommand.setName('resume').setDescription('Resume salaries with a fresh 30-minute schedule.'))
    .addSubcommand((subcommand) => subcommand.setName('history').setDescription('View recent salary payments.')
      .addRoleOption((option) => option.setName('role').setDescription('Filter by Town Job role'))),
  new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Create and manage persistent giveaways (management).')
    .addSubcommand((subcommand) => subcommand.setName('create').setDescription('Create a giveaway.')
      .addStringOption((option) => option.setName('prize').setDescription('Prize name').setRequired(true).setMaxLength(256))
      .addChannelOption((option) => option.setName('channel').setDescription('Giveaway channel').setRequired(true))
      .addIntegerOption((option) => option.setName('duration').setDescription('Duration in minutes').setRequired(true).setMinValue(1).setMaxValue(10080))
      .addIntegerOption((option) => option.setName('winners').setDescription('Number of winners').setRequired(true).setMinValue(1).setMaxValue(20))
      .addIntegerOption((option) => option.setName('entry-limit').setDescription('Maximum entries, 0 for unlimited').setMinValue(0).setMaxValue(100000))
      .addRoleOption((option) => option.setName('role').setDescription('Optional required role'))
      .addStringOption((option) => option.setName('reward-type').setDescription('How the prize is granted').addChoices(
        { name: 'Custom text only', value: 'text' },
        { name: 'Grant a role', value: 'role' },
        { name: 'Give money', value: 'money' },
        { name: 'Grant a role and money', value: 'both' },
      ))
      .addRoleOption((option) => option.setName('reward-role').setDescription('Role prize; required for role rewards'))
      .addIntegerOption((option) => option.setName('reward-amount').setDescription('Money prize per winner').setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand((subcommand) => subcommand.setName('edit').setDescription('Edit an active giveaway prize and reward (management).')
      .addStringOption((option) => option.setName('giveaway-id').setDescription('Full giveaway ID from /giveaway list').setRequired(true).setMaxLength(36))
      .addStringOption((option) => option.setName('prize').setDescription('Displayed prize description').setMaxLength(256))
      .addStringOption((option) => option.setName('reward-type').setDescription('How the prize is granted').addChoices(
        { name: 'Custom text only', value: 'text' },
        { name: 'Grant a role', value: 'role' },
        { name: 'Give money', value: 'money' },
        { name: 'Grant a role and money', value: 'both' },
      ))
      .addRoleOption((option) => option.setName('reward-role').setDescription('Role prize'))
      .addIntegerOption((option) => option.setName('reward-amount').setDescription('Money prize per winner').setMinValue(1).setMaxValue(1000000000)))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('List active giveaways.'))
    .addSubcommand((subcommand) => subcommand.setName('reroll').setDescription('Reroll an ended giveaway.')
      .addStringOption((option) => option.setName('giveaway-id').setDescription('Giveaway ID').setRequired(true)))
    .addSubcommand((subcommand) => subcommand.setName('retry-rewards').setDescription('Retry failed automatic role or money prizes.')
      .addStringOption((option) => option.setName('giveaway-id').setDescription('Giveaway ID').setRequired(true))),
  new SlashCommandBuilder()
    .setName('emergency')
    .setDescription('Run authorized recovery checks and command resets (management).')
    .addSubcommand((subcommand) => subcommand.setName('status').setDescription('Show database and bot recovery status.'))
    .addSubcommand((subcommand) => subcommand.setName('reset-commands').setDescription('Re-register all slash commands.'))
    .addSubcommand((subcommand) => subcommand.setName('reload-panels').setDescription('Refresh existing configured panels.'))
    .addSubcommand((subcommand) => subcommand.setName('reload-settings').setDescription('Reload and verify saved settings.'))
    .addSubcommand((subcommand) => subcommand.setName('restart').setDescription('Exit the bot process for a Railway restart.')
      .addBooleanOption((option) => option.setName('confirm').setDescription('Confirm the restart').setRequired(true))),
  new SlashCommandBuilder()
    .setName('social')
    .setDescription('Manage YouTube, TikTok, and Twitch social update channels.')
    .addSubcommand((subcommand) => subcommand.setName('panel').setDescription('Open the social update channel management panel.'))
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('List configured social update channels.'))
    .addSubcommand((subcommand) => subcommand.setName('connect-tiktok').setDescription('Authorize a configured TikTok channel using the official API.')
      .addStringOption((option) => option.setName('channel-key').setDescription('TikTok channel key shown by /social list').setRequired(true).setMaxLength(32)))
    .addSubcommand((subcommand) => subcommand.setName('remove').setDescription('Remove a configured social channel.')
      .addStringOption((option) => option.setName('channel-key').setDescription('Channel key shown by /social list').setRequired(true).setMaxLength(32)))
    .addSubcommand((subcommand) => subcommand.setName('add').setDescription('Add a YouTube, TikTok, or Twitch channel.')
      .addStringOption((option) => option.setName('platform').setDescription('Platform').setRequired(true).addChoices(
        { name: 'YouTube', value: 'youtube' },
        { name: 'TikTok', value: 'tiktok' },
        { name: 'Twitch', value: 'twitch' },
      ))
      .addStringOption((option) => option.setName('url').setDescription('Channel or profile URL').setRequired(true).setMaxLength(512))
      .addStringOption((option) => option.setName('name').setDescription('Display name').setRequired(true).setMaxLength(100))
      .addChannelOption((option) => option.setName('channel').setDescription('Destination Discord channel').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addStringOption((option) => option.setName('avatar-url').setDescription('Optional channel profile image HTTPS URL').setMaxLength(512))
      .addRoleOption((option) => option.setName('stream-ping-role').setDescription('Optional role pinged for YouTube/Twitch streams'))
      .addRoleOption((option) => option.setName('video-ping-role').setDescription('Optional role pinged for YouTube videos'))),
  new SlashCommandBuilder()
    .setName('video-report')
    .setDescription('Post a YouTube Video Report for a configured channel (management).')
    .addStringOption((option) => option.setName('channel-key').setDescription('Choose a configured YouTube channel; defaults to the newest').setAutocomplete(true).setMaxLength(32))
    .addStringOption((option) => option.setName('video-url').setDescription('Optional YouTube video URL; defaults to the latest upload').setMaxLength(512)),
];

const managementCommands = new Set([
  'staff-panel',
  'clear-bot-messages',
  'management-dashboard',
  'panel-editor',
  'forms',
  'owner-dashboard',
  'staffwarn',
  'staffnotes',
  'staffhistory',
  'staffannounce',
  'mod',
  'staffconfig',
  'insurance',
  'police-dashboard',
  'townjobs',
  'salary',
  'giveaway',
  'emergency',
  'social',
  'video-report',
  'business',
]);
const commands = [
  ...commandBuilders.filter((command) => !managementCommands.has(command.name)),
  ...commandBuilders.filter((command) => managementCommands.has(command.name)),
].map((command) => command.toJSON());

commands.push(applicationCommands);
commands.sort((left, right) => Number(managementCommands.has(left.name)) - Number(managementCommands.has(right.name)));

module.exports = { commands };