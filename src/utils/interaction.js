const { MessageFlags } = require('discord.js');

function deferredPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { ephemeral: _ephemeral, ...response } = payload;
  return response;
}

async function acknowledgeModalSubmit(interaction) {
  if (interaction.deferred || interaction.replied) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const editReply = interaction.editReply.bind(interaction);
  interaction.reply = async (payload) => editReply(deferredPayload(payload));
  interaction.update = async (payload) => editReply(deferredPayload(payload));
}

module.exports = { acknowledgeModalSubmit, deferredPayload };
