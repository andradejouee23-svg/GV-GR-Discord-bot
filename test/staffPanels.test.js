const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { commands } = require('../src/commands/definitions');
const { canRefreshStaffPanel } = require('../src/commands/clock');
const { isManagement, isOwner, isStaff } = require('../src/commands/staffCenter');
const { handleManagementButton, handleOwnerButton, handleOwnerConfirm } = require('../src/commands/staffManagement');
const { handleStaffCenterCommand } = require('../src/commands/staffCenter');
const { ensureManagement, handleStaffCommand } = require('../src/commands/staff');
const { handleButton } = require('../src/buttons');
const { logMessageDeletion } = require('../src/events/messageDelete');
const { getWallet } = require('../src/commands/economy');
const {
  createPermanentLeaderboardEmbed,
  createStaffCenterComponents,
} = require('../src/utils/staffCenter');

function member(id, roleIds = []) {
  return { id, roles: { cache: new Map(roleIds.map((roleId) => [roleId, {}])) } };
}

test('staff, management, and Owner access remain distinct', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-panel-permissions-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_management', JSON.stringify(['1556064708795306157']));
  const guild = { ownerId: 'server-owner' };
  const regularStaff = member('staff-user', config.STAFF_ROLE_IDS);
  const manager = member('management-user', ['1556064708795306157']);
  const configuredOwner = member('configured-owner', config.OWNER_ROLE_IDS);
  const owner = member(guild.ownerId);

  assert.equal(isStaff(regularStaff, guild, db), true);
  assert.equal(isManagement(regularStaff, guild, db), false);
  assert.equal(isOwner(regularStaff, guild, db), false);
  assert.equal(isManagement(manager, guild, db), true);
  assert.equal(isOwner(manager, guild, db), false);
  assert.equal(isOwner(owner, guild, db), true);
  assert.equal(isManagement(owner, guild, db), true);
  assert.equal(canRefreshStaffPanel(owner, guild, db), true);
  assert.equal(canRefreshStaffPanel(configuredOwner, guild, db), true);
  assert.equal(canRefreshStaffPanel(regularStaff, guild, db), false);
  assert.equal(canRefreshStaffPanel(manager, guild, db), true);
});

test('Owner economy reset requires confirmation and only clears player balances', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-owner-economy-reset-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const targetId = 'owner-reset-target';
  const account = getWallet(db, targetId);
  db.prepare(`
    UPDATE economy_accounts
    SET wallet_balance = 12345, bank_balance = 54321, lifetime_earnings = 98765, total_spent = 4321
    WHERE user_id = ?
  `).run(account.user_id);
  const owner = member('discord-server-owner');
  const guild = { ownerId: owner.id };
  const interaction = (customId) => ({
    customId,
    guild,
    member: owner,
    user: { id: owner.id },
    update: async (payload) => payload,
    reply: async (payload) => payload,
  });

  const prompt = await handleOwnerButton(interaction('owner:reset_economy'), { db });
  assert.match(prompt.content, /Confirm resetting every player wallet and bank balance/);
  assert.deepEqual(db.prepare('SELECT wallet_balance, bank_balance FROM economy_accounts WHERE user_id = ?')
    .get(targetId), { wallet_balance: 12345, bank_balance: 54321 });
  const confirmId = prompt.components[0].components[0].data.custom_id;
  const result = await handleOwnerConfirm(interaction(confirmId), { db });
  assert.match(result.content, /Economy reset confirmed/);
  assert.deepEqual(db.prepare(`
    SELECT wallet_balance, bank_balance, lifetime_earnings, total_spent
    FROM economy_accounts WHERE user_id = ?
  `).get(targetId), {
    wallet_balance: 0,
    bank_balance: 0,
    lifetime_earnings: 98765,
    total_spent: 4321,
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM staff_audit_logs WHERE action = 'economy_balances_reset'").get().count, 1);
});

test('management command authorization uses roles on the interaction when member fetch fails', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-management-auth-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const roleId = '1556064708795306157';
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_management', JSON.stringify([roleId]));
  const interaction = {
    guild: null,
    member: { roles: [roleId] },
    user: { id: 'manager-user' },
    reply: async (payload) => payload,
  };

  const authorized = await ensureManagement(interaction, db);
  assert.equal(authorized.id, interaction.user.id);
  assert.deepEqual(authorized.roles, [roleId]);
});

test('staffconfig role changes audit using guildId when the guild is not cached', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-staffconfig-guild-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const ownerRoleId = '1556064273472421888';
  let response;
  const interaction = {
    guild: null,
    guildId: config.SERVER_ID,
    member: { roles: [ownerRoleId] },
    user: { id: 'configured-owner' },
    commandName: 'staffconfig',
    options: {
      getSubcommand: () => 'role',
      getString: (name) => ({ group: 'management', action: 'add' })[name],
      getRole: () => ({ id: '1666064708795306158', name: 'Management' }),
    },
    reply: async (payload) => { response = payload; return payload; },
  };

  await handleStaffCommand(interaction, { db, config });
  assert.match(response.content, /Added <@&1666064708795306158> to the \*\*management\*\*/);
  assert.equal(db.prepare("SELECT target_id FROM staff_audit_logs WHERE action = 'permission_change'").get().target_id, config.SERVER_ID);
});

test('blacklist commands are retired while existing blacklist records and appeals remain stored', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-legacy-blacklist-'));
  const filename = path.join(directory, 'test.sqlite');
  let db = createDatabase(filename);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  assert.equal(commands.some((command) => command.name === 'blacklist'), false);
  db.prepare(`
    INSERT INTO blacklist_records (record_id, roblox_username, discord_username, reason, created_by, created_at, updated_at)
    VALUES ('legacy-record', 'LegacyPlayer', 'LegacyDiscord', 'Historical note', 'legacy-staff', '2025-01-01', '2025-01-01')
  `).run();
  db.prepare(`
    INSERT INTO blacklist_appeals (
      appeal_id, record_id, applicant_id, roblox_username, discord_username,
      reconsideration_reason, incident_explanation, return_reason, submitted_at
    ) VALUES ('legacy-appeal', 'legacy-record', 'legacy-player', 'LegacyPlayer', 'LegacyDiscord',
      'Historical appeal', 'Historical incident', 'Historical return', '2025-01-02')
  `).run();
  db.close();
  db = createDatabase(filename);
  assert.equal(db.prepare('SELECT status FROM blacklist_records WHERE record_id = ?').get('legacy-record').status, 'active');
  assert.equal(db.prepare('SELECT status FROM blacklist_appeals WHERE appeal_id = ?').get('legacy-appeal').status, 'pending');
});

test('Temporary Admin is no longer registered and staff can check out without a form', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-staff-checkout-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal(commands.some((command) => command.name === 'tempadmin'), false);

  const staffId = 'checkout-staff';
  const staffRoleId = config.STAFF_ROLE_IDS[0];
  const staffMember = member(staffId, [staffRoleId]);
  const guild = { id: config.SERVER_ID, ownerId: 'owner' };
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_staff', JSON.stringify([staffRoleId]));
  require('../src/services/staffRewards').checkInStaff(db, {
    id: staffId, username: 'CheckoutStaff', roleName: 'Staff',
  }, '2026-11-09T10:00:00.000Z');

  let modalShown = false;
  let response;
  await handleButton({
    customId: 'gv:center:checkout',
    user: { id: staffId, username: 'CheckoutStaff' },
    member: staffMember,
    guild,
    client: { channels: { fetch: async () => null } },
    deferred: true,
    deferReply: async () => {},
    editReply: async (payload) => { response = payload; return payload; },
    showModal: async () => { modalShown = true; },
  }, { db });
  assert.equal(modalShown, false);
  assert.equal(db.prepare("SELECT status FROM shifts WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(staffId).status, 'completed');
  assert.match(response.embeds[0].data.title, /SHIFT COMPLETE/);
});

test('a suspended management-role member loses management access', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-panel-status-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const userId = 'suspended-manager';
  const roleId = '1556064708795306157';
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_management', JSON.stringify([roleId]));
  db.prepare('INSERT INTO staff (user_id, username, role_name, first_seen_at) VALUES (?, ?, ?, ?)')
    .run(userId, 'Manager', 'Admin', '2026-10-01T00:00:00.000Z');
  db.prepare('INSERT INTO staff_profiles (user_id, status, status_reason, updated_at) VALUES (?, ?, ?, ?)')
    .run(userId, 'suspended', 'Review', '2026-10-04T00:00:00.000Z');

  assert.equal(isManagement(member(userId, [roleId]), { ownerId: 'server-owner' }, db), false);
});

test('permanent leaderboard uses all-time points and refreshes from the ledger', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-permanent-board-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  for (const [userId, username, points] of [['staff-a', 'A', 7], ['staff-b', 'B', 3]]) {
    db.prepare('INSERT INTO staff (user_id, username, role_name, first_seen_at) VALUES (?, ?, ?, ?)')
      .run(userId, username, 'Moderator', '2026-10-04T00:00:00.000Z');
    db.prepare(`
      INSERT INTO staff_points_ledger (user_id, amount, source_type, source_id, reason, created_at)
      VALUES (?, ?, 'test', ?, 'Leaderboard test', '2026-10-04T00:00:00.000Z')
    `).run(userId, points, userId);
  }

  let description = createPermanentLeaderboardEmbed(db).data.description;
  assert.match(description, /<@staff-a>.*\*\*7 ⭐\*\*/);
  assert.match(description, /<@staff-b>.*\*\*3 ⭐\*\*/);

  db.prepare(`
    INSERT INTO staff_points_ledger (user_id, amount, source_type, source_id, reason, created_at)
    VALUES ('staff-b', 6, 'test', 'staff-b-extra', 'Leaderboard test', '2026-10-04T00:00:00.000Z')
  `).run();
  description = createPermanentLeaderboardEmbed(db).data.description;
  assert.ok(description.indexOf('<@staff-b>') < description.indexOf('<@staff-a>'));
  assert.match(description, /<@staff-b>.*\*\*9 ⭐\*\*/);
});

test('Staff Center keeps shift, stats, weekly goal, and streak controls without reports', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-staff-buttons-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const buttonIds = createStaffCenterComponents()
    .flatMap((row) => row.components.map((component) => component.data.custom_id));
  assert.deepEqual(buttonIds, [
    'gv:center:checkin',
    'gv:center:checkout',
    'gv:center:stats',
    'gv:center:leaderboard',
    'gv:center:weekly',
    'gv:center:streak',
  ]);
  assert.ok(buttonIds.every((customId) => customId.startsWith('gv:center:')));
  assert.ok(buttonIds.every((customId) => !customId.includes('report')));

  let replyPayload;
  await handleButton({
    customId: 'gv:daily:remind:1',
    user: { id: 'former-report-user' },
    reply: async (payload) => { replyPayload = payload; },
  }, { db });
  assert.equal(replyPayload.ephemeral, true);
  assert.match(replyPayload.content, /not recognized/);
});

test('management and Owner dashboard buttons work; Owner toggles user-only delete logs', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-dashboard-actions-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_management', JSON.stringify(['1556064708795306157']));

  const owner = member('configured-owner', config.OWNER_ROLE_IDS);
  const manager = member('manager-user', ['1556064708795306157']);
  const server = {
    ownerId: 'discord-server-owner',
    members: { fetch: async (id) => id === manager.id ? manager : null },
  };
  function createInteraction(customId, interactingMember) {
    return {
      customId,
      guildId: config.SERVER_ID,
      guild: server,
      member: interactingMember,
      user: { id: interactingMember.id },
      update: async (payload) => payload,
      reply: async (payload) => payload,
    };
  }

  for (const customId of ['mgmt:overview', 'mgmt:activity', 'mgmt:leaderboard']) {
    const result = await handleManagementButton(createInteraction(customId, manager), { db });
    assert.ok(result.embeds[0], `Management button ${customId} should update the dashboard.`);
  }
  const managementStatus = await handleManagementButton(createInteraction('mgmt:emergency_status', manager), { db });
  assert.ok(managementStatus.embeds[0]);
  assert.match(managementStatus.embeds[0].data.description, /Healthy|Needs review|Active draft\/lock/);
  assert.ok(managementStatus.components.flatMap((row) => row.components).every((button) =>
    ['mgmt:overview'].includes(button.data.custom_id)));
  const managementPanel = await handleStaffCenterCommand({
    commandName: 'management-dashboard',
    guild: server,
    member: manager,
    user: { id: manager.id },
    reply: async (payload) => payload,
  }, { db });
  assert.ok(managementPanel.components.flatMap((row) => row.components).some((button) => button.data.custom_id === 'mgmt:economy'));
  assert.ok(managementPanel.components.flatMap((row) => row.components).some((button) => button.data.custom_id === 'mgmt:forms' && button.data.label === 'Forms'));
  const managementControls = managementPanel.components.flatMap((row) => row.components).map((button) => button.data.custom_id);
  for (const control of ['mgmt:townjobs', 'mgmt:universal_forms', 'mgmt:panel_editor', 'mgmt:applications', 'mgmt:police_dashboard']) {
    assert.ok(managementControls.includes(control), `Missing management navigation control: ${control}`);
  }
  const formsPanel = await handleManagementButton(createInteraction('mgmt:forms', manager), { db });
  assert.equal(formsPanel.ephemeral, true);
  assert.equal(formsPanel.components[0].components[0].toJSON().custom_id, 'mgmt:forms:select');
  assert.ok(formsPanel.components[0].components[0].toJSON().options.some((option) => option.value === 'report'));
  for (const customId of ['owner:overview', 'owner:audit', 'owner:activity']) {
    const result = await handleOwnerButton(createInteraction(customId, owner), { db });
    assert.ok(result.embeds[0], `Owner button ${customId} should update the dashboard.`);
  }
  const ownerPanel = await handleStaffCenterCommand({
    commandName: 'owner-dashboard',
    guild: server,
    member: owner,
    user: { id: owner.id },
    reply: async (payload) => payload,
  }, { db });
  assert.ok(ownerPanel.components.flatMap((row) => row.components).some((button) => button.data.custom_id === 'owner:emergency'));
  const emergency = await handleOwnerButton(createInteraction('owner:emergency', owner), { db, client: { user: { tag: 'test#0001' } } });
  assert.match(emergency.embeds[0].data.description, /Owner\/co-owner recovery controls/);
  assert.ok(emergency.components.flatMap((row) => row.components).some((button) => button.data.custom_id === 'owner:emergency_editor'));
  assert.ok(emergency.components.flatMap((row) => row.components).some((button) => button.data.custom_id === 'owner:emergency_restore'));
  const ownerStatus = await handleOwnerButton(createInteraction('owner:emergency_status', owner), { db, client: { user: { tag: 'test#0001' } } });
  assert.ok(ownerStatus.embeds.length > 1);
  assert.match(ownerStatus.embeds[0].data.description, /No recovery or restart action/);

  const toggleOffResult = await handleOwnerButton(createInteraction('owner:toggle_message_delete_logging', owner), { db });
  assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'MESSAGE_DELETE_LOGGING_ENABLED'").get().value), false);
  assert.match(toggleOffResult.embeds[0].data.description, /Message deletion logs: \*\*Disabled\*\*/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM staff_audit_logs WHERE action = 'message_delete_logging_toggle'").get().count, 1);

  const deletedMessage = {
    guild: {},
    author: { id: 'message-author', username: 'Player', bot: false },
    channelId: '123456789012345678',
    content: 'message contents appear here',
  };
  const sent = [];
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (payload) => sent.push(payload),
      }),
    },
  };
  await logMessageDeletion(deletedMessage, client, db);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM moderation_logs WHERE action = 'message_delete'").get().count, 0);
  assert.equal(sent.length, 0);

  const toggleOnResult = await handleOwnerButton(createInteraction('owner:toggle_message_delete_logging', owner), { db });
  assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'MESSAGE_DELETE_LOGGING_ENABLED'").get().value), true);
  assert.match(toggleOnResult.embeds[0].data.description, /Message deletion logs: \*\*Enabled\*\*/);
  await logMessageDeletion(deletedMessage, client, db);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM moderation_logs WHERE action = 'message_delete'").get().count, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].embeds[0].data.title, '🗑️ Deleted Message');
  assert.equal(sent[0].embeds[0].data.description, 'message contents appear here');
  assert.deepEqual(sent[0].embeds[0].data.fields ?? [], []);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM staff_audit_logs WHERE action = 'message_delete_logging_toggle'").get().count, 2);
});
