const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MessageFlags } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { handleButton } = require('../src/buttons');
const {
  handlePoliceButton,
  handlePoliceModal,
  handlePoliceSelect,
  handlePoliceUserSelect,
  handleTicketCommandRouter,
  handleTicketModal,
  deleteTicket,
  issueTicket,
  payTicket,
  processTicketRetention,
  processTicketDeadlines,
  ticketPublicPayload,
  voidTicket,
} = require('../src/commands/tickets');
const { getWallet } = require('../src/commands/economy');
const { setConfigValue } = require('../src/utils/discord');

const policeRoleId = '1556064708795306157';
const officerId = '1556064708795306158';
const playerId = '1556064708795306159';
const ticketChannelId = '1556064708795306160';

function createStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-tickets-'));
  const db = createDatabase(path.join(directory, 'tickets.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function officerMember() {
  return { id: officerId, roles: { cache: new Map([[policeRoleId, { id: policeRoleId, name: 'Police' }]]) } };
}

test('ticket payments update the wallet, ticket, history, and economy ledger atomically', (t) => {
  const db = createStore(t);
  const account = getWallet(db, playerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 300 WHERE user_id = ?').run(account.user_id);

  const ticket = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Speeding',
    fineAmount: 125,
    now: '2026-11-02T18:00:00.000Z',
  });
  const payment = payTicket(db, ticket.ticket_id, playerId, '2026-11-02T18:05:00.000Z');
  assert.equal(payment.paid, true);
  assert.equal(payment.walletAfter, 175);
  assert.equal(getWallet(db, playerId).wallet_balance, 175);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE ticket_id = ?').get(ticket.ticket_id).status, 'paid');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'ticket_payment'").get().count, 1);
  assert.deepEqual(db.prepare('SELECT action FROM ticket_events WHERE ticket_id = ? ORDER BY event_id').all(ticket.ticket_id).map((row) => row.action), ['issued', 'paid']);

  const repeated = payTicket(db, ticket.ticket_id, playerId);
  assert.equal(repeated.alreadyPaid, true);
  assert.equal(getWallet(db, playerId).wallet_balance, 175);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'ticket_payment'").get().count, 1);

  const unaffordable = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Unpaid fee',
    fineAmount: 200,
  });
  assert.throws(() => payTicket(db, unaffordable.ticket_id, playerId), /Not enough wallet cash/);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE ticket_id = ?').get(unaffordable.ticket_id).status, 'open');

  assert.equal(voidTicket(db, unaffordable.ticket_id, officerId, 'Officer correction'), true);
  assert.throws(() => payTicket(db, unaffordable.ticket_id, playerId), /no longer payable/);
  assert.equal(getWallet(db, playerId).wallet_balance, 175);
});

test('police role can issue and void tickets; Economy Panel ticket payments stay private and owner-bound', async (t) => {
  const db = createStore(t);
  setConfigValue(db, 'role_police', [policeRoleId]);
  setConfigValue(db, 'TICKET_CHANNEL_ID', ticketChannelId);
  const account = getWallet(db, playerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 250 WHERE user_id = ?').run(account.user_id);
  const publicMessages = [];
  const publicEdits = [];
  const dms = [];
  const channel = {
    id: ticketChannelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      publicMessages.push(payload);
      return { id: 'public-ticket-message', channelId: ticketChannelId, url: 'https://discord.test/ticket/1' };
    },
    messages: {
      fetch: async () => ({
        author: { id: 'bot-user' },
        edit: async (payload) => { publicEdits.push(payload); return payload; },
      }),
    },
  };
  const client = {
    user: { id: 'bot-user' },
    channels: { fetch: async () => channel },
    users: { fetch: async (id) => ({ id, send: async (payload) => dms.push({ id, payload }) }) },
  };
  const guild = { id: config.SERVER_ID, ownerId: 'server-owner', members: { me: {} } };
  let issuedReply;
  const issued = await handleTicketCommandRouter({
    commandName: 'ticket',
    guild,
    guildId: guild.id,
    member: officerMember(),
    user: { id: officerId },
    client,
    options: {
      getSubcommand: () => 'issue',
      getUser: () => ({ id: playerId }),
      getString: (name) => name === 'reason' ? 'Illegal parking' : null,
      getInteger: () => 80,
    },
    deferReply: async () => {},
    editReply: async (payload) => { issuedReply = payload; return payload; },
  }, { db, config });
  assert.match(issuedReply.content, /posted in/);
  assert.equal(publicMessages.length, 1);
  assert.equal(publicMessages[0].flags, MessageFlags.IsComponentsV2);
  const publicPanel = publicMessages[0].components[0];
  assert.match(JSON.stringify(publicPanel.toJSON()), /Illegal parking/);
  assert.match(JSON.stringify(publicPanel.toJSON()), new RegExp(`<@${officerId}>`));
  assert.ok(publicPanel.components.some((component) => component.data?.divider === true));
  const publicButtons = publicPanel.components.at(-1).components;
  assert.equal(publicButtons[0].data.style, 3);
  assert.match(publicButtons[0].data.custom_id, /^gv:ticket:public:pay:\d+$/);
  assert.match(JSON.stringify(dms[0].payload), /Citation Issued/);
  assert.match(JSON.stringify(dms[0].payload), new RegExp(officerId));
  const ticketId = Number(issuedReply.content.match(/#(\d+)/)[1]);

  let ticketsView;
  await handleButton({
    customId: 'gv:economy:tickets',
    user: { id: playerId },
    reply: async (payload) => { ticketsView = payload; return payload; },
  }, { db });
  assert.equal(ticketsView.ephemeral, true);
  assert.equal(ticketsView.components[0].components[0].data.custom_id, `gv:ticket:pay:${ticketId}`);

  let denied;
  await handleButton({
    customId: `gv:ticket:pay:${ticketId}`,
    user: { id: officerId },
    update: async (payload) => { denied = payload; return payload; },
  }, { db });
  assert.match(denied.content, /does not belong/);
  assert.equal(getWallet(db, playerId).wallet_balance, 250);

  let publicDenied;
  await handleButton({
    customId: `gv:ticket:public:pay:${ticketId}`,
    user: { id: officerId },
    reply: async (payload) => { publicDenied = payload; return payload; },
  }, { db });
  assert.equal(publicDenied.ephemeral, true);
  assert.match(publicDenied.content, /named on this citation/);

  let contactModal;
  await handleButton({
    customId: `gv:ticket:contact:${ticketId}`,
    user: { id: playerId },
    showModal: async (modal) => { contactModal = modal; return modal; },
  }, { db });
  assert.match(contactModal.data.custom_id, new RegExp(`contact_submit:${ticketId}$`));
  let contactSent;
  let contactDeferred;
  await handleTicketModal({
    customId: contactModal.data.custom_id,
    user: { id: playerId },
    client,
    fields: { getTextInputValue: () => 'I have a question about this citation.' },
    deferReply: async (payload) => { contactDeferred = payload; },
    editReply: async (payload) => { contactSent = payload; return payload; },
  }, { db });
  assert.equal(contactDeferred.ephemeral, true);
  assert.match(contactSent.content, /sent privately/);
  assert.equal(dms.at(-1).id, officerId);
  assert.match(JSON.stringify(dms.at(-1).payload), /question about this citation/);

  let paid;
  await handleButton({
    customId: `gv:ticket:public:pay:${ticketId}`,
    user: { id: playerId },
    client,
    reply: async (payload) => { paid = payload; return payload; },
  }, { db });
  assert.equal(paid.ephemeral, true);
  assert.match(paid.content, /paid from your wallet/);
  assert.equal(getWallet(db, playerId).wallet_balance, 170);
  const editedPanel = publicEdits.at(-1).components[0];
  assert.equal(editedPanel.data.accent_color, config.EMBED_COLORS.active);
  assert.equal(editedPanel.components.at(-1).components.some((button) => button.data.custom_id.startsWith('gv:ticket:public:pay:')), false);
});

test('ticket system disable setting removes ticket controls and blocks interactions', async (t) => {
  const db = createStore(t);
  setConfigValue(db, 'TICKET_SYSTEM_ENABLED', false);
  const payload = require('../src/commands/tickets').policeDashboardPayload(db);
  const rendered = JSON.stringify(payload);
  assert.equal(rendered.includes('gv:police:create_ticket'), false);
  assert.equal(rendered.includes('gv:police:tickets'), false);
  assert.equal(rendered.includes('gv:police:vehicle'), true);
});

test('police dashboard finds exact and likely vehicle plates and lets officers revoke the selected registration', async (t) => {
  const db = createStore(t);
  setConfigValue(db, 'role_police', [policeRoleId]);
  const vehicle = db.prepare(`
    INSERT INTO vehicle_applications (
      applicant_id, roblox_username, make_model, plate, plate_normalized, plate_key,
      registration_state, color, vehicle_year, status, created_at, reviewed_at,
      reviewer_id, registration_code
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?)
  `).run(playerId, 'CityDriver', 'Sedan', 'GV 123', 'GV123', 'CA:GV123', 'CA', 'Blue', 2022,
    '2026-10-01T10:00:00.000Z', '2026-10-01T10:05:00.000Z', officerId, 'GV-2026-0001');
  assert.ok(vehicle.lastInsertRowid > 0);
  const applicantNotices = [];
  const client = {
    users: { fetch: async () => ({ send: async (payload) => applicantNotices.push(payload) }) },
  };

  let dashboard;
  const dashboardPosts = [];
  const dashboardChannel = {
    id: ticketChannelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      dashboardPosts.push(payload);
      return { id: 'public-police-dashboard' };
    },
    messages: { fetch: async () => ({ author: { id: 'bot-user' }, edit: async (payload) => payload }) },
  };
  const dashboardClient = {
    user: { id: 'bot-user' },
    channels: { fetch: async () => dashboardChannel },
  };
  const dashboardGuild = { id: config.SERVER_ID, ownerId: 'server-owner', members: { me: {} } };
  issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Public dashboard test',
    fineAmount: 25,
  });
  await handleTicketCommandRouter({
    commandName: 'police-dashboard',
    guild: dashboardGuild,
    guildId: config.SERVER_ID,
    channel: dashboardChannel,
    client: dashboardClient,
    member: officerMember(),
    user: { id: officerId },
    options: { getChannel: () => null },
    reply: async (payload) => { dashboard = payload; return payload; },
  }, { db });
  assert.equal(dashboardPosts[0].flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(dashboardPosts[0].components[0].toJSON()), /Police Dashboard/);
  assert.ok(dashboardPosts[0].components[0].components
    .flatMap((component) => component.components ?? [])
    .some((button) => button.data?.custom_id === 'gv:police:create_ticket'));
  assert.equal(dashboard.ephemeral, true);
  assert.match(dashboard.content, /public Police Dashboard/);
  let policeTicketList;
  await handleButton({
    customId: 'gv:police:tickets',
    guild: dashboardGuild,
    member: officerMember(),
    user: { id: officerId },
    reply: async (payload) => { policeTicketList = payload; return payload; },
  }, { db });
  assert.equal(policeTicketList.ephemeral, true);
  assert.match(JSON.stringify(policeTicketList.embeds[0].data.fields), /Public dashboard test/);
  let ticketSelector;
  await handleButton({
    customId: 'gv:police:create_ticket',
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    reply: async (payload) => { ticketSelector = payload; return payload; },
  }, { db });
  assert.equal(ticketSelector.ephemeral, true);
  assert.equal(ticketSelector.components[0].components[0].data.custom_id, 'gv:police:create_ticket:select');
  let citationForm;
  await handlePoliceUserSelect({
    customId: 'gv:police:create_ticket:select',
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    users: { first: () => ({ id: playerId }) },
    showModal: async (modal) => { citationForm = modal; return modal; },
  }, { db });
  assert.match(citationForm.data.custom_id, new RegExp(`:${playerId}$`));

  let modalResult;
  await handlePoliceModal({
    customId: 'gv:police:vehicle-lookup',
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    fields: { getTextInputValue: () => 'gv-123' },
    reply: async (payload) => { modalResult = payload; return payload; },
  }, { db });
  assert.match(modalResult.embeds[0].data.description, /CityDriver/);
  assert.match(modalResult.embeds[0].data.description, /GV 123/);
  assert.match(modalResult.embeds[0].data.description, /Exact match/);

  await handlePoliceModal({
    customId: 'gv:police:vehicle-lookup',
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    fields: { getTextInputValue: () => 'gv-132' },
    reply: async (payload) => { modalResult = payload; return payload; },
  }, { db });
  assert.match(modalResult.embeds[0].data.description, /Possible match/);
  assert.match(modalResult.embeds[0].data.description, /GV 123/);
  const revokeButtonId = modalResult.components[0].components[0].data.custom_id;
  assert.equal(revokeButtonId, `gv:police:vehicle-revoke:${vehicle.lastInsertRowid}`);

  let revokeModal;
  await handlePoliceButton({
    customId: revokeButtonId,
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    showModal: async (modal) => { revokeModal = modal; return modal; },
  }, { db });
  assert.equal(revokeModal.data.custom_id, `gv:police:vehicle-revoke-submit:${vehicle.lastInsertRowid}`);

  let revokeResult;
  await handlePoliceModal({
    customId: revokeModal.data.custom_id,
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    client,
    fields: { getTextInputValue: () => 'Registration is no longer valid.' },
    reply: async (payload) => { revokeResult = payload; return payload; },
  }, { db });
  assert.match(revokeResult.content, /was revoked/);
  assert.equal(db.prepare('SELECT status FROM vehicle_applications WHERE id = ?').get(vehicle.lastInsertRowid).status, 'revoked');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM vehicle_registration_history WHERE application_id = ? AND action = 'revoked'")
    .get(vehicle.lastInsertRowid).count, 1);
  assert.equal(applicantNotices.length, 1);
  let staleRevokeResult;
  await handlePoliceModal({
    customId: revokeModal.data.custom_id,
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    client,
    fields: { getTextInputValue: () => 'Submitting the old revoke form again.' },
    reply: async (payload) => { staleRevokeResult = payload; return payload; },
  }, { db });
  assert.match(staleRevokeResult.content, /no longer active/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM vehicle_registration_history WHERE application_id = ? AND action = 'revoked'")
    .get(vehicle.lastInsertRowid).count, 1);
});

test('citation deadlines are marked overdue while remaining payable', async (t) => {
  const db = createStore(t);
  const account = getWallet(db, playerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 25 WHERE user_id = ?').run(account.user_id);
  const ticket = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Expired meter',
    fineAmount: 25,
    dueAt: '2026-11-01T10:00:00.000Z',
    now: '2026-10-30T10:00:00.000Z',
  });
  db.prepare('UPDATE tickets SET public_channel_id = ?, public_message_id = ? WHERE ticket_id = ?')
    .run(ticketChannelId, 'public-ticket-message', ticket.ticket_id);
  const edits = [];
  const client = {
    user: { id: 'bot-user' },
    channels: { fetch: async () => ({
      isTextBased: () => true,
      messages: { fetch: async () => ({
        author: { id: 'bot-user' },
        edit: async (payload) => { edits.push(payload); },
      }) },
    }) },
  };
  await processTicketDeadlines(client, db, new Date('2026-11-01T10:01:00.000Z'));
  assert.equal(db.prepare('SELECT overdue_at FROM tickets WHERE ticket_id = ?').get(ticket.ticket_id).overdue_at, ticket.due_at);
  assert.equal(db.prepare("SELECT action FROM ticket_events WHERE ticket_id = ? ORDER BY event_id DESC LIMIT 1").get(ticket.ticket_id).action, 'overdue');
  assert.match(JSON.stringify(edits[0].components[0].toJSON()), /OVERDUE/);
  assert.ok(edits[0].components[0].components
    .flatMap((component) => component.components ?? [])
    .some((button) => button.data?.custom_id === `gv:ticket:public:pay:${ticket.ticket_id}`));
  assert.equal(payTicket(db, ticket.ticket_id, playerId, '2026-11-01T10:02:00.000Z').paid, true);
});

test('paid tickets are removed after 24 hours while newer tickets and economy ledger remain', async (t) => {
  const db = createStore(t);
  const account = getWallet(db, playerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 500 WHERE user_id = ?').run(account.user_id);
  const expired = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Expired citation',
    fineAmount: 100,
    now: '2026-11-02T17:00:00.000Z',
  });
  const recent = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Recent citation',
    fineAmount: 100,
    now: '2026-11-02T19:00:00.000Z',
  });
  const open = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Still open',
    fineAmount: 100,
    now: '2026-11-03T18:00:00.000Z',
  });
  payTicket(db, expired.ticket_id, playerId, '2026-11-02T18:00:00.000Z');
  payTicket(db, recent.ticket_id, playerId, '2026-11-02T20:00:00.000Z');
  db.prepare('UPDATE tickets SET public_channel_id = ?, public_message_id = ? WHERE ticket_id = ?')
    .run(ticketChannelId, 'expired-message', expired.ticket_id);
  let deletedMessages = 0;
  const client = {
    user: { id: 'bot-user' },
    channels: { fetch: async () => ({
      isTextBased: () => true,
      messages: { fetch: async () => ({
        author: { id: 'bot-user' },
        delete: async () => { deletedMessages += 1; },
      }) },
    }) },
  };
  const openDelete = await deleteTicket(client, db, open.ticket_id);
  assert.equal(openDelete.reason, 'open');
  const purged = await processTicketRetention(client, db, new Date('2026-11-03T19:00:00.000Z'));
  assert.equal(purged, 1);
  assert.equal(deletedMessages, 1);
  assert.equal(db.prepare('SELECT ticket_id FROM tickets WHERE ticket_id = ?').get(expired.ticket_id), undefined);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE ticket_id = ?').get(recent.ticket_id).status, 'paid');
  assert.equal(db.prepare('SELECT status FROM tickets WHERE ticket_id = ?').get(open.ticket_id).status, 'open');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = ?').get(expired.ticket_id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'ticket_payment'").get().count, 2);
});

test('Police can manually delete paid or void tickets but must void open tickets first', async (t) => {
  const db = createStore(t);
  setConfigValue(db, 'role_police', [policeRoleId]);
  const account = getWallet(db, playerId);
  db.prepare('UPDATE economy_accounts SET wallet_balance = 300 WHERE user_id = ?').run(account.user_id);
  const paid = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Paid citation',
    fineAmount: 100,
  });
  payTicket(db, paid.ticket_id, playerId);
  db.prepare('UPDATE tickets SET public_channel_id = ?, public_message_id = ? WHERE ticket_id = ?')
    .run(ticketChannelId, 'manual-delete-message', paid.ticket_id);
  const open = issueTicket(db, {
    guildId: config.SERVER_ID,
    userId: playerId,
    issuerId: officerId,
    reason: 'Open citation',
    fineAmount: 100,
  });
  let publicMessageDeletes = 0;
  const channel = {
    isTextBased: () => true,
    messages: { fetch: async () => ({
      author: { id: 'bot-user' },
      delete: async () => { publicMessageDeletes += 1; },
    }) },
  };
  const client = {
    user: { id: 'bot-user' },
    channels: { fetch: async () => channel },
  };
  const runDelete = async (ticketId) => {
    let response;
    await handleTicketCommandRouter({
      commandName: 'ticket',
      guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
      guildId: config.SERVER_ID,
      member: officerMember(),
      user: { id: officerId },
      client,
      options: {
        getSubcommand: () => 'delete',
        getInteger: () => ticketId,
      },
      reply: async (payload) => { response = payload; return payload; },
    }, { db });
    return response;
  };
  const refused = await runDelete(open.ticket_id);
  assert.match(refused.content, /void the citation .* first/i);
  assert.equal(db.prepare('SELECT status FROM tickets WHERE ticket_id = ?').get(open.ticket_id).status, 'open');
  setConfigValue(db, 'POLICE_TICKET_DELETION_ENABLED', false);
  const disabled = await runDelete(paid.ticket_id);
  assert.match(disabled.content, /disabled by management/i);
  assert.ok(db.prepare('SELECT ticket_id FROM tickets WHERE ticket_id = ?').get(paid.ticket_id));
  setConfigValue(db, 'POLICE_TICKET_DELETION_ENABLED', true);
  const deleted = await runDelete(paid.ticket_id);
  assert.match(deleted.content, /deleted/);
  assert.equal(publicMessageDeletes, 1);
  assert.equal(db.prepare('SELECT ticket_id FROM tickets WHERE ticket_id = ?').get(paid.ticket_id), undefined);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'ticket_payment'").get().count, 1);
});

test('Police Dashboard can privately revoke a driver certification with an audited reason and notice', async (t) => {
  const db = createStore(t);
  setConfigValue(db, 'role_police', [policeRoleId]);
  const formId = 'a'.repeat(32);
  const submissionId = 'b'.repeat(32);
  db.prepare(`
    INSERT INTO universal_forms (form_id, guild_id, name, created_by, created_at, updated_at)
    VALUES (?, ?, 'Driver Form', ?, ?, ?)
  `).run(formId, config.SERVER_ID, officerId, new Date().toISOString(), new Date().toISOString());
  db.prepare(`
    INSERT INTO universal_form_submissions
      (submission_id, draft_id, form_id, guild_id, user_id, answers_json, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, '[]', 'accepted', ?, ?)
  `).run(submissionId, 'c'.repeat(32), formId, config.SERVER_ID, playerId, new Date().toISOString(), new Date().toISOString());
  db.prepare(`
    INSERT INTO driver_certifications (guild_id, user_id, certification_type, submission_id, issued_by, issued_at)
    VALUES (?, ?, 'driver_license', ?, ?, ?)
  `).run(config.SERVER_ID, playerId, submissionId, officerId, new Date().toISOString());

  let typeMenu;
  await handlePoliceUserSelect({
    customId: 'gv:police:license_revoke:select',
    guildId: config.SERVER_ID,
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    users: { first: () => ({ id: playerId }) },
    reply: async (payload) => { typeMenu = payload; return payload; },
  }, { db });
  const typeSelectId = typeMenu.components[0].components[0].data.custom_id;
  let revokeModal;
  await handlePoliceSelect({
    customId: typeSelectId,
    guildId: config.SERVER_ID,
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    values: ['driver_license'],
    showModal: async (modal) => { revokeModal = modal; return modal; },
    reply: async (payload) => payload,
  }, { db });
  assert.equal(revokeModal.data.custom_id, `gv:police:license-revoke-submit:${playerId}:driver_license`);

  let notification;
  let result;
  await handlePoliceModal({
    customId: revokeModal.data.custom_id,
    guildId: config.SERVER_ID,
    guild: { id: config.SERVER_ID, ownerId: 'server-owner' },
    member: officerMember(),
    user: { id: officerId },
    client: { users: { fetch: async () => ({ send: async (payload) => { notification = payload; } }) } },
    fields: { getTextInputValue: () => 'Unsafe driving review.' },
    deferReply: async () => {},
    editReply: async (payload) => { result = payload; return payload; },
    reply: async (payload) => { result = payload; return payload; },
  }, { db });
  assert.match(result.content, /certification revoked/i);
  assert.match(notification.content, /Unsafe driving review/);
  assert.deepEqual(db.prepare('SELECT status, revoked_by FROM driver_certifications WHERE guild_id = ? AND user_id = ? AND certification_type = ?')
    .get(config.SERVER_ID, playerId, 'driver_license'), { status: 'revoked', revoked_by: officerId });
  assert.equal(db.prepare("SELECT reason FROM staff_audit_logs WHERE action = 'driver_certification_revoked'").get().reason, 'Unsafe driving review.');
});

test('Police can publish the dashboard but only management can change feature switches', async (t) => {
  const db = createStore(t);
  setConfigValue(db, 'role_police', [policeRoleId]);
  const channel = {
    id: ticketChannelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async () => { throw new Error('dashboard should not publish when settings are denied'); },
  };
  let response;
  await handleTicketCommandRouter({
    commandName: 'police-dashboard',
    guild: { id: config.SERVER_ID, ownerId: 'server-owner', members: { me: {} } },
    guildId: config.SERVER_ID,
    channel,
    client: { user: { id: 'bot-user' }, channels: { fetch: async () => channel } },
    member: officerMember(),
    user: { id: officerId },
    options: { getChannel: () => null, getBoolean: (name) => name === 'ticket-deletion' ? false : null },
    reply: async (payload) => { response = payload; return payload; },
  }, { db });
  assert.match(response.content, /configured management roles only/i);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'POLICE_TICKET_DELETION_ENABLED'").get(), undefined);
});
