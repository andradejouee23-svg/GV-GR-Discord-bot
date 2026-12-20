const {
  ContainerBuilder,
  MessageFlags,
  TextDisplayBuilder,
} = require('discord.js');
const config = require('../../config');

function memberCountPayload(guild) {
  const count = Number.isSafeInteger(guild?.memberCount) ? guild.memberCount : 0;
  const container = new ContainerBuilder()
    .setAccentColor(config.EMBED_COLORS.info)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## GV GR • MEMBER COUNT\n**Current members:** ${count.toLocaleString('en-US')}\n-# Updated now`,
    ));
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

async function handleMemberCountCommand(interaction, ctx) {
  if (interaction.commandName !== 'member-count') return null;
  return interaction.reply(memberCountPayload(interaction.guild));
}

module.exports = { handleMemberCountCommand, memberCountPayload };
