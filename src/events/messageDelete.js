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
    authorName, `Deleted in <#${message.channelId}>${content ? `: ${content.slice(0, 1000)}` : ''}`, createdAt);

  const deletedMessage = [
    content,
    ...attachments.map((attachment) => `[${attachment.name || 'Attachment'}](${attachment.url})`),
  ].filter(Boolean).join('\n') || '(No text content was captured.)';
  const embed = makeEmbed(config.EMBED_COLORS.warning, '🗑️ Deleted Message', deletedMessage.slice(0, 4096));
  await logStaffAction(client, db, { embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = { logMessageDeletion };