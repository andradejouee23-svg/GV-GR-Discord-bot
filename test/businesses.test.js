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
  createBusinessJob,
  createBusinessShopItem,
  decideBusinessApplication,
  fundBusiness,
  listBusinessShopItems,
  payBusinessEmployee,
  purchaseBusinessItem,
  rateBusiness,
  releaseBusinessLock,
  saveBusinessCustomFields,
  setBusinessStatus,
  updateBusinessProfile,
} = require('../src/services/businesses');
const {
  businessPublicPayload,
  businessVariables,
  handleBusinessButton,
  handleBusinessSelect,
  hubPayload,
  publishBusinessPanel,
  refreshBusinessListings,
} = require('../src/commands/businesses');
const panelEditor = require('../src/commands/panelEditor');
const { ensureEconomyAccount } = require('../src/commands/economy');

const ownerId = '123456789012345678';
const workerId = '223456789012345678';
const buyerId = '323456789012345678';
const guildId = config.SERVER_ID;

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
  const confirmButtonId = confirmation.components[0].components[0].data.custom_id;
  assert.ok(confirmButtonId.length <= 100);
  let paymentResponse;
  const clickConfirm = () => handleBusinessButton({
    customId: confirmButtonId,
    guildId,
    user: { id: ownerId },
    update: async (payload) => { paymentResponse = payload; return payload; },
  }, { db });
  await clickConfirm();
  assert.match(paymentResponse.content, /Paycheck sent/);
  assert.match(paymentResponse.content, /Used 25 from your wallet and 50 from your bank/);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(workerId).wallet_balance, 85);
  assert.deepEqual(
    db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?').get(ownerId),
    { wallet_balance: 0, bank_balance: 0 },
  );
  assert.equal(db.prepare('SELECT total_transferred FROM economy_accounts WHERE user_id = ?').get(ownerId).total_transferred, 75);
  assert.equal(db.prepare('SELECT balance FROM business_accounts WHERE business_id = ?').get(business.business_id).balance, 0);

  await clickConfirm();
  assert.match(paymentResponse.content, /already processed/);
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
  const ratingIndex = components.findIndex((component) => component.type === 10 && component.content.startsWith('**Rating:**'));
  const buttonIndex = components.findIndex((component) => component.type === 1);
  assert.equal(titleIndex, 0);
  assert.equal(components[titleIndex + 1].type, 14);
  assert.ok(bodyIndex > titleIndex);
  assert.equal(components[bodyIndex + 1].type, 14);
  assert.ok(businessInfoIndex > bodyIndex);
  assert.ok(businessInfoIndex < mediaIndices[0]);
  assert.ok(mediaIndices.length >= 2);
  assert.match(JSON.stringify(components[businessInfoIndex]), /https:\/\/example\.com\/updated-logo\.png/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /Updated Retail/);
  assert.match(JSON.stringify(components[businessInfoIndex]), /North Greenville/);
  assert.match(JSON.stringify(components[mediaIndices[0]]), /https:\/\/example\.com\/updated-logo\.png/);
  assert.match(JSON.stringify(components[mediaIndices[1]]), /https:\/\/example\.com\/updated-banner\.png/);
  assert.ok(mediaIndices[0] < mediaIndices[1]);
  assert.ok(mediaIndices[1] < ratingIndex);
  assert.ok(ratingIndex < buttonIndex);
  assert.equal(components[buttonIndex - 1].type, 14);
  assert.match(components[ratingIndex].content, /80%/);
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

test('updating a business refreshes its existing forum starter with current variables and logo', async (t) => {
  const db = createEnvironment(t);
  const business = createSampleBusiness(db);
  const forumId = '523456789012345678';
  const botId = '623456789012345678';
  let createdPayload;
  let editedPayload;
  const starterMessage = {
    author: { id: botId },
    edit: async (payload) => {
      editedPayload = payload;
      return payload;
    },
  };
  const thread = {
    id: 'business-forum-thread',
    parentId: forumId,
    fetchStarterMessage: async () => starterMessage,
  };
  const forum = {
    id: forumId,
    guildId,
    type: ChannelType.GuildForum,
    threads: {
      create: async ({ message }) => {
        createdPayload = message;
        return { id: 'business-forum-thread' };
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
    const forum = {
      id: forumId,
      guildId,
      type: ChannelType.GuildForum,
      threads: {
        create: async ({ name, message }) => {
          published.push({ name, message });
          return { id: `thread-${published.length}` };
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
  const refreshedListing = JSON.stringify(editedPayload.components[0].toJSON());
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
