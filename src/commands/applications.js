const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ChannelSelectMenuBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const {
  getConfigValue,
  getInteractionMember,
  hasRoleGroup,
  makeEmbed,
  setConfigValue,
  validId,
} = require('../utils/discord');

const panelSettings = {
  atsv: {
    channelKey: 'ATSV_PANEL_CHANNEL_ID',
    messageKey: 'ATSV_PANEL_MESSAGE_ID',
    title: '🚦 GV GR • ATSV TRAFFIC TEST',
    buttonId: 'gv:application:atsv',
    buttonLabel: 'Start ATSV Test',
    description: 'Complete the interactive 10-question assessment, presented one question at a time in randomized order. A score of 8/10 records ATSV certification automatically. Every result is saved in the private staff-review channel; retakes follow the configured policy.',
  },
  driver_license: {
    channelKey: 'DRIVER_LICENSE_PANEL_CHANNEL_ID',
    messageKey: 'DRIVER_LICENSE_PANEL_MESSAGE_ID',
    title: '🪪 GV GR • DRIVER LICENSE & INSURANCE',
    buttonId: 'gv:application:driver_license',
    buttonLabel: 'Request Driver Certification',
    description: 'Driver certification requires a valid driver license and active GV GR vehicle insurance membership. Complete the linked verification form and show your license privately to staff. The bot stores no license number or image.',
  },
};

function applicationPanelPayload(kind) {
  const settings = panelSettings[kind];
  if (!settings) throw new Error('Choose a supported application panel.');
  const embed = makeEmbed(config.EMBED_COLORS.info, settings.title, settings.description)
    .addFields(
      { name: kind === 'atsv' ? '📝 Application' : '🪪 Driver License', value: kind === 'atsv'
        ? 'Your answers are private and are sent to the configured GV GR review channel when review is required.'
        : 'Complete the linked verification form. No license number or image is submitted to the bot. Staff verify the document privately, and the system records the review status.' },
      { name: kind === 'atsv' ? '✅ Results' : '🚘 Vehicle Insurance', value: kind === 'atsv'
        ? 'Assessment outcomes and certification decisions are recorded in the GV GR system.'
        : 'An active, paid 48-hour vehicle insurance membership is required. Approval checks that coverage is still active.' },
      ...(kind === 'atsv' ? [] : [{
        name: '✅ Certification Status',
        value: 'Driver License and Vehicle Insurance are checked and displayed separately in `/applications status` and Police Dashboard → Verify Driver Certification.',
      }]),
    )
    .setFooter({ text: 'GV GR • Applications' });
  if (kind === 'atsv') {
    embed.addFields(
      {
        name: 'Wisconsin Driving Rules • Official References',
        value: [
          '[Wisconsin Motorists’ Handbook](https://wisconsindot.gov/Documents/dmv/shared/bds126-motorists-handbook.pdf)',
          '[Right-of-Way](https://wisconsindot.gov/Pages/safety/education/drv-behavior/fail-yield.aspx) • [Traffic Signals](https://wisconsindot.gov/Pages/dmv/teen-driver/teen-sfty/traffic-lights.aspx)',
          '[Speed Limits](https://wisconsindot.gov/Pages/doing-bus/local-gov/traffic-ops/speed-management/types-of-speed-limits.aspx) • [Following Distance](https://wisconsindot.gov/Pages/dmv/teen-driver/teen-sfty/tailgating.aspx)',
          'Review the handbook for signs/markings, safe passing, emergency vehicles, and vehicle safety/documentation.',
        ].join('\n'),
      },
      {
        name: 'GV GR Vehicle Restrictions • Server Policy, Not State Law',
        value: '**Generally restricted:** Shelby vehicles, Ford Mustang GTD, Tesla vehicles, drag racing vehicles, and shed vehicles.\n'
          + '**Brookmere and Horton only:** RVs, limousines, shed vehicles, school buses, and oversized/long vehicles are prohibited there.\n'
          + 'RVs are not globally restricted; location-specific restrictions apply only in Brookmere and Horton.',
      },
    );
  }
  const components = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(settings.buttonId).setLabel(settings.buttonLabel)
      .setEmoji(kind === 'atsv' ? '🚦' : '🪪').setStyle(ButtonStyle.Primary),
  )];
  return { embed, components };
}

function certificationEmbed(db, guildId, userId, title = 'Driver Certification Status') {
  const certifications = db.prepare(`
    SELECT certification_type, issued_by, issued_at, submission_id
    FROM driver_certifications
    WHERE guild_id = ? AND user_id = ? AND status = 'active'
    ORDER BY certification_type
  `).all(guildId, userId);
  const now = Date.now();
  const license = db.prepare(`
    SELECT status, license_expires_at, reviewed_by, submitted_at, reviewed_at
    FROM driver_license_requests
    WHERE guild_id = ? AND user_id = ?
    ORDER BY request_id DESC LIMIT 1
  `).get(guildId, userId);
  const legacyDriverCertification = certifications.find((row) => row.certification_type === 'driver_license');
  const membership = db.prepare(`
    SELECT status, fee, paid_until
    FROM vehicle_insurance_memberships
    WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId);
  const licenseExpiration = license?.license_expires_at
    ? Math.floor(Date.parse(license.license_expires_at) / 1000)
    : null;
  const licenseRequestUpdatedAt = Date.parse(license?.reviewed_at || license?.submitted_at || '');
  const formCertificationIsNewest = Boolean(legacyDriverCertification?.submission_id
    && (!license || !Number.isFinite(licenseRequestUpdatedAt)
      || Date.parse(legacyDriverCertification.issued_at) >= licenseRequestUpdatedAt));
  let licenseStatus = legacyDriverCertification
    ? legacyDriverCertification.submission_id
      ? `✅ Staff-approved form • <t:${Math.floor(Date.parse(legacyDriverCertification.issued_at) / 1000)}:D> • <@${legacyDriverCertification.issued_by}> • Expiration not recorded`
      : '⚠️ Legacy certification recorded; expiration is not recorded'
    : '❌ Not verified';
  if (!formCertificationIsNewest && license?.status === 'pending') {
    licenseStatus = '⏳ Pending private staff verification';
  } else if (!formCertificationIsNewest && license?.status === 'active') {
    licenseStatus = Date.parse(license.license_expires_at) > now
      ? `✅ Valid through <t:${licenseExpiration}:D> • Verified by <@${license.reviewed_by}>`
      : `❌ Expired${licenseExpiration ? ` <t:${licenseExpiration}:D>` : ''}`;
  } else if (!formCertificationIsNewest && license?.status === 'expired') {
    licenseStatus = `❌ Expired${licenseExpiration ? ` <t:${licenseExpiration}:D>` : ''}`;
  } else if (!formCertificationIsNewest && license?.status === 'revoked') {
    licenseStatus = '❌ Revoked';
  } else if (!formCertificationIsNewest && license?.status === 'declined') {
    licenseStatus = '❌ Verification declined';
  }
  const insuranceExpiration = membership?.paid_until
    ? Math.floor(Date.parse(membership.paid_until) / 1000)
    : null;
  let insuranceStatus = '❌ Not active';
  if (membership?.status === 'active') {
    insuranceStatus = Date.parse(membership.paid_until) > now
      ? `✅ Valid through <t:${insuranceExpiration}:F> • ${membership.fee.toLocaleString('en-US')} Dollars every 48 hours`
      : `❌ Expired${insuranceExpiration ? ` <t:${insuranceExpiration}:F>` : ''}`;
  } else if (membership?.status === 'past_due') {
    insuranceStatus = `⚠️ Payment due${insuranceExpiration ? ` • Coverage ended <t:${insuranceExpiration}:F>` : ''}`;
  } else if (membership?.status === 'cancelled') {
    insuranceStatus = '❌ Cancelled';
  }
  const atsvCertification = certifications.find((row) => row.certification_type === 'atsv');
  const atsvStatus = atsvCertification
    ? `✅ Certified • <t:${Math.floor(new Date(atsvCertification.issued_at).getTime() / 1000)}:D> • Issued by <@${atsvCertification.issued_by}>`
    : 'Not certified';
  return makeEmbed(config.EMBED_COLORS.info, `🪪 ${title}`, [
    `**Driver License:** ${licenseStatus}`,
    `**Vehicle Insurance:** ${insuranceStatus}`,
    `**ATSV:** ${atsvStatus}`,
  ].join('\n'));
}

async function hasPoliceAccess(interaction, db) {
  const member = await getInteractionMember(interaction);
  return Boolean(member && (
    member.id === interaction.guild?.ownerId
    || hasRoleGroup(member, db, 'police')
    || hasRoleGroup(member, db, 'management')
  ));
}

async function publishApplicationPanel(interaction, ctx, selectedChannel = null, selectedKind = null) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const kind = selectedKind ?? interaction.options.getString('kind', true);
  const settings = panelSettings[kind];
  if (!settings) return interaction.reply({ content: 'Choose a supported application panel.', ephemeral: true });
  const channelOption = selectedChannel ?? interaction.options.getChannel('channel');
  if (channelOption) {
    if (channelOption.type !== ChannelType.GuildText) {
      return interaction.reply({ content: 'Choose a text channel for the application panel.', ephemeral: true });
    }
    setConfigValue(ctx.db, settings.channelKey, channelOption.id);
  }
  const channelId = getConfigValue(ctx.db, settings.channelKey) ?? ctx.config[settings.channelKey];
  if (!validId(channelId)) {
    return interaction.reply({ content: `Choose a channel with \`/applications panel\` before publishing the ${kind === 'atsv' ? 'ATSV' : 'driver application'} panel.`, ephemeral: true });
  }
  const channel = await interaction.client.channels.fetch(channelId).catch((error) => {
    console.error(`Could not fetch ${kind} panel channel:`, error.message);
    return null;
  });
  if (!channel?.isTextBased() || !channel.send) {
    return interaction.reply({ content: 'I could not access the configured application panel channel.', ephemeral: true });
  }
  const permissions = channel.permissionsFor(interaction.guild.members.me);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.reply({ content: 'I need View Channel, Send Messages, and Embed Links permissions in that channel.', ephemeral: true });
  }
  const { refreshExistingPanel } = require('./panelEditor');
  const result = await refreshExistingPanel(interaction.client, ctx.db, kind, {});
  if (!result.refreshed) {
    return interaction.reply({ content: `The panel settings were saved, but I could not publish it (${result.reason}). Check the channel and bot permissions, then try again.`, ephemeral: true });
  }
  return interaction.reply({ content: `${kind === 'atsv' ? 'ATSV' : 'Driver application'} panel posted or refreshed in <#${channelId}>.`, ephemeral: true });
}

async function handleApplicationsCommand(interaction, ctx) {
  if (interaction.commandName !== 'applications') return null;
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'panel') return publishApplicationPanel(interaction, ctx);
  if (subcommand === 'retry-policy') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const cooldownMinutes = interaction.options.getInteger('cooldown-minutes', true);
    if (!Number.isSafeInteger(cooldownMinutes) || cooldownMinutes < 0 || cooldownMinutes > 10080) {
      return interaction.reply({ content: 'ATSV retry cooldown must be a whole number from 0 to 10,080 minutes.', ephemeral: true });
    }
    setConfigValue(ctx.db, 'ATSV_RETRY_COOLDOWN_MINUTES', cooldownMinutes);
    return interaction.reply({
      content: cooldownMinutes === 0
        ? 'ATSV retakes are available immediately after a failed attempt.'
        : `ATSV retakes are available ${cooldownMinutes} minutes after a failed attempt.`,
      ephemeral: true,
    });
  }
  if (subcommand === 'status') {
    return interaction.reply({
      embeds: [certificationEmbed(ctx.db, interaction.guildId, interaction.user.id, 'Your Certification Status')],
      ephemeral: true,
    });
  }
  if (subcommand === 'verify') {
    if (!await hasPoliceAccess(interaction, ctx.db)) {
      return interaction.reply({ content: 'Only configured Police and Management roles can verify driver certifications.', ephemeral: true });
    }
    const member = interaction.options.getUser('member', true);
    return interaction.reply({
      content: `Private certification lookup for <@${member.id}>.`,
      embeds: [certificationEmbed(ctx.db, interaction.guildId, member.id)],
      ephemeral: true,
    });
  }
  return null;
}

async function openApplicationsManagementDashboard(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const retryCooldown = Number(getConfigValue(ctx.db, 'ATSV_RETRY_COOLDOWN_MINUTES'));
  const retryPolicy = Number.isSafeInteger(retryCooldown) && retryCooldown >= 0 && retryCooldown <= 10080
    ? retryCooldown === 0 ? 'Immediate' : `${retryCooldown} minutes`
    : 'Misconfigured';
  const statuses = ['atsv', 'driver_license'].map((kind) => {
    if (kind === 'driver_license') {
      const count = ctx.db.prepare(`
        SELECT COUNT(*) AS count FROM driver_license_requests WHERE guild_id = ?
      `).get(interaction.guildId).count;
      return `**Driver License Verification:** Available • ${count} requests`;
    }
    const form = ctx.db.prepare(`
      SELECT form_id, enabled FROM universal_forms
      WHERE guild_id = ? AND workflow_type = ? AND deleted_at IS NULL
    `).get(interaction.guildId, kind);
    const submissions = form
      ? ctx.db.prepare('SELECT COUNT(*) AS count FROM universal_form_submissions WHERE form_id = ?').get(form.form_id).count
      : 0;
    return `**${kind === 'atsv' ? 'ATSV Traffic Test' : 'Driver Application'}:** ${form?.enabled ? 'Enabled' : 'Needs setup'} • ${submissions} submissions`;
  });
  return interaction.reply({
    embeds: [makeEmbed(config.EMBED_COLORS.management, '🪪 Applications & Certifications',
      `${statuses.join('\n')}\n**ATSV retake cooldown:** ${retryPolicy}\n\nATSV keeps its existing Universal Forms workflow and automatic passing certification. Driver License Verification uses a separate private staff review and records only the license expiration date. Set the ATSV retake cooldown with \`/applications retry-policy\`. Panel publishing keeps one saved message per application type.`)],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('mgmt:applications:forms').setLabel('Open Universal Forms').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('mgmt:applications:publish:atsv').setLabel('Publish ATSV Panel').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId('mgmt:applications:publish:driver_license').setLabel('Publish Driver Panel').setStyle(ButtonStyle.Primary),
      ),
    ],
    ephemeral: true,
  });
}

async function handleApplicationsDashboardButton(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:applications:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId === 'mgmt:applications:forms') {
    return interaction.update({ ...require('./universalForms').formDashboardPayload(ctx.db, interaction.guildId) });
  }
  const match = interaction.customId.match(/^mgmt:applications:publish:(atsv|driver_license)$/);
  if (!match) return interaction.reply({ content: 'This application control is not recognized.', ephemeral: true });
  const kind = match[1];
  return interaction.reply({
    content: `Choose the text channel for the ${kind === 'atsv' ? 'ATSV' : 'Driver Application'} panel.`,
    components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
      .setCustomId(`mgmt:applications:channel:${kind}`)
      .setChannelTypes(ChannelType.GuildText)
      .setMinValues(1)
      .setMaxValues(1))],
    ephemeral: true,
  });
}

async function handleApplicationsDashboardChannelSelect(interaction, ctx) {
  const match = interaction.customId.match(/^mgmt:applications:channel:(atsv|driver_license)$/);
  if (!match) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const channel = await interaction.client.channels.fetch(interaction.values[0]).catch((error) => {
    console.error(`Could not fetch application panel channel ${interaction.values[0]}:`, error.message);
    return null;
  });
  if (!channel?.isTextBased() || channel.type !== ChannelType.GuildText) {
    return interaction.reply({ content: 'I could not access that text channel.', ephemeral: true });
  }
  return publishApplicationPanel(interaction, ctx, channel, match[1]);
}

const applicationCommands = new SlashCommandBuilder()
  .setName('applications')
  .setDescription('Publish application panels and check driver certifications.')
  .addSubcommand((subcommand) => subcommand.setName('panel').setDescription('Post or refresh an ATSV or Driver Application panel (management).')
    .addStringOption((option) => option.setName('kind').setDescription('Application panel').setRequired(true)
      .addChoices({ name: 'ATSV Traffic Test', value: 'atsv' }, { name: 'Driver Application', value: 'driver_license' }))
    .addChannelOption((option) => option.setName('channel').setDescription('Panel channel; saves this as the configured destination')
      .addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((subcommand) => subcommand.setName('status').setDescription('View your private driver certification status.'))
  .addSubcommand((subcommand) => subcommand.setName('retry-policy').setDescription('Set the cooldown before a failed ATSV assessment can be retaken (management).')
    .addIntegerOption((option) => option.setName('cooldown-minutes').setDescription('0 allows an immediate retake; maximum 10,080 minutes').setRequired(true).setMinValue(0).setMaxValue(10080)))
  .addSubcommand((subcommand) => subcommand.setName('verify').setDescription('Privately verify a member’s driver certification (Police/Management).')
    .addUserOption((option) => option.setName('member').setDescription('Member to verify').setRequired(true)))
  .toJSON();

module.exports = {
  applicationPanelPayload,
  applicationCommands,
  certificationEmbed,
  handleApplicationsCommand,
  handleApplicationsDashboardButton,
  handleApplicationsDashboardChannelSelect,
  hasPoliceAccess,
  openApplicationsManagementDashboard,
  panelSettings,
};
