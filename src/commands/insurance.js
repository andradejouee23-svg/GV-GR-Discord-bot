const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  ModalBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const {
  getConfigValue,
  getRoleIds,
  makeEmbed,
  setConfigValue,
  validId,
} = require('../utils/discord');

const insuranceItemId = '00000000-0000-4000-8000-000000000003';
const membershipPeriodMs = 48 * 60 * 60 * 1000;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
let billingTaskRunning = false;

function getMembership(db, guildId, userId) {
  return db.prepare(`
    SELECT * FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?
  `).get(guildId, userId) ?? null;
}

function hasActiveInsurance(db, guildId, userId, now = new Date()) {
  const membership = getMembership(db, guildId, userId);
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  return Boolean(membership?.status === 'active' && Date.parse(membership.paid_until) > nowMs);
}

function noticeChannelId(db) {
  const saved = getConfigValue(db, 'INSURANCE_NOTIFICATION_CHANNEL_ID');
  const configured = saved ?? config.INSURANCE_NOTIFICATION_CHANNEL_ID
    ?? getConfigValue(db, 'VEHICLE_REGISTRATION_CHANNEL_ID')
    ?? config.VEHICLE_REGISTRATION_CHANNEL_ID;
  return validId(configured) ? configured : null;
}

function reviewChannelId(db) {
  const saved = getConfigValue(db, 'VEHICLE_REVIEW_CHANNEL_ID');
  const configured = saved ?? config.VEHICLE_REVIEW_CHANNEL_ID;
  return validId(configured) ? configured : null;
}

function insuranceNoticeEmbed(db, { memberId, amount, paidUntil, status }) {
  const { renderPanelEmbed } = require('./panelEditor');
  const expires = `<t:${Math.floor(Date.parse(paidUntil) / 1000)}:F>`;
  const embed = renderPanelEmbed(db, 'insurance_notice', {
    member: `<@${memberId}>`,
    member_id: memberId,
    amount: `${Number(amount).toLocaleString('en-US')} Dollars`,
    paid_until: expires,
    status,
  });
  return embed ?? makeEmbed(config.EMBED_COLORS.active, 'Vehicle Insurance Membership',
    `Member: <@${memberId}>\nAmount: ${Number(amount).toLocaleString('en-US')} Dollars\nPaid through: ${expires}`);
}

function insuranceNoticePayload(db, membership, status, includeActions = false) {
  const embed = insuranceNoticeEmbed(db, {
    memberId: membership.user_id,
    amount: membership.fee,
    paidUntil: membership.paid_until,
    status,
  });
  const container = new ContainerBuilder().setAccentColor(embed.data.color ?? config.EMBED_COLORS.active);
  if (embed.data.title) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${embed.data.title}`));
  }
  if (embed.data.description) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(embed.data.description.slice(0, 4000)));
  }
  for (const field of embed.data.fields ?? []) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${field.name}**\n${field.value}`.slice(0, 4000)));
  }
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gv:vehicle:mine').setLabel('My Vehicle Status')
      .setEmoji('🚘').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`gv:economy:shop:buy:${insuranceItemId}`).setLabel('Buy Again')
      .setEmoji('🛒').setStyle(ButtonStyle.Primary),
  ));
  if (includeActions) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('Choose Pay to renew now, or Request Extension for private staff review.'));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('gv:insurance:pay').setLabel(`Pay ${membership.fee.toLocaleString('en-US')} Dollars`).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('gv:insurance:extension').setLabel('Request Extension').setStyle(ButtonStyle.Secondary),
    ));
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { users: [membership.user_id], parse: [] },
  };
}

async function notifyInsuranceMember(client, userId, content) {
  if (!client.users?.fetch) return;
  try {
    const user = await client.users.fetch(userId);
    await user.send({ content, allowedMentions: { parse: [] } });
  } catch (error) {
    console.error(`Could not DM insurance update to ${userId}:`, error.message);
  }
}

async function postInsurancePurchaseNotice(interaction, ctx) {
  const membership = getMembership(ctx.db, interaction.guildId, interaction.user.id);
  if (!membership) throw new Error('The active membership record could not be found.');
  const channelId = noticeChannelId(ctx.db);
  if (!channelId) return { posted: false, reason: 'not-configured' };
  const channel = await interaction.client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !channel.send) return { posted: false, reason: 'unavailable' };
  await channel.send(insuranceNoticePayload(ctx.db, membership, 'ACTIVE'));
  await notifyInsuranceMember(interaction.client, interaction.user.id,
    `Your GV GR vehicle insurance membership is active for 48 hours. It costs ${membership.fee.toLocaleString('en-US')} Dollars every 48 hours until cancelled. Use \`/vehicle mine\` to check or cancel it.`);
  return { posted: true };
}

function driverLicenseModal() {
  return new ModalBuilder()
    .setCustomId('gv:insurance:driver_license:submit')
    .setTitle('Driver License Verification')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('expiration')
        .setLabel('License expiration date (YYYY-MM-DD)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('2027-12-31')
        .setRequired(true)
        .setMaxLength(10),
    ));
}

function requestReviewPayload(request, memberId) {
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.warning, '🪪 Driver License Verification',
      `Member: <@${memberId}>\nLicense expires: <t:${Math.floor(Date.parse(request.license_expires_at) / 1000)}:D>\n\nStaff: verify the license privately with the member before approving. The bot stores only the expiration date and review decision; do not upload or enter license numbers or images here.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:insurance:driver_license:approve:${request.request_id}`)
        .setLabel('Approve').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:insurance:driver_license:decline:${request.request_id}`)
        .setLabel('Decline').setStyle(ButtonStyle.Danger),
    )],
    allowedMentions: { users: [memberId] },
  };
}

async function submitDriverLicenseRequest(interaction, ctx) {
  const rawDate = interaction.fields.getTextInputValue('expiration').trim();
  const parsedDate = datePattern.test(rawDate) ? Date.parse(`${rawDate}T00:00:00.000Z`) : Number.NaN;
  if (!Number.isFinite(parsedDate) || new Date(parsedDate).toISOString().slice(0, 10) !== rawDate) {
    return interaction.editReply({ content: 'Enter a real expiration date in YYYY-MM-DD format.' });
  }
  const expiresAt = `${rawDate}T23:59:59.999Z`;
  if (Date.parse(expiresAt) <= Date.now()) {
    return interaction.editReply({ content: 'The license must still be valid. Check the expiration date and try again.' });
  }
  if (!hasActiveInsurance(ctx.db, interaction.guildId, interaction.user.id)) {
    return interaction.editReply({ content: 'An active 48-hour vehicle insurance membership is required before requesting driver certification. Purchase it in `/economy shop`.' });
  }
  const roleIds = getRoleIds(ctx.db, 'driver_license');
  if (!roleIds.length) {
    return interaction.editReply({ content: 'Driver certification is not configured yet. Ask management to set the Driver License role with `/staffconfig role`.' });
  }
  const channelId = reviewChannelId(ctx.db);
  if (!channelId) {
    return interaction.editReply({ content: 'The private vehicle review channel is not configured. Please contact management.' });
  }
  const existing = ctx.db.prepare(`
    SELECT request_id, status, license_expires_at FROM driver_license_requests
    WHERE guild_id = ? AND user_id = ? AND status IN ('pending', 'active')
    ORDER BY request_id DESC LIMIT 1
  `).get(interaction.guildId, interaction.user.id);
  if (existing?.status === 'pending') {
    return interaction.editReply({ content: 'You already have a driver-license review request waiting for staff.' });
  }
  if (existing?.status === 'active') {
    if (Date.parse(existing.license_expires_at) > Date.now()) {
      return interaction.editReply({ content: 'Your driver certification is already active. Use `/applications status` to check it.' });
    }
    ctx.db.prepare("UPDATE driver_license_requests SET status = 'expired' WHERE request_id = ?").run(existing.request_id);
  }
  const createdAt = new Date().toISOString();
  const inserted = ctx.db.prepare(`
    INSERT INTO driver_license_requests
      (guild_id, user_id, license_expires_at, status, submitted_at)
    VALUES (?, ?, ?, 'pending', ?)
  `).run(interaction.guildId, interaction.user.id, expiresAt, createdAt);
  const request = ctx.db.prepare('SELECT * FROM driver_license_requests WHERE request_id = ?').get(inserted.lastInsertRowid);
  try {
    const channel = await interaction.client.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.send) throw new Error('The configured review channel is unavailable.');
    const message = await channel.send(requestReviewPayload(request, interaction.user.id));
    ctx.db.prepare(`
      UPDATE driver_license_requests SET review_channel_id = ?, review_message_id = ? WHERE request_id = ?
    `).run(channel.id, message.id, request.request_id);
    return interaction.editReply({ content: 'Your request was sent to the private review team. Show your valid license to staff privately; the bot does not collect or store a license number or image.' });
  } catch (error) {
    ctx.db.prepare("UPDATE driver_license_requests SET status = 'declined' WHERE request_id = ?").run(request.request_id);
    console.error('Could not send driver-license verification request:', error.message);
    return interaction.editReply({ content: 'I could not contact the private review channel. No request was submitted; please try again later.' });
  }
}

async function handleDriverLicenseDecision(interaction, ctx, action, requestId) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const request = ctx.db.prepare(`
    SELECT * FROM driver_license_requests
    WHERE request_id = ? AND guild_id = ? AND status = 'pending'
  `).get(requestId, interaction.guildId);
  if (!request) return interaction.reply({ content: 'This driver-license request was already reviewed or is unavailable.', ephemeral: true });
  if (action === 'approve') {
    if (Date.parse(request.license_expires_at) <= Date.now()) {
      ctx.db.prepare("UPDATE driver_license_requests SET status = 'expired' WHERE request_id = ?").run(requestId);
      return interaction.update({ content: 'The submitted license date has passed; the request was marked expired.', embeds: [], components: [] });
    }
    if (!hasActiveInsurance(ctx.db, interaction.guildId, request.user_id)) {
      return interaction.reply({ content: 'The member no longer has active insurance. They must renew before certification can be approved.', ephemeral: true });
    }
    const roleIds = getRoleIds(ctx.db, 'driver_license');
    if (!roleIds.length) return interaction.reply({ content: 'No Driver License role is configured. Set it with `/staffconfig role` first.', ephemeral: true });
    const member = await interaction.guild.members.fetch(request.user_id);
    await member.roles.add(roleIds, 'Driver license verified by GV GR staff');
  }
  ctx.db.prepare(`
    UPDATE driver_license_requests
    SET status = ?, reviewed_at = ?, reviewed_by = ?
    WHERE request_id = ? AND status = 'pending'
  `).run(action === 'approve' ? 'active' : 'declined', new Date().toISOString(), interaction.user.id, requestId);
  return interaction.update({
    content: `${action === 'approve' ? '✅ Driver certification approved' : '❌ Driver certification declined'} for <@${request.user_id}> by <@${interaction.user.id}>.`,
    embeds: [],
    components: [],
    allowedMentions: { users: [request.user_id] },
  });
}

function chargeMembershipCycle(db, membership, nowIso) {
  const economy = require('./economy');
  return db.transaction(() => {
    const current = getMembership(db, membership.guild_id, membership.user_id);
    if (!current || current.status !== 'active' || current.next_charge_at !== membership.next_charge_at) {
      return { changed: false };
    }
    const account = economy.ensureEconomyAccount(db, current.user_id, nowIso);
    if (account.wallet_balance + account.bank_balance < current.fee) {
      db.prepare(`
        UPDATE vehicle_insurance_memberships SET status = 'past_due',
          due_notice_message_id = NULL, due_notice_sent_at = NULL, updated_at = ?
        WHERE guild_id = ? AND user_id = ? AND next_charge_at = ?
      `).run(nowIso, current.guild_id, current.user_id, current.next_charge_at);
      return { changed: true, paid: false, membership: { ...current, status: 'past_due' } };
    }
    const walletSpent = Math.min(account.wallet_balance, current.fee);
    const bankSpent = current.fee - walletSpent;
    const walletAfter = account.wallet_balance - walletSpent;
    const bankAfter = account.bank_balance - bankSpent;
    const totalSpent = account.total_spent + current.fee;
    if (!Number.isSafeInteger(totalSpent)) throw new Error('Insurance renewal exceeds the safe lifetime spending limit.');
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ?, total_spent = ? WHERE user_id = ?')
      .run(walletAfter, bankAfter, totalSpent, current.user_id);
    economy.recordEconomyTransaction(db, {
      userId: current.user_id,
      type: 'insurance_renewal',
      amount: current.fee,
      walletAfter,
      bankAfter,
      description: '48-hour vehicle insurance renewal',
      metadata: { guildId: current.guild_id, cycleAt: current.next_charge_at },
      idempotencyKey: `insurance-renewal:${current.guild_id}:${current.user_id}:${current.next_charge_at}`,
      now: nowIso,
    });
    const nextChargeAt = new Date(Date.parse(current.next_charge_at) + membershipPeriodMs).toISOString();
    db.prepare(`
      UPDATE vehicle_insurance_memberships SET status = 'active',
        paid_until = ?, next_charge_at = ?, extension_requested = 0,
        due_notice_message_id = NULL, due_notice_sent_at = NULL, updated_at = ?
      WHERE guild_id = ? AND user_id = ? AND next_charge_at = ?
    `).run(nextChargeAt, nextChargeAt, nowIso, current.guild_id, current.user_id, current.next_charge_at);
    return { changed: true, paid: true, membership: { ...current, paid_until: nextChargeAt } };
  })();
}

async function sendMembershipNotice(client, db, membership, status, includeActions = false) {
  const channelId = noticeChannelId(db);
  if (!channelId) throw new Error('Insurance notification channel is not configured.');
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !channel.send) throw new Error('Insurance notification channel is unavailable.');
  return channel.send(insuranceNoticePayload(db, membership, status, includeActions));
}

async function closeDueNotice(client, db, membership, status) {
  if (!membership?.due_notice_message_id) return;
  const channelId = noticeChannelId(db);
  if (!channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    const message = channel?.messages?.fetch
      ? await channel.messages.fetch(membership.due_notice_message_id)
      : null;
    if (message) {
      await message.edit(insuranceNoticePayload(db, membership, status));
    }
  } catch (error) {
    console.error(`Could not update the previous insurance notice for ${membership.user_id}:`, error.message);
  }
}

async function processInsuranceBilling(client, db, now = new Date()) {
  if (billingTaskRunning) return { charged: 0, overdue: 0 };
  billingTaskRunning = true;
  try {
    const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
    const due = db.prepare(`
      SELECT * FROM vehicle_insurance_memberships
      WHERE status = 'active' AND next_charge_at <= ?
      ORDER BY next_charge_at LIMIT 100
    `).all(nowIso);
    let charged = 0;
    let overdue = 0;
    for (const membership of due) {
      let result;
      try {
        result = chargeMembershipCycle(db, membership, nowIso);
      } catch (error) {
        console.error(`Could not renew insurance for ${membership.user_id}:`, error.message);
        continue;
      }
      if (!result.changed) continue;
      if (result.paid) {
        charged += 1;
        try {
          await sendMembershipNotice(client, db, result.membership, 'RENEWED');
        } catch (error) {
          console.error(`Insurance renewal for ${membership.user_id} succeeded, but its notice failed:`, error.message);
        }
        await notifyInsuranceMember(client, membership.user_id,
          `Your GV GR vehicle insurance renewal of ${membership.fee.toLocaleString('en-US')} Dollars succeeded. Coverage is paid through <t:${Math.floor(Date.parse(result.membership.paid_until) / 1000)}:F>.`);
      } else {
        overdue += 1;
      }
    }
    const notices = db.prepare(`
      SELECT * FROM vehicle_insurance_memberships
      WHERE status = 'past_due' AND due_notice_sent_at IS NULL
      ORDER BY next_charge_at LIMIT 100
    `).all();
    for (const membership of notices) {
      try {
        const message = await sendMembershipNotice(client, db, membership, 'PAYMENT DUE', true);
        db.prepare(`
          UPDATE vehicle_insurance_memberships
          SET due_notice_message_id = ?, due_notice_sent_at = ?, updated_at = ?
          WHERE guild_id = ? AND user_id = ? AND status = 'past_due' AND due_notice_sent_at IS NULL
        `).run(message.id, nowIso, nowIso, membership.guild_id, membership.user_id);
        await notifyInsuranceMember(client, membership.user_id,
          'Your GV GR vehicle insurance renewal could not be collected. The membership is past due. Use the Pay or Request Extension buttons in the public insurance notice.');
      } catch (error) {
        console.error(`Could not send insurance payment notice for ${membership.user_id}:`, error.message);
      }
    }
    return { charged, overdue };
  } finally {
    billingTaskRunning = false;
  }
}

async function payInsuranceMembership(interaction, ctx) {
  const nowIso = new Date().toISOString();
  const result = ctx.db.transaction(() => {
    const membership = getMembership(ctx.db, interaction.guildId, interaction.user.id);
    if (!membership || membership.status !== 'past_due') return { paid: false, reason: 'inactive' };
    const economy = require('./economy');
    const account = economy.ensureEconomyAccount(ctx.db, interaction.user.id, nowIso);
    if (account.wallet_balance + account.bank_balance < membership.fee) return { paid: false, reason: 'funds' };
    const walletSpent = Math.min(account.wallet_balance, membership.fee);
    const bankSpent = membership.fee - walletSpent;
    const walletAfter = account.wallet_balance - walletSpent;
    const bankAfter = account.bank_balance - bankSpent;
    const totalSpent = account.total_spent + membership.fee;
    if (!Number.isSafeInteger(totalSpent)) throw new Error('Insurance payment exceeds the safe lifetime spending limit.');
    ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ?, total_spent = ? WHERE user_id = ?')
      .run(walletAfter, bankAfter, totalSpent, interaction.user.id);
    economy.recordEconomyTransaction(ctx.db, {
      userId: interaction.user.id,
      type: 'insurance_renewal',
      amount: membership.fee,
      walletAfter,
      bankAfter,
      description: '48-hour vehicle insurance payment',
      metadata: { guildId: interaction.guildId, cycleAt: membership.next_charge_at },
      idempotencyKey: `insurance-pay:${interaction.guildId}:${interaction.user.id}:${membership.next_charge_at}`,
      now: nowIso,
    });
    const nextChargeAt = new Date(Date.parse(nowIso) + membershipPeriodMs).toISOString();
    ctx.db.prepare(`
      UPDATE vehicle_insurance_memberships SET status = 'active',
        paid_until = ?, next_charge_at = ?, extension_requested = 0,
        due_notice_message_id = NULL, due_notice_sent_at = NULL, updated_at = ?
      WHERE guild_id = ? AND user_id = ? AND status = 'past_due'
    `).run(nextChargeAt, nextChargeAt, nowIso, interaction.guildId, interaction.user.id);
    return { paid: true, membership: { ...membership, paid_until: nextChargeAt, next_charge_at: nextChargeAt } };
  })();
  if (!result.paid) {
    const text = result.reason === 'funds'
      ? 'You do not have enough wallet and bank funds to renew. No balance was changed.'
      : 'There is no overdue membership payment to collect.';
    return interaction.reply({ content: text, ephemeral: true });
  }
  await interaction.reply({ content: `Insurance renewed for 48 hours for **${result.membership.fee.toLocaleString('en-US')} Dollars**.`, ephemeral: true });
  await closeDueNotice(interaction.client, ctx.db, result.membership, 'RENEWED');
  try {
    await sendMembershipNotice(interaction.client, ctx.db, result.membership, 'RENEWED');
  } catch (error) {
    console.error('Insurance payment succeeded, but its public notice failed:', error.message);
  }
  await notifyInsuranceMember(interaction.client, interaction.user.id,
    `Your GV GR vehicle insurance payment succeeded. Coverage is paid through <t:${Math.floor(Date.parse(result.membership.paid_until) / 1000)}:F>.`);
}

async function requestInsuranceExtension(interaction, ctx) {
  const membership = getMembership(ctx.db, interaction.guildId, interaction.user.id);
  if (!membership || membership.status !== 'past_due') {
    return interaction.reply({ content: 'There is no overdue membership to request an extension for.', ephemeral: true });
  }
  if (membership.extension_requested) {
    return interaction.reply({ content: 'An extension has already been requested for this billing cycle.', ephemeral: true });
  }
  const channelId = reviewChannelId(ctx.db);
  if (!channelId) return interaction.reply({ content: 'The private vehicle review channel is not configured.', ephemeral: true });
  const nowIso = new Date().toISOString();
  const created = ctx.db.transaction(() => {
    const result = ctx.db.prepare(`
      UPDATE vehicle_insurance_memberships SET extension_requested = 1, updated_at = ?
      WHERE guild_id = ? AND user_id = ? AND status = 'past_due'
        AND extension_requested = 0 AND next_charge_at = ?
    `).run(nowIso, interaction.guildId, interaction.user.id, membership.next_charge_at);
    if (!result.changes) return null;
    return ctx.db.prepare(`
      INSERT INTO vehicle_insurance_extension_requests
        (guild_id, user_id, billing_cycle_at, status, requested_at)
      VALUES (?, ?, ?, 'pending', ?)
    `).run(interaction.guildId, interaction.user.id, membership.next_charge_at, nowIso).lastInsertRowid;
  })();
  if (!created) return interaction.reply({ content: 'An extension request was already started for this billing cycle.', ephemeral: true });
  const request = ctx.db.prepare('SELECT * FROM vehicle_insurance_extension_requests WHERE request_id = ?').get(created);
  try {
    const channel = await interaction.client.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.send) throw new Error('The review channel is unavailable.');
    const message = await channel.send({
      embeds: [makeEmbed(config.EMBED_COLORS.warning, '🧾 Insurance Extension Request',
        `Member: <@${interaction.user.id}>\nFee due: ${membership.fee.toLocaleString('en-US')} Dollars\nRequested: <t:${Math.floor(Date.parse(nowIso) / 1000)}:F>\n\nApprove grants one 48-hour extension. This request is limited to once per billing cycle.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:insurance:extension:approve:${request.request_id}`).setLabel('Approve 48 Hours').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`gv:insurance:extension:decline:${request.request_id}`).setLabel('Decline').setStyle(ButtonStyle.Danger),
      )],
      allowedMentions: { users: [interaction.user.id] },
    });
    ctx.db.prepare(`
      UPDATE vehicle_insurance_extension_requests SET review_channel_id = ?, review_message_id = ? WHERE request_id = ?
    `).run(channel.id, message.id, request.request_id);
    return interaction.reply({ content: 'Your extension request was sent to the private review team. You can still pay the overdue fee while it is reviewed.', ephemeral: true });
  } catch (error) {
    ctx.db.prepare("UPDATE vehicle_insurance_extension_requests SET status = 'stale' WHERE request_id = ?").run(request.request_id);
    ctx.db.prepare(`
      UPDATE vehicle_insurance_memberships SET extension_requested = 0
      WHERE guild_id = ? AND user_id = ? AND next_charge_at = ?
    `).run(interaction.guildId, interaction.user.id, membership.next_charge_at);
    console.error('Could not send insurance extension request:', error.message);
    return interaction.reply({ content: 'I could not contact the review team. No extension request was submitted; try again later.' , ephemeral: true });
  }
}

async function handleExtensionDecision(interaction, ctx, action, requestId) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const request = ctx.db.prepare(`
    SELECT * FROM vehicle_insurance_extension_requests
    WHERE request_id = ? AND guild_id = ? AND status = 'pending'
  `).get(requestId, interaction.guildId);
  if (!request) return interaction.reply({ content: 'This extension request was already reviewed or is unavailable.', ephemeral: true });
  const nowIso = new Date().toISOString();
  const membership = getMembership(ctx.db, request.guild_id, request.user_id);
  if (!membership || membership.status !== 'past_due' || membership.next_charge_at !== request.billing_cycle_at) {
    ctx.db.prepare("UPDATE vehicle_insurance_extension_requests SET status = 'stale', reviewed_at = ?, reviewed_by = ? WHERE request_id = ?")
      .run(nowIso, interaction.user.id, requestId);
    return interaction.update({ content: 'This request is stale because the membership was renewed or changed.', embeds: [], components: [] });
  }
  if (action === 'approve') {
    const nextChargeAt = new Date(Date.now() + membershipPeriodMs).toISOString();
    ctx.db.prepare(`
      UPDATE vehicle_insurance_memberships SET status = 'active',
        paid_until = ?, next_charge_at = ?, due_notice_message_id = NULL,
        due_notice_sent_at = NULL, updated_at = ?
      WHERE guild_id = ? AND user_id = ? AND status = 'past_due'
    `).run(nextChargeAt, nextChargeAt, nowIso, request.guild_id, request.user_id);
  }
  ctx.db.prepare(`
    UPDATE vehicle_insurance_extension_requests
    SET status = ?, reviewed_at = ?, reviewed_by = ?
    WHERE request_id = ? AND status = 'pending'
  `).run(action === 'approve' ? 'approved' : 'declined', nowIso, interaction.user.id, requestId);
  const response = await interaction.update({
    content: `${action === 'approve' ? '✅ One 48-hour extension approved' : '❌ Extension declined'} for <@${request.user_id}> by <@${interaction.user.id}>.`,
    embeds: [],
    components: [],
    allowedMentions: { users: [request.user_id] },
  });
  if (action === 'approve') await closeDueNotice(interaction.client, ctx.db, membership, 'EXTENDED');
  if (action === 'approve') {
    await notifyInsuranceMember(interaction.client, request.user_id,
      'GV GR staff approved your one-time 48-hour vehicle insurance extension.');
  } else {
    await notifyInsuranceMember(interaction.client, request.user_id,
      'GV GR staff declined your vehicle insurance extension request. You can still renew using the Pay button.');
  }
  return response;
}

async function handleInsuranceCommand(interaction, ctx) {
  if (interaction.commandName !== 'insurance') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const amount = interaction.options.getInteger('amount', true);
  const item = ctx.db.prepare('SELECT id FROM economy_shop_items WHERE id = ? AND deleted = 0').get(insuranceItemId);
  if (!item) return interaction.reply({ content: 'The seeded insurance membership shop item is missing. Restore it before changing the renewal fee.', ephemeral: true });
  const nowIso = new Date().toISOString();
  ctx.db.prepare('UPDATE economy_shop_items SET price = ?, description = ?, updated_at = ? WHERE id = ?')
    .run(amount,
      `Starts a vehicle insurance membership for ${amount.toLocaleString('en-US')} Dollars. Renews every 48 hours for the same amount until cancelled; one 48-hour extension may be requested after a missed renewal.`,
      nowIso, insuranceItemId);
  ctx.db.prepare(`
    UPDATE vehicle_insurance_memberships SET fee = ?, updated_at = ? WHERE status IN ('active', 'past_due')
  `).run(amount, nowIso);
  return interaction.reply({ content: `Vehicle insurance now costs **${amount.toLocaleString('en-US')} Dollars** initially and every 48 hours. Existing memberships use the new fee at their next payment.`, ephemeral: true });
}

async function handleInsuranceButton(interaction, ctx) {
  if (interaction.customId === 'gv:insurance:cancel') {
    const membership = getMembership(ctx.db, interaction.guildId, interaction.user.id);
    const nowIso = new Date().toISOString();
    const result = ctx.db.prepare(`
      UPDATE vehicle_insurance_memberships
      SET status = 'cancelled', cancelled_at = ?, updated_at = ?
      WHERE guild_id = ? AND user_id = ? AND status IN ('active', 'past_due')
    `).run(nowIso, nowIso, interaction.guildId, interaction.user.id);
    if (!result.changes) return interaction.reply({ content: 'You do not have an active insurance membership to cancel.', ephemeral: true });
    const response = await interaction.update(require('./vehicles').myVehiclesPayload(ctx.db, interaction.user.id));
    await closeDueNotice(interaction.client, ctx.db, membership, 'CANCELLED');
    return response;
  }
  if (interaction.customId === 'gv:insurance:pay') return payInsuranceMembership(interaction, ctx);
  if (interaction.customId === 'gv:insurance:extension') return requestInsuranceExtension(interaction, ctx);
  const licenseDecision = interaction.customId.match(/^gv:insurance:driver_license:(approve|decline):(\d+)$/);
  if (licenseDecision) return handleDriverLicenseDecision(interaction, ctx, licenseDecision[1], Number(licenseDecision[2]));
  const extensionDecision = interaction.customId.match(/^gv:insurance:extension:(approve|decline):(\d+)$/);
  if (extensionDecision) return handleExtensionDecision(interaction, ctx, extensionDecision[1], Number(extensionDecision[2]));
  return null;
}

async function handleInsuranceModal(interaction, ctx) {
  if (interaction.customId === 'gv:insurance:driver_license:submit') {
    return submitDriverLicenseRequest(interaction, ctx);
  }
  return null;
}

async function processDriverLicenseExpirations(client, db, now = new Date()) {
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  const expired = db.prepare(`
    SELECT request_id, guild_id, user_id FROM driver_license_requests
    WHERE status = 'active' AND license_expires_at <= ?
  `).all(nowIso);
  const roleIds = getRoleIds(db, 'driver_license');
  for (const request of expired) {
    if (roleIds.length) {
      try {
        const guild = await client.guilds.fetch(request.guild_id);
        const member = await guild.members.fetch(request.user_id);
        await member.roles.remove(roleIds, 'Driver license verification expired');
      } catch (error) {
        console.error(`Could not remove expired driver license role for ${request.user_id}:`, error.message);
        continue;
      }
    }
    db.prepare(`
      UPDATE driver_license_requests SET status = 'expired'
      WHERE request_id = ? AND status = 'active'
    `).run(request.request_id);
  }
  return expired.length;
}

module.exports = {
  getMembership,
  handleInsuranceButton,
  handleInsuranceCommand,
  handleInsuranceModal,
  hasActiveInsurance,
  insuranceItemId,
  processDriverLicenseExpirations,
  processInsuranceBilling,
  postInsurancePurchaseNotice,
};
