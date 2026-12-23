const { randomInt, randomUUID } = require('node:crypto');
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
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const config = require('../../config');
const insuranceShopItemId = '00000000-0000-4000-8000-000000000003';
const ECONOMY_MAX_BALANCE = 50_000_000_000;
const { applyPanelButtonPosition } = require('../utils/panelLayout');
const { ensureManagement: ensureStaffManagement } = require('./staff');
const { getTownJobOptions } = require('./townJobs');
const {
  beginBlackjack,
  cardLabel,
  handValue,
  playCoinFlip,
  playRoulette,
  playDiceDuel,
  playScratchCard,
  playSlots,
  resolveBlackjackAction,
  resolveChickenAction,
  resolveLuckyDrawAction,
  resolveMinesAction,
  playRiskRoll,
  startMinesGame,
  startLuckyDraw,
  startChickenRoad,
} = require('../services/economyGames');
const {
  COLUMNS,
  createChallenge,
  dropPiece,
  getBoard,
  getWinner,
} = require('../services/connectFour');
const {
  getConfigValue,
  getInteractionMember,
  makeEmbed,
  memberRoleIds,
  setConfigValue,
  validId,
} = require('../utils/discord');
const {
  appendReviewButton,
  appendReviewFooter,
  getPanelReviewSettings,
  reviewLine,
} = require('./panelReviews');
const {
  appendPanelReactionGateButton,
  applyPanelCustomization,
  ensurePanelHeader,
  getPanelEditorConfig,
  renderPanelEmbed,
} = require('./panelEditor');

function getEconomySettings(db) {
  return {
    channelId: getConfigValue(db, 'ECONOMY_PANEL_CHANNEL_ID'),
    victoryChannelId: getConfigValue(db, 'ECONOMY_VICTORY_CHANNEL_ID'),
    purchaseLogChannelId: getConfigValue(db, 'ECONOMY_PURCHASE_LOG_CHANNEL_ID'),
    messageChannelId: getConfigValue(db, 'ECONOMY_PANEL_MESSAGE_CHANNEL_ID'),
    messageId: getConfigValue(db, 'ECONOMY_PANEL_MESSAGE_ID'),
    minimumReward: Number(getConfigValue(db, 'ECONOMY_WORK_MIN_REWARD') ?? config.ECONOMY_WORK_MIN_REWARD),
    maximumReward: Number(getConfigValue(db, 'ECONOMY_WORK_MAX_REWARD') ?? config.ECONOMY_WORK_MAX_REWARD),
    cooldownMinutes: Number(getConfigValue(db, 'ECONOMY_WORK_COOLDOWN_MINUTES') ?? config.ECONOMY_WORK_COOLDOWN_MINUTES),
    startingBalance: Number(getConfigValue(db, 'ECONOMY_STARTING_BALANCE') ?? config.ECONOMY_STARTING_BALANCE),
    dailyReward: Number(getConfigValue(db, 'ECONOMY_DAILY_REWARD_AMOUNT') ?? config.ECONOMY_DAILY_REWARD_AMOUNT),
    dailyRewardCooldownHours: Number(getConfigValue(db, 'ECONOMY_DAILY_REWARD_COOLDOWN_HOURS') ?? config.ECONOMY_DAILY_REWARD_COOLDOWN_HOURS),
    panelColor: Number(getConfigValue(db, 'ECONOMY_PANEL_COLOR') ?? config.ECONOMY_PANEL_COLOR),
    shopColor: Number(getConfigValue(db, 'ECONOMY_SHOP_COLOR') ?? config.ECONOMY_SHOP_COLOR),
    cashDropsEnabled: getConfigValue(db, 'ECONOMY_CASH_DROPS_ENABLED') !== false,
    cashDropChannelId: getConfigValue(db, 'ECONOMY_CASH_DROP_CHANNEL_ID') ?? getConfigValue(db, 'ECONOMY_PANEL_CHANNEL_ID'),
    cashDropIntervalMinutes: Number(getConfigValue(db, 'ECONOMY_CASH_DROP_INTERVAL_MINUTES') ?? config.ECONOMY_CASH_DROP_INTERVAL_MINUTES),
    cashDropAmount: Number(getConfigValue(db, 'ECONOMY_CASH_DROP_AMOUNT') ?? config.ECONOMY_CASH_DROP_AMOUNT),
    cashDropMaxClaims: Number(getConfigValue(db, 'ECONOMY_CASH_DROP_MAX_CLAIMS') ?? config.ECONOMY_CASH_DROP_MAX_CLAIMS),
    cashDropLifetimeMinutes: Number(getConfigValue(db, 'ECONOMY_CASH_DROP_LIFETIME_MINUTES') ?? config.ECONOMY_CASH_DROP_LIFETIME_MINUTES),
    deliveryMinimumReward: Number(getConfigValue(db, 'ECONOMY_DELIVERY_MIN_REWARD') ?? config.ECONOMY_DELIVERY_MIN_REWARD),
    deliveryMaximumReward: Number(getConfigValue(db, 'ECONOMY_DELIVERY_MAX_REWARD') ?? config.ECONOMY_DELIVERY_MAX_REWARD),
    deliveryCooldownMinutes: Number(getConfigValue(db, 'ECONOMY_DELIVERY_COOLDOWN_MINUTES') ?? config.ECONOMY_DELIVERY_COOLDOWN_MINUTES),
    maximumBet: Number(getConfigValue(db, 'ECONOMY_GAME_MAX_BET') ?? config.ECONOMY_GAME_MAX_BET),
    currencyName: getConfigValue(db, 'ECONOMY_CURRENCY_NAME') ?? config.ECONOMY_CURRENCY_NAME,
  };
}

function hasEconomyAccess(member, db) {
  const roleId = getConfigValue(db, 'ECONOMY_MANAGEMENT_ROLE_ID');
  return validId(roleId) && memberRoleIds(member).includes(roleId);
}

async function ensureManagement(interaction, db) {
  const member = await getInteractionMember(interaction);
  if (member && hasEconomyAccess(member, db)) return true;
  const roleId = getConfigValue(db, 'ECONOMY_MANAGEMENT_ROLE_ID');
  await interaction.reply({
    content: validId(roleId)
      ? 'This economy control is restricted to the configured Economy Management role.'
      : 'Economy access is not configured. A manager can run `/economy access-role` first.',
    ephemeral: true,
  });
  return false;
}

async function configureEconomyAccessRole(interaction, ctx) {
  if (!await ensureStaffManagement(interaction, ctx.db)) return;
  const role = interaction.options.getRole('role', true);
  const previous = getConfigValue(ctx.db, 'ECONOMY_MANAGEMENT_ROLE_ID') ?? null;
  setConfigValue(ctx.db, 'ECONOMY_MANAGEMENT_ROLE_ID', role.id);
  recordEconomyAudit(ctx.db, {
    actorId: interaction.user.id,
    action: 'access_role_changed',
    previousValue: previous,
    newValue: role.id,
    reason: 'Economy management access role configured',
  });
  return interaction.reply({ content: `Economy management access is now restricted to <@&${role.id}>.`, ephemeral: true });
}

function validateWorkSettings(settings) {
  if (!Number.isSafeInteger(settings.minimumReward) || settings.minimumReward < 1
    || !Number.isSafeInteger(settings.maximumReward) || settings.maximumReward < settings.minimumReward
    || settings.maximumReward > 1_000_000) {
    return 'Work rewards must be positive whole numbers, with the maximum at least the minimum and no greater than 1,000,000.';
  }
  if (!Number.isSafeInteger(settings.cooldownMinutes) || settings.cooldownMinutes < 1 || settings.cooldownMinutes > 10080) {
    return 'Work cooldown must be between 1 minute and 7 days.';
  }
  return null;
}

function validateDeliverySettings(settings) {
  if (!Number.isSafeInteger(settings.deliveryMinimumReward) || settings.deliveryMinimumReward < 1
    || !Number.isSafeInteger(settings.deliveryMaximumReward)
    || settings.deliveryMaximumReward < settings.deliveryMinimumReward
    || settings.deliveryMaximumReward > 1_000_000) {
    return 'Delivery Rush rewards must be positive whole numbers, with the maximum at least the minimum and no greater than 1,000,000.';
  }
  if (!Number.isSafeInteger(settings.deliveryCooldownMinutes)
    || settings.deliveryCooldownMinutes < 1 || settings.deliveryCooldownMinutes > 10080) {
    return 'Delivery Rush cooldown must be between 1 minute and 7 days.';
  }
  return null;
}

function formatCurrency(amount) {
  return `$${new Intl.NumberFormat('en-US').format(amount)}`;
}

function isWithinEconomyBalanceLimit(...balances) {
  return balances.every((balance) => Number.isSafeInteger(balance)
    && balance >= 0
    && balance <= ECONOMY_MAX_BALANCE);
}

function ensureEconomyAccount(db, userId, now = new Date().toISOString()) {
  const settings = getEconomySettings(db);
  const startingBalance = Number(settings.startingBalance ?? config.ECONOMY_STARTING_BALANCE ?? 0);
  db.prepare(`
    INSERT INTO economy_accounts (user_id, wallet_balance, bank_balance, lifetime_earnings, total_spent, total_transferred, created_at)
    VALUES (?, ?, 0, 0, 0, 0, ?)
    ON CONFLICT(user_id) DO NOTHING
  `).run(userId, startingBalance, now);
  return db.prepare('SELECT * FROM economy_accounts WHERE user_id = ?').get(userId);
}

function getWallet(db, userId, now = new Date().toISOString()) {
  return ensureEconomyAccount(db, userId, now);
}

function recordEconomyTransaction(db, {
  userId,
  relatedUserId = null,
  type,
  amount,
  walletAfter,
  bankAfter,
  description = '',
  metadata = {},
  idempotencyKey = null,
  now = new Date().toISOString(),
}) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Transaction amount must be a positive whole number.');
  db.prepare(`
    INSERT INTO economy_transactions (id, user_id, related_user_id, type, amount, wallet_after, bank_after, created_at, metadata_json, idempotency_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), userId, relatedUserId, type, amount, walletAfter, bankAfter, now, JSON.stringify({ description, ...metadata }), idempotencyKey);
}

function recordEconomyAudit(db, { actorId, targetId = 'economy', action, reason = '', previousValue = null, newValue = null, details = {}, now = new Date().toISOString() }) {
  db.prepare(`
    INSERT INTO staff_audit_logs (action, target_id, actor_id, reason, previous_value, new_value, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(`economy_${action}`, targetId, actorId, reason, previousValue, newValue, JSON.stringify(details), now);
}

function claimDailyReward(db, userId, settings = getEconomySettings(db), now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Daily reward time is invalid.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    const account = ensureEconomyAccount(db, userId, nowIso);
    const cooldownHours = Number(settings.dailyRewardCooldownHours ?? 24);
    const amount = Number(settings.dailyReward ?? 0);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > ECONOMY_MAX_BALANCE
      || !Number.isSafeInteger(cooldownHours) || cooldownHours < 1 || cooldownHours > 168) {
      throw new Error('Daily reward settings are invalid.');
    }
    const cooldownMs = cooldownHours * 60 * 60 * 1000;
    if (account.last_daily_reward_at) {
      const nextAvailableAt = Date.parse(account.last_daily_reward_at) + cooldownMs;
      if (Number.isFinite(nextAvailableAt) && nowDate.getTime() < nextAvailableAt) {
        return { claimed: false, amount, nextRewardAt: new Date(nextAvailableAt).toISOString() };
      }
    }
    const newWallet = account.wallet_balance + amount;
    const newLifetime = account.lifetime_earnings + amount;
    if (!Number.isSafeInteger(newWallet) || !Number.isSafeInteger(newLifetime)) {
      throw new Error('Daily reward would exceed the safe account balance limit. Contact management.');
    }
    db.prepare(`
      UPDATE economy_accounts
      SET wallet_balance = ?, lifetime_earnings = ?, last_daily_reward_at = ?
      WHERE user_id = ?
    `).run(newWallet, newLifetime, nowIso, userId);
    recordEconomyTransaction(db, { userId, type: 'daily_reward', amount, walletAfter: newWallet, bankAfter: account.bank_balance, description: 'Daily reward', now: nowIso });
    return { claimed: true, amount, nextRewardAt: new Date(nowDate.getTime() + cooldownMs).toISOString(), walletAfter: newWallet };
  })();
}

function grantDailyStartupBonus(db, userId, guildId, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Startup bonus time is invalid.');
  const nowIso = nowDate.toISOString();
  const utcDate = nowIso.slice(0, 10);
  const idempotencyKey = `startup_bonus:${guildId}:${utcDate}:${userId}`;
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM economy_transactions WHERE idempotency_key = ?').get(idempotencyKey)) {
      return { granted: false, reason: 'already-granted' };
    }
    const account = ensureEconomyAccount(db, userId, nowIso);
    const walletAfter = account.wallet_balance + 1000;
    const lifetimeAfter = account.lifetime_earnings + 1000;
    if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
      throw new Error(`Startup bonus would exceed the safe account limit for ${userId}.`);
    }
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
      .run(walletAfter, lifetimeAfter, userId);
    recordEconomyTransaction(db, {
      userId,
      type: 'startup_bonus',
      amount: 1000,
      walletAfter,
      bankAfter: account.bank_balance,
      description: 'Daily startup bonus',
      metadata: { guildId, utcDate },
      idempotencyKey,
      now: nowIso,
    });
    return { granted: true, walletAfter };
  })();
}

async function processDailyStartupBonus(client, db, guildId, now = new Date()) {
  let guild;
  try {
    guild = await client.guilds.fetch(guildId);
  } catch (error) {
    console.error(`Could not fetch guild ${guildId} for daily startup bonuses:`, error);
    throw error;
  }
  let members;
  try {
    members = await guild.members.fetch();
  } catch (error) {
    console.error(`Could not fetch all members of guild ${guildId} for daily startup bonuses:`, error);
    throw error;
  }
  let granted = 0;
  let skipped = 0;
  let failed = 0;
  for (const member of members.values()) {
    if (member.user?.bot) {
      skipped += 1;
      continue;
    }
    try {
      if (grantDailyStartupBonus(db, member.id, guildId, now).granted) granted += 1;
      else skipped += 1;
    } catch (error) {
      failed += 1;
      console.error(`Could not grant daily startup bonus to ${member.id}:`, error);
    }
  }
  return { granted, skipped, failed };
}

function depositToBank(db, userId, amount, description = 'Bank deposit', now = new Date().toISOString()) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Deposit amount must be a positive whole number.');
  return db.transaction(() => {
    const account = ensureEconomyAccount(db, userId, now);
    if (account.wallet_balance < amount) throw new Error('You do not have enough wallet cash to make that deposit.');
    const newWallet = account.wallet_balance - amount;
    const newBank = account.bank_balance + amount;
    if (!isWithinEconomyBalanceLimit(newBank)) throw new Error('Bank balance cannot exceed 50 billion.');
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ? WHERE user_id = ?').run(newWallet, newBank, userId);
    recordEconomyTransaction(db, { userId, type: 'bank_deposit', amount, walletAfter: newWallet, bankAfter: newBank, description, now });
    return { walletAfter: newWallet, bankAfter: newBank, amount };
  })();
}

function withdrawFromBank(db, userId, amount, description = 'Bank withdrawal', now = new Date().toISOString()) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Withdrawal amount must be a positive whole number.');
  return db.transaction(() => {
    const account = ensureEconomyAccount(db, userId, now);
    if (account.bank_balance < amount) throw new Error('You do not have enough funds in your bank account.');
    const newWallet = account.wallet_balance + amount;
    const newBank = account.bank_balance - amount;
    if (!isWithinEconomyBalanceLimit(newWallet)) throw new Error('Wallet balance cannot exceed 50 billion.');
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ? WHERE user_id = ?').run(newWallet, newBank, userId);
    recordEconomyTransaction(db, { userId, type: 'bank_withdrawal', amount, walletAfter: newWallet, bankAfter: newBank, description, now });
    return { walletAfter: newWallet, bankAfter: newBank, amount };
  })();
}

function transferToPlayer(db, fromUserId, toUserId, amount, description = 'Player transfer', now = new Date().toISOString(), idempotencyKey = null) {
  if (fromUserId === toUserId) throw new Error('You cannot transfer money to yourself.');
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Transfer amount must be a positive whole number.');
  return db.transaction(() => {
    const senderKey = typeof idempotencyKey === 'string' && idempotencyKey ? `${idempotencyKey}:sender` : null;
    if (senderKey) {
      const previous = db.prepare('SELECT related_user_id FROM economy_transactions WHERE idempotency_key = ?').get(senderKey);
      if (previous) {
        if (previous.related_user_id !== toUserId) throw new Error('This transfer request was already used for a different recipient.');
        return { sender: getWallet(db, fromUserId, now), recipient: getWallet(db, toUserId, now), amount, duplicate: true };
      }
    }
    const sender = ensureEconomyAccount(db, fromUserId, now);
    const recipient = ensureEconomyAccount(db, toUserId, now);
    if (sender.wallet_balance < amount) throw new Error('You do not have enough wallet cash to make that transfer.');
    const senderWallet = sender.wallet_balance - amount;
    const recipientWallet = recipient.wallet_balance + amount;
    const transferredTotal = sender.total_transferred + amount;
    if (!isWithinEconomyBalanceLimit(recipientWallet) || !Number.isSafeInteger(transferredTotal)) throw new Error('Transfer would exceed the 50 billion balance limit.');
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, total_transferred = ? WHERE user_id = ?').run(senderWallet, transferredTotal, fromUserId);
    db.prepare('UPDATE economy_accounts SET wallet_balance = ? WHERE user_id = ?').run(recipientWallet, toUserId);
    recordEconomyTransaction(db, { userId: fromUserId, relatedUserId: toUserId, type: 'player_transfer', amount, walletAfter: senderWallet, bankAfter: sender.bank_balance, description, metadata: { recipientId: toUserId }, idempotencyKey: senderKey, now });
    recordEconomyTransaction(db, { userId: toUserId, relatedUserId: fromUserId, type: 'player_transfer_received', amount, walletAfter: recipientWallet, bankAfter: recipient.bank_balance, description: `Incoming transfer from <@${fromUserId}>`, idempotencyKey: senderKey ? `${idempotencyKey}:recipient` : null, now });
    return { sender: getWallet(db, fromUserId, now), recipient: getWallet(db, toUserId, now), amount };
  })();
}

function createTransferConfirmation(db, { senderId, recipientId, amount, description = '', creationKey, now = new Date() }) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Transfer confirmation time is invalid.');
  if (senderId === recipientId) throw new Error('You cannot transfer money to yourself.');
  if (!validId(senderId) || !validId(recipientId)) throw new Error('Choose a valid server member.');
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > ECONOMY_MAX_BALANCE) {
    throw new Error('Transfer amount must be from 1 to 1,000,000,000.');
  }
  if (typeof creationKey !== 'string' || !creationKey) throw new Error('Transfer confirmation key is missing.');
  const cleanDescription = String(description).trim().slice(0, 100);
  const nowIso = nowDate.toISOString();
  const existing = db.prepare('SELECT * FROM economy_transfer_confirmations WHERE creation_key = ?').get(creationKey);
  if (existing) return existing;
  const account = getWallet(db, senderId, nowIso);
  if (account.wallet_balance < amount) throw new Error('You do not have enough wallet cash to make that transfer.');
  const confirmationId = randomUUID();
  const expiresAt = new Date(nowDate.getTime() + 10 * 60_000).toISOString();
  db.prepare(`
    INSERT INTO economy_transfer_confirmations
      (confirmation_id, sender_id, recipient_id, amount, description, creation_key, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(confirmationId, senderId, recipientId, amount, cleanDescription, creationKey, nowIso, expiresAt);
  return db.prepare('SELECT * FROM economy_transfer_confirmations WHERE confirmation_id = ?').get(confirmationId);
}

function transferConfirmationPayload(confirmation, currencyName) {
  const expiresAt = Math.floor(new Date(confirmation.expires_at).getTime() / 1000);
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.info, '💸 Confirm Player Transfer',
      `Send **${formatCurrency(confirmation.amount, currencyName)}** to <@${confirmation.recipient_id}>?${confirmation.description ? `\n**Note:** ${confirmation.description}` : ''}\n\nThis confirmation is private, can only be used by you, and expires <t:${expiresAt}:R>.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:economy:transfer:confirm:${confirmation.confirmation_id}`).setLabel('Confirm Transfer').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:economy:transfer:cancel:${confirmation.confirmation_id}`).setLabel('Cancel').setEmoji('✖️').setStyle(ButtonStyle.Secondary),
    )],
    ephemeral: true,
  };
}

function transferAmountModal(recipientId) {
  const modal = new ModalBuilder()
    .setCustomId(`gv:economy:modal:transfer:${recipientId}`)
    .setTitle('Send Money');
  const amount = new TextInputBuilder()
    .setCustomId('amount')
    .setLabel('Amount (1–1,000,000,000)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(10)
    .setPlaceholder('Enter a whole-dollar amount');
  const description = new TextInputBuilder()
    .setCustomId('description')
    .setLabel('Optional note')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(100)
    .setPlaceholder('For example: Thanks for the ride!');
  modal.addComponents(
    new ActionRowBuilder().addComponents(amount),
    new ActionRowBuilder().addComponents(description),
  );
  return modal;
}

function createShopItem(db, item, createdBy, now = new Date().toISOString()) {
  const payload = {
    id: item.id ?? randomUUID(),
    name: String(item.name ?? '').trim(),
    description: String(item.description ?? '').trim(),
    price: Number(item.price ?? 0),
    category: String(item.category ?? 'General').trim() || 'General',
    stock: Number(item.stock ?? 0),
    imageUrl: item.imageUrl ?? null,
    enabled: item.enabled === false ? 0 : 1,
    purchaseLimit: item.purchaseLimit == null ? null : Number(item.purchaseLimit),
    fulfillmentRoleId: item.fulfillmentRoleId ?? null,
    createdBy,
    now,
  };
  if (!payload.name || !Number.isSafeInteger(payload.price) || payload.price < 1 || !Number.isSafeInteger(payload.stock) || payload.stock < 0
    || (payload.purchaseLimit !== null && (!Number.isSafeInteger(payload.purchaseLimit) || payload.purchaseLimit < 1))) {
    throw new Error('Shop item name, price, and stock must be valid.');
  }
  if (payload.imageUrl) {
    let imageUrl;
    try { imageUrl = new URL(payload.imageUrl); } catch { throw new Error('Shop item image must be a valid HTTPS URL.'); }
    if (imageUrl.protocol !== 'https:') throw new Error('Shop item image must be a valid HTTPS URL.');
  }
  if (payload.fulfillmentRoleId && !validId(payload.fulfillmentRoleId)) {
    throw new Error('Shop fulfillment role must be a valid server role.');
  }
  db.prepare(`
    INSERT INTO economy_shop_items (id, name, description, price, category, stock, image_url, enabled, purchase_limit, fulfillment_role_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(payload.id, payload.name, payload.description, payload.price, payload.category, payload.stock, payload.imageUrl, payload.enabled, payload.purchaseLimit, payload.fulfillmentRoleId, payload.createdBy, now, now);
  recordEconomyAudit(db, { actorId: createdBy, targetId: payload.id, action: 'shop_item_created', newValue: JSON.stringify(payload), now });
  return payload.id;
}

function editShopItem(db, itemId, changes, actorId, now = new Date().toISOString()) {
  const existing = db.prepare('SELECT * FROM economy_shop_items WHERE id = ? AND deleted = 0').get(itemId);
  if (!existing) return { updated: false, reason: 'missing' };
  const allowed = {
    name: (value) => String(value).trim(),
    description: (value) => String(value).trim(),
    price: (value) => Number(value),
    category: (value) => String(value).trim() || 'General',
    stock: (value) => Number(value),
    imageUrl: (value) => value || null,
    purchaseLimit: (value) => value == null ? null : Number(value),
    fulfillmentRoleId: (value) => value == null ? null : String(value),
    enabled: (value) => value ? 1 : 0,
  };
  const next = {};
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined && allowed[key]) next[key] = allowed[key](value);
  }
  if (!Object.keys(next).length) return { updated: false, reason: 'empty' };
  if ((next.name !== undefined && !next.name)
    || (next.price !== undefined && (!Number.isSafeInteger(next.price) || next.price < 1))
    || (next.stock !== undefined && (!Number.isSafeInteger(next.stock) || next.stock < 0))
    || (next.purchaseLimit !== undefined && next.purchaseLimit !== null && (!Number.isSafeInteger(next.purchaseLimit) || next.purchaseLimit < 1))) {
    throw new Error('Shop item name, price, stock, or purchase limit is invalid.');
  }
  if (next.imageUrl) {
    let imageUrl;
    try { imageUrl = new URL(next.imageUrl); } catch { throw new Error('Shop item image must be a valid HTTPS URL.'); }
    if (imageUrl.protocol !== 'https:') throw new Error('Shop item image must be a valid HTTPS URL.');
  }
  if (next.fulfillmentRoleId && !validId(next.fulfillmentRoleId)) {
    throw new Error('Shop fulfillment role must be a valid server role.');
  }
  const fields = Object.keys(next);
  const assignments = fields.map((field) => `${({ imageUrl: 'image_url', purchaseLimit: 'purchase_limit', fulfillmentRoleId: 'fulfillment_role_id' })[field] ?? field} = ?`);
  const values = fields.map((field) => next[field]);
  db.prepare(`UPDATE economy_shop_items SET ${assignments.join(', ')}, updated_at = ? WHERE id = ?`).run(...values, now, itemId);
  const updated = db.prepare('SELECT * FROM economy_shop_items WHERE id = ?').get(itemId);
  recordEconomyAudit(db, { actorId, targetId: itemId, action: 'shop_item_edited', previousValue: JSON.stringify(existing), newValue: JSON.stringify(updated), now });
  return { updated: true, item: updated };
}

function removeShopItem(db, itemId, actorId, now = new Date().toISOString()) {
  const existing = db.prepare('SELECT * FROM economy_shop_items WHERE id = ? AND deleted = 0').get(itemId);
  if (!existing) return { removed: false, reason: 'missing' };
  db.prepare('UPDATE economy_shop_items SET deleted = 1, enabled = 0, updated_at = ? WHERE id = ?').run(now, itemId);
  recordEconomyAudit(db, { actorId, targetId: itemId, action: 'shop_item_removed', previousValue: JSON.stringify(existing), now });
  return { removed: true, itemId };
}

function listShopItems(db, includeDisabled = true) {
  const rows = db.prepare(`
    SELECT * FROM economy_shop_items WHERE deleted = 0 AND (? = 1 OR enabled = 1) ORDER BY category, name ASC
  `).all(includeDisabled ? 1 : 0);
  return rows;
}

function getPlayerInventory(db, userId) {
  return db.prepare(`
    SELECT i.item_id, i.item_name, i.quantity, i.purchased_at, s.description, s.category
    FROM economy_inventory i
    JOIN economy_shop_items s ON s.id = i.item_id
    WHERE i.user_id = ?
    ORDER BY i.purchased_at DESC
  `).all(userId);
}

function getPlayerPurchaseHistory(db, userId, limit = 20) {
  return db.prepare(`
    SELECT * FROM economy_purchase_history WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
  `).all(userId, limit);
}

function purchaseShopItem(db, userId, itemId, quantity = 1, now = new Date().toISOString(), idempotencyKey = null) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Purchase quantity must be a positive whole number.');
  return db.transaction(() => {
    if (typeof idempotencyKey === 'string' && idempotencyKey) {
      const previous = db.prepare('SELECT * FROM economy_transactions WHERE idempotency_key = ?').get(idempotencyKey);
      if (previous) {
        if (previous.type !== 'shop_purchase') throw new Error('This purchase request was already used for another transaction.');
        const account = getWallet(db, userId, now);
        return { purchased: true, duplicate: true, itemId, totalCost: previous.amount, walletAfter: account.wallet_balance, bankAfter: account.bank_balance };
      }
    }
    const item = db.prepare('SELECT * FROM economy_shop_items WHERE id = ?').get(itemId);
    if (!item || item.deleted) return { purchased: false, reason: 'missing' };
    if (!item.enabled) return { purchased: false, reason: 'disabled' };
    if (itemId === insuranceShopItemId) {
      if (quantity !== 1) return { purchased: false, reason: 'quantity' };
      const membership = db.prepare(`
        SELECT status FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?
      `).get(config.SERVER_ID, userId);
      if (membership?.status === 'active') return { purchased: false, reason: 'membership-active' };
    }
    if (item.stock < quantity) return { purchased: false, reason: 'stock' };
    const account = ensureEconomyAccount(db, userId, now);
    const totalCost = item.price * quantity;
    if (!Number.isSafeInteger(totalCost)) throw new Error('Purchase total exceeds the safe currency limit.');
    if (account.wallet_balance + account.bank_balance < totalCost) return { purchased: false, reason: 'funds' };
    if (item.purchase_limit) {
      const owned = db.prepare('SELECT COALESCE(SUM(quantity), 0) AS owned FROM economy_purchase_history WHERE user_id = ? AND item_id = ?').get(userId, itemId).owned;
      if (owned + quantity > item.purchase_limit) return { purchased: false, reason: 'limit' };
    }
    const stockUpdate = db.prepare(`
      UPDATE economy_shop_items SET stock = stock - ?, updated_at = ?
      WHERE id = ? AND deleted = 0 AND enabled = 1 AND stock >= ?
    `).run(quantity, now, itemId, quantity);
    if (!stockUpdate.changes) return { purchased: false, reason: 'stock' };
    const walletSpent = Math.min(account.wallet_balance, totalCost);
    const bankSpent = totalCost - walletSpent;
    const newWallet = account.wallet_balance - walletSpent;
    const newBank = account.bank_balance - bankSpent;
    const newSpent = account.total_spent + totalCost;
    if (!Number.isSafeInteger(newSpent)) throw new Error('Lifetime spending would exceed the safe account limit.');
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, bank_balance = ?, total_spent = ? WHERE user_id = ?')
      .run(newWallet, newBank, newSpent, userId);
    db.prepare(`
      INSERT INTO economy_inventory (user_id, item_id, item_name, quantity, purchased_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, item_id) DO UPDATE SET quantity = economy_inventory.quantity + excluded.quantity, purchased_at = excluded.purchased_at
    `).run(userId, item.id, item.name, quantity, now);
    const purchaseId = randomUUID();
    const automaticallyFulfilled = itemId === insuranceShopItemId;
    db.prepare(`
      INSERT INTO economy_purchase_history
        (id, user_id, item_id, item_name, quantity, price, total_cost, fulfillment_role_id,
         fulfilled_at, fulfilled_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(purchaseId, userId, item.id, item.name, quantity, item.price, totalCost,
      item.fulfillment_role_id, automaticallyFulfilled ? now : null,
      automaticallyFulfilled ? 'system' : null, now);
    recordEconomyTransaction(db, { userId, type: 'shop_purchase', amount: totalCost, walletAfter: newWallet, bankAfter: newBank, description: `${item.name} x${quantity}`, metadata: { itemId: item.id, quantity }, idempotencyKey, now });
    if (itemId === insuranceShopItemId) {
      const paidUntil = new Date(Date.parse(now) + 48 * 60 * 60 * 1000).toISOString();
      db.prepare(`
        INSERT INTO vehicle_insurance_memberships
          (guild_id, user_id, status, fee, paid_until, next_charge_at, extension_requested,
           due_notice_message_id, due_notice_sent_at, created_at, updated_at, cancelled_at)
        VALUES (?, ?, 'active', ?, ?, ?, 0, NULL, NULL, ?, ?, NULL)
        ON CONFLICT(guild_id, user_id) DO UPDATE SET
          status = 'active', fee = excluded.fee, paid_until = excluded.paid_until,
          next_charge_at = excluded.next_charge_at, extension_requested = 0,
          due_notice_message_id = NULL, due_notice_sent_at = NULL,
          updated_at = excluded.updated_at, cancelled_at = NULL
      `).run(config.SERVER_ID, userId, item.price, paidUntil, paidUntil, now, now);
    }
    return { purchased: true, purchaseId, itemId: item.id, totalCost, walletAfter: newWallet, bankAfter: newBank, remainingStock: item.stock - quantity };
  })();
}

async function postShopPurchaseLog(interaction, ctx, purchaseId) {
  const settings = getEconomySettings(ctx.db);
  if (!validId(settings.purchaseLogChannelId)) return { posted: false, reason: 'not-configured' };
  const purchase = ctx.db.prepare('SELECT * FROM economy_purchase_history WHERE id = ?').get(purchaseId);
  if (!purchase) throw new Error('The completed purchase record could not be found.');
  const channel = await interaction.client.channels.fetch(settings.purchaseLogChannelId);
  if (!channel?.isTextBased() || !channel.send) return { posted: false, reason: 'unavailable' };
  const message = await channel.send({
    embeds: [shopPurchaseLogEmbed(purchase, settings.currencyName, interaction.user)],
    components: shopPurchaseLogComponents(purchase),
    allowedMentions: {
      users: [purchase.user_id],
      roles: validId(purchase.fulfillment_role_id) ? [purchase.fulfillment_role_id] : [],
    },
  });
  return { posted: true, channelId: channel.id, messageId: message.id };
}

function shopPurchaseLogEmbed(purchase, currencyName, buyer = null) {
  const fulfilled = Boolean(purchase.fulfilled_at);
  const automaticallyFulfilled = purchase.item_id === insuranceShopItemId
    && purchase.fulfilled_by === 'system';
  const description = [
    `**Buyer:** <@${purchase.user_id}>${buyer?.username ? ` • ${buyer.username}` : ''} (\`${purchase.user_id}\`)`,
    `**Item:** ${purchase.item_name}`,
    `**Quantity:** ${purchase.quantity}`,
    `**Unit price:** ${formatCurrency(purchase.price, currencyName)}`,
    `**Total:** ${formatCurrency(purchase.total_cost, currencyName)}`,
    ...(!automaticallyFulfilled
      ? [`**Fulfillment role:** ${validId(purchase.fulfillment_role_id) ? `<@&${purchase.fulfillment_role_id}>` : 'Not configured'}`]
      : []),
    `**Purchased:** <t:${Math.floor(new Date(purchase.created_at).getTime() / 1000)}:F>`,
    automaticallyFulfilled
      ? `**Status:** Automatically fulfilled by the bot • <t:${Math.floor(Date.parse(purchase.fulfilled_at) / 1000)}:F>`
      : fulfilled
        ? `**Status:** Fulfilled by <@${purchase.fulfilled_by}> • <t:${Math.floor(Date.parse(purchase.fulfilled_at) / 1000)}:F>`
      : '**Status:** Pending fulfillment',
  ].join('\n');
  const embed = makeEmbed(
    fulfilled ? config.EMBED_COLORS.active : config.EMBED_COLORS.management,
    automaticallyFulfilled
      ? '✅ Automatically Fulfilled Membership'
      : fulfilled ? '✅ Shop Order Fulfilled' : '🛍️ Shop Purchase',
    description,
  );
  const avatar = buyer?.displayAvatarURL?.({ size: 256 });
  if (avatar) embed.setThumbnail(avatar);
  return embed;
}

function shopPurchaseLogComponents(purchase) {
  const fulfilled = Boolean(purchase.fulfilled_at);
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:purchase:contact:${purchase.id}`).setLabel('DM Buyer').setStyle(ButtonStyle.Primary).setDisabled(fulfilled),
    new ButtonBuilder().setCustomId(`gv:economy:purchase:money:${purchase.id}`).setLabel('Grant Wallet Funds').setStyle(ButtonStyle.Success).setDisabled(fulfilled),
    new ButtonBuilder().setCustomId(`gv:economy:purchase:role:${purchase.id}`).setLabel('Grant Role').setStyle(ButtonStyle.Secondary).setDisabled(fulfilled),
    new ButtonBuilder().setCustomId(`gv:economy:purchase:fulfill:${purchase.id}`)
      .setLabel(fulfilled ? 'Fulfilled' : 'Mark Fulfilled')
      .setEmoji('✅')
      .setStyle(fulfilled ? ButtonStyle.Secondary : ButtonStyle.Success)
      .setDisabled(fulfilled),
  )];
}

function markShopPurchaseFulfilled(db, purchaseId, actorId, now = new Date().toISOString()) {
  return db.transaction(() => {
    const purchase = db.prepare('SELECT * FROM economy_purchase_history WHERE id = ?').get(purchaseId);
    if (!purchase) return { fulfilled: false, reason: 'missing' };
    if (purchase.fulfilled_at) return { fulfilled: false, reason: 'already-fulfilled', purchase };
    const updated = db.prepare(`
      UPDATE economy_purchase_history SET fulfilled_at = ?, fulfilled_by = ?
      WHERE id = ? AND fulfilled_at IS NULL
    `).run(now, actorId, purchaseId);
    if (!updated.changes) {
      return {
        fulfilled: false,
        reason: 'already-fulfilled',
        purchase: db.prepare('SELECT * FROM economy_purchase_history WHERE id = ?').get(purchaseId),
      };
    }
    recordEconomyAudit(db, {
      actorId,
      targetId: purchase.user_id,
      action: 'purchase_fulfilled',
      reason: `Fulfilled shop purchase ${purchase.id}`,
      details: { purchaseId, itemName: purchase.item_name },
      now,
    });
    return {
      fulfilled: true,
      purchase: db.prepare('SELECT * FROM economy_purchase_history WHERE id = ?').get(purchaseId),
    };
  })();
}

function purchaseActionModal(action, purchase) {
  const contact = action === 'contact';
  const modal = new ModalBuilder()
    .setCustomId(`gv:economy:modal:purchase:${action}:${purchase.id}`)
    .setTitle(contact ? 'Contact Shop Buyer' : 'Give Buyer Economy Money');
  if (contact) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('message').setLabel('Message to send to buyer')
        .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
        .setPlaceholder('Write a short direct message about this purchase.'),
    ));
  } else {
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('amount').setLabel('Amount to add to buyer wallet')
          .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12).setPlaceholder('Whole dollars, e.g. 250.'),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('reason').setLabel('Required audit reason')
          .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500)
          .setPlaceholder('Why is this money being granted?'),
      ),
    );
  }
  return modal;
}

async function handleShopPurchaseActionButton(interaction, ctx, customId) {
  const match = customId.match(/^gv:economy:purchase:(contact|money|role|fulfill):([a-f0-9-]{36})$/);
  if (!match) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const [, action, purchaseId] = match;
  const purchase = ctx.db.prepare('SELECT * FROM economy_purchase_history WHERE id = ?').get(purchaseId);
  if (!purchase) return interaction.reply({ content: 'That shop purchase record is no longer available.', ephemeral: true });
  if (purchase.fulfilled_at && action !== 'fulfill') {
    return interaction.reply({ content: 'This shop order has already been marked fulfilled.', ephemeral: true });
  }
  if (action === 'fulfill') {
    const result = markShopPurchaseFulfilled(ctx.db, purchaseId, interaction.user.id);
    if (!result.fulfilled) {
      const message = result.reason === 'already-fulfilled'
        ? 'This shop order has already been marked fulfilled.'
        : 'That shop purchase record is no longer available.';
      return interaction.reply({ content: message, ephemeral: true });
    }
    try {
      const embed = shopPurchaseLogEmbed(result.purchase, getEconomySettings(ctx.db).currencyName);
      const thumbnail = interaction.message.embeds?.[0]?.thumbnail?.url;
      if (thumbnail) embed.setThumbnail(thumbnail);
      await interaction.message.edit({
        embeds: [embed],
        components: shopPurchaseLogComponents(result.purchase),
      });
    } catch (error) {
      console.error(`Could not refresh fulfilled shop purchase ${purchaseId}:`, error.message);
      return interaction.reply({
        content: 'The order was marked fulfilled and recorded, but I could not update the purchase panel.',
        ephemeral: true,
      });
    }
    return interaction.reply({ content: 'Shop order marked fulfilled and saved to the staff audit log.', ephemeral: true });
  }
  if (action === 'contact' || action === 'money') return interaction.showModal(purchaseActionModal(action, purchase));
  return interaction.reply({
    content: `Choose the server role to grant to <@${purchase.user_id}> for **${purchase.item_name}**.`,
    components: [new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder().setCustomId(`gv:economy:purchase:role:${purchase.id}`)
        .setPlaceholder('Select a role to grant').setMinValues(1).setMaxValues(1),
    )],
    ephemeral: true,
    allowedMentions: { parse: [] },
  });
}

async function handleShopPurchaseRoleSelect(interaction, ctx) {
  const match = interaction.customId.match(/^gv:economy:purchase:role:([a-f0-9-]{36})$/);
  if (!match) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const purchase = ctx.db.prepare('SELECT * FROM economy_purchase_history WHERE id = ?').get(match[1]);
  if (!purchase) return interaction.reply({ content: 'That shop purchase record is no longer available.', ephemeral: true });
  if (purchase.fulfilled_at) return interaction.reply({ content: 'This shop order has already been marked fulfilled.', ephemeral: true });
  const roleId = interaction.roles?.first()?.id ?? interaction.values?.[0];
  if (!roleId || !interaction.guild) return interaction.reply({ content: 'Select a role in this server.', ephemeral: true });
  let role;
  try {
    role = await interaction.guild.roles.fetch(roleId);
  } catch (error) {
    console.error(`Could not verify role ${roleId} for purchase ${purchase.id}:`, error.message);
    return interaction.reply({ content: 'I could not verify that role with Discord. No role was granted; try again shortly.', ephemeral: true });
  }
  if (!role || role.managed || role.id === interaction.guild.id) {
    return interaction.reply({ content: 'That role cannot be granted by the bot.', ephemeral: true });
  }
  const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
  if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return interaction.reply({ content: 'The bot needs the Manage Roles permission to grant this role.', ephemeral: true });
  }
  if (role.position >= botMember.roles.highest.position) {
    return interaction.reply({ content: 'The bot’s highest role must be above the selected role.', ephemeral: true });
  }
  let member;
  try {
    member = await interaction.guild.members.fetch(purchase.user_id);
  } catch (error) {
    console.error(`Could not fetch shop buyer ${purchase.user_id} for role grant:`, error.message);
    return interaction.reply({ content: 'I could not verify that the buyer is still in the server. No role was granted.', ephemeral: true });
  }
  if (!member) return interaction.reply({ content: 'The buyer is no longer a member of this server.', ephemeral: true });
  if (member.roles.cache.has(role.id)) {
    return interaction.reply({ content: `<@${purchase.user_id}> already has <@&${role.id}>.`, ephemeral: true, allowedMentions: { parse: [] } });
  }
  await member.roles.add(role, `Shop purchase ${purchase.id} fulfillment by ${interaction.user.id}`);
  recordEconomyAudit(ctx.db, {
    actorId: interaction.user.id,
    targetId: purchase.user_id,
    action: 'purchase_role_granted',
    reason: `Fulfilled shop purchase ${purchase.id}`,
    details: { purchaseId: purchase.id, itemName: purchase.item_name, roleId: role.id },
  });
  return interaction.reply({ content: `Granted <@&${role.id}> to <@${purchase.user_id}> for **${purchase.item_name}**.`, ephemeral: true, allowedMentions: { parse: [] } });
}

const shopPurchaseConfirmationLifetimeMs = 5 * 60_000;

function prepareShopPurchase(db, userId, itemId, quantity = 1, now = new Date()) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Purchase quantity must be a positive whole number.');
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Purchase time is invalid.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    db.prepare("UPDATE economy_shop_purchase_confirmations SET status = 'expired' WHERE user_id = ? AND item_id = ? AND status = 'pending' AND expires_at <= ?")
      .run(userId, itemId, nowIso);
    const pending = db.prepare("SELECT confirmation_id FROM economy_shop_purchase_confirmations WHERE user_id = ? AND item_id = ? AND status = 'pending' LIMIT 1")
      .get(userId, itemId);
    if (pending) return { prepared: false, reason: 'pending', confirmationId: pending.confirmation_id };
    const item = db.prepare('SELECT * FROM economy_shop_items WHERE id = ?').get(itemId);
    if (!item || item.deleted) return { prepared: false, reason: 'missing' };
    if (!item.enabled) return { prepared: false, reason: 'disabled' };
    if (itemId === insuranceShopItemId) {
      if (quantity !== 1) return { prepared: false, reason: 'quantity' };
      const membership = db.prepare(`
        SELECT status FROM vehicle_insurance_memberships WHERE guild_id = ? AND user_id = ?
      `).get(config.SERVER_ID, userId);
      if (membership?.status === 'active') return { prepared: false, reason: 'membership-active' };
    }
    if (item.stock < quantity) return { prepared: false, reason: 'stock' };
    const account = ensureEconomyAccount(db, userId, nowIso);
    const totalCost = item.price * quantity;
    if (!Number.isSafeInteger(totalCost)) throw new Error('Purchase total exceeds the safe currency limit.');
    if (account.wallet_balance + account.bank_balance < totalCost) return { prepared: false, reason: 'funds' };
    if (item.purchase_limit) {
      const owned = db.prepare('SELECT COALESCE(SUM(quantity), 0) AS owned FROM economy_purchase_history WHERE user_id = ? AND item_id = ?').get(userId, itemId).owned;
      if (owned + quantity > item.purchase_limit) return { prepared: false, reason: 'limit' };
    }
    const confirmationId = randomUUID().replaceAll('-', '');
    const expiresAt = new Date(nowDate.getTime() + shopPurchaseConfirmationLifetimeMs).toISOString();
    db.prepare(`
      INSERT INTO economy_shop_purchase_confirmations (confirmation_id, user_id, item_id, quantity, quoted_price, status, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(confirmationId, userId, item.id, quantity, item.price, nowIso, expiresAt);
    return { prepared: true, confirmationId, expiresAt, item, totalCost, quantity, panelColor: getEconomySettings(db).shopColor };
  })();
}

function completeShopPurchase(db, confirmationId, userId, idempotencyKey, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Purchase confirmation time is invalid.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    const confirmation = db.prepare('SELECT * FROM economy_shop_purchase_confirmations WHERE confirmation_id = ?').get(confirmationId);
    if (!confirmation || confirmation.user_id !== userId) return { purchased: false, reason: 'owner' };
    if (confirmation.status !== 'pending') return { purchased: false, reason: 'duplicate' };
    if (confirmation.expires_at <= nowIso) {
      db.prepare("UPDATE economy_shop_purchase_confirmations SET status = 'expired' WHERE confirmation_id = ? AND status = 'pending'").run(confirmationId);
      return { purchased: false, reason: 'expired' };
    }
    const item = db.prepare('SELECT * FROM economy_shop_items WHERE id = ? AND deleted = 0 AND enabled = 1').get(confirmation.item_id);
    if (!item || item.stock < confirmation.quantity) return { purchased: false, reason: 'stock' };
    if (item.price !== confirmation.quoted_price) {
      db.prepare("UPDATE economy_shop_purchase_confirmations SET status = 'expired' WHERE confirmation_id = ? AND status = 'pending'").run(confirmationId);
      return { purchased: false, reason: 'price-changed' };
    }
    const claimed = db.prepare("UPDATE economy_shop_purchase_confirmations SET status = 'confirmed', completed_at = ? WHERE confirmation_id = ? AND user_id = ? AND status = 'pending'")
      .run(nowIso, confirmationId, userId);
    if (!claimed.changes) return { purchased: false, reason: 'duplicate' };
    const result = purchaseShopItem(db, userId, confirmation.item_id, confirmation.quantity, nowIso, `shop-confirm:${confirmationId}:${idempotencyKey}`);
    if (!result.purchased) {
      db.prepare("UPDATE economy_shop_purchase_confirmations SET status = 'expired' WHERE confirmation_id = ? AND status = 'confirmed'").run(confirmationId);
      return result;
    }
    return { ...result, confirmationId };
  })();
}

function cancelShopPurchase(db, confirmationId, userId, now = new Date()) {
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  const result = db.prepare("UPDATE economy_shop_purchase_confirmations SET status = 'cancelled', completed_at = ? WHERE confirmation_id = ? AND user_id = ? AND status = 'pending'")
    .run(nowIso, confirmationId, userId);
  return result.changes > 0;
}

function adjustPlayerBalance(db, actorId, userId, amount, reason, now = new Date().toISOString()) {
  if (!Number.isSafeInteger(amount) || amount === 0) throw new Error('Adjustment amount must be a nonzero whole number.');
  if (!reason?.trim()) throw new Error('A reason is required for balance adjustments.');
  return db.transaction(() => {
    const account = ensureEconomyAccount(db, userId, now);
    const nextWallet = account.wallet_balance + amount;
    if (nextWallet < 0) throw new Error('A player balance cannot go below zero.');
    if (!Number.isSafeInteger(nextWallet)) throw new Error('This adjustment exceeds the safe account balance limit.');
    db.prepare('UPDATE economy_accounts SET wallet_balance = ? WHERE user_id = ?').run(nextWallet, userId);
    recordEconomyTransaction(db, {
      userId,
      type: amount > 0 ? 'admin_credit' : 'admin_debit',
      amount: Math.abs(amount),
      walletAfter: nextWallet,
      bankAfter: account.bank_balance,
      description: `${reason} • staff ${actorId}`,
      now,
    });
    recordEconomyAudit(db, { actorId, targetId: userId, action: 'balance_adjusted', reason, previousValue: String(account.wallet_balance), newValue: String(nextWallet), now });
    return { userId, walletAfter: nextWallet, amount, reason };
  })();
}

function getEconomyLeaderboard(db, limit = 10, ranking = 'wealth') {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Leaderboard limit must be from 1 to 100.');
  const rankingExpressions = {
    wealth: 'wallet_balance + bank_balance',
    wallet: 'wallet_balance',
    bank: 'bank_balance',
    earnings: 'lifetime_earnings',
  };
  const rankingExpression = rankingExpressions[ranking];
  if (!rankingExpression) throw new Error('Choose wealth, wallet, bank, or earnings for the leaderboard.');
  return db.prepare(`
    SELECT user_id, wallet_balance, bank_balance, lifetime_earnings
    FROM economy_accounts
      ORDER BY ${rankingExpression} DESC, lifetime_earnings DESC, user_id ASC
    LIMIT ?
  `).all(limit);
}

function getEconomyTransactions(db, userId = null, limit = 25, offset = 0) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100
    || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Transaction page bounds are invalid.');
  if (userId) {
    return db.prepare('SELECT * FROM economy_transactions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?').all(userId, limit, offset);
  }
  return db.prepare('SELECT * FROM economy_transactions ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?').all(limit, offset);
}

function cashDropComponents(dropId, claimedBy = null) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:drop:claim:${dropId}`).setLabel(claimedBy ? 'Claimed' : 'Claim Cash Drop')
      .setEmoji(claimedBy ? '✅' : '💵').setStyle(claimedBy ? ButtonStyle.Danger : ButtonStyle.Success).setDisabled(Boolean(claimedBy)),
  )];
}

function claimedCashDropEmbed(drop) {
  const claimant = drop.claimed_by ? `<@${drop.claimed_by}>` : 'A player';
  return makeEmbed(config.EMBED_COLORS.error, '💵 Cash Drop Claimed',
    `This cash drop is no longer available.\n\n**Claimed by:** ${claimant}\n**Reward:** ${formatCurrency(drop.amount)}\n**Claimed:** <t:${Math.floor(new Date(drop.claimed_at).getTime() / 1000)}:R>`);
}

async function updateClaimedCashDropMessage(client, db, drop) {
  if (!drop?.message_id || !drop.channel_id || !drop.claimed_by || drop.claimed_message_updated_at) return false;
  try {
    const channel = await client.channels.fetch(drop.channel_id);
    const message = channel?.isTextBased() ? await channel.messages.fetch(drop.message_id) : null;
    if (!message) return false;
    await message.edit({
      embeds: [claimedCashDropEmbed(drop)],
      components: cashDropComponents(drop.drop_id, drop.claimed_by),
      allowedMentions: { users: [drop.claimed_by] },
    });
    db.prepare('UPDATE economy_cash_drops SET claimed_message_updated_at = ? WHERE drop_id = ? AND claimed_by = ?')
      .run(new Date().toISOString(), drop.drop_id, drop.claimed_by);
    return true;
  } catch (error) {
    console.error(`Could not update claimed cash drop ${drop.drop_id}:`, error.message);
    return false;
  }
}

async function reconcileClaimedCashDropMessages(client, db) {
  const pendingUpdates = db.prepare("SELECT * FROM economy_cash_drops WHERE status = 'claimed' AND claimed_by IS NOT NULL AND claimed_message_updated_at IS NULL ORDER BY claimed_at").all();
  let updated = 0;
  for (const drop of pendingUpdates) {
    if (await updateClaimedCashDropMessage(client, db, drop)) updated += 1;
  }
  return updated;
}

function createManualEconomyCashDrop(db, { channelId, amount, maxClaims, lifetimeMinutes, actorId }, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Cash drop time is invalid.');
  if (!validId(channelId) || !Number.isSafeInteger(amount) || amount < 1 || amount > ECONOMY_MAX_BALANCE
    || !Number.isSafeInteger(maxClaims) || maxClaims < 1 || maxClaims > 100
    || !Number.isSafeInteger(lifetimeMinutes) || lifetimeMinutes < 1 || lifetimeMinutes > 1440) {
    throw new Error('Cash drop channel, amount, claim limit, or lifetime is invalid.');
  }
  const nowIso = nowDate.toISOString();
  const dropId = randomUUID();
  db.transaction(() => {
    db.prepare(`
      INSERT INTO economy_cash_drops (drop_id, channel_id, amount, max_claims, status, created_at, expires_at)
      VALUES (?, ?, ?, ?, 'pending', ?, ?)
    `).run(dropId, channelId, amount, maxClaims, nowIso, new Date(nowDate.getTime() + lifetimeMinutes * 60_000).toISOString());
    recordEconomyAudit(db, {
      actorId,
      action: 'cash_drop_created',
      newValue: JSON.stringify({ amount, maxClaims, lifetimeMinutes, channelId, manual: true }),
      now: nowIso,
    });
  })();
  return db.prepare('SELECT * FROM economy_cash_drops WHERE drop_id = ?').get(dropId);
}

function claimEconomyCashDrop(db, dropId, userId, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Cash drop claim time is invalid.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    const drop = db.prepare('SELECT * FROM economy_cash_drops WHERE drop_id = ?').get(dropId);
    if (!drop) return { claimed: false, reason: 'missing' };
    if (drop.status !== 'open') return { claimed: false, reason: 'closed' };
    if (drop.expires_at <= nowIso) {
      db.prepare("UPDATE economy_cash_drops SET status = 'expired' WHERE drop_id = ? AND status = 'open'").run(dropId);
      return { claimed: false, reason: 'expired' };
    }
    if (db.prepare('SELECT 1 FROM economy_cash_drop_claims WHERE drop_id = ? AND user_id = ?').get(dropId, userId)) {
      return { claimed: false, reason: 'duplicate' };
    }
    const account = ensureEconomyAccount(db, userId, nowIso);
    const walletAfter = account.wallet_balance + drop.amount;
    const lifetimeAfter = account.lifetime_earnings + drop.amount;
    if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
      throw new Error('Cash drop would exceed the safe account balance limit. Contact management.');
    }
    const updated = db.prepare(`
      UPDATE economy_cash_drops
      SET claim_count = claim_count + 1, status = 'claimed', claimed_by = ?, claimed_at = ?
      WHERE drop_id = ? AND status = 'open' AND expires_at > ? AND claim_count = 0
    `).run(userId, nowIso, dropId, nowIso);
    if (!updated.changes) return { claimed: false, reason: 'closed' };
    db.prepare('INSERT INTO economy_cash_drop_claims (drop_id, user_id, amount, claimed_at) VALUES (?, ?, ?, ?)')
      .run(dropId, userId, drop.amount, nowIso);
    db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
      .run(walletAfter, lifetimeAfter, userId);
    recordEconomyTransaction(db, {
      userId,
      type: 'cash_drop',
      amount: drop.amount,
      walletAfter,
      bankAfter: account.bank_balance,
      description: `Cash drop ${dropId}`,
      now: nowIso,
    });
    return { claimed: true, amount: drop.amount, walletAfter, claimCount: drop.claim_count + 1, maxClaims: drop.max_claims, dropId };
  })();
}

async function postPendingCashDrop(client, db, drop, processedAt) {
  let channel;
  try {
    channel = await client.channels.fetch(drop.channel_id);
    if (!channel?.isTextBased() || !channel.send) return { posted: false, reason: 'channel' };
    const message = await channel.send({
      embeds: [makeEmbed(getEconomySettings(db).panelColor, '💵 GV GR Cash Drop',
        `A cash drop is available! The first player to claim receives **${formatCurrency(drop.amount, getEconomySettings(db).currencyName)}**.\nExpires <t:${Math.floor(new Date(drop.expires_at).getTime() / 1000)}:R>.`)],
      components: cashDropComponents(drop.drop_id),
    });
    db.transaction(() => {
      db.prepare("UPDATE economy_cash_drops SET message_id = ?, status = 'open' WHERE drop_id = ? AND status = 'pending'")
        .run(message.id, drop.drop_id);
      if (drop.schedule_key) {
        const currentNextAt = Date.parse(getConfigValue(db, 'ECONOMY_CASH_DROP_NEXT_AT'));
        const nextAfterPost = processedAt.getTime() + getEconomySettings(db).cashDropIntervalMinutes * 60_000;
        if (!Number.isFinite(currentNextAt) || currentNextAt < nextAfterPost) {
          setConfigValue(db, 'ECONOMY_CASH_DROP_NEXT_AT', new Date(nextAfterPost).toISOString());
        }
      }
    })();
    return { posted: true, dropId: drop.drop_id, messageId: message.id };
  } catch (error) {
    console.error('Could not post Economy Cash Drop:', error.message);
    return { posted: false, reason: 'post', error };
  }
}

async function processEconomyCashDrops(client, db, now = new Date()) {
  const settings = getEconomySettings(db);
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Cash drop scheduler time is invalid.');
  const nowIso = nowDate.toISOString();
  await reconcileClaimedCashDropMessages(client, db);
  db.prepare("UPDATE economy_cash_drops SET status = 'expired' WHERE status = 'open' AND expires_at <= ?").run(nowIso);

  let pending = db.prepare("SELECT * FROM economy_cash_drops WHERE status = 'pending' ORDER BY created_at LIMIT 1").get();
  if (pending && pending.expires_at <= nowIso) {
    db.prepare("UPDATE economy_cash_drops SET status = 'expired' WHERE drop_id = ? AND status = 'pending'").run(pending.drop_id);
    pending = db.prepare("SELECT * FROM economy_cash_drops WHERE status = 'pending' AND expires_at > ? ORDER BY created_at LIMIT 1").get(nowIso);
  }
  if (!pending) {
    if (!settings.cashDropsEnabled) return { created: false, reason: 'disabled' };
    if (!validId(settings.cashDropChannelId)) return { created: false, reason: 'channel' };
    const intervalMinutes = settings.cashDropIntervalMinutes;
    if (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440
      || !Number.isSafeInteger(settings.cashDropAmount) || settings.cashDropAmount < 1
      || !Number.isSafeInteger(settings.cashDropMaxClaims) || settings.cashDropMaxClaims < 1
      || !Number.isSafeInteger(settings.cashDropLifetimeMinutes) || settings.cashDropLifetimeMinutes < 1) {
      return { created: false, reason: 'settings' };
    }
    const intervalMs = intervalMinutes * 60_000;
    let scheduledAt = getConfigValue(db, 'ECONOMY_CASH_DROP_NEXT_AT');
    const scheduledTime = scheduledAt ? Date.parse(scheduledAt) : nowDate.getTime();
    if (!Number.isFinite(scheduledTime)) scheduledAt = nowIso;
    else if (nowDate.getTime() < scheduledTime) return { created: false, reason: 'not-due', nextAt: scheduledAt };
    const dueTime = Date.parse(scheduledAt) || nowDate.getTime();
    const nextTime = nowDate.getTime() + intervalMs;
    const dropId = randomUUID();
    const expiresAt = new Date(nowDate.getTime() + settings.cashDropLifetimeMinutes * 60_000).toISOString();
    db.transaction(() => {
      db.prepare(`
        INSERT INTO economy_cash_drops (drop_id, schedule_key, channel_id, amount, max_claims, status, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(dropId, new Date(dueTime).toISOString(), settings.cashDropChannelId, settings.cashDropAmount, settings.cashDropMaxClaims, nowIso, expiresAt);
      setConfigValue(db, 'ECONOMY_CASH_DROP_NEXT_AT', new Date(nextTime).toISOString());
    })();
    pending = db.prepare('SELECT * FROM economy_cash_drops WHERE drop_id = ?').get(dropId);
  }
  return postPendingCashDrop(client, db, pending, nowDate);
}

function claimWorkReward(db, userId, settings, now = new Date(), job = null) {
  const invalid = validateWorkSettings(settings);
  if (invalid) throw new Error(invalid);
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Work claim time is invalid.');
  const nowIso = nowDate.toISOString();
  const cooldownMinutes = job?.cooldownMinutes ?? settings.cooldownMinutes;
  if (!Number.isSafeInteger(cooldownMinutes) || cooldownMinutes < 1 || cooldownMinutes > 10080) {
    throw new Error('Job cooldown must be between 1 minute and 7 days.');
  }
  const cooldownMs = cooldownMinutes * 60_000;
  if (job && (job.enabled === false || job.available === false)) {
    throw new Error('This Town Job is currently unavailable.');
  }
  if (job && !validId(job.roleId)) throw new Error('This Town Job configuration is invalid.');
  return db.transaction(() => {
    const account = ensureEconomyAccount(db, userId, nowIso);
    const lastWorkAt = job?.cooldownMinutes != null
      ? db.prepare(`
        SELECT created_at FROM economy_transactions
        WHERE user_id = ? AND job_role_id = ? AND type = 'work'
        ORDER BY created_at DESC LIMIT 1
      `).get(userId, job.roleId)?.created_at
      : account.last_work_at;
    if (lastWorkAt) {
      const lastWorkTime = Date.parse(lastWorkAt);
      if (Number.isFinite(lastWorkTime)) {
        const nextWorkTime = lastWorkTime + cooldownMs;
        if (nowDate.getTime() < nextWorkTime) {
          return { claimed: false, nextClaimAt: new Date(nextWorkTime).toISOString(), account };
        }
      }
    }
    const reward = randomInt(settings.minimumReward, settings.maximumReward + 1);
    const walletBalance = account.wallet_balance + reward;
    const lifetimeEarnings = account.lifetime_earnings + reward;
    if (!Number.isSafeInteger(walletBalance) || !Number.isSafeInteger(lifetimeEarnings)) {
      throw new Error('This reward would exceed the safe account balance limit. Contact management.');
    }
    db.prepare(`
      UPDATE economy_accounts
      SET wallet_balance = ?, lifetime_earnings = ?, last_work_at = ?
      WHERE user_id = ?
    `).run(walletBalance, lifetimeEarnings, nowIso, userId);
    db.prepare(`
      INSERT INTO economy_transactions (id, user_id, type, amount, wallet_after, bank_after, created_at, metadata_json, job_role_id)
      VALUES (?, ?, 'work', ?, ?, ?, ?, '{}', ?)
    `).run(randomUUID(), userId, reward, walletBalance, account.bank_balance, nowIso, job?.roleId ?? null);
    return {
      claimed: true,
      reward,
      nextClaimAt: new Date(nowDate.getTime() + cooldownMs).toISOString(),
      account: db.prepare('SELECT * FROM economy_accounts WHERE user_id = ?').get(userId),
    };
  })();
}

function walletEmbed(account, username, settings) {
  return makeEmbed(settings.panelColor, `💳 ${username}'s GV GR Wallet`,
    `Account opened <t:${Math.floor(new Date(account.created_at).getTime() / 1000)}:D> • balances are private to you.`)
    .addFields(
      { name: '👛 Wallet', value: formatCurrency(account.wallet_balance, settings.currencyName), inline: true },
      { name: '🏦 Bank', value: formatCurrency(account.bank_balance, settings.currencyName), inline: true },
      { name: '📈 Lifetime Earnings', value: formatCurrency(account.lifetime_earnings, settings.currencyName), inline: true },
      { name: '🛍️ Total Spent', value: formatCurrency(account.total_spent, settings.currencyName), inline: true },
      { name: '💸 Total Transferred', value: formatCurrency(account.total_transferred, settings.currencyName), inline: true },
    )
    .setFooter({ text: 'GV GR • Virtual economy' });
}

function economyPanelEmbed(settings) {
  const dropInfo = settings.cashDropsEnabled
    ? `Every ${settings.cashDropIntervalMinutes} min • ${formatCurrency(settings.cashDropAmount, settings.currencyName)} • up to ${settings.cashDropMaxClaims} claim${settings.cashDropMaxClaims === 1 ? '' : 's'}`
    : 'Cash drops are currently paused.';
  return makeEmbed(settings.panelColor, '💰 GV GR • COMMUNITY ECONOMY',
    'Earn, save, transfer, shop, and play. Personal balances and transaction history stay private.')
    .addFields(
      { name: '💼 Earn', value: `Town Jobs: ${formatCurrency(settings.minimumReward, settings.currencyName)}–${formatCurrency(settings.maximumReward, settings.currencyName)} every ${settings.cooldownMinutes} min.\nDelivery Rush: ${formatCurrency(settings.deliveryMinimumReward, settings.currencyName)}–${formatCurrency(settings.deliveryMaximumReward * 2, settings.currencyName)}.`, inline: true },
      { name: '🏦 Banking', value: 'Private wallet and bank access, deposits, withdrawals, and confirmed player-to-player transfers.', inline: true },
      { name: '🛍️ Shopping', value: 'Browse the shop and review your inventory.', inline: true },
      { name: '🎮 Games', value: 'Blackjack • Coin Flip • Roulette • Chicken Road • Dice Duel • Scratch Card • Lucky Slots • Mines • Lucky Draw', inline: true },
      { name: '🎁 Rewards', value: `Daily reward: ${formatCurrency(settings.dailyReward, settings.currencyName)} every ${settings.dailyRewardCooldownHours} hours.\nCash drops: ${dropInfo}`, inline: true },
      { name: '🏆 Progress', value: 'Open the leaderboard or browse your private transaction history.', inline: true },
      { name: '🎫 Tickets', value: 'View outstanding citations and pay approved fines from your wallet.', inline: true },
    )
    .setFooter({ text: 'GV GR • Virtual currency only' });
}

function economyPanelComponents() {
  return [
    new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gv:economy:wallet').setLabel('Open Wallet').setEmoji('💳').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('gv:economy:work').setLabel('Earn Pay').setEmoji('💼').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('gv:economy:bank').setLabel('Banking').setEmoji('🏦').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:shop').setLabel('Browse Shop').setEmoji('🛍️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:leaderboard').setLabel('Top Players').setEmoji('🏆').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('gv:economy:games').setLabel('Games Arcade').setEmoji('🎮').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('gv:economy:transactions').setLabel('Transaction Log').setEmoji('📜').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:transfer').setLabel('Transfer Funds').setEmoji('💸').setStyle(ButtonStyle.Success),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('gv:economy:daily').setLabel('Claim Daily').setEmoji('🎁').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:delivery:start').setLabel('Delivery Run').setEmoji('🚗').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('gv:economy:inventory').setLabel('My Inventory').setEmoji('🎒').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:tickets').setLabel('Pay Citation').setEmoji('🎫').setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function economyDailyPanelEmbed(settings) {
  return makeEmbed(settings.panelColor, '💰 GV GR • DAILY ECONOMY',
    'Your money, the shop, and the Games Arcade.')
    .setFooter({ text: 'GV GR • Virtual currency' });
}

function economyDailyPanelComponents() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gv:economy:wallet').setLabel('Open Wallet').setEmoji('💳').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('gv:economy:games').setLabel('Games Arcade').setEmoji('🎮').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('gv:economy:shop').setLabel('Browse Shop').setEmoji('🛍️').setStyle(ButtonStyle.Success),
  )];
}

function splitPanelText(content) {
  const displays = [];
  let remaining = content;
  while (remaining.length > 3900) {
    let splitAt = remaining.lastIndexOf('\n', 3899);
    if (splitAt < 1) splitAt = 3900;
    if (splitAt < remaining.length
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

function economyPanelPayloadFromEmbed(embed, components, accentColor, {
  includeImage = false,
  imagePosition = 'top',
  headerImageUrl = '',
  headerImageAltText = '',
  imageDividerEnabled = false,
  buttonDividerEnabled = true,
} = {}) {
  const sections = [
    embed.data.author?.name ? `-# ${embed.data.author.name}` : '',
    `## ${embed.data.title || 'GV GR Economy'}`,
    embed.data.description || '',
    ...(embed.data.fields ?? []).map((field) => `**${field.name}**\n${field.value}`),
    embed.data.footer?.text ? `-# ${embed.data.footer.text}` : '',
  ].filter(Boolean);
  const textParts = splitPanelText(sections.join('\n\n'));
  if (textParts.length > 6) throw new Error('Economy panel text is too long to fit in the Components V2 panel. Reduce its description or custom sections.');
  const container = new ContainerBuilder().setAccentColor(embed.data.color ?? accentColor);
  const imageUrl = headerImageUrl || (includeImage ? embed.data.image?.url : '');
  const addImage = () => {
    if (!imageUrl) return;
    const image = new MediaGalleryItemBuilder().setURL(imageUrl);
    if (headerImageAltText) image.setDescription(headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
  };
  if (imagePosition !== 'bottom') {
    addImage();
    if (imageUrl && imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }
  }
  for (const text of textParts) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }
  if (imagePosition === 'bottom') {
    addImage();
    if (imageUrl && imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }
  }
  if (buttonDividerEnabled) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true)
      .setSpacing(SeparatorSpacingSize.Small));
  }
  for (const row of components) container.addActionRowComponents(row);
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function economyEphemeralPanelPayload(embed, components, accentColor, options) {
  return { ...economyPanelPayloadFromEmbed(embed, components, accentColor, options), ephemeral: true };
}

function economyStatusPanel(title, description, color) {
  return economyPanelPayloadFromEmbed(makeEmbed(color, title, description), [], color);
}

function economyPanelPayload(settings, db, variables = {}) {
  const customized = applyPanelCustomization(db, 'economy', economyPanelEmbed(settings), economyPanelComponents(), {
    currency: settings.currencyName,
    ...variables,
  });
  const panel = getPanelEditorConfig(db, 'economy');
  const payload = economyPanelPayloadFromEmbed(customized.embed, customized.components, settings.panelColor, {
    includeImage: true,
    imagePosition: panel.headerImagePosition,
    headerImageUrl: panel.headerImageUrl,
    headerImageAltText: panel.headerImageAltText,
    imageDividerEnabled: panel.imageDividerEnabled,
    buttonDividerEnabled: panel.buttonDividerEnabled,
  });
  return applyPanelButtonPosition(payload, panel.buttonPosition, panel);
}

function economyDailyPanelPayload(settings, db, variables = {}) {
  const customized = applyPanelCustomization(db, 'economy_daily', economyDailyPanelEmbed(settings), economyDailyPanelComponents(), {
    currency: settings.currencyName,
    ...variables,
  });
  const panel = getPanelEditorConfig(db, 'economy_daily');
  const payload = economyPanelPayloadFromEmbed(customized.embed, customized.components, settings.panelColor, {
    includeImage: true,
    imagePosition: panel.headerImagePosition,
    headerImageUrl: panel.headerImageUrl,
    headerImageAltText: panel.headerImageAltText,
    imageDividerEnabled: panel.imageDividerEnabled,
    buttonDividerEnabled: panel.buttonDividerEnabled,
  });
  return applyPanelButtonPosition(payload, panel.buttonPosition, panel);
}

const deliveryScenarios = [
  'A hot meal needs to reach a family across town before it gets cold.',
  'A small parcel is due downtown before the rain starts.',
  'A customer is waiting for groceries near the Greenville countryside.',
  'A late-night order needs a careful trip through the city.',
  'A delivery has to cross town while traffic is building.',
];

const deliveryRoutes = {
  fast: { label: 'Fast Route', failure: 20, delayed: 40, successful: 85 },
  safe: { label: 'Safe Route', failure: 10, delayed: 30, successful: 90 },
  shortcut: { label: 'Shortcut', failure: 30, delayed: 45, successful: 85 },
};
const deliveryGameLifetimeMs = 5 * 60 * 1000;

function resolveDeliveryOutcome(route, roll) {
  const routeSettings = deliveryRoutes[route];
  if (!routeSettings || !Number.isInteger(roll) || roll < 0 || roll > 99) return null;
  if (roll < routeSettings.failure) return 'failed';
  if (roll < routeSettings.delayed) return 'delayed';
  if (roll < routeSettings.successful) return 'successful';
  return 'bonus';
}

function rewardForDeliveryOutcome(outcome, settings, rewardRandomInt = randomInt) {
  if (outcome === 'failed') return 0;
  if (outcome === 'successful') return rewardRandomInt(settings.deliveryMinimumReward, settings.deliveryMaximumReward + 1);
  if (outcome === 'bonus') return rewardRandomInt(settings.deliveryMaximumReward + 1, settings.deliveryMaximumReward * 2 + 1);
  if (outcome === 'delayed') {
    const upperBound = Math.max(2, Math.floor(settings.deliveryMinimumReward / 2) + 1);
    return rewardRandomInt(1, upperBound);
  }
  throw new Error('Unknown Delivery Rush result.');
}

function startDeliveryGame(db, userId, settings, now = new Date(), scenarioPicker = randomInt) {
  const invalid = validateDeliverySettings(settings);
  if (invalid) throw new Error(invalid);
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Delivery Rush start time is invalid.');
  const nowIso = nowDate.toISOString();
  const cooldownMs = settings.deliveryCooldownMinutes * 60_000;
  try {
    return db.transaction(() => {
      ensureEconomyAccount(db, userId, nowIso);
      db.prepare(`
        UPDATE economy_delivery_games SET status = 'expired'
        WHERE user_id = ? AND status = 'active' AND expires_at <= ?
      `).run(userId, nowIso);
      const active = db.prepare("SELECT game_id, scenario, expires_at FROM economy_delivery_games WHERE user_id = ? AND status = 'active'")
        .get(userId);
      if (active) {
        return {
          started: false,
          reason: 'active',
          gameId: active.game_id,
          scenario: active.scenario,
          expiresAt: active.expires_at,
        };
      }

      const cooldown = db.prepare('SELECT last_started_at FROM economy_delivery_cooldowns WHERE user_id = ?').get(userId);
      if (cooldown) {
        const nextStartAt = Date.parse(cooldown.last_started_at) + cooldownMs;
        if (Number.isFinite(nextStartAt) && nowDate.getTime() < nextStartAt) {
          return { started: false, reason: 'cooldown', nextStartAt: new Date(nextStartAt).toISOString() };
        }
      }

      const gameId = randomUUID();
      const scenario = deliveryScenarios[scenarioPicker(deliveryScenarios.length)];
      const expiresAt = new Date(nowDate.getTime() + deliveryGameLifetimeMs).toISOString();
      db.prepare(`
        INSERT INTO economy_delivery_games (game_id, user_id, scenario, status, created_at, expires_at)
        VALUES (?, ?, ?, 'active', ?, ?)
      `).run(gameId, userId, scenario, nowIso, expiresAt);
      db.prepare(`
        INSERT INTO economy_delivery_cooldowns (user_id, last_started_at) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET last_started_at = excluded.last_started_at
      `).run(userId, nowIso);
      return { started: true, gameId, scenario, expiresAt };
    })();
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return { started: false, reason: 'active' };
    throw error;
  }
}

function makeDeliveryGameComponents(gameId) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:delivery:choose:${gameId}:fast`).setLabel('Fast Route').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`gv:economy:delivery:choose:${gameId}:safe`).setLabel('Safe Route').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`gv:economy:delivery:choose:${gameId}:shortcut`).setLabel('Shortcut').setStyle(ButtonStyle.Secondary),
  )];
}

function deliveryGamePayload(game) {
  const expiresAt = game.expiresAt ?? game.expires_at;
  return {
    embeds: [makeEmbed(config.EMBED_COLORS.info, '🚗 Delivery Rush',
      `${game.scenario}\n\nChoose a route below. This game expires <t:${Math.floor(new Date(expiresAt).getTime() / 1000)}:R>.`)],
    components: makeDeliveryGameComponents(game.gameId ?? game.game_id),
  };
}

function deliveryResult(game, route, resultType, reward, walletBalance, settings) {
  const titles = {
    successful: '✅ Delivery Complete',
    bonus: '🌟 Bonus Delivery!',
    delayed: '⏱️ Delivery Delayed',
    failed: '🚧 Delivery Failed',
  };
  const outcomeText = {
    successful: 'You made the delivery on time.',
    bonus: 'You made the delivery quickly and earned a bonus.',
    delayed: 'The delivery arrived late, so the reward is smaller.',
    failed: 'The delivery could not be completed. No money was awarded.',
  };
  return makeEmbed(resultType === 'failed' ? config.EMBED_COLORS.error : config.EMBED_COLORS.active,
    titles[resultType], `${game.scenario}\n\n**Route:** ${deliveryRoutes[route].label}\n${outcomeText[resultType]}\n**Reward:** ${formatCurrency(reward, settings.currencyName)}${walletBalance === null ? '' : `\n**Wallet:** ${formatCurrency(walletBalance, settings.currencyName)}`}`)
    .setFooter({ text: 'GV GR • Delivery Rush' });
}

function resolveDeliveryGame(db, userId, gameId, route, settings, now = new Date(), outcomeRoll = () => randomInt(100), rewardRandomInt = randomInt) {
  const invalid = validateDeliverySettings(settings);
  if (invalid) throw new Error(invalid);
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error('Delivery Rush result time is invalid.');
  const nowIso = nowDate.toISOString();
  return db.transaction(() => {
    const game = db.prepare('SELECT * FROM economy_delivery_games WHERE game_id = ?').get(gameId);
    if (!game) return { completed: false, reason: 'missing' };
    if (game.user_id !== userId) return { completed: false, reason: 'owner' };
    if (game.status !== 'active') return { completed: false, reason: 'resolved' };
    if (game.expires_at <= nowIso) {
      db.prepare("UPDATE economy_delivery_games SET status = 'expired' WHERE game_id = ? AND status = 'active'").run(gameId);
      return { completed: false, reason: 'expired' };
    }
    if (!deliveryRoutes[route]) return { completed: false, reason: 'route' };

    const resultType = resolveDeliveryOutcome(route, outcomeRoll());
    const reward = rewardForDeliveryOutcome(resultType, settings, rewardRandomInt);
    const claimed = db.prepare(`
      UPDATE economy_delivery_games
      SET status = 'completed', route = ?, result_type = ?, reward = ?, resolved_at = ?
      WHERE game_id = ? AND user_id = ? AND status = 'active' AND expires_at > ?
    `).run(route, resultType, reward, nowIso, gameId, userId, nowIso);
    if (!claimed.changes) return { completed: false, reason: 'resolved' };

    let walletBalance = null;
    if (reward > 0) {
      const account = ensureEconomyAccount(db, userId, nowIso);
      walletBalance = account.wallet_balance + reward;
      const lifetimeEarnings = account.lifetime_earnings + reward;
      if (!Number.isSafeInteger(walletBalance) || !Number.isSafeInteger(lifetimeEarnings)) {
        throw new Error('This reward would exceed the safe account balance limit. Contact management.');
      }
      db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
        .run(walletBalance, lifetimeEarnings, userId);
      db.prepare(`
        INSERT INTO economy_transactions (id, user_id, type, amount, wallet_after, bank_after, created_at, metadata_json)
        VALUES (?, ?, 'delivery_rush', ?, ?, ?, ?, ?)
      `).run(randomUUID(), userId, reward, walletBalance, account.bank_balance, nowIso, JSON.stringify({
        gameId,
        scenario: game.scenario,
        route,
        resultType,
      }));
    }
    return { completed: true, game, route, resultType, reward, walletBalance };
  })();
}

async function configureEconomy(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const options = interaction.options;
  const current = getEconomySettings(ctx.db);
  const channel = options.getChannel('channel');
  const minimumReward = options.getInteger('minimum-reward') ?? current.minimumReward;
  const maximumReward = options.getInteger('maximum-reward') ?? current.maximumReward;
  const cooldownMinutes = options.getInteger('cooldown-minutes') ?? current.cooldownMinutes;
  const deliveryMinimumReward = options.getInteger('delivery-minimum') ?? current.deliveryMinimumReward;
  const deliveryMaximumReward = options.getInteger('delivery-maximum') ?? current.deliveryMaximumReward;
  const deliveryCooldownMinutes = options.getInteger('delivery-cooldown-minutes') ?? current.deliveryCooldownMinutes;
  const maximumBet = options.getInteger('maximum-bet') ?? current.maximumBet;
  const dropChannel = options.getChannel('drop-channel');
  const victoryChannel = options.getChannel('victory-channel');
  const purchaseLogChannel = options.getChannel('purchase-log-channel');
  const dropAmount = options.getInteger('drop-amount') ?? current.cashDropAmount;
  const dropClaims = options.getInteger('drop-claims') ?? current.cashDropMaxClaims;
  const dropInterval = options.getInteger('drop-interval-minutes') ?? current.cashDropIntervalMinutes;
  const dropLifetime = options.getInteger('drop-lifetime-minutes') ?? current.cashDropLifetimeMinutes;
  const dropsEnabled = options.getBoolean?.('drop-enabled');
  const panelColorInput = options.getString?.('panel-color');
  const shopColorInput = options.getString?.('shop-color');
  const settingsError = validateWorkSettings({ minimumReward, maximumReward, cooldownMinutes });
  if (settingsError) return interaction.reply({ content: settingsError, ephemeral: true });
  const deliveryError = validateDeliverySettings({ deliveryMinimumReward, deliveryMaximumReward, deliveryCooldownMinutes });
  if (deliveryError) return interaction.reply({ content: deliveryError, ephemeral: true });
  if (!Number.isSafeInteger(maximumBet) || maximumBet < 1 || maximumBet > ECONOMY_MAX_BALANCE) {
    return interaction.reply({ content: 'Maximum game wager must be from 1 to 1,000,000,000.', ephemeral: true });
  }
  if (!Number.isSafeInteger(dropAmount) || dropAmount < 1 || dropAmount > ECONOMY_MAX_BALANCE
    || !Number.isSafeInteger(dropClaims) || dropClaims < 1 || dropClaims > 100
    || !Number.isSafeInteger(dropInterval) || dropInterval < 1 || dropInterval > 1440
    || !Number.isSafeInteger(dropLifetime) || dropLifetime < 1 || dropLifetime > 1440) {
    return interaction.reply({ content: 'Cash drop amount, claims, interval, or lifetime is outside the allowed range.', ephemeral: true });
  }
  const parseColor = (value) => value == null ? null : (/^#?[0-9a-f]{6}$/i.test(value) ? Number.parseInt(value.replace(/^#/, ''), 16) : NaN);
  const panelColor = parseColor(panelColorInput);
  const shopColor = parseColor(shopColorInput);
  if (Number.isNaN(panelColor) || Number.isNaN(shopColor)) {
    return interaction.reply({ content: 'Colors must be six-digit HEX values such as #1F7AE0.', ephemeral: true });
  }
  const changes = [];
  if (channel) changes.push(['ECONOMY_PANEL_CHANNEL_ID', channel.id]);
  if (dropChannel) changes.push(['ECONOMY_CASH_DROP_CHANNEL_ID', dropChannel.id]);
  if (victoryChannel) changes.push(['ECONOMY_VICTORY_CHANNEL_ID', victoryChannel.id]);
  if (purchaseLogChannel) changes.push(['ECONOMY_PURCHASE_LOG_CHANNEL_ID', purchaseLogChannel.id]);
  if (options.getInteger('minimum-reward') !== null) changes.push(['ECONOMY_WORK_MIN_REWARD', minimumReward]);
  if (options.getInteger('maximum-reward') !== null) changes.push(['ECONOMY_WORK_MAX_REWARD', maximumReward]);
  if (options.getInteger('cooldown-minutes') !== null) changes.push(['ECONOMY_WORK_COOLDOWN_MINUTES', cooldownMinutes]);
  if (options.getInteger('delivery-minimum') !== null) changes.push(['ECONOMY_DELIVERY_MIN_REWARD', deliveryMinimumReward]);
  if (options.getInteger('delivery-maximum') !== null) changes.push(['ECONOMY_DELIVERY_MAX_REWARD', deliveryMaximumReward]);
  if (options.getInteger('delivery-cooldown-minutes') !== null) changes.push(['ECONOMY_DELIVERY_COOLDOWN_MINUTES', deliveryCooldownMinutes]);
  if (options.getInteger('maximum-bet') !== null) changes.push(['ECONOMY_GAME_MAX_BET', maximumBet]);
  if (options.getInteger('drop-amount') !== null) changes.push(['ECONOMY_CASH_DROP_AMOUNT', dropAmount]);
  if (options.getInteger('drop-claims') !== null) changes.push(['ECONOMY_CASH_DROP_MAX_CLAIMS', dropClaims]);
  if (options.getInteger('drop-interval-minutes') !== null) changes.push(['ECONOMY_CASH_DROP_INTERVAL_MINUTES', dropInterval]);
  if (options.getInteger('drop-lifetime-minutes') !== null) changes.push(['ECONOMY_CASH_DROP_LIFETIME_MINUTES', dropLifetime]);
  if (typeof dropsEnabled === 'boolean') changes.push(['ECONOMY_CASH_DROPS_ENABLED', dropsEnabled]);
  if (panelColor !== null) changes.push(['ECONOMY_PANEL_COLOR', panelColor]);
  if (shopColor !== null) changes.push(['ECONOMY_SHOP_COLOR', shopColor]);
  if (!changes.length) return interaction.reply({ content: 'Provide a panel, cash drop, victory, or purchase-log channel, or at least one economy setting to configure.', ephemeral: true });
  ctx.db.transaction(() => {
    for (const [key, value] of changes) setConfigValue(ctx.db, key, value);
    recordEconomyAudit(ctx.db, { actorId: interaction.user.id, action: 'settings_updated', reason: 'Economy configuration updated', newValue: JSON.stringify(Object.fromEntries(changes)) });
  })();
  return interaction.reply({ content: `Updated Economy settings: ${changes.map(([key]) => `**${key}**`).join(', ')}.`, ephemeral: true });
}

async function publishEconomyPanel(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const settings = getEconomySettings(ctx.db);
  const settingsError = validateWorkSettings(settings);
  if (settingsError) return interaction.reply({ content: settingsError, ephemeral: true });
  if (!validId(settings.channelId)) {
    return interaction.reply({ content: 'Configure the Economy Panel channel with `/economy configure channel:<channel>` first.', ephemeral: true });
  }
  let channel;
  try {
    channel = await interaction.client.channels.fetch(settings.channelId);
  } catch (error) {
    console.error('Could not fetch the Economy Panel channel:', error.message);
  }
  if (!channel?.isTextBased() || !channel.send) {
    return interaction.reply({ content: 'The configured Economy Panel channel is unavailable.', ephemeral: true });
  }
  const guildId = interaction.guildId ?? interaction.guild?.id;
  if (channel.guildId !== guildId) {
    return interaction.reply({ content: 'The configured Economy Panel channel must be in this server. Configure it again with `/economy configure channel:<channel>`.', ephemeral: true });
  }
  let guild = interaction.guild ?? interaction.client.guilds?.cache?.get(guildId);
  if (!guild && interaction.client.guilds?.fetch) {
    try {
      guild = await interaction.client.guilds.fetch(guildId);
    } catch (error) {
      console.error('Could not fetch the server while checking Economy Panel permissions:', error.message);
    }
  }
  let botMember = guild?.members?.me;
  if (!botMember && guild?.members?.fetchMe) {
    try {
      botMember = await guild.members.fetchMe();
    } catch (error) {
      console.error('Could not fetch the bot member while checking Economy Panel permissions:', error.message);
    }
  }
  if (!botMember) {
    return interaction.reply({ content: 'I could not verify my permissions in the Economy Panel channel. Check the bot’s access to this server and try again.', ephemeral: true });
  }
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.reply({ content: 'The bot needs View Channel, Send Messages, and Embed Links permissions in the Economy Panel channel.', ephemeral: true });
  }
  const payload = economyPanelPayload(settings, ctx.db);
  let message;
  let savedMessageId = settings.messageId;
  const header = await ensurePanelHeader(interaction.client, ctx.db, 'economy', channel);
  if (header.created && savedMessageId && settings.messageChannelId === channel.id) {
    try { const previous = await channel.messages.fetch(savedMessageId); if (previous.author?.id === interaction.client.user?.id) await previous.delete(); } catch {}
    setConfigValue(ctx.db, 'ECONOMY_PANEL_MESSAGE_ID', null);
    savedMessageId = null;
  }
  if (settings.messageChannelId === channel.id && validId(savedMessageId)) {
    try {
      const previous = await channel.messages.fetch(savedMessageId);
      message = await previous.edit(payload);
    } catch {
      message = null;
    }
  }
  const refreshed = Boolean(message);
  if (!message) {
    try {
      message = await channel.send(payload);
    } catch (error) {
      console.error('Could not publish the Economy Panel:', error.message);
      return interaction.reply({ content: 'I could not publish the Economy Panel. Check the channel permissions and try again.', ephemeral: true });
    }
  }
  if (!refreshed && validId(settings.messageChannelId) && settings.messageChannelId !== channel.id && validId(savedMessageId)) {
    try {
      const oldChannel = await interaction.client.channels.fetch(settings.messageChannelId);
      const oldMessage = oldChannel?.isTextBased() ? await oldChannel.messages.fetch(savedMessageId) : null;
      if (oldMessage?.author?.id === interaction.client.user?.id) await oldMessage.delete();
    } catch (error) {
      console.error('Could not remove the previous Economy Panel:', error.message);
    }
  }
  setConfigValue(ctx.db, 'ECONOMY_PANEL_MESSAGE_ID', message.id);
  setConfigValue(ctx.db, 'ECONOMY_PANEL_MESSAGE_CHANNEL_ID', channel.id);
  return interaction.reply({ content: `Economy Panel ${refreshed ? 'refreshed' : 'posted'} in <#${channel.id}>.`, ephemeral: true });
}

function easternClock(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

async function sendEconomyDailyPanel(client, db, now = new Date(), { force = false } = {}) {
  const clock = easternClock(now);
  if (!force && (clock.hour < 11 || getConfigValue(db, 'ECONOMY_DAILY_PANEL_LAST_DATE') === clock.date)) {
    return { posted: false, reason: 'not-due' };
  }
  const settings = getEconomySettings(db);
  if (!validId(settings.channelId)) return { posted: false, reason: 'channel' };
  let channel;
  try { channel = await client.channels.fetch(settings.channelId); }
  catch (error) {
    console.error('Could not fetch the daily Economy Panel channel:', error.message);
    return { posted: false, reason: 'channel' };
  }
  if (!channel?.isTextBased() || !channel.send || channel.guildId !== config.SERVER_ID) {
    return { posted: false, reason: 'channel' };
  }
  let guild;
  try { guild = client.guilds?.cache?.get(config.SERVER_ID) ?? await client.guilds?.fetch(config.SERVER_ID); }
  catch { guild = null; }
  if (!guild?.members?.me) return { posted: false, reason: 'permissions' };
  const permissions = channel.permissionsFor(guild.members.me);
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)) {
    return { posted: false, reason: 'permissions' };
  }
  try {
    const message = await channel.send(economyDailyPanelPayload(settings, db));
    setConfigValue(db, 'ECONOMY_DAILY_PANEL_LAST_DATE', clock.date);
    setConfigValue(db, 'ECONOMY_DAILY_PANEL_MESSAGE_CHANNEL_ID', channel.id);
    setConfigValue(db, 'ECONOMY_DAILY_PANEL_MESSAGE_ID', message.id);
    return { posted: true, channelId: channel.id, messageId: message.id, date: clock.date };
  } catch (error) {
    console.error('Could not post the daily Economy Panel:', error.message);
    return { posted: false, reason: 'send' };
  }
}

async function processEconomyDailyPanel(client, db, now = new Date()) {
  return sendEconomyDailyPanel(client, db, now);
}

async function publishEconomyDailyPanel(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const result = await sendEconomyDailyPanel(interaction.client, ctx.db, new Date(), { force: true });
  const messages = {
    channel: 'Configure the Economy Panel channel with `/economy configure channel:<channel>` first.',
    permissions: 'The bot needs View Channel, Send Messages, and Embed Links in the Economy Panel channel.',
    send: 'I could not publish the daily Economy Panel. Check the channel permissions and try again.',
  };
  return interaction.reply({ content: result.posted
    ? `Daily Economy Panel posted in <#${result.channelId}>. The scheduled 11 AM Eastern post is now marked complete for today.`
    : messages[result.reason] ?? 'The Daily Economy Panel could not be published.', ephemeral: true });
}

async function showWallet(interaction, ctx) {
  const settings = getEconomySettings(ctx.db);
  const account = getWallet(ctx.db, interaction.user.id);
  return interaction.reply({ embeds: [walletEmbed(account, interaction.user.username, settings)], ephemeral: true });
}

async function work(interaction, ctx) {
  const settings = getEconomySettings(ctx.db);
  const member = await getInteractionMember(interaction);
  const currentRoles = new Set(member ? memberRoleIds(member) : []);
  const job = getTownJobOptions(ctx.db).find((option) => option
    && typeof option.roleId === 'string'
    && option.enabled !== false
    && option.available !== false
    && currentRoles.has(option.roleId));
  if (!job) {
    const channelId = getConfigValue(ctx.db, 'TOWN_JOBS_PANEL_CHANNEL_ID');
    const jobPanel = validId(channelId)
      ? ` Choose a job in <#${channelId}> and wait for confirmation that its role was assigned.`
      : ' Ask staff to configure a Town Job role and its panel.';
    const roleHelp = ' A salary entry alone does not grant an active Town Job role. If the panel rejects the assignment, staff must grant the bot Manage Roles and move its highest role above the job role.';
    return interaction.reply({ content: `You need an active Town Job role to use Work.${jobPanel}${roleHelp}`, ephemeral: true });
  }
  let result;
  try {
    result = claimWorkReward(ctx.db, interaction.user.id, settings, new Date(), job);
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!result.claimed) {
    return interaction.reply({ embeds: [makeEmbed(settings.panelColor, `💼 ${job.emoji || '🧰'} ${job.label}`,
      `${job.description || 'Complete a short roleplay work activity for this job.'}\n\n**Available reward:** ${formatCurrency(settings.minimumReward, settings.currencyName)}–${formatCurrency(settings.maximumReward, settings.currencyName)}\n**Next Work:** <t:${Math.floor(new Date(result.nextClaimAt).getTime() / 1000)}:R>\n\nChoose your Town Job from the reaction-role panel before working; your current role is checked each time.`)], ephemeral: true });
  }
  return interaction.reply({
    embeds: [makeEmbed(config.EMBED_COLORS.active, `💼 ${job.emoji || '🧰'} ${job.label} • Work Complete`,
      `${job.description || 'Complete a short roleplay work activity for this job.'}\n\nYou earned **${formatCurrency(result.reward, settings.currencyName)}**.\n**Available reward:** ${formatCurrency(settings.minimumReward, settings.currencyName)}–${formatCurrency(settings.maximumReward, settings.currencyName)}\n**Wallet balance:** ${formatCurrency(result.account.wallet_balance, settings.currencyName)}\n**Next Work:** <t:${Math.floor(new Date(result.nextClaimAt).getTime() / 1000)}:R>\n\nRole checked from your current Town Jobs selection.`)],
    ephemeral: true,
  });
}

async function startDeliveryRush(interaction, ctx) {
  const settings = getEconomySettings(ctx.db);
  const invalid = validateDeliverySettings(settings);
  if (invalid) return interaction.reply({ content: invalid, ephemeral: true });
  let game;
  try {
    game = startDeliveryGame(ctx.db, interaction.user.id, settings);
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!game.started) {
    if (game.reason === 'active') {
      return interaction.reply({ ...deliveryGamePayload(game), ephemeral: true });
    }
    return interaction.reply({ content: `Delivery Rush is cooling down. You can start again <t:${Math.floor(new Date(game.nextStartAt).getTime() / 1000)}:R>.`, ephemeral: true });
  }
  return interaction.reply({ ...deliveryGamePayload(game), ephemeral: true });
}

async function chooseDeliveryRoute(interaction, ctx, gameId, route) {
  const settings = getEconomySettings(ctx.db);
  let result;
  try {
    result = resolveDeliveryGame(ctx.db, interaction.user.id, gameId, route, settings);
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!result.completed) {
    if (result.reason === 'missing') {
      const activeGame = ctx.db.prepare(`
        SELECT game_id, scenario, expires_at FROM economy_delivery_games
        WHERE user_id = ? AND status = 'active' AND expires_at > ?
      `).get(interaction.user.id, new Date().toISOString());
      if (activeGame) return interaction.update(deliveryGamePayload(activeGame));
    }
    const messages = {
      missing: 'This Delivery Rush game could not be found.',
      owner: 'Only the player who started this Delivery Rush can choose its route.',
      resolved: 'This Delivery Rush was already completed.',
      expired: 'This Delivery Rush expired. Start a new game when your cooldown ends.',
      route: 'Choose one of the available delivery routes.',
    };
    return interaction.reply({ content: messages[result.reason] ?? 'This Delivery Rush is unavailable.', ephemeral: true });
  }
  return interaction.update({
    embeds: [deliveryResult(result.game, result.route, result.resultType, result.reward, result.walletBalance, settings)],
    components: [],
  });
}

async function handleBankCommand(interaction, ctx) {
  const action = interaction.options.getSubcommand();
  const amount = interaction.options.getInteger('amount', true);
  const description = interaction.options.getString('description') || 'Economy transfer';
  try {
    if (action === 'deposit') {
      const result = depositToBank(ctx.db, interaction.user.id, amount, description);
      return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.active, '🏦 Bank Deposit', `Deposited **${formatCurrency(amount, getEconomySettings(ctx.db).currencyName)}** to your bank account.\n**Wallet:** ${formatCurrency(result.walletAfter, getEconomySettings(ctx.db).currencyName)}\n**Bank:** ${formatCurrency(result.bankAfter, getEconomySettings(ctx.db).currencyName)}`)], ephemeral: true });
    }
    if (action === 'withdraw') {
      const result = withdrawFromBank(ctx.db, interaction.user.id, amount, description);
      return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.active, '🏦 Bank Withdrawal', `Withdrew **${formatCurrency(amount, getEconomySettings(ctx.db).currencyName)}** from your bank account.\n**Wallet:** ${formatCurrency(result.walletAfter, getEconomySettings(ctx.db).currencyName)}\n**Bank:** ${formatCurrency(result.bankAfter, getEconomySettings(ctx.db).currencyName)}`)], ephemeral: true });
    }
    if (action === 'transfer') {
      const target = interaction.options.getUser('member', true);
      const confirmation = createTransferConfirmation(ctx.db, {
        senderId: interaction.user.id,
        recipientId: target.id,
        amount,
        description,
        creationKey: interaction.id,
      });
      return interaction.reply(transferConfirmationPayload(confirmation, getEconomySettings(ctx.db).currencyName));
    }
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  return interaction.reply({ content: 'Bank action not recognized.', ephemeral: true });
}

async function handleTransferUserSelect(interaction) {
  if (interaction.customId !== 'gv:economy:transfer:recipient') return null;
  const recipientId = interaction.values[0];
  if (!validId(recipientId) || recipientId === interaction.user.id) {
    return interaction.update({ content: 'Choose another valid server member. No money was moved.', embeds: [], components: [] });
  }
  return interaction.showModal(transferAmountModal(recipientId));
}

async function handleTransferConfirmation(interaction, ctx, action, confirmationId) {
  const confirmation = ctx.db.prepare('SELECT * FROM economy_transfer_confirmations WHERE confirmation_id = ?').get(confirmationId);
  if (!confirmation || confirmation.sender_id !== interaction.user.id) {
    return interaction.reply({ content: 'This transfer confirmation is unavailable or belongs to another player.', ephemeral: true });
  }
  if (confirmation.status !== 'pending') {
    return interaction.reply({ content: 'This transfer is no longer pending.', ephemeral: true });
  }
  if (action === 'cancel') {
    const result = ctx.db.prepare(`
      UPDATE economy_transfer_confirmations SET status = 'cancelled'
      WHERE confirmation_id = ? AND sender_id = ? AND status = 'pending'
    `).run(confirmationId, interaction.user.id);
    return interaction.update({
      content: result.changes ? 'Transfer cancelled. No money was moved.' : 'This transfer is no longer pending.',
      embeds: [],
      components: [],
    });
  }

  let result;
  try {
    result = ctx.db.transaction(() => {
      const current = ctx.db.prepare('SELECT * FROM economy_transfer_confirmations WHERE confirmation_id = ?').get(confirmationId);
      if (!current || current.sender_id !== interaction.user.id || current.status !== 'pending') {
        throw new Error('This transfer is no longer pending.');
      }
      const now = new Date();
      if (current.expires_at <= now.toISOString()) {
        ctx.db.prepare("UPDATE economy_transfer_confirmations SET status = 'expired' WHERE confirmation_id = ? AND status = 'pending'")
          .run(confirmationId);
        return { expired: true };
      }
      const transfer = transferToPlayer(
        ctx.db,
        current.sender_id,
        current.recipient_id,
        current.amount,
        current.description || 'Player transfer',
        now.toISOString(),
        `transfer-confirmation:${confirmationId}`,
      );
      const completed = ctx.db.prepare(`
        UPDATE economy_transfer_confirmations
        SET status = 'completed', completed_at = ?
        WHERE confirmation_id = ? AND status = 'pending'
      `).run(now.toISOString(), confirmationId);
      if (!completed.changes) throw new Error('This transfer is no longer pending.');
      return { transfer, confirmation: current, expired: false };
    })();
  } catch (error) {
    ctx.db.prepare("UPDATE economy_transfer_confirmations SET status = 'cancelled' WHERE confirmation_id = ? AND status = 'pending'")
      .run(confirmationId);
    return interaction.update({ content: error.message, embeds: [], components: [] });
  }
  if (result.expired) {
    return interaction.update({
      content: 'This transfer confirmation expired. Start a new transfer if you still want to send money.',
      embeds: [],
      components: [],
    });
  }

  await interaction.update({
    content: `Transferred **${formatCurrency(result.confirmation.amount, getEconomySettings(ctx.db).currencyName)}** to <@${result.confirmation.recipient_id}>.`,
    embeds: [],
    components: [],
  });
  try {
    const recipient = await interaction.client.users.fetch(result.confirmation.recipient_id);
    await recipient.send({
      content: `You received **${formatCurrency(result.confirmation.amount, getEconomySettings(ctx.db).currencyName)}** from <@${interaction.user.id}>.`,
      allowedMentions: { users: [interaction.user.id] },
    });
  } catch (error) {
    console.error('Could not notify economy transfer recipient:', error.message);
    await interaction.followUp({ content: 'The transfer completed, but I could not deliver a direct-message notification to the recipient.', ephemeral: true });
  }
  return result.transfer;
}

async function handleDailyRewardCommand(interaction, ctx) {
  const settings = getEconomySettings(ctx.db);
  const result = claimDailyReward(ctx.db, interaction.user.id, settings, new Date());
  if (!result.claimed) {
    return interaction.reply({ content: `Your daily reward is still cooling down. It will be ready <t:${Math.floor(new Date(result.nextRewardAt).getTime() / 1000)}:R>.`, ephemeral: true });
  }
  return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.active, '🎁 Daily Reward Claimed', `You claimed **${formatCurrency(result.amount, settings.currencyName)}**.\n**Wallet:** ${formatCurrency(result.walletAfter, settings.currencyName)}`)], ephemeral: true });
}

async function handleEconomyGameSelect(interaction, ctx) {
  const c4Menu = interaction.customId.match(/^gv:economy:c4_menu:([a-f0-9-]{36})$/);
  if (c4Menu && ctx) {
    const match = ctx.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(c4Menu[1]);
    if (!match || (interaction.user.id !== match.host_id && interaction.user.id !== match.opponent_id)) {
      return interaction.reply({ content: 'Only match players can use match options.', ephemeral: true });
    }
    const action = interaction.values[0];
    if (action === 'info') {
      return interaction.reply({
        content: `**Connect Four Match \`${match.match_id.slice(0, 8)}\`**\nHost: <@${match.host_id}>\nOpponent: ${match.opponent_id ? `<@${match.opponent_id}>` : 'Waiting'}\nEntry: ${formatCurrency(match.entry_fee, getEconomySettings(ctx.db).currencyName)}\nPrize pool: ${formatCurrency(match.prize_pool, getEconomySettings(ctx.db).currencyName)}\nTimer: ${connectFourTimerText(match)}\nMoves: ${match.move_count}\nStatus: ${match.status}`,
        ephemeral: true,
      });
    }
    if (action === 'leave') {
      return interaction.reply({
        content: 'Leaving forfeits the match. Confirm below.',
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`gv:economy:c4_leave_confirm:${match.match_id}:${interaction.user.id}`).setLabel('Confirm Forfeit').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`gv:economy:c4_leave_cancel:${match.match_id}`).setLabel('Stay').setStyle(ButtonStyle.Secondary),
        )],
        ephemeral: true,
      });
    }
    if (action === 'notify') {
      const now = new Date();
      const key = `connect_four_notify:${match.match_id}:${interaction.user.id}:${match.move_count}`;
      if (ctx.db.prepare("SELECT 1 FROM economy_transactions WHERE idempotency_key = ?").get(key)) {
        return interaction.reply({ content: 'A turn notification was already sent for this move.', ephemeral: true });
      }
      try {
        const recipient = await interaction.client.users.fetch(match.turn_user_id);
        await recipient.send({ content: `It is your turn in Connect Four match \`${match.match_id.slice(0, 8)}\`.`, allowedMentions: { parse: [] } });
        const account = ensureEconomyAccount(ctx.db, interaction.user.id, now.toISOString());
        recordEconomyTransaction(ctx.db, { userId: interaction.user.id, relatedUserId: match.turn_user_id, type: 'connect_four_notify', amount: 0, walletAfter: account.wallet_balance, bankAfter: account.bank_balance, description: 'Connect Four turn notification', metadata: { matchId: match.match_id }, idempotencyKey: key, now: now.toISOString() });
        return interaction.reply({ content: 'Turn notification sent.', ephemeral: true });
      } catch (error) {
        console.error('Could not send Connect Four turn notification:', error.message);
        return interaction.reply({ content: 'I could not send the turn notification.', ephemeral: true });
      }
    }
    return interaction.reply({ content: 'That match option is no longer available.', ephemeral: true });
  }
  if (interaction.customId !== 'gv:economy:games:select') return null;
  const gameType = interaction.values[0];
  if (gameType === 'connect_four') return interaction.showModal(connectFourSetupModal());
  if (!['blackjack', 'coinflip', 'roulette', 'chicken', 'dice', 'scratch', 'slots', 'mines', 'risk_roll', 'lucky_draw'].includes(gameType)) {
    return interaction.reply({ content: 'Choose a game from the available list.', ephemeral: true });
  }
  return interaction.showModal(gameBetModal(gameType));
}

function shopPagePayload(db, page = 0) {
  const settings = getEconomySettings(db);
  const items = listShopItems(db, false).filter((item) => item.stock > 0);
  const pageSize = 5;
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(Math.max(0, page), pageCount - 1);
  const shown = items.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const description = shown.length
    ? shown.map((item) => `**${item.name}** • ${formatCurrency(item.price)} • Stock: ${item.stock}\n${item.description || 'No description'}`).join('\n\n').slice(0, 3900)
    : 'The shop is empty right now.';
  const rows = [];
  for (let index = 0; index < shown.length; index += 2) {
    const row = new ActionRowBuilder();
    for (const item of shown.slice(index, index + 2)) {
      row.addComponents(new ButtonBuilder().setCustomId(`gv:economy:shop:buy:${item.id}`)
        .setLabel(`Buy ${item.name}`.slice(0, 80)).setEmoji('🛒').setStyle(ButtonStyle.Success));
    }
    rows.push(row);
  }
  if (pageCount > 1) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:economy:shop:page:${safePage - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
      new ButtonBuilder().setCustomId(`gv:economy:shop:page:${safePage + 1}`).setLabel(`Page ${safePage + 1}/${pageCount}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
      new ButtonBuilder().setCustomId(`gv:economy:shop:page:${safePage + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(safePage >= pageCount - 1),
    ));
  }
  const customized = applyPanelCustomization(db, 'shop', makeEmbed(settings.shopColor, '🛍️ GV GR Shop', description), rows, {
    currency: settings.currencyName,
  });
  const panelConfig = getPanelEditorConfig(db, 'shop');
  const payload = economyPanelPayloadFromEmbed(customized.embed, customized.components, settings.shopColor, {
    includeImage: true,
    imagePosition: panelConfig.headerImagePosition,
  });
  return {
    ...payload,
    ephemeral: true,
  };
}

function shopPurchaseConfirmationPayload(prepared) {
  const { item, quantity, totalCost, confirmationId, expiresAt } = prepared;
  const embed = makeEmbed(prepared.panelColor, `🛒 Confirm Purchase • ${item.name}`,
    `${item.description || 'No description'}\n\n**Price:** ${formatCurrency(totalCost)}${quantity > 1 ? ` (${quantity} × ${formatCurrency(item.price)})` : ''}\n**Available stock:** ${item.stock}\n\nConfirm to complete this purchase. This confirmation expires <t:${Math.floor(new Date(expiresAt).getTime() / 1000)}:R>.`);
  if (item.image_url) embed.setImage(item.image_url);
  return {
    ...economyPanelPayloadFromEmbed(embed, [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`gv:economy:shop:confirm:${confirmationId}`).setLabel('Confirm Purchase').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`gv:economy:shop:cancel:${confirmationId}`).setLabel('Cancel').setEmoji('✖️').setStyle(ButtonStyle.Secondary),
    )], prepared.panelColor, { includeImage: true }),
    ephemeral: true,
  };
}

function amountModal(customId, title, label = 'Amount in dollars') {
  return new ModalBuilder().setCustomId(customId).setTitle(title).addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('amount').setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12)
        .setPlaceholder('Enter a positive whole-dollar amount, e.g. 250.'),
    ),
  );
}

function economyTransactionsEmbed(db, userId, title = 'Your Transactions', page = 0, viewerId = userId) {
  const pageSize = 10;
  const total = db.prepare(userId
    ? 'SELECT COUNT(*) AS count FROM economy_transactions WHERE user_id = ?'
    : 'SELECT COUNT(*) AS count FROM economy_transactions').get(...(userId ? [userId] : [])).count;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(0, Math.min(Number.isSafeInteger(page) ? page : 0, pageCount - 1));
  const rows = getEconomyTransactions(db, userId, pageSize, safePage * pageSize);
  const settings = getEconomySettings(db);
  const debitTypes = new Set(['bank_deposit', 'player_transfer', 'shop_purchase', 'admin_debit', 'bank_fee', 'business_salary_paid']);
  const description = rows.length
    ? rows.map((row) => {
      let note = '';
      try { note = JSON.parse(row.metadata_json).description || ''; } catch {}
      const direction = debitTypes.has(row.type) || row.type.endsWith('_bet') ? '-' : '+';
      const reason = String(note).replace(/\s+/g, ' ').trim().slice(0, 72);
      const timestamp = Math.floor(new Date(row.created_at).getTime() / 1000);
      return `**${row.type.replaceAll('_', ' ')}** • ${direction}${formatCurrency(row.amount, settings.currencyName)} • <t:${timestamp}:f>${reason ? `\n${reason}` : ''}`;
    }).join('\n')
    : 'No economy transactions have been recorded yet.';
  const embed = makeEmbed(settings.panelColor, title, description.slice(0, 4000))
    .setFooter({ text: `Page ${safePage + 1} of ${pageCount} • ${total} transaction${total === 1 ? '' : 's'}` });
  const components = pageCount > 1 ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:transactions:page:${viewerId}:${userId}:${safePage - 1}`)
      .setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
    new ButtonBuilder().setCustomId(`gv:economy:transactions:page:${viewerId}:${userId}:${safePage + 1}`)
      .setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(safePage >= pageCount - 1),
  )] : [];
  return { embed, components, page: safePage, pageCount, total };
}

function economyGamesMenu() {
  const games = [
    { label: 'Blackjack', value: 'blackjack', emoji: '🃏' },
    { label: 'Coin Flip', value: 'coinflip', emoji: '🪙' },
    { label: 'Roulette', value: 'roulette', emoji: '🎡' },
    { label: 'Chicken Road', value: 'chicken', emoji: '🐔' },
    { label: 'Dice Duel', value: 'dice', emoji: '🎲' },
    { label: 'Scratch Card', value: 'scratch', emoji: '🎟️' },
    { label: 'Lucky Slots', value: 'slots', emoji: '🎰' },
    { label: 'Mines', value: 'mines', emoji: '💎' },
    { label: 'Risk Roll', value: 'risk_roll', emoji: '🎯' },
    { label: 'Lucky Draw', value: 'lucky_draw', emoji: '🍀' },
    { label: 'Connect Four', value: 'connect_four', emoji: '🔴' },
  ];
  return Array.from({ length: Math.ceil(games.length / 5) }, (_, row) => (
    new ActionRowBuilder().addComponents(games.slice(row * 5, row * 5 + 5).map((game) => (
      new ButtonBuilder()
        .setCustomId(`gv:economy:${game.value}`)
        .setLabel(game.label)
        .setEmoji(game.emoji)
        .setStyle(game.value === 'mines' ? ButtonStyle.Success : ButtonStyle.Secondary)
    ))
  )));
}

function connectFourSetupModal(currencyName = 'Dollars') {
  return new ModalBuilder()
    .setCustomId('gv:economy:modal:connect_four:setup')
    .setTitle(`Connect Four Setup • ${currencyName}`)
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('wager')
        .setLabel('Entry wager')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(12)
        .setPlaceholder('0, 100, 250, 500, or 1000')),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('timer')
        .setLabel('Turn timer: 30, 60, 120, 300, or 0')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3)
        .setValue('60')),
    );
}

function connectFourBoardText(board) {
  const pieces = { 0: '⚪', 1: '🟡', 2: '🔴' };
  return [
    '1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣',
    board.map((row) => row.map((piece) => pieces[piece]).join(' ')).join('\n'),
  ].join('\n');
}

function connectFourTimerText(match) {
  if (!match.timer_seconds) return 'No limit';
  return `${match.timer_seconds} seconds`;
}

function connectFourChallengePayload(db, match) {
  const settings = getEconomySettings(db);
  const variables = {
    game_name: 'Connect Four',
    host: `<@${match.host_id}>`,
    opponent: match.opponent_id ? `<@${match.opponent_id}>` : 'Waiting',
    entry_fee: formatCurrency(match.entry_fee, settings.currencyName),
    prize_pool: formatCurrency(match.prize_pool, settings.currencyName),
    potential_prize_pool: formatCurrency(match.entry_fee * 2, settings.currencyName),
    turn_timer: connectFourTimerText(match),
    current_turn: match.turn_user_id ? `<@${match.turn_user_id}>` : 'Waiting',
    game_status: match.status === 'waiting' ? 'Waiting for Player' : match.status,
    winner: match.winner_id ? `<@${match.winner_id}>` : 'None',
    match_id: match.match_id,
    move_count: String(match.move_count),
  };
  const embed = renderPanelEmbed(db, 'connect_four_challenge', variables);
  const container = new ContainerBuilder().setAccentColor(embed.data.color ?? config.EMBED_COLORS.warning);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `${embed.data.title ? `## ${embed.data.title}` : '## 🟡 CONNECT FOUR CHALLENGE'}\n${embed.data.description || 'A player is looking for an opponent!'}`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**Host:** <@${match.host_id}>\n**Entry Fee:** ${formatCurrency(match.entry_fee, settings.currencyName)}\n**Potential Prize Pool:** ${formatCurrency(match.entry_fee * 2, settings.currencyName)}\n**Turn Timer:** ${connectFourTimerText(match)}\n**Players:** 1/2\n**Status:** Waiting for Player\n**Match ID:** \`${match.match_id.slice(0, 8)}\``,
  ));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:c4_join:${match.match_id}`).setLabel('Join Challenge').setEmoji('⚔️').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`gv:economy:c4_cancel:${match.match_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
  ));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function connectFourActiveComponents(match) {
  const columnNumbers = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣'];
  const columns = Array.from({ length: COLUMNS }, (_, column) => new ButtonBuilder()
    .setCustomId(`gv:economy:c4_move:${match.match_id}:${column}`)
    .setLabel(columnNumbers[column])
    .setStyle(ButtonStyle.Secondary));
  return [
    new ActionRowBuilder().addComponents(columns.slice(0, 4)),
    new ActionRowBuilder().addComponents(columns.slice(4)),
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`gv:economy:c4_menu:${match.match_id}`)
        .setPlaceholder('Match options')
        .addOptions(
          { label: 'Leave Match', value: 'leave', description: 'Confirm a forfeit' },
          { label: 'Notify Player', value: 'notify', description: 'Remind the current player' },
          { label: 'Game Info', value: 'info', description: 'View private match details' },
        )),
  ];
}

function connectFourActivePayload(db, match) {
  const settings = getEconomySettings(db);
  const board = getBoard(match);
  const variables = {
    game_name: 'Connect Four',
    host: `<@${match.host_id}>`,
    opponent: `<@${match.opponent_id}>`,
    entry_fee: formatCurrency(match.entry_fee, settings.currencyName),
    prize_pool: formatCurrency(match.prize_pool, settings.currencyName),
    turn_timer: connectFourTimerText(match),
    current_turn: `<@${match.turn_user_id}>`,
    game_status: 'Active',
    winner: 'None',
    match_id: match.match_id,
    move_count: String(match.move_count),
  };
  const embed = renderPanelEmbed(db, 'connect_four_active', variables);
  const container = new ContainerBuilder().setAccentColor(embed.data.color ?? config.EMBED_COLORS.error);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `${embed.data.title ? `## ${embed.data.title}` : '## 🔴 CONNECT FOUR'}\n**Host:** <@${match.host_id}>  •  **Opponent:** <@${match.opponent_id}>`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(connectFourBoardText(board)));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**Current Turn:** <@${match.turn_user_id}>  •  **Moves:** ${match.move_count}\n**Entry Fee:** ${formatCurrency(match.entry_fee, settings.currencyName)}  •  **Prize Pool:** ${formatCurrency(match.prize_pool, settings.currencyName)}\n**Turn Timer:** ${connectFourTimerText(match)}  •  **Match:** \`${match.match_id.slice(0, 8)}\``,
  ));
  for (const row of connectFourActiveComponents(match)) container.addActionRowComponents(row);
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function connectFourCompletedPayload(db, match) {
  const settings = getEconomySettings(db);
  const variables = {
    game_name: 'Connect Four',
    host: `<@${match.host_id}>`,
    opponent: `<@${match.opponent_id}>`,
    winner: match.winner_id ? `<@${match.winner_id}>` : 'Draw',
    entry_fee: formatCurrency(match.entry_fee, settings.currencyName),
    prize_pool: formatCurrency(match.prize_pool, settings.currencyName),
    match_id: match.match_id,
    move_count: String(match.move_count),
  };
  const embed = renderPanelEmbed(db, 'connect_four_completed', variables);
  const container = new ContainerBuilder().setAccentColor(embed.data.color ?? config.EMBED_COLORS.active);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `${embed.data.title ? `## ${embed.data.title}` : '## 🏆 CONNECT FOUR COMPLETE'}\n**Winner:** ${match.winner_id ? `<@${match.winner_id}>` : 'Draw'}  •  **Moves:** ${match.move_count}\n**Prize Pool:** ${formatCurrency(match.prize_pool, settings.currencyName)}  •  **Match:** \`${match.match_id.slice(0, 8)}\``,
  ));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(connectFourBoardText(getBoard(match))));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function gameBetModal(gameType) {
  const gameNames = { blackjack: 'Blackjack', coinflip: 'Coin Flip', roulette: 'Roulette', chicken: 'Chicken Road', dice: 'Dice Duel', scratch: 'Scratch Card', slots: 'Lucky Slots', mines: 'Mines', risk_roll: 'Risk Roll', lucky_draw: 'Lucky Draw' };
  const modal = new ModalBuilder().setCustomId(`gv:economy:modal:game:${gameType}`).setTitle(`${gameNames[gameType] ?? 'Economy Game'} Wager`);
  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId('bet').setLabel('Wager from your wallet').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12)
      .setPlaceholder('Whole dollars available in your wallet, e.g. 50.'),
  ));
  if (['coinflip', 'roulette', 'dice', 'risk_roll'].includes(gameType)) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('choice').setLabel(gameType === 'coinflip' ? 'heads or tails' : gameType === 'roulette' ? 'red, black, or green' : gameType === 'dice' ? 'high or low' : 'steady, balanced, or bold')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(10)
        .setPlaceholder(gameType === 'coinflip' ? 'Enter heads or tails.' : gameType === 'roulette' ? 'Enter red, black, or green.' : gameType === 'dice' ? 'High = 4–6. Low = 1–3.' : 'Steady is safer; bold has the largest multiplier.'),
    ));
  }
  if (gameType === 'mines') {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('mine-count').setLabel('Number of mines (1–15)')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(2).setValue('3')
        .setPlaceholder('Choose 1 to 15 mines on the 4×4 board.'),
    ));
  }
  return modal;
}

function createGamePublication(db, { userId, gameType, resultText, wager, payout, now = new Date() }) {
  const publicationId = randomUUID();
  const createdAt = now.toISOString();
  db.prepare(`
    INSERT INTO economy_game_publications (publication_id, user_id, game_type, result_text, wager, payout, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(publicationId, userId, gameType, resultText.slice(0, 900), wager, payout, createdAt, new Date(now.getTime() + 30 * 60_000).toISOString());
  return publicationId;
}

function shareGameComponents(publicationId) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`gv:economy:share:${publicationId}`)
        .setLabel('Share Result')
        .setEmoji('📣')
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function completedGamePayload(db, interaction, gameType, resultText, wager, payout, embed, components = []) {
  const publicationId = createGamePublication(db, { userId: interaction.user.id, gameType, resultText, wager, payout });
  return economyEphemeralPanelPayload(
    embed,
    [...components, ...shareGameComponents(publicationId)],
    embed.data.color ?? config.EMBED_COLORS.info,
  );
}

async function shareGameResult(interaction, ctx, publicationId) {
  const publication = ctx.db.prepare('SELECT * FROM economy_game_publications WHERE publication_id = ?').get(publicationId);
  if (!publication) return interaction.reply({ content: 'This game result is no longer available to share.', ephemeral: true });
  if (publication.user_id !== interaction.user.id) return interaction.reply({ content: 'Only the player who completed this game can share its result.', ephemeral: true });
  if (publication.status === 'published') return interaction.reply({ content: 'This result has already been shared.', ephemeral: true });
  if (publication.expires_at <= new Date().toISOString()) return interaction.reply({ content: 'This result-sharing option expired.', ephemeral: true });
  const claimed = ctx.db.prepare("UPDATE economy_game_publications SET status = 'publishing' WHERE publication_id = ? AND status = 'pending'")
    .run(publicationId);
  if (!claimed.changes) return interaction.reply({ content: 'This result is already being shared or has already been posted.', ephemeral: true });
  let sendStarted = false;
  try {
    await interaction.deferUpdate();
    const settings = getEconomySettings(ctx.db);
    if (!validId(settings.victoryChannelId)) {
      ctx.db.prepare("UPDATE economy_game_publications SET status = 'pending' WHERE publication_id = ? AND status = 'publishing'")
        .run(publicationId);
      return interaction.followUp({
        content: 'Game-result sharing is not configured yet. Ask management to set `victory-channel` with `/economy configure`.',
        ephemeral: true,
      });
    }
    const channel = settings.victoryChannelId === interaction.channelId && interaction.channel
      ? interaction.channel
      : await interaction.client.channels.fetch(settings.victoryChannelId);
    if (!channel?.isTextBased() || !channel.send) throw new Error('The configured victory channel cannot receive messages.');
    const outcomeText = publication.payout > publication.wager
      ? `🏆 **BIG WIN!** ${publication.result_text}`
      : publication.payout < publication.wager
        ? `💥 **ROUND LOST.** ${publication.result_text}`
        : `🤝 **PUSH.** ${publication.result_text}`;
    const variables = {
      game_name: publication.game_type.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()),
      player_id: publication.user_id,
      result: outcomeText,
      wager: formatCurrency(publication.wager, settings.currencyName),
      payout: formatCurrency(publication.payout, settings.currencyName),
      currency: settings.currencyName,
    };
    const resultEmbed = renderPanelEmbed(ctx.db, 'economy_game_result', variables);
    const customizedResult = applyPanelCustomization(ctx.db, 'economy_game_result', resultEmbed, [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('gv:economy:games').setLabel('Play Again').setEmoji('🎮').setStyle(ButtonStyle.Primary),
      ),
    ], variables);
    const resultColor = publication.payout > publication.wager
      ? config.EMBED_COLORS.active
      : publication.payout < publication.wager ? config.EMBED_COLORS.error : config.EMBED_COLORS.info;
    const resultIcon = publication.payout > publication.wager ? '🏆' : publication.payout < publication.wager ? '💥' : '🤝';
    customizedResult.embed
      .setColor(resultColor)
      .setTitle(`${resultIcon} ${customizedResult.embed.data.title ?? 'Game Result'}`.slice(0, 256));
    const resultPayload = economyPanelPayloadFromEmbed(
      customizedResult.embed,
      customizedResult.components,
      resultColor,
      { includeImage: true, imagePosition: getPanelEditorConfig(ctx.db, 'economy_game_result').headerImagePosition },
    );
    sendStarted = true;
    const message = await channel.send({
      ...resultPayload,
      allowedMentions: { parse: [] },
    });
    ctx.db.prepare("UPDATE economy_game_publications SET status = 'published', channel_id = ?, message_id = ? WHERE publication_id = ? AND status = 'publishing'")
      .run(channel.id, message.id, publicationId);
    return interaction.followUp({
      content: `Your result was shared in <#${channel.id}>.`,
      ephemeral: true,
    });
  } catch (error) {
    const retrySafe = !sendStarted || (Number.isInteger(error.status) && error.status >= 400 && error.status < 500);
    if (retrySafe) {
      ctx.db.prepare("UPDATE economy_game_publications SET status = 'pending' WHERE publication_id = ? AND status = 'publishing'")
        .run(publicationId);
    }
    console.error('Could not share economy game result:', error.message);
    const message = retrySafe
      ? 'I could not post your result. Check the configured victory channel and bot permissions, then try again.'
      : 'I could not confirm whether Discord posted the result. The request will not be retried automatically to prevent duplicate announcements; ask management to verify the channel before trying again.';
    return interaction.followUp({
      content: message,
      ephemeral: true,
    });
  }
}

function blackjackComponents(gameId) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:game:blackjack:${gameId}:hit`).setLabel('Draw Card').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`gv:economy:game:blackjack:${gameId}:stand`).setLabel('Hold Hand').setStyle(ButtonStyle.Success),
  )];
}

function chickenComponents(gameId) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:game:chicken:${gameId}:step`).setLabel('Risk Next Step').setEmoji('🐔').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`gv:economy:game:chicken:${gameId}:cashout`).setLabel('Secure Payout').setStyle(ButtonStyle.Success),
  )];
}

function minesComponents(gameId, state, settings, active) {
  const revealed = new Set(state.revealed);
  const mines = new Set(state.mines);
  const rows = [];
  for (let rowIndex = 0; rowIndex < 4; rowIndex += 1) {
    const row = new ActionRowBuilder();
    for (let column = 0; column < 4; column += 1) {
      const cell = rowIndex * 4 + column;
      const isMine = mines.has(cell);
      const isRevealed = revealed.has(cell);
      const hit = state.hit === cell;
      row.addComponents(new ButtonBuilder()
        .setCustomId(`gv:economy:game:mines:${gameId}:reveal:${cell}`)
        .setLabel(active ? (isRevealed ? '💎' : String(cell + 1).padStart(2, '0')) : (isMine ? '💣' : isRevealed ? '💎' : '▪️'))
        .setStyle(hit || (isMine && !active) ? ButtonStyle.Danger : isRevealed ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(!active || isRevealed));
    }
    rows.push(row);
  }
  const cashout = new ButtonBuilder()
    .setCustomId(`gv:economy:game:mines:${gameId}:cashout`)
    .setLabel(active && state.revealed.length ? `Cash Out • ${formatCurrency(Math.floor(settings.bet * state.multiplier), settings.currencyName)}` : 'Reveal a safe tile first')
    .setStyle(ButtonStyle.Success)
    .setDisabled(!active || state.revealed.length === 0);
  rows.push(new ActionRowBuilder().addComponents(cashout));
  return rows;
}

function luckyDrawComponents(gameId, state, settings, active) {
  const revealed = new Set(state.revealed);
  const rows = [];
  for (let rowIndex = 0; rowIndex < 2; rowIndex += 1) {
    const row = new ActionRowBuilder();
    for (let column = 0; column < 3; column += 1) {
      const cell = rowIndex * 3 + column;
      const isRevealed = revealed.has(cell);
      const isHazard = state.hit === cell || (!active && state.hazardCell === cell);
      row.addComponents(new ButtonBuilder()
        .setCustomId(`gv:economy:game:lucky_draw:${gameId}:reveal:${cell}`)
        .setLabel(active ? (isRevealed ? '🍀' : String(cell + 1)) : (isHazard ? '💥' : isRevealed ? '🍀' : '▫️'))
        .setStyle(isHazard ? ButtonStyle.Danger : isRevealed ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(!active || isRevealed));
    }
    rows.push(row);
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`gv:economy:game:lucky_draw:${gameId}:cashout`)
      .setLabel(active && state.revealed.length
        ? `Lock In • ${formatCurrency(Math.floor(settings.bet * state.multiplier), settings.currencyName)}`
        : 'Pick a safe token first')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!active || state.revealed.length === 0),
  ));
  return rows;
}

function blackjackEmbed(result, settings) {
  const state = result.state;
  const active = result.active === true || (result.started && !result.status);
  const dealerCards = active ? `${cardLabel(state.dealerCards[0])}, ??` : state.dealerCards.map(cardLabel).join(', ');
  const dealerTotal = active ? '' : ` (${handValue(state.dealerCards)})`;
  const playerCards = state.playerCards.map(cardLabel).join(', ');
  let description = `**Your hand:** ${playerCards} (${handValue(state.playerCards)})\n**Dealer:** ${dealerCards}${dealerTotal}\n**Wager:** ${formatCurrency(result.bet, settings.currencyName)}`;
  if (!active) {
    const outcome = result.status === 'won' ? 'You won.' : result.status === 'push' ? 'Push. Your wager was returned.' : result.status === 'expired' ? 'The game expired; the wager was forfeited.' : 'The dealer won.';
    description += `\n\n${outcome}\n**Payout:** ${formatCurrency(result.payout ?? 0, settings.currencyName)}`;
  }
  const color = result.status === 'won' ? config.EMBED_COLORS.active
    : result.status === 'lost' || result.status === 'expired' ? config.EMBED_COLORS.error
      : result.status === 'push' ? config.EMBED_COLORS.info : settings.panelColor;
  return makeEmbed(color, result.status === 'won' ? '🏆 Blackjack Victory' : '🃏 Blackjack', description);
}

function chickenEmbed(result, settings) {
  const state = result.state;
  const active = result.active === true || (result.started && !result.status);
  const description = active
    ? `Steps: **${state.steps}** • Cash-out multiplier: **${state.multiplier}x**\nWager: ${formatCurrency(result.bet, settings.currencyName)}\nCash out now or risk another step.`
    : `${result.status === 'won' ? `You cashed out after ${state.steps} steps.` : result.status === 'expired' ? 'The road expired; your wager was forfeited.' : `The road ended at step ${state.crashedAtStep ?? state.steps + 1}.`}\n**Payout:** ${formatCurrency(result.payout ?? 0, settings.currencyName)}`;
  const color = result.status === 'won' ? config.EMBED_COLORS.active
    : result.status === 'lost' || result.status === 'expired' ? config.EMBED_COLORS.error : settings.panelColor;
  return makeEmbed(color, result.status === 'won' ? '🏆 Chicken Road • Cashed Out' : '🐔 Chicken Road', description);
}

function minesEmbed(result, settings) {
  const state = result.state;
  const active = result.active === true || (result.started && !result.status);
  const description = active
    ? `**Mines:** ${state.mineCount} • **Safe tiles:** ${state.revealed.length}\n**Wager:** ${formatCurrency(result.bet, settings.currencyName)}\n**Cash-out multiplier:** ${state.multiplier}x • **Current payout:** ${formatCurrency(Math.floor(result.bet * state.multiplier), settings.currencyName)}\n\nReveal a tile or cash out. A mine ends the round.`
    : result.status === 'won'
      ? `You cashed out after revealing **${state.revealed.length}** safe tile${state.revealed.length === 1 ? '' : 's'}.\n**Payout:** ${formatCurrency(result.payout ?? 0, settings.currencyName)}`
      : result.status === 'expired'
        ? 'The Mines round expired; your wager was forfeited.'
        : 'A mine ended the round. Better luck next time.';
  return makeEmbed(result.status === 'lost' ? config.EMBED_COLORS.error : result.status === 'won' ? config.EMBED_COLORS.active : settings.panelColor, '💎 Mines', description);
}

function luckyDrawEmbed(result, settings) {
  const state = result.state;
  const active = result.active === true || (result.started && !result.status);
  const description = active
    ? `**Safe picks:** ${state.revealed.length} / 5\n**Wager:** ${formatCurrency(result.bet, settings.currencyName)}\n**Multiplier:** ${state.multiplier}x • **Lock-in value:** ${formatCurrency(Math.floor(result.bet * state.multiplier), settings.currencyName)}\n\nChoose a token. One hidden hazard ends the round; every safe pick raises your payout.`
    : result.status === 'won'
      ? `🍀 **Perfect run!** You revealed all five safe tokens.\n**Payout:** ${formatCurrency(result.payout ?? 0, settings.currencyName)}`
      : result.status === 'expired'
        ? 'The Lucky Draw round expired; your wager was forfeited.'
        : '💥 The hidden hazard ended the round. Your wager was lost.';
  const color = result.status === 'won' ? config.EMBED_COLORS.active
    : ['lost', 'expired'].includes(result.status) ? config.EMBED_COLORS.error : settings.panelColor;
  return makeEmbed(color, result.status === 'won' ? '🍀 Lucky Draw • Perfect Run' : '🎲 Lucky Draw', description);
}

function gameStartFailure(result) {
  return result.reason === 'funds' ? 'You do not have enough wallet balance for that wager.' : 'Finish your active economy game before starting another.';
}

async function startBlackjackInteraction(interaction, ctx, bet) {
  const settings = getEconomySettings(ctx.db);
  let result;
  try { result = beginBlackjack(ctx.db, interaction.user.id, bet, new Date()); } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!result.started) return interaction.reply({ content: gameStartFailure(result), ephemeral: true });
  const active = !result.status;
  const embed = blackjackEmbed(result, settings);
  if (!active) {
    const outcome = result.status === 'won' ? 'won' : result.status === 'push' ? 'tied' : 'lost';
    return interaction.reply(completedGamePayload(ctx.db, interaction, 'blackjack', `${outcome} a Blackjack hand.`, bet, result.payout ?? 0, embed));
  }
  return interaction.reply(economyEphemeralPanelPayload(embed, blackjackComponents(result.gameId), embed.data.color));
}

async function startChickenInteraction(interaction, ctx, bet) {
  const settings = getEconomySettings(ctx.db);
  let result;
  try { result = startChickenRoad(ctx.db, interaction.user.id, bet, new Date()); } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!result.started) return interaction.reply({ content: gameStartFailure(result), ephemeral: true });
  const embed = chickenEmbed(result, settings);
  return interaction.reply(economyEphemeralPanelPayload(embed, chickenComponents(result.gameId), embed.data.color));
}

async function startMinesInteraction(interaction, ctx, bet, mineCount) {
  const settings = getEconomySettings(ctx.db);
  let result;
  try {
    result = startMinesGame(ctx.db, interaction.user.id, bet, mineCount, new Date());
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!result.started) return interaction.reply({ content: gameStartFailure(result), ephemeral: true });
  const embed = minesEmbed(result, settings);
  return interaction.reply(economyEphemeralPanelPayload(
    embed,
    minesComponents(result.gameId, result.state, { ...settings, bet }, true),
    embed.data.color,
  ));
}

async function startLuckyDrawInteraction(interaction, ctx, bet) {
  const settings = getEconomySettings(ctx.db);
  let result;
  try {
    result = startLuckyDraw(ctx.db, interaction.user.id, bet);
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!result.started) return interaction.reply({ content: gameStartFailure(result), ephemeral: true });
  const embed = luckyDrawEmbed(result, settings);
  return interaction.reply(economyEphemeralPanelPayload(
    embed,
    luckyDrawComponents(result.gameId, result.state, { ...settings, bet }, true),
    embed.data.color,
  ));
}

async function startQuickGame(interaction, ctx, gameType, bet, choice) {
  const settings = getEconomySettings(ctx.db);
  let result;
  try {
    if (gameType === 'coinflip') result = playCoinFlip(ctx.db, interaction.user.id, bet, choice);
    else if (gameType === 'roulette') result = playRoulette(ctx.db, interaction.user.id, bet, choice);
    else if (gameType === 'dice') result = playDiceDuel(ctx.db, interaction.user.id, bet, choice);
    else if (gameType === 'scratch') result = playScratchCard(ctx.db, interaction.user.id, bet);
    else if (gameType === 'risk_roll') result = playRiskRoll(ctx.db, interaction.user.id, bet, choice);
    else result = playSlots(ctx.db, interaction.user.id, bet);
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (!result.started) return interaction.reply({ content: gameStartFailure(result), ephemeral: true });
  const won = result.status === 'won';
  const gameNames = { coinflip: '🪙 Coin Flip', roulette: '🎡 Roulette', dice: '🎲 Dice Duel', scratch: '🎟️ Scratch Card', slots: '🎰 Lucky Slots', risk_roll: '🎯 Risk Roll' };
  const details = {
    coinflip: `You chose **${result.state.choice}**. The coin landed on **${result.state.result}**.`,
    roulette: `The wheel landed on **${result.state.pocket} (${result.state.result})**. You chose **${result.state.choice}**.`,
    dice: `You chose **${result.state.choice}**. The die rolled **${result.state.die} (${result.state.result})**.`,
    scratch: result.state.result === 'jackpot' ? '🎉 You uncovered the **jackpot**!' : result.state.result === 'small-win' ? 'You found a **small prize**.' : 'No matching symbols this time.',
    slots: ({ triple: '🎉 **Triple match!**', pair: '**Pair match!**', single: 'One symbol matched.', miss: 'No matching symbols this time.' })[result.state.result],
    risk_roll: `You chose **${result.state.risk}** risk. The roll was **${result.state.outcome}** against a ${result.state.chance}% success chance (${result.state.multiplier}x payout on a win).`,
  };
  const detail = `${details[gameType]}\n**Wager:** ${formatCurrency(bet, settings.currencyName)}\n**Payout:** ${formatCurrency(result.payout, settings.currencyName)}${result.walletAfter === null ? '' : `\n**Wallet:** ${formatCurrency(result.walletAfter, settings.currencyName)}`}`;
  const embed = makeEmbed(
    won ? config.EMBED_COLORS.active : config.EMBED_COLORS.error,
    `${won ? '🏆' : '💥'} ${gameNames[gameType]}`,
    `${won ? '🎉 **WIN!**' : '💥 **ROUND LOST**'}\n\n${detail}`,
  );
  return interaction.reply(completedGamePayload(ctx.db, interaction, gameType, details[gameType], bet, result.payout, embed));
}

async function processConnectFourTimers(client, db, now = new Date()) {
  const matches = db.prepare("SELECT * FROM connect_four_matches WHERE status = 'active' AND timer_seconds IS NOT NULL").all();
  for (const match of matches) {
    if (!match.turn_started_at || !match.turn_user_id) continue;
    const deadline = Date.parse(match.turn_started_at) + match.timer_seconds * 1000;
    if (deadline > now.getTime()) continue;
    const result = db.transaction(() => {
      const current = db.prepare("SELECT * FROM connect_four_matches WHERE match_id = ? AND status = 'active'").get(match.match_id);
      if (!current || current.turn_started_at !== match.turn_started_at) return null;
      const winnerId = current.host_id === current.turn_user_id ? current.opponent_id : current.host_id;
      const account = ensureEconomyAccount(db, winnerId, now.toISOString());
      const walletAfter = account.wallet_balance + current.prize_pool;
      db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
        .run(walletAfter, account.lifetime_earnings + current.prize_pool, winnerId);
      recordEconomyTransaction(db, { userId: winnerId, relatedUserId: current.turn_user_id, type: 'connect_four_timeout_payout', amount: current.prize_pool, walletAfter, bankAfter: account.bank_balance, description: `Connect Four timeout win for match ${current.match_id}`, metadata: { matchId: current.match_id }, idempotencyKey: `c4:${current.match_id}:timeout-payout`, now: now.toISOString() });
      db.prepare("UPDATE connect_four_matches SET status = 'won', winner_id = ?, turn_user_id = NULL, payout_status = 'paid', resolved_at = ?, updated_at = ? WHERE match_id = ? AND status = 'active'")
        .run(winnerId, now.toISOString(), now.toISOString(), current.match_id);
      return db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(current.match_id);
    })();
    if (!result) continue;
    try {
      const channel = await client.channels.fetch(result.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(result.message_id) : null;
      if (message) await message.edit(connectFourCompletedPayload(db, result));
    } catch (error) {
      console.error('Could not update timed-out Connect Four match:', error.message);
    }
  }
}

async function handleGameButton(interaction, ctx) {
  const shareMatch = interaction.customId.match(/^gv:economy:share:([a-f0-9-]{36})$/);
  if (shareMatch) return shareGameResult(interaction, ctx, shareMatch[1]);
  const c4Publish = interaction.customId.match(/^gv:economy:c4_publish:([a-f0-9-]{36})$/);
  if (c4Publish) {
    const matchId = c4Publish[1];
    const match = ctx.db.prepare("SELECT * FROM connect_four_matches WHERE match_id = ? AND host_id = ? AND status = 'waiting'")
      .get(matchId, interaction.user.id);
    if (!match) return interaction.reply({ content: 'This Connect Four challenge is no longer available.', ephemeral: true });
    const isPublishing = match.channel_id === 'publishing' && match.message_id === 'publishing';
    if (isPublishing && Date.parse(match.updated_at) + 30_000 > Date.now()) {
      return interaction.reply({ content: 'This Connect Four challenge is already being published.', ephemeral: true });
    }
    if (isPublishing) {
      ctx.db.prepare("UPDATE connect_four_matches SET channel_id = NULL, message_id = NULL WHERE match_id = ?").run(matchId);
    }
    if (!isPublishing && match.channel_id && match.message_id) {
      return interaction.reply({ content: 'This Connect Four challenge has already been published.', ephemeral: true });
    }
    const claimed = ctx.db.prepare(`
      UPDATE connect_four_matches SET channel_id = 'publishing', message_id = 'publishing', updated_at = ?
      WHERE match_id = ? AND host_id = ? AND status = 'waiting' AND channel_id IS NULL AND message_id IS NULL
    `).run(new Date().toISOString(), matchId, interaction.user.id);
    if (!claimed.changes) {
      const current = ctx.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ? AND host_id = ?').get(matchId, interaction.user.id);
      const content = current?.channel_id && current?.message_id
        ? 'This Connect Four challenge has already been published.'
        : 'This Connect Four challenge is no longer available.';
      return interaction.reply({ content, ephemeral: true });
    }
    const settings = getEconomySettings(ctx.db);
    const channelId = settings.victoryChannelId || settings.channelId;
    if (!validId(channelId)) {
      ctx.db.prepare("UPDATE connect_four_matches SET channel_id = NULL, message_id = NULL WHERE match_id = ?").run(matchId);
      return interaction.reply({ content: 'Configure the Economy Victory Channel or Economy Panel Channel before publishing challenges.', ephemeral: true });
    }
    try {
      const channel = await interaction.client.channels.fetch(channelId);
      if (!channel?.isTextBased() || !channel.send) {
        ctx.db.prepare("UPDATE connect_four_matches SET channel_id = NULL, message_id = NULL WHERE match_id = ?").run(matchId);
        return interaction.reply({ content: 'The configured public game channel is unavailable.', ephemeral: true });
      }
      const payload = connectFourChallengePayload(ctx.db, match);
      payload.allowedMentions = { parse: [] };
      const message = await channel.send(payload);
      const saved = ctx.db.prepare(`
        UPDATE connect_four_matches SET channel_id = ?, message_id = ?, updated_at = ?
        WHERE match_id = ? AND status = 'waiting' AND channel_id = 'publishing' AND message_id = 'publishing'
      `).run(channel.id, message.id, new Date().toISOString(), matchId);
      if (!saved.changes) {
        await message.delete().catch(() => {});
        return interaction.reply({ content: 'The challenge changed before it could be published.', ephemeral: true });
      }
      return interaction.reply({ content: `Connect Four challenge published in <#${channel.id}>.`, ephemeral: true });
    } catch (error) {
      ctx.db.prepare("UPDATE connect_four_matches SET channel_id = NULL, message_id = NULL WHERE match_id = ?").run(matchId);
      console.error('Could not publish Connect Four challenge:', error.message);
      return interaction.reply({ content: 'I could not publish the challenge. Check channel permissions.', ephemeral: true });
    }
  }
  const c4Cancel = interaction.customId.match(/^gv:economy:c4_cancel:([a-f0-9-]{36})$/);
  if (c4Cancel) {
    const match = ctx.db.prepare("SELECT * FROM connect_four_matches WHERE match_id = ? AND status = 'waiting'")
      .get(c4Cancel[1]);
    if (!match) return interaction.reply({ content: 'This Connect Four challenge is no longer available.', ephemeral: true });
    if (match.host_id !== interaction.user.id) {
      return interaction.reply({ content: 'Only the challenge host can cancel this match.', ephemeral: true });
    }
    const changed = ctx.db.prepare("UPDATE connect_four_matches SET status = 'cancelled', updated_at = ?, resolved_at = ? WHERE match_id = ? AND host_id = ? AND status = 'waiting'")
      .run(new Date().toISOString(), new Date().toISOString(), c4Cancel[1], interaction.user.id);
    if (!changed.changes) return interaction.reply({ content: 'This challenge cannot be cancelled.', ephemeral: true });
    if (match.channel_id && match.message_id && match.channel_id !== 'publishing') {
      try {
        const channel = await interaction.client.channels.fetch(match.channel_id);
        const message = channel?.isTextBased() ? await channel.messages.fetch(match.message_id) : null;
        if (message) await message.delete();
      } catch (error) {
        console.error(`Could not delete cancelled Connect Four challenge ${match.match_id}:`, error.message);
      }
    }
    return interaction.reply({ content: 'Connect Four challenge cancelled.', ephemeral: true });
  }
  const c4Join = interaction.customId.match(/^gv:economy:c4_join:([a-f0-9-]{36})$/);
  if (c4Join) {
    const matchId = c4Join[1];
    const now = new Date();
    let result;
    try {
      result = ctx.db.transaction(() => {
        const match = ctx.db.prepare("SELECT * FROM connect_four_matches WHERE match_id = ? AND status = 'waiting'").get(matchId);
        if (!match) return { ok: false, reason: 'missing' };
        if (match.host_id === interaction.user.id) return { ok: false, reason: 'host' };
        if (match.opponent_id) return { ok: false, reason: 'joined' };
        const fee = match.entry_fee;
        const host = ensureEconomyAccount(ctx.db, match.host_id, now.toISOString());
        const opponent = ensureEconomyAccount(ctx.db, interaction.user.id, now.toISOString());
        if (fee > 0 && (host.wallet_balance < fee || opponent.wallet_balance < fee)) return { ok: false, reason: 'funds' };
        if (fee > 0) {
          const hostAfter = host.wallet_balance - fee;
          const opponentAfter = opponent.wallet_balance - fee;
          ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ? WHERE user_id = ?').run(hostAfter, match.host_id);
          ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ? WHERE user_id = ?').run(opponentAfter, interaction.user.id);
          recordEconomyTransaction(ctx.db, { userId: match.host_id, relatedUserId: interaction.user.id, type: 'connect_four_entry', amount: fee, walletAfter: hostAfter, bankAfter: host.bank_balance, description: `Connect Four entry for match ${matchId}`, metadata: { matchId }, idempotencyKey: `c4:${matchId}:host`, now: now.toISOString() });
          recordEconomyTransaction(ctx.db, { userId: interaction.user.id, relatedUserId: match.host_id, type: 'connect_four_entry', amount: fee, walletAfter: opponentAfter, bankAfter: opponent.bank_balance, description: `Connect Four entry for match ${matchId}`, metadata: { matchId }, idempotencyKey: `c4:${matchId}:opponent`, now: now.toISOString() });
        }
        const activated = ctx.db.prepare(`
          UPDATE connect_four_matches SET opponent_id = ?, prize_pool = ?, status = 'active', turn_user_id = ?, turn_started_at = ?, board_json = ?, move_count = 0, updated_at = ?
          WHERE match_id = ? AND status = 'waiting'
        `).run(interaction.user.id, fee * 2, match.host_id, now.toISOString(), JSON.stringify(Array.from({ length: 6 }, () => Array(7).fill(0))), now.toISOString(), matchId);
        if (!activated.changes) return { ok: false, reason: 'missing' };
        return { ok: true, match: ctx.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(matchId) };
      })();
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
    if (!result.ok) {
      const messages = { missing: 'This challenge is no longer waiting.', host: 'The challenge host cannot join their own match.', joined: 'This challenge already has an opponent.', funds: 'Both players need enough wallet funds to join this wager.' };
      return interaction.reply({ content: messages[result.reason] ?? 'Could not join challenge.', ephemeral: true });
    }
    try {
      const channel = await interaction.client.channels.fetch(result.match.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(result.match.message_id) : null;
      if (message) await message.edit(connectFourActivePayload(ctx.db, result.match));
    } catch (error) {
      console.error('Could not activate Connect Four message:', error.message);
    }
    return interaction.reply({ content: 'Challenge accepted. The match panel has started.', ephemeral: true });
  }
  const c4Move = interaction.customId.match(/^gv:economy:c4_move:([a-f0-9-]{36}):([0-6])$/);
  if (c4Move) {
    const [, matchId, rawColumn] = c4Move;
    const now = new Date();
    const result = ctx.db.transaction(() => {
      const match = ctx.db.prepare("SELECT * FROM connect_four_matches WHERE match_id = ? AND status = 'active'").get(matchId);
      if (!match) return { ok: false, reason: 'missing' };
      if (!match.opponent_id || match.turn_user_id !== interaction.user.id) return { ok: false, reason: 'turn' };
      const board = getBoard(match);
      const playerNumber = match.host_id === interaction.user.id ? 1 : 2;
      const dropped = dropPiece(board, Number(rawColumn), playerNumber);
      if (!dropped.ok) return { ok: false, reason: dropped.reason };
      const moveCount = match.move_count + 1;
      const winner = getWinner(dropped.board);
      const draw = !winner && dropped.board.every((row) => row.every((piece) => piece !== 0));
      if (winner) {
        const winnerId = playerNumber === 1 ? match.host_id : match.opponent_id;
        const account = ensureEconomyAccount(ctx.db, winnerId, now.toISOString());
        const walletAfter = account.wallet_balance + match.prize_pool;
        ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
          .run(walletAfter, account.lifetime_earnings + match.prize_pool, winnerId);
        recordEconomyTransaction(ctx.db, { userId: winnerId, relatedUserId: playerNumber === 1 ? match.opponent_id : match.host_id, type: 'connect_four_payout', amount: match.prize_pool, walletAfter, bankAfter: account.bank_balance, description: `Connect Four prize for match ${matchId}`, metadata: { matchId, moveCount }, idempotencyKey: `c4:${matchId}:payout`, now: now.toISOString() });
        ctx.db.prepare("UPDATE connect_four_matches SET board_json = ?, move_count = ?, status = 'won', winner_id = ?, turn_user_id = NULL, payout_status = 'paid', resolved_at = ?, updated_at = ? WHERE match_id = ? AND status = 'active'")
          .run(JSON.stringify(dropped.board), moveCount, winnerId, now.toISOString(), now.toISOString(), matchId);
        return { ok: true, match: ctx.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(matchId) };
      }
      if (draw) {
        for (const [userId, key] of [[match.host_id, 'host'], [match.opponent_id, 'opponent']]) {
          const account = ensureEconomyAccount(ctx.db, userId, now.toISOString());
          const walletAfter = account.wallet_balance + match.entry_fee;
          ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ? WHERE user_id = ?').run(walletAfter, userId);
          recordEconomyTransaction(ctx.db, { userId, type: 'connect_four_refund', amount: match.entry_fee, walletAfter, bankAfter: account.bank_balance, description: `Connect Four draw refund for match ${matchId}`, metadata: { matchId, refundKey: key }, idempotencyKey: `c4:${matchId}:draw:${key}`, now: now.toISOString() });
        }
        ctx.db.prepare("UPDATE connect_four_matches SET board_json = ?, move_count = ?, status = 'draw', turn_user_id = NULL, payout_status = 'draw_refunded', resolved_at = ?, updated_at = ? WHERE match_id = ? AND status = 'active'")
          .run(JSON.stringify(dropped.board), moveCount, now.toISOString(), now.toISOString(), matchId);
        return { ok: true, match: ctx.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(matchId) };
      }
      const nextTurn = match.host_id === interaction.user.id ? match.opponent_id : match.host_id;
      ctx.db.prepare("UPDATE connect_four_matches SET board_json = ?, move_count = ?, turn_user_id = ?, turn_started_at = ?, updated_at = ? WHERE match_id = ? AND status = 'active'")
        .run(JSON.stringify(dropped.board), moveCount, nextTurn, now.toISOString(), now.toISOString(), matchId);
      return { ok: true, match: ctx.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(matchId) };
    })();
    if (!result.ok) {
      const messages = { missing: 'This match is no longer active.', turn: 'It is not your turn or you are not a player.', column: 'That column is invalid.', full: 'That column is full.' };
      return interaction.reply({ content: messages[result.reason] ?? 'That move is unavailable.', ephemeral: true });
    }
    try {
      if (typeof interaction.deferUpdate === 'function') await interaction.deferUpdate();
      const channel = await interaction.client.channels.fetch(result.match.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(result.match.message_id) : null;
      if (message) {
        const completed = ['won', 'draw', 'forfeit', 'cancelled'].includes(result.match.status);
        await message.edit(completed ? connectFourCompletedPayload(ctx.db, result.match) : connectFourActivePayload(ctx.db, result.match));
      }
    } catch (error) {
      console.error('Could not update Connect Four message:', error.message);
    }
    return { handled: true };
  }
  const c4LeaveCancel = interaction.customId.match(/^gv:economy:c4_leave_cancel:([a-f0-9-]{36})$/);
  if (c4LeaveCancel) return interaction.update({ content: 'Stayed in the match.', embeds: [], components: [] });
  const c4LeaveConfirm = interaction.customId.match(/^gv:economy:c4_leave_confirm:([a-f0-9-]{36}):(\d{17,20})$/);
  if (c4LeaveConfirm) {
    const [, matchId, forfeitingId] = c4LeaveConfirm;
    if (interaction.user.id !== forfeitingId) return interaction.reply({ content: 'Only the player leaving can confirm this forfeit.', ephemeral: true });
    const result = ctx.db.transaction(() => {
      const match = ctx.db.prepare("SELECT * FROM connect_four_matches WHERE match_id = ? AND status = 'active'").get(matchId);
      if (!match || (interaction.user.id !== match.host_id && interaction.user.id !== match.opponent_id)) return { ok: false };
      const winnerId = interaction.user.id === match.host_id ? match.opponent_id : match.host_id;
      const account = ensureEconomyAccount(ctx.db, winnerId, new Date().toISOString());
      const walletAfter = account.wallet_balance + match.prize_pool;
      ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ? WHERE user_id = ?')
        .run(walletAfter, account.lifetime_earnings + match.prize_pool, winnerId);
      recordEconomyTransaction(ctx.db, { userId: winnerId, relatedUserId: forfeitingId, type: 'connect_four_forfeit_payout', amount: match.prize_pool, walletAfter, bankAfter: account.bank_balance, description: `Connect Four forfeit prize for match ${matchId}`, metadata: { matchId }, idempotencyKey: `c4:${matchId}:forfeit-payout`, now: new Date().toISOString() });
      ctx.db.prepare("UPDATE connect_four_matches SET status = 'forfeit', winner_id = ?, turn_user_id = NULL, payout_status = 'paid', resolved_at = ?, updated_at = ? WHERE match_id = ? AND status = 'active'")
        .run(winnerId, new Date().toISOString(), new Date().toISOString(), matchId);
      return { ok: true, match: ctx.db.prepare('SELECT * FROM connect_four_matches WHERE match_id = ?').get(matchId) };
    })();
    if (!result.ok) return interaction.reply({ content: 'This match is no longer active.', ephemeral: true });
    try {
      const channel = await interaction.client.channels.fetch(result.match.channel_id);
      const message = channel?.isTextBased() ? await channel.messages.fetch(result.match.message_id) : null;
      if (message) await message.edit(connectFourCompletedPayload(ctx.db, result.match));
    } catch {}
    return interaction.reply({ content: 'Match forfeited. The opponent received the prize pool.', ephemeral: true });
  }
  const mines = interaction.customId.match(/^gv:economy:game:mines:([a-f0-9-]{36}):(reveal):(\d{1,2})$/);
  const minesCashout = interaction.customId.match(/^gv:economy:game:mines:([a-f0-9-]{36}):(cashout)$/);
  if (mines || minesCashout) {
    const gameId = (mines ?? minesCashout)[1];
    const action = mines ? 'reveal' : 'cashout';
    const settings = getEconomySettings(ctx.db);
    let result;
    try {
      result = resolveMinesAction(ctx.db, interaction.user.id, gameId, action, mines ? Number(mines[3]) : null);
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
    if (result.reason) {
      const messages = {
        owner: 'Only the player who started this game can use these controls.',
        missing: 'This Mines game no longer exists.',
        resolved: 'This Mines game has already been settled.',
        expired: 'This Mines game expired and the wager was forfeited.',
        'no-tiles': 'Reveal at least one safe tile before cashing out.',
        selected: 'That tile has already been revealed.',
        cell: 'That tile selection is invalid.',
      };
      return interaction.reply({ content: messages[result.reason] ?? 'That Mines action is unavailable.', ephemeral: true });
    }
    const embed = minesEmbed(result, settings);
    if (result.completed) {
      const outcome = result.status === 'won' ? `cashed out after revealing ${result.state.revealed.length} safe tiles in Mines.` : 'hit a mine in Mines.';
      const publicationId = createGamePublication(ctx.db, {
        userId: interaction.user.id,
        gameType: 'mines',
        resultText: outcome,
        wager: result.bet,
        payout: result.payout ?? 0,
      });
      return interaction.update(economyEphemeralPanelPayload(embed, shareGameComponents(publicationId), embed.data.color));
    }
    return interaction.update(economyEphemeralPanelPayload(
      embed,
      minesComponents(gameId, result.state, { ...settings, bet: result.bet }, true),
      embed.data.color,
    ));
  }
  const luckyDraw = interaction.customId.match(/^gv:economy:game:lucky_draw:([a-f0-9-]{36}):reveal:(\d)$/);
  const luckyDrawCashout = interaction.customId.match(/^gv:economy:game:lucky_draw:([a-f0-9-]{36}):cashout$/);
  if (luckyDraw || luckyDrawCashout) {
    const gameId = (luckyDraw ?? luckyDrawCashout)[1];
    const settings = getEconomySettings(ctx.db);
    let result;
    try {
      result = resolveLuckyDrawAction(
        ctx.db,
        interaction.user.id,
        gameId,
        luckyDraw ? 'reveal' : 'cashout',
        luckyDraw ? Number(luckyDraw[2]) : null,
      );
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
    if (result.reason) {
      const messages = {
        owner: 'Only the player who started this Lucky Draw can use these controls.',
        missing: 'This Lucky Draw no longer exists.',
        resolved: 'This Lucky Draw has already been settled.',
        expired: 'This Lucky Draw expired and the wager was forfeited.',
        'no-tiles': 'Pick at least one safe token before locking in.',
        selected: 'That token has already been revealed.',
        cell: 'That token selection is invalid.',
      };
      return interaction.reply({ content: messages[result.reason] ?? 'That Lucky Draw action is unavailable.', ephemeral: true });
    }
    const embed = luckyDrawEmbed(result, settings);
    if (result.completed) {
      const outcome = result.status === 'won'
        ? `revealed all five safe tokens in Lucky Draw.`
        : 'found the hidden hazard in Lucky Draw.';
      const publicationId = createGamePublication(ctx.db, {
        userId: interaction.user.id,
        gameType: 'lucky_draw',
        resultText: outcome,
        wager: result.bet,
        payout: result.payout ?? 0,
      });
      return interaction.update(economyEphemeralPanelPayload(
        embed,
        [...luckyDrawComponents(gameId, result.state, { ...settings, bet: result.bet }, false), ...shareGameComponents(publicationId)],
        embed.data.color,
      ));
    }
    return interaction.update(economyEphemeralPanelPayload(
      embed,
      luckyDrawComponents(gameId, result.state, { ...settings, bet: result.bet }, true),
      embed.data.color,
    ));
  }
  const blackjack = interaction.customId.match(/^gv:economy:game:blackjack:([a-f0-9-]{36}):(hit|stand)$/);
  const chicken = interaction.customId.match(/^gv:economy:game:chicken:([a-f0-9-]{36}):(step|cashout)$/);
  if (!blackjack && !chicken) return null;
  const settings = getEconomySettings(ctx.db);
  let result;
  try {
    result = blackjack
      ? resolveBlackjackAction(ctx.db, interaction.user.id, blackjack[1], blackjack[2])
      : resolveChickenAction(ctx.db, interaction.user.id, chicken[1], chicken[2]);
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
  if (result.reason) {
    const messages = { owner: 'Only the player who started this game can use these controls.', missing: 'This game no longer exists.', resolved: 'This game has already been settled.', expired: 'This game expired and the wager was forfeited.', 'no-steps': 'Take at least one safe step before cashing out.' };
    return interaction.reply({ content: messages[result.reason] ?? 'That game action is unavailable.', ephemeral: true });
  }
  const isBlackjack = Boolean(blackjack);
  const embed = isBlackjack ? blackjackEmbed(result, settings) : chickenEmbed(result, settings);
  if (result.completed) {
    const gameType = isBlackjack ? 'blackjack' : 'chicken';
    const outcome = result.status === 'won' ? 'won' : result.status === 'push' ? 'tied' : 'lost';
    return interaction.update(economyEphemeralPanelPayload(embed, shareGameComponents(createGamePublication(ctx.db, {
      userId: interaction.user.id,
      gameType,
      resultText: `${outcome} a ${gameType === 'blackjack' ? 'Blackjack hand' : 'Chicken Road run'}.`,
      wager: result.bet,
      payout: result.payout ?? 0,
    })), embed.data.color));
  }
  const components = result.active ? (isBlackjack ? blackjackComponents(blackjack[1]) : chickenComponents(chicken[1])) : [];
  return interaction.update(economyEphemeralPanelPayload(embed, components, embed.data.color));
}

async function showBankPanel(interaction, ctx) {
  const account = getWallet(ctx.db, interaction.user.id);
  const settings = getEconomySettings(ctx.db);
  const embed = makeEmbed(settings.panelColor, '🏦 GV GR Bank', `**Wallet:** ${formatCurrency(account.wallet_balance, settings.currencyName)}\n**Bank:** ${formatCurrency(account.bank_balance, settings.currencyName)}\n\nChoose a bank action below.`);
  return interaction.reply(economyEphemeralPanelPayload(embed, [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gv:economy:bank:deposit').setLabel('Deposit Funds').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('gv:economy:bank:withdraw').setLabel('Withdraw Funds').setStyle(ButtonStyle.Primary),
  )], settings.panelColor));
}

async function handleShopCommand(interaction, ctx) {
  const action = interaction.options.getSubcommand();
  if (action === 'shop' || action === 'list') {
    return interaction.reply(shopPagePayload(ctx.db));
  }
  if (action === 'item-add') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const name = interaction.options.getString('name', true);
    const description = interaction.options.getString('description') || '';
    const price = interaction.options.getInteger('price', true);
    const stock = interaction.options.getInteger('stock', true);
    const category = interaction.options.getString('category') || 'General';
    const image = interaction.options.getString('image') || null;
    const enabled = interaction.options.getBoolean('enabled') ?? true;
    const purchaseLimit = interaction.options.getInteger('purchase-limit');
    const fulfillmentRole = interaction.options.getRole('fulfillment-role');
    const itemId = createShopItem(ctx.db, {
      name, description, price, stock, category, imageUrl: image, enabled, purchaseLimit,
      fulfillmentRoleId: fulfillmentRole?.id ?? null,
    }, interaction.user.id);
    return interaction.reply({
      content: `Added shop item **${name}** (ID: \`${itemId}\`) for ${formatCurrency(price, getEconomySettings(ctx.db).currencyName)}.${fulfillmentRole ? ` Purchase logs will notify <@&${fulfillmentRole.id}>.` : ''}`,
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
  }
  if (action === 'item-edit') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const itemId = interaction.options.getString('item-id', true);
    const fulfillmentRole = interaction.options.getRole('fulfillment-role');
    const removeFulfillmentRole = interaction.options.getBoolean('remove-fulfillment-role') === true;
    if (fulfillmentRole && removeFulfillmentRole) {
      return interaction.reply({ content: 'Choose a fulfillment role or remove the saved role, not both.', ephemeral: true });
    }
    const changes = {
      name: interaction.options.getString('name'),
      description: interaction.options.getString('description'),
      price: interaction.options.getInteger('price'),
      stock: interaction.options.getInteger('stock'),
      category: interaction.options.getString('category'),
      imageUrl: interaction.options.getString('image'),
      purchaseLimit: interaction.options.getInteger('purchase-limit'),
    };
    if (fulfillmentRole) changes.fulfillmentRoleId = fulfillmentRole.id;
    else if (removeFulfillmentRole) changes.fulfillmentRoleId = null;
    const result = editShopItem(ctx.db, itemId, changes, interaction.user.id);
    return interaction.reply({
      content: result.updated
        ? `Updated **${result.item.name}** (\`${itemId}\`).${fulfillmentRole ? ` Purchase logs will notify <@&${fulfillmentRole.id}>.` : removeFulfillmentRole ? ' Fulfillment-role notifications are disabled.' : ''}`
        : 'Shop item not found or no editable fields were provided.',
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
  }
  if (action === 'item-remove') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const result = removeShopItem(ctx.db, interaction.options.getString('item-id', true), interaction.user.id);
    return interaction.reply({ content: result.removed ? 'Shop item removed from the active catalog. Existing purchase records are preserved.' : 'Shop item not found.', ephemeral: true });
  }
  if (action === 'item-toggle') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const itemId = interaction.options.getString('item-id', true);
    const enabled = interaction.options.getBoolean('enabled', true);
    const result = editShopItem(ctx.db, itemId, { enabled }, interaction.user.id);
    return interaction.reply({ content: result.updated ? `**${result.item.name}** is now ${enabled ? 'enabled' : 'disabled'}.` : 'Shop item not found.', ephemeral: true });
  }
  if (action === 'manage') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const settings = getEconomySettings(ctx.db);
    const items = listShopItems(ctx.db, true);
    const description = `**Automatic cash drops:** ${settings.cashDropsEnabled ? 'Enabled' : 'Disabled'} • every ${settings.cashDropIntervalMinutes} minutes • ${formatCurrency(settings.cashDropAmount, settings.currencyName)} each • ${settings.cashDropMaxClaims} claims\n**Panel color:** #${settings.panelColor.toString(16).padStart(6, '0').toUpperCase()} • **Shop color:** #${settings.shopColor.toString(16).padStart(6, '0').toUpperCase()}\n**Products:** ${items.length} active or disabled\n\nUse \/salary to manage Town Jobs pay, \/economy configure for rewards/drop settings, and \/economy item-add, item-edit, item-toggle, or item-remove for products.`;
    return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.management, 'Economy Management', description)], ephemeral: true });
  }
  if (action === 'inventory') {
    const inventory = getPlayerInventory(ctx.db, interaction.user.id);
    const description = inventory.length
      ? inventory.map((entry) => `**${entry.item_name}** • Qty: ${entry.quantity}\n${entry.description || 'No description'}`).join('\n\n')
      : 'You do not own any shop items yet.';
    return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.info, '🎒 Inventory', description.slice(0, 4000))], ephemeral: true });
  }
  if (action === 'history') {
    const history = getPlayerPurchaseHistory(ctx.db, interaction.user.id, 20);
    const description = history.length
      ? history.map((entry) => `**${entry.item_name}** • ${entry.quantity}x • ${formatCurrency(entry.total_cost, getEconomySettings(ctx.db).currencyName)} • <t:${Math.floor(new Date(entry.created_at).getTime() / 1000)}:d>`).join('\n')
      : 'You have not purchased any items yet.';
    return interaction.reply({ embeds: [makeEmbed(config.EMBED_COLORS.info, '🧾 Purchase History', description.slice(0, 4000))], ephemeral: true });
  }
  if (action === 'purchase') {
    const productQuery = interaction.options.getString('product', true).trim();
    const item = ctx.db.prepare('SELECT id, name FROM economy_shop_items WHERE deleted = 0 AND (id = ? OR lower(name) = lower(?)) LIMIT 1')
      .get(productQuery, productQuery);
    if (!item) return interaction.reply({ content: 'That shop product could not be found. Browse `/economy shop` for available product names.', ephemeral: true });
    const quantity = interaction.options.getInteger('quantity') ?? 1;
    let prepared;
    try {
      prepared = prepareShopPurchase(ctx.db, interaction.user.id, item.id, quantity);
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
    if (!prepared.prepared) {
      const reasons = { missing: 'That item does not exist.', disabled: 'That item is disabled.', stock: 'There is not enough stock available.', funds: 'You do not have enough money to purchase this item.', limit: 'You have reached the purchase limit for this item.', pending: 'You already have a pending confirmation for this item.', quantity: 'Membership insurance can only be purchased one at a time.', 'membership-active': 'You already have an active insurance membership.' };
      return interaction.reply({ content: reasons[prepared.reason] || 'That purchase could not be started.', ephemeral: true });
    }
    return interaction.reply(shopPurchaseConfirmationPayload(prepared));
  }
  return interaction.reply({ content: 'This shop action is not available yet.', ephemeral: true });
}

function economyStaffComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('gv:economy:staff:settings').setLabel('Rewards & Colors').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('gv:economy:staff:products').setLabel('Products').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:staff:salaries').setLabel('Salaries').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:staff:audit').setLabel('Economy Audit').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:staff:balance').setLabel('Adjust Balance').setStyle(ButtonStyle.Danger),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('gv:economy:staff:toggle-drops').setLabel('Toggle Cash Drops').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('gv:economy:staff:work-rewards').setLabel('Work & Daily Rewards').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('gv:economy:staff:manual-drop').setLabel('Manual Cash Drop').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('gv:economy:staff:drop-history').setLabel('Drop History').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:staff:purchases').setLabel('Purchase Review').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('gv:economy:staff:transactions').setLabel('Transaction Review').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('gv:economy:staff:game-settings').setLabel('Delivery Rush Settings').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('mgmt:overview').setLabel('Back to Management').setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder()
        .setCustomId('gv:economy:staff:reset-person-select')
        .setPlaceholder('Select a person to reset wallet + bank balance'),
    ),
  ];
}

function economyStaffEmbed(db) {
  const settings = getEconomySettings(db);
  const nextDrop = getConfigValue(db, 'ECONOMY_CASH_DROP_NEXT_AT');
  return makeEmbed(config.EMBED_COLORS.management, 'GV GR Economy Management',
    `**Work:** ${formatCurrency(settings.minimumReward, settings.currencyName)}–${formatCurrency(settings.maximumReward, settings.currencyName)} every ${settings.cooldownMinutes} minutes\n`
    + `**Town Jobs salaries:** ${getConfigValue(db, 'TOWN_JOBS_SALARIES_ENABLED') === false ? 'Paused' : 'Running'} • manage with \/salary\n`
    + `**Cash drops:** ${settings.cashDropsEnabled ? 'Enabled' : 'Disabled'} • every ${settings.cashDropIntervalMinutes}m • ${settings.cashDropMaxClaims} players × ${formatCurrency(settings.cashDropAmount, settings.currencyName)}${nextDrop ? `\n**Next drop:** <t:${Math.floor(new Date(nextDrop).getTime() / 1000)}:R>` : ''}\n`
    + `**HEX colors:** Panel #${settings.panelColor.toString(16).padStart(6, '0').toUpperCase()} • Shop #${settings.shopColor.toString(16).padStart(6, '0').toUpperCase()}\n\nUse product commands \/economy item-add, item-edit, item-toggle, and item-remove to manage the catalog.`);
}

function economyStaffSettingsModal() {
  const modal = new ModalBuilder().setCustomId('gv:economy:modal:staff-settings').setTitle('Cash Drops & HEX Colors');
  const fields = [
    ['drop-amount', 'Cash drop amount per player'],
    ['drop-interval', 'Cash drop interval in minutes'],
    ['drop-claims', 'Maximum cash drop claims'],
    ['panel-color', 'Panel HEX color (#RRGGBB)'],
    ['shop-color', 'Shop HEX color (#RRGGBB)'],
  ];
  for (const [id, label] of fields) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(12)
        .setPlaceholder(id.endsWith('color') ? 'Example: #21A67A.' : 'Leave blank to keep the current setting.'),
    ));
  }
  return modal;
}

function economyWorkRewardsModal() {
  const modal = new ModalBuilder().setCustomId('gv:economy:modal:staff-work-rewards').setTitle('Work & Daily Rewards');
  for (const [id, label] of [
    ['work-min', 'Minimum Work reward'],
    ['work-max', 'Maximum Work reward'],
    ['daily-amount', 'Daily reward amount'],
    ['daily-cooldown', 'Daily cooldown hours'],
  ]) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(12)
        .setPlaceholder('Leave blank to keep the current setting.'),
    ));
  }
  return modal;
}

function economyDeliverySettingsModal(db) {
  const settings = getEconomySettings(db);
  const modal = new ModalBuilder().setCustomId('gv:economy:modal:staff-delivery-settings').setTitle('Game & Delivery Rush Settings');
  for (const [id, label, value] of [
    ['game-max-bet', 'Maximum game wager', settings.maximumBet],
    ['delivery-min', 'Minimum delivery reward', settings.deliveryMinimumReward],
    ['delivery-max', 'Maximum delivery reward', settings.deliveryMaximumReward],
    ['delivery-cooldown', 'Cooldown in minutes', settings.deliveryCooldownMinutes],
  ]) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(12).setValue(String(value))
        .setPlaceholder('Enter a positive whole-dollar amount or minutes.'),
    ));
  }
  return modal;
}

function economyManualDropModal(db) {
  const settings = getEconomySettings(db);
  return new ModalBuilder().setCustomId('gv:economy:modal:staff-drop').setTitle('Create Manual Cash Drop')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('amount').setLabel('Cash per player').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12).setValue(String(settings.cashDropAmount)).setPlaceholder('Example: 100.')),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('claims').setLabel('Maximum number of claimants').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3).setValue(String(settings.cashDropMaxClaims)).setPlaceholder('Example: 5 players.')),
    );
}

function economyProductModal(mode, item = null) {
  const modal = new ModalBuilder()
    .setCustomId(mode === 'add' ? 'gv:economy:modal:staff-product:add' : `gv:economy:modal:staff-product:edit:${item.id}`)
    .setTitle(mode === 'add' ? 'Add Economy Product' : 'Edit Economy Product');
  const fields = [
    ['name', 'Product name', item?.name ?? ''],
    ['price', 'Price in dollars', String(item?.price ?? '')],
    ['stock', 'Available stock', String(item?.stock ?? '')],
    ['description', 'Product description', item?.description ?? ''],
    ['category', 'Category', item?.category ?? 'General'],
  ];
  for (const [id, label, value] of fields) {
    const placeholders = {
      name: 'Example: GV GR Hoodie.',
      price: 'Enter the whole-dollar price.',
      stock: 'Enter the available quantity.',
      description: 'Describe what the player receives.',
      category: 'Example: Apparel or Vehicles.',
    };
    const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(id === 'description' ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(id !== 'description').setMaxLength(id === 'description' ? 500 : 100)
      .setPlaceholder(placeholders[id]);
    if (value) input.setValue(value);
    modal.addComponents(new ActionRowBuilder().addComponents(
      input,
    ));
  }
  return modal;
}

function economyProductImageModal(item) {
  return new ModalBuilder().setCustomId(`gv:economy:modal:staff-product-image:${item.id}`).setTitle('Set Product Image')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId('image').setLabel('HTTPS image URL (blank removes image)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(500).setValue(item.image_url ?? '').setPlaceholder('https://example.com/product.png'),
    ));
}

function economyProductsPayload(db) {
  const items = listShopItems(db, true);
  const embedDescription = items.length
    ? items.slice(0, 25).map((item) => `**${item.name}** • ${formatCurrency(item.price, getEconomySettings(db).currencyName)} • stock ${item.stock} • ${item.enabled ? 'enabled' : 'disabled'}`).join('\n\n')
    : 'No products exist yet. Use Add Product to create the first item.';
  const components = [];
  if (items.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('gv:economy:staff:product-select').setPlaceholder('Select a product to manage')
        .addOptions(items.slice(0, 25).map((item) => ({
          label: item.name.slice(0, 100),
          value: item.id,
          description: `${item.enabled ? 'Enabled' : 'Disabled'} • stock ${item.stock}`.slice(0, 100),
        }))),
    ));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('gv:economy:staff:add-product').setLabel('Add Product').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('gv:economy:staff:back').setLabel('Back to Economy').setStyle(ButtonStyle.Secondary),
  ));
  return { embeds: [makeEmbed(config.EMBED_COLORS.management, 'Economy Products', embedDescription.slice(0, 3900))], components };
}

function economyBalanceModal() {
  const modal = new ModalBuilder().setCustomId('gv:economy:modal:staff-balance').setTitle('Adjust Player Wallet');
  for (const [id, label, maxLength] of [
    ['user-id', 'Player Discord ID', 20],
    ['amount', 'Signed amount (+credit / -debit)', 12],
    ['reason', 'Required audit reason', 500],
  ]) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(id === 'reason' ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(true).setMaxLength(maxLength)
        .setPlaceholder(id === 'user-id' ? 'Enter the target member Discord ID.' : id === 'amount' ? 'Example: +500 or -250.' : 'Add context for the permanent audit log.'),
    ));
  }
  return modal;
}

async function handleEconomyManagementButton(interaction, ctx, routedCustomId = interaction.customId) {
  if (routedCustomId !== 'mgmt:economy' && !routedCustomId.startsWith('gv:economy:staff:')) return null;
  const resetPerson = routedCustomId.match(/^gv:economy:staff:reset-person-confirm:([^:]+)$/);
  if (resetPerson && !interaction.deferred && !interaction.replied && typeof interaction.deferUpdate === 'function') {
    await interaction.deferUpdate();
  }
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (routedCustomId === 'mgmt:economy') {
    return interaction.reply({ embeds: [economyStaffEmbed(ctx.db)], components: economyStaffComponents(), ephemeral: true });
  }
  if (resetPerson) {
    const userId = resetPerson[1];
    const result = ctx.db.transaction(() => {
      const account = ctx.db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?').get(userId);
      if (!account) return { reset: false };
      ctx.db.prepare('UPDATE economy_accounts SET wallet_balance = 0, bank_balance = 0 WHERE user_id = ?').run(userId);
      recordEconomyAudit(ctx.db, {
        actorId: interaction.user.id,
        targetId: userId,
        action: 'person_balances_reset',
        reason: 'Wallet and bank balances reset from Economy Management.',
        previousValue: JSON.stringify({ wallet: account.wallet_balance, bank: account.bank_balance }),
        newValue: JSON.stringify({ wallet: 0, bank: 0 }),
      });
      return { reset: true };
    })();
    const payload = {
      embeds: [economyStaffEmbed(ctx.db)],
      components: economyStaffComponents(),
      content: result.reset ? `Wallet and bank balances reset for <@${userId}>.` : 'That person has no economy account to reset.',
    };
    return interaction.deferred ? interaction.editReply(payload) : interaction.update(payload);
  }
  const productAction = routedCustomId.match(/^gv:economy:staff:product:(edit|toggle|remove|image):([a-f0-9-]{36})$/);
  if (productAction) {
    const [, action, itemId] = productAction;
    const item = ctx.db.prepare('SELECT * FROM economy_shop_items WHERE id = ? AND deleted = 0').get(itemId);
    if (!item) return interaction.reply({ content: 'That economy product is no longer available.', ephemeral: true });
    if (action === 'edit') return interaction.showModal(economyProductModal('edit', item));
    if (action === 'image') return interaction.showModal(economyProductImageModal(item));
    if (action === 'remove') {
      removeShopItem(ctx.db, itemId, interaction.user.id);
      return interaction.update(economyProductsPayload(ctx.db));
    }
    editShopItem(ctx.db, itemId, { enabled: !item.enabled }, interaction.user.id);
    return interaction.update(economyProductsPayload(ctx.db));
  }
  const action = routedCustomId.split(':').at(-1);
  if (action === 'settings') return interaction.showModal(economyStaffSettingsModal());
  if (action === 'work-rewards') return interaction.showModal(economyWorkRewardsModal());
  if (action === 'game-settings') return interaction.showModal(economyDeliverySettingsModal(ctx.db));
  if (action === 'manual-drop') return interaction.showModal(economyManualDropModal(ctx.db));
  if (action === 'balance') return interaction.showModal(economyBalanceModal());
  if (action === 'add-product') return interaction.showModal(economyProductModal('add'));
  if (action === 'back') return interaction.update({ embeds: [economyStaffEmbed(ctx.db)], components: economyStaffComponents() });
  if (action === 'toggle-drops') {
    const enabled = !getEconomySettings(ctx.db).cashDropsEnabled;
    setConfigValue(ctx.db, 'ECONOMY_CASH_DROPS_ENABLED', enabled);
    recordEconomyAudit(ctx.db, { actorId: interaction.user.id, action: 'cash_drops_toggled', newValue: String(enabled) });
    return interaction.update({ embeds: [economyStaffEmbed(ctx.db)], components: economyStaffComponents() });
  }
  if (action === 'products') {
    return interaction.update(economyProductsPayload(ctx.db));
  }
  if (action === 'salaries') {
    const rows = ctx.db.prepare('SELECT role_id, salary, enabled FROM economy_job_salaries ORDER BY role_id').all();
    const description = rows.length
      ? rows.map((row) => `<@&${row.role_id}> • ${formatCurrency(row.salary, getEconomySettings(ctx.db).currencyName)} / 30m • ${row.enabled ? 'enabled' : 'disabled'}`).join('\n')
      : 'No Town Jobs salaries are configured.';
    return interaction.update({ embeds: [makeEmbed(config.EMBED_COLORS.info, 'Town Jobs Salaries', `${description}\n\nUse \/salary add, set, remove, toggle, policy, pause, or resume to manage payroll.`.slice(0, 4000))], components: economyStaffComponents() });
  }
  if (action === 'audit') {
    const rows = ctx.db.prepare("SELECT action, target_id, actor_id, reason, previous_value, new_value, created_at FROM staff_audit_logs WHERE substr(action, 1, 8) = 'economy_' ORDER BY id DESC LIMIT 15").all();
    const description = rows.length
      ? rows.map((row) => `**${row.action.replace('economy_', '').replaceAll('_', ' ')}** • <@${row.actor_id}> → ${row.target_id === 'economy' ? 'economy settings' : `<@${row.target_id}>`}\n${row.reason || ''}${row.previous_value || row.new_value ? ` • ${row.previous_value ?? '—'} → ${row.new_value ?? '—'}` : ''} • <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`).join('\n\n')
      : 'No economy staff actions have been audited yet.';
    return interaction.update({ embeds: [makeEmbed(config.EMBED_COLORS.info, 'Economy Staff Audit', description.slice(0, 4000))], components: economyStaffComponents() });
  }
  if (action === 'drop-history') {
    const rows = ctx.db.prepare('SELECT * FROM economy_cash_drops ORDER BY created_at DESC LIMIT 15').all();
    const description = rows.length
      ? rows.map((row) => `**${formatCurrency(row.amount, getEconomySettings(ctx.db).currencyName)}** • ${row.claim_count}/${row.max_claims} claimed • **${row.status}**\n<#${row.channel_id}> • <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`).join('\n\n')
      : 'No cash drops have been recorded.';
    return interaction.update({ embeds: [makeEmbed(config.EMBED_COLORS.info, 'Recent Economy Cash Drops', description.slice(0, 4000))], components: economyStaffComponents() });
  }
  if (action === 'purchases') {
    const rows = ctx.db.prepare('SELECT * FROM economy_purchase_history ORDER BY created_at DESC LIMIT 15').all();
    const description = rows.length
      ? rows.map((row) => `**${row.item_name}** • ${row.quantity}x • ${formatCurrency(row.total_cost, getEconomySettings(ctx.db).currencyName)}\n<@${row.user_id}> • <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`).join('\n\n')
      : 'No shop purchases have been recorded.';
    return interaction.update({ embeds: [makeEmbed(config.EMBED_COLORS.info, 'Recent Shop Purchases', description.slice(0, 4000))], components: economyStaffComponents() });
  }
  if (action === 'transactions') {
    const rows = getEconomyTransactions(ctx.db, null, 15);
    const description = rows.length
      ? rows.map((row) => {
        let note = '';
        try { note = JSON.parse(row.metadata_json).description || ''; } catch {}
        return `**${row.type.replaceAll('_', ' ')}** • ${formatCurrency(row.amount, getEconomySettings(ctx.db).currencyName)}\n<@${row.user_id}>${note ? ` • ${note}` : ''} • <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`;
      }).join('\n\n')
      : 'No economy transactions have been recorded.';
    return interaction.update({ embeds: [makeEmbed(config.EMBED_COLORS.info, 'Recent Economy Transactions', description.slice(0, 4000))], components: economyStaffComponents() });
  }
  return interaction.reply({ content: 'Unknown economy management action.', ephemeral: true });
}

async function handleEconomyManagementSelect(interaction, ctx) {
  if (interaction.customId === 'gv:economy:staff:reset-person-select') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const userId = interaction.values[0];
    const account = ctx.db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?').get(userId);
    const wallet = account?.wallet_balance ?? 0;
    const bank = account?.bank_balance ?? 0;
    return interaction.update({
      embeds: [makeEmbed(config.EMBED_COLORS.warning, 'Confirm Person Balance Reset',
        `<@${userId}>\n**Current wallet:** ${formatCurrency(wallet, getEconomySettings(ctx.db).currencyName)}\n**Current bank:** ${formatCurrency(bank, getEconomySettings(ctx.db).currencyName)}\n\nThis resets only this person’s wallet and bank to zero. Shop, jobs, settings, and history are preserved.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:economy:staff:reset-person-confirm:${userId}`).setLabel('Confirm Reset').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('gv:economy:staff:back').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      )],
    });
  }

  if (interaction.customId !== 'gv:economy:staff:product-select') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const itemId = interaction.values[0];
  const item = ctx.db.prepare('SELECT * FROM economy_shop_items WHERE id = ? AND deleted = 0').get(itemId);
  if (!item) return interaction.reply({ content: 'That economy product is no longer available.', ephemeral: true });
  const settings = getEconomySettings(ctx.db);
  return interaction.update({
    embeds: [makeEmbed(config.EMBED_COLORS.management, item.name,
      `${item.description || 'No description'}\n\n**Price:** ${formatCurrency(item.price, settings.currencyName)}\n**Stock:** ${item.stock}\n**Category:** ${item.category}\n**Status:** ${item.enabled ? 'Enabled' : 'Disabled'}`)],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:economy:staff:product:edit:${item.id}`).setLabel('Edit').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`gv:economy:staff:product:toggle:${item.id}`).setLabel(item.enabled ? 'Disable' : 'Enable').setStyle(item.enabled ? ButtonStyle.Secondary : ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`gv:economy:staff:product:remove:${item.id}`).setLabel('Remove').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`gv:economy:staff:product:image:${item.id}`).setLabel('Image').setStyle(ButtonStyle.Secondary),
      ),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('gv:economy:staff:products').setLabel('Back to Products').setStyle(ButtonStyle.Secondary)),
    ],
  });
}

async function handleEconomyUserSelect(interaction, ctx) {
  if (interaction.customId === 'gv:economy:transfer:recipient') {
    return handleTransferUserSelect(interaction);
  }
  if (interaction.customId === 'gv:economy:staff:reset-person-select') {
    return handleEconomyManagementSelect(interaction, ctx);
  }
  return null;
}

async function handleEconomyLeaderboard(interaction, ctx, ranking = 'wealth') {
  const rows = getEconomyLeaderboard(ctx.db, 10, ranking);
  const currency = getEconomySettings(ctx.db).currencyName;
  const labels = { wealth: 'Total', wallet: 'Wallet balance', bank: 'Bank balance', earnings: 'Lifetime earnings' };
  const metric = { wealth: (row) => row.wallet_balance + row.bank_balance, wallet: (row) => row.wallet_balance, bank: (row) => row.bank_balance, earnings: (row) => row.lifetime_earnings }[ranking];
  const description = rows.length
    ? rows.map((row, index) => `${index + 1}. <@${row.user_id}> • ${labels[ranking]} ${formatCurrency(metric(row), currency)}${ranking === 'wealth' ? ` (wallet ${formatCurrency(row.wallet_balance, currency)} • bank ${formatCurrency(row.bank_balance, currency)})` : ''}`).join('\n')
    : 'No economy accounts have been created yet.';
  return interaction.reply({ embeds: [makeEmbed(getEconomySettings(ctx.db).panelColor, `🏆 Economy Leaderboard • ${labels[ranking]}`, description.slice(0, 4000))], ephemeral: true });
}

async function publishEconomyLeaderboardPanel(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const channel = interaction.options.getChannel?.('channel') ?? interaction.channel;
  const guildId = interaction.guildId ?? interaction.guild?.id;
  if (!channel?.isTextBased() || !channel.send || channel.guildId !== guildId) {
    return interaction.reply({
      content: 'Choose a text channel in this server, or run the command in the channel where the public leaderboard should be posted.',
      ephemeral: true,
    });
  }
  const guild = interaction.guild ?? interaction.client.guilds?.cache?.get(guildId);
  let botMember = guild?.members?.me;
  if (!botMember && guild?.members?.fetchMe) {
    try {
      botMember = await guild.members.fetchMe();
    } catch (error) {
      console.error('Could not fetch the bot member while checking public leaderboard permissions:', error);
    }
  }
  if (!botMember) {
    return interaction.reply({
      content: 'I could not verify my permissions in that channel. Check the bot’s access to this server and try again.',
      ephemeral: true,
    });
  }
  const permissions = channel.permissionsFor(botMember);
  const panelSettings = getPanelEditorConfig(ctx.db, 'economy_leaderboard');
  if (!permissions?.has(PermissionFlagsBits.ViewChannel)
    || !permissions.has(PermissionFlagsBits.SendMessages)
    || (panelSettings.headerImageUrl && !permissions.has(PermissionFlagsBits.EmbedLinks))) {
    return interaction.reply({
      content: 'The bot needs View Channel and Send Messages in the target channel (and Embed Links if the panel uses an image).',
      ephemeral: true,
    });
  }

  const payload = economyPublicLeaderboardPayload(ctx.db);
  const savedChannelId = getConfigValue(ctx.db, 'ECONOMY_LEADERBOARD_PANEL_CHANNEL_ID');
  const savedMessageId = getConfigValue(ctx.db, 'ECONOMY_LEADERBOARD_PANEL_MESSAGE_ID');
  let message = null;
  if (savedChannelId === channel.id && validId(savedMessageId)) {
    try {
      const previous = await channel.messages.fetch(savedMessageId);
      if (previous.author?.id === interaction.client.user?.id) {
        message = await previous.edit(payload);
      }
    } catch (error) {
      if (error.code !== 10008) console.error('Could not refresh the public Economy Leaderboard:', error);
    }
  }
  const refreshed = Boolean(message);
  if (!message) {
    try {
      message = await channel.send(payload);
    } catch (error) {
      console.error('Could not post the public Economy Leaderboard:', error);
      return interaction.reply({
        content: 'I could not post the public Economy Leaderboard. Check the channel permissions and try again.',
        ephemeral: true,
      });
    }
  }
  if (!refreshed && savedChannelId && savedChannelId !== channel.id && validId(savedMessageId)) {
    try {
      const oldChannel = await interaction.client.channels.fetch(savedChannelId);
      const oldMessage = oldChannel?.isTextBased() ? await oldChannel.messages.fetch(savedMessageId) : null;
      if (oldMessage?.author?.id === interaction.client.user?.id) await oldMessage.delete();
    } catch (error) {
      if (error.code !== 10003 && error.code !== 10008) {
        console.error('Could not remove the previous public Economy Leaderboard:', error);
      }
    }
  }
  setConfigValue(ctx.db, 'ECONOMY_LEADERBOARD_PANEL_CHANNEL_ID', channel.id);
  setConfigValue(ctx.db, 'ECONOMY_LEADERBOARD_PANEL_MESSAGE_ID', message.id);
  return interaction.reply({
    content: `Public Economy Leaderboard ${refreshed ? 'refreshed' : 'posted'} in <#${channel.id}>.`,
    ephemeral: true,
  });
}

function economyPublicLeaderboardPayload(db, page = 0, variables = {}) {
  const pageSize = 10;
  const accountCount = db.prepare('SELECT COUNT(*) AS count FROM economy_accounts').get().count;
  const pageCount = Math.max(1, Math.ceil(accountCount / pageSize));
  const safePage = Number.isSafeInteger(page) ? Math.min(Math.max(page, 0), pageCount - 1) : 0;
  const rows = db.prepare(`
    SELECT user_id, wallet_balance, bank_balance, lifetime_earnings
    FROM economy_accounts
    ORDER BY wallet_balance + bank_balance DESC, lifetime_earnings DESC, user_id ASC
    LIMIT ? OFFSET ?
  `).all(pageSize, safePage * pageSize);
  const shown = rows;
  const economySettings = getEconomySettings(db);
  const panelSettings = getPanelEditorConfig(db, 'economy_leaderboard');
  const embed = renderPanelEmbed(db, 'economy_leaderboard', {
    currency: economySettings.currencyName,
    ...variables,
  });
  if (getPanelReviewSettings(db, config.SERVER_ID, 'economy_leaderboard').enabled) {
    appendReviewFooter(embed, reviewLine(db, config.SERVER_ID, 'economy_leaderboard', 'permanent', 'economy_leaderboard'));
  }
  const container = new ContainerBuilder().setAccentColor(embed.data.color ?? economySettings.panelColor);

  if (embed.data.image?.url && panelSettings.headerImagePosition === 'top') {
    const image = new MediaGalleryItemBuilder().setURL(embed.data.image.url);
    if (panelSettings.headerImageAltText) image.setDescription(panelSettings.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
    if (panelSettings.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }
  }
  if (embed.data.author?.name) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`*${embed.data.author.name}*`));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${embed.data.title ?? '🏆 GV GR • ECONOMY LEADERBOARD'}`));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  if (embed.data.description) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(embed.data.description));
  }
  for (const field of embed.data.fields ?? []) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${field.name}**\n${field.value}`));
  }
  const leaderboard = shown.length
    ? shown.map((row, index) => {
      const rank = safePage * pageSize + index + 1;
      const icon = ['🥇', '🥈', '🥉'][rank - 1] ?? '🔹';
      const total = row.wallet_balance + row.bank_balance;
      return `${icon} **#${rank}** <@${row.user_id}>\n　💰 **${formatCurrency(total, economySettings.currencyName)}** • 👛 ${formatCurrency(row.wallet_balance, economySettings.currencyName)} • 🏦 ${formatCurrency(row.bank_balance, economySettings.currencyName)}`;
    }).join('\n\n')
    : 'No economy accounts have been created yet.';
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(leaderboard));
  if (embed.data.footer?.text) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${embed.data.footer.text}`));
  }
  if (embed.data.image?.url && panelSettings.headerImagePosition === 'bottom') {
    const image = new MediaGalleryItemBuilder().setURL(embed.data.image.url);
    if (panelSettings.headerImageAltText) image.setDescription(panelSettings.headerImageAltText);
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(image));
    if (panelSettings.imageDividerEnabled) {
      container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    }
  }
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`gv:economy:public_leaderboard:page:${safePage - 1}`)
      .setLabel('Previous').setEmoji('⬅️').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
    new ButtonBuilder().setCustomId(`gv:economy:public_leaderboard:page:${safePage}`)
      .setLabel(`Page ${safePage + 1}/${pageCount}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(`gv:economy:public_leaderboard:page:${safePage + 1}`)
      .setLabel('Next').setEmoji('➡️').setStyle(ButtonStyle.Secondary).setDisabled(safePage >= pageCount - 1),
  ));
  const reviewRows = appendReviewButton(db, config.SERVER_ID, 'economy_leaderboard', 'permanent',
    'economy_leaderboard', []);
  const reviewButtonRows = appendPanelReactionGateButton(db, 'economy_leaderboard', reviewRows);
  if (panelSettings.buttonPosition === 'outside') {
    return {
      flags: MessageFlags.IsComponentsV2,
      components: [container, ...reviewButtonRows],
      allowedMentions: { parse: [] },
    };
  }
  for (const row of reviewButtonRows) container.addActionRowComponents(row);
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

async function handleEconomyAdmin(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const target = interaction.options.getUser('member', true);
  const amount = interaction.options.getInteger('amount', true);
  const reason = interaction.options.getString('reason', true);
  const result = adjustPlayerBalance(ctx.db, interaction.user.id, target.id, amount, reason);
  return interaction.reply({ content: `Updated <@${target.id}> balance by ${formatCurrency(Math.abs(result.amount), getEconomySettings(ctx.db).currencyName)}. New wallet: ${formatCurrency(result.walletAfter, getEconomySettings(ctx.db).currencyName)}.`, ephemeral: true });
}

async function handleEconomyTransactions(interaction, ctx) {
  const requestedUser = interaction.options.getUser('member');
  let userId = interaction.user.id;
  if (requestedUser && requestedUser.id !== userId) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    userId = requestedUser.id;
  }
  const result = economyTransactionsEmbed(ctx.db, userId, requestedUser ? `${requestedUser.username}'s Transactions` : 'Your Transactions', 0, interaction.user.id);
  return interaction.reply({ embeds: [result.embed], components: result.components, ephemeral: true });
}

async function handleEconomyCommand(interaction, ctx) {
  if (!['economy', 'game'].includes(interaction.commandName)) return null;
  const action = interaction.options.getSubcommand();
  if (action === 'access-role') return configureEconomyAccessRole(interaction, ctx);
  if (action === 'wallet') return showWallet(interaction, ctx);
  if (action === 'work') return work(interaction, ctx);
  if (action === 'configure') return configureEconomy(interaction, ctx);
  if (action === 'panel') return publishEconomyPanel(interaction, ctx);
  if (action === 'leaderboard-panel') return publishEconomyLeaderboardPanel(interaction, ctx);
  if (action === 'daily-panel') return publishEconomyDailyPanel(interaction, ctx);
  if (action === 'daily') return handleDailyRewardCommand(interaction, ctx);
  if (action === 'deposit' || action === 'withdraw' || action === 'transfer') return handleBankCommand(interaction, ctx);
  if (action === 'shop' || action === 'inventory' || action === 'history' || action === 'purchase'
    || action.startsWith('item-') || action === 'manage') return handleShopCommand(interaction, ctx);
  if (action === 'leaderboard') return handleEconomyLeaderboard(interaction, ctx, interaction.options.getString?.('ranking') ?? 'wealth');
  if (action === 'transactions') return handleEconomyTransactions(interaction, ctx);
  if (action === 'admin') return handleEconomyAdmin(interaction, ctx);
  if (action === 'blackjack') return startBlackjackInteraction(interaction, ctx, interaction.options.getInteger('bet', true));
  if (action === 'coinflip' || action === 'roulette') {
    return startQuickGame(interaction, ctx, action, interaction.options.getInteger('bet', true), interaction.options.getString('choice', true));
  }
  if (action === 'dice') return startQuickGame(interaction, ctx, 'dice', interaction.options.getInteger('bet', true), interaction.options.getString('choice', true));
  if (action === 'scratch' || action === 'slots') return startQuickGame(interaction, ctx, action, interaction.options.getInteger('bet', true));
  if (action === 'chicken') return startChickenInteraction(interaction, ctx, interaction.options.getInteger('bet', true));
  if (action === 'mines') return startMinesInteraction(
    interaction,
    ctx,
    interaction.options.getInteger('bet', true),
    interaction.options.getInteger('mine-count') ?? 3,
  );
  if (action === 'lucky-draw') return startLuckyDrawInteraction(interaction, ctx, interaction.options.getInteger('bet', true));
  return interaction.reply({ content: 'That economy command is not available yet.', ephemeral: true });
}

async function handleEconomyModal(interaction, ctx) {
  const purchaseModal = interaction.customId.match(/^gv:economy:modal:purchase:(contact|money):([a-f0-9-]{36})$/);
  if (purchaseModal) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const purchase = ctx.db.prepare('SELECT * FROM economy_purchase_history WHERE id = ?').get(purchaseModal[2]);
    if (!purchase) return interaction.reply({ content: 'That shop purchase record is no longer available.', ephemeral: true });
    if (purchase.fulfilled_at) return interaction.reply({ content: 'This shop order has already been marked fulfilled.', ephemeral: true });
    if (purchaseModal[1] === 'contact') {
      const message = interaction.fields.getTextInputValue('message').trim();
      if (!message) return interaction.reply({ content: 'Enter a message to send to the buyer.', ephemeral: true });
      try {
        const buyer = await interaction.client.users.fetch(purchase.user_id);
        await buyer.send({
          content: `A staff member contacted you about your **${purchase.item_name}** shop purchase:\n\n${message}`,
          allowedMentions: { parse: [] },
        });
        return interaction.reply({ content: `Your message was sent to <@${purchase.user_id}>.`, ephemeral: true, allowedMentions: { parse: [] } });
      } catch (error) {
        console.error(`Could not contact shop buyer ${purchase.user_id}:`, error.message);
        return interaction.reply({ content: 'I could not DM the buyer. They may have direct messages disabled.', ephemeral: true });
      }
    }
    const rawAmount = interaction.fields.getTextInputValue('amount').trim();
    const amount = Number(rawAmount);
    const reason = interaction.fields.getTextInputValue('reason').trim();
    if (!/^\d{1,12}$/.test(rawAmount) || !Number.isSafeInteger(amount) || amount < 1 || amount > ECONOMY_MAX_BALANCE || !reason) {
      return interaction.reply({ content: 'Enter a whole-dollar amount from 1 to 1,000,000,000 and a required audit reason.', ephemeral: true });
    }
    try {
      const result = adjustPlayerBalance(ctx.db, interaction.user.id, purchase.user_id, amount, `Shop purchase ${purchase.id} (${purchase.item_name}): ${reason}`);
      return interaction.reply({ content: `Added ${formatCurrency(amount, getEconomySettings(ctx.db).currencyName)} to <@${purchase.user_id}>. New wallet balance: ${formatCurrency(result.walletAfter, getEconomySettings(ctx.db).currencyName)}.`, ephemeral: true, allowedMentions: { parse: [] } });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  const transferModal = interaction.customId.match(/^gv:economy:modal:transfer:(\d{17,20})$/);
  if (transferModal) {
    const rawAmount = interaction.fields.getTextInputValue('amount').trim();
    if (!/^\d{1,10}$/.test(rawAmount)) {
      return interaction.reply({ content: 'Enter a whole-dollar amount from 1 to 1,000,000,000.', ephemeral: true });
    }
    const amount = Number(rawAmount);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > ECONOMY_MAX_BALANCE) {
      return interaction.reply({ content: 'Enter a whole-dollar amount from 1 to 1,000,000,000.', ephemeral: true });
    }
    try {
      const confirmation = createTransferConfirmation(ctx.db, {
        senderId: interaction.user.id,
        recipientId: transferModal[1],
        amount,
        description: interaction.fields.getTextInputValue('description'),
        creationKey: interaction.id,
      });
      return interaction.reply(transferConfirmationPayload(confirmation, getEconomySettings(ctx.db).currencyName));
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  if (interaction.customId === 'gv:economy:modal:staff-drop') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const settings = getEconomySettings(ctx.db);
    if (!validId(settings.cashDropChannelId)) {
      return interaction.reply({ content: 'Configure the cash drop channel with `/economy configure drop-channel:<channel>` first.', ephemeral: true });
    }
    const amount = Number(interaction.fields.getTextInputValue('amount').trim());
    const maxClaims = Number(interaction.fields.getTextInputValue('claims').trim());
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > ECONOMY_MAX_BALANCE
      || !Number.isSafeInteger(maxClaims) || maxClaims < 1 || maxClaims > 100) {
      return interaction.reply({ content: 'Amount must be 1–1,000,000,000 and claimants must be 1–100.', ephemeral: true });
    }
    const drop = createManualEconomyCashDrop(ctx.db, {
      channelId: settings.cashDropChannelId,
      amount,
      maxClaims,
      lifetimeMinutes: settings.cashDropLifetimeMinutes,
      actorId: interaction.user.id,
    });
    const posted = await postPendingCashDrop(interaction.client, ctx.db, drop, new Date());
    return interaction.reply({
      content: posted.posted
        ? `Manual cash drop posted in <#${drop.channel_id}> for ${formatCurrency(amount, settings.currencyName)} per player (${maxClaims} claimants).`
        : `Manual cash drop saved as pending. It will be retried by the scheduled worker; check the channel and bot permissions.`,
      ephemeral: true,
    });
  }
  const imageModal = interaction.customId.match(/^gv:economy:modal:staff-product-image:([a-f0-9-]{36})$/);
  if (imageModal) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const imageUrl = interaction.fields.getTextInputValue('image').trim();
    try {
      const result = editShopItem(ctx.db, imageModal[1], { imageUrl: imageUrl || null }, interaction.user.id);
      return interaction.reply({ content: result.updated ? `Image ${imageUrl ? 'saved' : 'removed'} for **${result.item.name}**.` : 'That product no longer exists.', ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  if (interaction.customId === 'gv:economy:modal:staff-delivery-settings') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const current = getEconomySettings(ctx.db);
    const fields = [
      ['game-max-bet', 'ECONOMY_GAME_MAX_BET', 'maximumBet', current.maximumBet],
      ['delivery-min', 'ECONOMY_DELIVERY_MIN_REWARD', 'deliveryMinimumReward', current.deliveryMinimumReward],
      ['delivery-max', 'ECONOMY_DELIVERY_MAX_REWARD', 'deliveryMaximumReward', current.deliveryMaximumReward],
      ['delivery-cooldown', 'ECONOMY_DELIVERY_COOLDOWN_MINUTES', 'deliveryCooldownMinutes', current.deliveryCooldownMinutes],
    ];
    const next = { ...current };
    const changes = [];
    for (const [field, key, setting, fallback] of fields) {
      const raw = String(interaction.fields.getTextInputValue(field) ?? '').trim();
      if (!raw) continue;
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) return interaction.reply({ content: `${field} must be a whole number.`, ephemeral: true });
      next[setting] = value;
      if (value !== fallback) changes.push([key, value]);
    }
    const invalid = validateDeliverySettings(next);
    if (invalid) return interaction.reply({ content: invalid, ephemeral: true });
    if (!Number.isSafeInteger(next.maximumBet) || next.maximumBet < 1 || next.maximumBet > ECONOMY_MAX_BALANCE) {
      return interaction.reply({ content: 'Maximum game wager must be from 1 to 50 billion.', ephemeral: true });
    }
    if (!changes.length) return interaction.reply({ content: 'No game settings were changed.', ephemeral: true });
    ctx.db.transaction(() => {
      for (const [key, value] of changes) setConfigValue(ctx.db, key, value);
      recordEconomyAudit(ctx.db, { actorId: interaction.user.id, action: 'delivery_settings_updated', newValue: JSON.stringify(Object.fromEntries(changes)) });
    })();
    return interaction.reply({ content: 'Game wager and Delivery Rush settings were saved.', ephemeral: true });
  }
  if (interaction.customId === 'gv:economy:modal:staff-work-rewards') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const current = getEconomySettings(ctx.db);
    const values = [
      ['work-min', 'ECONOMY_WORK_MIN_REWARD', current.minimumReward],
      ['work-max', 'ECONOMY_WORK_MAX_REWARD', current.maximumReward],
      ['daily-amount', 'ECONOMY_DAILY_REWARD_AMOUNT', current.dailyReward],
      ['daily-cooldown', 'ECONOMY_DAILY_REWARD_COOLDOWN_HOURS', current.dailyRewardCooldownHours],
    ];
    const changes = [];
    const next = { minimumReward: current.minimumReward, maximumReward: current.maximumReward, cooldownMinutes: current.cooldownMinutes, dailyReward: current.dailyReward, dailyRewardCooldownHours: current.dailyRewardCooldownHours };
    for (const [field, key, fallback] of values) {
      const raw = interaction.fields.getTextInputValue(field).trim();
      if (!raw) continue;
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) return interaction.reply({ content: `${field} must be a whole number.`, ephemeral: true });
      changes.push([key, value]);
      if (field === 'work-min') next.minimumReward = value;
      if (field === 'work-max') next.maximumReward = value;
      if (field === 'daily-amount') next.dailyReward = value;
      if (field === 'daily-cooldown') next.dailyRewardCooldownHours = value;
      if (fallback === value) changes.pop();
    }
    const workError = validateWorkSettings(next);
    if (workError) return interaction.reply({ content: workError, ephemeral: true });
    if (!Number.isSafeInteger(next.dailyReward) || next.dailyReward < 1 || next.dailyReward > ECONOMY_MAX_BALANCE
      || !Number.isSafeInteger(next.dailyRewardCooldownHours) || next.dailyRewardCooldownHours < 1 || next.dailyRewardCooldownHours > 168) {
      return interaction.reply({ content: 'Daily reward amount must be 1–1,000,000,000 and cooldown must be 1–168 hours.', ephemeral: true });
    }
    if (!changes.length) return interaction.reply({ content: 'No reward settings were changed.', ephemeral: true });
    ctx.db.transaction(() => {
      for (const [key, value] of changes) setConfigValue(ctx.db, key, value);
      recordEconomyAudit(ctx.db, { actorId: interaction.user.id, action: 'rewards_updated', newValue: JSON.stringify(Object.fromEntries(changes)) });
    })();
    return interaction.reply({ content: 'Work and daily reward settings were saved.', ephemeral: true });
  }
  const productModal = interaction.customId.match(/^gv:economy:modal:staff-product:(add|edit)(?::([a-f0-9-]{36}))?$/);
  if (productModal) {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const name = interaction.fields.getTextInputValue('name').trim();
    const price = Number(interaction.fields.getTextInputValue('price').trim());
    const stock = Number(interaction.fields.getTextInputValue('stock').trim());
    const description = interaction.fields.getTextInputValue('description').trim();
    const category = interaction.fields.getTextInputValue('category').trim() || 'General';
    if (!name || !Number.isSafeInteger(price) || price < 1 || price > ECONOMY_MAX_BALANCE
      || !Number.isSafeInteger(stock) || stock < 0 || stock > 1_000_000) {
      return interaction.reply({ content: 'Provide a product name, price from 1 to 1,000,000,000, and stock from 0 to 1,000,000.', ephemeral: true });
    }
    if (productModal[1] === 'add') {
      const itemId = createShopItem(ctx.db, { name, price, stock, description, category }, interaction.user.id);
      return interaction.reply({ content: `Created **${name}** (\`${itemId}\`).`, ephemeral: true });
    }
    const result = editShopItem(ctx.db, productModal[2], { name, price, stock, description, category }, interaction.user.id);
    return interaction.reply({ content: result.updated ? `Updated **${name}**.` : 'That product no longer exists.', ephemeral: true });
  }
  if (interaction.customId === 'gv:economy:modal:staff-settings') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const settings = getEconomySettings(ctx.db);
    const fields = {
      'drop-amount': ['ECONOMY_CASH_DROP_AMOUNT', settings.cashDropAmount, 1, ECONOMY_MAX_BALANCE],
      'drop-interval': ['ECONOMY_CASH_DROP_INTERVAL_MINUTES', settings.cashDropIntervalMinutes, 1, 1440],
      'drop-claims': ['ECONOMY_CASH_DROP_MAX_CLAIMS', settings.cashDropMaxClaims, 1, 100],
    };
    const changes = [];
    for (const [field, [key, , minimum, maximum]] of Object.entries(fields)) {
      const value = interaction.fields.getTextInputValue(field).trim();
      if (!value) continue;
      const number = Number(value);
      if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
        return interaction.reply({ content: `${field} must be a whole number between ${minimum} and ${maximum}.`, ephemeral: true });
      }
      changes.push([key, number]);
    }
    for (const [field, key] of [['panel-color', 'ECONOMY_PANEL_COLOR'], ['shop-color', 'ECONOMY_SHOP_COLOR']]) {
      const value = interaction.fields.getTextInputValue(field).trim();
      if (!value) continue;
      if (!/^#?[0-9a-f]{6}$/i.test(value)) return interaction.reply({ content: 'Colors must be six-digit HEX values such as #1F7AE0.', ephemeral: true });
      changes.push([key, Number.parseInt(value.replace(/^#/, ''), 16)]);
    }
    if (!changes.length) return interaction.reply({ content: 'No economy settings were changed.', ephemeral: true });
    ctx.db.transaction(() => {
      for (const [key, value] of changes) setConfigValue(ctx.db, key, value);
      recordEconomyAudit(ctx.db, { actorId: interaction.user.id, action: 'settings_updated', reason: 'Economy management panel settings', newValue: JSON.stringify(Object.fromEntries(changes)) });
    })();
    return interaction.reply({ content: 'Economy drop and HEX color settings were saved.', ephemeral: true });
  }
  if (interaction.customId === 'gv:economy:modal:staff-balance') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    const userId = interaction.fields.getTextInputValue('user-id').trim();
    const amount = Number(interaction.fields.getTextInputValue('amount').trim());
    const reason = interaction.fields.getTextInputValue('reason').trim();
    if (!validId(userId) || !Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > ECONOMY_MAX_BALANCE || !reason) {
      return interaction.reply({ content: 'Provide a valid Discord user ID, nonzero signed whole amount (up to 1,000,000,000), and audit reason.', ephemeral: true });
    }
    try {
      const result = adjustPlayerBalance(ctx.db, interaction.user.id, userId, amount, reason);
      return interaction.reply({ content: `Adjusted <@${userId}> by ${formatCurrency(Math.abs(amount), getEconomySettings(ctx.db).currencyName)}. New wallet: ${formatCurrency(result.walletAfter, getEconomySettings(ctx.db).currencyName)}.`, ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  if (interaction.customId === 'gv:economy:modal:connect_four:setup') {
    const wager = Number(interaction.fields.getTextInputValue('wager').trim());
    const timerValue = Number(interaction.fields.getTextInputValue('timer').trim());
    const maximumBet = getEconomySettings(ctx.db).maximumBet;
    if (!Number.isSafeInteger(wager) || wager < 0 || wager > maximumBet) {
      return interaction.reply({ content: `Enter a whole-number wager from 0 to ${maximumBet.toLocaleString('en-US')}.`, ephemeral: true });
    }
    if (![0, 30, 60, 120, 300].includes(timerValue)) {
      return interaction.reply({ content: 'Enter a timer of 30, 60, 120, 300, or 0 for no limit.', ephemeral: true });
    }
    if (wager > 0 && ensureEconomyAccount(ctx.db, interaction.user.id).wallet_balance < wager) {
      return interaction.reply({ content: 'You do not have enough wallet funds for that entry wager.', ephemeral: true });
    }
    const match = createChallenge(ctx.db, interaction.guildId, interaction.user.id, wager, timerValue === 0 ? null : timerValue);
    const settings = getEconomySettings(ctx.db);
    const preview = renderPanelEmbed(ctx.db, 'connect_four_challenge', {
      game_name: 'Connect Four',
      host: `<@${interaction.user.id}>`,
      entry_fee: formatCurrency(wager, settings.currencyName),
      potential_prize_pool: formatCurrency(wager * 2, settings.currencyName),
      turn_timer: timerValue === 0 ? 'No limit' : `${timerValue} seconds`,
      player_count: '1',
      game_status: 'Waiting for Player',
      match_id: match.match_id,
      move_count: '0',
      prize_pool: formatCurrency(wager * 2, settings.currencyName),
    });
    return interaction.reply({
      embeds: [preview],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`gv:economy:c4_publish:${match.match_id}`).setLabel('Publish Challenge').setEmoji('📣').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`gv:economy:c4_cancel:${match.match_id}`).setLabel('Cancel').setStyle(ButtonStyle.Danger),
      )],
      ephemeral: true,
    });
  }
  const gameMatch = interaction.customId.match(/^gv:economy:modal:game:(blackjack|coinflip|roulette|chicken|dice|scratch|slots|mines|risk_roll|lucky_draw)$/);
  if (gameMatch) {
    const bet = Number(interaction.fields.getTextInputValue('bet'));
    const maximumBet = getEconomySettings(ctx.db).maximumBet;
    if (!Number.isSafeInteger(bet) || bet < 1 || bet > maximumBet) {
      return interaction.reply({ content: `Enter a whole-number wager from 1 to ${maximumBet.toLocaleString('en-US')}.`, ephemeral: true });
    }
    if (gameMatch[1] === 'blackjack') return startBlackjackInteraction(interaction, ctx, bet);
    if (gameMatch[1] === 'chicken') return startChickenInteraction(interaction, ctx, bet);
    if (gameMatch[1] === 'lucky_draw') return startLuckyDrawInteraction(interaction, ctx, bet);
    if (gameMatch[1] === 'mines') {
      const mineCount = Number(interaction.fields.getTextInputValue('mine-count').trim());
      if (!Number.isSafeInteger(mineCount) || mineCount < 1 || mineCount > 15) {
        return interaction.reply({ content: 'Choose a whole number of mines from 1 to 15.', ephemeral: true });
      }
      return startMinesInteraction(interaction, ctx, bet, mineCount);
    }
    const choice = ['coinflip', 'roulette', 'dice', 'risk_roll'].includes(gameMatch[1])
      ? interaction.fields.getTextInputValue('choice').trim().toLowerCase()
      : null;
    return startQuickGame(interaction, ctx, gameMatch[1], bet, choice);
  }
  const match = interaction.customId.match(/^gv:economy:modal:bank:(deposit|withdraw)$/);
  if (!match) return null;
  const amount = Number(interaction.fields.getTextInputValue('amount'));
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return interaction.reply({ content: 'Enter a positive whole-number amount.', ephemeral: true });
  }
  try {
    const result = match[1] === 'deposit'
      ? depositToBank(ctx.db, interaction.user.id, amount)
      : withdrawFromBank(ctx.db, interaction.user.id, amount);
    const currency = getEconomySettings(ctx.db).currencyName;
    return interaction.reply({ content: `${match[1] === 'deposit' ? 'Deposited' : 'Withdrew'} ${formatCurrency(amount, currency)}. Wallet: ${formatCurrency(result.walletAfter, currency)} • Bank: ${formatCurrency(result.bankAfter, currency)}.`, ephemeral: true });
  } catch (error) {
    return interaction.reply({ content: error.message, ephemeral: true });
  }
}

async function handleEconomyButton(interaction, ctx, routedCustomId = interaction.customId) {
  const publicLeaderboardPage = routedCustomId.match(/^gv:economy:public_leaderboard:page:(\d+)$/);
  if (publicLeaderboardPage) {
    return interaction.update(economyPublicLeaderboardPayload(ctx.db, Number(publicLeaderboardPage[1])));
  }
  if (routedCustomId === 'gv:economy:delivery:start') return startDeliveryRush(interaction, ctx);
  const deliveryChoice = routedCustomId.match(/^gv:economy:delivery:choose:([a-f0-9-]{36}):(fast|safe|shortcut)$/);
  if (deliveryChoice) return chooseDeliveryRoute(interaction, ctx, deliveryChoice[1], deliveryChoice[2]);
  const managementResult = await handleEconomyManagementButton(interaction, ctx);
  if (managementResult) return managementResult;
  const purchaseAction = await handleShopPurchaseActionButton(interaction, ctx, routedCustomId);
  if (purchaseAction) return purchaseAction;
  const gameAction = await handleGameButton(interaction, ctx);
  if (gameAction?.handled) return;
  if (gameAction) return gameAction;
  const transferConfirmation = routedCustomId.match(/^gv:economy:transfer:(confirm|cancel):([a-f0-9-]{36})$/);
  if (transferConfirmation) return handleTransferConfirmation(interaction, ctx, transferConfirmation[1], transferConfirmation[2]);
  if (routedCustomId === 'gv:economy:wallet') return showWallet(interaction, ctx);
  if (routedCustomId === 'gv:economy:work') return work(interaction, ctx);
  if (routedCustomId === 'gv:economy:games') {
    const settings = getEconomySettings(ctx.db);
    const maxBet = formatCurrency(settings.maximumBet, settings.currencyName);
    const embed = renderPanelEmbed(ctx.db, 'economy_games', {
      max_bet: maxBet,
      maximum_bet: maxBet,
      currency: settings.currencyName,
    });
    return interaction.reply(economyEphemeralPanelPayload(embed, economyGamesMenu(), embed.data.color ?? settings.panelColor));
  }
  if (routedCustomId === 'gv:economy:bank') return showBankPanel(interaction, ctx);
  if (routedCustomId === 'gv:economy:transfer') {
    return interaction.reply({
      content: 'Choose who should receive the transfer. No money moves until you review and confirm the amount.',
      components: [new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId('gv:economy:transfer:recipient')
          .setPlaceholder('Select a server member')
          .setMinValues(1)
          .setMaxValues(1),
      )],
      ephemeral: true,
    });
  }
  if (routedCustomId === 'gv:economy:bank:deposit' || routedCustomId === 'gv:economy:bank:withdraw') {
    const action = routedCustomId.endsWith('deposit') ? 'deposit' : 'withdraw';
    return interaction.showModal(amountModal(`gv:economy:modal:bank:${action}`, `Bank ${action}`));
  }
  if (routedCustomId === 'gv:economy:shop') return interaction.reply(shopPagePayload(ctx.db));
  if (routedCustomId === 'gv:economy:leaderboard') return handleEconomyLeaderboard(interaction, ctx);
  if (routedCustomId === 'gv:economy:daily') return handleDailyRewardCommand(interaction, ctx);
  if (routedCustomId === 'gv:economy:inventory') {
    const inventory = getPlayerInventory(ctx.db, interaction.user.id);
    const description = inventory.length
      ? inventory.map((entry) => `**${entry.item_name}** • Qty: ${entry.quantity}\n${entry.description || 'No description'}`).join('\n\n')
      : 'You do not own any shop items yet.';
    return interaction.reply({ embeds: [makeEmbed(getEconomySettings(ctx.db).panelColor, '🎒 Inventory', description.slice(0, 4000))], ephemeral: true });
  }
  if (routedCustomId === 'gv:economy:transactions') {
    const result = economyTransactionsEmbed(ctx.db, interaction.user.id, 'Your Transactions', 0, interaction.user.id);
    return interaction.reply({ embeds: [result.embed], components: result.components, ephemeral: true });
  }
  const transactionPage = routedCustomId.match(/^gv:economy:transactions:page:([^:]+):([^:]+):(-?\d+)$/);
  if (transactionPage) {
    const [, viewerId, targetId, rawPage] = transactionPage;
    if (viewerId !== interaction.user.id) {
      return interaction.reply({ content: 'This transaction history belongs to another viewer.', ephemeral: true });
    }
    if (targetId !== viewerId && !await ensureManagement(interaction, ctx.db)) return;
    const result = economyTransactionsEmbed(ctx.db, targetId, targetId === viewerId ? 'Your Transactions' : 'Member Transactions', Number(rawPage), viewerId);
    return interaction.update({ embeds: [result.embed], components: result.components });
  }
  if (['blackjack', 'coinflip', 'roulette', 'chicken', 'dice', 'scratch', 'slots', 'mines', 'risk_roll', 'lucky_draw', 'connect_four'].some((game) => routedCustomId === `gv:economy:${game}`)) {
    const game = routedCustomId.split(':').at(-1);
    if (game === 'connect_four') return interaction.showModal(connectFourSetupModal(getEconomySettings(ctx.db).currencyName));
    return interaction.showModal(gameBetModal(game));
  }
  const shopPage = routedCustomId.match(/^gv:economy:shop:page:(\d+)$/);
  if (shopPage) {
    const payload = shopPagePayload(ctx.db, Number(shopPage[1]));
    delete payload.ephemeral;
    return interaction.update(payload);
  }
  const purchaseConfirmation = routedCustomId.match(/^gv:economy:shop:(confirm|cancel):([a-f0-9]{32})$/);
  if (purchaseConfirmation) {
    const [, action, confirmationId] = purchaseConfirmation;
    if (action === 'cancel') {
      const cancelled = cancelShopPurchase(ctx.db, confirmationId, interaction.user.id);
      return interaction.update(economyStatusPanel(
        cancelled ? 'Purchase Cancelled' : 'Confirmation Unavailable',
        cancelled ? 'No money was charged.' : 'This purchase confirmation is no longer available.',
        config.EMBED_COLORS.info,
      ));
    }
    let result;
    try {
      result = completeShopPurchase(ctx.db, confirmationId, interaction.user.id, interaction.id);
    } catch (error) {
      return interaction.update(economyStatusPanel('Purchase Not Completed', error.message, config.EMBED_COLORS.error));
    }
    if (!result.purchased) {
      const reasons = {
        owner: 'This purchase confirmation belongs to another player.',
        duplicate: 'This purchase confirmation was already used.',
        expired: 'This purchase confirmation expired. Start a new purchase from the shop.',
        stock: 'There is not enough stock available to complete this purchase.',
        'price-changed': 'The item price changed. Review the current price and confirm a new purchase.',
        funds: 'You do not have enough money to complete this purchase.',
        limit: 'You have reached the purchase limit for this item.',
        missing: 'That item is no longer available.',
        disabled: 'That item is disabled.',
        quantity: 'Membership insurance can only be purchased one at a time.',
        'membership-active': 'You already have an active insurance membership.',
      };
      return interaction.update(economyStatusPanel(
        'Purchase Not Completed',
        reasons[result.reason] ?? 'Purchase could not be completed.',
        config.EMBED_COLORS.error,
      ));
    }
    await interaction.update(economyStatusPanel(
      '✅ Purchase Complete',
      `**${formatCurrency(result.totalCost)}** was charged. Your purchase has been recorded.`,
      config.EMBED_COLORS.active,
    ));
    if (result.duplicate) return;
    if (result.itemId === insuranceShopItemId) {
      try {
        const notice = await require('./insurance').postInsurancePurchaseNotice(interaction, ctx);
        if (!notice.posted) {
          await interaction.followUp({
            content: 'Your membership purchase is active, but the public confirmation could not be posted. Configure the insurance notification channel with `/staffconfig channel`.',
            ephemeral: true,
          });
        }
      } catch (error) {
        console.error('Insurance membership started, but its public confirmation could not be delivered:', error.message);
        await interaction.followUp({ content: 'Your membership purchase is active, but the public confirmation could not be delivered. Management should check the insurance notification channel.', ephemeral: true });
      }
    }
    try {
      const posted = await postShopPurchaseLog(interaction, ctx, result.purchaseId);
      if (!posted.posted) {
        const message = posted.reason === 'not-configured'
          ? ' Purchase logging is not configured; management can set `purchase-log-channel` with `/economy configure`.'
          : ' The configured purchase-log channel is unavailable or cannot send messages.';
        return interaction.followUp({ content: message, ephemeral: true });
      }
    } catch (error) {
      console.error(`Purchase ${result.purchaseId} completed but its log could not be delivered:`, error.message);
      return interaction.followUp({ content: 'Your purchase completed, but its staff log could not be delivered. Management should check the configured log channel and bot permissions.', ephemeral: true });
    }
    return;
  }
  const shopBuy = routedCustomId.match(/^gv:economy:shop:buy:([a-f0-9-]{36})$/);
  if (shopBuy) {
    let prepared;
    try {
      prepared = prepareShopPurchase(ctx.db, interaction.user.id, shopBuy[1]);
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
    if (!prepared.prepared) {
      const reasons = { missing: 'That item is no longer available.', disabled: 'That item is disabled.', stock: 'There is not enough stock available.', funds: 'You do not have enough money to purchase this item.', limit: 'You have reached the purchase limit for this item.', pending: 'You already have a pending confirmation for this item. Finish or cancel it first.', quantity: 'Membership insurance can only be purchased one at a time.', 'membership-active': 'You already have an active insurance membership.' };
      return interaction.reply({ content: reasons[prepared.reason] ?? 'Purchase could not be started.', ephemeral: true });
    }
    return interaction.reply(shopPurchaseConfirmationPayload(prepared));
  }
  const cashDropMatch = routedCustomId.match(/^gv:economy:drop:claim:([a-f0-9-]{36})$/);
  if (cashDropMatch) {
    const result = claimEconomyCashDrop(ctx.db, cashDropMatch[1], interaction.user.id);
    const messages = {
      missing: 'That cash drop could not be found.',
      closed: 'That cash drop has already been fully claimed.',
      expired: 'That cash drop has expired.',
      duplicate: 'You have already claimed this cash drop.',
    };
    if (!result.claimed) return interaction.reply({ content: messages[result.reason] ?? 'That cash drop is unavailable.', ephemeral: true });
    const drop = ctx.db.prepare('SELECT * FROM economy_cash_drops WHERE drop_id = ?').get(result.dropId);
    await updateClaimedCashDropMessage(interaction.client, ctx.db, drop);
    return interaction.reply({ content: `Cash drop claimed: **${formatCurrency(result.amount)}** added to your wallet.`, ephemeral: true });
  }
  return interaction.reply({ content: 'This Economy Panel action is not available yet.', ephemeral: true });
}

module.exports = {
  adjustPlayerBalance,
  claimDailyReward,
  grantDailyStartupBonus,
  processDailyStartupBonus,
  claimEconomyCashDrop,
  claimWorkReward,
  createTransferConfirmation,
  createShopItem,
  depositToBank,
  deliveryRoutes,
  editShopItem,
  economyPanelComponents,
  economyPanelEmbed,
  economyPanelPayload,
  economyDailyPanelComponents,
  economyDailyPanelEmbed,
  economyDailyPanelPayload,
  ensureEconomyAccount,
  getEconomyLeaderboard,
  getEconomySettings,
  ensureEconomyManagement: ensureManagement,
  getEconomyTransactions,
  processEconomyDailyPanel,
  processConnectFourTimers,
  sendEconomyDailyPanel,
  economyGamesMenu,
  connectFourActivePayload,
  connectFourCompletedPayload,
  handleEconomyGameSelect,
  getPlayerInventory,
  getPlayerPurchaseHistory,
  getWallet,
  handleEconomyButton,
  economyPublicLeaderboardPayload,
  shopPagePayload,
  handleEconomyCommand,
  handleEconomyModal,
  handleEconomyManagementButton,
  handleEconomyManagementSelect,
  handleEconomyUserSelect,
  handleShopPurchaseRoleSelect,
  handleTransferUserSelect,
  listShopItems,
  makeDeliveryGameComponents,
  processEconomyCashDrops,
  prepareShopPurchase,
  completeShopPurchase,
  cancelShopPurchase,
  reconcileClaimedCashDropMessages,
  createManualEconomyCashDrop,
  recordEconomyAudit,
  purchaseShopItem,
  postShopPurchaseLog,
  removeShopItem,
  resolveDeliveryGame,
  resolveDeliveryOutcome,
  rewardForDeliveryOutcome,
  recordEconomyTransaction,
  startDeliveryGame,
  transferToPlayer,
  validateDeliverySettings,
  validateWorkSettings,
  walletEmbed,
  withdrawFromBank,
};