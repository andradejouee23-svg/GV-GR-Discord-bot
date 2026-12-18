const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const config = require('../../config');
const { getConfigValue, makeEmbed, validId } = require('../utils/discord');
const { applyPanelCustomization, getPanelEditorConfig } = require('../commands/panelEditor');

function buildWelcomeEmbed(member) {
  return makeEmbed(config.EMBED_COLORS.active, 'WELCOME TO GV GR!',
    `Welcome to **${member.guild.name}**, <@${member.id}>! We are glad you are here.\n\nUse the buttons below to learn how to join Greenville and review the server rules.`)
    .setThumbnail(member.user.displayAvatarURL({ extension: 'png', size: 256 }))
    .setFooter({ text: `${member.guild.name} • Member ${member.guild.memberCount}` });
}

function buildWelcomeComponents(guildId, howToJoinChannelId, rulesChannelId) {
  const buttons = [];
  if (validId(howToJoinChannelId)) {
    buttons.push(new ButtonBuilder()
      .setLabel('How to Join')
      .setEmoji('📘')
      .setStyle(ButtonStyle.Link)
      .setURL(`https://discord.com/channels/${guildId}/${howToJoinChannelId}`));
  }
  if (validId(rulesChannelId)) {
    buttons.push(new ButtonBuilder()
      .setLabel('Server Rules')
      .setEmoji('📜')
      .setStyle(ButtonStyle.Link)
      .setURL(`https://discord.com/channels/${guildId}/${rulesChannelId}`));
  }
  return buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [];
}

async function welcomeNewMember(member, db, client) {
  if (member.guild.id !== config.SERVER_ID) return null;
  const channelId = getConfigValue(db, 'WELCOME_CHANNEL_ID');
  const howToJoinChannelId = getConfigValue(db, 'HOW_TO_JOIN_CHANNEL_ID');
  const rulesChannelId = getConfigValue(db, 'SERVER_RULES_CHANNEL_ID');
  if (!validId(channelId)) {
    console.warn('Welcome message skipped: configure the welcome channel with /staffconfig channel.');
    return null;
  }

  let welcomeChannel;
  try {
    welcomeChannel = await client.channels.fetch(channelId);
  } catch (error) {
    console.error('Could not fetch the configured welcome channel:', error.message);
    return null;
  }
  if (welcomeChannel?.guildId !== member.guild.id || !welcomeChannel.isTextBased() || !welcomeChannel.send) {
    console.error('Welcome message skipped: the configured welcome channel must be a text channel in this server.');
    return null;
  }
  const botMember = member.guild.members.me;
  const permissions = welcomeChannel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    console.error('Welcome message skipped: the bot needs View Channel, Send Messages, and Embed Links in the welcome channel.');
    return null;
  }

  const customized = applyPanelCustomization(db, 'welcome', buildWelcomeEmbed(member), buildWelcomeComponents(member.guild.id, howToJoinChannelId, rulesChannelId), {
    member: `<@${member.id}>`,
    member_id: member.id,
    member_name: member.user.username ?? member.user.globalName ?? member.id,
    member_count: String(member.guild.memberCount ?? ''),
    server_name: member.guild.name,
    server_id: member.guild.id,
  });
  const panel = getPanelEditorConfig(db, 'welcome');
  const container = new ContainerBuilder().setAccentColor(customized.embed.data.color ?? config.EMBED_COLORS.active);
  if (panel.headerImageUrl && panel.headerImagePosition === 'top') {
    const image = new MediaGalleryItemBuilder().setURL(panel.headerImageUrl);
    if (panel.headerImageAltText) image.setDescription(panel.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
    if (panel.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small));
    }
  }
  const welcomeSection = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${customized.embed.data.title ?? 'WELCOME TO GV GR!'}`))
    .setThumbnailAccessory(new ThumbnailBuilder()
      .setURL(member.user.displayAvatarURL({ extension: 'png', size: 256 }))
      .setDescription(`${member.user.username ?? 'New member'} profile picture`));
  container.addSectionComponents(welcomeSection);
  const bodyParts = [];
  if (customized.embed.data.author?.name) bodyParts.push(`*${customized.embed.data.author.name}*`);
  if (customized.embed.data.description) bodyParts.push(customized.embed.data.description);
  for (const field of customized.embed.data.fields ?? []) bodyParts.push(`**${field.name}**\n${field.value}`);
  const body = bodyParts.join('\n\n');
  for (let offset = 0; offset < body.length; offset += 4000) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body.slice(offset, offset + 4000)));
  }
  if (customized.embed.data.footer?.text) {
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent(`-# ${customized.embed.data.footer.text}`));
  }
  if (panel.headerImageUrl && panel.headerImagePosition === 'bottom') {
    const image = new MediaGalleryItemBuilder().setURL(panel.headerImageUrl);
    if (panel.headerImageAltText) image.setDescription(panel.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
    if (panel.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small));
    }
  }
  if (panel.buttonDividerEnabled) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  for (const row of customized.components) container.addActionRowComponents(row);
  return welcomeChannel.send({
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { users: [member.id] },
  });
}

module.exports = {
  buildWelcomeComponents,
  buildWelcomeEmbed,
  welcomeNewMember,
};