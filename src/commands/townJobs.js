const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ContainerBuilder,
  ModalBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const {
  appendReviewButton,
  getPanelReviewSettings,
  reviewLine,
} = require('./panelReviews');
const { ensureManagement } = require('./staff');
const {
  getConfigValue,
  makeEmbed,
  setConfigValue,
  validId,
} = require('../utils/discord');
const {
  appendPanelReactionGateButton,
  appendPanelRoleGateButton,
  getPanelEditorConfig,
  removeStoredPanelHeader,
} = require('./panelEditor');
const { applyPanelButtonPosition } = require('../utils/panelLayout');

const buttonStyles = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};
const availableActions = new Set(['give', 'toggle', 'remove']);
const maxJobOptions = 25;

function getTownJobOptions(db) {
  const options = getConfigValue(db, 'TOWN_JOBS_ROLE_OPTIONS');
  return Array.isArray(options) ? options : [];
}

function getTownJobsSettings(db) {
  return {
    title: getConfigValue(db, 'TOWN_JOBS_PANEL_TITLE') ?? 'GV GR | TOWN JOBS',
    description: getConfigValue(db, 'TOWN_JOBS_PANEL_DESCRIPTION')
      ?? 'Choose a Town Job below. Select the same job again to remove it when role toggling is enabled.',
    channelId: getConfigValue(db, 'TOWN_JOBS_PANEL_CHANNEL_ID'),
    messageId: getConfigValue(db, 'TOWN_JOBS_PANEL_MESSAGE_ID'),
    options: getTownJobOptions(db),
  };
}

function validJobOption(job) {
  const validShape = job && typeof job.id === 'string'
    && /^[a-f0-9]{8}$/.test(job.id)
    && typeof job.roleId === 'string'
    && /^\d{17,20}$/.test(job.roleId)
    && typeof job.label === 'string'
    && job.label.trim().length >= 1
    && job.label.length <= 80
    && typeof job.description === 'string'
    && job.description.length <= 200
    && typeof job.emoji === 'string'
    && job.emoji.length <= 100
    && availableActions.has(job.action)
    && Object.hasOwn(buttonStyles, job.style);
  if (!validShape || !job.emoji) return Boolean(validShape);
  try {
    new ButtonBuilder().setEmoji(job.emoji).toJSON();
    return true;
  } catch {
    return false;
  }
}

function makeJobEmbed(settings) {
  return makeEmbed(config.EMBED_COLORS.management, settings.title, settings.description)
    .setFooter({ text: 'GV GR • Town Jobs' });
}

function makeJobComponents(options) {
  const rows = [];
  for (let start = 0; start < options.length; start += 5) {
    const row = new ActionRowBuilder();
    for (const job of options.slice(start, start + 5)) {
      const button = new ButtonBuilder()
        .setCustomId(`gv:townjobs:role:${job.id}`)
        .setLabel(job.label)
        .setStyle(buttonStyles[job.style])
        .setDisabled(job.enabled === false || job.available === false);
      if (job.emoji) button.setEmoji(job.emoji);
      row.addComponents(button);
    }
    rows.push(row);
  }
  return rows;
}

function getTownJobsDisplaySettings(db) {
  const settings = getTownJobsSettings(db);
  const editor = getPanelEditorConfig(db, 'townjobs');
  return {
    ...settings,
    title: editor.title,
    description: editor.description,
    headerImageUrl: editor.headerImageUrl,
    headerImageAltText: editor.headerImageAltText,
    headerImagePosition: editor.headerImagePosition,
    imageDividerEnabled: editor.imageDividerEnabled,
    buttonDividerEnabled: editor.buttonDividerEnabled,
    buttonPosition: editor.buttonPosition,
  };
}

function townJobsPanelText(settings, variables = {}) {
  const { interpolatePanelText } = require('./panelEditor');
  return [
    `# ${interpolatePanelText(settings.title, variables)}`,
    interpolatePanelText(settings.description, variables),
  ].filter(Boolean).join('\n\n');
}

function splitTextDisplay(content) {
  const displays = [];
  let remaining = content;
  while (remaining.length > 4000) {
    let splitAt = remaining.lastIndexOf('\n', 3999);
    if (splitAt < 1) splitAt = 4000;
    if (splitAt > 0 && splitAt < remaining.length
      && remaining.charCodeAt(splitAt - 1) >= 0xd800
      && remaining.charCodeAt(splitAt - 1) <= 0xdbff
      && remaining.charCodeAt(splitAt) >= 0xdc00
      && remaining.charCodeAt(splitAt) <= 0xdfff) splitAt -= 1;
    displays.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n/, '');
  }
  if (remaining) displays.push(remaining);
  return displays;
}

function townJobsPanelPayload(db, variables = {}) {
  const settings = getTownJobsDisplaySettings(db);
  const settingsError = validatePanelSettings(settings);
  if (settingsError) throw new Error(settingsError);
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management);
  if (settings.headerImageUrl) {
    const image = new MediaGalleryItemBuilder().setURL(settings.headerImageUrl);
    if (settings.headerImageAltText) image.setDescription(settings.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
  }
  for (const text of splitTextDisplay(townJobsPanelText(settings, variables))) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }
  if (getPanelReviewSettings(db, config.SERVER_ID, 'townjobs').enabled) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `-# ${reviewLine(db, config.SERVER_ID, 'townjobs', 'permanent', 'townjobs')}`,
    ));
  }
  const actionRows = appendPanelRoleGateButton(db, 'townjobs',
    appendPanelReactionGateButton(db, 'townjobs', makeJobComponents(settings.options)));
  appendReviewButton(db, config.SERVER_ID, 'townjobs', 'permanent', 'townjobs', actionRows);
  for (const row of actionRows) container.addActionRowComponents(row);
  return applyPanelButtonPosition({
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  }, settings.buttonPosition, settings);
}

function validateJobInput({ label, roleId, description = '', emoji = '', action = 'give', style = 'primary' }) {
  if (!label?.trim() || label.trim().length > 80) return 'Button labels must contain 1–80 characters.';
  if (!validId(roleId)) return 'Choose a valid Discord role.';
  if (description.length > 200) return 'Job descriptions must contain 200 characters or fewer.';
  if (emoji.length > 100) return 'Emoji must contain 100 characters or fewer.';
  if (emoji) {
    try {
      new ButtonBuilder().setEmoji(emoji).toJSON();
    } catch {
      return 'Choose a valid Unicode or custom Discord emoji.';
    }
  }
  if (!availableActions.has(action)) return 'Choose a supported role action.';
  if (!Object.hasOwn(buttonStyles, style)) return 'Choose a supported button color.';
  return null;
}

function validatePanelSettings(settings) {
  if (!settings.title?.trim() || settings.title.length > 256) return 'Panel titles must contain 1–256 characters.';
  if (settings.description.length > 4096) return 'Panel descriptions must contain 4,096 characters or fewer.';
  if (settings.options.length > maxJobOptions) return 'Town Jobs supports up to 25 role buttons.';
  if (townJobsPanelText(settings).length > 6000) {
    return 'The panel text is too long. Shorten the panel title or description.';
  }
  return null;
}

async function validateAssignableRole(interaction, roleId) {
  const guildId = interaction.guildId ?? interaction.guild?.id;
  let guild = interaction.guild ?? interaction.client.guilds?.cache?.get(guildId);
  if (!guild && interaction.client.guilds?.fetch) {
    try {
      guild = await interaction.client.guilds.fetch(guildId);
    } catch (error) {
      console.error(`Could not fetch server ${guildId} while validating Town Job role ${roleId}:`, error.message);
    }
  }
  if (!guild) return { error: 'I could not access this server to check the Town Job role. Confirm that the bot is still a member, then try again.' };

  let role;
  try {
    role = await guild.roles.fetch(roleId);
  } catch (error) {
    console.error(`Could not fetch Town Job role ${roleId}:`, error.message);
    return { error: 'That role could not be found in this server.' };
  }
  if (!role) return { error: 'That role could not be found in this server.' };
  if (role.managed) return { error: 'That role is managed by an integration and cannot be assigned by the Town Jobs panel.' };

  let botMember = guild.members.me;
  if (!botMember && guild.members.fetchMe) {
    try {
      botMember = await guild.members.fetchMe();
    } catch (error) {
      console.error('Could not fetch the bot member while validating a Town Job role:', error.message);
    }
  }
  if (!botMember) return { error: 'I could not find the bot member in this server. Confirm that the bot has joined, then try again.' };
  if (!botMember.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    return { error: 'The bot is missing the Manage Roles permission. Grant it to the bot role, then add the Town Job again.' };
  }
  if (!botMember.roles?.highest) return { error: 'I could not verify the bot role position. Check the bot role in Server Settings > Roles.' };
  if (role.position >= botMember.roles.highest.position) {
    return { error: `Move the bot's highest role above **${role.name}** in Server Settings > Roles. Discord will not let the bot assign a role at or above its own highest role.` };
  }
  return { role, guild };
}

async function configureTownJobs(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const changes = [];
  const title = interaction.options.getString('title');
  const description = interaction.options.getString('description');
  const channel = interaction.options.getChannel('channel');
  if (title !== null) {
    if (!title.trim()) return interaction.reply({ content: 'Panel title cannot be empty.', ephemeral: true });
    changes.push(['TOWN_JOBS_PANEL_TITLE', title.trim()]);
  }
  if (description !== null) {
    if (!description.trim()) return interaction.reply({ content: 'Panel description cannot be empty.', ephemeral: true });
    changes.push(['TOWN_JOBS_PANEL_DESCRIPTION', description.trim()]);
  }
  if (channel) changes.push(['TOWN_JOBS_PANEL_CHANNEL_ID', channel.id]);
  if (!changes.length) return interaction.reply({ content: 'Provide a panel title, description, or destination channel to update.', ephemeral: true });
  ctx.db.transaction(() => {
    for (const [key, value] of changes) setConfigValue(ctx.db, key, value);
    if (title !== null || description !== null) {
      const savedText = ctx.db.prepare('SELECT title, description FROM panel_editor_configs WHERE panel_key = ?').get('townjobs');
      if (savedText) {
        ctx.db.prepare('UPDATE panel_editor_configs SET title = ?, description = ?, updated_by = ?, updated_at = ? WHERE panel_key = ?')
          .run(title?.trim() ?? savedText.title, description?.trim() ?? savedText.description, interaction.user.id, new Date().toISOString(), 'townjobs');
      }
    }
  })();
  return interaction.reply({ content: `Updated Town Jobs panel settings: ${changes.map(([key]) => `**${key}**`).join(', ')}. Run /townjobs panel to publish the changes.`, ephemeral: true });
}

async function addJob(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const options = interaction.options;
  const role = options.getRole('role', true);
  const data = {
    label: options.getString('label', true).trim(),
    roleId: role.id,
    description: options.getString('description')?.trim() ?? '',
    emoji: options.getString('emoji')?.trim() ?? '',
    action: options.getString('action') ?? 'give',
    style: options.getString('style') ?? 'primary',
  };
  const invalid = validateJobInput(data);
  if (invalid) return interaction.reply({ content: invalid, ephemeral: true });
  const assignable = await validateAssignableRole(interaction, role.id);
  if (assignable.error) return interaction.reply({ content: assignable.error, ephemeral: true });
  const current = getTownJobOptions(ctx.db);
  if (current.length >= maxJobOptions) return interaction.reply({ content: 'Town Jobs supports up to 25 role buttons.', ephemeral: true });
  if (current.some((job) => job.roleId === role.id)) return interaction.reply({ content: 'That Discord role is already assigned to a Town Job button. Edit the existing button instead.', ephemeral: true });
  const job = { id: randomUUID().replaceAll('-', '').slice(0, 8), enabled: true, available: true, cooldownMinutes: null, ...data };
  setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', [...current, job]);
  return interaction.reply({ content: `Added **${job.label}** as Town Job ${job.id}. Run /townjobs panel to publish it.`, ephemeral: true });
}

async function editJob(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const options = interaction.options;
  const jobId = options.getString('id', true);
  const current = getTownJobOptions(ctx.db);
  const index = current.findIndex((job) => job.id === jobId);
  if (index < 0) return interaction.reply({ content: 'That Town Job button ID was not found. Use `/townjobs list`.', ephemeral: true });
  const updated = { ...current[index] };
  const label = options.getString('label');
  const role = options.getRole('role');
  const description = options.getString('description');
  const emoji = options.getString('emoji');
  const action = options.getString('action');
  const style = options.getString('style');
  if (label !== null) updated.label = label.trim();
  if (role) updated.roleId = role.id;
  if (description !== null) updated.description = description.trim();
  if (emoji !== null) updated.emoji = emoji.trim();
  if (action !== null) updated.action = action;
  if (style !== null) updated.style = style;
  const invalid = validateJobInput(updated);
  if (invalid) return interaction.reply({ content: invalid, ephemeral: true });
  if (current.some((job, jobIndex) => jobIndex !== index && job.roleId === updated.roleId)) {
    return interaction.reply({ content: 'That Discord role is already assigned to another Town Job button.', ephemeral: true });
  }
  if (updated.roleId !== current[index].roleId) {
    const assignable = await validateAssignableRole(interaction, updated.roleId);
    if (assignable.error) return interaction.reply({ content: assignable.error, ephemeral: true });
  }
  current[index] = updated;
  setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', current);
  return interaction.reply({ content: `Updated Town Job ${jobId}. Run /townjobs panel to publish it.`, ephemeral: true });
}

async function removeJob(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const jobId = interaction.options.getString('id', true);
  const current = getTownJobOptions(ctx.db);
  const updated = current.filter((job) => job.id !== jobId);
  if (updated.length === current.length) return interaction.reply({ content: 'That Town Job button ID was not found. Use `/townjobs list`.', ephemeral: true });
  setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', updated);
  return interaction.reply({ content: `Removed Town Job ${jobId}. Run /townjobs panel to publish the change.`, ephemeral: true });
}

async function listJobs(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const jobs = getTownJobOptions(ctx.db);
  const description = jobs.length
    ? jobs.map((job) => `ID ${job.id} • ${job.emoji ? `${job.emoji} ` : ''}**${job.label}** • <@&${job.roleId}> • ${job.action} • ${job.enabled === false ? 'disabled' : 'enabled'} • ${job.available === false ? 'unavailable' : 'available'}${job.description ? `\n${job.description}` : ''}`).join('\n\n')
    : 'No Town Job roles have been configured yet. Use `/townjobs add` to create the first button.';
  return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.info, 'Town Jobs Configuration', description.slice(0, 4000))], ephemeral: true });
}

function townJobsManagementPayload(db, selectedJobId = null) {
  const settings = getTownJobsSettings(db);
  const salaries = new Map(require('./salaries').salaryRows(db).map((salary) => [salary.role_id, salary]));
  const selectedJob = settings.options.find((job) => job.id === selectedJobId);
  const lines = settings.options.map((job) => {
    const salary = salaries.get(job.roleId);
    const cooldown = Number.isSafeInteger(job.cooldownMinutes) ? `${job.cooldownMinutes}m` : 'global cooldown';
    const status = `${job.enabled === false ? 'disabled' : 'enabled'} / ${job.available === false ? 'unavailable' : 'available'}`;
    return `**${job.label}** • <@&${job.roleId}> • ${job.action} • ${status} • work cooldown: ${cooldown} • ${salary
      ? `$${new Intl.NumberFormat('en-US').format(salary.salary)}/30m (${salary.enabled ? 'enabled' : 'disabled'})`
      : 'no salary configured'}`;
  });
  const embed = makeEmbed(config.EMBED_COLORS.management, '🏢 Town Jobs & Payroll',
    `**Salary system:** ${getConfigValue(db, 'TOWN_JOBS_SALARIES_ENABLED') === false ? 'Paused' : 'Running'}\n**Multiple-role policy:** ${getConfigValue(db, 'TOWN_JOBS_SALARY_POLICY') === 'combined' ? 'Combine salaries' : 'Highest salary only'}\n**Panel:** ${settings.channelId ? `<#${settings.channelId}>` : 'Not published'}\n\n${lines.join('\n').slice(0, 3600) || 'No Town Jobs configured. Use Add Job to create the first role.'}`);
  if (selectedJob) {
    const salary = salaries.get(selectedJob.roleId);
    embed.addFields({
      name: `Selected: ${selectedJob.label}`,
      value: `<@&${selectedJob.roleId}> • Action: **${selectedJob.action}**\nStatus: **${selectedJob.enabled === false ? 'Disabled' : 'Enabled'}** • Availability: **${selectedJob.available === false ? 'Unavailable' : 'Available'}**\nWork cooldown: **${Number.isSafeInteger(selectedJob.cooldownMinutes) ? `${selectedJob.cooldownMinutes} minutes` : 'Use global setting'}**\nSalary: ${salary
        ? `$${new Intl.NumberFormat('en-US').format(salary.salary)} every 30 minutes • ${salary.enabled ? 'enabled' : 'disabled'}`
        : 'Not configured'}`,
    });
  }
  const components = [];
  if (settings.options.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('mgmt:townjobs:select')
        .setPlaceholder('Select a job to manage')
        .addOptions(settings.options.map((job) => ({
          label: job.label.slice(0, 100),
          description: `${job.action} • ${job.roleId}`.slice(0, 100),
          value: job.id,
        }))),
    ));
  }
  if (selectedJob) {
    const salary = salaries.get(selectedJob.roleId);
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`mgmt:townjobs:edit:${selectedJob.id}`).setLabel('Edit Job').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`mgmt:townjobs:salary:${selectedJob.id}`).setLabel(salary ? 'Set Salary' : 'Add Salary').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`mgmt:townjobs:cooldown:${selectedJob.id}`).setLabel('Work Cooldown').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`mgmt:townjobs:remove:${selectedJob.id}`).setLabel('Remove Job').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('mgmt:townjobs:refresh').setLabel('Back').setStyle(ButtonStyle.Secondary),
    ));
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`mgmt:townjobs:enabled:${selectedJob.id}`)
        .setLabel(selectedJob.enabled === false ? 'Enable Job' : 'Disable Job')
        .setStyle(selectedJob.enabled === false ? ButtonStyle.Success : ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`mgmt:townjobs:available:${selectedJob.id}`)
        .setLabel(selectedJob.available === false ? 'Mark Available' : 'Mark Unavailable')
        .setStyle(selectedJob.available === false ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`mgmt:townjobs:salary_toggle:${selectedJob.id}`)
        .setLabel(salary?.enabled ? 'Disable Salary' : 'Enable Salary').setStyle(salary?.enabled ? ButtonStyle.Danger : ButtonStyle.Secondary)
        .setDisabled(!salary),
      new ButtonBuilder().setCustomId(`mgmt:townjobs:activity:${selectedJob.id}`).setLabel('Review Activity').setStyle(ButtonStyle.Primary),
    ));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('mgmt:townjobs:add').setLabel('Add Job').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('mgmt:townjobs:publish').setLabel('Publish / Update Panel').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('mgmt:townjobs:salary_policy')
      .setLabel(getConfigValue(db, 'TOWN_JOBS_SALARY_POLICY') === 'combined' ? 'Policy: Combine' : 'Policy: Highest')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('mgmt:townjobs:salary_system')
      .setLabel(getConfigValue(db, 'TOWN_JOBS_SALARIES_ENABLED') === false ? 'Resume Salaries' : 'Pause Salaries')
      .setStyle(getConfigValue(db, 'TOWN_JOBS_SALARIES_ENABLED') === false ? ButtonStyle.Success : ButtonStyle.Danger),
  ));
  return { embeds: [embed], components };
}

function townJobAddModal() {
  return new ModalBuilder().setCustomId('mgmt:townjobs:modal:add').setTitle('Add Town Job')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('role_id').setLabel('Discord role ID')
        .setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('label').setLabel('Button label')
        .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description (optional)')
        .setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('emoji').setLabel('Emoji (optional)')
        .setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(false)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('action').setLabel('Action: give, toggle, or remove')
        .setStyle(TextInputStyle.Short).setMaxLength(10).setRequired(true).setValue('give')),
    );
}

function townJobEditModal(job) {
  const optionalInput = (customId, label, value, maxLength) => {
    const input = new TextInputBuilder().setCustomId(customId).setLabel(label)
      .setStyle(TextInputStyle.Short).setMaxLength(maxLength).setRequired(false);
    if (value) input.setValue(value);
    return input;
  };
  return new ModalBuilder().setCustomId(`mgmt:townjobs:modal:edit:${job.id}`).setTitle('Edit Town Job')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('label').setLabel('Button label')
        .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true).setValue(job.label)),
      new ActionRowBuilder().addComponents(optionalInput('description', 'Description', job.description, 200)),
      new ActionRowBuilder().addComponents(optionalInput('emoji', 'Emoji', job.emoji, 100)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('action').setLabel('Action: give, toggle, remove')
        .setStyle(TextInputStyle.Short).setMaxLength(10).setRequired(true).setValue(job.action)),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('style').setLabel('Style: primary/secondary/success/danger')
        .setStyle(TextInputStyle.Short).setMaxLength(9).setRequired(true).setValue(job.style)),
    );
}

function townJobSalaryModal(job, salary) {
  const amount = new TextInputBuilder().setCustomId('amount').setLabel('Salary per 30 minutes')
    .setStyle(TextInputStyle.Short).setMaxLength(10).setRequired(true).setPlaceholder('1000');
  if (salary) amount.setValue(String(salary.salary));
  return new ModalBuilder().setCustomId(`mgmt:townjobs:modal:salary:${job.id}`).setTitle('Set Town Job Salary')
    .addComponents(new ActionRowBuilder().addComponents(amount));
}

function townJobCooldownModal(job) {
  const cooldown = new TextInputBuilder().setCustomId('cooldown_minutes')
    .setLabel('Cooldown in minutes (0 uses global setting)')
    .setStyle(TextInputStyle.Short).setMaxLength(5).setRequired(true)
    .setValue(String(Number.isSafeInteger(job.cooldownMinutes) ? job.cooldownMinutes : 0));
  return new ModalBuilder().setCustomId(`mgmt:townjobs:modal:cooldown:${job.id}`).setTitle('Set Work Cooldown')
    .addComponents(new ActionRowBuilder().addComponents(cooldown));
}

function townJobActivityPayload(db, job) {
  const rows = db.prepare(`
    SELECT user_id, amount, created_at FROM economy_transactions
    WHERE type = 'work' AND job_role_id = ?
    ORDER BY created_at DESC LIMIT 10
  `).all(job.roleId);
  const description = rows.length
    ? rows.map((row) => `<@${row.user_id}> • $${new Intl.NumberFormat('en-US').format(row.amount)} • <t:${Math.floor(Date.parse(row.created_at) / 1000)}:f>`).join('\n')
    : 'No Work activity has been recorded for this job yet.';
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.management, `📋 ${job.label} • Recent Work Activity`, description)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:townjobs:refresh').setLabel('Back to Jobs').setStyle(ButtonStyle.Secondary),
    )],
  };
}

async function openTownJobsManagementDashboard(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  return interaction.reply({ ...townJobsManagementPayload(ctx.db), ephemeral: true });
}

async function handleTownJobsManagementButton(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:townjobs:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const customId = interaction.customId;
  if (customId === 'mgmt:townjobs:add') return interaction.showModal(townJobAddModal());
  if (customId === 'mgmt:townjobs:publish') {
    return interaction.reply({
      content: 'Choose the text channel for the Town Jobs panel.',
      components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId('mgmt:townjobs:channel')
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildForum)
        .setMinValues(1)
        .setMaxValues(1))],
      ephemeral: true,
    });
  }
  if (customId === 'mgmt:townjobs:refresh') return interaction.update(townJobsManagementPayload(ctx.db));
  if (customId === 'mgmt:townjobs:salary_policy') {
    const nextPolicy = getConfigValue(ctx.db, 'TOWN_JOBS_SALARY_POLICY') === 'combined' ? 'highest' : 'combined';
    require('./salaries').updateSalaryPolicy(ctx.db, interaction.user.id, nextPolicy);
    return interaction.update(townJobsManagementPayload(ctx.db));
  }
  if (customId === 'mgmt:townjobs:salary_system') {
    const enabled = getConfigValue(ctx.db, 'TOWN_JOBS_SALARIES_ENABLED') === false;
    require('./salaries').setSalarySystemEnabled(ctx.db, interaction.user.id, enabled);
    return interaction.update(townJobsManagementPayload(ctx.db));
  }
  const match = customId.match(/^mgmt:townjobs:(edit|salary|cooldown|enabled|available|activity|salary_toggle|remove|remove_confirm|remove_cancel):([a-f0-9]{8})$/);
  if (!match) return interaction.reply({ content: 'This Town Jobs control is not recognized.', ephemeral: true });
  const [, action, jobId] = match;
  const job = getTownJobOptions(ctx.db).find((option) => option.id === jobId);
  if (!job) return interaction.reply({ content: 'That Town Job no longer exists.', ephemeral: true });
  if (action === 'edit') return interaction.showModal(townJobEditModal(job));
  if (action === 'salary') {
    const salary = ctx.db.prepare('SELECT salary, enabled FROM economy_job_salaries WHERE role_id = ?').get(job.roleId);
    return interaction.showModal(townJobSalaryModal(job, salary));
  }
  if (action === 'cooldown') return interaction.showModal(townJobCooldownModal(job));
  if (action === 'enabled' || action === 'available') {
    const property = action === 'enabled' ? 'enabled' : 'available';
    const updated = getTownJobOptions(ctx.db).map((option) => option.id === jobId
      ? { ...option, [property]: option[property] === false }
      : option);
    setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', updated);
    return interaction.update(townJobsManagementPayload(ctx.db, jobId));
  }
  if (action === 'activity') return interaction.update(townJobActivityPayload(ctx.db, job));
  if (action === 'salary_toggle') {
    const salary = ctx.db.prepare('SELECT enabled FROM economy_job_salaries WHERE role_id = ?').get(job.roleId);
    if (!salary) return interaction.reply({ content: 'Add a salary amount before enabling payments for this job.', ephemeral: true });
    const enabled = salary.enabled !== 1;
    require('./salaries').setSalaryEntryEnabled(ctx.db, job.roleId, enabled, interaction.user.id);
    return interaction.update(townJobsManagementPayload(ctx.db, jobId));
  }
  if (action === 'remove') {
    return interaction.update({
      content: `Remove **${job.label}** from the Town Jobs panel? Its salary record and history will be preserved.`,
      embeds: [],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`mgmt:townjobs:remove_confirm:${jobId}`).setLabel('Confirm Remove').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`mgmt:townjobs:remove_cancel:${jobId}`).setLabel('Keep Job').setStyle(ButtonStyle.Secondary),
      )],
    });
  }
  if (action === 'remove_confirm') {
    const jobs = getTownJobOptions(ctx.db).filter((option) => option.id !== jobId);
    setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', jobs);
    return interaction.update({ ...townJobsManagementPayload(ctx.db), content: `Removed **${job.label}** from the panel. Its salary record and history were preserved.` });
  }
  return interaction.update(townJobsManagementPayload(ctx.db, jobId));
}

async function handleTownJobsManagementSelect(interaction, ctx) {
  if (interaction.customId !== 'mgmt:townjobs:select') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  return interaction.update(townJobsManagementPayload(ctx.db, interaction.values[0]));
}

async function handleTownJobsManagementChannelSelect(interaction, ctx) {
  if (interaction.customId !== 'mgmt:townjobs:channel') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const channel = await interaction.client.channels.fetch(interaction.values[0]).catch((error) => {
    console.error(`Could not fetch Town Jobs panel channel ${interaction.values[0]}:`, error.message);
    return null;
  });
  if (!channel?.isTextBased() && channel?.type !== ChannelType.GuildForum) {
    return interaction.reply({ content: 'I could not access that text or forum channel.', ephemeral: true });
  }
  return publishTownJobsPanel(interaction, ctx, channel);
}

async function handleTownJobsManagementModal(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:townjobs:modal:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const customId = interaction.customId;
  const jobs = getTownJobOptions(ctx.db);
  if (customId === 'mgmt:townjobs:modal:add') {
    const data = {
      roleId: interaction.fields.getTextInputValue('role_id').trim(),
      label: interaction.fields.getTextInputValue('label').trim(),
      description: interaction.fields.getTextInputValue('description').trim(),
      emoji: interaction.fields.getTextInputValue('emoji').trim(),
      action: interaction.fields.getTextInputValue('action').trim().toLowerCase(),
      style: 'primary',
    };
    const invalid = validateJobInput(data);
    if (invalid) return interaction.reply({ content: invalid, ephemeral: true });
    const assignable = await validateAssignableRole(interaction, data.roleId);
    if (assignable.error) return interaction.reply({ content: assignable.error, ephemeral: true });
    if (jobs.length >= maxJobOptions) return interaction.reply({ content: 'Town Jobs supports up to 25 role buttons.', ephemeral: true });
    if (jobs.some((job) => job.roleId === data.roleId)) return interaction.reply({ content: 'That Discord role already has a Town Job button.', ephemeral: true });
    const job = { id: randomUUID().replaceAll('-', '').slice(0, 8), enabled: true, available: true, cooldownMinutes: null, ...data };
    setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', [...jobs, job]);
    return interaction.reply({ ...townJobsManagementPayload(ctx.db, job.id), ephemeral: true });
  }
  const match = customId.match(/^mgmt:townjobs:modal:(edit|salary|cooldown):([a-f0-9]{8})$/);
  if (!match) return interaction.reply({ content: 'This Town Jobs form is not recognized.', ephemeral: true });
  const [, action, jobId] = match;
  const jobIndex = jobs.findIndex((option) => option.id === jobId);
  if (jobIndex < 0) return interaction.reply({ content: 'That Town Job no longer exists.', ephemeral: true });
  const job = jobs[jobIndex];
  if (action === 'edit') {
    const updated = {
      ...job,
      label: interaction.fields.getTextInputValue('label').trim(),
      description: interaction.fields.getTextInputValue('description').trim(),
      emoji: interaction.fields.getTextInputValue('emoji').trim(),
      action: interaction.fields.getTextInputValue('action').trim().toLowerCase(),
      style: interaction.fields.getTextInputValue('style').trim().toLowerCase(),
    };
    const invalid = validateJobInput(updated);
    if (invalid) return interaction.reply({ content: invalid, ephemeral: true });
    jobs[jobIndex] = updated;
    setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', jobs);
    return interaction.reply({ ...townJobsManagementPayload(ctx.db, jobId), ephemeral: true });
  }
  if (action === 'cooldown') {
    const cooldownMinutes = Number(interaction.fields.getTextInputValue('cooldown_minutes').trim());
    if (!Number.isSafeInteger(cooldownMinutes) || cooldownMinutes < 0 || cooldownMinutes > 10080) {
      return interaction.reply({ content: 'Cooldown must be 0 (use the global setting) or a whole number from 1 to 10,080 minutes.', ephemeral: true });
    }
    jobs[jobIndex] = { ...job, cooldownMinutes: cooldownMinutes || null };
    setConfigValue(ctx.db, 'TOWN_JOBS_ROLE_OPTIONS', jobs);
    return interaction.reply({ ...townJobsManagementPayload(ctx.db, jobId), ephemeral: true });
  }
  const amount = Number(interaction.fields.getTextInputValue('amount').trim());
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000_000) {
    return interaction.reply({ content: 'Salary must be a whole number from 1 to 1,000,000,000.', ephemeral: true });
  }
  require('./salaries').saveSalaryEntry(ctx.db, job.roleId, amount, interaction.user.id);
  return interaction.reply({ ...townJobsManagementPayload(ctx.db, jobId), ephemeral: true });
}

async function publishTownJobsPanel(interaction, ctx, selectedChannel = null) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const settings = getTownJobsSettings(ctx.db);
  const settingsError = validatePanelSettings(getTownJobsDisplaySettings(ctx.db));
  if (settingsError) return interaction.reply({ content: settingsError, ephemeral: true });
  const channel = selectedChannel ?? interaction.options.getChannel('channel')
    ?? (validId(settings.channelId) ? await interaction.client.channels.fetch(settings.channelId).catch(() => null) : null);
  const isForum = channel?.type === ChannelType.GuildForum;
  if ((!channel?.isTextBased() && !isForum) || (!channel.send && !isForum)) {
    return interaction.reply({ content: 'Choose a text or forum channel, or configure one with `/townjobs configure channel:<channel>`.', ephemeral: true });
  }
  const permissions = channel.permissionsFor(interaction.guild.members.me);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.reply({ content: 'The bot needs View Channel, Send Messages, and Embed Links permissions in the panel channel.', ephemeral: true });
  }
  const roleIds = new Set();
  for (const job of settings.options) {
    if (!validJobOption(job)) return interaction.reply({ content: `Town Job ${job?.id ?? ''} has invalid settings. Edit or remove it before publishing.`, ephemeral: true });
    if (roleIds.has(job.roleId)) return interaction.reply({ content: 'Multiple buttons assign the same Discord role. Remove the duplicate before publishing.', ephemeral: true });
    roleIds.add(job.roleId);
  }
  const payload = townJobsPanelPayload(ctx.db);
  let message;
  let publishedChannelId = channel.id;
  const configuredChannel = validId(settings.channelId)
    ? await interaction.client.channels.fetch(settings.channelId).catch(() => null)
    : null;
  const priorForumPostMatches = isForum && configuredChannel?.parentId === channel.id;
  const existingPanelChannel = priorForumPostMatches ? configuredChannel : channel;
  const refreshed = (settings.channelId === channel.id || priorForumPostMatches) && validId(settings.messageId);
  if (refreshed) {
    try {
      const previous = await existingPanelChannel.messages.fetch(settings.messageId);
      message = await previous.edit(payload);
      if (priorForumPostMatches) publishedChannelId = existingPanelChannel.id;
    } catch {
      message = null;
    }
  }
  const didRefresh = Boolean(message);
  if (!message) {
    try {
      if (isForum) {
        const thread = await channel.threads.create({
          name: 'Town Jobs',
          message: payload,
          reason: 'Publish the persistent Town Jobs panel',
        });
        message = await thread.fetchStarterMessage();
        publishedChannelId = thread.id;
      } else {
        message = await channel.send(payload);
      }
    } catch (error) {
      console.error('Could not publish the Town Jobs panel:', error.message);
      return interaction.reply({ content: 'I could not publish the Town Jobs panel. Check the channel permissions and try again.', ephemeral: true });
    }
  }
  let oldPanelRemoved = true;
  if (!didRefresh && validId(settings.channelId) && settings.channelId !== publishedChannelId && validId(settings.messageId)) {
    oldPanelRemoved = false;
    try {
      const oldChannel = await interaction.client.channels.fetch(settings.channelId);
      const oldMessage = oldChannel?.isTextBased() ? await oldChannel.messages.fetch(settings.messageId) : null;
      if (oldMessage?.author?.id === interaction.client.user?.id) {
        await oldMessage.delete();
        oldPanelRemoved = true;
      }
    } catch (error) {
      console.error('Could not remove the previous Town Jobs panel:', error.message);
    }
  }
  setConfigValue(ctx.db, 'TOWN_JOBS_PANEL_CHANNEL_ID', publishedChannelId);
  setConfigValue(ctx.db, 'TOWN_JOBS_PANEL_MESSAGE_ID', message.id);
  const headerRemoved = await removeStoredPanelHeader(interaction.client, ctx.db, 'townjobs');
  const movedWarning = !oldPanelRemoved ? ' The previous panel could not be retired automatically.' : '';
  const headerWarning = !headerRemoved ? ' An older standalone image message could not be removed.' : '';
  return interaction.reply({ content: `Town Jobs panel ${didRefresh ? 'updated' : 'published'} in <#${channel.id}>.${movedWarning}${headerWarning}`, ephemeral: true });
}

async function handleTownJobsCommand(interaction, ctx) {
  if (interaction.commandName !== 'townjobs') return null;
  const action = interaction.options.getSubcommand();
  if (action === 'configure') return configureTownJobs(interaction, ctx);
  if (action === 'add') return addJob(interaction, ctx);
  if (action === 'edit') return editJob(interaction, ctx);
  if (action === 'remove') return removeJob(interaction, ctx);
  if (action === 'list') return listJobs(interaction, ctx);
  if (action === 'panel') return publishTownJobsPanel(interaction, ctx);
  return interaction.reply({ content: 'That Town Jobs command is not available.', ephemeral: true });
}

async function handleTownJobButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:townjobs:role:([a-f0-9]{8})$/);
  if (!match) return interaction.reply({ content: 'This Town Job button is not valid.', ephemeral: true });
  const job = getTownJobOptions(ctx.db).find((option) => option.id === match[1]);
  if (!validJobOption(job)) return interaction.reply({ content: 'This Town Job option is no longer available. Ask management to refresh the panel.', ephemeral: true });
  if (job.enabled === false || job.available === false) {
    return interaction.reply({ content: 'This Town Job is currently unavailable. Please check the panel again later.', ephemeral: true });
  }
  const assignable = await validateAssignableRole(interaction, job.roleId);
  if (assignable.error) return interaction.reply({ content: assignable.error, ephemeral: true });
  const member = await assignable.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) return interaction.reply({ content: 'I could not find your server member record.', ephemeral: true });
  const currentlyHasRole = member.roles.cache.has(job.roleId);
  const shouldRemove = job.action === 'remove' || (job.action === 'toggle' && currentlyHasRole);
  if (job.action === 'give' && currentlyHasRole) {
    return interaction.reply({ content: `You already have the **${job.label}** role.`, ephemeral: true });
  }
  if (job.action === 'remove' && !currentlyHasRole) {
    return interaction.reply({ content: `You do not have the **${job.label}** role to remove.`, ephemeral: true });
  }
  try {
    if (shouldRemove) await member.roles.remove(job.roleId, `Town Jobs panel action: ${job.label}`);
    else await member.roles.add(job.roleId, `Town Jobs panel action: ${job.label}`);
  } catch (error) {
    console.error(`Could not apply Town Job role ${job.roleId}:`, error.message);
    return interaction.reply({ content: `I could not ${shouldRemove ? 'remove' : 'assign'} the **${job.label}** role. Contact management if the issue continues.`, ephemeral: true });
  }
  return interaction.reply({ content: shouldRemove
    ? `Removed the **${job.label}** role.`
    : `Assigned the **${job.label}** role.`, ephemeral: true });
}

module.exports = {
  getTownJobOptions,
  getTownJobsSettings,
  getTownJobsDisplaySettings,
  handleTownJobButton,
  handleTownJobsCommand,
  handleTownJobsManagementButton,
  handleTownJobsManagementChannelSelect,
  handleTownJobsManagementModal,
  handleTownJobsManagementSelect,
  makeJobComponents,
  makeJobEmbed,
  openTownJobsManagementDashboard,
  townJobsManagementPayload,
  townJobsPanelPayload,
  validatePanelSettings,
};