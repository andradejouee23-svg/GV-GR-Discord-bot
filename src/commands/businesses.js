const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  LabelBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThumbnailBuilder,
  UserSelectMenuBuilder,
} = require('discord.js');
const { randomBytes, randomUUID } = require('node:crypto');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const {
  acquireBusinessBankruptcyLock,
  acquireBusinessLock,
  applyForBusinessJob,
  businessCounts,
  createBusiness,
  createDemoBusinesses,
  createBusinessJob,
  createBusinessShopItem,
  createBusinessShopItemByAuthorizedActor,
  claimBusinessShopPurchaseAnnouncement,
  decideBusinessApplication,
  fileBusinessBankruptcy,
  fundBusiness,
  getBusiness,
  getBusinessShopPurchase,
  fulfillBusinessShopPurchase,
  hideBusinessShopPurchase,
  listBusinessesForOwner,
  listBusinessJobs,
  listBusinessShopPurchases,
  listBusinessShopItems,
  makeId,
  normalizeBusinessName,
  payBusinessEmployee,
  payAllBusinessEmployees,
  purchaseBusinessItem,
  rateBusiness,
  completeBusinessShopPurchaseAnnouncement,
  releaseBusinessShopPurchaseAnnouncement,
  releaseBusinessLock,
  releaseBusinessBankruptcyLock,
  removeBusinessShopItem,
  saveBusinessCustomFields,
  setBusinessJobActive,
  setBusinessRatingStyle,
  setBusinessShopItemActive,
  setBusinessStatus,
  transferBusinessOwner,
  updateBusinessShopItemByAuthorizedActor,
  setBusinessShopItemActiveByAuthorizedActor,
  removeBusinessShopItemByAuthorizedActor,
  updateBusinessShopItem,
  updateBusinessProfile,
} = require('../services/businesses');
const { getConfigValue, setConfigValue } = require('../utils/discord');
const { applyPanelButtonPosition } = require('../utils/panelLayout');
const { parseDiscordEmoji } = require('../utils/emoji');

const buttonStyles = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
};

function editor() {
  return require('./panelEditor');
}

function panelConfig(db, key) {
  return editor().getPanelEditorConfig(db, key);
}

function interpolate(value, variables) {
  return editor().interpolatePanelText(value ?? '', variables);
}

function customId(action, ...parts) {
  return `gv:business:${action}${parts.length ? `:${parts.join(':')}` : ''}`;
}

function shopItemCustomId(action, businessId, sessionId, itemId) {
  return `gv:business:si:${action}:${businessId}:${sessionId}:${itemId}`;
}

function makeButton(label, id, style = ButtonStyle.Secondary, emoji = null, disabled = false) {
  const button = new ButtonBuilder().setLabel(label.slice(0, 80)).setCustomId(id).setStyle(style).setDisabled(disabled);
  if (emoji && parseDiscordEmoji(String(emoji))) button.setEmoji(emoji);
  return button;
}

function separator() {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}

function businessManagerPayload(title, body, rows = [], images = []) {
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${safeText(title, 240)}`));
  if (body) {
    container.addSeparatorComponents(separator());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(body, 3500)));
  }
  const galleryItems = images.filter((image) => image?.url).map((image) => (
    new MediaGalleryItemBuilder().setURL(image.url).setDescription(image.description)
  ));
  if (galleryItems.length) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...galleryItems));
  }
  if (rows.length) {
    container.addSeparatorComponents(separator());
    rows.forEach((row) => container.addActionRowComponents(row));
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function safeText(value, maxLength = 4000) {
  const text = String(value ?? '').trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function businessVariables(db, business, customFieldsOverride = null) {
  const counts = businessCounts(db, business.business_id);
  const customFields = customFieldsOverride ?? db.prepare(`
    SELECT field_key, value FROM business_custom_fields
    WHERE business_id = ? ORDER BY position
  `).all(business.business_id);
  const variables = {
    business_id: business.business_id,
    business_name: business.name,
    business_description: business.description || '',
    business_desc: business.description || '',
    business_industry: business.industry || '',
    business_location: business.location || '',
    business_owner: `<@${business.owner_id}>`,
    business_owner_id: business.owner_id,
    business_employee_count: String(counts.employees),
    business_open_job_count: String(business.status === 'open' ? counts.openJobs : 0),
    business_rating_percent: String(counts.ratingPercent),
    business_rating_stars: businessRatingStars(counts.ratingAverage),
    business_rating_count: String(counts.ratingCount),
    business_status: business.status === 'open' ? 'Open' : 'Closed',
    business_banner_url: business.banner_url || '',
    business_logo_url: business.logo_url || '',
    business_custom_info: business.custom_info || '',
    business_shop_item_count: String(counts.shopItems),
  };
  for (const field of customFields) variables[`business_custom_${field.field_key}`] = field.value;
  return variables;
}

function publicActionRows(db, businessId, revision, preview = false) {
  const openJobCount = db.prepare(`
    SELECT COUNT(*) AS count FROM business_jobs
    WHERE business_id = ? AND active = 1
  `).get(businessId).count;
  const actions = db.prepare(`
    SELECT * FROM business_panel_actions
    WHERE business_id = ? ORDER BY position LIMIT 5
  `).all(businessId).filter((action) => (
    action.action_type !== 'contact'
      && (action.action_type !== 'apply' || openJobCount > 0)
      && (action.action_type !== 'shop' || listBusinessShopItems(db, businessId).length > 0)
  ));
  const buttons = actions.map((action) => {
    const style = action.action_type === 'shop'
      ? ButtonStyle.Success
      : buttonStyles[action.style] ?? ButtonStyle.Secondary;
    const isLink = action.action_type === 'link';
    const button = new ButtonBuilder()
      .setLabel(action.label.slice(0, 80))
      .setStyle(isLink ? ButtonStyle.Link : style)
      .setDisabled(preview);
    if (action.emoji) button.setEmoji(action.emoji);
    if (isLink) button.setURL(action.action_value);
    else button.setCustomId(customId('action', businessId, String(revision), String(action.position)));
    return button;
  });
  if (!actions.some((action) => action.action_type === 'shop')) {
    buttons.push(makeButton(
      'Shop',
      customId('do', businessId, 'shop', String(revision)),
      ButtonStyle.Success,
      '🛍️',
      preview,
    ));
  }
  if (!actions.some((action) => action.action_type === 'rate')) {
    buttons.push(makeButton('Rate Business', customId('rate', businessId, String(revision)), ButtonStyle.Primary, '⭐', preview));
  }
  const rows = [];
  for (let index = 0; index < buttons.length; index += 5) {
    rows.push(new ActionRowBuilder().addComponents(buttons.slice(index, index + 5)));
  }
  return rows;
}

function sampleBusinessForPreview() {
  return {
    business_id: 'preview_sample_tire_shop',
    name: 'GV GR Demo Tire Shop',
    description: 'A sample Greenville tire shop. Customize this listing with your own business details.',
    industry: 'Automotive',
    location: 'Downtown Greenville',
    owner_id: '123456789012345678',
    status: 'open',
    revision: 1,
    banner_url: 'https://placehold.co/1200x360/2B2D31/4388D1.png?text=DEMO+TIRE+SHOP',
    logo_url: 'https://placehold.co/128x128/4388D1/FFFFFF.png?text=TIRE+LOGO',
    custom_info: '',
  };
}

function businessPublicPayload(db, businessId, {
  preview = false,
  includeVariableGuide = false,
  includeActions = true,
  variables = {},
  settingsOverride = null,
  forumLogoCover = false,
} = {}) {
  const guildId = variables.guild_id ?? config.SERVER_ID;
  const samplePreview = preview && !businessId;
  const business = samplePreview ? sampleBusinessForPreview() : getBusiness(db, businessId, guildId);
  if (!business) return null;
  const settings = { ...(settingsOverride ?? panelConfig(db, 'business_listing')), buttonPosition: 'inside' };
  const colorHex = settings.colorHex ?? '';
  const color = /^#?[0-9a-f]{6}$/i.test(colorHex)
    ? Number.parseInt(colorHex.replace(/^#/, ''), 16)
    : config.EMBED_COLORS.management;
  const sampleFields = samplePreview ? [
    { label: 'Services', value: 'Tire changes, repairs, and towing', field_key: 'services' },
    { label: 'Hours', value: 'Daily, 9 AM–8 PM', field_key: 'hours' },
    { label: 'Phone', value: '555-0100', field_key: 'phone' },
  ] : null;
  const businessData = businessVariables(db, business, sampleFields?.map((field) => ({
    field_key: field.field_key,
    value: field.value,
  })));
  const renderedVariables = { ...businessData, ...variables };
  const container = new ContainerBuilder().setAccentColor(color);
  const headerImage = business.banner_url || '';
  const bannerPosition = business.banner_position === 'bottom' ? 'bottom' : 'top';
  const headerGallery = headerImage
    ? new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(headerImage)
      .setDescription(settings.headerImageAltText || `${business.name} header image`))
    : null;
  const title = safeText(interpolate(settings.title === undefined ? '{{business_name}}' : settings.title, renderedVariables), 240);
  if (headerGallery && bannerPosition === 'top') container.addMediaGalleryComponents(headerGallery);
  if (title) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}`));
  }
  if ((headerGallery && bannerPosition === 'top') || title) container.addSeparatorComponents(separator());
  const status = business.status === 'open' ? '🟢 Open' : '🔴 Closed';
  const descriptionTemplate = settings.description || '';
  const customDescription = safeText(interpolate(descriptionTemplate, renderedVariables));
  const businessDescription = safeText(business.description);
  const distinctBusinessDescription = /\{\{business_(?:description|desc)\}\}/.test(descriptionTemplate)
    ? ''
    : businessDescription;
  const customFields = sampleFields ?? db.prepare(`
    SELECT label, value, field_key FROM business_custom_fields
    WHERE business_id = ? ORDER BY position
  `).all(businessId);
  const authorText = settings.authorText
    ? `-# ${safeText(interpolate(settings.authorText, renderedVariables), 1900)}`
    : '';
  const footerText = settings.footerText ?? settings.footer ?? '';
  const bodyParts = [
    authorText,
    customDescription,
    distinctBusinessDescription,
    footerText ? `-# ${safeText(interpolate(footerText, renderedVariables), 1900)}` : '',
  ].filter(Boolean);
  const body = safeText(bodyParts.join('\n\n'), 2000);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body || businessDescription || 'Business information coming soon.'));
  container.addSeparatorComponents(separator());
  const customFieldLines = customFields.map((field) =>
    `**${field.label}:** ${renderedVariables[`business_custom_${field.field_key}`] ?? field.value}`,
  ).join('\n');
  const businessInformation = settings.businessInfoTemplate
    ? safeText([interpolate(settings.businessInfoTemplate, renderedVariables), customFieldLines].filter(Boolean).join('\n'), 2500)
    : safeText(businessDetailsText(business, businessData, customFields), 2500);
  addBusinessInfoSection(
    container,
    businessInformation,
    forumLogoCover ? 'attachment://business-logo.png' : business.logo_url,
    business.name,
  );
  if (includeVariableGuide) {
    container.addSeparatorComponents(separator());
    const builtIns = [
      '{{business_id}} · {{business_name}} · {{business_desc}} · {{business_description}}',
      '{{business_industry}} · {{business_location}} · {{business_custom_info}}',
      '{{business_owner}} · {{business_employee_count}} · {{business_open_job_count}}',
      '{{business_rating_percent}} · {{business_rating_stars}} · {{business_rating_count}}',
      '{{business_status}} · {{business_banner_url}} · {{business_logo_url}} · {{business_shop_item_count}}',
    ];
    const fieldVariables = customFields.map((field) => `{{business_custom_${field.field_key}}}`);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      safeText(`**Business template variables**\n${builtIns.join('\n')}${fieldVariables.length ? `\n${fieldVariables.join(' · ')}` : ''}`, 3500),
    ));
  }
  if (headerGallery && bannerPosition === 'bottom') {
    container.addSeparatorComponents(separator());
    container.addMediaGalleryComponents(headerGallery);
  }
  const rows = includeActions ? publicActionRows(db, business.business_id, business.revision, preview) : [];
  if (rows.length) container.addSeparatorComponents(separator());
  if (settings.buttonPosition === 'inside' || settings.buttonPosition === 'auto' || !settings.buttonPosition) {
    for (const row of rows) container.addActionRowComponents(row);
  }
  let payload = {
    flags: MessageFlags.IsComponentsV2,
    components: settings.buttonPosition === 'outside' ? [container, ...rows] : [container],
  };
  payload = applyPanelButtonPosition(payload, settings.buttonPosition ?? 'inside', {
    ...settings,
    headerImageUrl: '',
    titleDividerEnabled: true,
    imageDividerEnabled: false,
    buttonDividerEnabled: false,
  });
  return { ...payload, allowedMentions: { parse: [] } };
}

function businessDetailsText(business, businessData, customFields = []) {
  const status = business.status === 'open' ? '🟢 Open' : '🔴 Closed';
  return [
    `**Owner:** <@${business.owner_id}>`,
    `**Industry:** ${business.industry || 'Not specified'}`,
    `**Greenville location:** ${business.location || 'Not specified'}`,
    `**Status:** ${status}`,
    `**Employees:** ${businessData.business_employee_count} • **Open jobs:** ${businessData.business_open_job_count}`,
    `**Rating:** ${businessData.business_rating_stars} • ${businessData.business_rating_percent}% (${businessData.business_rating_count} ratings)`,
    business.custom_info ? `**About:** ${safeText(business.custom_info, 500)}` : '',
    ...customFields.map((field) => `**${field.label}:** ${field.value}`),
  ].filter(Boolean).join('\n');
}

function addBusinessInfoSection(container, content, logoUrl, businessName) {
  let validLogoUrl = '';
  if (String(logoUrl || '').startsWith('attachment://')) {
    validLogoUrl = String(logoUrl);
  } else {
    try {
      const parsedUrl = new URL(logoUrl);
      if (parsedUrl.protocol === 'https:') validLogoUrl = parsedUrl.href;
    } catch {
      validLogoUrl = '';
    }
  }

  if (!validLogoUrl) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    return;
  }

  container.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
    .setThumbnailAccessory(new ThumbnailBuilder().setURL(validLogoUrl)
      .setDescription(`${businessName} logo`)));
}

function businessRatingStars(average) {
  if (!average) return '☆☆☆☆☆ No ratings yet';
  const filled = Math.round(average);
  return `${'⭐'.repeat(filled)}${'☆'.repeat(5 - filled)} (${average.toFixed(1)}/5)`;
}

function effectiveBusinessRatingStyle(db, business) {
  if (business.rating_style === 'buttons' || business.rating_style === 'dropdown') return business.rating_style;
  return getConfigValue(db, 'BUSINESS_RATING_STYLE') === 'dropdown' ? 'dropdown' : 'buttons';
}

function businessRatingPayload(db, business, { purchaseId = null, userId = null } = {}) {
  const counts = businessCounts(db, business.business_id);
  const existing = userId
    ? db.prepare('SELECT rating FROM business_ratings WHERE business_id = ? AND user_id = ?')
      .get(business.business_id, userId)?.rating ?? null
    : null;
  const customRatingId = (rating) => purchaseId
    ? customId('purchase', 'rate_button', purchaseId, String(rating))
    : customId('rate_button', business.business_id, String(rating));
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ⭐ Rate ${safeText(business.name, 80)}`))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Current rating:** ${businessRatingStars(counts.ratingAverage)} • ${counts.ratingPercent}% (${counts.ratingCount} ratings)\n${existing ? `**Your existing review:** ${existing}/5 stars. You can update it below.` : 'No existing review from you yet. Choose a rating below.'}`,
    ))
    .addSeparatorComponents(separator());
  if (effectiveBusinessRatingStyle(db, business) === 'dropdown') {
    container.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(purchaseId
        ? customId('purchase', 'rate_select', purchaseId)
        : customId('rate_select', business.business_id))
      .setPlaceholder(existing ? `Your current rating: ${existing}/5` : 'Choose 1–5 stars')
      .addOptions([1, 2, 3, 4, 5].map((rating) => ({
        label: `${'⭐'.repeat(rating)} — ${rating} ${rating === 1 ? 'star' : 'stars'}`,
        value: String(rating),
      default: rating === existing,
      })))));
  } else {
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      ...[1, 2, 3, 4, 5].map((rating) => new ButtonBuilder()
        .setCustomId(customRatingId(rating))
        .setLabel(String(rating))
        .setEmoji('⭐')
      .setStyle(rating === existing ? ButtonStyle.Success : ButtonStyle.Secondary)),
    ));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function businessRatingNoticePayload(title, notice) {
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}`))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(notice, 1500)));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function businessPurchaseDetails(purchase, counts) {
  return [
    `**Business:** ${safeText(purchase.business_name, 80)}`,
    `**Industry:** ${safeText(purchase.industry || 'Not specified', 80)}`,
    `**Greenville location:** ${safeText(purchase.location || 'Not specified', 100)}`,
    `**Rating:** ${businessRatingStars(counts.ratingAverage)} • ${counts.ratingPercent}% (${counts.ratingCount} ratings)`,
  ].join('\n');
}

function businessPurchaseReceiptPayload(db, purchase, notice = '') {
  const counts = businessCounts(db, purchase.business_id);
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## ✅ Business Shop Purchase'));
  if (notice) {
    container.addSeparatorComponents(separator());
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(notice, 500)));
  }
  container.addSeparatorComponents(separator());
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**Item:** ${safeText(purchase.item_name, 80)} × ${purchase.quantity}\n**Total paid:** ${purchase.total.toLocaleString('en-US')}\n**Purchase ID:** \`${purchase.purchase_id}\``,
  ));
  container.addSeparatorComponents(separator());
  addBusinessInfoSection(
    container,
    businessPurchaseDetails(purchase, counts),
    purchase.logo_url,
    purchase.business_name,
  );
  container.addSeparatorComponents(separator());
  container.addActionRowComponents(new ActionRowBuilder().addComponents(
    makeButton('Buy Again', customId('purchase', 'buy', purchase.purchase_id), ButtonStyle.Success, '🛍️'),
    makeButton('Rate Business', customId('purchase', 'rate', purchase.purchase_id), ButtonStyle.Primary, '⭐'),
  ));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function businessOrderPayload(db, purchase, notice = '') {
  const counts = businessCounts(db, purchase.business_id);
  const deleted = Boolean(purchase.deleted_at);
  const fulfilled = Boolean(purchase.fulfilled_at);
  const announced = purchase.announcement_status === 'published';
  const state = deleted
    ? 'Hidden from the active order panel; purchase and audit history are preserved.'
    : fulfilled
      ? `Fulfilled by <@${purchase.fulfilled_by}>`
      : 'Awaiting fulfillment';
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🛍️ ${safeText(purchase.business_name, 80)} • Shop Order`))
    .addSeparatorComponents(separator());
  if (notice) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(notice, 500)))
      .addSeparatorComponents(separator());
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Buyer:** <@${purchase.buyer_id}>\n**Item:** ${safeText(purchase.item_name, 80)} × ${purchase.quantity}\n**Total:** ${purchase.total.toLocaleString('en-US')}\n**Purchased:** <t:${Math.floor(Date.parse(purchase.created_at) / 1000)}:F>\n**Order status:** ${state}`,
  ))
    .addSeparatorComponents(separator());
  addBusinessInfoSection(
    container,
    businessPurchaseDetails(purchase, counts),
    purchase.logo_url,
    purchase.business_name,
  );
  container.addSeparatorComponents(separator())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton(fulfilled ? 'Fulfilled' : 'Fulfill Order',
        customId('purchase', 'order', 'fulfill', purchase.purchase_id),
        fulfilled ? ButtonStyle.Secondary : ButtonStyle.Success, '✅', fulfilled || deleted),
      makeButton('Delete Record',
        customId('purchase', 'order', 'hide', purchase.purchase_id),
        ButtonStyle.Danger, '🗑️', deleted),
      makeButton(announced ? 'Purchase Published' : 'Publish Purchase',
        customId('purchase', 'order', 'publish', purchase.purchase_id),
        ButtonStyle.Primary, '📣', !fulfilled || announced || deleted),
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton('Back to Orders', customId('worker_orders', purchase.business_id, purchase.guild_id), ButtonStyle.Secondary),
    ));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function businessOrderHideConfirmPayload(purchase) {
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('## Hide Business Order'))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `Hide **${safeText(purchase.item_name, 80)}** from active order panels? This does not refund the buyer; the purchase and audit history will be preserved.`,
    ))
    .addSeparatorComponents(separator())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton('Confirm Delete Record', customId('purchase', 'order', 'hide_confirm', purchase.purchase_id), ButtonStyle.Danger),
      makeButton('Cancel', customId('purchase', 'order', 'hide_cancel', purchase.purchase_id), ButtonStyle.Secondary),
    ));
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

function businessPurchaseAnnouncementPayload(db, purchaseId, { allowBuyerMention = false } = {}) {
  const purchase = getBusinessShopPurchase(db, purchaseId);
  if (!purchase) return null;
  const counts = businessCounts(db, purchase.business_id);
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🛍️ ${safeText(purchase.business_name, 80)} • Purchase`))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `<@${purchase.buyer_id}> purchased **${safeText(purchase.item_name, 80)} × ${purchase.quantity}** for **${purchase.total.toLocaleString('en-US')}**.\n**Purchase ID:** \`${purchase.purchase_id}\``,
    ))
    .addSeparatorComponents(separator());
  addBusinessInfoSection(
    container,
    businessPurchaseDetails(purchase, counts),
    purchase.logo_url,
    purchase.business_name,
  );
  container.addSeparatorComponents(separator())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton('Buy Again', customId('purchase', 'buy', purchase.purchase_id), ButtonStyle.Success, '🛍️'),
      makeButton('Rate Business', customId('purchase', 'rate', purchase.purchase_id), ButtonStyle.Primary, '⭐'),
    ));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: allowBuyerMention
      ? { users: [purchase.buyer_id], parse: [] }
      : { parse: [] },
  };
}

function businessOpenPayload(db, business, sessionName, {
  preview = false,
  includeVariableGuide = false,
  settingsOverride = null,
} = {}) {
  if (!business && preview) business = sampleBusinessForPreview();
  if (!business) return null;
  const settings = { ...(settingsOverride ?? panelConfig(db, 'business_open')), buttonPosition: 'inside' };
  const sampleFields = business.business_id === 'preview_sample_tire_shop'
    ? [
      { field_key: 'services', value: 'Tire changes, repairs, and towing' },
      { field_key: 'hours', value: 'Daily, 9 AM–8 PM' },
      { field_key: 'phone', value: '555-0100' },
    ]
    : null;
  const businessData = businessVariables(db, business, sampleFields);
  const variables = {
    ...businessData,
    business_session_name: sessionName || 'the current RP session',
  };
  const colorHex = settings.colorHex ?? '';
  const color = /^#?[0-9a-f]{6}$/i.test(colorHex)
    ? Number.parseInt(colorHex.replace(/^#/, ''), 16)
    : config.EMBED_COLORS.active;
  const container = new ContainerBuilder().setAccentColor(color);
  const headerImage = settings.headerImageUrl || business.banner_url;
  if (headerImage) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(headerImage)
        .setDescription(settings.headerImageAltText || `${business.name} header image`),
    ));
  }
  let title = safeText(interpolate(settings.title, variables), 240);
  if (!preview && business.status !== 'open') {
    title = title
      .replace(/🟢/g, '🔴')
      .replace(/\bopen\b/gi, 'Closed');
    if (!/\bclosed\b/i.test(title)) title = `🔴 ${business.name} • Closed`;
  }
  if (title) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}`));
  if (headerImage || title) container.addSeparatorComponents(separator());
  const description = safeText(interpolate(settings.description, variables));
  const author = settings.authorText ? `-# ${safeText(interpolate(settings.authorText, variables), 1900)}` : '';
  const footer = settings.footerText ? `-# ${safeText(interpolate(settings.footerText, variables), 1900)}` : '';
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    [author, description, footer].filter(Boolean).join('\n\n')
      || `${business.name} is ${business.status === 'open' ? 'open' : 'closed'}.`,
  ));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    business.status === 'open' ? '-# 🟢 Status: Open' : '-# 🔴 Status: Closed',
  ));
  container.addSeparatorComponents(separator());
  addBusinessInfoSection(
    container,
    settings.businessInfoTemplate
      ? safeText([
        interpolate(settings.businessInfoTemplate, variables),
        (sampleFields
          ? sampleFields
          : db.prepare('SELECT label, value, field_key FROM business_custom_fields WHERE business_id = ? ORDER BY position')
            .all(business.business_id)
        ).map((field) => `**${field.label ?? field.field_key}:** ${field.value}`).join('\n'),
      ].filter((text) => text).join('\n'), 3500)
      : businessDetailsText(business, businessData,
        sampleFields
          ? sampleFields.map((field) => ({ ...field, label: field.field_key[0].toUpperCase() + field.field_key.slice(1) }))
          : db.prepare('SELECT label, value FROM business_custom_fields WHERE business_id = ? ORDER BY position')
            .all(business.business_id)),
    business.logo_url,
    business.name,
  );
  if (includeVariableGuide) {
    container.addSeparatorComponents(separator());
    const variableNames = Object.keys(variables)
      .filter((key) => key.startsWith('business_'))
      .map((key) => `{{${key}}}`);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      safeText(`**Open announcement variables**\n${variableNames.join(' · ')}`, 3500),
    ));
  }
  container.addSeparatorComponents(separator());
  const openButtons = [
    makeButton('View Listing', customId('view', business.business_id, String(business.revision)),
      ButtonStyle.Primary, '🏢', preview),
  ];
  openButtons.push(makeButton('Shop', customId('do', business.business_id, 'shop', String(business.revision)),
    ButtonStyle.Success, '🛍️', preview));
  openButtons.push(makeButton('Rate', customId('rate', business.business_id, String(business.revision)),
    ButtonStyle.Secondary, '⭐', preview));
  const rows = [new ActionRowBuilder().addComponents(openButtons)];
  rows.forEach((row) => container.addActionRowComponents(row));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function hubPayload(db, { preview = false, settingsOverride = null } = {}) {
  const settings = { ...(settingsOverride ?? panelConfig(db, 'business_hub')), buttonPosition: 'inside' };
  const colorHex = settings.colorHex ?? '';
  const color = /^#?[0-9a-f]{6}$/i.test(colorHex)
    ? Number.parseInt(colorHex.replace(/^#/, ''), 16)
    : config.EMBED_COLORS.management;
  const container = new ContainerBuilder().setAccentColor(color);
  const headerImage = settings.headerImageUrl && /^https:\/\//i.test(settings.headerImageUrl)
    ? new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder()
      .setURL(settings.headerImageUrl)
      .setDescription(settings.headerImageAltText || 'Business Hub header image'))
    : null;
  if (headerImage && settings.headerImagePosition !== 'bottom') {
    container.addMediaGalleryComponents(headerImage);
    if (settings.imageDividerEnabled) container.addSeparatorComponents(separator());
  }
  const title = safeText(interpolate(settings.title, {}), 240);
  if (title) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}`));
  if (settings.titleDividerEnabled) container.addSeparatorComponents(separator());
  const description = safeText(interpolate(settings.description, {}));
  const body = [
    settings.authorText ? `-# ${safeText(interpolate(settings.authorText, {}), 1900)}` : '',
    description,
    settings.footerText ? `-# ${safeText(interpolate(settings.footerText, {}), 1900)}` : '',
  ].filter(Boolean).join('\n\n');
  if (body) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  if (settings.dividerEnabled) container.addSeparatorComponents(separator());
  if (headerImage && settings.headerImagePosition === 'bottom') {
    if (settings.imageDividerEnabled) container.addSeparatorComponents(separator());
    container.addMediaGalleryComponents(headerImage);
  }
  const configuredActions = Array.isArray(settings.fields)
    ? settings.fields.filter((item) => item?.action !== 'demo')
    : [];
  const hubActions = configuredActions.length
    ? configuredActions
    : [
      { label: 'Create Business', emoji: '🏢', action: 'create', style: 'success' },
      { label: 'Manage Business', emoji: '🛠️', action: 'manage', style: 'primary' },
    ];
  const hubActionsFiltered = hubActions.filter((item) => item && item.action !== '__clear');
  const hubButtons = hubActionsFiltered
    .slice(0, 25)
    .map((item, index) => {
      const builtin = ['create', 'manage', 'demo'].includes(item.action);
      const style = item.style === 'success' ? ButtonStyle.Success
        : item.style === 'danger' ? ButtonStyle.Danger
          : item.style === 'primary' ? ButtonStyle.Primary
            : ButtonStyle.Secondary;
      const button = makeButton(
        item.label || (builtin ? item.action : 'Action'),
        builtin ? customId(item.action) : `gv:business:hub_action:${index}`,
        style,
        item.emoji || null,
        preview,
      );
      return button;
    });
  const rows = [];
  for (let index = 0; index < hubButtons.length; index += 5) {
    rows.push(new ActionRowBuilder().addComponents(hubButtons.slice(index, index + 5)));
  }
  if (settings.buttonDividerEnabled) container.addSeparatorComponents(separator());
  if (settings.buttonPosition === 'outside') {
    return applyPanelButtonPosition({
      flags: MessageFlags.IsComponentsV2,
      components: [container, ...rows],
    }, settings.buttonPosition, settings);
  }
  rows.forEach((row) => container.addActionRowComponents(row));
  return applyPanelButtonPosition({
    flags: MessageFlags.IsComponentsV2,
    components: [container],
  }, settings.buttonPosition ?? 'inside', settings);
}

function requiredGuild(interaction) {
  return Boolean(interaction.guildId);
}

function managerSummary(db, business, notice = '') {
  const counts = businessCounts(db, business.business_id);
  const account = db.prepare('SELECT balance FROM business_accounts WHERE business_id = ?').get(business.business_id);
  const jobs = listBusinessJobs(db, business.business_id);
  const jobsText = jobs.length
    ? jobs.slice(0, 8).map((job) => `${job.active ? '🟢' : '⚫'} **${job.title}** • ${job.salary.toLocaleString('en-US')} • ${job.slots} positions`).join('\n')
    : 'No job openings yet.';
  return [
    `**Status:** ${business.status === 'open' ? '🟢 Open' : '🔴 Closed'}`,
    `**Industry / location:** ${business.industry || 'Not specified'} • ${business.location || 'Not specified'}`,
    `**Employees:** ${counts.employees} • **Open jobs:** ${counts.openJobs} • **Pending applications:** ${counts.pendingApplications}`,
    `**Rating:** ${counts.ratingPercent}% (${counts.ratingAverage ? counts.ratingAverage.toFixed(1) : '—'}/5, ${counts.ratingCount} ratings)`,
    `**Business funds:** ${(account?.balance ?? 0).toLocaleString('en-US')} / 50,000,000,000`,
    '**Payroll is paid from the owner’s wallet first, then bank funds if needed.**',
    '',
    '**Job openings**',
    jobsText,
    notice ? `\n${safeText(notice, 800)}` : '',
    '',
    `-# Profile revision ${business.revision} • This private owner session expires after inactivity.`,
  ].filter(Boolean).join('\n');
}

function dashboardRows(businessId, sessionId, business) {
  const button = (label, action, style = ButtonStyle.Secondary, emoji = null) =>
    makeButton(label, customId('manage', businessId, sessionId, action), style, emoji);
  return [
    new ActionRowBuilder().addComponents(
      button('Profile', 'edit_profile', ButtonStyle.Primary, '✏️'),
      button('Images', 'edit_images', ButtonStyle.Secondary, '🖼️'),
      button(business.status === 'open' ? 'Close' : 'Open & Announce', 'toggle_status',
        business.status === 'open' ? ButtonStyle.Danger : ButtonStyle.Success, '🔄'),
      button('Exit', 'close', ButtonStyle.Secondary, '✖️'),
    ),
    new ActionRowBuilder().addComponents(
      button('Jobs', 'jobs', ButtonStyle.Secondary, '💼'),
      button('Applications', 'applications', ButtonStyle.Primary, '📨'),
      button('Team & Payroll', 'employees', ButtonStyle.Secondary, '👥'),
      button('Shop', 'shop', ButtonStyle.Secondary, '🛍️'),
      button('Add Funds', 'fund', ButtonStyle.Success, '💰'),
    ),
    new ActionRowBuilder().addComponents(
      button('Notify Team', 'notify_soon', ButtonStyle.Primary, '🔔'),
      button('Publish Listing', 'publish', ButtonStyle.Primary, '🔄'),
      button('Pending Orders', 'owner_pending_orders', ButtonStyle.Primary, '📦'),
      button('File Bankruptcy', 'bankruptcy', ButtonStyle.Danger, '⚠️'),
      button('Rating Style', 'rating_style', ButtonStyle.Secondary, '⭐'),
    ),
    new ActionRowBuilder().addComponents(
      button('Contact Admin', 'contact_staff', ButtonStyle.Secondary, '🎫'),
    ),
    new ActionRowBuilder().addComponents(
      button('Transfer Ownership', 'transfer_owner', ButtonStyle.Primary, '👤'),
      button('Employee Panel', 'employee_panel', ButtonStyle.Secondary, '👷'),
    ),
  ];
}

function dashboardPayload(db, business, sessionId, notice = '') {
  const images = [
    business.logo_url && { url: business.logo_url, description: `${business.name} logo` },
    business.banner_url && { url: business.banner_url, description: `${business.name} banner` },
  ].filter(Boolean);
  return businessManagerPayload(
    `🏢 ${business.name} • Owner Dashboard`,
    managerSummary(db, business, notice),
    dashboardRows(business.business_id, sessionId, business),
    images,
  );
}

function customActionsPayload(db, business, sessionId) {
  const panels = db.prepare(`
    SELECT panel_id, name FROM custom_panels
    WHERE guild_id = ? AND archived_at IS NULL
    ORDER BY name, panel_id
  `).all(business.guild_id).slice(0, 24);
  const rows = [];
  if (panels.length) {
    for (const [kind, column, label] of [
      ['worker', 'worker_panel_id', 'Worker panel'],
      ['shop', 'shop_panel_id', 'Shop panel'],
    ]) {
      rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(customId(`custom_actions_${kind}`, business.business_id, sessionId))
        .setPlaceholder(`Choose ${label}`)
        .addOptions([
          { label: 'Use default only', value: '__none__', default: !business[column] },
          ...panels.map((panel) => ({
            label: panel.name.slice(0, 100),
            value: panel.panel_id,
            default: business[column] === panel.panel_id,
          })),
        ])));
    }
  }
  return businessManagerPayload(
    `${business.name} • Custom Actions`,
    panels.length
      ? 'Bind existing Custom Panels to this business. Their existing allowlisted actions will be available as a Custom Actions control; core worker and shop controls remain available.'
      : 'No active Custom Panels are available. Create one in the Custom Panel Builder, then bind it here.',
    rows,
  );
}

function formModal(id, title, inputs) {
  const modal = new ModalBuilder().setCustomId(id).setTitle(title.slice(0, 45));
  for (const input of inputs) {
    const builder = new TextInputBuilder()
      .setCustomId(input.id)
      .setLabel(input.label.slice(0, 45))
      .setStyle(input.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(Boolean(input.required))
      .setMaxLength(input.maxLength ?? 1000);
    if (input.placeholder) builder.setPlaceholder(input.placeholder.slice(0, 100));
    if (input.value !== undefined && input.value !== null && String(input.value)) {
      builder.setValue(String(input.value).slice(0, input.maxLength ?? 1000));
    }
    modal.addComponents(new ActionRowBuilder().addComponents(builder));
  }
  return modal;
}

function ownerModal(action, business, sessionId, db) {
  const prefix = customId('modal', action, business.business_id, sessionId);
  if (action === 'create_job') {
    const modal = new ModalBuilder()
      .setCustomId(prefix)
      .setTitle('Create a Job Opening');
    const textInput = (id, style, required = true, maxLength = 1000, value) => {
      const input = new TextInputBuilder()
        .setCustomId(id)
        .setStyle(style)
        .setRequired(required)
        .setMaxLength(maxLength);
      if (value) input.setValue(String(value).slice(0, maxLength));
      return input;
    };
    return modal.addLabelComponents(
      new LabelBuilder().setLabel('Job title').setTextInputComponent(
        textInput('title', TextInputStyle.Short, true, 80),
      ),
      new LabelBuilder().setLabel('Job description').setTextInputComponent(
        textInput('description', TextInputStyle.Paragraph, false, 1000),
      ),
      new LabelBuilder().setLabel('Salary per payroll payment').setTextInputComponent(
        textInput('salary', TextInputStyle.Short, true, 18),
      ),
      new LabelBuilder().setLabel('Number of positions').setTextInputComponent(
        textInput('slots', TextInputStyle.Short, true, 3),
      ),
    );
  }
  if (action === 'edit_profile') {
    return formModal(`${prefix}:${business.revision}`, 'Edit Business Profile', [
      { id: 'name', label: 'Business name', value: business.name, required: true, maxLength: 80 },
      { id: 'description', label: 'Description', value: business.description, paragraph: true, maxLength: 1500 },
      { id: 'industry', label: 'Industry', value: business.industry, maxLength: 80 },
      { id: 'location', label: 'Greenville location', value: business.location, maxLength: 100 },
      { id: 'custom_info', label: 'Additional business information', value: business.custom_info, paragraph: true, maxLength: 1500 },
    ]);
  }
  if (action === 'edit_images') {
    return formModal(prefix, 'Edit Business Images', [
      { id: 'banner', label: 'Header image HTTPS URL (optional)', value: business.banner_url, required: false, maxLength: 1024 },
      { id: 'logo', label: 'Logo HTTPS URL (required)', value: business.logo_url, required: true, maxLength: 1024 },
      { id: 'banner_position', label: 'Banner position: top or bottom', value: business.banner_position === 'bottom' ? 'bottom' : 'top', required: true, maxLength: 6 },
    ]);
  }
  if (action === 'employee_panel') {
    const row = db.prepare('SELECT * FROM business_worker_panels WHERE business_id = ?').get(business.business_id);
    const config = businessWorkerPanelConfig(db, business.business_id);
    const buttons = config.buttons.map((button) => businessWorkerStatusButton(button, business));
    const buttonText = buttons.map((button) =>
      `${button.label}|${button.emoji || ''}|${button.style || 'secondary'}|${button.action}`,
    ).join('\n');
    return formModal(prefix, 'Edit Employee Panel', [
      { id: 'title', label: 'Panel title', value: row?.title || '', required: false, maxLength: 256 },
      { id: 'description', label: 'Default explanatory text', value: row?.description || '', paragraph: true, required: false, maxLength: 1500 },
      { id: 'image', label: 'HTTPS image URL (optional)', value: row?.image_url || '', required: false, maxLength: 1024 },
      { id: 'position', label: 'Button position: inside or outside', value: row?.button_position || 'inside', required: true, maxLength: 7 },
      { id: 'buttons', label: 'Actions: label|emoji|style|action', value: buttonText, paragraph: true, required: true, maxLength: 1000 },
    ]);
  }
  if (action === 'fund') {
    return formModal(prefix, 'Add Funds to Business', [
      { id: 'amount', label: 'Amount from your wallet (whole number)', required: true, maxLength: 18 },
    ]);
  }
  if (action === 'create_item') {
    return formModal(prefix, 'Add a Business Shop Item', [
      { id: 'name', label: 'Item name', required: true, maxLength: 80 },
      { id: 'description', label: 'Description', paragraph: true, maxLength: 500 },
      { id: 'price', label: 'Price (whole number)', required: true, maxLength: 18 },
      { id: 'stock', label: 'Stock (-1 for unlimited)', required: true, maxLength: 8 },
    ]);
  }
  if (action === 'bankruptcy') {
    return formModal(`${prefix}:${business.revision}`, 'File Business Bankruptcy', [
      {
        id: 'business_name',
        label: 'Type the exact business name to confirm',
        placeholder: business.name,
        required: true,
        maxLength: 80,
      },
    ]);
  }
  if (action === 'apply') {
    return formModal(prefix, 'Apply for this Job', [
      { id: 'message', label: 'Why are you a good fit? (optional)', paragraph: true, maxLength: 2000 },
    ]);
  }
  if (action === 'application_questions') {
    const existing = [...new Set(db.prepare('SELECT application_questions FROM business_jobs WHERE business_id = ?').all(business.business_id)
      .map((row) => { try { return JSON.parse(row.application_questions || '[]'); } catch { return []; } }).flat())]
      .filter((question) => typeof question === 'string' && question.trim()).slice(0, 4);
    return formModal(prefix, 'Configure Job Application Questions', [
      { id: 'question_1', label: 'Question 1', required: false, maxLength: 200, value: existing[0] || '' },
      { id: 'question_2', label: 'Question 2', required: false, maxLength: 200, value: existing[1] || '' },
      { id: 'question_3', label: 'Question 3', required: false, maxLength: 200, value: existing[2] || '' },
      { id: 'question_4', label: 'Question 4', required: false, maxLength: 200, value: existing[3] || '' },
    ]);
  }
  return null;
}

function businessFieldsText(db, businessId) {
  return db.prepare('SELECT label, value FROM business_custom_fields WHERE business_id = ? ORDER BY position')
    .all(businessId).map((field) => `${field.label} | ${field.value}`).join('\n');
}

function businessActionsText(db, businessId) {
  return db.prepare(`
    SELECT label, emoji, style, action_type, action_value FROM business_panel_actions
    WHERE business_id = ? AND action_type != 'contact' ORDER BY position
  `)
    .all(businessId)
    .map((action) => `${action.label} | ${action.emoji || ''} | ${action.style} | ${action.action_type}${action.action_value ? `:${action.action_value}` : ''}`)
    .join('\n');
}

function parseBusinessActions(raw) {
  const supported = new Set(['apply', 'worker', 'shop', 'link']);
  const lines = String(raw ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length > 5) return { error: 'You can configure up to five business panel buttons.' };
  const actions = [];
  for (const line of lines) {
    const [label, emoji, style, ...actionParts] = line.split('|').map((part) => part.trim());
    const [type, ...valueParts] = actionParts.join('|').split(':');
    const actionType = String(type ?? '').toLowerCase();
    const actionValue = valueParts.join(':').trim();
    if (!label || label.length > 80 || !supported.has(actionType)
      || !['primary', 'secondary', 'success', 'danger'].includes(style)) {
      return { error: 'Each button line must use: label | emoji | style | apply, worker, shop, or link:HTTPS_URL.' };
    }
    if (actionType === 'link') {
      try {
        const url = new URL(actionValue);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error('Invalid URL');
      } catch {
        return { error: 'Business link buttons must use a public HTTPS URL.' };
      }
    } else if (actionValue) {
      return { error: 'Only link buttons can include an action value.' };
    }
    try {
      const button = new ButtonBuilder()
        .setLabel(label)
        .setStyle(actionType === 'link' ? ButtonStyle.Link : buttonStyles[style]);
      if (actionType === 'link') button.setURL(actionValue);
      else button.setCustomId('gv:business:validate');
      if (emoji) button.setEmoji(emoji);
      button.toJSON();
    } catch {
      return { error: 'Check the button emoji and action values; the button could not be validated.' };
    }
    actions.push({ label, emoji, style, actionType, actionValue });
  }
  if (!actions.length) return { error: 'Keep at least one button in the business panel.' };
  return { actions };
}

function saveBusinessActions(db, businessId, ownerId, actions) {
  const business = db.prepare('SELECT * FROM businesses WHERE business_id = ?').get(businessId);
  if (!business || business.owner_id !== ownerId) return { ok: false, error: 'Only this business owner can edit its panel buttons.' };
  db.transaction(() => {
    db.prepare('DELETE FROM business_panel_actions WHERE business_id = ?').run(businessId);
    const insert = db.prepare(`
      INSERT INTO business_panel_actions (business_id, position, label, emoji, style, action_type, action_value)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    actions.forEach((action, position) => insert.run(
      businessId, position, action.label, action.emoji || null, action.style,
      action.actionType, action.actionValue || '',
    ));
  })();
  return { ok: true };
}

function businessConfigGuild(interaction) {
  return interaction.guildId ?? config.SERVER_ID;
}

function ownedBusinessSession(db, interaction, businessId, sessionId) {
  const business = getBusiness(db, businessId, businessConfigGuild(interaction));
  if (!business || business.owner_id !== interaction.user.id) {
    return { error: 'You are not the owner of this business.' };
  }
  const bankruptcyLock = db.prepare(`
    SELECT 1 FROM business_bankruptcy_locks
    WHERE business_id = ? AND expires_at > ?
  `).get(businessId, new Date().toISOString());
  if (bankruptcyLock) return { error: 'This business is being closed. Try again in a moment.' };
  return { business };
}

async function sendOwnerDashboard(interaction, db, businessId, sessionId, notice = '') {
  const business = getBusiness(db, businessId, businessConfigGuild(interaction));
  if (!business) return interaction.editReply(businessManagerPayload(
    'Owner Dashboard Unavailable',
    'This business is no longer available.',
  ));
  return interaction.editReply(dashboardPayload(db, business, sessionId, notice));
}

function parsePositiveInteger(value) {
  const normalized = String(value ?? '').replaceAll(',', '').trim();
  if (!/^\d+$/.test(normalized)) return null;
  const number = Number(normalized);
  return Number.isSafeInteger(number) ? number : null;
}

function businessForumPayload(payload, business) {
  let logoUrl = '';
  try {
    const parsed = new URL(String(business.logo_url || '').trim());
    if (parsed.protocol === 'https:') logoUrl = parsed.href;
  } catch {}
  if (!logoUrl) return payload;
  return {
    ...payload,
    files: [{ attachment: logoUrl, name: 'business-logo.png' }],
  };
}

async function getSettingChannel(client, db, key) {
  const channelId = getConfigValue(db, key);
  if (!channelId) return null;
  return client.channels.fetch(channelId);
}

async function publishBusinessPanel(client, db, businessId, guildId) {
  const business = getBusiness(db, businessId, guildId);
  if (!business) return { ok: false, error: 'This business is no longer available.' };
  const token = randomUUID().replaceAll('-', '');
  const lock = acquireBusinessLock(db, { lockType: 'publish', businessId, actorId: business.owner_id, token });
  if (!lock.acquired) return { ok: false, error: 'A business update is already publishing. Please wait a moment.' };
  try {
    const bankruptcyLock = db.prepare(`
      SELECT 1 FROM business_bankruptcy_locks
      WHERE business_id = ? AND expires_at > ?
    `).get(businessId, new Date().toISOString());
    if (bankruptcyLock) return { ok: false, error: 'This business is being closed. Try publishing again in a moment.' };
    const forum = await getSettingChannel(client, db, 'BUSINESS_LISTING_FORUM_ID');
    if (!forum || forum.type !== ChannelType.GuildForum || forum.guildId !== guildId) {
      return { ok: false, error: 'Set a Business Listing Forum with `/staffconfig channel` before publishing business listings.' };
    }
    const listingPayload = businessPublicPayload(db, businessId, {
      variables: { guild_id: guildId },
      forumLogoCover: true,
    });
    const forumListingPayload = {
      ...listingPayload,
      allowedMentions: { parse: [] },
    };
    const payload = businessForumPayload(forumListingPayload, business);
    const refreshPayload = {
      ...payload,
      attachments: [],
    };
    const oldThreadId = business.public_thread_id;
    if (oldThreadId) {
      let thread;
      try {
        thread = await client.channels.fetch(oldThreadId);
      } catch (error) {
        if (![10003, 10008].includes(error.code)) throw error;
      }
      if (thread?.parentId === forum.id) {
        let starter;
        try {
          starter = await thread.fetchStarterMessage();
        } catch (error) {
          if (![10003, 10008].includes(error.code)) throw error;
        }
        if (starter?.author?.id === client.user.id) {
          let legacyListingMessage = null;
          if (business.public_message_id && business.public_message_id !== starter.id) {
            try {
              legacyListingMessage = await thread.messages.fetch(business.public_message_id);
            } catch (error) {
              if (![10003, 10008].includes(error.code)) throw error;
            }
          }
          await starter.edit(refreshPayload);
          if (legacyListingMessage?.author?.id === client.user.id) {
            try {
              await legacyListingMessage.delete();
            } catch (error) {
              console.error(`Could not remove the previous reply for business listing ${businessId}:`, error);
            }
          }
          db.prepare(`
            UPDATE businesses
            SET public_channel_id = ?, public_message_id = ?, updated_at = ?
            WHERE business_id = ?
          `).run(forum.id, starter.id, new Date().toISOString(), businessId);
          return { ok: true, threadId: thread.id, updated: true };
        }
      }
    }
    const thread = await forum.threads.create({
      name: business.name.slice(0, 100),
      message: payload,
      reason: `Publish business listing ${business.business_id}`,
      applied_tags: [],
    });
    db.prepare(`
      UPDATE businesses SET public_channel_id = ?, public_thread_id = ?, public_message_id = NULL, updated_at = ?
      WHERE business_id = ?
    `).run(forum.id, thread.id, new Date().toISOString(), businessId);
    const starter = await thread.fetchStarterMessage();
    if (!starter?.id) {
      return { ok: false, error: 'The forum post was created, but I could not retrieve its starter message. Try publishing again to finish the update.' };
    }
    db.prepare('UPDATE businesses SET public_message_id = ?, updated_at = ? WHERE business_id = ?')
      .run(starter.id, new Date().toISOString(), businessId);
    return { ok: true, threadId: thread.id, updated: false };
  } finally {
    releaseBusinessLock(db, { lockType: 'publish', businessId, token });
  }
}

async function tryRefreshBusinessListing(client, db, businessId, guildId) {
  try {
    const business = getBusiness(db, businessId, guildId);
    if (!business?.public_thread_id) {
      return { ok: true, published: false, updated: false, reason: 'not-published' };
    }
    return await publishBusinessPanel(client, db, businessId, guildId);
  } catch (error) {
    console.error(`Could not publish business listing ${businessId}:`, error);
    return { ok: false, error: error.message };
  }
}

async function tryRefreshBusinessPanels(client, db, businessId, guildId) {
  const listing = await tryRefreshBusinessListing(client, db, businessId, guildId);
  const open = await tryRefreshBusinessOpenAnnouncements(client, db, businessId, guildId);
  return { listing, open };
}

async function notifyBusinessShopOrder(client, db, purchaseId) {
  const purchase = getBusinessShopPurchase(db, purchaseId);
  if (!purchase) throw new Error(`Business shop purchase ${purchaseId} could not be found for notification.`);
  const employees = db.prepare(`
    SELECT user_id FROM business_employees
    WHERE business_id = ? AND status = 'active'
  `).all(purchase.business_id);
  const recipients = [...new Set([purchase.owner_id, ...employees.map(({ user_id: userId }) => userId)])];
  const results = await Promise.allSettled(recipients.map(async (userId) => {
    const user = await client.users.fetch(userId);
    const notice = businessOwnerDmNoticePayload(db, purchase);
    const sent = await user.send(notice.initial);
    if (typeof sent.edit === 'function') {
      await sent.edit(notice.withLink(sent.channelId, sent.id));
    }
    const message = sent;
    db.prepare(`
      INSERT INTO business_shop_purchase_notifications
        (purchase_id, user_id, channel_id, message_id, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(purchase_id, user_id) DO UPDATE SET
        channel_id = excluded.channel_id, message_id = excluded.message_id
    `).run(purchaseId, userId, message.channelId, message.id, new Date().toISOString());
    return userId;
  }));
  let sent = 0;
  for (const result of results) {
    if (result.status === 'fulfilled') sent += 1;
    else console.error(`Could not notify a business owner or worker about shop purchase ${purchaseId}:`, result.reason);
  }
  return { sent, total: recipients.length };
}

function businessOwnerDmNoticePayload(db, purchase) {
  const business = getBusiness(db, purchase.business_id, purchase.guild_id);
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🛍️ ${safeText(purchase.business_name, 80)} • New Shop Order`))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Item:** ${safeText(purchase.item_name, 80)} × ${purchase.quantity}\n**Total:** ${purchase.total.toLocaleString('en-US')}\n**Purchase ID:** \`${purchase.purchase_id}\`\n\nOpen Discord to review and fulfill this order.`,
    ));
  const initial = { flags: MessageFlags.IsComponentsV2, components: [container] };
  const withLink = (channelId, messageId) => {
    const targetUrl = business?.public_channel_id && business.public_message_id
      ? `https://discord.com/channels/${purchase.guild_id}/${business.public_channel_id}/${business.public_message_id}`
      : `https://discord.com/channels/@me/${channelId}/${messageId}`;
    const linked = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🛍️ ${safeText(purchase.business_name, 80)} • New Shop Order`))
      .addSeparatorComponents(separator())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `**Item:** ${safeText(purchase.item_name, 80)} × ${purchase.quantity}\n**Total:** ${purchase.total.toLocaleString('en-US')}\n**Purchase ID:** \`${purchase.purchase_id}\`\n\nOpen Discord to review and fulfill this order.`,
      ))
      .addSeparatorComponents(separator())
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open in Discord').setEmoji('🔗').setURL(targetUrl),
      ));
    return { flags: MessageFlags.IsComponentsV2, components: [linked] };
  };
  return { initial, withLink };
}

async function refreshBusinessShopOrderNotifications(client, db, purchaseId, excludeMessageId = null) {
  const purchase = getBusinessShopPurchase(db, purchaseId);
  if (!purchase) return;
  const notifications = db.prepare(`
    SELECT user_id, channel_id, message_id FROM business_shop_purchase_notifications
    WHERE purchase_id = ? AND message_id != ?
  `).all(purchaseId, excludeMessageId ?? '');
  const results = await Promise.allSettled(notifications.map(async (notification) => {
    const channel = await client.channels.fetch(notification.channel_id);
    if (!channel?.messages?.fetch) throw new Error('The saved order notification channel is unavailable.');
    const message = await channel.messages.fetch(notification.message_id);
    const notice = businessOwnerDmNoticePayload(db, purchase);
    await message.edit(notice.withLink(notification.channel_id, notification.message_id));
  }));
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error(`Could not refresh a business order panel for purchase ${purchaseId}:`, result.reason);
    }
  }
}

async function businessOrderStaffAccess(interaction, ctx, purchase) {
  if (purchase.owner_id === interaction.user.id) return true;
  const employee = ctx.db.prepare(`
    SELECT 1 FROM business_employees
    WHERE business_id = ? AND user_id = ? AND status = 'active'
  `).get(purchase.business_id, interaction.user.id);
  if (employee) return true;

  let guild = interaction.guildId === purchase.guild_id ? interaction.guild : null;
  let member = interaction.guildId === purchase.guild_id ? interaction.member : null;
  if (!guild) {
    try {
      guild = await interaction.client.guilds.fetch(purchase.guild_id);
    } catch (error) {
      console.error(`Could not fetch the business server to verify purchase ${purchase.purchase_id} permissions:`, error);
      return false;
    }
  }
  if (!member) {
    try {
      member = await guild.members.fetch(interaction.user.id);
    } catch (error) {
      if (error.code !== 10007) {
        console.error(`Could not fetch a member to verify business purchase ${purchase.purchase_id} permissions:`, error);
      }
      return false;
    }
  }

  if (require('./staffCenter').isManagement(member, guild, ctx.db)) return true;
  const roleIds = member.roles?.cache ? [...member.roles.cache.keys()] : [];
  if (purchase.employee_role_id && roleIds.includes(purchase.employee_role_id)) return true;
  const configured = ctx.db.prepare("SELECT value FROM settings WHERE key = 'role_business_employee'").get();
  if (!configured) return false;
  let globalRoleIds;
  try {
    globalRoleIds = JSON.parse(configured.value);
  } catch (error) {
    console.error('Could not parse configured business employee roles:', error);
    return false;
  }
  return Array.isArray(globalRoleIds) && globalRoleIds.some((roleId) => roleIds.includes(roleId));
}

async function openBusinessWorkerPanel(interaction, ctx, businessId, guildId) {
  await deferBusinessResponse(interaction);
  const business = getBusiness(ctx.db, businessId, guildId);
  if (!business) {
    return interaction.deferred && interaction.editReply
      ? interaction.editReply({ content: 'This business is no longer available.' })
      : interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
  }
  const access = await businessOrderStaffAccess(interaction, ctx, {
    business_id: business.business_id,
    guild_id: business.guild_id,
    owner_id: business.owner_id,
    employee_role_id: business.employee_role_id,
    purchase_id: 'worker-panel',
  });
  if (!access) {
    const content = 'Only approved active employees, configured employee roles, or active management admins can open this worker panel.';
    return interaction.deferred && interaction.editReply
      ? interaction.editReply({ content })
      : interaction.reply({ content, ephemeral: true });
  }
  const employee = ctx.db.prepare(`
    SELECT j.title, j.salary, e.joined_at FROM business_employees e
    JOIN business_jobs j ON j.job_id = e.job_id
    WHERE e.business_id = ? AND e.user_id = ? AND e.status = 'active'
  `).get(businessId, interaction.user.id);
  const payload = businessPrivatePayload(businessWorkerPanelPayload(ctx.db, business, employee));
  return interaction.deferred && interaction.editReply
    ? interaction.editReply(payload)
    : interaction.reply({ ...payload, ephemeral: true });
}

async function openBusinessWorkerOrders(interaction, ctx, businessId, guildId) {
  await deferBusinessResponse(interaction);
  const business = getBusiness(ctx.db, businessId, guildId);
  if (!business) {
    return interaction.deferred && interaction.editReply
      ? interaction.editReply({ content: 'This business is no longer available.' })
      : interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
  }
  const access = await businessOrderStaffAccess(interaction, ctx, {
    business_id: business.business_id,
    guild_id: business.guild_id,
    owner_id: business.owner_id,
    employee_role_id: business.employee_role_id,
    purchase_id: 'worker-orders',
  });
  if (!access) {
    const content = 'Only the owner, active workers, configured employee roles, or management admins can open business orders.';
    return interaction.deferred && interaction.editReply
      ? interaction.editReply({ content })
      : interaction.reply({ content, ephemeral: true });
  }
  const payload = businessPrivatePayload(workerOrdersPayload(ctx.db, business));
  return interaction.deferred && interaction.editReply
    ? interaction.editReply(payload)
    : interaction.reply({ ...payload, ephemeral: true });
}

async function publishBusinessPurchaseAnnouncement(client, db, purchaseId, actorId) {
  const claim = claimBusinessShopPurchaseAnnouncement(db, { purchaseId });
  if (!claim.ok) {
    const errors = {
      missing: 'That purchase record is no longer available.',
      deleted: 'That order was removed from the active order panel.',
      'not-fulfilled': 'Fulfill the order before publishing its purchase announcement.',
      'already-published': 'This purchase has already been published.',
      publishing: 'This purchase announcement is already being published.',
    };
    return { ok: false, error: errors[claim.reason] ?? 'Could not claim this purchase announcement.' };
  }
  const { purchase } = claim;
  try {
    if (!purchase.public_thread_id || !purchase.public_channel_id) {
      throw new Error('Publish the business listing in the configured forum before announcing a purchase.');
    }
    const thread = await client.channels.fetch(purchase.public_thread_id);
    if (!thread || thread.parentId !== purchase.public_channel_id
      || thread.guildId !== purchase.guild_id || typeof thread.send !== 'function') {
      throw new Error('The saved business listing forum post is unavailable. Republish the listing, then try again.');
    }
    const message = await thread.send(businessPurchaseAnnouncementPayload(db, purchaseId, { allowBuyerMention: true }));
    const completed = completeBusinessShopPurchaseAnnouncement(db, {
      purchaseId,
      actorId,
      channelId: thread.id,
      messageId: message.id,
    });
    if (!completed.ok) {
      throw new Error('The purchase post was sent, but its record could not be updated. Contact staff before retrying.');
    }
    return { ok: true, messageId: message.id };
  } catch (error) {
    releaseBusinessShopPurchaseAnnouncement(db, purchaseId);
    console.error(`Could not publish business shop purchase ${purchaseId}:`, error);
    return { ok: false, error: error.message };
  }
}

async function refreshBusinessPurchaseAnnouncement(client, db, purchaseId) {
  const purchase = getBusinessShopPurchase(db, purchaseId);
  if (!purchase?.announcement_channel_id || !purchase.announcement_message_id) return { ok: false, reason: 'not-published' };
  try {
    const channel = await client.channels.fetch(purchase.announcement_channel_id);
    if (!channel?.messages?.fetch) throw new Error('The purchase announcement channel is unavailable.');
    const message = await channel.messages.fetch(purchase.announcement_message_id);
    await message.edit(businessPurchaseAnnouncementPayload(db, purchaseId));
    return { ok: true };
  } catch (error) {
    console.error(`Could not refresh the public purchase post ${purchaseId}:`, error);
    return { ok: false, reason: 'update-failed', error: error.message };
  }
}

async function refreshBusinessListings(client, db, guildId = config.SERVER_ID) {
  const businesses = db.prepare(`
    SELECT business_id FROM businesses
    WHERE guild_id = ?
    ORDER BY created_at
  `)
    .all(guildId);
  const results = [];
  for (const business of businesses) {
    try {
      const result = await publishBusinessPanel(client, db, business.business_id, guildId);
      results.push({ businessId: business.business_id, ...result });
    } catch (error) {
      console.error(`Could not refresh business listing ${business.business_id}:`, error);
      results.push({ businessId: business.business_id, ok: false, error: error.message });
    }
  }
  return {
    total: businesses.length,
    updated: results.filter((result) => result.ok && result.updated).length,
    published: results.filter((result) => result.ok && !result.updated).length,
    failed: results.filter((result) => !result.ok).length,
    results,
  };
}

async function publishBusinessHub(client, db, channelId = getConfigValue(db, 'BUSINESS_HUB_PANEL_CHANNEL_ID')) {
  if (!channelId) return { ok: false, error: 'Choose a text channel for the Business Hub in Panel Editor.' };
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || channel.type === ChannelType.GuildForum || channel.guildId !== config.SERVER_ID) {
    return { ok: false, error: 'The Business Hub needs a text channel, not a forum.' };
  }
  const oldMessageId = getConfigValue(db, 'BUSINESS_HUB_PANEL_MESSAGE_ID');
  if (oldMessageId) {
    let oldMessage;
    try {
      oldMessage = await channel.messages.fetch(oldMessageId);
    } catch (error) {
      if (error.code !== 10008) throw error;
    }
    if (oldMessage?.author?.id === client.user.id) {
      await oldMessage.edit(hubPayload(db));
      return { ok: true, message: oldMessage, updated: true };
    }
  }
  const message = await channel.send(hubPayload(db));
  setConfigValue(db, 'BUSINESS_HUB_PANEL_CHANNEL_ID', channel.id);
  setConfigValue(db, 'BUSINESS_HUB_PANEL_MESSAGE_ID', message.id);
  return { ok: true, message, updated: false };
}

function findActiveRpSession(db) {
  const columns = db.prepare('PRAGMA table_info(sessions)').all().map((column) => column.name);
  const statusColumn = columns.includes('status') ? 'status' : null;
  if (!statusColumn) return null;
  const startedColumn = columns.includes('started_at') ? 'started_at' : null;
  return db.prepare(`
    SELECT * FROM sessions WHERE status = 'active'
    ORDER BY ${startedColumn ? `${startedColumn} DESC` : 'rowid DESC'} LIMIT 1
  `).get() ?? null;
}

async function tryPublishOpenAlert(client, db, business, guildId) {
  try {
    return await publishOpenAlert(client, db, business, guildId);
  } catch (error) {
    console.error(`Could not announce business ${business.business_id}:`, error);
    return { ok: false, error: error.message };
  }
}

async function publishOpenAlert(client, db, business, guildId) {
  const session = findActiveRpSession(db);
  const channelId = getConfigValue(db, 'BUSINESS_OPEN_ALERT_CHANNEL_ID');
  if (!channelId) {
    return { ok: false, error: 'Set the Business open announcements channel with `/staffconfig channel` before announcing.' };
  }
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || channel.type === ChannelType.GuildForum || channel.guildId !== guildId) {
    return { ok: false, error: 'The configured Business open announcements channel is not an accessible text channel in this server.' };
  }
  const alert = businessOpenPayload(
    db,
    business,
    session?.name ?? session?.session_name ?? 'the current RP session',
  );
  const message = await channel.send({
    ...alert,
    allowedMentions: { users: [business.owner_id] },
  });
  db.prepare(`
    INSERT OR IGNORE INTO business_open_announcements (message_id, business_id, channel_id, created_at)
    VALUES (?, ?, ?, ?)
  `).run(message.id, business.business_id, channel.id, new Date().toISOString());
  return { ok: true, message };
}

async function tryRefreshBusinessOpenAnnouncements(client, db, businessId, guildId) {
  const business = getBusiness(db, businessId, guildId);
  if (!business) return { ok: false, error: 'This business is no longer available.' };
  const announcements = db.prepare(`
    SELECT message_id, channel_id FROM business_open_announcements
    WHERE business_id = ? ORDER BY created_at
  `).all(businessId);
  if (!announcements.length) return { ok: true, refreshed: 0 };
  const session = findActiveRpSession(db);
  const sessionName = session?.name ?? session?.session_name ?? 'the current RP session';
  let refreshed = 0;
  for (const announcement of announcements) {
    try {
      const channel = await client.channels.fetch(announcement.channel_id);
      if (!channel?.isTextBased()) continue;
      const message = await channel.messages.fetch(announcement.message_id);
      await message.edit({
        ...businessOpenPayload(db, business, sessionName),
        allowedMentions: { parse: [] },
      });
      refreshed += 1;
    } catch (error) {
      if (![10003, 10008].includes(error.code)) {
        console.error(`Could not refresh open announcement ${announcement.message_id}:`, error);
      }
    }
  }
  return { ok: true, refreshed };
}

async function removeBusinessPublishedMessages(client, db, business) {
  const announcements = db.prepare(`
    SELECT message_id, channel_id FROM business_open_announcements
    WHERE business_id = ? ORDER BY created_at
  `).all(business.business_id);
  for (const announcement of announcements) {
    let channel;
    try {
      channel = await client.channels.fetch(announcement.channel_id);
    } catch (error) {
      if (![10003, 10008].includes(error.code)) throw error;
    }
    if (!channel) continue;
    let message;
    try {
      message = await channel.messages.fetch(announcement.message_id);
    } catch (error) {
      if (![10003, 10008].includes(error.code)) throw error;
    }
    if (!message) continue;
    if (message.author?.id !== client.user?.id) {
      throw new Error(`Recorded announcement ${announcement.message_id} is not authored by this bot.`);
    }
    await message.delete();
  }

  if (business.public_thread_id) {
    let thread;
    try {
      thread = await client.channels.fetch(business.public_thread_id);
    } catch (error) {
      if (![10003, 10008].includes(error.code)) throw error;
    }
    if (thread) {
      if (business.public_channel_id && thread.parentId !== business.public_channel_id) {
        throw new Error('The saved Business Listing thread no longer belongs to its configured forum.');
      }
      if (typeof thread.delete !== 'function') {
        throw new Error('The bot cannot delete the saved Business Listing forum post.');
      }
      await thread.delete('Business filed for bankruptcy');
    }
  } else if (business.public_channel_id && business.public_message_id) {
    let channel;
    try {
      channel = await client.channels.fetch(business.public_channel_id);
    } catch (error) {
      if (![10003, 10008].includes(error.code)) throw error;
    }
    if (channel) {
      let message;
      try {
        message = await channel.messages.fetch(business.public_message_id);
      } catch (error) {
        if (![10003, 10008].includes(error.code)) throw error;
      }
      if (message) {
        if (message.author?.id !== client.user?.id) {
          throw new Error(`Saved listing ${business.public_message_id} is not authored by this bot.`);
        }
        await message.delete();
      }
    }
  }
}

function applicationListPayload(db, business, sessionId) {
  const applications = db.prepare(`
    SELECT a.application_id, a.applicant_id, a.message, a.created_at, j.title AS job_title
    FROM business_applications a JOIN business_jobs j ON j.job_id = a.job_id
    WHERE a.business_id = ? AND a.status = 'pending'
    ORDER BY a.created_at LIMIT 25
  `).all(business.business_id);
  if (!applications.length) return businessManagerPayload(
    `📨 ${business.name} • Applications`,
    'There are no pending job applications.',
    [new ActionRowBuilder().addComponents(makeButton('Back to Dashboard', customId('manage', business.business_id, sessionId, 'back'), ButtonStyle.Secondary))],
  );
  return businessManagerPayload(
    `📨 ${business.name} • Applications`,
    'Choose an application to review.',
    [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(customId('review_app', business.business_id, sessionId))
        .setPlaceholder('Choose an application to review')
        .addOptions(applications.map((application) => ({
          label: `${application.applicant_id} • ${application.job_title}`.slice(0, 100),
          description: safeText(application.message || 'No application note', 100),
          value: application.application_id,
        })))),
      new ActionRowBuilder().addComponents(makeButton('Back to Dashboard', customId('manage', business.business_id, sessionId, 'back'), ButtonStyle.Secondary)),
    ],
  );
}

function employeeListPayload(db, business, sessionId) {
  const employees = db.prepare(`
    SELECT e.user_id, j.title, j.salary FROM business_employees e
    JOIN business_jobs j ON j.job_id = e.job_id
    WHERE e.business_id = ? AND e.status = 'active' ORDER BY e.joined_at LIMIT 25
  `).all(business.business_id);
  const account = db.prepare('SELECT balance FROM business_accounts WHERE business_id = ?').get(business.business_id);
  const ownerFunds = db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?')
    .get(business.owner_id) ?? { wallet_balance: 0, bank_balance: 0 };
  const fundsText = `Owner payroll funds: Wallet ${ownerFunds.wallet_balance.toLocaleString('en-US')} • Bank ${ownerFunds.bank_balance.toLocaleString('en-US')}\nBusiness account (separate): ${(account?.balance ?? 0).toLocaleString('en-US')}`;
  if (!employees.length) return businessManagerPayload(
    `👥 ${business.name} • Team & Payroll`,
    `${fundsText}\nNo active employees yet.`,
    [new ActionRowBuilder().addComponents(makeButton('Back to Dashboard', customId('manage', business.business_id, sessionId, 'back'), ButtonStyle.Secondary))],
  );
  return businessManagerPayload(
    `👥 ${business.name} • Team & Payroll`,
    `${fundsText}\nSelect an employee to review a paycheck. The owner’s wallet is used first; the bank covers any shortfall.`,
    [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(customId('pay_employee', business.business_id, sessionId))
        .setPlaceholder('Choose an employee')
        .addOptions(employees.map((employee) => ({
          label: `${employee.user_id} • ${employee.title}`.slice(0, 100),
          description: `Salary: ${employee.salary.toLocaleString('en-US')}`,
          value: employee.user_id,
        })))),
      new ActionRowBuilder().addComponents(makeButton('Back to Dashboard', customId('manage', business.business_id, sessionId, 'back'), ButtonStyle.Secondary)),
      new ActionRowBuilder().addComponents(
        makeButton('Pay All Employees', customId('manage', business.business_id, sessionId, 'pay_all'), ButtonStyle.Success, '💵'),
      ),
    ],
  );
}

function jobsPayload(db, business, sessionId) {
  const jobs = listBusinessJobs(db, business.business_id);
  const content = jobs.length
    ? `${jobs.map((job) => `${job.active ? '🟢' : '⚫'} **${job.title}** • Salary ${job.salary.toLocaleString('en-US')} • ${job.slots} positions\n${safeText(job.description || 'No description', 250)}`).join('\n\n').slice(0, 3000)}${jobs.some((job) => {
      try { return !(JSON.parse(job.application_questions || '[]').some((question) => String(question).trim())); } catch { return true; }
    }) ? '\n\n⚠️ Add at least one application question so applicants get a proper application form. Use **Application Questions**.' : ''}`
    : 'No job openings have been created yet. Create a job, then use **Application Questions** to add at least one question.';
  const components = [new ActionRowBuilder().addComponents(
    makeButton('Create Job', customId('manage', business.business_id, sessionId, 'create_job'), ButtonStyle.Success, '➕'),
    makeButton('Application Questions', customId('manage', business.business_id, sessionId, 'application_questions'), ButtonStyle.Secondary, '❓'),
  )];
  if (jobs.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(customId('job_toggle', business.business_id, sessionId))
      .setPlaceholder('Choose a job to open or close')
      .addOptions(jobs.map((job) => ({
        label: `${job.active ? 'Close' : 'Open'}: ${job.title}`.slice(0, 100),
        value: `${job.job_id}:${job.active ? '0' : '1'}`,
      })))));
  }
  components.push(new ActionRowBuilder().addComponents(
    makeButton('Back to Dashboard', customId('manage', business.business_id, sessionId, 'back'), ButtonStyle.Secondary),
  ));
  return businessManagerPayload(`💼 ${business.name} • Jobs`, content, components);
}

function ownerShopPayload(db, business, sessionId, notice = '') {
  const items = listBusinessShopItems(db, business.business_id, { activeOnly: false });
  const lines = items.length
    ? items.map((item) => `${item.active ? '🟢' : '⚫'} **${item.name}** • ${item.price.toLocaleString('en-US')} • Stock: ${item.stock === -1 ? 'unlimited' : item.stock}`).join('\n')
    : 'No shop items yet.';
  const components = [new ActionRowBuilder().addComponents(
    makeButton('Add Item', customId('manage', business.business_id, sessionId, 'create_item'), ButtonStyle.Success, '➕'),
  )];
  if (items.length) components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(customId('shop_manage', business.business_id, sessionId))
    .setPlaceholder('Choose an item to manage')
    .addOptions(items.map((item) => ({
      label: item.name.slice(0, 100),
      description: `${item.active ? 'Open' : 'Closed'} • ${item.price.toLocaleString('en-US')} • ${item.stock === -1 ? 'Unlimited' : `${item.stock} stock`}`.slice(0, 100),
      value: item.item_id,
    })))));
  components.push(new ActionRowBuilder().addComponents(
    makeButton('Back', customId('manage', business.business_id, sessionId, 'back'), ButtonStyle.Secondary),
  ));
  return businessManagerPayload(`🛍️ ${business.name} • Shop`, `${notice ? `${safeText(notice, 500)}\n\n` : ''}${lines}`, components);
}

function ownerShopItemPayload(business, item, sessionId) {
  return businessManagerPayload(
    `🛍️ ${business.name} • ${item.name}`,
    `${safeText(item.description || 'No description.', 500)}\n\n**Price:** ${item.price.toLocaleString('en-US')}\n**Stock:** ${item.stock === -1 ? 'Unlimited' : item.stock}\n**Status:** ${item.active ? 'Open' : 'Closed'}`,
    [new ActionRowBuilder().addComponents(
      makeButton('Edit', shopItemCustomId('e', business.business_id, sessionId, item.item_id), ButtonStyle.Primary, '✏️'),
      makeButton('Delete', shopItemCustomId('d', business.business_id, sessionId, item.item_id), ButtonStyle.Danger, '🗑️'),
      makeButton(item.active ? 'Close' : 'Open', shopItemCustomId('t', business.business_id, sessionId, item.item_id), ButtonStyle.Secondary),
      makeButton('Back to Shop', customId('manage', business.business_id, sessionId, 'shop'), ButtonStyle.Secondary),
    )],
  );
}

function employeeShopPayload(db, business, notice = '') {
  const items = listBusinessShopItems(db, business.business_id, { activeOnly: false });
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🛍️ ${business.name} • Employee Shop Management`))
    .addSeparatorComponents(separator())
  if (notice) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(notice, 500)))
      .addSeparatorComponents(separator());
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      items.length
        ? items.map((item) => {
          const stock = item.stock === -1 ? 'Unlimited' : item.stock > 0 ? `${item.stock} stock` : 'OUT OF STOCK';
          return `${item.active ? '🟢' : '⚫'} **${item.name}** • ${item.price.toLocaleString('en-US')} • ${stock}`;
        }).join('\n')
        : 'No shop items yet.',
    ));
  if (items.length) {
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(customId('employee_shop_select', business.business_id))
        .setPlaceholder('Choose an item to edit')
        .addOptions(items.slice(0, 25).map((item) => ({
          label: item.name.slice(0, 100),
          description: `${item.active ? 'Open' : 'Closed'} • ${item.stock === -1 ? 'Unlimited' : item.stock > 0 ? `${item.stock} stock` : 'OUT OF STOCK'}`.slice(0, 100),
          value: item.item_id,
        }))),
    ));
  }
  container.addSeparatorComponents(separator())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton('Add Item', customId('employee_shop_create', business.business_id), ButtonStyle.Success, '➕'),
    ));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function employeeShopItemPayload(db, business, item, canDelete = false, notice = '') {
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🛍️ ${business.name} • ${item.name}`))
    .addSeparatorComponents(separator())
  if (notice) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(safeText(notice, 500))).addSeparatorComponents(separator());
  container
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${safeText(item.description || 'No description.', 500)}\n\n**Price:** ${item.price.toLocaleString('en-US')}\n**Stock:** ${item.stock === -1 ? 'Unlimited' : item.stock > 0 ? item.stock : 'OUT OF STOCK'}\n**Status:** ${item.active ? 'Open' : 'Closed'}${item.stock === 0 ? '\n⚠️ This item is unavailable to buyers until stock is increased.' : ''}`,
    ))
    .addSeparatorComponents(separator())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton('Edit', customId('employee_shop_edit', business.business_id, item.item_id), ButtonStyle.Primary, '✏️'),
      makeButton(item.active ? 'Mark Closed' : 'Mark Open', customId('employee_shop_toggle', business.business_id, item.item_id), ButtonStyle.Secondary),
      makeButton('Mark Out of Stock', customId('employee_shop_out', business.business_id, item.item_id), ButtonStyle.Danger, '📦'),
      makeButton('Back', customId('employee_shop', business.business_id), ButtonStyle.Secondary),
      makeButton('Delete', customId('employee_shop_delete', business.business_id, item.item_id), ButtonStyle.Danger, '🗑️'),
    ));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function shopPayload(db, business) {
  const items = listBusinessShopItems(db, business.business_id);
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🛍️ ${business.name} • Shop`));
  container.addSeparatorComponents(separator());
  if (!items.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('This business has no items in its shop right now.'));
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('Select an item to buy it. Payment uses your wallet first, then your bank for any shortfall.'));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(customId('shop_select', business.business_id))
      .setPlaceholder('Choose an item')
      .addOptions(items.map((item) => ({
        label: item.name.slice(0, 100),
        description: `${item.price.toLocaleString('en-US')} • ${item.stock === -1 ? 'Unlimited stock' : `${item.stock} in stock`}`.slice(0, 100),
        value: item.item_id,
      })))));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

function workerOrdersPayload(db, business) {
  const orders = listBusinessShopPurchases(db, business.business_id);
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 📦 ${business.name} • Pending Orders`))
    .addSeparatorComponents(separator());
  if (!orders.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('There are no pending shop orders.'));
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      'Choose an order to review and fulfill. Fulfillment updates the owner and other workers.',
    ));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(customId('worker_orders_select', business.business_id, business.guild_id))
      .setPlaceholder('Choose an order')
      .addOptions(orders.map((order) => ({
        label: `${order.item_name} × ${order.quantity}`.slice(0, 100),
        description: `Buyer ${order.buyer_id} • ${order.total.toLocaleString('en-US')}`.slice(0, 100),
        value: order.purchase_id,
      })))));
  }
  container.addSeparatorComponents(separator())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton('Back to Worker Panel',
        customId('worker_panel', business.business_id, business.guild_id), ButtonStyle.Secondary),
    ));
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

function shopConfirmPayload(business, item) {
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## Confirm ${safeText(item.name, 80)}`))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Business:** ${safeText(business.name, 80)}\n**Price:** ${item.price.toLocaleString('en-US')}\n**Stock:** ${item.stock === -1 ? 'Unlimited' : item.stock}\nPayment uses your wallet first, then your bank for any shortfall.`,
    ))
    .addSeparatorComponents(separator())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton('Confirm Purchase', customId('shop_confirm', business.business_id, item.item_id), ButtonStyle.Success),
      makeButton('Cancel', customId('shop', business.business_id), ButtonStyle.Secondary),
    ));
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

async function openOwnerDashboard(interaction, db, business) {
  const sessionId = randomUUID().replaceAll('-', '').slice(0, 12);
  return interaction.reply({
    ...dashboardPayload(db, business, sessionId),
    ephemeral: true,
  });
}

async function handleHubButton(interaction, ctx, action) {
  if (!requiredGuild(interaction)) return interaction.reply({ content: 'Business features are only available in a server.', ephemeral: true });
  const hubActionMatch = String(action).match(/^hub_action:(\d+)$/);
  if (hubActionMatch) {
    const settings = panelConfig(ctx.db, 'business_hub');
    const configured = Array.isArray(settings.fields) ? settings.fields : [];
    const item = configured[Number(hubActionMatch[1])];
    if (!item?.action || ['create', 'manage', 'demo'].includes(item.action)) {
      return handleHubButton(interaction, ctx, item?.action ?? '');
    }
    const customPanels = require('./customPanels');
    const parsed = customPanels.validateButtonAction(ctx.db, interaction.guildId, item.action);
    if (parsed.error) return interaction.reply({ content: parsed.error, ephemeral: true });
    return customPanels.executePanelAction(interaction, ctx, parsed.type, parsed.value, interaction.customId, null);
  }
  if (action === 'demo') {
    if (!await ensureManagement(interaction, ctx.db)) return;
    return interaction.reply({
      ...businessManagerPayload(
        'Create Test Businesses',
        'Create a demo tire shop and police department for your account. They include placeholder logos and headers, working listing variables, custom fields, jobs, shop items, and panel buttons. Both start closed and unpublished. This uses two of your three business slots; publishing is a separate step.',
        [new ActionRowBuilder().addComponents(
          makeButton('Create Both Samples', customId('demo_confirm'), ButtonStyle.Success, '🧪'),
          makeButton('Cancel', customId('demo_cancel'), ButtonStyle.Secondary),
        )],
      ),
      ephemeral: true,
    });
  }
  if (action === 'demo_cancel') {
    return interaction.update(businessManagerPayload('Test Businesses Cancelled', 'No sample businesses were created.'));
  }
  if (action === 'demo_confirm') {
    await interaction.deferUpdate();
    const result = createDemoBusinesses(ctx.db, {
      guildId: interaction.guildId,
      ownerId: interaction.user.id,
    });
    if (!result.ok) {
      return interaction.editReply(businessManagerPayload('Test Businesses Not Created', result.error));
    }
    const options = result.businesses.map((business) => ({
      label: business.name.slice(0, 100),
      description: `${business.industry} • Closed • Not published`,
      value: business.business_id,
    }));
    return interaction.editReply(businessManagerPayload(
      'Test Businesses Ready',
      `${result.createdCount ? `Created ${result.createdCount} sample business${result.createdCount === 1 ? '' : 'es'}.` : 'Your sample businesses already exist; no duplicates were created.'} Select one to open its private owner dashboard. Use **Publish Listing** after setting a forum in Panel Editor.`,
      [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(customId('choose_demo'))
        .setPlaceholder('Choose a test business')
        .addOptions(options))],
    ));
  }
  if (action === 'create') {
    return interaction.showModal(formModal(customId('modal', 'create'), 'Create a Business', [
      { id: 'name', label: 'Business name', required: true, maxLength: 80 },
      { id: 'description', label: 'Description (optional)', paragraph: true, maxLength: 1500 },
      { id: 'industry', label: 'Industry (optional)', maxLength: 80 },
      { id: 'location', label: 'Greenville location (optional)', maxLength: 100 },
      {
        id: 'logo',
        label: 'Logo image HTTPS URL (required)',
        required: true,
        maxLength: 1024,
        placeholder: 'Public HTTPS logo URL; add a header image later in Images',
      },
    ]));
  }
  if (action === 'manage') {
    const owned = listBusinessesForOwner(ctx.db, interaction.guildId, interaction.user.id);
    if (!owned.length) return interaction.reply({ content: 'You do not own a business yet. Use Create a Business to get started.', ephemeral: true });
    if (owned.length === 1) return openOwnerDashboard(interaction, ctx.db, owned[0]);
    return interaction.reply({
      ...businessManagerPayload(
        'Choose a Business',
        'Each business opens in its own private editing session.',
        [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(customId('choose_owner'))
        .setPlaceholder('Select your business')
        .addOptions(owned.map((business) => ({ label: business.name.slice(0, 100), value: business.business_id }))))],
      ),
      ephemeral: true,
    });
  }
  return interaction.reply({ content: 'This business action is not available.', ephemeral: true });
}

const defaultBusinessWorkerButtons = [
  { action: 'worker_orders', label: 'Pending Orders', emoji: '📦', style: 'primary' },
  { action: 'worker_shop', label: 'Manage Shop', emoji: '🛍️', style: 'secondary' },
  { action: 'worker_open_request', label: 'Request Open', emoji: '🔓', style: 'success' },
  { action: 'contact', label: 'Contact Admin', emoji: '🎫', style: 'secondary' },
];

function businessWorkerPanelConfig(db, businessId) {
  const row = db.prepare('SELECT * FROM business_worker_panels WHERE business_id = ?').get(businessId);
  if (!row) {
    return { title: '', description: '', imageUrl: '', buttonPosition: 'inside', buttons: defaultBusinessWorkerButtons };
  }
  let buttons = defaultBusinessWorkerButtons;
  try {
    const saved = JSON.parse(row.buttons_json);
    if (Array.isArray(saved) && saved.length) {
      buttons = saved.map((button) => {
        if (button.action === 'worker_close_request') return { ...button, action: 'worker_open_request' };
        if (button.action === 'contact' && button.label === 'Contact Staff') return { ...button, label: 'Contact Admin' };
        return button;
      });
    }
  } catch {
    buttons = defaultBusinessWorkerButtons;
  }
  return {
    title: row.title || '',
    description: row.description || '',
    imageUrl: row.image_url || '',
    buttonPosition: row.button_position === 'outside' ? 'outside' : 'inside',
    buttons,
  };
}

function businessWorkerStatusButton(button, business) {
  if (button.action !== 'worker_open_request') return button;
  return business.status === 'open'
    ? { ...button, label: 'Request Closed', emoji: '🔒', action: 'worker_open_request' }
    : { ...button, label: 'Request Open', emoji: '🔓', action: 'worker_open_request' };
}

function validHttpsUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function workerButtonStyle(style) {
  if (style === 'primary') return ButtonStyle.Primary;
  if (style === 'success') return ButtonStyle.Success;
  if (style === 'danger') return ButtonStyle.Danger;
  return ButtonStyle.Secondary;
}

function businessWorkerPanelPayload(db, business, employee) {
  const joined = employee?.joined_at
    ? `\n**Joined:** <t:${Math.floor(Date.parse(employee.joined_at) / 1000)}:D>`
    : '';
  const configRow = businessWorkerPanelConfig(db, business.business_id);
  const baseTitle = configRow.title || `👷 ${business.name} • Worker Panel`;
  let titleText = baseTitle.replace(/^[🟢🔴]\s*/u, '');
  if (/\b(open|closed)\b/i.test(titleText)) {
    titleText = titleText.replace(/\bopen\b/i, business.status === 'open' ? 'Open' : 'Closed')
      .replace(/\bclosed\b/i, business.status === 'open' ? 'Open' : 'Closed');
  } else {
    titleText = `${titleText} • ${business.status === 'open' ? 'Open' : 'Closed'}`;
  }
  const title = `${business.status === 'open' ? '🟢' : '🔴'} ${titleText}`;
  const defaultDescription = 'Review and fulfill shop orders, or contact admin for help.';
  const details = `**Position:** ${employee?.title ?? 'Employee'}\n**Salary per payroll:** ${(employee?.salary ?? 0).toLocaleString('en-US')}${joined}`;
  const description = `${configRow.description || defaultDescription}\n\n${details}\n\n${business.status === 'open' ? '-# 🟢 Status: Open' : '-# 🔴 Status: Closed'}`;
  const panel = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.management)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${title}`))
    .addSeparatorComponents(separator());
  const imageUrl = validHttpsUrl(configRow.imageUrl);
  if (imageUrl) {
    panel.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(description))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(imageUrl).setDescription(`${business.name} employee panel image`)));
  } else {
    panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
  }
  const actionButtons = configRow.buttons.slice(0, 4).map((savedButton) => {
    const button = businessWorkerStatusButton(savedButton, business);
    const actionIds = {
      worker_orders: customId('worker_orders', business.business_id, business.guild_id),
      worker_shop: customId('worker_shop', business.business_id, business.guild_id),
      worker_open_request: customId('worker_open_request', business.business_id, business.guild_id),
      worker_close_request: customId('worker_open_request', business.business_id, business.guild_id),
      contact: customId('do', business.business_id, 'contact', String(business.revision)),
    };
    if (!actionIds[button.action]) return null;
    return makeButton(String(button.label || '').slice(0, 80), actionIds[button.action],
      workerButtonStyle(button.style), button.emoji ? String(button.emoji).slice(0, 32) : null);
  }).filter(Boolean);
  const row = actionButtons.length ? new ActionRowBuilder().addComponents(actionButtons) : null;
  const components = [panel];
  if (row && configRow.buttonPosition === 'outside') components.push(row);
  if (row && configRow.buttonPosition === 'inside') panel.addActionRowComponents(row);
  return { flags: MessageFlags.IsComponentsV2, components, allowedMentions: { parse: [] } };
}

async function deferBusinessResponse(interaction) {
  if (interaction.deferred || interaction.replied || typeof interaction.deferReply !== 'function') return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  interaction.deferred = true;
}

function businessPrivatePayload(payload) {
  return { ...payload, flags: (payload.flags ?? 0) | MessageFlags.Ephemeral };
}

function normalizeBusinessNameConfirmation(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[‘’`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase();
}

async function handlePublicAction(interaction, ctx, businessId, actionType, expectedRevision) {
  const business = getBusiness(ctx.db, businessId, interaction.guildId);
  if (!business) return interaction.reply({ content: 'This business listing is no longer available.', ephemeral: true });
  if (expectedRevision === undefined || Number(expectedRevision) !== business.revision) {
    return interaction.reply({
      content: 'This business panel is out of date. Open the latest listing from the Business Hub or republish it from the owner dashboard.',
      ephemeral: true,
    });
  }
  if (actionType === 'view') {
    const payload = businessPublicPayload(ctx.db, businessId, { variables: { guild_id: interaction.guildId } });
    return interaction.reply({ ...payload, ephemeral: true });
  }
  if (actionType === 'apply') {
    const jobs = listBusinessJobs(ctx.db, businessId, { activeOnly: true }).filter((job) => {
      const hired = ctx.db.prepare(`
        SELECT COUNT(*) AS count FROM business_employees
        WHERE business_id = ? AND job_id = ? AND status = 'active'
      `).get(businessId, job.job_id).count;
      return hired < job.slots;
    });
    if (!jobs.length) return interaction.reply({ content: 'There are no open positions currently accepting applications (open jobs may be full). Ask the owner to open/add a position.', ephemeral: true });
    return interaction.reply({
      ...businessManagerPayload(
        `📝 ${business.name} • Apply for a Job`,
        'Choose an open position.',
        [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(customId('apply_job', businessId))
        .setPlaceholder('Choose an open position')
        .addOptions(jobs.map((job) => ({
          label: job.title.slice(0, 100),
          description: `${job.salary.toLocaleString('en-US')} salary • ${job.slots} positions`.slice(0, 100),
          value: job.job_id,
        }))))],
      ),
      ephemeral: true,
    });
  }
  if (actionType === 'worker') {
    await deferBusinessResponse(interaction);
    const employee = ctx.db.prepare(`
      SELECT e.job_id, j.title, j.salary, e.joined_at FROM business_employees e
      JOIN business_jobs j ON j.job_id = e.job_id
      WHERE e.business_id = ? AND e.user_id = ? AND e.status = 'active'
    `).get(businessId, interaction.user.id);
    if (!await businessOrderStaffAccess(interaction, ctx, {
      business_id: business.business_id,
      guild_id: business.guild_id,
      owner_id: business.owner_id,
      employee_role_id: business.employee_role_id,
      purchase_id: 'worker-panel',
    })) {
      return interaction.editReply
        ? interaction.editReply({ content: 'Only approved active employees, configured employee roles, or active management admins can open this worker panel.' })
        : interaction.reply({ content: 'Only approved active employees, configured employee roles, or active management admins can open this worker panel.', ephemeral: true });
    }
    const payload = businessPrivatePayload(businessWorkerPanelPayload(ctx.db, business, employee));
    return interaction.deferred && interaction.editReply
      ? interaction.editReply(payload)
      : interaction.reply({ ...payload, ephemeral: true });
  }
  if (actionType === 'contact') return require('./customPanels').openSupportTicket(interaction, ctx);
  if (actionType === 'shop') return interaction.reply({ ...shopPayload(ctx.db, business), ephemeral: true });
  if (actionType === 'rate') {
    const freshBusiness = getBusiness(ctx.db, businessId, interaction.guildId);
    return interaction.reply({
      ...businessRatingPayload(ctx.db, freshBusiness, { userId: interaction.user.id }),
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }
  if (actionType === 'link') return interaction.reply({ content: 'This link action is unavailable.', ephemeral: true });
  return interaction.reply({ content: 'This business action is not supported.', ephemeral: true });
}

async function handleBusinessPurchaseButton(interaction, ctx) {
  const purchaseRating = interaction.customId.match(/^gv:business:purchase:rate_button:([a-f0-9]{32}):([1-5])$/);
  if (purchaseRating) {
    const purchase = getBusinessShopPurchase(ctx.db, purchaseRating[1]);
    if (!purchase) return interaction.reply({ content: 'That business purchase is no longer available.', ephemeral: true });
    const result = rateBusiness(ctx.db, {
      businessId: purchase.business_id,
      guildId: purchase.guild_id,
      userId: interaction.user.id,
      rating: Number(purchaseRating[2]),
    });
    await interaction.deferUpdate();
    if (!result.ok) return interaction.editReply(businessRatingNoticePayload('Business Rating', result.error));
    const listing = await tryRefreshBusinessListing(
      interaction.client, ctx.db, purchase.business_id, purchase.guild_id,
    );
    await tryRefreshBusinessOpenAnnouncements(
      interaction.client, ctx.db, purchase.business_id, purchase.guild_id,
    );
    const announcement = await refreshBusinessPurchaseAnnouncement(
      interaction.client, ctx.db, purchase.purchase_id,
    );
    const notice = [
      `Thanks for rating ${safeText(purchase.business_name, 80)}. Its rating is now ${result.counts.ratingPercent}%.`,
      listing.ok ? 'The public listing was refreshed.' : `Listing update failed: ${listing.error}`,
      announcement.ok ? 'The purchase post was refreshed.' : '',
    ].filter(Boolean).join(' ');
    return interaction.editReply(businessPurchaseReceiptPayload(ctx.db, purchase, notice));
  }
  const purchaseAction = interaction.customId.match(/^gv:business:purchase:(buy|rate):([a-f0-9]{32})$/);
  if (purchaseAction) {
    const purchase = getBusinessShopPurchase(ctx.db, purchaseAction[2]);
    if (!purchase) return interaction.reply({ content: 'That purchase is no longer available.', ephemeral: true });
    if (purchaseAction[1] === 'buy') {
      if (interaction.guildId !== purchase.guild_id) {
        return interaction.reply({ content: 'Open this purchase in its business server to buy again.', ephemeral: true });
      }
      const business = getBusiness(ctx.db, purchase.business_id, purchase.guild_id);
      if (!business || business.status !== 'open') {
        return interaction.reply({ content: 'This business is not currently accepting purchases.', ephemeral: true });
      }
      return interaction.reply({ ...shopPayload(ctx.db, business), ephemeral: true });
    }
    const business = getBusiness(ctx.db, purchase.business_id, purchase.guild_id);
    if (!business) return interaction.reply({ content: 'That business is no longer available.', ephemeral: true });
    return interaction.reply({
      ...businessRatingPayload(ctx.db, business, { purchaseId: purchase.purchase_id }),
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }

  const orderAction = interaction.customId.match(
    /^gv:business:purchase:order:(fulfill|hide|hide_confirm|hide_cancel|publish):([a-f0-9]{32})$/,
  );
  if (!orderAction) return null;
  const [, action, purchaseId] = orderAction;
  const purchase = getBusinessShopPurchase(ctx.db, purchaseId);
  if (!purchase) return interaction.reply({ content: 'That business order is no longer available.', ephemeral: true });
  if (!await businessOrderStaffAccess(interaction, ctx, purchase)) {
    return interaction.reply({ content: 'Only the business owner, active workers, or configured management admins can manage this order.', ephemeral: true });
  }
  if (action === 'hide') {
    return interaction.update(businessOrderHideConfirmPayload(purchase));
  }
  if (action === 'hide_cancel') {
    return interaction.update(businessOrderPayload(ctx.db, purchase, 'Record hiding cancelled.'));
  }
  if (action === 'fulfill') {
    const result = fulfillBusinessShopPurchase(ctx.db, { purchaseId, actorId: interaction.user.id });
    if (!result.ok) {
      const message = result.reason === 'already-fulfilled'
        ? 'Another owner or worker already fulfilled this order.'
        : result.reason === 'deleted'
          ? 'This order has already been hidden from the active order panel.'
          : 'This order is no longer available.';
      return interaction.reply({ content: message, ephemeral: true });
    }
    await interaction.update(businessOrderPayload(ctx.db, result.purchase, 'Order fulfilled and recorded.'));
    await refreshBusinessShopOrderNotifications(interaction.client, ctx.db, purchaseId, interaction.message?.id);
    return;
  }
  if (action === 'hide_confirm') {
    const result = hideBusinessShopPurchase(ctx.db, { purchaseId, actorId: interaction.user.id });
    if (!result.ok) {
      return interaction.reply({
        content: result.reason === 'already-deleted'
          ? 'This order has already been hidden.'
          : 'This order is no longer available.',
        ephemeral: true,
      });
    }
    await interaction.update(businessOrderPayload(ctx.db, result.purchase, 'Order hidden. Purchase and audit history are preserved; no refund was issued.'));
    await refreshBusinessShopOrderNotifications(interaction.client, ctx.db, purchaseId, interaction.message?.id);
    return;
  }
  await interaction.deferUpdate();
  const result = await publishBusinessPurchaseAnnouncement(
    interaction.client, ctx.db, purchaseId, interaction.user.id,
  );
  const updatedPurchase = getBusinessShopPurchase(ctx.db, purchaseId);
  await interaction.editReply(businessOrderPayload(
    ctx.db,
    updatedPurchase,
    result.ok ? 'Purchase announcement published in the business forum.' : result.error,
  ));
  await refreshBusinessShopOrderNotifications(interaction.client, ctx.db, purchaseId, interaction.message?.id);
}

async function handleBusinessButton(interaction, ctx) {
  if (interaction.customId.startsWith('gv:business:open_review:')) {
    const parts = interaction.customId.split(':');
    const decision = parts[3];
    const requestId = parts[4];
    const request = ctx.db.prepare(`
      SELECT * FROM business_open_requests WHERE request_id = ? AND guild_id = ?
    `).get(requestId, interaction.guildId);
    if (!request || request.status !== 'pending') {
      return interaction.reply({ content: 'This open request is no longer pending.', ephemeral: true });
    }
    const business = getBusiness(ctx.db, request.business_id, interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    const member = await ensureManagement(interaction, ctx.db);
    if (!member && business.owner_id !== interaction.user.id) {
      return null;
    }
    const now = new Date().toISOString();
    if (decision === 'deny') {
      ctx.db.prepare(`
        UPDATE business_open_requests SET status = 'denied', reviewed_by = ?, reviewed_at = ?
        WHERE request_id = ? AND status = 'pending'
      `).run(interaction.user.id, now, requestId);
      return interaction.update(businessManagerPayload('Business Open Disapproved',
        `${business.name}'s opening request was disapproved.`));
    }
    if (decision !== 'approve') return interaction.reply({ content: 'This review action is invalid.', ephemeral: true });
    const requestType = request.request_type ?? 'open';
    const nextStatus = requestType === 'close' ? 'closed' : 'open';
    const setStatus = setBusinessStatus(ctx.db, {
      businessId: business.business_id,
      guildId: interaction.guildId,
      ownerId: business.owner_id,
      status: nextStatus,
    });
    if (!setStatus.ok) return interaction.reply({ content: setStatus.error, ephemeral: true });
    await tryRefreshBusinessListing(interaction.client, ctx.db, business.business_id, interaction.guildId);
    await tryRefreshBusinessOpenAnnouncements(interaction.client, ctx.db, business.business_id, interaction.guildId);
    if (nextStatus === 'open') {
      const openPayload = businessOpenPayload(ctx.db, setStatus.business, request.session_name);
      const alertChannelId = getConfigValue(ctx.db, 'BUSINESS_OPEN_ALERT_CHANNEL_ID');
      const alertChannel = alertChannelId ? await interaction.client.channels.fetch(alertChannelId).catch(() => null) : null;
      if (!alertChannel?.isTextBased()) {
        return interaction.reply({ content: 'The business was marked open, but the open announcement channel is unavailable.', ephemeral: true });
      }
      await alertChannel.send({ ...openPayload, allowedMentions: { parse: [] } });
    }
    ctx.db.prepare(`
      UPDATE business_open_requests SET status = 'approved', reviewed_by = ?, reviewed_at = ?
      WHERE request_id = ? AND status = 'pending'
    `).run(interaction.user.id, now, requestId);
    return interaction.update(businessManagerPayload(
      nextStatus === 'open' ? 'Business Open Approved' : 'Business Close Approved',
      `${business.name} was approved and marked ${nextStatus}.`,
    ));
  }
  if (interaction.customId.startsWith('gv:business:purchase:')) {
    return handleBusinessPurchaseButton(interaction, ctx);
  }
  if (interaction.customId === customId('create') || interaction.customId === customId('manage')
    || interaction.customId === customId('demo') || interaction.customId === customId('demo_confirm')
    || interaction.customId === customId('demo_cancel')) {
    return handleHubButton(interaction, ctx, interaction.customId.slice('gv:business:'.length));
  }
  const customPanelMatch = interaction.customId.match(/^gv:business:custom_panel:(worker|shop):([a-f0-9]{32})$/);
  if (customPanelMatch) {
    const [, kind, businessId] = customPanelMatch;
    const business = getBusiness(ctx.db, businessId, interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    if (kind === 'worker') {
      const access = await businessOrderStaffAccess(interaction, ctx, {
        business_id: business.business_id,
        guild_id: business.guild_id,
        owner_id: business.owner_id,
        employee_role_id: business.employee_role_id,
        purchase_id: 'worker-panel',
      });
      if (!access) return interaction.reply({ content: 'Only approved active employees, configured employee roles, or active management admins can open this worker panel.', ephemeral: true });
    }
    const panelId = kind === 'worker' ? business.worker_panel_id : business.shop_panel_id;
    const customPanels = require('./customPanels');
    const panel = panelId ? customPanels.panelById(ctx.db, panelId, interaction.guildId) : null;
    if (!panel) return interaction.reply({ content: 'This custom actions panel is no longer available.', ephemeral: true });
    return interaction.reply({
      ...customPanels.panelPreviewPayload(ctx.db, panel, {
        variables: {
          member: `<@${interaction.user.id}>`,
          member_id: interaction.user.id,
          member_name: interaction.user.globalName ?? interaction.user.username ?? '',
          server_name: interaction.guild?.name ?? '',
          server_id: interaction.guildId,
        },
      }),
      ephemeral: true,
    });
  }
  const employeeShopMatch = interaction.customId.match(/^gv:business:worker_shop:([a-f0-9]{32}):(\d{17,20})$/);
  if (employeeShopMatch) {
    const [, businessId, guildId] = employeeShopMatch;
    if (!interaction.deferred && !interaction.replied && typeof interaction.deferReply === 'function') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      interaction.deferred = true;
    }
    const business = getBusiness(ctx.db, businessId, guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    const access = await businessOrderStaffAccess(interaction, ctx, {
      business_id: business.business_id,
      guild_id: business.guild_id,
      owner_id: business.owner_id,
      employee_role_id: business.employee_role_id,
      purchase_id: 'worker-shop',
    });
    if (!access) {
      return interaction.deferred
        ? interaction.editReply({ content: 'Only authorized employees or management can manage business shop items.' })
        : interaction.reply({ content: 'Only authorized employees or management can manage business shop items.', ephemeral: true });
    }
    return interaction.deferred
      ? interaction.editReply(employeeShopPayload(ctx.db, business))
      : interaction.reply({ ...employeeShopPayload(ctx.db, business), ephemeral: true });
  }
  const employeeShopBackMatch = interaction.customId.match(/^gv:business:employee_shop:([a-f0-9]{32})$/);
  if (employeeShopBackMatch) {
    const business = getBusiness(ctx.db, employeeShopBackMatch[1], interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    return interaction.update(employeeShopPayload(ctx.db, business));
  }
  const employeeShopCreateMatch = interaction.customId.match(/^gv:business:employee_shop_create:([a-f0-9]{32})$/);
  if (employeeShopCreateMatch) {
    const business = getBusiness(ctx.db, employeeShopCreateMatch[1], interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    const access = await businessOrderStaffAccess(interaction, ctx, {
      business_id: business.business_id,
      guild_id: business.guild_id,
      owner_id: business.owner_id,
      employee_role_id: business.employee_role_id,
      purchase_id: 'worker-shop',
    });
    if (!access) return interaction.reply({ content: 'Only authorized employees or management can create shop items.', ephemeral: true });
    return interaction.showModal(formModal(customId('employee_shop_create_modal', business.business_id), 'Add a Shop Item', [
      { id: 'name', label: 'Item name', required: true, maxLength: 80 },
      { id: 'description', label: 'Description', paragraph: true, maxLength: 500 },
      { id: 'price', label: 'Price (whole number)', required: true, maxLength: 18 },
      { id: 'stock', label: 'Stock (-1 for unlimited)', required: true, maxLength: 8 },
    ]));
  }
  const employeeShopItemMatch = interaction.customId.match(/^gv:business:employee_shop_(edit|toggle|out|delete):([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (employeeShopItemMatch) {
    const [, action, businessId, itemId] = employeeShopItemMatch;
    const business = getBusiness(ctx.db, businessId, interaction.guildId);
    const item = listBusinessShopItems(ctx.db, businessId, { activeOnly: false }).find((entry) => entry.item_id === itemId);
    if (!business || !item) return interaction.reply({ content: 'That shop item is no longer available.', ephemeral: true });
    const access = await businessOrderStaffAccess(interaction, ctx, {
      business_id: business.business_id,
      guild_id: business.guild_id,
      owner_id: business.owner_id,
      employee_role_id: business.employee_role_id,
      purchase_id: 'worker-shop',
    });
    if (!access) return interaction.reply({ content: 'Only authorized employees or management can manage business shop items.', ephemeral: true });
    if (action === 'edit') {
      return interaction.showModal(formModal(customId('employee_shop_modal', businessId, itemId), 'Edit Shop Item', [
        { id: 'name', label: 'Item name', value: item.name, required: true, maxLength: 80 },
        { id: 'description', label: 'Description', value: item.description, paragraph: true, maxLength: 500 },
        { id: 'price', label: 'Price (whole number)', value: item.price, required: true, maxLength: 18 },
        { id: 'stock', label: item.stock === 0 ? 'OUT OF STOCK • Stock (-1 unlimited)' : 'Stock (-1 for unlimited)', value: item.stock, required: true, maxLength: 8 },
      ]));
    }
    if (action === 'toggle') {
      const result = setBusinessShopItemActiveByAuthorizedActor(ctx.db, {
        businessId, actorId: interaction.user.id, itemId, active: !item.active,
      });
      if (!result.ok) return interaction.reply({ content: result.error, ephemeral: true });
      const refreshed = listBusinessShopItems(ctx.db, businessId, { activeOnly: false }).find((entry) => entry.item_id === itemId);
      await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      return interaction.update(employeeShopItemPayload(ctx.db, business, refreshed,
        business.owner_id === interaction.user.id || require('./staffCenter').isManagement(interaction.member, interaction.guild, ctx.db),
        `Confirmed: item ${item.active ? 'closed' : 'opened'} successfully.`));
    }
    if (action === 'out') {
      const result = updateBusinessShopItemByAuthorizedActor(ctx.db, {
        businessId, actorId: interaction.user.id, itemId,
        name: item.name, description: item.description, price: item.price, stock: 0,
      });
      if (!result.ok) return interaction.reply({ content: result.error, ephemeral: true });
      await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      const refreshed = listBusinessShopItems(ctx.db, businessId, { activeOnly: false }).find((entry) => entry.item_id === itemId);
      return interaction.update(employeeShopItemPayload(ctx.db, business, refreshed,
        business.owner_id === interaction.user.id || require('./staffCenter').isManagement(interaction.member, interaction.guild, ctx.db),
        'Confirmed: item marked OUT OF STOCK.'));
    }
    if (action === 'delete') {
      const result = removeBusinessShopItemByAuthorizedActor(ctx.db, {
        businessId, actorId: interaction.user.id, itemId,
      });
      if (!result.ok) return interaction.reply({ content: result.error, ephemeral: true });
      await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      return interaction.update(employeeShopPayload(ctx.db, business, 'Confirmed: shop item deleted successfully.'));
    }
  }
  const workerStatusMatch = interaction.customId.match(/^gv:business:worker_(open|close)_request:([a-f0-9]{32}):(\d{17,20})$/);
  if (workerStatusMatch) {
    const [, requestedAction, businessId, guildId] = workerStatusMatch;
    const requestType = requestedAction;
    const business = getBusiness(ctx.db, businessId, guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    if ((requestType === 'open' && business.status === 'open') || (requestType === 'close' && business.status === 'closed')) {
      return interaction.reply({ content: `This business is already ${business.status}.`, ephemeral: true });
    }
    const access = await businessOrderStaffAccess(interaction, ctx, {
      business_id: business.business_id,
      guild_id: business.guild_id,
      owner_id: business.owner_id,
      employee_role_id: business.employee_role_id,
      purchase_id: 'worker-open',
    });
    if (!access) return interaction.reply({ content: `Only authorized employees or management can request ${requestType === 'open' ? 'opening' : 'closing'} this business.`, ephemeral: true });
    const reviewChannelId = getConfigValue(ctx.db, 'BUSINESS_OPEN_REVIEW_CHANNEL_ID');
    if (!reviewChannelId) return interaction.reply({ content: 'No Business Open review channel is configured.', ephemeral: true });
    const session = findActiveRpSession(ctx.db);
    const sessionName = session?.name ?? session?.session_name ?? 'the current RP session';
    const requestId = randomUUID().replaceAll('-', '');
    const reviewChannel = await interaction.client.channels.fetch(reviewChannelId).catch(() => null);
    if (!reviewChannel?.isTextBased()) return interaction.reply({ content: 'The configured Business Open review channel is unavailable.', ephemeral: true });
    const reviewPayload = requestType === 'open'
      ? businessOpenPayload(ctx.db, business, sessionName)
      : businessManagerPayload(
        `🔴 ${business.name} • Close Request`,
        `**Requester:** <@${interaction.user.id}>\n**Requested status:** Closed\n**Session:** ${sessionName}\n\n-# 🔴 Status: Closed`,
      );
    const reviewContainer = reviewPayload.components[0];
    reviewContainer.addActionRowComponents(new ActionRowBuilder().addComponents(
      makeButton(requestType === 'open' ? 'Approve Open' : 'Approve Close', `gv:business:open_review:approve:${requestId}`, ButtonStyle.Success, '✅'),
      makeButton('Disapprove', `gv:business:open_review:deny:${requestId}`, ButtonStyle.Danger, '❌'),
    ));
    const reviewMessage = await reviewChannel.send(reviewPayload);
    ctx.db.prepare(`
      INSERT INTO business_open_requests
      (request_id, business_id, guild_id, requester_id, session_name, request_type, review_channel_id, review_message_id, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(requestId, businessId, guildId, interaction.user.id, sessionName, requestType, reviewChannelId, reviewMessage.id, new Date().toISOString());
    return interaction.reply({ content: `${requestType === 'open' ? 'Opening' : 'Closing'} request sent for staff review${reviewMessage.url ? `: ${reviewMessage.url}` : '.'}`, ephemeral: true });
  }
  const workerPanelMatch = interaction.customId.match(/^gv:business:worker_panel:([a-f0-9]{32}):(\d{17,20})$/);
  if (workerPanelMatch) return openBusinessWorkerPanel(interaction, ctx, ...workerPanelMatch.slice(1));
  const workerOrdersMatch = interaction.customId.match(/^gv:business:worker_orders:([a-f0-9]{32}):(\d{17,20})$/);
  if (workerOrdersMatch) return openBusinessWorkerOrders(interaction, ctx, ...workerOrdersMatch.slice(1));
  const shopItemMatch = interaction.customId.match(/^gv:business:si:(e|d|t):([a-f0-9]{32}):([a-f0-9]{12}):([a-f0-9]{32})$/);
  if (shopItemMatch) {
    const action = { e: 'edit_item', d: 'delete_item', t: 'toggle_item' }[shopItemMatch[1]];
    return handleOwnerButton(interaction, ctx, shopItemMatch[2], shopItemMatch[3], `${action}_${shopItemMatch[4]}`);
  }
  const manageMatch = interaction.customId.match(/^gv:business:manage:([a-f0-9]{32}):([a-f0-9]{12}):([a-z0-9_]+)$/);
  if (manageMatch) return handleOwnerButton(interaction, ctx, ...manageMatch.slice(1));
  const actionMatch = interaction.customId.match(/^gv:business:action:([a-f0-9]{32}):(\d+):(\d)$/);
  if (actionMatch) {
    const business = getBusiness(ctx.db, actionMatch[1], interaction.guildId);
    if (!business || Number(actionMatch[2]) !== business.revision) {
      return interaction.reply({
        content: 'This business panel is out of date. Open the latest listing from the Business Hub or republish it from the owner dashboard.',
        ephemeral: true,
      });
    }
    const action = ctx.db.prepare(`
      SELECT action_type, action_value FROM business_panel_actions WHERE business_id = ? AND position = ?
    `).get(actionMatch[1], Number(actionMatch[3]));
    if (!action) return interaction.reply({ content: 'This business action is no longer available.', ephemeral: true });
    if (action.action_type === 'link') return interaction.reply({ content: 'Open the business link using the link button above.', ephemeral: true });
    return handlePublicAction(interaction, ctx, actionMatch[1], action.action_type, actionMatch[2]);
  }
  const viewMatch = interaction.customId.match(/^gv:business:view:([a-f0-9]{32}):(\d+)$/);
  if (viewMatch) return handlePublicAction(interaction, ctx, viewMatch[1], 'view', viewMatch[2]);
  const directActionMatch = interaction.customId.match(/^gv:business:do:([a-f0-9]{32}):(apply|worker|shop|contact|rate):(\d+)$/);
  if (directActionMatch) return handlePublicAction(interaction, ctx, directActionMatch[1], directActionMatch[2], directActionMatch[3]);
  const rateMatch = interaction.customId.match(/^gv:business:rate:([a-f0-9]{32}):(\d+)$/);
  if (rateMatch) return handlePublicAction(interaction, ctx, rateMatch[1], 'rate', rateMatch[2]);
  if (/^gv:business:(?:action|view|rate|do):/.test(interaction.customId)) {
    return interaction.reply({
      content: 'This business panel is out of date. Open the latest listing from the Business Hub or republish it from the owner dashboard.',
      ephemeral: true,
    });
  }
  return interaction.reply({ content: 'This business action is not available.', ephemeral: true });
}

async function handleOwnerButton(interaction, ctx, businessId, sessionId, action) {
  const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
  if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
  const business = session.business;
  if (action === 'close') {
    await interaction.deferUpdate();
    return interaction.editReply(businessManagerPayload(
      'Owner Dashboard Closed',
      'The business is available for another editor.',
    ));
  }
  if (action === 'back') {
    return interaction.update(dashboardPayload(ctx.db, business, sessionId));
  }
  if (action === 'contact_staff') {
    return require('./customPanels').openSupportTicket(interaction, ctx);
  }
  const shopItemAction = action.match(/^(edit_item|delete_item|toggle_item)_([a-f0-9]{32})$/);
  if (shopItemAction) {
    const item = listBusinessShopItems(ctx.db, businessId, { activeOnly: false })
      .find((entry) => entry.item_id === shopItemAction[2]);
    if (!item) return interaction.reply({ content: 'That shop item is no longer available.', ephemeral: true });
    if (shopItemAction[1] === 'edit_item') {
      return interaction.showModal(formModal(
        `gv:business:me:${businessId}:${sessionId}:${item.item_id}`,
        'Edit Shop Item',
        [
          { id: 'name', label: 'Item name', value: item.name, required: true, maxLength: 80 },
          { id: 'description', label: 'Description', value: item.description, paragraph: true, maxLength: 500 },
          { id: 'price', label: 'Price (whole number)', value: item.price, required: true, maxLength: 18 },
          { id: 'stock', label: 'Stock (-1 for unlimited)', value: item.stock, required: true, maxLength: 8 },
        ],
      ));
    }
    if (shopItemAction[1] === 'delete_item') {
      const result = removeBusinessShopItem(ctx.db, {
        businessId, ownerId: interaction.user.id, itemId: item.item_id,
      });
      await interaction.deferUpdate();
      const listing = result.ok
        ? await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId)
        : null;
      const notice = result.ok
        ? `Shop item deleted.${listing.ok ? ' Public listing refreshed.' : ` Listing update failed: ${listing.error}`}`
        : result.error;
      return interaction.editReply(ownerShopPayload(ctx.db, business, sessionId, notice));
    }
    const result = setBusinessShopItemActive(ctx.db, {
      businessId, ownerId: interaction.user.id, itemId: item.item_id, active: !item.active,
    });
    await interaction.deferUpdate();
    const listing = result.ok
      ? await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId)
      : null;
    const notice = result.ok
      ? `Shop item ${item.active ? 'closed' : 'opened'}.${listing.ok ? ' Public listing refreshed.' : ` Listing update failed: ${listing.error}`}`
      : result.error;
    return interaction.editReply(ownerShopPayload(ctx.db, business, sessionId, notice));
  }
  if (['edit_profile', 'edit_images', 'employee_panel', 'fund', 'create_job', 'create_item', 'application_questions'].includes(action)) {
    return interaction.showModal(ownerModal(action, business, sessionId, ctx.db));
  }
  if (action === 'bankruptcy') return interaction.showModal(ownerModal(action, business, sessionId, ctx.db));
  if (action === 'jobs') return interaction.reply({ ...jobsPayload(ctx.db, business, sessionId), ephemeral: true });
  if (action === 'applications') return interaction.reply({ ...applicationListPayload(ctx.db, business, sessionId), ephemeral: true });
  if (action === 'employees') return interaction.reply({ ...employeeListPayload(ctx.db, business, sessionId), ephemeral: true });
  if (action === 'owner_pending_orders') {
    return openBusinessWorkerOrders(interaction, ctx, businessId, interaction.guildId);
  }
  if (action === 'pay_all') {
    const employees = ctx.db.prepare(`
      SELECT e.user_id, j.salary FROM business_employees e JOIN business_jobs j ON j.job_id = e.job_id
      WHERE e.business_id = ? AND e.status = 'active' AND j.salary > 0
    `).all(businessId);
    const total = employees.reduce((sum, employee) => sum + employee.salary, 0);
    if (!employees.length) return interaction.reply({ content: 'There are no active employees with salaries to pay.', ephemeral: true });
    return interaction.reply({
      ...businessManagerPayload(
        `${business.name} • Pay All Employees`,
        `Pay ${employees.length} employee${employees.length === 1 ? '' : 's'} a combined **${total.toLocaleString('en-US')}**? Funds come from the owner wallet first, then bank.`,
        [new ActionRowBuilder().addComponents(
          makeButton('Confirm Pay All', customId('pay_all_confirm', businessId, sessionId, randomBytes(8).toString('base64url')), ButtonStyle.Success, '💵'),
          makeButton('Cancel', customId('manage', businessId, sessionId, 'back'), ButtonStyle.Secondary),
        )],
      ),
      ephemeral: true,
    });
  }
  if (action === 'shop') return interaction.reply({ ...ownerShopPayload(ctx.db, business, sessionId), ephemeral: true });
  if (action === 'custom_actions') {
    return interaction.reply({ ...customActionsPayload(ctx.db, business, sessionId), ephemeral: true });
  }
  if (action === 'transfer_owner') {
    return interaction.reply({
      ...businessManagerPayload(
        `${business.name} • Transfer Ownership`,
        'Choose the member who should become the new business owner.',
        [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder()
          .setCustomId(customId('transfer_owner', business.business_id, sessionId))
          .setPlaceholder('Select new owner')
          .setMinValues(1)
          .setMaxValues(1))],
      ),
      ephemeral: true,
    });
  }
  if (action === 'rating_style') {
    const currentStyle = business.rating_style ?? 'default';
    return interaction.reply({
      ...businessManagerPayload(
        `${business.name} • Rating Style`,
        'Choose five numbered star buttons or the saved dropdown. Default follows the Business Listing setting in Panel Editor.',
        [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
          .setCustomId(customId('rating_style', business.business_id, sessionId))
          .setPlaceholder(`Current: ${currentStyle === 'default' ? 'Panel Editor default' : currentStyle}`)
          .addOptions([
            { label: 'Panel Editor default', value: 'default', default: currentStyle === 'default' },
            { label: 'Five star buttons', value: 'buttons', default: currentStyle === 'buttons' },
            { label: 'Dropdown', value: 'dropdown', default: currentStyle === 'dropdown' },
          ]))],
      ),
      ephemeral: true,
    });
  }
  await interaction.deferUpdate();
  let notice = '';
  if (action === 'toggle_status') {
    const nextStatus = business.status === 'open' ? 'closed' : 'open';
    const result = setBusinessStatus(ctx.db, {
      businessId, guildId: interaction.guildId, ownerId: interaction.user.id, status: nextStatus,
    });
    if (result.ok) {
      const publish = await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      const openPanels = await tryRefreshBusinessOpenAnnouncements(interaction.client, ctx.db, businessId, interaction.guildId);
      const alert = nextStatus === 'open'
        ? await tryPublishOpenAlert(interaction.client, ctx.db, result.business, interaction.guildId)
        : null;
      notice = `Business is now ${nextStatus}.${publish.ok ? ' Its public listing was refreshed.' : ` Listing update failed: ${publish.error}`}`;
      if (openPanels.ok && openPanels.refreshed) notice += ` ${openPanels.refreshed} open/closed panel${openPanels.refreshed === 1 ? '' : 's'} refreshed.`;
      else if (!openPanels.ok) notice += ` Open/closed panel update failed: ${openPanels.error}`;
      if (alert) notice += alert.ok
        ? ' The open announcement was posted to the configured channel.'
        : ` Open announcement failed: ${alert.error}`;
    } else notice = result.error;
  } else if (action === 'open_in_session') {
    const status = setBusinessStatus(ctx.db, {
      businessId, guildId: interaction.guildId, ownerId: interaction.user.id, status: 'open',
    });
    if (!status.ok) notice = status.error;
    else {
      const listing = await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      const result = await tryPublishOpenAlert(interaction.client, ctx.db, status.business, interaction.guildId);
      notice = result.ok
        ? `Business marked open and announced to the configured channel.${listing.ok ? ' Public listing refreshed.' : ` Listing update failed: ${listing.error}`}`
        : `Business marked open, but the open announcement failed: ${result.error}`;
    }
  } else if (action === 'notify_soon') {
    const employees = ctx.db.prepare(`
      SELECT user_id FROM business_employees WHERE business_id = ? AND status = 'active'
    `).all(businessId);
    if (!employees.length) notice = 'There are no active employees to notify yet.';
    else {
      const results = await Promise.allSettled(employees.map(async ({ user_id: userId }) => {
        const user = await interaction.client.users.fetch(userId);
        return user.send(`**${business.name}** is opening soon. Your owner will share more details in the server.`);
      }));
      const sent = results.filter((result) => result.status === 'fulfilled').length;
      for (const result of results.filter((item) => item.status === 'rejected')) {
        console.error('Business employee notification failed:', result.reason);
      }
      notice = `Opening-soon notice sent to ${sent} of ${employees.length} employees. ${employees.length - sent ? 'Some employees may have DMs disabled.' : ''}`;
    }
  } else if (action === 'publish') {
    const result = await publishBusinessPanel(interaction.client, ctx.db, businessId, interaction.guildId);
    notice = result.ok
      ? `Confirmed: business listing ${result.updated ? 'updated in the configured forum' : 'published to the configured forum'} successfully.`
      : `Listing publish/update failed: ${result.error}`;
  } else {
    notice = 'This business action is not available.';
  }
  return sendOwnerDashboard(interaction, ctx.db, businessId, sessionId, notice);
}

async function handleBusinessSelect(interaction, ctx) {
  const employeeShopMatch = interaction.customId.match(/^gv:business:employee_shop_select:([a-f0-9]{32})$/);
  if (employeeShopMatch) {
    if (!interaction.deferred && !interaction.replied && typeof interaction.deferUpdate === 'function') {
      await interaction.deferUpdate();
      interaction.deferred = true;
    }
    const business = getBusiness(ctx.db, employeeShopMatch[1], interaction.guildId);
    const item = listBusinessShopItems(ctx.db, employeeShopMatch[1], { activeOnly: false })
      .find((entry) => entry.item_id === interaction.values[0]);
    if (!business || !item) {
      const content = 'That shop item is no longer available.';
      return interaction.deferred ? interaction.editReply({ content }) : interaction.reply({ content, ephemeral: true });
    }
    const activeEmployee = ctx.db.prepare(`
      SELECT 1 FROM business_employees
      WHERE business_id = ? AND user_id = ? AND status = 'active'
    `).get(employeeShopMatch[1], interaction.user.id);
    const roleIds = interaction.member?.roles?.cache ? [...interaction.member.roles.cache.keys()] : [];
    const access = business.owner_id === interaction.user.id
      || Boolean(activeEmployee)
      || (business.employee_role_id && roleIds.includes(business.employee_role_id))
      || require('./staffCenter').isManagement(interaction.member, interaction.guild, ctx.db);
    if (!access) {
      const content = 'Only authorized employees or management can manage business shop items.';
      return interaction.deferred ? interaction.editReply({ content }) : interaction.reply({ content, ephemeral: true });
    }
    const canDelete = business.owner_id === interaction.user.id
      || require('./staffCenter').isManagement(interaction.member, interaction.guild, ctx.db);
    return interaction.deferred
      ? interaction.editReply(employeeShopItemPayload(ctx.db, business, item, canDelete))
      : interaction.update(employeeShopItemPayload(ctx.db, business, item, canDelete));
  }
  const transferMatch = interaction.customId.match(/^gv:business:transfer_owner:([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (transferMatch) {
    const [, businessId, sessionId] = transferMatch;
    const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const result = transferBusinessOwner(ctx.db, {
      businessId,
      guildId: interaction.guildId,
      newOwnerId: interaction.values[0],
      currentOwnerId: interaction.user.id,
    });
    if (!result.ok) return interaction.reply({ content: result.error, ephemeral: true });
    return interaction.update(businessManagerPayload(
      'Ownership Transferred',
      `Ownership of **${session.business.name}** was transferred to <@${interaction.values[0]}>.`,
    ));
  }
  const customActionsMatch = interaction.customId.match(/^gv:business:custom_actions_(worker|shop):([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (customActionsMatch) {
    const [, kind, businessId, sessionId] = customActionsMatch;
    const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const panelId = interaction.values[0] === '__none__' ? null : interaction.values[0];
    if (panelId) {
      const panel = ctx.db.prepare(`
        SELECT panel_id FROM custom_panels
        WHERE panel_id = ? AND guild_id = ? AND archived_at IS NULL
      `).get(panelId, interaction.guildId);
      if (!panel) return interaction.reply({ content: 'That custom panel is no longer available.', ephemeral: true });
    }
    const column = kind === 'worker' ? 'worker_panel_id' : 'shop_panel_id';
    ctx.db.prepare(`UPDATE businesses SET ${column} = ?, updated_at = ? WHERE business_id = ?`)
      .run(panelId, new Date().toISOString(), businessId);
    const refreshed = getBusiness(ctx.db, businessId, interaction.guildId);
    return interaction.update(customActionsPayload(ctx.db, refreshed, sessionId));
  }
  const workerOrderMatch = interaction.customId.match(/^gv:business:worker_orders_select:([a-f0-9]{32}):(\d{17,20})$/);
  if (workerOrderMatch) {
    if (!interaction.deferred && !interaction.replied && typeof interaction.deferUpdate === 'function') {
      await interaction.deferUpdate();
      interaction.deferred = true;
    }
    const [, businessId, guildId] = workerOrderMatch;
    const business = getBusiness(ctx.db, businessId, guildId);
    const purchase = getBusinessShopPurchase(ctx.db, interaction.values[0]);
    if (!business || !purchase || purchase.business_id !== businessId || purchase.deleted_at || purchase.fulfilled_at) {
      const payload = businessRatingNoticePayload('Pending Orders', 'That order is no longer pending.');
      return interaction.deferred && interaction.editReply ? interaction.editReply(payload) : interaction.update(payload);
    }
    if (!await businessOrderStaffAccess(interaction, ctx, purchase)) {
      const payload = businessRatingNoticePayload('Pending Orders', 'Only the owner, active workers, configured employee roles, or management admins can manage this order.');
      return interaction.deferred && interaction.editReply
        ? interaction.editReply(payload)
        : interaction.reply({ ...payload, flags: payload.flags | MessageFlags.Ephemeral });
    }
    const payload = businessOrderPayload(ctx.db, purchase);
    return interaction.deferred && interaction.editReply
      ? interaction.editReply(payload)
      : interaction.update(payload);
  }
  const ratingStyleMatch = interaction.customId.match(/^gv:business:rating_style:([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (ratingStyleMatch) {
    const [, businessId, sessionId] = ratingStyleMatch;
    const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const result = setBusinessRatingStyle(ctx.db, {
      businessId, ownerId: interaction.user.id, style: interaction.values[0],
    });
    if (!result.ok) return interaction.update(businessManagerPayload('Business Rating Style', result.error));
    const styleName = result.style === 'default'
      ? 'the Panel Editor default'
      : result.style === 'buttons' ? 'five star buttons' : 'the dropdown';
    const notice = `Rating input saved as ${styleName}. It applies the next time someone opens the rating panel.`;
    const refreshedBusiness = getBusiness(ctx.db, businessId, interaction.guildId);
    return interaction.update(dashboardPayload(ctx.db, refreshedBusiness, sessionId, notice));
  }
  const purchaseRateMatch = interaction.customId.match(/^gv:business:purchase:rate_select:([a-f0-9]{32})$/);
  if (purchaseRateMatch) {
    const purchase = getBusinessShopPurchase(ctx.db, purchaseRateMatch[1]);
    if (!purchase) return interaction.reply({ content: 'That business purchase is no longer available.', ephemeral: true });
    const result = rateBusiness(ctx.db, {
      businessId: purchase.business_id,
      guildId: purchase.guild_id,
      userId: interaction.user.id,
      rating: Number(interaction.values[0]),
    });
    if (!result.ok) return interaction.update(businessRatingNoticePayload('Business Rating', result.error));
    await interaction.deferUpdate();
    const listing = await tryRefreshBusinessListing(
      interaction.client, ctx.db, purchase.business_id, purchase.guild_id,
    );
    const announcement = await refreshBusinessPurchaseAnnouncement(
      interaction.client, ctx.db, purchase.purchase_id,
    );
    const notice = [
      `Thanks for rating ${safeText(purchase.business_name, 80)}. Its rating is now ${result.counts.ratingPercent}%.`,
      listing.ok ? 'The public listing was refreshed.' : `Listing update failed: ${listing.error}`,
      announcement.ok ? 'The purchase post was refreshed.' : '',
    ].filter(Boolean).join(' ');
    return interaction.editReply(businessPurchaseReceiptPayload(ctx.db, purchase, notice));
  }
  if (interaction.customId === customId('choose_owner') || interaction.customId === customId('choose_demo')) {
    const business = getBusiness(ctx.db, interaction.values[0], interaction.guildId);
    if (!business || business.owner_id !== interaction.user.id) return interaction.reply({ content: 'That business is unavailable.', ephemeral: true });
    return openOwnerDashboard(interaction, ctx.db, business);
  }
  const shopManageMatch = interaction.customId.match(/^gv:business:shop_manage:([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (shopManageMatch) {
    const session = ownedBusinessSession(ctx.db, interaction, shopManageMatch[1], shopManageMatch[2]);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const item = listBusinessShopItems(ctx.db, shopManageMatch[1], { activeOnly: false })
      .find((entry) => entry.item_id === interaction.values[0]);
    if (!item) return interaction.reply({ content: 'That shop item is no longer available.', ephemeral: true });
    return interaction.update(ownerShopItemPayload(session.business, item, shopManageMatch[2]));
  }
  const applyMatch = interaction.customId.match(/^gv:business:apply_job:([a-f0-9]{32})$/);
  if (applyMatch) {
    const jobId = interaction.values[0];
    const business = getBusiness(ctx.db, applyMatch[1], interaction.guildId);
    const job = listBusinessJobs(ctx.db, applyMatch[1], { activeOnly: true }).find((item) => item.job_id === jobId);
    if (!business || !job) return interaction.reply({ content: 'That job is no longer accepting applications.', ephemeral: true });
    if (job.role_id) {
      const roleIds = interaction.member?.roles?.cache
        ? [...interaction.member.roles.cache.keys()]
        : Array.isArray(interaction.member?.roles) ? interaction.member.roles : [];
      if (!roleIds.includes(job.role_id)) {
        return interaction.reply({ content: `This position requires <@&${job.role_id}>. Ask the server staff/admin team if you believe this role is missing.`, ephemeral: true });
      }
    }
    let questions = [];
    try { questions = JSON.parse(job.application_questions || '[]'); } catch { questions = []; }
    questions = questions.filter((question) => typeof question === 'string' && question.trim()).slice(0, 4);
    const inputs = questions.length
      ? questions.map((question, index) => ({
        id: `answer_${index}`,
        label: question.trim().slice(0, 45),
        paragraph: true,
        required: true,
        maxLength: 1000,
      }))
      : [{ id: 'message', label: 'Why are you a good fit? (optional)', paragraph: true, required: false, maxLength: 2000 }];
    return interaction.showModal(formModal(customId('modal', 'apply', business.business_id, job.job_id), `Apply: ${job.title}`, inputs));
  }
  const rateMatch = interaction.customId.match(/^gv:business:rate_select:([a-f0-9]{32})$/);
  if (rateMatch) {
    const result = rateBusiness(ctx.db, {
      businessId: rateMatch[1], guildId: interaction.guildId,
      userId: interaction.user.id, rating: Number(interaction.values[0]),
    });
    await interaction.deferUpdate();
    const listing = result.ok
      ? await tryRefreshBusinessPanels(interaction.client, ctx.db, rateMatch[1], interaction.guildId)
      : null;
    const listingResult = listing?.listing;
    const openResult = listing?.open;
    return interaction.editReply(businessRatingNoticePayload(
      'Business Rating',
      result.ok
        ? `Thanks for rating this business. Its rating is now ${result.counts.ratingPercent}%.${listingResult?.ok ? ' The public listing was refreshed.' : ` Listing update failed: ${listingResult?.error ?? 'unknown error'}`}${openResult?.ok ? ` Open announcements refreshed (${openResult.refreshed}).` : ` Open announcement refresh failed: ${openResult?.error ?? 'unknown error'}`}`
        : result.error,
    ));
  }
  const reviewMatch = interaction.customId.match(/^gv:business:review_app:([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (reviewMatch) {
    const session = ownedBusinessSession(ctx.db, interaction, reviewMatch[1], reviewMatch[2]);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const application = ctx.db.prepare(`
      SELECT a.*, j.title AS job_title FROM business_applications a
      JOIN business_jobs j ON j.job_id = a.job_id
      WHERE a.application_id = ? AND a.business_id = ? AND a.status = 'pending'
    `).get(interaction.values[0], reviewMatch[1]);
    if (!application) return interaction.reply({ content: 'This application has already been reviewed.', ephemeral: true });
    return interaction.update(businessManagerPayload(
      `Application for ${application.job_title}`,
      `**Applicant:** <@${application.applicant_id}>\n**Submitted:** <t:${Math.floor(Date.parse(application.created_at) / 1000)}:R>\n\n${safeText(application.message || 'No application notes.', 1800)}`,
      [
        new ActionRowBuilder().addComponents(
          makeButton('Accept Application', customId('dec', reviewMatch[1], reviewMatch[2], application.application_id, '1'), ButtonStyle.Success),
          makeButton('Reject Application', customId('dec', reviewMatch[1], reviewMatch[2], application.application_id, '0'), ButtonStyle.Danger),
        ),
      ],
    ));
  }
  const employeeMatch = interaction.customId.match(/^gv:business:pay_employee:([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (employeeMatch) {
    const session = ownedBusinessSession(ctx.db, interaction, employeeMatch[1], employeeMatch[2]);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const employeeId = interaction.values[0];
    const employee = ctx.db.prepare(`
      SELECT j.title, j.salary FROM business_employees e JOIN business_jobs j ON j.job_id = e.job_id
      WHERE e.business_id = ? AND e.user_id = ? AND e.status = 'active'
    `).get(employeeMatch[1], employeeId);
    if (!employee) return interaction.reply({ content: 'That employee is no longer active.', ephemeral: true });
    const confirmationId = randomBytes(8).toString('base64url');
    return interaction.update(businessManagerPayload(
      'Confirm Salary Payment',
      `Pay <@${employeeId}> **${employee.salary.toLocaleString('en-US')}** for **${employee.title}**? This comes from your wallet first, then your bank for any shortfall. Your combined wallet and bank balance must cover the full paycheck.`,
      [
        new ActionRowBuilder().addComponents(
          makeButton('Confirm Salary Payment', customId('pay_confirm', employeeMatch[1], employeeMatch[2], employeeId, confirmationId), ButtonStyle.Success),
          makeButton('Cancel', customId('manage', employeeMatch[1], employeeMatch[2], 'back'), ButtonStyle.Secondary),
        ),
      ],
    ));
  }
  const jobMatch = interaction.customId.match(/^gv:business:job_toggle:([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (jobMatch) {
    const session = ownedBusinessSession(ctx.db, interaction, jobMatch[1], jobMatch[2]);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const [jobId, active] = interaction.values[0].split(':');
    const result = setBusinessJobActive(ctx.db, {
      businessId: jobMatch[1], ownerId: interaction.user.id, jobId, active: active === '1',
    });
    await interaction.deferUpdate();
    const listing = result.ok
      ? await tryRefreshBusinessListing(interaction.client, ctx.db, jobMatch[1], interaction.guildId)
      : null;
    return interaction.editReply(businessManagerPayload(
      'Job Status',
      result.ok
        ? `Job ${active === '1' ? 'opened' : 'closed'}.${listing.ok ? ' Public listing refreshed.' : ` Listing update failed: ${listing.error}`}`
        : result.error,
    ));
  }
  const shopToggleMatch = interaction.customId.match(/^gv:business:shop_toggle:([a-f0-9]{32}):([a-f0-9]{12})$/);
  if (shopToggleMatch) {
    const session = ownedBusinessSession(ctx.db, interaction, shopToggleMatch[1], shopToggleMatch[2]);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const [itemId, active] = interaction.values[0].split(':');
    const result = setBusinessShopItemActive(ctx.db, {
      businessId: shopToggleMatch[1], ownerId: interaction.user.id, itemId, active: active === '1',
    });
    await interaction.deferUpdate();
    const listing = result.ok
      ? await tryRefreshBusinessListing(interaction.client, ctx.db, shopToggleMatch[1], interaction.guildId)
      : null;
    return interaction.editReply(ownerShopPayload(ctx.db, session.business, shopToggleMatch[2],
      result.ok
        ? `Shop item ${active === '1' ? 'opened' : 'closed'}.${listing.ok ? ' Public listing refreshed.' : ` Listing update failed: ${listing.error}`}`
        : result.error));
  }
  const shopMatch = interaction.customId.match(/^gv:business:shop_select:([a-f0-9]{32})$/);
  if (shopMatch) {
    const item = listBusinessShopItems(ctx.db, shopMatch[1]).find((entry) => entry.item_id === interaction.values[0]);
    const business = getBusiness(ctx.db, shopMatch[1], interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available in this server.', ephemeral: true });
    if (!item) return interaction.reply({ content: 'That item is inactive, out of stock, or no longer in this shop.', ephemeral: true });
    if (business.status !== 'open') return interaction.reply({ content: 'This business shop is closed. The owner must open the business before purchases can be made.', ephemeral: true });
    return interaction.update(shopConfirmPayload(business, item));
  }
  return interaction.reply({ content: 'This business selection is no longer available.', ephemeral: true });
}

async function handleBusinessModal(interaction, ctx) {
  const employeeCreateMatch = interaction.customId.match(/^gv:business:employee_shop_create_modal:([a-f0-9]{32})$/);
  if (employeeCreateMatch) {
    const [, businessId] = employeeCreateMatch;
    const business = getBusiness(ctx.db, businessId, interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    const access = await businessOrderStaffAccess(interaction, ctx, {
      business_id: business.business_id,
      guild_id: business.guild_id,
      owner_id: business.owner_id,
      employee_role_id: business.employee_role_id,
      purchase_id: 'worker-shop',
    });
    if (!access) return interaction.reply({ content: 'Only authorized employees or management can create shop items.', ephemeral: true });
    const price = parsePositiveInteger(interaction.fields.getTextInputValue('price'));
    const stockText = interaction.fields.getTextInputValue('stock').trim();
    const stock = stockText === '-1' ? -1 : parsePositiveInteger(stockText);
    const result = price === null || stock === null
      ? { ok: false, error: 'Price and stock must be whole numbers. Use -1 for unlimited stock.' }
      : createBusinessShopItemByAuthorizedActor(ctx.db, {
        businessId, actorId: interaction.user.id,
        name: interaction.fields.getTextInputValue('name'),
        description: interaction.fields.getTextInputValue('description'), price, stock,
      });
    if (result.ok) await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
    return interaction.reply({
      ...employeeShopPayload(ctx.db, business, result.ok ? 'Shop item created.' : result.error),
      ephemeral: true,
    });
  }
  const employeeShopModalMatch = interaction.customId.match(/^gv:business:employee_shop_modal:([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (employeeShopModalMatch) {
    const [, businessId, itemId] = employeeShopModalMatch;
    const business = getBusiness(ctx.db, businessId, interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    const access = await businessOrderStaffAccess(interaction, ctx, {
      business_id: business.business_id,
      guild_id: business.guild_id,
      owner_id: business.owner_id,
      employee_role_id: business.employee_role_id,
      purchase_id: 'worker-shop',
    });
    if (!access) return interaction.reply({ content: 'Only authorized employees or management can manage business shop items.', ephemeral: true });
    const price = parsePositiveInteger(interaction.fields.getTextInputValue('price'));
    const stockText = interaction.fields.getTextInputValue('stock').trim();
    const stock = stockText === '-1' ? -1 : parsePositiveInteger(stockText);
    const result = price === null || stock === null
      ? { ok: false, error: 'Price and stock must be whole numbers. Use -1 for unlimited stock.' }
      : updateBusinessShopItemByAuthorizedActor(ctx.db, {
        businessId, actorId: interaction.user.id, itemId,
        name: interaction.fields.getTextInputValue('name'),
        description: interaction.fields.getTextInputValue('description'), price, stock,
      });
    if (result.ok) await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
    const item = listBusinessShopItems(ctx.db, businessId, { activeOnly: false }).find((entry) => entry.item_id === itemId);
    if (!item) return interaction.reply({ content: result.error || 'That shop item is no longer available.', ephemeral: true });
    const canDelete = business.owner_id === interaction.user.id
      || require('./staffCenter').isManagement(interaction.member, interaction.guild, ctx.db);
    const notice = result.ok
      ? `Confirmed: ${item.stock === 0 ? 'item updated and marked OUT OF STOCK' : 'shop item changes saved'} successfully.`
      : `Change failed: ${result.error}`;
    return interaction.reply({ ...employeeShopItemPayload(ctx.db, business, item, canDelete, notice), ephemeral: true });
  }
  const shopItemEditMatch = interaction.customId.match(/^gv:business:me:([a-f0-9]{32}):([a-f0-9]{12}):([a-f0-9]{32})$/);
  if (shopItemEditMatch) {
    const [, businessId, sessionId, itemId] = shopItemEditMatch;
    const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const item = listBusinessShopItems(ctx.db, businessId, { activeOnly: false })
      .find((entry) => entry.item_id === itemId);
    if (!item) return interaction.reply({ content: 'That shop item is no longer available.', ephemeral: true });
    const price = parsePositiveInteger(interaction.fields.getTextInputValue('price'));
    const stockText = interaction.fields.getTextInputValue('stock').trim();
    const stock = stockText === '-1' ? -1 : parsePositiveInteger(stockText);
    const result = price === null || stock === null
      ? { ok: false, error: 'Price and stock must be whole numbers. Use -1 for unlimited stock.' }
      : updateBusinessShopItem(ctx.db, {
        businessId, ownerId: interaction.user.id, itemId,
        name: interaction.fields.getTextInputValue('name'),
        description: interaction.fields.getTextInputValue('description'),
        price, stock,
      });
    let notice = result.ok ? 'Shop item updated.' : result.error;
    if (result.ok) {
      const listing = await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      if (!listing.ok) notice += ` Listing update failed: ${listing.error}`;
    }
    return interaction.reply({
      ...ownerShopPayload(ctx.db, session.business, sessionId, notice),
      ephemeral: true,
    });
  }
  const parts = interaction.customId.split(':');
  if (parts[0] !== 'gv' || parts[1] !== 'business' || parts[2] !== 'modal') {
    return interaction.reply({ content: 'This business form is no longer available.', ephemeral: true });
  }
  const action = parts[3];
  if (action === 'create') {
    const result = createBusiness(ctx.db, {
      guildId: interaction.guildId,
      ownerId: interaction.user.id,
      name: interaction.fields.getTextInputValue('name'),
      description: interaction.fields.getTextInputValue('description'),
      industry: interaction.fields.getTextInputValue('industry'),
      location: interaction.fields.getTextInputValue('location'),
      bannerUrl: '',
      logoUrl: interaction.fields.getTextInputValue('logo'),
    });
    if (!result.ok) return interaction.reply({
      content: `${result.error}\nUse **Start Fresh** to reopen a blank business form.`,
      components: [new ActionRowBuilder().addComponents(
        makeButton('Start Fresh', customId('create'), ButtonStyle.Primary, '↩️'),
      )],
      ephemeral: true,
    });
    const publish = await tryRefreshBusinessListing(interaction.client, ctx.db, result.business.business_id, interaction.guildId);
    const notice = publish.published === false
      ? 'Business created. Use Publish Listing when you are ready to publish it.'
      : publish.ok
        ? `Business created and listing ${publish.updated ? 'updated' : 'published'}.`
        : `Business created. Listing was not published: ${publish.error}`;
    const sessionId = randomUUID().replaceAll('-', '').slice(0, 12);
    return interaction.reply({ ...dashboardPayload(ctx.db, result.business, sessionId, notice), ephemeral: true });
  }
  if (action === 'employee_panel') {
    const businessId = parts[4];
    const sessionId = parts[5];
    const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const title = interaction.fields.getTextInputValue('title').trim();
    const description = interaction.fields.getTextInputValue('description').trim();
    const imageText = interaction.fields.getTextInputValue('image').trim();
    const position = interaction.fields.getTextInputValue('position').trim().toLowerCase();
    const imageUrl = imageText ? validHttpsUrl(imageText) : '';
    if (imageText && !imageUrl) {
      return interaction.reply({ content: 'Employee Panel image must be a valid public HTTPS URL.', ephemeral: true });
    }
    if (!['inside', 'outside'].includes(position)) {
      return interaction.reply({ content: 'Employee Panel button position must be inside or outside.', ephemeral: true });
    }
    const allowedActions = new Set(['worker_orders', 'worker_shop', 'worker_open_request', 'worker_close_request', 'contact']);
    const allowedStyles = new Set(['primary', 'secondary', 'success', 'danger']);
    const buttons = [];
    for (const line of interaction.fields.getTextInputValue('buttons').split('\n').map((value) => value.trim()).filter(Boolean)) {
      const [label, emoji = '', style = 'secondary', actionName = '', ...extra] = line.split('|').map((value) => value.trim());
      if (extra.length || !label || !allowedActions.has(actionName) || !allowedStyles.has(style)) {
        return interaction.reply({
          content: 'Employee Panel actions must use label|emoji|style|action, with a supported action and primary/secondary/success/danger style.',
          ephemeral: true,
        });
      }
      buttons.push({
        label: label.slice(0, 80),
        emoji: emoji.slice(0, 32),
        style,
        action: actionName === 'worker_close_request' ? 'worker_open_request' : actionName,
      });
    }
    if (!buttons.length || buttons.length > 4) {
      return interaction.reply({ content: 'Configure between one and four Employee Panel actions.', ephemeral: true });
    }
    ctx.db.prepare(`
      INSERT INTO business_worker_panels
        (business_id, title, description, image_url, button_position, buttons_json, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(business_id) DO UPDATE SET
        title = excluded.title,
        description = excluded.description,
        image_url = excluded.image_url,
        button_position = excluded.button_position,
        buttons_json = excluded.buttons_json,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(businessId, title, description, imageUrl, position, JSON.stringify(buttons), interaction.user.id, new Date().toISOString());
    return interaction.reply({
      ...dashboardPayload(ctx.db, session.business, sessionId, 'Employee/worker panel settings saved.'),
      ephemeral: true,
    });
  }
  if (action === 'bankruptcy') {
    const businessId = parts[4];
    const sessionId = parts[5];
    const expectedRevision = Number(parts[6]);
    const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const business = session.business;
    if (business.revision !== expectedRevision) {
      return interaction.reply({ content: 'This business changed while you were confirming. Reopen the owner dashboard and try again.', ephemeral: true });
    }
    const confirmation = interaction.fields.getTextInputValue('business_name');
    if (normalizeBusinessNameConfirmation(confirmation) !== normalizeBusinessNameConfirmation(business.name)) {
      return interaction.reply({ content: 'The business name did not match. Nothing was deleted; reopen the bankruptcy form and enter the exact name.', ephemeral: true });
    }
    const activeBankruptcy = ctx.db.prepare(`
      SELECT 1 FROM business_bankruptcy_locks
      WHERE business_id = ? AND expires_at > ?
    `).get(businessId, new Date().toISOString());
    const activePublish = ctx.db.prepare(`
      SELECT 1 FROM business_locks
      WHERE lock_type = 'publish' AND business_id = ? AND expires_at > ?
    `).get(businessId, new Date().toISOString());
    if (activeBankruptcy || activePublish) {
      return interaction.reply({ content: 'A business update is still in progress. Wait a moment, then confirm bankruptcy again.', ephemeral: true });
    }
    const token = randomUUID().replaceAll('-', '');
    const lock = acquireBusinessBankruptcyLock(ctx.db, { businessId, actorId: interaction.user.id, token });
    if (!lock.acquired) {
      return interaction.reply({ content: 'This business is being updated. Wait a moment, then try again.', ephemeral: true });
    }
    if (!interaction.deferred && !interaction.replied) {
      try {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      } catch (error) {
        releaseBusinessBankruptcyLock(ctx.db, { businessId, token });
        throw error;
      }
    }
    try {
      const publishing = ctx.db.prepare(`
        SELECT 1 FROM business_locks
        WHERE lock_type = 'publish' AND business_id = ? AND expires_at > ?
      `).get(businessId, new Date().toISOString());
      if (publishing) {
        return interaction.editReply({ content: 'A listing publish is still running. No business data was deleted; try again shortly.' });
      }
      await removeBusinessPublishedMessages(interaction.client, ctx.db, business);
      const result = fileBusinessBankruptcy(ctx.db, {
        businessId,
        guildId: interaction.guildId,
        ownerId: interaction.user.id,
        expectedRevision,
      });
      if (!result.ok) return interaction.editReply({
        content: `${result.error} Business records were kept; any linked public messages removed during this attempt are already gone.`,
      });
      return interaction.editReply({
        content: `**${safeText(business.name, 80)}** filed for bankruptcy. Its business listing, tracked open announcements, employees, jobs, shop, funds, and business records were removed.`,
      });
    } catch (error) {
      console.error(`Could not complete bankruptcy for business ${businessId}:`, error);
      return interaction.editReply({
        content: `I could not finish filing bankruptcy: ${error.message}. Business records were kept; any public messages already removed can be safely skipped when you retry.`,
      });
    } finally {
      releaseBusinessBankruptcyLock(ctx.db, { businessId, token });
    }
  }
  if (action === 'apply') {
    const businessId = parts[4];
    const jobId = parts[5];
    const job = ctx.db.prepare('SELECT application_questions, role_id FROM business_jobs WHERE job_id = ?').get(jobId);
    if (job?.role_id) {
      const roleIds = interaction.member?.roles?.cache
        ? [...interaction.member.roles.cache.keys()]
        : Array.isArray(interaction.member?.roles) ? interaction.member.roles : [];
      if (!roleIds.includes(job.role_id)) {
        return interaction.reply({ content: `This position requires <@&${job.role_id}>. You cannot submit this application without that role.`, ephemeral: true });
      }
    }
    let questions = [];
    try { questions = JSON.parse(job?.application_questions || '[]'); } catch { questions = []; }
    questions = questions.filter((question) => typeof question === 'string' && question.trim()).slice(0, 4);
    const message = questions.length
      ? questions.map((question, index) => `**${question}:** ${interaction.fields.getTextInputValue(`answer_${index}`)}`).join('\n')
      : interaction.fields.getTextInputValue('message');
    const result = applyForBusinessJob(ctx.db, {
      businessId, guildId: interaction.guildId, jobId, applicantId: interaction.user.id,
      message,
    });
    return interaction.reply({
      content: result.ok ? 'Your job application was sent to the business owner.' : result.error,
      ephemeral: true,
    });
  }
  const businessId = parts[4];
  const sessionId = parts[5];
  const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
  if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
  const business = session.business;
  let notice;
  if (action === 'edit_profile') {
    const result = updateBusinessProfile(ctx.db, {
      businessId, guildId: interaction.guildId, ownerId: interaction.user.id,
      expectedRevision: Number(parts[6]),
      name: interaction.fields.getTextInputValue('name'),
      description: interaction.fields.getTextInputValue('description'),
      industry: interaction.fields.getTextInputValue('industry'),
      location: interaction.fields.getTextInputValue('location'),
      customInfo: interaction.fields.getTextInputValue('custom_info'),
    });
    notice = result.ok ? 'Business profile updated.' : result.error;
  } else if (action === 'edit_images') {
    const bannerPosition = interaction.fields.getTextInputValue('banner_position').trim().toLowerCase();
    if (!['top', 'bottom'].includes(bannerPosition)) {
      return interaction.reply({ content: 'Banner position must be top or bottom.', ephemeral: true });
    }
    const result = updateBusinessProfile(ctx.db, {
      businessId, guildId: interaction.guildId, ownerId: interaction.user.id, expectedRevision: business.revision,
      bannerUrl: interaction.fields.getTextInputValue('banner'),
      logoUrl: interaction.fields.getTextInputValue('logo'),
      bannerPosition,
    });
    notice = result.ok ? 'Business banner and logo updated.' : result.error;
  } else if (action === 'fund') {
    const amount = parsePositiveInteger(interaction.fields.getTextInputValue('amount'));
    const result = amount === null ? { ok: false, error: 'Enter a whole number using digits only.' } : fundBusiness(ctx.db, {
      businessId, ownerId: interaction.user.id, amount, idempotencyKey: interaction.id,
    });
    notice = result.ok ? `Added ${amount.toLocaleString('en-US')} to the business account.` : result.error;
  } else if (action === 'create_job') {
    const salary = parsePositiveInteger(interaction.fields.getTextInputValue('salary'));
    const slots = parsePositiveInteger(interaction.fields.getTextInputValue('slots'));
    const result = salary === null || slots === null
      ? { ok: false, error: 'Salary and positions must be whole numbers.' }
      : createBusinessJob(ctx.db, {
        businessId, ownerId: interaction.user.id, title: interaction.fields.getTextInputValue('title'),
        description: interaction.fields.getTextInputValue('description'), salary, slots, roleId: '',
      });
    notice = result.ok ? 'Job opening created.' : result.error;
    if (result.ok) {
      const listing = await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      if (!listing.ok) notice += ` Listing update failed: ${listing.error}`;
    }
  } else if (action === 'application_questions') {
    const questions = [1, 2, 3, 4]
      .map((number) => interaction.fields.getTextInputValue(`question_${number}`).trim())
      .filter(Boolean)
      .slice(0, 4);
    ctx.db.prepare(`
      UPDATE business_jobs SET application_questions = ?, updated_at = ?
      WHERE business_id = ?
    `).run(JSON.stringify(questions), new Date().toISOString(), businessId);
    notice = questions.length
      ? `Application questions saved for ${questions.length} questions and applied to all jobs.`
      : 'Application questions cleared for all jobs.';
  } else if (action === 'create_item') {
    const price = parsePositiveInteger(interaction.fields.getTextInputValue('price'));
    const stockText = interaction.fields.getTextInputValue('stock').trim();
    const stock = stockText === '-1' ? -1 : parsePositiveInteger(stockText);
    const result = price === null || stock === null ? { ok: false, error: 'Price and stock must be whole numbers. Use -1 for unlimited stock.' } : createBusinessShopItem(ctx.db, {
      businessId, ownerId: interaction.user.id, name: interaction.fields.getTextInputValue('name'),
      description: interaction.fields.getTextInputValue('description'), price, stock,
    });
    notice = result.ok ? 'Business shop item created.' : result.error;
    if (result.ok) {
      const listing = await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
      if (!listing.ok) notice += ` Listing update failed: ${listing.error}`;
    }
  } else {
    notice = 'This business form is no longer supported.';
  }
  if (action === 'edit_profile' || action === 'edit_images') {
    const publish = await tryRefreshBusinessListing(interaction.client, ctx.db, businessId, interaction.guildId);
    if (!publish.ok) notice += ` Listing update failed: ${publish.error}`;
  }
  return interaction.reply({
    ...dashboardPayload(ctx.db, getBusiness(ctx.db, businessId, interaction.guildId), sessionId, notice),
    ephemeral: true,
  });
}

async function handleBusinessConfirmationButton(interaction, ctx) {
  const payAllMatch = interaction.customId.match(/^gv:business:pay_all_confirm:([a-f0-9]{32}):([a-f0-9]{12}):([A-Za-z0-9_-]{11})$/);
  if (payAllMatch) {
    const [, businessId, sessionId, confirmationId] = payAllMatch;
    const session = ownedBusinessSession(ctx.db, interaction, businessId, sessionId);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    let result;
    try {
      result = payAllBusinessEmployees(ctx.db, {
        businessId,
        ownerId: interaction.user.id,
        idempotencyKey: `business-payroll-all:${confirmationId}`,
      });
    } catch (error) {
      result = { ok: false, error: error.message };
    }
    if (result.ok) {
      await Promise.allSettled(result.results.map(async (payment) => {
        const user = await interaction.client.users.fetch(payment.userId);
        await user.send(`**${session.business.name} payroll:** You received ${payment.amount.toLocaleString('en-US')} for ${payment.title}.`);
      }));
      return interaction.update(businessManagerPayload(
        'All Payroll Paid',
        `Paid ${result.results.length} employees a combined ${result.total.toLocaleString('en-US')}.`,
      ));
    }
    return interaction.update(businessManagerPayload('Payroll Not Paid', result.error));
  }
  const appMatch = interaction.customId.match(/^gv:business:dec:([a-f0-9]{32}):([a-f0-9]{12}):([a-f0-9]{32}):(0|1)$/);
  if (appMatch) {
    const session = ownedBusinessSession(ctx.db, interaction, appMatch[1], appMatch[2]);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const result = decideBusinessApplication(ctx.db, {
      businessId: appMatch[1], ownerId: interaction.user.id,
      applicationId: appMatch[3], accept: appMatch[4] === '1',
    });
    await interaction.deferUpdate();
    const listing = result.ok && result.status === 'accepted'
      ? await tryRefreshBusinessListing(interaction.client, ctx.db, appMatch[1], interaction.guildId)
      : null;
    return interaction.editReply(businessManagerPayload(
      `Application ${result.ok ? result.status : 'Review'}`,
      result.ok
        ? `Application ${result.status}. ${result.status === 'accepted' ? `The applicant is now an active employee.${listing.ok ? ' Public listing refreshed.' : ` Listing update failed: ${listing.error}`}` : ''}`
        : result.error,
    ));
  }
  const payMatch = interaction.customId.match(/^gv:business:pay_confirm:([a-f0-9]{32}):([a-f0-9]{12}):(\d{17,20}):([A-Za-z0-9_-]{11})$/);
  if (payMatch) {
    const session = ownedBusinessSession(ctx.db, interaction, payMatch[1], payMatch[2]);
    if (session.error) return interaction.reply({ content: session.error, ephemeral: true });
    const result = payBusinessEmployee(ctx.db, {
      businessId: payMatch[1], ownerId: interaction.user.id,
      employeeId: payMatch[3], idempotencyKey: `business-payroll:${payMatch[4]}`,
    });
    return interaction.update(businessManagerPayload(
      'Salary Payment',
      result.ok
        ? `${result.duplicate ? 'This paycheck was already processed. ' : 'Paycheck sent. '}Paid ${result.amount.toLocaleString('en-US')} to <@${payMatch[3]}>. Used ${result.walletPaid.toLocaleString('en-US')} from your wallet and ${result.bankPaid.toLocaleString('en-US')} from your bank. Remaining owner balances: wallet ${result.walletAfter.toLocaleString('en-US')}, bank ${result.bankAfter.toLocaleString('en-US')}.`
        : result.error,
    ));
  }
  const purchaseMatch = interaction.customId.match(/^gv:business:shop_confirm:([a-f0-9]{32}):([a-f0-9]{32})$/);
  if (purchaseMatch) {
    const result = purchaseBusinessItem(ctx.db, {
      businessId: purchaseMatch[1], guildId: interaction.guildId, buyerId: interaction.user.id,
      itemId: purchaseMatch[2], idempotencyKey: interaction.id,
    });
    if (!result.ok) {
      return interaction.update(businessRatingNoticePayload('Shop Purchase', result.error));
    }
    const purchase = getBusinessShopPurchase(ctx.db, result.purchaseId);
    await interaction.update(businessPurchaseReceiptPayload(ctx.db, purchase));
    try {
      await notifyBusinessShopOrder(interaction.client, ctx.db, result.purchaseId);
    } catch (error) {
      console.error(`Could not create business shop order notifications for purchase ${result.purchaseId}:`, error);
    }
    return true;
  }
  return null;
}

async function handleBusinessButtonWithConfirmation(interaction, ctx) {
  const businessRating = interaction.customId.match(/^gv:business:rate_button:([a-f0-9]{32}):([1-5])$/);
  if (businessRating) {
    const result = rateBusiness(ctx.db, {
      businessId: businessRating[1],
      guildId: interaction.guildId,
      userId: interaction.user.id,
      rating: Number(businessRating[2]),
    });
    await interaction.deferUpdate();
    if (!result.ok) {
      return interaction.editReply(businessRatingNoticePayload('Business Rating', result.error));
    }
    const refreshed = await tryRefreshBusinessPanels(
      interaction.client, ctx.db, businessRating[1], interaction.guildId,
    );
    return interaction.editReply(businessRatingNoticePayload(
      'Business Rating',
      `Thanks for rating this business. Its rating is now ${result.counts.ratingPercent}%.${refreshed.listing.ok ? ' The public listing was refreshed.' : ` Listing update failed: ${refreshed.listing.error}`} ${refreshed.open.ok ? `Open announcements refreshed (${refreshed.open.refreshed}).` : `Open announcement refresh failed: ${refreshed.open.error}`}`,
    ));
  }
  const result = await handleBusinessConfirmationButton(interaction, ctx);
  if (result) return result;
  const shopMatch = interaction.customId.match(/^gv:business:shop:([a-f0-9]{32})$/);
  if (shopMatch) {
    const business = getBusiness(ctx.db, shopMatch[1], interaction.guildId);
    if (!business) return interaction.reply({ content: 'This business is no longer available.', ephemeral: true });
    return interaction.update(shopPayload(ctx.db, business));
  }
  return null;
}

async function handleBusinessButtonOrConfirmation(interaction, ctx) {
  const confirmation = await handleBusinessButtonWithConfirmation(interaction, ctx);
  if (confirmation) return confirmation;
  return handleBusinessButton(interaction, ctx);
}

async function handleBusinessCommand(interaction, ctx) {
  if (interaction.commandName !== 'business') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'publish') {
    const name = normalizeBusinessName(interaction.options.getString('business', true));
    const business = ctx.db.prepare(`
      SELECT business_id FROM businesses WHERE guild_id = ? AND name_key = ?
    `).get(interaction.guildId, name.toLocaleLowerCase('en-US'));
    if (!business) {
      await interaction.reply({ content: 'No business with that exact name was found in this server.', ephemeral: true });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await tryRefreshBusinessListing(interaction.client, ctx.db, business.business_id, interaction.guildId);
    await interaction.editReply({
      content: result.ok
        ? `Business listing ${result.updated ? 'refreshed' : 'published'} in the configured forum.`
        : `Could not publish that business listing: ${result.error}`,
    });
    return;
  }
  if (subcommand !== 'panel') return null;
  const channelId = getConfigValue(ctx.db, 'BUSINESS_HUB_PANEL_CHANNEL_ID');
  if (!channelId) {
    await interaction.reply({ content: 'Configure the Business Hub channel in `/panel-editor` first.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const result = await publishBusinessHub(interaction.client, ctx.db, channelId);
  await interaction.editReply({
    content: result.ok
      ? `Business Hub ${result.updated ? 'updated' : 'published'} successfully.`
      : `Could not publish the Business Hub: ${result.error}`,
  });
}

module.exports = {
  businessPublicPayload,
  businessOpenPayload,
  sampleBusinessForPreview,
  businessVariables,
  handleBusinessButton: handleBusinessButtonOrConfirmation,
  handleBusinessModal,
  handleBusinessSelect,
  hubPayload,
  publishBusinessHub,
  publishBusinessPanel,
  publishBusinessPurchaseAnnouncement,
  refreshBusinessListings,
  handleBusinessCommand,
  removeBusinessPublishedMessages,
  businessFieldsText,
  businessActionsText,
  parseBusinessActions,
  saveBusinessActions,
  employeeShopItemPayload,
  businessWorkerPanelPayload,
  businessWorkerPanelConfig,
  businessWorkerStatusButton,
};
