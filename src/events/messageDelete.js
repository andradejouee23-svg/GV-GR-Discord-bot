const config = require('../../config');
const { getConfigValue, logStaffAction, makeEmbed } = require('../utils/discord');

async function logMessageDeletion(message, client, db) {
  if (message.partial) {
    try {
      message = await message.fetch();
    } catch (error) {
      console.error(`Could not fetch deleted message ${message.id} for its audit log:`, error.message);
    }
  }
  if (!message.guild || message.author?.bot
    || !getConfigValue(db, 'MESSAGE_DELETE_LOGGING_ENABLED')) return;

  const authorName = message.author?.username ?? 'Unknown';
  const createdAt = new Date().toISOString();
  const content = typeof message.content === 'string' ? message.content : '';
  const attachments = [...(message.attachments?.values() ?? [])];
  db.prepare(`
    INSERT INTO moderation_logs (action, staff_id, staff_name, target_id, target_name, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('message_delete', 'unknown', 'Not recorded', message.author?.id ?? null,
    authorName, `Message ${message.id} deleted in <#${message.channelId}>${content ? `: ${content.slice(0, 1000)}` : ''}`, createdAt);

  const embeds = [...(message.embeds ?? [])].map((embed, index) => {
    const text = [embed.title, embed.description, ...(embed.fields ?? []).flatMap((field) => [field.name, field.value])]
      .filter(Boolean).join('\n');
    return text ? `**Embed ${index + 1}**\n${text}` : '';
  });
  const deletedMessage = [
    content,
    ...attachments.map((attachment) => `[${attachment.name || 'Attachment'}](${attachment.url})`),
    ...embeds,
  ].filter(Boolean).join('\n') || '(No text content was captured.)';
  const embed = makeEmbed(config.EMBED_COLORS.warning, '🗑️ Deleted Message', deletedMessage.slice(0, 4096));
  embed.addFields(
    { name: 'Author', value: `${authorName} (${message.author?.id ?? 'unknown'})`.slice(0, 256), inline: true },
    { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
    { name: 'Message ID', value: String(message.id ?? 'unknown'), inline: true },
  );
  await logStaffAction(client, db, { embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = { logMessageDeletion };