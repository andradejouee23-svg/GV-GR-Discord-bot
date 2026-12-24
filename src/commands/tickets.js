const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../../config');
const { ensureEconomyAccount, recordEconomyTransaction } = require('./economy');
const { ensureManagement } = require('./staff');
const {
  getInteractionMember,
  hasRoleGroup,
  makeEmbed,
  getConfigValue,
  setConfigValue,
  validId,
} = require('../utils/discord');

function formatFine(amount) {
  return `$${new Intl.NumberFormat('en-US').format(amount)}`;
}

async function ensurePolice(interaction, db) {
  const member = await getInteractionMember(interaction);
  const authorized = member && (
    member.id === interaction.guild?.ownerId
    || hasRoleGroup(member, db, 'police')
    || hasRoleGroup(member, db, 'management')
  );
  if (authorized) return member;
  await interaction.reply({
    content: 'This action is limited to configured Police and Management roles. An owner can configure Police roles with `/staffconfig role`.',
    ephemeral: true,
  });
  return null;
}

function issueTicket(db, {
  guildId,
  userId,
  issuerId,
  reason,
  fineAmount,
  dueAt = null,
  now = new Date().toISOString(),
}) {
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason || cleanReason.length > 500) throw new Error('Provide a citation reason from 1 to 500 characters.');
  if (!Number.isSafeInteger(fineAmount) || fineAmount < 1 || fineAmount > 1_000_000_000) {
    throw new Error('The fine must be from 1 to 1,000,000,000 virtual dollars.');
  }
  if (userId === issuerId) throw new Error('You cannot issue a citation to yourself.');
  const paymentDeadline = dueAt ?? new Date(
    new Date(now).getTime() + Number(config.TICKET_PAYMENT_WINDOW_HOURS) * 60 * 60 * 1000,
  ).toISOString();
  if (!Number.isFinite(Date.parse(paymentDeadline))) throw new Error('The ticket payment deadline is invalid.');
  return db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO tickets (guild_id, user_id, issuer_id, reason, fine_amount, created_at, due_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(guildId, userId, issuerId, cleanReason, fineAmount, now, paymentDeadline);
    const ticketId = Number(result.lastInsertRowid);
    db.prepare(`
      INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, 'issued', ?, ?)
    `).run(ticketId, issuerId, JSON.stringify({ userId, reason: cleanReason, fineAmount }), now);
    return db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
  })();
}

function ticketDeadlineLabel(ticket, now = new Date()) {
  if (!ticket.due_at) return 'No payment deadline set.';
  const timestamp = Math.floor(new Date(ticket.due_at).getTime() / 1000);
  const overdue = ticket.status === 'open' && Date.parse(ticket.due_at) <= now.getTime();
  return `**Due:** <t:${timestamp}:F> (<t:${timestamp}:R>)${overdue ? ' • **OVERDUE — still payable**' : ''}`;
}

function ticketStatus(ticket, now = new Date()) {
  if (ticket.status === 'paid') return 'PAID';
  if (ticket.status === 'void') return 'VOID';
  return ticket.due_at && Date.parse(ticket.due_at) <= now.getTime() ? 'OVERDUE • STILL PAYABLE' : 'OPEN';
}

function ticketPublicPayload(db, ticket, now = new Date()) {
  const deadlineTimestamp = ticket.due_at
    ? Math.floor(new Date(ticket.due_at).getTime() / 1000)
    : null;
  const variables = {
    ticket_id: ticket.ticket_id,
    status: ticketStatus(ticket, now),
    member: `<@${ticket.user_id}>`,
    member_id: ticket.user_id,
    officer: `<@${ticket.issuer_id}>`,
    officer_id: ticket.issuer_id,
    fine: formatFine(ticket.fine_amount),
    reason: ticket.reason,
    deadline: deadlineTimestamp
      ? `<t:${deadlineTimestamp}:F> (<t:${deadlineTimestamp}:R>)`
      : 'No payment deadline set',
  };
  const { getPanelEditorConfig, interpolatePanelText, appendPanelReactionGateButton } = require('./panelEditor');
  const { appendReviewButton, getPanelReviewSettings, reviewLine } = require('./panelReviews');
  const panel = getPanelEditorConfig(db, 'ticket_citation');
  const buttons = [];
  if (ticket.status === 'open') {
    buttons.push(new ButtonBuilder()
      .setCustomId(`gv:ticket:public:pay:${ticket.ticket_id}`)
      .setLabel('Pay Citation')
      .setEmoji('💸')
      .setStyle(ButtonStyle.Success));
  }
  buttons.push(new ButtonBuilder()
    .setCustomId(`gv:ticket:contact:${ticket.ticket_id}`)
    .setLabel('Contact Officer')
    .setEmoji('✉️')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(false));
  const title = interpolatePanelText(panel.title, variables);
  const description = interpolatePanelText(panel.description, variables);
  const reviewSettings = getPanelReviewSettings(db, config.SERVER_ID, 'ticket_citation');
  const footer = [
    interpolatePanelText(panel.footerText, variables),
    reviewSettings.enabled
      ? reviewLine(db, config.SERVER_ID, 'ticket_citation', 'permanent', 'ticket_citation')
      : '',
  ].filter(Boolean).join(' • ');
  const details = [
    `**Status:** ${variables.status}`,
    `**Driver:** ${variables.member}`,
    `**Officer:** ${variables.officer}`,
    `**Fine:** ${variables.fine}`,
    `**Reason:** ${variables.reason}`,
    `**Payment deadline:** ${variables.deadline}`,
  ].join('\n');
  const parsedColor = Number.parseInt(panel.colorHex.replace(/^#/, ''), 16);
  const container = new ContainerBuilder()
    .setAccentColor(ticket.status === 'paid'
      ? config.EMBED_COLORS.active
      : Number.isInteger(parsedColor) ? parsedColor : config.EMBED_COLORS.warning);
  const addHeaderImage = () => {
    if (!panel.headerImageUrl) return;
    const image = new MediaGalleryItemBuilder().setURL(panel.headerImageUrl);
    if (panel.headerImageAltText) image.setDescription(panel.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
  };
  if (panel.headerImagePosition !== 'bottom') addHeaderImage();
  if (panel.headerImageUrl && panel.imageDividerEnabled) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `## ${title}\n${description || ' '}`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(details));
  if (footer) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer}`));
  }
  if (panel.headerImagePosition === 'bottom') {
    addHeaderImage();
    if (panel.headerImageUrl && panel.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }
  }
  const actionRow = new ActionRowBuilder().addComponents(buttons);
  const reviewRows = appendReviewButton(
    db, config.SERVER_ID, 'ticket_citation', 'permanent', 'ticket_citation', [actionRow],
  );
  const actionRows = appendPanelReactionGateButton(db, 'ticket_citation', reviewRows);
  if (panel.buttonDividerEnabled) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  if (panel.buttonPosition !== 'outside') {
    for (const row of actionRows) container.addActionRowComponents(row);
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    components: panel.buttonPosition === 'outside' ? [container, ...actionRows] : [container],
    allowedMentions: { parse: [] },
  };
}

async function refreshPublicTicketMessage(client, db, ticketId) {
  const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
  if (!ticket?.public_channel_id || !ticket.public_message_id) return false;
  try {
    const channel = await client.channels.fetch(ticket.public_channel_id);
    if (!channel?.isTextBased()) throw new Error('Configured citation channel is not a text channel.');
    const message = await channel.messages.fetch(ticket.public_message_id);
    if (message.author?.id !== client.user?.id) {
      throw new Error('Saved citation message is not owned by this bot.');
    }
    await message.edit(ticketPublicPayload(db, ticket));
    return true;
  } catch (error) {
    console.error(`Could not refresh public citation #${ticketId}:`, error.message);
    return false;
  }
}

async function refreshTicketMessages(client, db) {
  const tickets = db.prepare(`
    SELECT ticket_id FROM tickets
    WHERE public_channel_id IS NOT NULL AND public_message_id IS NOT NULL
    ORDER BY ticket_id
  `).all();
  let count = 0;
  let failed = 0;
  for (const ticket of tickets) {
    if (await refreshPublicTicketMessage(client, db, ticket.ticket_id)) count += 1;
    else failed += 1;
  }
  return { count, failed };
}

async function processTicketDeadlines(client, db, now = new Date()) {
  const dueTickets = db.prepare(`
    SELECT * FROM tickets
    WHERE status = 'open' AND due_at IS NOT NULL AND due_at <= ? AND overdue_at IS NULL
  `).all(now.toISOString());
  for (const ticket of dueTickets) {
    const changed = db.transaction(() => {
      const update = db.prepare(`
        UPDATE tickets SET overdue_at = ?
        WHERE ticket_id = ? AND status = 'open' AND overdue_at IS NULL
      `).run(ticket.due_at, ticket.ticket_id);
      if (update.changes) {
        db.prepare(`
          INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
          VALUES (?, 'system', 'overdue', ?, ?)
        `).run(ticket.ticket_id, JSON.stringify({ dueAt: ticket.due_at, remainsPayable: true }), now.toISOString());
      }
      return update;
    })();
    if (!changed.changes) continue;
    await refreshPublicTicketMessage(client, db, ticket.ticket_id);
  }
  return dueTickets.length;
}

function deleteTicketRecord(db, ticketId) {
  return db.transaction(() => {
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return { deleted: false, reason: 'missing' };
    if (ticket.status === 'open') return { deleted: false, reason: 'open' };
    db.prepare('DELETE FROM ticket_events WHERE ticket_id = ?').run(ticketId);
    const result = db.prepare('DELETE FROM tickets WHERE ticket_id = ? AND status IN (\'paid\', \'void\')')
      .run(ticketId);
    return { deleted: result.changes > 0, reason: result.changes ? null : 'changed', ticket };
  })();
}

async function removeTicketPublicMessage(client, ticket) {
  if (!ticket.public_channel_id || !ticket.public_message_id) return;
  const channel = await client.channels.fetch(ticket.public_channel_id);
  if (!channel?.isTextBased()) throw new Error('Saved citation channel is not a text channel.');
  const message = await channel.messages.fetch(ticket.public_message_id);
  if (message.author?.id !== client.user?.id) {
    throw new Error('Saved citation message is not owned by this bot.');
  }
  await message.delete();
}

async function deleteTicket(client, db, ticketId) {
  const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
  if (!ticket) return { deleted: false, reason: 'missing' };
  if (ticket.status === 'open') return { deleted: false, reason: 'open' };
  try {
    await removeTicketPublicMessage(client, ticket);
  } catch (error) {
    if (error.code !== 10003 && error.code !== 10008) throw error;
  }
  return deleteTicketRecord(db, ticketId);
}

async function processTicketRetention(client, db, now = new Date()) {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const tickets = db.prepare(`
    SELECT * FROM tickets
    WHERE status = 'paid' AND paid_at IS NOT NULL AND paid_at <= ?
    ORDER BY paid_at
  `).all(cutoff);
  let deleted = 0;
  for (const ticket of tickets) {
    try {
      const result = await deleteTicket(client, db, ticket.ticket_id);
      if (result.deleted) deleted += 1;
    } catch (error) {
      console.error(`Could not remove expired citation #${ticket.ticket_id}:`, error.message);
    }
  }
  return deleted;
}

function payTicket(db, ticketId, userId, now = new Date().toISOString()) {
  if (!Number.isSafeInteger(ticketId) || ticketId < 1) throw new Error('Choose a valid ticket number.');
  return db.transaction(() => {
    const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_id = ? AND user_id = ?').get(ticketId, userId);
    if (!ticket) throw new Error('Ticket not found or it does not belong to your account.');
    if (ticket.status === 'paid') return { paid: false, alreadyPaid: true, ticket };
    if (ticket.status !== 'open') throw new Error('This ticket is no longer payable.');

    const account = ensureEconomyAccount(db, userId, now);
    if (account.wallet_balance < ticket.fine_amount) {
      throw new Error(`Not enough wallet cash. This ticket requires ${formatFine(ticket.fine_amount)}.`);
    }
    const walletAfter = account.wallet_balance - ticket.fine_amount;
    const totalSpent = account.total_spent + ticket.fine_amount;
    if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(totalSpent)) {
      throw new Error('This payment would exceed the safe account balance limit.');
    }

    const changed = db.prepare(`
      UPDATE tickets SET status = 'paid', paid_at = ?, paid_by = ?
      WHERE ticket_id = ? AND user_id = ? AND status = 'open'
    `).run(now, userId, ticketId, userId);
    if (!changed.changes) throw new Error('This ticket was already paid or voided.');
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, total_spent = ? WHERE user_id = ?')
      .run(walletAfter, totalSpent, userId);
    recordEconomyTransaction(db, {
      userId,
      relatedUserId: ticket.issuer_id,
      type: 'ticket_payment',
      amount: ticket.fine_amount,
      walletAfter,
      bankAfter: account.bank_balance,
      description: `Ticket #${ticketId} fine payment`,
      metadata: { ticketId, reason: ticket.reason },
      idempotencyKey: `ticket-payment:${ticketId}`,
      now,
    });
    db.prepare(`
      INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, 'paid', ?, ?)
    `).run(ticketId, userId, JSON.stringify({ amount: ticket.fine_amount, walletAfter }), now);
    return {
      paid: true,
      alreadyPaid: false,
      ticket,
      walletAfter,
    };
  })();
}

function voidTicket(db, ticketId, actorId, reason, now = new Date().toISOString()) {
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason || cleanReason.length > 500) throw new Error('Provide a reason from 1 to 500 characters.');
  return db.transaction(() => {
    const changed = db.prepare(`
      UPDATE tickets SET status = 'void', voided_at = ?, voided_by = ?, void_reason = ?
      WHERE ticket_id = ? AND status = 'open'
    `).run(now, actorId, cleanReason, ticketId);
    if (!changed.changes) return false;
    db.prepare(`
      INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, 'voided', ?, ?)
    `).run(ticketId, actorId, JSON.stringify({ reason: cleanReason }), now);
    return true;
  })();
}

function ticketListEmbed(rows, title) {
  const embed = makeEmbed(config.EMBED_COLORS.active, title, rows.length
    ? 'Open citations and their current payment status.'
    : 'No open citations were found.');
  if (rows.length) {
    embed.addFields(rows.slice(0, 20).map((ticket) => ({
      name: `Ticket #${ticket.ticket_id} • ${formatFine(ticket.fine_amount)}`,
      value: `**Player:** <@${ticket.user_id}>\n**Officer:** <@${ticket.issuer_id}>\n**Reason:** ${ticket.reason}\n**Issued:** <t:${Math.floor(new Date(ticket.created_at).getTime() / 1000)}:R>\n${ticketDeadlineLabel(ticket)}`,
      inline: false,
    })));
  }
  return embed;
}

function playerTicketPayload(db, userId) {
  const tickets = db.prepare(`
    SELECT ticket_id, user_id, issuer_id, reason, fine_amount, status, created_at, due_at
    FROM tickets WHERE user_id = ? AND status = 'open'
    ORDER BY created_at DESC LIMIT 10
  `).all(userId);
  const components = [];
  for (let offset = 0; offset < tickets.length; offset += 5) {
    components.push(new ActionRowBuilder().addComponents(tickets.slice(offset, offset + 5).map((ticket) => (
      new ButtonBuilder()
        .setCustomId(`gv:ticket:pay:${ticket.ticket_id}`)
        .setLabel(`Pay #${ticket.ticket_id}`)
        .setStyle(ButtonStyle.Success)
    ))));
  }
  return {
    embeds: [ticketListEmbed(tickets, '🎫 Your Outstanding Tickets')],
    components,
    ephemeral: true,
  };
}

async function listPlayerTickets(interaction, ctx) {
  return interaction.reply(playerTicketPayload(ctx.db, interaction.user.id));
}

async function listPoliceTickets(interaction, ctx) {
  if (!await ensurePolice(interaction, ctx.db)) return;
  const rows = ctx.db.prepare(`
    SELECT ticket_id, user_id, issuer_id, reason, fine_amount, status, created_at, due_at
    FROM tickets WHERE guild_id = ? AND status = 'open'
    ORDER BY created_at DESC LIMIT 20
  `).all(interaction.guild.id);
  const ticketOptions = rows.slice(0, 25).map((ticket) => ({
    label: `Ticket #${ticket.ticket_id} • ${formatFine(ticket.fine_amount)}`.slice(0, 100),
    value: String(ticket.ticket_id),
  }));
  const components = rows.length
    ? [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId('gv:police:notify_select')
        .setPlaceholder('Choose a citation to notify its player')
        .addOptions(ticketOptions)),
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId('gv:police:revoke_select')
        .setPlaceholder('Choose an open citation to revoke')
        .addOptions(ticketOptions)),
    ]
    : [];
  return interaction.reply({
    embeds: [ticketListEmbed(rows, '🎫 Open Citations')],
    components,
    ephemeral: true,
  });
}

async function handlePoliceSelect(interaction, ctx) {
  if (!['gv:police:notify_select', 'gv:police:revoke_select'].includes(interaction.customId)) return null;
  if (!await ensurePolice(interaction, ctx.db)) return;
  const ticketId = Number(interaction.values[0]);
  const ticket = ctx.db.prepare('SELECT * FROM tickets WHERE ticket_id = ? AND guild_id = ? AND status = ?')
    .get(ticketId, interaction.guildId, 'open');
  if (!ticket) return interaction.reply({ content: 'That citation is no longer open.', ephemeral: true });
  if (interaction.customId === 'gv:police:revoke_select') {
    return interaction.showModal(new ModalBuilder()
      .setCustomId(`gv:police:revoke_submit:${ticketId}`)
      .setTitle(`Revoke Citation #${ticketId}`)
      .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('Reason for revocation')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(500))));
  }
  return interaction.showModal(new ModalBuilder()
    .setCustomId(`gv:police:notify_submit:${ticketId}`)
    .setTitle(`Notify Ticket #${ticketId}`)
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId('message')
      .setLabel('Private notification')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(1000))));
}

async function getPublicTicketChannel(interaction, ctx) {
  const channelId = getConfigValue(ctx.db, 'TICKET_CHANNEL_ID') ?? ctx.config?.TICKET_CHANNEL_ID ?? config.TICKET_CHANNEL_ID;
  if (!validId(channelId)) {
    return { error: 'Public citation channel is not configured. An Owner can set it with `/staffconfig channel` → **Public citation tickets**.' };
  }
  let channel;
  try {
    channel = await interaction.client.channels.fetch(channelId);
  } catch (error) {
    console.error('Could not fetch the configured citation channel:', error.message);
    return { error: 'I could not access the configured public citation channel. Check the channel ID and bot permissions.' };
  }
  const guildId = interaction.guildId ?? interaction.guild?.id;
  if (!channel?.isTextBased() || !channel.send || channel.guildId !== guildId) {
    return { error: 'The configured public citation channel must be a text channel in this server.' };
  }
  const botMember = interaction.guild?.members?.me;
  if (!botMember) return { error: 'I could not verify my permissions in the public citation channel.' };
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return { error: 'The bot needs View Channel, Send Messages, and Embed Links in the public citation channel.' };
  }
  return { channel };
}

async function issueAndPublishTicket(interaction, ctx, { userId, reason, fineAmount }) {
  const { channel, error } = await getPublicTicketChannel(interaction, ctx);
  if (!channel) return { error };
  const paymentWindowHours = Number(config.TICKET_PAYMENT_WINDOW_HOURS);
  if (!Number.isSafeInteger(paymentWindowHours) || paymentWindowHours < 1 || paymentWindowHours > 24 * 30) {
    return { error: 'TICKET_PAYMENT_WINDOW_HOURS must be a whole number from 1 to 720 in config.js.' };
  }
  const now = new Date();
  let ticket;
  try {
    ticket = issueTicket(ctx.db, {
      guildId: interaction.guildId,
      userId,
      issuerId: interaction.user.id,
      reason,
      fineAmount,
      dueAt: new Date(now.getTime() + paymentWindowHours * 60 * 60 * 1000).toISOString(),
      now: now.toISOString(),
    });
  } catch (error) {
    return { error: error.message };
  }

  let message;
  try {
    message = await channel.send(ticketPublicPayload(ctx.db, ticket, now));
  } catch (error) {
    console.error(`Could not publish citation #${ticket.ticket_id}:`, error.message);
    voidTicket(ctx.db, ticket.ticket_id, interaction.user.id, 'Public citation message could not be posted.');
    return { error: `Citation #${ticket.ticket_id} was not issued because its public ticket could not be posted. No fine was charged.` };
  }
  ctx.db.prepare('UPDATE tickets SET public_channel_id = ?, public_message_id = ? WHERE ticket_id = ?')
    .run(channel.id, message.id, ticket.ticket_id);
  ctx.db.prepare(`
    INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
    VALUES (?, ?, 'published', ?, ?)
  `).run(ticket.ticket_id, interaction.user.id, JSON.stringify({ channelId: channel.id, messageId: message.id }), now.toISOString());

  let dmSent = true;
  try {
    const recipient = await interaction.client.users.fetch(userId);
    const dueTimestamp = Math.floor(new Date(ticket.due_at).getTime() / 1000);
    await recipient.send({
      embeds: [makeEmbed(config.EMBED_COLORS.warning, `🚔 Citation Issued • Ticket #${ticket.ticket_id}`,
        `A citation was issued by <@${ticket.issuer_id}>.\n\n**Fine:** ${formatFine(ticket.fine_amount)}\n**Reason:** ${ticket.reason}\n**Payment deadline:** <t:${dueTimestamp}:F> (<t:${dueTimestamp}:R>)\n\nPay using the green button on the public citation or \`/ticket pay ticket-id:${ticket.ticket_id}\`.\n[View public citation](${message.url})`)],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    dmSent = false;
    console.error('Could not notify ticket recipient:', error.message);
  }
  return { ticket, message, dmSent };
}

async function issueTicketCommand(interaction, ctx) {
  if (!await ensurePolice(interaction, ctx.db)) return;
  await interaction.deferReply({ ephemeral: true });
  const member = interaction.options.getUser('member', true);
  const result = await issueAndPublishTicket(interaction, ctx, {
    userId: member.id,
    reason: interaction.options.getString('reason', true),
    fineAmount: interaction.options.getInteger('fine', true),
  });
  if (result.error) return interaction.editReply({ content: result.error });
  return interaction.editReply({
    content: `Citation **#${result.ticket.ticket_id}** was posted in <#${result.message.channelId}> for <@${result.ticket.user_id}>. ${result.dmSent ? 'The player was notified by DM.' : 'The public ticket is live, but I could not DM the player.'}\n${result.message.url}`,
  });
}

async function handleTicketCommand(interaction, ctx) {
  if (getConfigValue(ctx.db, 'TICKET_SYSTEM_ENABLED') === false) {
    return interaction.reply({ content: 'The ticket system is currently disabled. Existing records are preserved.', ephemeral: true });
  }
  const action = interaction.options.getSubcommand();
  if (action === 'issue') return issueTicketCommand(interaction, ctx);
  if (action === 'mine') return listPlayerTickets(interaction, ctx);
  if (action === 'pay') {
    try {
      const result = payTicket(ctx.db, interaction.options.getInteger('ticket-id', true), interaction.user.id);
      if (result.alreadyPaid) return interaction.reply({ content: `Ticket #${result.ticket.ticket_id} is already paid.`, ephemeral: true });
      await refreshPublicTicketMessage(interaction.client, ctx.db, result.ticket.ticket_id);
      return interaction.reply({
        content: `Ticket #${result.ticket.ticket_id} paid successfully. Your wallet now has ${formatFine(result.walletAfter)}.`,
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  if (action === 'list') return listPoliceTickets(interaction, ctx);
  if (action === 'delete') {
    if (!await ensurePolice(interaction, ctx.db)) return;
    const ticketId = interaction.options.getInteger('ticket-id', true);
    const ticket = ctx.db.prepare('SELECT guild_id FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket || ticket.guild_id !== interaction.guildId) {
      return interaction.reply({ content: 'That ticket was not found in this server.', ephemeral: true });
    }
    try {
      const result = await deleteTicket(interaction.client, ctx.db, ticketId);
      if (result.deleted) return interaction.reply({ content: `Ticket #${ticketId} and its public citation were deleted. The Economy transaction history remains unchanged.`, ephemeral: true });
      if (result.reason === 'open') {
        return interaction.reply({ content: 'Open tickets cannot be deleted. Void the citation with `/ticket cancel` first, then delete it.', ephemeral: true });
      }
      return interaction.reply({ content: 'That ticket was already deleted.', ephemeral: true });
    } catch (error) {
      console.error(`Could not delete citation #${ticketId}:`, error.message);
      return interaction.reply({ content: 'I could not delete the public citation message, so the ticket record was kept. Check the bot’s channel permissions and try again.', ephemeral: true });
    }
  }
  if (action === 'cancel') {
    if (!await ensurePolice(interaction, ctx.db)) return;
    const ticketId = interaction.options.getInteger('ticket-id', true);
    try {
      const voided = voidTicket(ctx.db, ticketId, interaction.user.id, interaction.options.getString('reason', true));
      if (voided) await refreshPublicTicketMessage(interaction.client, ctx.db, ticketId);
      return interaction.reply({
        content: voided ? `Ticket #${ticketId} was voided; no fine was charged.` : 'That ticket is missing or is no longer open.',
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  return interaction.reply({ content: 'Ticket action not recognized.', ephemeral: true });
}

async function handlePoliceDashboardCommand(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const channel = interaction.options?.getChannel?.('channel') ?? interaction.channel;
  if (!channel?.isTextBased() || !channel.send || channel.guildId !== interaction.guildId) {
    return interaction.reply({ content: 'Choose a text channel in this server for the public Police Dashboard.', ephemeral: true });
  }
  const botMember = interaction.guild?.members?.me;
  const permissions = botMember ? channel.permissionsFor(botMember) : null;
  if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages)) {
    return interaction.reply({ content: 'The bot needs View Channel and Send Messages in the Police Dashboard channel.', ephemeral: true });
  }
  const payload = policeDashboardPayload(ctx.db);
  const savedChannelId = getConfigValue(ctx.db, 'POLICE_DASHBOARD_PANEL_CHANNEL_ID');
  const savedMessageId = getConfigValue(ctx.db, 'POLICE_DASHBOARD_PANEL_MESSAGE_ID');
  let message = null;
  if (savedChannelId === channel.id && validId(savedMessageId)) {
    try {
      const existing = await channel.messages.fetch(savedMessageId);
      if (existing.author?.id === interaction.client.user?.id) message = await existing.edit(payload);
    } catch (error) {
      if (error.code !== 10008) console.error('Could not refresh the Police Dashboard:', error.message);
    }
  }
  if (!message) message = await channel.send(payload);
  if (savedChannelId && savedMessageId && savedChannelId !== channel.id) {
    try {
      const previousChannel = await interaction.client.channels.fetch(savedChannelId);
      const previous = previousChannel?.isTextBased() ? await previousChannel.messages.fetch(savedMessageId) : null;
      if (previous?.author?.id === interaction.client.user?.id) await previous.delete();
    } catch (error) {
      if (error.code !== 10003 && error.code !== 10008) console.error('Could not remove the previous Police Dashboard:', error.message);
    }
  }
  setConfigValue(ctx.db, 'POLICE_DASHBOARD_PANEL_CHANNEL_ID', channel.id);
  setConfigValue(ctx.db, 'POLICE_DASHBOARD_PANEL_MESSAGE_ID', message.id);
  return interaction.reply({ content: `The public Police Dashboard is ready in <#${channel.id}>. Ticket results and lookups stay private.`, ephemeral: true });
}

function policeDashboardPayload(db, variables = {}) {
  const { getPanelEditorConfig, interpolatePanelText, applyPanelCustomization, applyPanelButtonPosition } = require('./panelEditor');
  const data = getPanelEditorConfig(db, 'police_dashboard');
  const parsedColor = Number.parseInt(data.colorHex.replace(/^#/, ''), 16);
  const embed = makeEmbed(
    Number.isInteger(parsedColor) ? parsedColor : config.EMBED_COLORS.management,
    interpolatePanelText(data.title, variables),
    interpolatePanelText(data.description, variables) || ' ',
  );
  const buttons = [
    new ButtonBuilder().setCustomId('gv:police:create_ticket').setLabel('Write Citation').setEmoji('📝').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('gv:police:tickets').setLabel('Open Tickets').setEmoji('🎫').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('gv:police:vehicle').setLabel('Vehicle Lookup').setEmoji('🚘').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('gv:police:license').setLabel('Verify Driver Certification').setEmoji('🪪').setStyle(ButtonStyle.Secondary),
  ];
  const customized = applyPanelCustomization(db, 'police_dashboard', embed, [
    new ActionRowBuilder().addComponents(buttons.slice(0, 3)),
    new ActionRowBuilder().addComponents(buttons[3]),
  ], variables);
  const container = new ContainerBuilder().setAccentColor(customized.embed.data.color);
  const addHeaderImage = () => {
    if (!data.headerImageUrl) return;
    const image = new MediaGalleryItemBuilder().setURL(data.headerImageUrl);
    if (data.headerImageAltText) image.setDescription(data.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
  };
  if (data.headerImagePosition !== 'bottom') addHeaderImage();
  if (data.headerImageUrl && data.imageDividerEnabled) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `## ${customized.embed.data.title}\n${customized.embed.data.description || ' '}`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true)
    .setSpacing(SeparatorSpacingSize.Small));
  if (customized.embed.data.footer?.text) {
    container.addTextDisplayComponents(new TextDisplayBuilder()
      .setContent(`-# ${customized.embed.data.footer.text}`));
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  if (data.headerImagePosition === 'bottom') {
    addHeaderImage();
    if (data.headerImageUrl && data.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small));
    }
  }
  if (data.buttonDividerEnabled && container.components.at(-1)?.data?.type !== 14) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  for (const row of customized.components) container.addActionRowComponents(row);
  return applyPanelButtonPosition({
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  }, data.buttonPosition, data);
}

function citationModal(userId) {
  return new ModalBuilder()
    .setCustomId(`gv:police:create_ticket:${userId}`)
    .setTitle('Write GV GR Citation')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('fine').setLabel('Fine in virtual dollars').setStyle(TextInputStyle.Short)
        .setRequired(true).setMaxLength(12).setPlaceholder('Example: 250')),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('reason').setLabel('Citation reason').setStyle(TextInputStyle.Paragraph)
        .setRequired(true).setMaxLength(500).setPlaceholder('Explain the reason for this citation.')),
    );
}

function contactOfficerModal(ticketId) {
    return new ModalBuilder()
      .setCustomId(`gv:ticket:contact_submit:${ticketId}`)
      .setTitle(`Contact Officer • Ticket #${ticketId}`)
      .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('message').setLabel('Message to the issuing officer').setStyle(TextInputStyle.Paragraph)
        .setRequired(true).setMaxLength(1000).setPlaceholder('Ask a question or explain your concern about this citation.')));
}

function officerReplyModal(ticketId, playerId) {
  return new ModalBuilder()
    .setCustomId(`gv:ticket:officer_reply_submit:${ticketId}:${playerId}`)
    .setTitle(`Reply • Ticket #${ticketId}`)
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId('message').setLabel('Reply to the player').setStyle(TextInputStyle.Paragraph)
      .setRequired(true).setMaxLength(1000).setPlaceholder('Write your response to the player.')));
}

function plainTicketIdentity(value, fallback) {
  const text = String(value || fallback || '').replace(/[\r\n]/g, ' ').replace(/[@<>{}[\]`*_~|]/g, '').trim();
  return text || String(fallback || '').trim();
}

async function resolveTicketPlayer(client, ticket) {
  let user = null;
  try {
    user = await client.users.fetch(ticket.user_id);
  } catch {
    user = null;
  }
  const username = plainTicketIdentity(user?.username, ticket.user_id);
  let displayName = plainTicketIdentity(user?.globalName ?? user?.displayName ?? username, username);
  try {
    if (client.guilds?.fetch) {
      const guild = await client.guilds.fetch(ticket.guild_id);
      if (guild?.members?.fetch) {
        const member = await guild.members.fetch(ticket.user_id);
        displayName = plainTicketIdentity(member?.displayName ?? member?.user?.globalName ?? member?.user?.username, username);
      }
    }
  } catch {
    // A guild/member lookup failure should not prevent the DM identity fallback.
  }
  return { displayName, username };
}

function ticketServerUrl(ticket) {
  const guildId = ticket.guild_id || config.SERVER_ID;
  if (!guildId) return null;
  if (ticket.public_channel_id) {
    return `https://discord.com/channels/${guildId}/${ticket.public_channel_id}${ticket.public_message_id ? `/${ticket.public_message_id}` : ''}`;
  }
  return `https://discord.com/channels/${guildId}`;
}

async function handleTicketModal(interaction, ctx) {
    const contactMatch = interaction.customId.match(/^gv:ticket:contact_submit:(\d+)$/);
    const officerReplyMatch = interaction.customId.match(/^gv:ticket:officer_reply_submit:(\d+):(\d+)$/);
    if (!contactMatch && !officerReplyMatch) return null;
    const ticketId = Number(contactMatch?.[1] ?? officerReplyMatch[1]);
    const ticket = ctx.db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return interaction.reply({ content: 'This citation no longer exists.', ephemeral: true });
    if (contactMatch && ticket.user_id !== interaction.user.id) {
      return interaction.reply({ content: 'Only the player named on this citation can contact its officer.', ephemeral: true });
    }
    if (officerReplyMatch) {
      if (ticket.issuer_id !== interaction.user.id) {
        return interaction.reply({ content: 'Only the issuing officer can reply to this citation.', ephemeral: true });
      }
      if (ticket.user_id !== officerReplyMatch[2]) {
        return interaction.reply({ content: 'This reply is not for the player named on this citation.', ephemeral: true });
      }
    }
    const message = interaction.fields.getTextInputValue('message').trim();
    if (!message || message.length > 1000) {
      return interaction.reply({ content: 'Enter a message from 1 to 1,000 characters.', ephemeral: true });
    }
    if (!interaction.deferred && !interaction.replied) {
      try {
        await interaction.deferReply({ ephemeral: true });
      } catch (error) {
        if (!['InteractionAlreadyReplied', 'InteractionAlreadyDeferred'].includes(error?.code)) throw error;
      }
    }
  if (officerReplyMatch) {
    try {
      const player = await interaction.client.users.fetch(ticket.user_id);
      await player.send({
        embeds: [makeEmbed(config.EMBED_COLORS.info, `✉️ Officer Reply • Ticket #${ticketId}`,
          `**Officer:** <@${ticket.issuer_id}>\n\n**Reply:**\n${message}`)],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      console.error(`Could not DM citation #${ticketId} player ${ticket.user_id} with officer reply:`, error.message);
      return interaction.editReply({ content: 'I could not DM the player. The player may need to allow direct messages from server members.' });
    }
    ctx.db.prepare(`
      INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
      VALUES (?, ?, 'officer_replied', ?, ?)
    `).run(ticketId, interaction.user.id, JSON.stringify({ message, player_id: ticket.user_id }), new Date().toISOString());
    return interaction.editReply({ content: 'Your reply was sent privately to the player.' });
  }
  try {
    const officer = await interaction.client.users.fetch(ticket.issuer_id);
    const player = await resolveTicketPlayer(interaction.client, ticket);
    const serverUrl = ticketServerUrl(ticket);
    const goToServerButton = serverUrl
      ? new ButtonBuilder().setLabel('Go to Server').setStyle(ButtonStyle.Link).setURL(serverUrl)
      : null;
    await officer.send({
      embeds: [makeEmbed(config.EMBED_COLORS.info, `✉️ Citation Question • Ticket #${ticketId}`,
        `**Player:** ${player.displayName}\n**Username:** ${player.username}\n**Player ID:** ${ticket.user_id}\n**Fine:** ${formatFine(ticket.fine_amount)}\n**Citation reason:** ${ticket.reason}\n\n**Message:**\n${message}`)],
      allowedMentions: { parse: [] },
      components: goToServerButton
        ? [new ActionRowBuilder().addComponents(goToServerButton)]
        : [],
    });
  } catch (error) {
    console.error(`Could not forward contact request for citation #${ticketId}:`, error.message);
    return interaction.editReply({ content: 'I could not DM the issuing officer. Please contact them through your server’s normal staff-contact process.' });
  }
  ctx.db.prepare(`
    INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
    VALUES (?, ?, 'contacted_officer', ?, ?)
  `).run(ticketId, interaction.user.id, JSON.stringify({ message }), new Date().toISOString());
  return interaction.editReply({ content: 'Your message was sent privately to the issuing officer.' });
}

function vehicleLookupModal() {
  const modal = new ModalBuilder()
    .setCustomId('gv:police:vehicle-lookup')
    .setTitle('Police • Vehicle Lookup');
  const plate = new TextInputBuilder()
    .setCustomId('plate')
    .setLabel('License plate')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(16);
  modal.addComponents(new ActionRowBuilder().addComponents(plate));
  return modal;
}

function vehicleRevocationModal(applicationId) {
  const modal = new ModalBuilder()
    .setCustomId(`gv:police:vehicle-revoke-submit:${applicationId}`)
    .setTitle('Revoke Vehicle Registration');
  const reason = new TextInputBuilder()
    .setCustomId('reason')
    .setLabel('Reason for revocation')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(500)
    .setPlaceholder('Explain why this registration is being revoked.');
  modal.addComponents(new ActionRowBuilder().addComponents(reason));
  return modal;
}

function plateDistance(left, right) {
  const rows = Array.from({ length: left.length + 1 }, (_, index) => [index]);
  rows[0] = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      rows[row][column] = Math.min(
        rows[row - 1][column] + 1,
        rows[row][column - 1] + 1,
        rows[row - 1][column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1),
      );
      if (row > 1 && column > 1
        && left[row - 1] === right[column - 2]
        && left[row - 2] === right[column - 1]) {
        rows[row][column] = Math.min(rows[row][column], rows[row - 2][column - 2] + 1);
      }
    }
  }
  return rows[left.length][right.length];
}

function findVehicleLookupMatches(db, normalized) {
  const exact = db.prepare(`
    SELECT id, applicant_id, roblox_username, make_model, plate, registration_state,
      vehicle_year, color, registration_code, status, expires_at
    FROM vehicle_applications
    WHERE plate_normalized = ? AND status = 'approved'
    ORDER BY reviewed_at DESC LIMIT 5
  `).all(normalized);
  if (exact.length) return { exact: true, rows: exact };

  const maxDistance = Math.min(2, Math.max(1, Math.floor(normalized.length * 0.2)));
  const candidates = db.prepare(`
    SELECT id, applicant_id, roblox_username, make_model, plate, plate_normalized,
      registration_state, vehicle_year, color, registration_code, status, expires_at
    FROM vehicle_applications
    WHERE status = 'approved'
    ORDER BY reviewed_at DESC LIMIT 5000
  `).all()
    .map((row) => ({ row, distance: plateDistance(normalized, row.plate_normalized) }))
    .filter(({ row, distance }) => Math.abs(normalized.length - row.plate_normalized.length) <= maxDistance
      && distance > 0 && distance <= maxDistance)
    .sort((left, right) => left.distance - right.distance
      || left.row.plate.localeCompare(right.row.plate))
    .slice(0, 5);
  return { exact: false, rows: candidates.map(({ row }) => row) };
}

async function handlePoliceButton(interaction, ctx, routedCustomId = interaction.customId) {
  if (getConfigValue(ctx.db, 'TICKET_SYSTEM_ENABLED') === false) {
    return interaction.reply({ content: 'The ticket system is currently disabled. Existing records are preserved.', ephemeral: true });
  }
  if (routedCustomId === 'gv:economy:tickets') return listPlayerTickets(interaction, ctx);
  if (routedCustomId === 'gv:police:tickets') return listPoliceTickets(interaction, ctx);
  const revokeMatch = routedCustomId.match(/^gv:police:vehicle-revoke:(\d+)$/);
  if (revokeMatch) {
    if (!await ensurePolice(interaction, ctx.db)) return;
    const applicationId = Number(revokeMatch[1]);
    const application = ctx.db.prepare("SELECT id FROM vehicle_applications WHERE id = ? AND status = 'approved'")
      .get(applicationId);
    if (!application) {
      return interaction.reply({ content: 'This registration is no longer active and cannot be revoked from this lookup.', ephemeral: true });
    }
    return interaction.showModal(vehicleRevocationModal(applicationId));
  }
  if (routedCustomId === 'gv:police:create_ticket') {
    if (!await ensurePolice(interaction, ctx.db)) return;
    return interaction.reply({
      content: 'Select the member receiving the citation. The fine and reason are entered privately in the next step.',
      components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder()
        .setCustomId('gv:police:create_ticket:select')
        .setPlaceholder('Select a member')
        .setMinValues(1)
        .setMaxValues(1))],
      ephemeral: true,
    });
  }
  if (routedCustomId === 'gv:police:vehicle') {
    if (!await ensurePolice(interaction, ctx.db)) return;
    return interaction.showModal(vehicleLookupModal());
  }
  if (routedCustomId === 'gv:police:license') {
    if (!await ensurePolice(interaction, ctx.db)) return;
    return interaction.reply({
      content: 'Select a member to privately verify their driver certifications.',
      components: [new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder().setCustomId('gv:police:license:select')
          .setPlaceholder('Select a member').setMinValues(1).setMaxValues(1),
      )],
      ephemeral: true,
    });
  }
  const publicPayMatch = routedCustomId.match(/^gv:ticket:public:pay:(\d+)$/);
  if (publicPayMatch) {
    const ticketId = Number(publicPayMatch[1]);
    const ticket = ctx.db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return interaction.reply({ content: 'This citation no longer exists.', ephemeral: true });
    if (ticket.user_id !== interaction.user.id) {
      return interaction.reply({ content: 'Only the player named on this citation can pay it.', ephemeral: true });
    }
    try {
      const result = payTicket(ctx.db, ticketId, interaction.user.id);
      if (!result.alreadyPaid) await refreshPublicTicketMessage(interaction.client, ctx.db, ticketId);
      return interaction.reply({
        content: result.alreadyPaid
          ? `Citation #${ticketId} is already paid.`
          : `Citation #${ticketId} paid from your wallet. Your new wallet balance is ${formatFine(result.walletAfter)}.`,
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  const contactMatch = routedCustomId.match(/^gv:ticket:contact:(\d+)$/);
  if (contactMatch) {
    const ticket = ctx.db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(Number(contactMatch[1]));
    if (!ticket) return interaction.reply({ content: 'This citation no longer exists.', ephemeral: true });
    if (ticket.user_id !== interaction.user.id) {
      return interaction.reply({ content: 'Only the player named on this citation can contact its officer.', ephemeral: true });
    }
    return interaction.showModal(contactOfficerModal(ticket.ticket_id));
  }
  const officerReplyMatch = routedCustomId.match(/^gv:ticket:officer_reply:(\d+):(\d+)$/);
  if (officerReplyMatch) {
    const ticketId = Number(officerReplyMatch[1]);
    const playerId = officerReplyMatch[2];
    const ticket = ctx.db.prepare('SELECT * FROM tickets WHERE ticket_id = ?').get(ticketId);
    if (!ticket) return interaction.reply({ content: 'This citation no longer exists.', ephemeral: true });
    if (ticket.issuer_id !== interaction.user.id) {
      return interaction.reply({ content: 'Only the issuing officer can reply to this citation.', ephemeral: true });
    }
    if (ticket.user_id !== playerId) {
      return interaction.reply({ content: 'This reply is not for the player named on this citation.', ephemeral: true });
    }
    return interaction.showModal(officerReplyModal(ticketId, playerId));
  }
  const match = routedCustomId.match(/^gv:ticket:pay:(\d+)$/);
  if (!match) return null;
  try {
    const result = payTicket(ctx.db, Number(match[1]), interaction.user.id);
    if (!result.alreadyPaid) await refreshPublicTicketMessage(interaction.client, ctx.db, result.ticket.ticket_id);
    return interaction.update({
      content: result.alreadyPaid
        ? `Ticket #${result.ticket.ticket_id} was already paid.`
        : `Ticket #${result.ticket.ticket_id} paid. Your wallet now has ${formatFine(result.walletAfter)}.`,
      embeds: [],
      components: [],
    });
  } catch (error) {
    return interaction.update({ content: error.message, embeds: [], components: [] });
  }
}

async function handlePoliceUserSelect(interaction, ctx) {
  if (!['gv:police:license:select', 'gv:police:create_ticket:select'].includes(interaction.customId)) return null;
  if (!await ensurePolice(interaction, ctx.db)) return;
  const member = interaction.users.first();
  if (!member) return interaction.reply({ content: 'Select a member to continue.', ephemeral: true });
  if (interaction.customId === 'gv:police:create_ticket:select') {
    return interaction.showModal(citationModal(member.id));
  }
  const { certificationEmbed } = require('./applications');
  return interaction.reply({
    content: `Private certification lookup for <@${member.id}>.`,
    embeds: [certificationEmbed(ctx.db, interaction.guildId, member.id)],
    ephemeral: true,
  });
}

async function handlePoliceModal(interaction, ctx) {
  const revokeMatch = interaction.customId.match(/^gv:police:revoke_submit:(\d+)$/);
  if (revokeMatch) {
    if (!await ensurePolice(interaction, ctx.db)) return;
    const ticketId = Number(revokeMatch[1]);
    const ticket = ctx.db.prepare('SELECT * FROM tickets WHERE ticket_id = ? AND guild_id = ? AND status = ?')
      .get(ticketId, interaction.guildId, 'open');
    if (!ticket) return interaction.reply({ content: 'That citation is no longer open.', ephemeral: true });
    const reason = interaction.fields.getTextInputValue('reason').trim();
    if (!reason || reason.length > 500) {
      return interaction.reply({ content: 'Enter a revocation reason from 1 to 500 characters.', ephemeral: true });
    }
    let revoked;
    try {
      revoked = voidTicket(ctx.db, ticketId, interaction.user.id, reason);
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
    if (!revoked) return interaction.reply({ content: 'That citation is no longer open.', ephemeral: true });
    await refreshPublicTicketMessage(interaction.client, ctx.db, ticketId);
    let notified = true;
    try {
      const user = await interaction.client.users.fetch(ticket.user_id);
      await user.send({
        content: `Citation #${ticketId} has been revoked by <@${interaction.user.id}>.\n**Reason:** ${reason}`,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      notified = false;
      console.error(`Could not notify recipient of revoked citation #${ticketId}:`, error.message);
    }
    return interaction.reply({
      content: `Citation #${ticketId} was revoked; no fine was charged.${notified ? ' The player was notified by DM.' : ' I could not DM the player.'}`,
      ephemeral: true,
    });
  }
  const notifyMatch = interaction.customId.match(/^gv:police:notify_submit:(\d+)$/);
  if (notifyMatch) {
    if (!await ensurePolice(interaction, ctx.db)) return;
    const ticket = ctx.db.prepare('SELECT * FROM tickets WHERE ticket_id = ? AND guild_id = ? AND status = ?')
      .get(Number(notifyMatch[1]), interaction.guildId, 'open');
    if (!ticket) return interaction.reply({ content: 'That citation is no longer open.', ephemeral: true });
    const message = interaction.fields.getTextInputValue('message').trim();
    if (!message) return interaction.reply({ content: 'Enter a notification message.', ephemeral: true });
    try {
      const user = await interaction.client.users.fetch(ticket.user_id);
      await user.send({
        content: `Private notice about Citation #${ticket.ticket_id}:\n\n${message}`,
        allowedMentions: { parse: [] },
      });
      ctx.db.prepare(`
        INSERT INTO ticket_events (ticket_id, actor_id, action, details_json, created_at)
        VALUES (?, ?, 'notified_user', ?, ?)
      `).run(ticket.ticket_id, interaction.user.id, JSON.stringify({ message }), new Date().toISOString());
      return interaction.reply({ content: `A private notification was sent to <@${ticket.user_id}>.`, ephemeral: true });
    } catch (error) {
      console.error(`Could not DM ticket recipient ${ticket.user_id}:`, error.message);
      return interaction.reply({ content: 'I could not DM that player. Confirm their privacy settings and try again.', ephemeral: true });
    }
  }
  const citationMatch = interaction.customId.match(/^gv:police:create_ticket:(\d{17,20})$/);
  if (citationMatch) {
    if (!await ensurePolice(interaction, ctx.db)) return;
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ ephemeral: true });
    }
    const fineAmount = Number(interaction.fields.getTextInputValue('fine').trim());
    const reason = interaction.fields.getTextInputValue('reason').trim();
    if (!Number.isSafeInteger(fineAmount) || fineAmount < 1 || fineAmount > 1_000_000_000) {
      return interaction.editReply({ content: 'Enter a whole-dollar fine from 1 to 1,000,000,000.' });
    }
    const result = await issueAndPublishTicket(interaction, ctx, {
      userId: citationMatch[1],
      reason,
      fineAmount,
    });
    if (result.error) return interaction.editReply({ content: result.error });
    return interaction.editReply({
      content: `Citation **#${result.ticket.ticket_id}** was posted in <#${result.message.channelId}> for <@${result.ticket.user_id}>. ${result.dmSent ? 'The player was notified by DM.' : 'The public ticket is live, but I could not DM the player.'}\n${result.message.url}`,
    });
  }
  const revocationMatch = interaction.customId.match(/^gv:police:vehicle-revoke-submit:(\d+)$/);
  if (interaction.customId !== 'gv:police:vehicle-lookup' && !revocationMatch) return null;
  if (!await ensurePolice(interaction, ctx.db)) return;
  if (revocationMatch) {
    const reason = interaction.fields.getTextInputValue('reason').trim();
    if (!reason) return interaction.reply({ content: 'A revocation reason is required.', ephemeral: true });
    const { notifyApplicant, registrationCode, revokeApprovedVehicle, updateReviewMessage, decisionEmbed } = require('./vehicles');
    const application = revokeApprovedVehicle(ctx.db, Number(revocationMatch[1]), interaction.user.id, reason);
    if (!application) {
      return interaction.reply({ content: 'This registration is no longer active and was not changed.', ephemeral: true });
    }
    const embed = decisionEmbed(application, false);
    const reviewUpdated = await updateReviewMessage(interaction.client, application, embed);
    const notification = await notifyApplicant(interaction.client, ctx.db, application, embed, false);
    return interaction.reply({
      content: `Registration ${registrationCode(application.id)} was revoked. ${
        notification === 'dm' ? 'The applicant was notified by DM.'
          : notification === 'channel' ? 'The applicant was notified in the registration channel because DMs are unavailable.'
            : 'The applicant could not be notified; please contact them directly.'
      }${reviewUpdated ? '' : ' The original review message could not be refreshed.'}`,
      ephemeral: true,
    });
  }
  const plate = interaction.fields.getTextInputValue('plate').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!/^[A-Z0-9][A-Z0-9 -]{0,15}$/.test(plate)) {
    return interaction.reply({ content: 'Enter a plate with 1–16 letters, numbers, spaces, or hyphens.', ephemeral: true });
  }
  const { processVehicleExpirations, registrationCode } = require('./vehicles');
  processVehicleExpirations(ctx.db);
  const normalized = plate.replace(/[^A-Z0-9]/g, '');
  const { exact, rows } = findVehicleLookupMatches(ctx.db, normalized);
  const description = rows.length
    ? rows.map((row) => [
      `**${exact ? 'Exact match' : 'Possible match'}:** ${row.registration_code || registrationCode(row.id)} • ${row.status.toUpperCase()}`,
      `**Owner:** <@${row.applicant_id}> • Roblox: ${row.roblox_username}`,
      `**Vehicle:** ${row.vehicle_year || 'Year not recorded'} ${row.color} ${row.make_model}`,
      `**Plate:** ${row.plate} • ${row.registration_state}`,
      row.expires_at ? `**Expires:** <t:${Math.floor(new Date(row.expires_at).getTime() / 1000)}:D>` : '**Expires:** Never',
    ].join('\n')).join('\n\n')
    : `No active registration matched **${plate}**. Check the plate and try again.`;
  const components = rows.map((row) => new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`gv:police:vehicle-revoke:${row.id}`)
      .setLabel(`Revoke ${row.registration_code || registrationCode(row.id)}`)
      .setStyle(ButtonStyle.Danger),
  ));
  return interaction.reply({
    embeds: [makeEmbed(config.EMBED_COLORS.info, `🔎 Vehicle Check • ${plate}`, description.slice(0, 4000))],
    ...(components.length ? { components } : {}),
    ephemeral: true,
  });
}

async function handleTicketCommandRouter(interaction, ctx) {
  if (interaction.commandName === 'police-dashboard') return handlePoliceDashboardCommand(interaction, ctx);
  if (interaction.commandName === 'ticket') return handleTicketCommand(interaction, ctx);
  return null;
}

module.exports = {
  deleteTicket,
  deleteTicketRecord,
  ensurePolice,
  openPoliceDashboard: handlePoliceDashboardCommand,
  handlePoliceButton,
  handlePoliceModal,
  handlePoliceSelect,
  handlePoliceUserSelect,
  handleTicketModal,
  handleTicketCommandRouter,
  issueTicket,
  payTicket,
  processTicketDeadlines,
  processTicketRetention,
  policeDashboardPayload,
  refreshPublicTicketMessage,
  refreshTicketMessages,
  ticketPublicPayload,
  voidTicket,
};
