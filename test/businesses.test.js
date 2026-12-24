const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { ChannelType, MessageFlags } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { setConfigValue } = require('../src/utils/discord');
const {
  acquireBusinessLock,
  applyForBusinessJob,
  businessCounts,
  createBusiness,
  createDemoBusinesses,
  createBusinessJob,
  createBusinessShopItem,
  createBusinessShopItemByAuthorizedActor,
  claimBusinessShopPurchaseAnnouncement,
  completeBusinessShopPurchaseAnnouncement,
  decideBusinessApplication,
  fileBusinessBankruptcy,
  fundBusiness,
  listBusinessShopItems,
  getBusinessShopPurchase,
  listBusinessShopPurchases,
  fulfillBusinessShopPurchase,
  hideBusinessShopPurchase,
  payBusinessEmployee,
  payAllBusinessEmployees,
  purchaseBusinessItem,
  rateBusiness,
  releaseBusinessLock,
  removeBusinessShopItem,
  removeBusinessShopItemByAuthorizedActor,
  saveBusinessCustomFields,
  setBusinessRatingStyle,
  setBusinessStatus,
  transferBusinessOwner,
  removeBusinessByStaff,
  updateBusinessShopItem,
  updateBusinessProfile,
  getBusiness,
} = require('../src/services/businesses');
const {
  businessPublicPayload,
  businessOpenPayload,
  businessVariables,
  handleBusinessButton,
  handleBusinessModal,
  handleBusinessSelect,
  hubPayload,
  publishBusinessPanel,
  refreshBusinessListings,
  parseBusinessActions,
  saveBusinessActions,
  publishBusinessPurchaseAnnouncement,
  employeeShopItemPayload,
  businessWorkerPanelPayload,
} = require('../src/commands/businesses');
const panelEditor = require('../src/commands/panelEditor');
const { ensureEconomyAccount } = require('../src/commands/economy');

const ownerId = '123456789012345678';
const workerId = '223456789012345678';
const buyerId = '323456789012345678';
const guildId = config.SERVER_ID;

function serializedComponents(payload) {
  return (payload.components ?? []).map((component) => component.toJSON?.() ?? component);
}

function nestedComponents(payload) {
  const components = [];
  const visit = (component) => {
    components.push(component);
    component.components?.forEach(visit);
  };
  serializedComponents(payload).forEach(visit);
  return components;
}

function panelRows(payload) {
  return nestedComponents(payload).filter((component) => component.type === 1);
}

function panelText(payload) {
  return nestedComponents(payload)
    .filter((component) => component.type === 10)
    .map((component) => component.content)
    .join('\n');
}

function createEnvironment(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-businesses-'));
  const db = createDatabase(path.join(directory, 'businesses.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function createSampleBusiness(db, overrides = {}) {
  const result = createBusiness(db, {
    guildId,
    ownerId,
    name: 'Greenville Market',
    description: 'A neighborhood store.',
    industry: 'Retail',
    location: 'Downtown',
    bannerUrl: 'https://example.com/banner.png',
    logoUrl: 'https://example.com/logo.png',
    ...overrides,
  });

  assert.equal(result.ok, true, result.error);
  return result.business;
}

test('per-business employee panel configuration renders and preserves core worker actions', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  db.prepare(`
    INSERT INTO business_worker_panels
      (business_id, title, description, image_url, button_position, buttons_json, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    business.business_id,
    'Team Desk',
    'Review assigned business work.',
    'https://example.com/team.png',
    'outside',
    JSON.stringify([
      { label: 'Orders', emoji: '📦', style: 'primary', action: 'worker_orders' },
      { label: 'Shop', emoji: '🛍️', style: 'secondary', action: 'worker_shop' },
      { label: 'Open', emoji: '🔓', style: 'success', action: 'worker_open_request' },
      { label: 'Staff', emoji: '🎫', style: 'secondary', action: 'contact' },
    ]),
    ownerId,
    new Date().toISOString(),
  );

  const payload = businessWorkerPanelPayload(db, business, { title: 'Mechanic', salary: 25, joined_at: new Date().toISOString() });
  assert.ok(payload.flags & MessageFlags.IsComponentsV2);
  assert.equal(payload.components.length, 2, 'outside buttons are top-level components');
  const serialized = serializedComponents(payload);
  assert.equal(serialized[0].type, 17);
  const text = nestedComponents(payload).filter((component) => component.type === 10).map((component) => component.content).join('\n');
  assert.match(text, /Team Desk.*Closed/);
  assert.match(text, /Review assigned business work\./);
  const buttons = panelRows(payload).flatMap((row) => row.components);
  assert.deepEqual(buttons.map((button) => button.label), ['Orders', 'Shop', 'Request Open', 'Staff']);
  assert.deepEqual(buttons.map((button) => button.emoji?.name ?? null), ['📦', '🛍️', '🔓', '🎫']);
  assert.ok(buttons.every((button) => button.custom_id));

  const openPayload = businessWorkerPanelPayload(db, { ...business, status: 'open' }, { title: 'Mechanic', salary: 25, joined_at: new Date().toISOString() });
  const openText = nestedComponents(openPayload).filter((component) => component.type === 10).map((component) => component.content).join('\n');
  assert.match(openText, /🟢.*Open/);
  const openButtons = panelRows(openPayload).flatMap((row) => row.components);
  assert.equal(openButtons.find((button) => button.custom_id.startsWith('gv:business:worker_open_request')).label, 'Request Closed');
  assert.equal(openButtons.find((button) => button.custom_id.startsWith('gv:business:worker_open_request')).emoji.name, '🔒');
});

test('existing saved employee panels migrate Contact Staff to Contact Admin', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-worker-panel-migration-'));
  const databasePath = path.join(directory, 'businesses.sqlite');
  let db = createDatabase(databasePath);
  const business = createSampleBusiness(db);
  db.prepare(`
    INSERT INTO business_worker_panels
      (business_id, title, description, image_url, button_position, buttons_json, updated_by, updated_at)
    VALUES (?, '', '', '', 'inside', ?, ?, ?)
  `).run(
    business.business_id,
    JSON.stringify([
      { label: 'Pending Orders', emoji: '📦', style: 'primary', action: 'worker_orders' },
      { label: 'Contact Staff', emoji: '🎫', style: 'secondary', action: 'contact' },
    ]),
    ownerId,
    new Date().toISOString(),
  );
  db.close();

  db = createDatabase(databasePath);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const saved = JSON.parse(db.prepare('SELECT buttons_json FROM business_worker_panels WHERE business_id = ?').get(business.business_id).buttons_json);
  assert.equal(saved[1].label, 'Contact Admin');
});

test('business purchase lifecycle fields migrate existing order records', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-business-migration-'));
  const databasePath = path.join(directory, 'businesses.sqlite');
  const legacy = new Database(databasePath);
  legacy.exec(`
    CREATE TABLE business_shop_purchases (
      purchase_id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL,
      business_id TEXT NOT NULL,
      buyer_id TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      total INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO business_shop_purchases VALUES
      ('legacy-order', 'legacy-item', 'legacy-business', 'legacy-buyer', 1, 10, '2026-01-01T00:00:00.000Z');
  `);
  legacy.close();
  const db = createDatabase(databasePath);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const columns = new Set(db.pragma('table_info(business_shop_purchases)').map(({ name }) => name));
  for (const column of [
    'fulfilled_at', 'fulfilled_by', 'deleted_at', 'deleted_by',
    'announcement_status', 'announcement_started_at',
    'announcement_channel_id', 'announcement_message_id',
  ]) {
    assert.ok(columns.has(column), `missing migrated column ${column}`);
  }
  assert.equal(db.prepare('SELECT announcement_status FROM business_shop_purchases WHERE purchase_id = ?')
    .get('legacy-order').announcement_status, 'none');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM business_shop_purchases WHERE purchase_id = ?')
    .get('legacy-order').count, 1);
});

test('business creation validates required HTTPS media and unique server names', (t) => {
  const db = createEnvironment(t);
  assert.equal(createBusiness(db, {
    guildId, ownerId, name: 'Missing Logo',
  }).ok, false);
  assert.equal(createBusiness(db, {
    guildId, ownerId, name: 'Bad Logo', logoUrl: 'http://example.com/logo.png',
  }).ok, false);
  assert.equal(createBusiness(db, {
    guildId, ownerId: `${ownerId}-other`, name: 'Logo Without Header',
    logoUrl: 'https://example.com/logo.png',
  }).ok, true);

  const created = createSampleBusiness(db, { name: '  Greenville   Market ' });
  assert.equal(created.name, 'Greenville Market');
  assert.equal(createBusiness(db, {
    guildId, ownerId, name: 'greenville market',
    bannerUrl: 'https://example.com/other.png', logoUrl: 'https://example.com/other-logo.png',
  }).error, 'A business with that name already exists in this server.');
  assert.equal(createBusiness(db, {
    guildId, ownerId, name: 'Second Market',
    bannerUrl: 'https://example.com/second.png', logoUrl: 'https://example.com/second-logo.png',
  }).ok, true);
  assert.equal(createBusiness(db, {
    guildId, ownerId, name: 'Third Market',
    bannerUrl: 'https://example.com/third.png', logoUrl: 'https://example.com/third-logo.png',
  }).ok, true);
  assert.match(createBusiness(db, {
    guildId, ownerId, name: 'Fourth Market',
    bannerUrl: 'https://example.com/fourth.png', logoUrl: 'https://example.com/fourth-logo.png',
  }).error, /up to 3 businesses/);
  assert.equal(createBusiness(db, {
    guildId: `${guildId}-other`, ownerId, name: 'Greenville Market',
    bannerUrl: 'https://example.com/other.png', logoUrl: 'https://example.com/other-logo.png',
  }).ok, true);
});

test('ownership can be transferred and management can remove a business', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const newOwnerId = '1556064708795306159';
  const transferred = transferBusinessOwner(db, {
    businessId: business.business_id,
    guildId,
    newOwnerId,
    currentOwnerId: ownerId,
  });
  assert.equal(transferred.ok, true);
  assert.equal(transferred.business.owner_id, newOwnerId);
  const removed = removeBusinessByStaff(db, { businessId: business.business_id, guildId });
  assert.equal(removed.ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM businesses WHERE business_id = ?').get(business.business_id).count, 0);
});

test('ownership transfer respects the destination owner business limit', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const newOwnerId = '1556064708795306159';
  for (const name of ['Third Owner Market 1', 'Third Owner Market 2', 'Third Owner Market 3']) {
    const nameSlug = name.toLowerCase().replaceAll(' ', '-');
    assert.equal(createBusiness(db, {
      guildId,
      ownerId: newOwnerId,
      name,
      bannerUrl: `https://example.com/${nameSlug}.png`,
      logoUrl: `https://example.com/${nameSlug}-logo.png`,
    }).ok, true);
  }
  const transferred = transferBusinessOwner(db, {
    businessId: business.business_id,
    guildId,
    newOwnerId,
    currentOwnerId: ownerId,
  });
  assert.equal(transferred.ok, false);
  assert.match(transferred.error, /maximum of 3 businesses/);
  assert.equal(getBusiness(db, business.business_id, guildId).owner_id, ownerId);
});

test('authorized employees can create and delete business shop items', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const employeeId = '223456789012345679';
  const created = createBusinessShopItemByAuthorizedActor(db, {
    businessId: business.business_id,
    actorId: employeeId,
    name: 'Employee Item',
    description: 'Created by an employee',
    price: 25,
    stock: 3,
  });
  assert.equal(created.ok, true, created.error);
  assert.equal(listBusinessShopItems(db, business.business_id, { activeOnly: false })
    .some((item) => item.item_id === created.item.item_id), true);
  const removed = removeBusinessShopItemByAuthorizedActor(db, {
    businessId: business.business_id,
    actorId: employeeId,
    itemId: created.item.item_id,
  });
  assert.equal(removed.ok, true);
  assert.equal(listBusinessShopItems(db, business.business_id, { activeOnly: false })
    .some((item) => item.item_id === created.item.item_id), false);
});

test('business buttons reject invalid emoji text such as 0', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const item = createBusinessShopItem(db, {
    businessId: business.business_id,
    ownerId,
    name: 'Test Item',
    price: 10,
    stock: 1,
  });
  const payload = employeeShopItemPayload(db, business, item.item);
  assert.doesNotMatch(JSON.stringify(payload), /"name":"0"/);
  const outPayload = employeeShopItemPayload(db, business, { ...item.item, stock: 0 });
  assert.match(JSON.stringify(outPayload), /OUT OF STOCK/);
});

test('filing business bankruptcy removes dependent business and purchase records transactionally', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const job = createBusinessJob(db, {
    businessId: business.business_id,
    ownerId,
    title: 'Shop Worker',
  });
  const item = createBusinessShopItem(db, {
    businessId: business.business_id,
    ownerId,
    name: 'Test Item',
    price: 10,
  });
  assert.equal(job.ok, true);
  assert.equal(item.ok, true);
  db.prepare(`
    INSERT INTO business_applications
      (application_id, business_id, job_id, applicant_id, message, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, '', 'pending', ?, ?)
  `).run('bankruptcy-application', business.business_id, job.job.job_id, workerId, '2026-01-01', '2026-01-01');
  db.prepare(`
    INSERT INTO business_employees (business_id, user_id, job_id, status, joined_at, updated_at)
    VALUES (?, ?, ?, 'active', ?, ?)
  `).run(business.business_id, workerId, job.job.job_id, '2026-01-01', '2026-01-01');
  db.prepare(`
    INSERT INTO business_shop_purchases
      (purchase_id, item_id, business_id, buyer_id, quantity, total, created_at)
    VALUES (?, ?, ?, ?, 1, 10, ?)
  `).run('bankruptcy-purchase', item.item.item_id, business.business_id, buyerId, '2026-01-01');
  db.prepare('UPDATE business_accounts SET balance = 500 WHERE business_id = ?')
    .run(business.business_id);
  ensureEconomyAccount(db, ownerId);
  db.prepare(`
    INSERT INTO business_ledger
      (ledger_id, business_id, actor_id, type, amount, balance_after, idempotency_key, metadata_json, created_at)
    VALUES ('bankruptcy-ledger', ?, ?, 'deposit', 500, 500, 'bankruptcy-idempotency', '{}', ?)
  `).run(business.business_id, ownerId, '2026-01-01');
  db.prepare(`
    INSERT INTO economy_transactions
      (id, user_id, related_user_id, type, amount, wallet_after, bank_after, created_at, metadata_json, idempotency_key)
    VALUES ('bankruptcy-economy-transaction', ?, ?, 'business_fund', 500, 0, 0, ?, ?, 'bankruptcy-idempotency')
  `).run(ownerId, business.business_id, '2026-01-01', JSON.stringify({ businessId: business.business_id }));
  db.prepare(`
    INSERT INTO business_open_announcements (message_id, business_id, channel_id, created_at)
    VALUES ('bankruptcy-announcement', ?, 'announcement-channel', ?)
  `).run(business.business_id, '2026-01-01');

  const stale = fileBusinessBankruptcy(db, {
    businessId: business.business_id, guildId, ownerId, expectedRevision: business.revision + 1,
  });
  assert.equal(stale.ok, false);
  assert.ok(db.prepare('SELECT 1 FROM businesses WHERE business_id = ?').get(business.business_id));

  const result = fileBusinessBankruptcy(db, {
    businessId: business.business_id, guildId, ownerId, expectedRevision: business.revision,
  });
  assert.equal(result.ok, true, result.error);
  for (const table of [
    'businesses', 'business_jobs', 'business_applications', 'business_employees',
    'business_ratings', 'business_accounts', 'business_ledger', 'business_shop_items',
    'business_shop_purchases', 'business_custom_fields', 'business_panel_actions',
    'business_locks', 'business_audit_log', 'business_open_announcements',
    'business_bankruptcy_locks',
  ]) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0, `${table} should be cleared`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM economy_transactions WHERE id = ?')
    .get('bankruptcy-economy-transaction').count, 0);
});

test('demo business setup creates complete tire and police samples and safely reuses them', (t) => {
  const db = createEnvironment(t);
  const result = createDemoBusinesses(db, { guildId, ownerId });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.createdCount, 2);
  assert.deepEqual(result.businesses.map((business) => business.name), [
    'GV GR Demo Tire Shop',
    'GV GR Demo Police Department',
  ]);
  for (const business of result.businesses) {
    assert.equal(business.owner_id, ownerId);
    assert.equal(business.status, 'closed');
    assert.match(business.logo_url, /placehold\.co\/128x128/);
    assert.match(business.banner_url, /placehold\.co\/1200x360/);
    assert.ok(businessVariables(db, business).business_custom_services
      || businessVariables(db, business).business_custom_dispatch);
    assert.ok(listBusinessShopItems(db, business.business_id).length >= 2);
    assert.ok(db.prepare('SELECT COUNT(*) AS count FROM business_jobs WHERE business_id = ?')
      .get(business.business_id).count >= 2);
    assert.ok(db.prepare("SELECT 1 FROM business_panel_actions WHERE business_id = ? AND action_type = 'shop'")
      .get(business.business_id));
  }
  const retry = createDemoBusinesses(db, { guildId, ownerId });
  assert.equal(retry.ok, true, retry.error);
  assert.equal(retry.createdCount, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM businesses WHERE guild_id = ? AND owner_id = ?')
    .get(guildId, ownerId).count, 2);
});

test('Business Hub creates the confirmed demo pair for the clicking user', async (t) => {
  const db = createEnvironment(t);
  const managementRoleId = '423456789012345678';
  setConfigValue(db, 'role_management', [managementRoleId]);
  let confirmPrompt;
  await handleBusinessButton({
    customId: 'gv:business:demo',
    guildId,
    user: { id: workerId },
    member: { roles: { cache: new Map([[managementRoleId, { name: 'Management' }]]) } },
    guild: { roles: { cache: new Map([[managementRoleId, { name: 'Management' }]]) } },
    reply: async (payload) => { confirmPrompt = payload; return payload; },
  }, { db });
  assert.match(panelText(confirmPrompt), /uses two of your three business slots/i);

  let createdPanel;
  await handleBusinessButton({
    customId: 'gv:business:demo_confirm',
    guildId,
    user: { id: workerId },
    member: { roles: { cache: new Map([[managementRoleId, { name: 'Management' }]]) } },
    guild: { roles: { cache: new Map([[managementRoleId, { name: 'Management' }]]) } },
    deferUpdate: async () => {},
    editReply: async (payload) => { createdPanel = payload; return payload; },
  }, { db });
  assert.match(panelText(createdPanel), /Created 2 sample businesses/i);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM businesses WHERE guild_id = ? AND owner_id = ?')
    .get(guildId, workerId).count, 2);
  const picker = panelRows(createdPanel).flatMap((row) => row.components)
    .find((component) => component.type === 3);
  assert.ok(picker);
  assert.equal(picker.options.length, 2);

  let dashboard;
  await handleBusinessSelect({
    customId: 'gv:business:choose_demo',
    guildId,
    user: { id: workerId },
    values: [picker.options[0].value],
    reply: async (payload) => { dashboard = payload; return payload; },
  }, { db });
  assert.match(panelText(dashboard), /Owner Dashboard/);
});

test('business support is in the owner dashboard, not the public listing', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const defaultActions = db.prepare(`
    SELECT position, label, action_type, style FROM business_panel_actions
    WHERE business_id = ? ORDER BY position
  `).all(business.business_id);
  assert.deepEqual(defaultActions.map(({ label, action_type }) => [label, action_type]), [
    ['Apply for a Job', 'apply'],
    ['Worker Panel', 'worker'],
    ['Shop', 'shop'],
  ]);
  assert.equal(defaultActions[2].style, 'success');

  assert.match(parseBusinessActions('Contact Admin | 🎫 | secondary | contact').error, /apply, worker, shop/);
  const listing = businessPublicPayload(db, business.business_id, { variables: { guild_id: guildId } });
  assert.ok(!panelRows(listing).flatMap((row) => row.components)
    .some((button) => button.label === 'Contact Admin'));

  const customPanels = require('../src/commands/customPanels');
  const originalOpenSupportTicket = customPanels.openSupportTicket;
  let ticketContext;
  let supportOpened = false;
  customPanels.openSupportTicket = async (interaction, context) => {
    ticketContext = { interaction, context };
    supportOpened = true;
    return 'support ticket opened';
  };
  try {
    let result;
    const interaction = {
      customId: 'gv:business:manage',
      guildId,
      user: { id: ownerId },
      reply: async (payload) => { result = payload; return payload; },
    };
    await handleBusinessButton(interaction, { db });
    const supportButton = panelRows(result).flatMap((row) => row.components)
      .find((button) => button.label === 'Contact Admin');
    assert.ok(supportButton, 'the owner dashboard contains Contact Admin');
    const ctx = { db };
    const ownerSupportInteraction = {
      customId: supportButton.custom_id,
      guildId,
      user: { id: ownerId },
      reply: async (payload) => payload,
    };
    const output = await handleBusinessButton(ownerSupportInteraction, ctx);
    assert.equal(ticketContext.interaction, ownerSupportInteraction);
    assert.equal(ticketContext.context, ctx);
    assert.equal(output, 'support ticket opened');

    assert.equal(supportOpened, true);
  } finally {
    customPanels.openSupportTicket = originalOpenSupportTicket;
  }
});

test('business panel actions are rendered in V2 containers with internal controls and dividers', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  assert.equal(createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Starter Pack', price: 10, stock: 2,
  }).ok, true);
  const job = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Mechanic', salary: 25, slots: 1,
  });
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const application = applyForBusinessJob(db, {
    businessId: business.business_id, guildId, jobId: job.job.job_id, applicantId: workerId,
  });
  assert.equal(decideBusinessApplication(db, {
    businessId: business.business_id, ownerId, applicationId: application.applicationId, accept: true,
  }).ok, true);
  const availableJob = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Available Helper', salary: 20, slots: 1,
  });
  assert.equal(availableJob.ok, true, availableJob.error);

  const assertV2Panel = (payload, requireControls = true) => {
    assert.ok(payload.flags & MessageFlags.IsComponentsV2);
    assert.equal(payload.components.length, 1);
    const serialized = serializedComponents(payload);
    assert.equal(serialized[0].type, 17);
    assert.ok(nestedComponents(payload).some((component) => component.type === 14), 'panel has a divider');
    const rows = panelRows(payload);
    if (requireControls) assert.ok(rows.length > 0, 'panel controls are contained in the V2 panel');
    for (const button of rows.flatMap((row) => row.components)) {
      if (button.custom_id) assert.ok(button.custom_id.length <= 100);
    }
  };

  let dashboard;
  await handleBusinessButton({
    customId: 'gv:business:manage', guildId, user: { id: ownerId },
    reply: async (payload) => { dashboard = payload; return payload; },
  }, { db });
  assertV2Panel(dashboard);
  const dashboardSupport = panelRows(dashboard).flatMap((row) => row.components)
    .find((button) => button.label === 'Contact Admin');
  assert.ok(dashboardSupport, 'the owner dashboard contains private admin support');
  assert.ok(panelRows(dashboard).flatMap((row) => row.components)
    .some((button) => button.label === 'Pending Orders'),
  'the owner dashboard contains the pending orders control');

  let workerPanel;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:worker:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}`,
    guildId, user: { id: workerId }, member: { roles: { cache: new Map() } },
    reply: async (payload) => { workerPanel = payload; return payload; },
  }, { db });
  assertV2Panel(workerPanel);
  assert.ok(panelRows(workerPanel).flatMap((row) => row.components)
    .some((button) => button.label === 'Contact Admin'));
  assert.ok(panelRows(workerPanel).flatMap((row) => row.components)
    .some((button) => button.label === 'Pending Orders'));

  for (const action of ['shop', 'rate']) {
    let panel;
    await handleBusinessButton({
      customId: `gv:business:do:${business.business_id}:${action}:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}`,
      guildId, user: { id: buyerId },
      reply: async (payload) => { panel = payload; return payload; },
    }, { db });
    assertV2Panel(panel);
  }
  let applyUnavailable;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:apply:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}`,
    guildId, user: { id: buyerId },
    reply: async (payload) => { applyUnavailable = payload; return payload; },
  }, { db });
  assert.ok(applyUnavailable.content || applyUnavailable.components, 'apply route returns either available positions or a clear unavailable response');
  const publicListing = businessPublicPayload(db, business.business_id, { variables: { guild_id: guildId } });
  const publicButtons = panelRows(publicListing).flatMap((row) => row.components);
  assert.ok(publicButtons.some((button) => button.label === 'Shop' && button.style === 3));
  assert.ok(!publicButtons.some((button) => button.label === 'Contact Admin'));
  let applyPanel;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:apply:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}`,
    guildId, user: { id: buyerId },
    reply: async (payload) => { applyPanel = payload; return payload; },
  }, { db });
  let applyModal;
  await handleBusinessSelect({
    customId: panelRows(applyPanel).find((row) => row.components[0].type === 3).components[0].custom_id,
    guildId, user: { id: buyerId }, values: [availableJob.job.job_id],
    showModal: async (modal) => { applyModal = modal; return modal; },
  }, { db });
  assert.ok(applyModal.toJSON().components.length <= 5);

  const listing = businessPublicPayload(db, business.business_id, {
    variables: { guild_id: guildId },
  });
  assertV2Panel(listing);

  const dashboardButtons = panelRows(dashboard).flatMap((row) => row.components);
  const sessionId = dashboardButtons.find((button) => button.custom_id.includes(':jobs'))
    .custom_id.split(':')[4];
  for (const action of ['jobs', 'applications', 'employees', 'shop']) {
    let panel;
    await handleBusinessButton({
      customId: `gv:business:manage:${business.business_id}:${sessionId}:${action}`,
      guildId, user: { id: ownerId },
      reply: async (payload) => { panel = payload; return payload; },
    }, { db });
    assertV2Panel(panel, action !== 'applications');
  }

  const hub = hubPayload(db);
  assertV2Panel(hub);
  const customHub = hubPayload(db, {
    settingsOverride: {
      title: 'Custom Hub',
      description: '',
      fields: [
        { label: 'Create Business', emoji: '🏢', style: 'success', action: 'create' },
        { label: 'Wallet', emoji: '💰', style: 'primary', action: 'wallet' },
      ],
    },
  });
  const customHubButtons = panelRows(customHub).flatMap((row) => row.components);
  assert.deepEqual(customHubButtons.map((button) => button.label), ['Create Business', 'Wallet']);
});

test('business action migration preserves existing actions and enables Contact Admin', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-business-action-migration-'));
  const databasePath = path.join(directory, 'businesses.sqlite');
  let db = createDatabase(databasePath);
  t.after(() => {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const business = createSampleBusiness(db);
  db.exec(`
    CREATE TABLE business_panel_actions_legacy (
      business_id TEXT NOT NULL REFERENCES businesses(business_id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 4),
      label TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '',
      style TEXT NOT NULL DEFAULT 'secondary' CHECK(style IN ('primary', 'secondary', 'success', 'danger')),
      action_type TEXT NOT NULL CHECK(action_type IN ('apply', 'worker', 'shop', 'link')),
      action_value TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(business_id, position)
    );
    INSERT INTO business_panel_actions_legacy
      (business_id, position, label, emoji, style, action_type, action_value)
    SELECT business_id, position, label, emoji, style, action_type, action_value
    FROM business_panel_actions WHERE action_type != 'contact';
    DROP TABLE business_panel_actions;
    ALTER TABLE business_panel_actions_legacy RENAME TO business_panel_actions;
  `);
  db.close();
  db = createDatabase(databasePath);
  const historical = db.prepare(`
    SELECT position, label, action_type FROM business_panel_actions
    WHERE business_id = ? ORDER BY position
  `).all(business.business_id);
  assert.deepEqual(historical.map(({ label, action_type }) => [label, action_type]), [
    ['Apply for a Job', 'apply'],
    ['Worker Panel', 'worker'],
    ['Shop', 'shop'],
  ]);
  assert.equal(db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'business_panel_actions'
  `).get().sql.includes("'contact'"), true);
});

test('Create Business opens a valid Discord modal and hub buttons stay inside the panel', async (t) => {
  const db = createEnvironment(t);
  let modal;
  await handleBusinessButton({
    customId: 'gv:business:create',
    guildId,
    user: { id: ownerId },
    showModal: async (value) => { modal = value; return value; },
  }, { db });
  assert.ok(modal.toJSON().components.length <= 5);

  assert.equal(modal.toJSON().components.length, 5);
  const hub = hubPayload(db);
  assert.equal(hub.components.length, 1);
  assert.equal('embeds' in hub, false);
  assert.match(JSON.stringify(hub.components[0].toJSON()), /Create Business/);
  assert.match(JSON.stringify(hub.components[0].toJSON()), /Manage Business/);
});

test('failed business creation offers a fresh blank form retry', async (t) => {
  const db = createEnvironment(t);
  let failure;
  await handleBusinessModal({
    customId: 'gv:business:modal:create',
    guildId,
    user: { id: ownerId },
    fields: {
      getTextInputValue: (key) => ({
        name: 'Bad Image Business',
        description: '',
        industry: '',
        location: '',
        logo: 'http://example.com/logo.png',
      })[key],
    },
    reply: async (payload) => { failure = payload; return payload; },
  }, { db });
  assert.match(failure.content, /Start Fresh/);
  const retry = panelRows(failure).flatMap((row) => row.components)
    .find((button) => button.label === 'Start Fresh');
  assert.equal(retry.custom_id, 'gv:business:create');

  let freshModal;
  await handleBusinessButton({
    customId: retry.custom_id,
    guildId,
    user: { id: ownerId },
    showModal: async (modal) => { freshModal = modal; return modal; },
  }, { db });
  assert.equal(freshModal.data.title, 'Create a Business');
});

test('business management forms stay within Discord modal limits', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const sessionId = 'a'.repeat(12);
  for (const action of ['edit_profile', 'edit_images', 'fund', 'create_job', 'create_item']) {
    let modal;
    await handleBusinessButton({
      customId: `gv:business:manage:${business.business_id}:${sessionId}:${action}`,
      guildId,
      user: { id: ownerId },
      showModal: async (value) => { modal = value; return value; },
    }, { db });
    const components = modal.toJSON().components;
    assert.ok(components.length > 0, `${action} opens a form`);
    assert.ok(components.length <= 5, `${action} uses no more than five modal fields`);
    if (action === 'create_job') {
      assert.ok(!JSON.stringify(modal.toJSON()).includes('role'), 'job create form does not expose an owner role picker');
    }
  }
});

test('business shop items can be edited and removed without deleting purchase history', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const created = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Starter Pack', description: 'Old details', price: 25, stock: 3,
  });
  assert.equal(created.ok, true, created.error);
  const updated = updateBusinessShopItem(db, {
    businessId: business.business_id,
    ownerId,
    itemId: created.item.item_id,
    name: 'Premium Pack',
    description: 'Updated details',
    price: 50,
    stock: 2,
  });
  assert.equal(updated.ok, true, updated.error);
  assert.equal(updated.item.name, 'Premium Pack');
  assert.equal(updated.item.description, 'Updated details');
  assert.equal(updated.item.price, 50);
  assert.equal(updated.item.stock, 2);

  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  ensureEconomyAccount(db, buyerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 100 WHERE user_id = ?').run(buyerId);
  const purchase = purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId, itemId: created.item.item_id, idempotencyKey: 'history-preserved',
  });
  assert.equal(purchase.ok, true, purchase.error);

  assert.equal(removeBusinessShopItem(db, {
    businessId: business.business_id, ownerId, itemId: created.item.item_id,
  }).ok, true);
  assert.equal(listBusinessShopItems(db, business.business_id, { activeOnly: false }).length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM business_shop_purchases WHERE item_id = ?')
    .get(created.item.item_id).count, 1);
  assert.match(purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId, itemId: created.item.item_id, idempotencyKey: 'removed-item',
  }).error, /no longer in this business shop/);
});

test('business owner shop selection opens edit and delete controls', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const created = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Starter Pack', price: 25, stock: 3,
  });
  assert.equal(created.ok, true, created.error);

  let dashboard;
  await handleBusinessButton({
    customId: 'gv:business:manage',
    guildId,
    user: { id: ownerId },
    reply: async (payload) => { dashboard = payload; return payload; },
  }, { db });
  const dashboardLabels = panelRows(dashboard).flatMap((row) => row.components)
    .map((button) => button.label);
  assert.ok(!dashboardLabels.includes('Edit Listing'));
  assert.ok(dashboardLabels.includes('Open & Announce'));
  assert.ok(!dashboardLabels.includes('Open in Current Session'));
  const sessionId = panelRows(dashboard).flatMap((row) => row.components)
    .find((button) => button.custom_id.includes(':shop')).custom_id.split(':')[4];
  const shopButton = panelRows(dashboard).flatMap((row) => row.components)
    .find((button) => button.label === 'Shop');
  let shop;
  await handleBusinessButton({
    customId: shopButton.custom_id,
    guildId,
    user: { id: ownerId },
    reply: async (payload) => { shop = payload; return payload; },
  }, { db });

  let itemPanel;
  await handleBusinessSelect({
    customId: panelRows(shop).find((row) => row.components[0].type === 3).components[0].custom_id,
    guildId,
    user: { id: ownerId },
    values: [created.item.item_id],
    update: async (payload) => { itemPanel = payload; return payload; },
  }, { db });
  const editButton = panelRows(itemPanel).flatMap((row) => row.components).find((button) => button.label === 'Edit');
  assert.ok(editButton.custom_id.length <= 100);
  let modal;
  await handleBusinessButton({
    customId: editButton.custom_id,
    guildId,
    user: { id: ownerId },
    showModal: async (value) => { modal = value; return value; },
  }, { db });
  let editedShop;
  await handleBusinessModal({
    customId: modal.data.custom_id,
    guildId,
    user: { id: ownerId },
    client: {},
    fields: { getTextInputValue: (key) => ({
      name: 'Updated Pack', description: 'Fresh details', price: '40', stock: '2',
    })[key] },
    reply: async (payload) => { editedShop = payload; return payload; },
  }, { db });
  assert.equal(db.prepare('SELECT name FROM business_shop_items WHERE item_id = ?').get(created.item.item_id).name, 'Updated Pack');

  await handleBusinessSelect({
    customId: panelRows(editedShop).find((row) => row.components[0].type === 3).components[0].custom_id,
    guildId,
    user: { id: ownerId },
    values: [created.item.item_id],
    update: async (payload) => { itemPanel = payload; return payload; },
  }, { db });
  const deleteButton = panelRows(itemPanel).flatMap((row) => row.components).find((button) => button.label === 'Delete');
  let shopAfterDelete;
  await handleBusinessButton({
    customId: deleteButton.custom_id,
    guildId,
    user: { id: ownerId },
    client: {},
    deferUpdate: async () => {},
    editReply: async (payload) => { shopAfterDelete = payload; return payload; },
  }, { db });
  assert.equal(db.prepare('SELECT deleted FROM business_shop_items WHERE item_id = ?').get(created.item.item_id).deleted, 1);
  assert.match(panelText(shopAfterDelete), /Shop item deleted/);
  assert.equal(sessionId.length, 12);
});

test('business edit sessions do not block other owner sessions', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const now = new Date('2027-01-01T00:00:00.000Z');
  const first = acquireBusinessLock(db, {
    lockType: 'edit', businessId: business.business_id, actorId: ownerId, token: 'first-token',
  }, now);
  assert.equal(first.acquired, true);
  assert.equal(acquireBusinessLock(db, {
    lockType: 'edit', businessId: business.business_id, actorId: workerId, token: 'second-token',
  }, new Date(now.getTime() + 1000)).acquired, true);
  assert.equal(releaseBusinessLock(db, {
    lockType: 'edit', businessId: business.business_id, token: 'second-token',
  }), true);
  assert.equal(acquireBusinessLock(db, {
    lockType: 'edit', businessId: business.business_id, actorId: workerId, token: 'second-token',
  }, new Date(now.getTime() + 2000)).acquired, true);
  assert.equal(acquireBusinessLock(db, {
    lockType: 'edit', businessId: business.business_id, actorId: ownerId, token: 'third-token',
  }, new Date(now.getTime() + 11 * 60_000)).acquired, true);
});

test('job applications cannot overfill a position and decisions are one-time', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const job = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Cashier', salary: 25, slots: 1,
  });
  assert.equal(job.ok, true);
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const first = applyForBusinessJob(db, {
    businessId: business.business_id, guildId, jobId: job.job.job_id, applicantId: workerId,
  });
  const secondApplicant = '423456789012345678';
  const second = applyForBusinessJob(db, {
    businessId: business.business_id, guildId, jobId: job.job.job_id, applicantId: secondApplicant,
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(decideBusinessApplication(db, {
    businessId: business.business_id, ownerId, applicationId: first.applicationId, accept: true,
  }).ok, true);
  assert.match(decideBusinessApplication(db, {
    businessId: business.business_id, ownerId, applicationId: second.applicationId, accept: true,
  }).error, /no open positions/);
  assert.match(decideBusinessApplication(db, {
    businessId: business.business_id, ownerId, applicationId: first.applicationId, accept: false,
  }).error, /already been reviewed/);
  assert.equal(businessCounts(db, business.business_id).employees, 1);
});

test('job applications remain available when the business is closed', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const job = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Closed Business Applicant', salary: 25, slots: 1,
  });
  assert.equal(job.ok, true);
  const application = applyForBusinessJob(db, {
    businessId: business.business_id, guildId, jobId: job.job.job_id, applicantId: workerId,
  });
  assert.equal(application.ok, true);
});

test('business payroll charges owner wallet and shop purchases update balances atomically', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const job = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Mechanic', salary: 50, slots: 1,
  });
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const application = applyForBusinessJob(db, {
    businessId: business.business_id, guildId, jobId: job.job.job_id, applicantId: workerId,
  });
  assert.equal(decideBusinessApplication(db, {
    businessId: business.business_id, ownerId, applicationId: application.applicationId, accept: true,
  }).ok, true);
  ensureEconomyAccount(db, ownerId);
  ensureEconomyAccount(db, workerId);
  ensureEconomyAccount(db, buyerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 200 WHERE user_id = ?').run(ownerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 0 WHERE user_id = ?').run(workerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 100 WHERE user_id = ?').run(buyerId);

  assert.equal(fundBusiness(db, {
    businessId: business.business_id, ownerId, amount: 100, idempotencyKey: 'deposit-test',
  }).balance, 100);
  assert.equal(payBusinessEmployee(db, {
    businessId: business.business_id, ownerId, employeeId: workerId, idempotencyKey: 'payroll-test',
  }).amount, 50);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(workerId).wallet_balance, 50);
  assert.deepEqual(
    db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?').get(ownerId),
    { wallet_balance: 50, bank_balance: 0 },
  );
  assert.equal(db.prepare('SELECT balance FROM business_accounts WHERE business_id = ?').get(business.business_id).balance, 100);

  const item = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Repair Kit', price: 20, stock: 2,
  });
  assert.equal(item.ok, true);
  assert.equal(purchaseBusinessItem(db, {
    businessId: business.business_id, guildId: `${guildId}-other`,
    buyerId, itemId: item.item.item_id, quantity: 1, idempotencyKey: 'cross-guild-purchase',
  }).error, 'This item is no longer in this business shop.');
  assert.equal(purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId, itemId: item.item.item_id, quantity: 2, idempotencyKey: 'purchase-test',
  }).total, 40);
  assert.equal(purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId, itemId: item.item.item_id, quantity: 1, idempotencyKey: 'purchase-out-of-stock',
  }).error, 'There is not enough stock to complete that purchase.');
  assert.equal(db.prepare('SELECT balance FROM business_accounts WHERE business_id = ?').get(business.business_id).balance, 140);
  assert.equal(db.prepare('SELECT stock FROM business_shop_items WHERE item_id = ?').get(item.item.item_id).stock, 0);
  assert.equal(businessCounts(db, business.business_id).shopItems, 0);
  assert.equal(listBusinessShopItems(db, business.business_id).length, 0);
});

test('business shop purchase uses wallet then bank and permits owner ratings', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const item = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Starter Tool', price: 10, stock: 2,
  });
  ensureEconomyAccount(db, ownerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 10, bank_balance = 0 WHERE user_id = ?').run(ownerId);
  const ownerPurchase = purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId: ownerId, itemId: item.item.item_id,
    idempotencyKey: 'owner-shop-purchase',
  });
  assert.equal(ownerPurchase.ok, true, ownerPurchase.error);
  ensureEconomyAccount(db, buyerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 3, bank_balance = 20 WHERE user_id = ?').run(buyerId);

  const purchase = purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId, itemId: item.item.item_id,
    idempotencyKey: 'wallet-bank-shop-purchase',
  });
  assert.equal(purchase.ok, true, purchase.error);
  assert.equal(purchase.walletPaid, 3);
  assert.equal(purchase.bankPaid, 7);
  assert.equal(purchase.walletAfter, 0);
  assert.equal(purchase.bankAfter, 13);
  assert.deepEqual(
    db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?').get(buyerId),
    { wallet_balance: 0, bank_balance: 13 },
  );

  const ownerRating = rateBusiness(db, {
    businessId: business.business_id, guildId, userId: ownerId, rating: 5,
  });
  assert.equal(ownerRating.ok, true, ownerRating.error);
  assert.equal(ownerRating.counts.ratingPercent, 100);
  assert.equal(setBusinessRatingStyle(db, {
    businessId: business.business_id, ownerId, style: 'dropdown',
  }).ok, true);
  assert.equal(db.prepare('SELECT rating_style FROM businesses WHERE business_id = ?')
    .get(business.business_id).rating_style, 'dropdown');
});

test('business owner dashboard saves rating style and applies dropdown override', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const sessionId = 'b'.repeat(12);
  let styleMenu;
  await handleBusinessButton({
    customId: `gv:business:manage:${business.business_id}:${sessionId}:rating_style`,
    guildId,
    user: { id: ownerId },
    reply: async (payload) => { styleMenu = payload; return payload; },
  }, { db });
  assert.match(JSON.stringify(styleMenu.components), /gv:business:rating_style/);

  await handleBusinessSelect({
    customId: `gv:business:rating_style:${business.business_id}:${sessionId}`,
    guildId,
    user: { id: ownerId },
    values: ['dropdown'],
    client: { channels: { fetch: async () => null } },
    update: async (payload) => payload,
  }, { db });
  assert.equal(db.prepare('SELECT rating_style FROM businesses WHERE business_id = ?')
    .get(business.business_id).rating_style, 'dropdown');

  let ratingPanel;
  const currentRevision = db.prepare('SELECT revision FROM businesses WHERE business_id = ?')
    .get(business.business_id).revision;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:rate:${currentRevision}`,
    guildId,
    user: { id: ownerId },
    reply: async (payload) => { ratingPanel = payload; return payload; },
  }, { db });
  assert.match(JSON.stringify(ratingPanel.components), /gv:business:rate_select/);
  assert.doesNotMatch(JSON.stringify(ratingPanel.components), /rate_button/);
});

test('shop selection stays in Components V2 and purchase receipts offer five star buttons', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const item = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Test Purchase', price: 10, stock: 100,
  });
  ensureEconomyAccount(db, buyerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 3, bank_balance = 20 WHERE user_id = ?').run(buyerId);

  let confirmation;
  await handleBusinessSelect({
    customId: `gv:business:shop_select:${business.business_id}`,
    guildId,
    user: { id: buyerId },
    values: [item.item.item_id],
    update: async (payload) => { confirmation = payload; return payload; },
    reply: async (payload) => payload,
  }, { db });
  assert.ok(confirmation.flags & MessageFlags.IsComponentsV2);
  assert.equal('embeds' in confirmation, false);
  assert.match(JSON.stringify(confirmation.components), /shop_confirm/);

  let receipt;
  await handleBusinessButton({
    customId: `gv:business:shop_confirm:${business.business_id}:${item.item.item_id}`,
    guildId,
    user: { id: buyerId },
    id: 'shop-confirm-interaction',
    client: {
      users: {
        fetch: async () => ({
          send: async () => ({ id: 'order-message', channelId: 'order-channel' }),
        }),
      },
    },
    update: async (payload) => { receipt = payload; return payload; },
  }, { db });
  assert.ok(receipt.flags & MessageFlags.IsComponentsV2);
  assert.equal('embeds' in receipt, false);
  const purchase = db.prepare('SELECT purchase_id FROM business_shop_purchases WHERE item_id = ?')
    .get(item.item.item_id);
  assert.ok(purchase);

  let ratingPanel;
  await handleBusinessButton({
    customId: `gv:business:purchase:rate:${purchase.purchase_id}`,
    user: { id: buyerId },
    reply: async (payload) => { ratingPanel = payload; return payload; },
  }, { db });
  const ratingButtons = nestedComponents(ratingPanel)
    .filter((component) => component.type === 2 && component.emoji?.name === '⭐');
  assert.deepEqual(ratingButtons.map((button) => button.label), ['1', '2', '3', '4', '5']);
  let ratingConfirmation;
  await handleBusinessButton({
    customId: `gv:business:purchase:rate_button:${purchase.purchase_id}:5`,
    guildId,
    user: { id: buyerId },
    client: { channels: { fetch: async () => null } },
    deferUpdate: async () => {},
    editReply: async (payload) => { ratingConfirmation = payload; return payload; },
  }, { db });
  assert.ok(ratingConfirmation.flags & MessageFlags.IsComponentsV2);
  assert.equal(db.prepare('SELECT rating FROM business_ratings WHERE business_id = ? AND user_id = ?')
    .get(business.business_id, buyerId).rating, 5);
});

test('business shop orders have single-winner fulfillment, announcement claims, and reversible record hiding', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const item = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Test Item', price: 10, stock: 2,
  });
  ensureEconomyAccount(db, buyerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 25 WHERE user_id = ?').run(buyerId);
  const purchase = purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId, itemId: item.item.item_id,
    idempotencyKey: 'business-order-lifecycle',
  });
  assert.equal(purchase.ok, true, purchase.error);
  assert.ok(purchase.purchaseId);

  let hidePrompt;
  await handleBusinessButton({
    customId: `gv:business:purchase:order:hide:${purchase.purchaseId}`,
    user: { id: ownerId },
    update: async (payload) => { hidePrompt = payload; return payload; },
  }, { db });
  assert.ok(hidePrompt.flags & MessageFlags.IsComponentsV2);
  assert.equal('embeds' in hidePrompt, false);

  const fulfillment = fulfillBusinessShopPurchase(db, {
    purchaseId: purchase.purchaseId, actorId: workerId,
  }, '2026-01-01T00:00:00.000Z');
  assert.equal(fulfillment.ok, true);
  assert.equal(fulfillment.purchase.fulfilled_by, workerId);
  assert.equal(fulfillBusinessShopPurchase(db, {
    purchaseId: purchase.purchaseId, actorId: ownerId,
  }).reason, 'already-fulfilled');

  const claim = claimBusinessShopPurchaseAnnouncement(db, {
    purchaseId: purchase.purchaseId,
  }, '2026-01-01T00:01:00.000Z');
  assert.equal(claim.ok, true);
  assert.equal(claimBusinessShopPurchaseAnnouncement(db, {
    purchaseId: purchase.purchaseId,
  }, '2026-01-01T00:02:00.000Z').reason, 'publishing');
  assert.equal(completeBusinessShopPurchaseAnnouncement(db, {
    purchaseId: purchase.purchaseId,
    actorId: ownerId,
    channelId: 'forum-thread',
    messageId: 'purchase-post',
  }, '2026-01-01T00:03:00.000Z').ok, true);
  assert.equal(claimBusinessShopPurchaseAnnouncement(db, {
    purchaseId: purchase.purchaseId,
  }).reason, 'already-published');

  const hidden = hideBusinessShopPurchase(db, {
    purchaseId: purchase.purchaseId, actorId: ownerId,
  }, '2026-01-01T00:04:00.000Z');
  assert.equal(hidden.ok, true);
  assert.equal(hidden.purchase.deleted_by, ownerId);
  assert.equal(getBusinessShopPurchase(db, purchase.purchaseId).announcement_message_id, 'purchase-post');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM business_shop_purchases WHERE purchase_id = ?')
    .get(purchase.purchaseId).count, 1);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(buyerId).wallet_balance, 15);
  const actions = new Set(db.prepare(`
    SELECT action FROM business_audit_log
    WHERE business_id = ? AND action IN (
      'shop_purchase_fulfilled', 'shop_purchase_announced', 'shop_purchase_hidden'
    )
  `).all(business.business_id).map(({ action }) => action));
  assert.deepEqual([...actions].sort(), [
    'shop_purchase_announced',
    'shop_purchase_fulfilled',
    'shop_purchase_hidden',
  ]);
});

test('business purchase confirmation sends a receipt and synchronized owner/worker order panels', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const job = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Shop Worker', salary: 0, slots: 1,
  });
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const application = applyForBusinessJob(db, {
    businessId: business.business_id, guildId, jobId: job.job.job_id, applicantId: workerId,
  });
  assert.equal(decideBusinessApplication(db, {
    businessId: business.business_id, ownerId, applicationId: application.applicationId, accept: true,
  }).ok, true);
  const item = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Starter Pack', price: 10, stock: 2,
  });
  ensureEconomyAccount(db, buyerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 25 WHERE user_id = ?').run(buyerId);

  const sentMessages = new Map();
  const client = {
    users: {
      fetch: async (userId) => ({
        send: async (payload) => {
          const channelId = `dm-${userId}`;
          const id = `order-${userId}`;
          const message = {
            id,
            channelId,
            payload,
            edit: async (nextPayload) => { message.payload = nextPayload; },
          };
          sentMessages.set(`${channelId}:${id}`, message);
          return message;
        },
      }),
    },
    channels: {
      fetch: async (channelId) => ({
        messages: {
          fetch: async (messageId) => sentMessages.get(`${channelId}:${messageId}`),
        },
      }),
    },
  };
  let receipt;
  await handleBusinessButton({
    customId: `gv:business:shop_confirm:${business.business_id}:${item.item.item_id}`,
    guildId,
    id: 'business-purchase-interaction',
    user: { id: buyerId },
    client,
    update: async (payload) => { receipt = payload; },
  }, { db });

  assert.match(panelText(receipt), /Business Shop Purchase/);
  assert.match(panelText(receipt), /Starter Pack/);
  assert.match(panelText(receipt), /Greenville Market/);
  assert.deepEqual(panelRows(receipt).flatMap((row) => row.components)
    .filter((component) => component.type === 2).map((component) => component.label), ['Buy Again', 'Rate Business']);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM business_shop_purchase_notifications')
    .get().count, 2);
  const purchaseId = db.prepare('SELECT purchase_id FROM business_shop_purchases').get().purchase_id;
  const ownerDm = sentMessages.get(`dm-${ownerId}:order-${ownerId}`).payload;
  const workerDm = sentMessages.get(`dm-${workerId}:order-${workerId}`).payload;
  assert.match(panelText(ownerDm), /New Shop Order/);
  assert.match(panelText(workerDm), /New Shop Order/);
  assert.deepEqual(panelRows(ownerDm).flatMap((row) => row.components).map((component) => component.label), ['Open in Discord']);
  assert.deepEqual(panelRows(workerDm).flatMap((row) => row.components).map((component) => component.label), ['Open in Discord']);
  assert.equal(listBusinessShopPurchases(db, business.business_id).length, 1);

  const revision = db.prepare('SELECT revision FROM businesses WHERE business_id = ?')
    .get(business.business_id).revision;
  let workerPanel;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:worker:${revision}`,
    guildId,
    user: { id: workerId },
    reply: async (payload) => { workerPanel = payload; },
  }, { db });
  const ordersButton = panelRows(workerPanel).flatMap((row) => row.components)
    .find((button) => button.label === 'Pending Orders');
  let ordersPanel;
  await handleBusinessButton({
    customId: ordersButton.custom_id,
    guildId,
    user: { id: workerId },
    reply: async (payload) => { ordersPanel = payload; },
  }, { db });
  const orderSelect = nestedComponents(ordersPanel)
    .find((component) => component.type === 3 && component.custom_id.includes('worker_orders_select'));
  assert.ok(orderSelect);
  let workerOrder;
  await handleBusinessSelect({
    customId: orderSelect.custom_id,
    guildId,
    user: { id: workerId },
    values: [purchaseId],
    update: async (payload) => { workerOrder = payload; },
  }, { db });
  const fulfillButton = panelRows(workerOrder).flatMap((row) => row.components)
    .find((button) => button.label === 'Fulfill Order');
  assert.ok(fulfillButton);
  await handleBusinessButton({
    customId: fulfillButton.custom_id,
    guildId,
    user: { id: workerId },
    client,
    message: { id: 'ephemeral-worker-order-panel' },
    update: async (payload) => { workerPanel = payload; },
  }, { db });
  assert.match(panelText(workerPanel), /Fulfilled by/);
  assert.match(panelText(sentMessages.get(`dm-${ownerId}:order-${ownerId}`).payload), /New Shop Order/);
  assert.match(panelText(sentMessages.get(`dm-${workerId}:order-${workerId}`).payload), /New Shop Order/);
  assert.equal(getBusinessShopPurchase(db, purchaseId).fulfilled_by, workerId);
});

test('configured management admins can open another business worker panel', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const managementRoleId = '423456789012345678';
  setConfigValue(db, 'role_management', [managementRoleId]);
  const revision = db.prepare('SELECT revision FROM businesses WHERE business_id = ?')
    .get(business.business_id).revision;
  let panel;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:worker:${revision}`,
    guildId,
    guild: { ownerId },
    member: { id: workerId, roles: { cache: new Map([[managementRoleId, { name: 'Management' }]]) } },
    user: { id: workerId },
    reply: async (payload) => { panel = payload; },
  }, { db });
  assert.match(panelText(panel), /Worker Panel/);
});

test('fulfilled purchases publish once in the business forum and ratings refresh both public posts', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const item = createBusinessShopItem(db, {
    businessId: business.business_id, ownerId, name: 'Public Test Item', price: 10, stock: 2,
  });
  ensureEconomyAccount(db, buyerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 20 WHERE user_id = ?').run(buyerId);
  const purchase = purchaseBusinessItem(db, {
    businessId: business.business_id, guildId, buyerId, itemId: item.item.item_id,
    idempotencyKey: 'business-public-purchase',
  });
  assert.equal(purchase.ok, true, purchase.error);
  assert.equal(fulfillBusinessShopPurchase(db, {
    purchaseId: purchase.purchaseId, actorId: ownerId,
  }).ok, true);

  const forumId = 'forum-channel';
  const threadId = 'business-thread';
  const starter = {
    id: 'listing-starter',
    author: { id: 'bot-user' },
    edit: async (payload) => { starter.payload = payload; },
  };
  const announcementMessages = new Map();
  const thread = {
    id: threadId,
    parentId: forumId,
    guildId,
    send: async (payload) => {
      const message = {
        id: 'purchase-announcement',
        payload,
        edit: async (nextPayload) => { message.payload = nextPayload; },
      };
      announcementMessages.set(message.id, message);
      return message;
    },
    fetchStarterMessage: async () => starter,
    messages: {
      fetch: async (messageId) => announcementMessages.get(messageId),
    },
  };
  const forum = { id: forumId, type: ChannelType.GuildForum, guildId };
  const client = {
    user: { id: 'bot-user' },
    channels: {
      fetch: async (channelId) => channelId === forumId ? forum : thread,
    },
  };
  setConfigValue(db, 'BUSINESS_LISTING_FORUM_ID', forumId);
  db.prepare(`
    UPDATE businesses SET public_channel_id = ?, public_thread_id = ?, public_message_id = ?
    WHERE business_id = ?
  `).run(forumId, threadId, starter.id, business.business_id);

  const published = await publishBusinessPurchaseAnnouncement(client, db, purchase.purchaseId, ownerId);
  assert.equal(published.ok, true, published.error);
  assert.equal(announcementMessages.size, 1);
  const publicPost = announcementMessages.get('purchase-announcement');
  assert.match(panelText(publicPost.payload), new RegExp(`<@${buyerId}>`));
  assert.deepEqual(publicPost.payload.allowedMentions.users, [buyerId]);
  assert.equal(getBusinessShopPurchase(db, purchase.purchaseId).announcement_status, 'published');
  assert.equal((await publishBusinessPurchaseAnnouncement(client, db, purchase.purchaseId, ownerId)).ok, false);
  assert.equal(announcementMessages.size, 1);

  let ratingPanel;
  await handleBusinessButton({
    customId: `gv:business:purchase:rate:${purchase.purchaseId}`,
    guildId,
    user: { id: buyerId },
    reply: async (payload) => { ratingPanel = payload; },
  }, { db });
  const ratingButton = panelRows(ratingPanel).flatMap((row) => row.components)
    .find((component) => component.type === 2 && component.label === '5');
  let ratingReceipt;
  await handleBusinessButton({
    customId: ratingButton.custom_id,
    guildId,
    user: { id: buyerId },
    client,
    deferUpdate: async () => {},
    editReply: async (payload) => { ratingReceipt = payload; },
  }, { db });
  assert.match(panelText(ratingReceipt), /Thanks for rating Greenville Market/);
  assert.match(panelText(ratingReceipt), /⭐⭐⭐⭐⭐/);
  assert.match(panelText(publicPost.payload), /Rating:/);
  assert.match(panelText(starter.payload), /⭐⭐⭐⭐⭐/);
});

test('business payroll falls back to owner bank, is idempotent, and rejects insufficient funds without debiting', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const job = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Barista', salary: 75, slots: 1,
  });
  assert.equal(setBusinessStatus(db, {
    businessId: business.business_id, guildId, ownerId, status: 'open',
  }).ok, true);
  const application = applyForBusinessJob(db, {
    businessId: business.business_id, guildId, jobId: job.job.job_id, applicantId: workerId,
  });
  assert.equal(decideBusinessApplication(db, {
    businessId: business.business_id, ownerId, applicationId: application.applicationId, accept: true,
  }).ok, true);
  ensureEconomyAccount(db, ownerId);
  ensureEconomyAccount(db, workerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 25, bank_balance = 50 WHERE user_id = ?').run(ownerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 10 WHERE user_id = ?').run(workerId);

  const sessionId = 'a'.repeat(12);
  assert.equal(acquireBusinessLock(db, {
    lockType: 'edit', businessId: business.business_id, actorId: ownerId, token: sessionId,
  }).acquired, true);
  let confirmation;
  await handleBusinessSelect({
    customId: `gv:business:pay_employee:${business.business_id}:${sessionId}`,
    guildId,
    user: { id: ownerId },
    values: [workerId],
    update: async (payload) => { confirmation = payload; return payload; },
  }, { db });
  const confirmButtonId = panelRows(confirmation)[0].components[0].custom_id;
  assert.ok(confirmButtonId.length <= 100);
  let paymentResponse;
  const clickConfirm = () => handleBusinessButton({
    customId: confirmButtonId,
    guildId,
    user: { id: ownerId },
    update: async (payload) => { paymentResponse = payload; return payload; },
  }, { db });
  await clickConfirm();
  assert.match(panelText(paymentResponse), /Paycheck sent/);
  assert.match(panelText(paymentResponse), /Used 25 from your wallet and 50 from your bank/);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(workerId).wallet_balance, 85);
  assert.deepEqual(
    db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?').get(ownerId),
    { wallet_balance: 0, bank_balance: 0 },
  );
  assert.equal(db.prepare('SELECT total_transferred FROM economy_accounts WHERE user_id = ?').get(ownerId).total_transferred, 75);
  assert.equal(db.prepare('SELECT balance FROM business_accounts WHERE business_id = ?').get(business.business_id).balance, 0);

  await clickConfirm();
  assert.match(panelText(paymentResponse), /already processed/);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(workerId).wallet_balance, 85);
  assert.equal(db.prepare('SELECT total_transferred FROM economy_accounts WHERE user_id = ?').get(ownerId).total_transferred, 75);

  db.prepare('UPDATE economy_accounts SET wallet_balance = 10, bank_balance = 20 WHERE user_id = ?').run(ownerId);
  const insufficient = payBusinessEmployee(db, {
    businessId: business.business_id, ownerId, employeeId: workerId, idempotencyKey: 'insufficient-paycheck',
  });
  assert.equal(insufficient.ok, false);
  assert.match(insufficient.error, /wallet has 10 and bank has 20.*Add 45/);
  assert.deepEqual(
    db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?').get(ownerId),
    { wallet_balance: 10, bank_balance: 20 },
  );
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(workerId).wallet_balance, 85);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM business_ledger WHERE type = 'payroll'").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type IN ('business_salary_paid', 'business_salary')").get().count, 2);
});

test('pay all employees charges the owner and credits every active employee once', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const secondEmployeeId = '223456789012345679';
  const firstJob = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Cashier', salary: 30, slots: 1,
  });
  const secondJob = createBusinessJob(db, {
    businessId: business.business_id, ownerId, title: 'Stock', salary: 20, slots: 1,
  });
  db.prepare(`
    INSERT INTO business_applications (application_id, business_id, job_id, applicant_id, message, status, created_at, updated_at)
    VALUES ('pay-all-app-1', ?, ?, ?, '', 'accepted', ?, ?)
  `).run(business.business_id, firstJob.job.job_id, workerId, '2026-01-01', '2026-01-01');
  db.prepare(`
    INSERT INTO business_employees (business_id, user_id, job_id, status, joined_at, updated_at)
    VALUES (?, ?, ?, 'active', ?, ?)
  `).run(business.business_id, workerId, firstJob.job.job_id, '2026-01-01', '2026-01-01');
  db.prepare(`
    INSERT INTO business_applications (application_id, business_id, job_id, applicant_id, message, status, created_at, updated_at)
    VALUES ('pay-all-app-2', ?, ?, ?, '', 'accepted', ?, ?)
  `).run(business.business_id, secondJob.job.job_id, secondEmployeeId, '2026-01-01', '2026-01-01');
  db.prepare(`
    INSERT INTO business_employees (business_id, user_id, job_id, status, joined_at, updated_at)
    VALUES (?, ?, ?, 'active', ?, ?)
  `).run(business.business_id, secondEmployeeId, secondJob.job.job_id, '2026-01-01', '2026-01-01');
  ensureEconomyAccount(db, ownerId);
  ensureEconomyAccount(db, workerId);
  ensureEconomyAccount(db, secondEmployeeId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 50, bank_balance = 0 WHERE user_id = ?').run(ownerId);
  const paid = payAllBusinessEmployees(db, {
    businessId: business.business_id,
    ownerId,
    idempotencyKey: 'pay-all-test',
  });
  assert.equal(paid.ok, true, paid.error);
  assert.equal(paid.total, 50);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(workerId).wallet_balance, 30);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(secondEmployeeId).wallet_balance, 20);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(ownerId).wallet_balance, 0);
});

test('ratings allow one review per user and public panels render business variables and V2 media', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  assert.equal(saveBusinessCustomFields(db, {
    businessId: business.business_id,
    ownerId,
    fields: [{ label: 'Delivery Area', value: 'Downtown Greenville' }],
  }).ok, true);
  assert.equal(rateBusiness(db, {
    businessId: business.business_id, guildId, userId: workerId, rating: 5,
  }).counts.ratingPercent, 100);
  const duplicate = rateBusiness(db, {
    businessId: business.business_id, guildId, userId: workerId, rating: 4,
  });

  test('owner header banner persists separately from logo and renders in public listing', (t) => {
    const db = createEnvironment(t);
    const business = createSampleBusiness(db);
    const bannerUrl = 'https://example.com/owner-header.png';
    const logoUrl = 'https://example.com/owner-logo.png';
    const saved = updateBusinessProfile(db, {
      businessId: business.business_id,
      guildId,
      ownerId,
      expectedRevision: business.revision,
      bannerUrl,
      logoUrl,
    });
    assert.equal(saved.ok, true, saved.error);
    const current = getBusiness(db, business.business_id, guildId);
    assert.equal(current.banner_url, bannerUrl);
    assert.equal(current.logo_url, logoUrl);
    const listing = businessPublicPayload(db, business.business_id, {
      variables: { guild_id: guildId },
    });
    assert.match(JSON.stringify(listing.components[0].toJSON()), /owner-header\.png/);
    assert.match(JSON.stringify(listing.components[0].toJSON()), /owner-logo\.png/);
  });

  test('business banner position top or bottom is rendered separately from logo', (t) => {
    const db = createEnvironment(t);
    const business = createSampleBusiness(db);
    assert.equal(updateBusinessProfile(db, {
      businessId: business.business_id,
      guildId,
      ownerId,
      expectedRevision: business.revision,
      bannerPosition: 'bottom',
    }).ok, true);
    const listing = businessPublicPayload(db, business.business_id, { variables: { guild_id: guildId } });
    const container = listing.components[0].toJSON();
    const mediaIndex = container.components.findIndex((component) => component.type === 12);
    const titleIndex = container.components.findIndex((component) => component.type === 10 && component.content.startsWith('## '));
    const infoIndex = container.components.findIndex((component) => component.type === 9);
    assert.ok(mediaIndex > infoIndex, 'bottom banner appears after business information');
    assert.ok(titleIndex < infoIndex, 'title and information remain before bottom banner');
    assert.match(JSON.stringify(container.components[infoIndex]), /logo\.png/);
  });

  test('forum listing starter keeps owner header and separate logo thumbnail', (t) => {
    const db = createEnvironment(t);
    const business = createSampleBusiness(db);
    const bannerUrl = 'https://example.com/forum-header.png';
    const logoUrl = 'https://example.com/forum-logo.png';
    const saved = updateBusinessProfile(db, {
      businessId: business.business_id,
      guildId,
      ownerId,
      expectedRevision: business.revision,
      bannerUrl,
      logoUrl,
    });
    assert.equal(saved.ok, true, saved.error);
    const payload = businessPublicPayload(db, business.business_id, { variables: { guild_id: guildId } });
    const serialized = JSON.stringify(payload.components[0].toJSON());
    assert.match(serialized, /forum-header\.png/);
    assert.match(serialized, /forum-logo\.png/);
    assert.equal((serialized.match(/forum-header\.png/g) ?? []).length, 1);
  });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /already rated/i);

  const current = db.prepare('SELECT * FROM businesses WHERE business_id = ?').get(business.business_id);
  const updated = updateBusinessProfile(db, {
    businessId: business.business_id,
    guildId,
    ownerId,
    expectedRevision: current.revision,
    name: 'Greenville Market Updated',
    description: 'Updated business description.',
    industry: 'Updated Retail',
    location: 'North Greenville',
    customInfo: 'Parking is available.',
    bannerUrl: 'https://example.com/updated-banner.png',
    logoUrl: 'https://example.com/updated-logo.png',
  });
  assert.equal(updated.ok, true, updated.error);
  const variables = businessVariables(db, updated.business);
  assert.equal(variables.business_id, business.business_id);
  assert.equal(variables.business_name, 'Greenville Market Updated');
  assert.equal(variables.business_desc, 'Updated business description.');
  assert.equal(variables.business_description, 'Updated business description.');
  assert.equal(variables.business_industry, 'Updated Retail');
  assert.equal(variables.business_location, 'North Greenville');
  assert.equal(variables.business_owner, `<@${ownerId}>`);
  assert.equal(variables.business_owner_id, ownerId);
  assert.equal(variables.business_employee_count, '0');
  assert.equal(variables.business_open_job_count, '0');
  assert.equal(variables.business_custom_delivery_area, 'Downtown Greenville');
  assert.equal(variables.business_custom_info, 'Parking is available.');
  assert.equal(variables.business_banner_url, 'https://example.com/updated-banner.png');
  assert.equal(variables.business_logo_url, 'https://example.com/updated-logo.png');
  assert.equal(variables.business_shop_item_count, '0');
  assert.equal(variables.business_rating_percent, '100');
  assert.equal(variables.business_rating_stars, '⭐⭐⭐⭐⭐ (5.0/5)');
  assert.equal(variables.business_rating_count, '1');
  assert.equal(variables.business_status, 'Closed');
  const settings = {
    ...panelEditor.getPanelEditorConfig(db, 'business_listing'),
    title: '{{business_name}} / {{business_id}}',
    description: [
      '{{business_desc}}',
      '{{business_description}}',
      '{{business_industry}}',
      '{{business_location}}',
      '{{business_owner}}',
      '{{business_owner_id}}',
      '{{business_employee_count}}',
      '{{business_open_job_count}}',
      '{{business_rating_percent}}',
      '{{business_rating_stars}}',
      '{{business_rating_count}}',
      '{{business_status}}',
      '{{business_banner_url}}',
      '{{business_logo_url}}',
      '{{business_custom_info}}',
      '{{business_shop_item_count}}',
      '{{business_custom_delivery_area}}',
    ].join(' | '),
    authorText: 'Owner ID: {{business_owner_id}}',
    footerText: 'Listing for {{business_name}}',
  };
  const listing = businessPublicPayload(db, business.business_id, {
    variables: { guild_id: guildId },
    settingsOverride: settings,
    includeVariableGuide: true,
  });
  const serializedListing = listing.components[0].toJSON();
  assert.equal(listing.flags, 32768);
  assert.equal('embeds' in listing, false);
  const components = serializedListing.components;
  const serializedComponents = JSON.stringify(serializedListing);
  const mediaIndices = components.reduce((indices, component, index) => {
    if (component.type === 12) indices.push(index);
    return indices;
  }, []);
  const titleIndex = components.findIndex((component) => component.type === 10 && component.content.startsWith('## '));
  const bodyIndex = components.findIndex((component) => component.type === 10 && component.content.includes('Updated business description.'));
  const businessInfoIndex = components.findIndex((component) => component.type === 9);
  const buttonIndex = components.findIndex((component) => component.type === 1);
  assert.equal(mediaIndices.length, 1);
  assert.equal(mediaIndices[0], 0);
  assert.match(JSON.stringify(components[mediaIndices[0]]), /updated-banner\.png/);
  assert.doesNotMatch(JSON.stringify(components[mediaIndices[0]]), /updated-logo\.png/);
  assert.equal(titleIndex, 1);
  assert.equal(components[titleIndex + 1].type, 14);
  assert.ok(bodyIndex > titleIndex);
  assert.equal(components[bodyIndex + 1].type, 14);
  assert.ok(businessInfoIndex > bodyIndex);
  assert.match(JSON.stringify(components[businessInfoIndex]), /https:\/\/example\.com\/updated-logo\.png/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /Updated Retail/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /North Greenville/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /100%/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /Delivery Area|Downtown Greenville/);
  assert.ok(businessInfoIndex < buttonIndex);
  assert.equal(components[buttonIndex - 1].type, 14);
  const forumListing = businessPublicPayload(db, business.business_id, {
    variables: { guild_id: guildId },
    settingsOverride: settings,
    forumLogoCover: true,
  });
  const forumSerialized = forumListing.components[0].toJSON();
  const forumComponents = forumSerialized.components;
  const forumMediaIndices = forumComponents.reduce((indices, component, index) => {
    if (component.type === 12) indices.push(index);
    return indices;
  }, []);
  const forumInfoIndex = forumComponents.findIndex((component) => component.type === 9);
  assert.deepEqual(forumMediaIndices, [0]);
  assert.match(JSON.stringify(forumComponents[forumMediaIndices[0]]), /updated-banner\.png/);
  assert.doesNotMatch(JSON.stringify(forumComponents[forumMediaIndices[0]]), /updated-logo\.png/);
  assert.equal(forumComponents.filter((component) => component.type === 12).length, 1);
  assert.match(JSON.stringify(forumComponents[forumInfoIndex]), /attachment:\/\/business-logo\.png/);
  assert.match(JSON.stringify(forumComponents[forumInfoIndex]), /North Greenville/);
  assert.match(JSON.stringify(forumListing.components[0].toJSON()), /Parking is available/);
  assert.match(serializedComponents, /Listing for Greenville Market Updated/);
  assert.doesNotMatch(JSON.stringify(components[businessInfoIndex]), /\{\{business_/);
  const hub = hubPayload(db);
  assert.doesNotThrow(() => JSON.stringify(hub));
  assert.match(JSON.stringify(hub), /Create Business/);
  assert.doesNotMatch(JSON.stringify(hub), /Create a Business/);
  assert.ok(panelEditor.panelDefinitions.business_hub);
  assert.ok(panelEditor.panelDefinitions.business_listing);
  const editorPreview = panelEditor.editorPreview({
    draft_id: 'a'.repeat(32),
    panel_key: 'business_listing',
    data: { ...panelEditor.getPanelEditorConfig(db, 'business_listing'), currentBusinessId: business.business_id },
  }, db);
  assert.equal(editorPreview.flags, 32768);
  assert.ok(editorPreview.components.length <= 10);
  assert.equal('content' in editorPreview, false);
  assert.match(JSON.stringify(editorPreview), /\{\{business_id\}\}/);
  assert.match(JSON.stringify(editorPreview), /\{\{business_desc\}\}/);
  assert.match(JSON.stringify(editorPreview), /\{\{business_shop_item_count\}\}/);
  assert.doesNotThrow(() => JSON.stringify(editorPreview));
  return panelEditor.renderPanelPayload(db, 'business_listing', {}, { business_id: business.business_id })
    .then((editorListing) => {
      assert.equal(editorListing.flags, 32768);
      assert.match(JSON.stringify(editorListing), /Greenville Market Updated/);
      assert.match(JSON.stringify(editorListing), /updated-logo\.png/);
    });
});

test('Open Announcement is a separate variable-driven panel and stale listing buttons are rejected', async (t) => {
    const db = createEnvironment(t);
    const business = createSampleBusiness(db);
    const openPanel = businessOpenPayload(db, business, 'Quick Start', { includeVariableGuide: true });
    const noLogoOpenPanel = businessOpenPayload(db, { ...business, logo_url: '' }, 'Quick Start');
    assert.doesNotThrow(() => JSON.stringify(noLogoOpenPanel.components.map((component) => component.toJSON())));
    assert.doesNotMatch(JSON.stringify(noLogoOpenPanel.components), /"type":9/);
    assert.equal(openPanel.flags, 32768);
    const serialized = JSON.stringify(openPanel.components[0].toJSON());
    assert.match(serialized, /Greenville Market is Closed/);
    assert.match(serialized, /Quick Start/);
    assert.match(serialized, /business_session_name/);
    assert.match(serialized, /logo\.png/);
    assert.match(serialized, /View Listing/);
    assert.match(serialized, /Shop/);
    assert.doesNotMatch(serialized, /"label":"Apply"/);

    const listing = businessPublicPayload(db, business.business_id, { variables: { guild_id: guildId } });
    const staleButton = panelRows(listing).flatMap((row) => row.components)
      .find((button) => button.custom_id?.includes(':action:'));
    assert.ok(staleButton);
    assert.equal(setBusinessStatus(db, {
      businessId: business.business_id, guildId, ownerId, status: 'open',
    }).ok, true);
    let staleReply;
    await handleBusinessButton({
      customId: staleButton.custom_id,
      guildId,
      user: { id: buyerId },
      reply: async (payload) => { staleReply = payload; return payload; },
    }, { db });
    assert.match(staleReply.content, /out of date.*latest listing/i);
});

test('Open & Announce publishes the configured open panel with active-session variables', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const sessionName = 'Quick Start';
  const channelId = '723456789012345678';
  const posted = [];
  const channel = {
    id: channelId,
    guildId,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    send: async (payload) => {
      posted.push(payload);
      return { id: 'open-announcement-message' };
    },
  };
  db.prepare(`
    INSERT INTO sessions (name, host_id, host_name, started_at, status)
    VALUES (?, ?, ?, ?, 'active')
  `).run(sessionName, ownerId, 'Business Owner', new Date().toISOString());
  setConfigValue(db, 'BUSINESS_OPEN_ALERT_CHANNEL_ID', channelId);

  let dashboard;
  await handleBusinessButton({
    customId: `gv:business:manage:${business.business_id}:${'a'.repeat(12)}:toggle_status`,
    guildId,
    user: { id: ownerId },
    client: { channels: { fetch: async (id) => id === channelId ? channel : null } },
    deferUpdate: async () => {},
    editReply: async (payload) => { dashboard = payload; return payload; },
  }, { db });

  assert.equal(posted.length, 1);
  assert.equal(posted[0].flags, 32768);
  const announcement = JSON.stringify(posted[0].components[0].toJSON());
  assert.match(announcement, /Greenville Market/);
  assert.match(announcement, new RegExp(sessionName));
  assert.doesNotMatch(announcement, /A neighborhood store\./);
  assert.match(panelText(dashboard), /open announcement was posted to the configured channel/i);
  assert.equal(db.prepare('SELECT channel_id FROM business_open_announcements WHERE message_id = ?')
    .get('open-announcement-message').channel_id, channelId);
});

test('Open & Announce posts to its configured channel even when no RP session is active', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const channelId = '723456789012345680';
  const posted = [];
  const channel = {
    id: channelId,
    guildId,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    send: async (payload) => {
      posted.push(payload);
      return { id: 'open-without-session' };
    },
  };
  setConfigValue(db, 'BUSINESS_OPEN_ALERT_CHANNEL_ID', channelId);
  let dashboard;
  await handleBusinessButton({
    customId: `gv:business:manage:${business.business_id}:${'a'.repeat(12)}:open_in_session`,
    guildId,
    user: { id: ownerId },
    client: { channels: { fetch: async (id) => id === channelId ? channel : null } },
    deferUpdate: async () => {},
    editReply: async (payload) => { dashboard = payload; return payload; },
  }, { db });

  assert.equal(posted.length, 1);
  assert.match(JSON.stringify(posted[0].components[0].toJSON()), /the current RP session/);
  assert.match(panelText(dashboard), /announced to the configured channel/i);
});

test('Open & Announce never falls back to the Business Hub when its alert channel is unset', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  db.prepare(`
    INSERT INTO sessions (name, host_id, host_name, started_at, status)
    VALUES ('Quick Start', ?, 'Business Owner', ?, 'active')
  `).run(ownerId, new Date().toISOString());
  const hubId = '723456789012345679';
  setConfigValue(db, 'BUSINESS_HUB_PANEL_CHANNEL_ID', hubId);
  const fetched = [];
  let dashboard;

  await handleBusinessButton({
    customId: `gv:business:manage:${business.business_id}:${'a'.repeat(12)}:open_in_session`,
    guildId,
    user: { id: ownerId },
    client: { channels: { fetch: async (id) => { fetched.push(id); return null; } } },
    deferUpdate: async () => {},
    editReply: async (payload) => { dashboard = payload; return payload; },
  }, { db });

  assert.deepEqual(fetched, []);
  assert.match(panelText(dashboard), /Business open announcements channel with `\/staffconfig channel`/i);
});

test('business owner confirms bankruptcy by exact name and removes linked public content', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const sessionId = 'a'.repeat(12);
  const forumId = '523456789012345678';
  const threadId = 'business-thread-to-delete';
  const alertChannelId = '723456789012345678';
  db.prepare(`
    UPDATE businesses
    SET public_channel_id = ?, public_thread_id = ?, public_message_id = ?
    WHERE business_id = ?
  `).run(forumId, threadId, 'forum-starter', business.business_id);
  db.prepare(`
    INSERT INTO business_open_announcements (message_id, business_id, channel_id, created_at)
    VALUES ('announcement-to-delete', ?, ?, ?)
  `).run(business.business_id, alertChannelId, new Date().toISOString());

  let modal;
  await handleBusinessButton({
    customId: `gv:business:manage:${business.business_id}:${sessionId}:bankruptcy`,
    guildId,
    user: { id: ownerId },
    showModal: async (payload) => { modal = payload; return payload; },
  }, { db });
  assert.match(modal.data.title, /File Business Bankruptcy/);

  let invalidResponse;
  await handleBusinessModal({
    customId: modal.data.custom_id,
    guildId,
    user: { id: ownerId },
    fields: { getTextInputValue: () => 'Wrong name' },
    reply: async (payload) => { invalidResponse = payload; return payload; },
  }, { db });
  assert.match(invalidResponse.content, /did not match/i);
  assert.ok(db.prepare('SELECT 1 FROM businesses WHERE business_id = ?').get(business.business_id));

  const deleted = { announcement: false, thread: false };
  const announcement = {
    author: { id: '623456789012345678' },
    delete: async () => { deleted.announcement = true; },
  };
  const alertChannel = { messages: { fetch: async () => announcement } };
  const thread = {
    parentId: forumId,
    delete: async () => { deleted.thread = true; },
  };
  let response;
  let deferred = true;
  let deferCalls = 0;
  await handleBusinessModal({
    customId: modal.data.custom_id,
    guildId,
    user: { id: ownerId },
    client: {
      user: { id: '623456789012345678' },
      channels: {
        fetch: async (id) => id === threadId ? thread : id === alertChannelId ? alertChannel : null,
      },
    },
    fields: { getTextInputValue: () => business.name },
    deferred: true,
    deferReply: async () => { deferCalls += 1; },
    editReply: async (payload) => { response = payload; return payload; },
  }, { db });

  assert.equal(deferred, true);
  assert.equal(deferCalls, 0);
  assert.deepEqual(deleted, { announcement: true, thread: true });
  assert.match(response.content, /filed for bankruptcy/i);
  assert.equal(db.prepare('SELECT 1 FROM businesses WHERE business_id = ?').get(business.business_id), undefined);
});

test('business listings publish the complete listing as the forum starter and refresh it in place', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const forumId = '523456789012345678';
  const botId = '623456789012345678';
  let createdPayload;
  let editedStarterPayload;
  const starterMessage = {
    id: 'business-forum-starter',
    author: { id: botId },
    edit: async (payload) => {
      editedStarterPayload = payload;
      return payload;
    },
  };
  const thread = {
    id: 'business-forum-thread',
    parentId: forumId,
    fetchStarterMessage: async () => starterMessage,
    messages: { fetch: async () => null },
  };
  const forum = {
    id: forumId,
    guildId,
    type: ChannelType.GuildForum,
    threads: {
      create: async (options) => {
        createdPayload = options.message;
        assert.equal(options.message.files[0].attachment, 'https://example.com/logo.png');
        assert.notEqual(options.message.files[0].attachment, 'https://example.com/banner.png');
        assert.match(JSON.stringify(options.message.components[0].toJSON()), /attachment:\/\/business-logo\.png/);
        assert.match(JSON.stringify(options.message.components[0].toJSON()), /banner\.png/);
        return thread;
      },
    },
  };
  const client = {
    user: { id: botId },
    channels: {
      fetch: async (id) => {
        if (id === forumId) return forum;
        if (id === 'business-forum-thread') return thread;
        return null;
      },
    },
  };
  setConfigValue(db, 'BUSINESS_LISTING_FORUM_ID', forumId);

  const published = await publishBusinessPanel(client, db, business.business_id, guildId);
  assert.equal(published.ok, true);
  assert.equal(published.updated, false);
  assert.match(JSON.stringify(createdPayload.components[0].toJSON()), /Greenville Market/);
  assert.match(JSON.stringify(createdPayload.components[0].toJSON()), /attachment:\/\/business-logo\.png/);
  assert.match(JSON.stringify(createdPayload.components[0].toJSON()), /A neighborhood store\./);
  assert.equal(db.prepare('SELECT public_message_id FROM businesses WHERE business_id = ?')
    .get(business.business_id).public_message_id, 'business-forum-starter');

  const changed = updateBusinessProfile(db, {
    businessId: business.business_id,
    guildId,
    ownerId,
    expectedRevision: business.revision,
    name: 'Updated Forum Market',
    description: 'The current public profile description.',
    logoUrl: 'https://example.com/refreshed-logo.png',
  });

  test('refreshing the listing template publishes businesses that do not have a forum thread yet', async (t) => {
    const db = createEnvironment(t);
    const business = createSampleBusiness(db);
    const forumId = '523456789012345679';
    const botId = '623456789012345678';
    const published = [];
    const thread = {
      id: 'thread-1',
      parentId: forumId,
      fetchStarterMessage: async () => ({ id: 'thread-1-starter', author: { id: botId } }),
      send: async (message) => {
        published.push({ reply: message });
        return { id: 'listing-reply' };
      },
    };
    const forum = {
      id: forumId,
      guildId,
      type: ChannelType.GuildForum,
      threads: {
        create: async ({ name, message }) => {
          published.push({ name, message });
          return thread;
        },
      },
    };
    const client = {
      user: { id: botId },
      channels: { fetch: async (id) => id === forumId ? forum : null },
    };
    setConfigValue(db, 'BUSINESS_LISTING_FORUM_ID', forumId);

    const result = await refreshBusinessListings(client, db, guildId);
    assert.equal(result.total, 1);
    assert.equal(result.published, 1);
    assert.equal(result.failed, 0);
    assert.equal(published[0].name, business.name);
    assert.match(JSON.stringify(published[0].message.components[0].toJSON()), /A neighborhood store\./);
  });
  assert.equal(changed.ok, true, changed.error);
  const refreshed = await refreshBusinessListings(client, db, guildId);
  assert.equal(refreshed.total, 1);
  assert.equal(refreshed.updated, 1);
  assert.equal(refreshed.failed, 0);
  assert.equal(editedStarterPayload.files[0].attachment, 'https://example.com/refreshed-logo.png');
  assert.notEqual(editedStarterPayload.files[0].attachment, 'https://example.com/banner.png');
  assert.match(JSON.stringify(editedStarterPayload.components[0].toJSON()), /attachment:\/\/business-logo\.png/);
  const refreshedListing = JSON.stringify(editedStarterPayload.components[0].toJSON());
  assert.match(refreshedListing, /Updated Forum Market/);
  assert.match(refreshedListing, /The current public profile description\./);
  assert.equal(refreshed.results[0].threadId, 'business-forum-thread');
});

test('business deposit respects the shared 50B economy cap', (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  ensureEconomyAccount(db, ownerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 50000000000 WHERE user_id = ?').run(ownerId);
  assert.equal(fundBusiness(db, {
    businessId: business.business_id,
    ownerId,
    amount: 50000000000,
    idempotencyKey: 'maximum-deposit',
  }).ok, true);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 1 WHERE user_id = ?').run(ownerId);
  assert.equal(fundBusiness(db, {
    businessId: business.business_id,
    ownerId,
    amount: 1,
    idempotencyKey: 'over-cap-deposit',
  }).error, 'That deposit would exceed the business account limit.');
});
