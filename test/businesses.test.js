const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ChannelType } = require('discord.js');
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
  decideBusinessApplication,
  fundBusiness,
  listBusinessShopItems,
  payBusinessEmployee,
  purchaseBusinessItem,
  rateBusiness,
  releaseBusinessLock,
  removeBusinessShopItem,
  saveBusinessCustomFields,
  setBusinessStatus,
  updateBusinessShopItem,
  updateBusinessProfile,
} = require('../src/services/businesses');
const {
  businessPublicPayload,
  businessOpenPayload,
  businessForumThumbnailPayload,
  businessVariables,
  handleBusinessButton,
  handleBusinessModal,
  handleBusinessSelect,
  hubPayload,
  publishBusinessPanel,
  refreshBusinessListings,
  parseBusinessActions,
  saveBusinessActions,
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
  let confirmPrompt;
  await handleBusinessButton({
    customId: 'gv:business:demo',
    guildId,
    user: { id: workerId },
    reply: async (payload) => { confirmPrompt = payload; return payload; },
  }, { db });
  assert.match(panelText(confirmPrompt), /uses two of your three business slots/i);

  let createdPanel;
  await handleBusinessButton({
    customId: 'gv:business:demo_confirm',
    guildId,
    user: { id: workerId },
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

test('business panel supports Contact Staff and routes it to support tickets', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const defaultActions = db.prepare(`
    SELECT position, label, action_type FROM business_panel_actions
    WHERE business_id = ? ORDER BY position
  `).all(business.business_id);
  assert.deepEqual(defaultActions.map(({ label, action_type }) => [label, action_type]), [
    ['Apply for a Job', 'apply'],
    ['Worker Panel', 'worker'],
    ['Contact Staff', 'contact'],
  ]);

  const parsedActions = parseBusinessActions('Contact Staff | 🎫 | secondary | contact');
  assert.ok(parsedActions.actions);
  assert.equal(saveBusinessCustomFields(db, {
    businessId: business.business_id, ownerId, fields: [],
  }).ok, true);
  assert.equal(saveBusinessActions(db, business.business_id, ownerId, parsedActions.actions).ok, true);
  assert.deepEqual(db.prepare(`
    SELECT label, action_type FROM business_panel_actions
    WHERE business_id = ? ORDER BY position
  `).all(business.business_id), [{ label: 'Contact Staff', action_type: 'contact' }]);

  const customPanels = require('../src/commands/customPanels');
  const originalOpenSupportTicket = customPanels.openSupportTicket;
  let ticketContext;
  customPanels.openSupportTicket = async (interaction, context) => {
    ticketContext = { interaction, context };
    return 'support ticket opened';
  };
  try {
    let result;
    const interaction = {
      customId: `gv:business:action:${business.business_id}:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}:0`,
      guildId,
      user: { id: workerId },
      reply: async (payload) => { result = payload; return payload; },
    };
    const ctx = { db };
    const output = await handleBusinessButton(interaction, ctx);
    assert.equal(ticketContext.interaction, interaction);
    assert.equal(ticketContext.context, ctx);
    assert.equal(output, 'support ticket opened');
    assert.equal(result, undefined);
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

  const assertV2Panel = (payload, requireControls = true) => {
    assert.equal(payload.flags, 32768);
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

  let workerPanel;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:worker:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}`,
    guildId, user: { id: workerId }, member: { roles: { cache: new Map() } },
    reply: async (payload) => { workerPanel = payload; return payload; },
  }, { db });
  assertV2Panel(workerPanel);
  assert.ok(panelRows(workerPanel).flatMap((row) => row.components)
    .some((button) => button.label === 'Contact Staff'));

  for (const action of ['apply', 'shop', 'rate']) {
    let panel;
    await handleBusinessButton({
      customId: `gv:business:do:${business.business_id}:${action}:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}`,
      guildId, user: { id: buyerId },
      reply: async (payload) => { panel = payload; return payload; },
    }, { db });
    assertV2Panel(panel);
  }
  let applyPanel;
  await handleBusinessButton({
    customId: `gv:business:do:${business.business_id}:apply:${db.prepare('SELECT revision FROM businesses WHERE business_id = ?').get(business.business_id).revision}`,
    guildId, user: { id: buyerId },
    reply: async (payload) => { applyPanel = payload; return payload; },
  }, { db });
  let applyModal;
  await handleBusinessSelect({
    customId: panelRows(applyPanel).find((row) => row.components[0].type === 3).components[0].custom_id,
    guildId, user: { id: buyerId }, values: [job.job.job_id],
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
});

test('business action migration preserves existing actions and enables Contact Staff', (t) => {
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
  }).error, /not available/);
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
  }).error, 'This business item is not available right now.');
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

test('ratings are updatable per user and public panels render business variables and V2 media', (t) => {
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
  assert.equal(rateBusiness(db, {
    businessId: business.business_id, guildId, userId: workerId, rating: 4,
  }).counts.ratingPercent, 80);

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
  assert.equal(variables.business_rating_percent, '80');
  assert.equal(variables.business_rating_stars, '4.0/5');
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
  assert.equal(titleIndex, 1);
  assert.equal(components[titleIndex + 1].type, 14);
  assert.ok(bodyIndex > titleIndex);
  assert.equal(components[bodyIndex + 1].type, 14);
  assert.ok(businessInfoIndex > bodyIndex);
  assert.match(JSON.stringify(components[businessInfoIndex]), /https:\/\/example\.com\/updated-logo\.png/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /Updated Retail/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /North Greenville/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /80%/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /Downtown Greenville/);
  assert.ok(businessInfoIndex < buttonIndex);
  assert.equal(components[buttonIndex - 1].type, 14);
  assert.match(serializedComponents, /North Greenville/);
  assert.match(serializedComponents, /Parking is available/);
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
    assert.doesNotThrow(() => businessOpenPayload(db, { ...business, logo_url: '' }, 'Quick Start'));
    assert.equal(openPanel.flags, 32768);
    const serialized = JSON.stringify(openPanel.components[0].toJSON());
    assert.match(serialized, /Greenville Market is Open/);
    assert.match(serialized, /Quick Start/);
    assert.match(serialized, /business_session_name/);
    assert.match(serialized, /logo\.png/);
    assert.match(serialized, /View Listing/);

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
  assert.match(panelText(dashboard), /active-session announcement was posted/i);
});

test('business listings keep a logo forum thumbnail and refresh one current public listing message', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const forumId = '523456789012345678';
  const botId = '623456789012345678';
  let createdPayload;
  let listingPayload;
  let editedStarterPayload;
  let editedListingPayload;
  const starterMessage = {
    author: { id: botId },
    edit: async (payload) => {
      editedStarterPayload = payload;
      return payload;
    },
  };
  const listingMessage = {
    id: 'business-listing-message',
    author: { id: botId },
    edit: async (payload) => {
      editedListingPayload = payload;
      return payload;
    },
  };
  const thread = {
    id: 'business-forum-thread',
    parentId: forumId,
    fetchStarterMessage: async () => starterMessage,
    messages: { fetch: async () => listingMessage },
    send: async (payload) => {
      listingPayload = payload;
      return listingMessage;
    },
  };
  const forum = {
    id: forumId,
    guildId,
    type: ChannelType.GuildForum,
    threads: {
      create: async ({ message }) => {
        createdPayload = message;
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
  assert.match(JSON.stringify(createdPayload.components[0].toJSON()), /logo\.png/);
  assert.match(JSON.stringify(listingPayload.components[0].toJSON()), /A neighborhood store\./);
  assert.equal(db.prepare('SELECT public_message_id FROM businesses WHERE business_id = ?')
    .get(business.business_id).public_message_id, 'business-listing-message');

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
      fetchStarterMessage: async () => ({ author: { id: botId } }),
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
  });
  assert.equal(changed.ok, true, changed.error);
  const refreshed = await refreshBusinessListings(client, db, guildId);
  assert.equal(refreshed.total, 1);
  assert.equal(refreshed.updated, 1);
  assert.equal(refreshed.failed, 0);
  assert.match(JSON.stringify(editedStarterPayload.components[0].toJSON()), /refreshed-logo\.png/);
  const refreshedListing = JSON.stringify(editedListingPayload.components[0].toJSON());
  assert.match(refreshedListing, /Updated Forum Market/);
  assert.match(refreshedListing, /The current public profile description\./);
  assert.match(refreshedListing, /refreshed-logo\.png/);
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
