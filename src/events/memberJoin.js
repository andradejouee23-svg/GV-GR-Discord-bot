const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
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
  return buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : [];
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
  let howToJoinChannel;
  let rulesChannel;
  try {
    [welcomeChannel, howToJoinChannel, rulesChannel] = await Promise.all([
      client.channels.fetch(channelId),
      validId(howToJoinChannelId) ? member.guild.channels.fetch(howToJoinChannelId).catch(() => null) : Promise.resolve(null),
      validId(rulesChannelId) ? member.guild.channels.fetch(rulesChannelId).catch(() => null) : Promise.resolve(null),
    ]);
  } catch (error) {
    console.error('Could not fetch a configured welcome channel:', error.message);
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

  const sentAt = new Date();
  const customized = applyPanelCustomization(
    db,
    'welcome',
    buildWelcomeEmbed(member),
    buildWelcomeComponents(member.guild.id, howToJoinChannelId, rulesChannelId),
    {
      player_id: member.id,
      member_id: member.id,
      member: `<@${member.id}>`,
      member_name: member.displayName ?? member.user.username,
      server_name: member.guild.name,
      server_id: member.guild.id,
      member_count: member.guild.memberCount,
      current_time: `<t:${Math.floor(sentAt.getTime() / 1000)}:F>`,
    },
  );
  const panel = getPanelEditorConfig(db, 'welcome');
  if (panel.headerImageUrl && panel.headerImagePosition === 'top') {
    await welcomeChannel.send({ embeds: [new EmbedBuilder().setImage(panel.headerImageUrl)], allowedMentions: { parse: [] } });
  }
  return welcomeChannel.send({
    embeds: [customized.embed],
    components: customized.components,
    allowedMentions: { users: [member.id] },
  });
}

module.exports = {
  buildWelcomeComponents,
  buildWelcomeEmbed,
  welcomeNewMember,
};