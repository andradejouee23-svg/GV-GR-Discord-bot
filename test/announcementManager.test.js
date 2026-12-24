const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MessageFlags } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { handleButton } = require('../src/buttons');
const { createPanelComponents } = require('../src/commands/clock');
const { handleOperationsCommand } = require('../src/commands/operations');
const { getConfigValue, setConfigValue } = require('../src/utils/discord');
const {
  buildAnnouncementComponents,
  buildAnnouncementEmbed,
  claimPublishedReward,
  createDraft,
  handleAnnouncementManagerInteraction,
  isHttpsUrl,
  parseColor,
  saveAnnouncementTemplateDefaults,
  templateData,
  templateLabels,
  validateDraft,
} = require('../src/commands/announcementManager');

const managerRoleId = '1556064708795306157';
const managerId = '1556064273472421888';
const hostId = '1556064708795306156';
const destinationId = '1666064708795306156';

function createTestDatabase(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-announcement-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_management', JSON.stringify([managerRoleId]));
  return db;
}

function createGuild() {
  const manager = { id: managerId, roles: { cache: new Map([[managerRoleId, { name: 'Admin' }]]) } };
  const host = { id: hostId, user: { id: hostId, username: 'Host' }, roles: { cache: new Map([[config.STAFF_ROLE_IDS[0], { name: 'Moderator' }]]) } };
  return {
    id: config.SERVER_ID,
    ownerId: 'server-owner',
    members: {
      me: {},
      fetch: async (id) => id === managerId ? manager : id === hostId ? host : null,
    },
    channels: { fetch: async () => null },
    roles: { fetch: async () => null },
  };
}

function openInteraction(guild, user = { id: managerId, username: 'Manager' }) {
  return {
    guild,
    user,
    reply: async (payload) => payload,
  };
}

test('session command and staff panel button open the same template selector', async (t) => {
  const db = createTestDatabase(t);
  const guild = createGuild();
  const commandInteraction = {
    ...openInteraction(guild),
    commandName: 'session',
    options: {
      getSubcommand: () => 'start',
      getUser: () => ({ id: hostId }),
    },
  };
  const commandReply = await handleOperationsCommand(commandInteraction, { db });

  const panelButton = createPanelComponents().flatMap((row) => row.components)
    .find((button) => button.data.custom_id === 'gv:ann:open');
  assert.ok(panelButton);
  const buttonReply = await handleButton({
    ...openInteraction(guild),
    customId: panelButton.data.custom_id,
  }, { db });

  const templateOptions = (payload) => payload.components[0].components[0].toJSON().options.map((option) => option.value);
  assert.deepEqual(templateOptions(commandReply), ['session_started', 'upcoming_session', 'special_event', 'custom']);
  assert.deepEqual(templateOptions(buttonReply), templateOptions(commandReply));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM announcement_drafts').get().count, 2);
});

test('stale Create Announcement buttons still open a fresh draft', async (t) => {
  const db = createTestDatabase(t);
  const reply = await handleAnnouncementManagerInteraction({
    ...openInteraction(createGuild()),
    customId: 'gv:ann:open:stale-draft-id',
  }, { db });
  assert.match(reply.content, /Choose a template/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM announcement_drafts WHERE status = 'draft'").get().count, 1);
});

test('Create Announcement offers a direct Add Button path and an action guide', async (t) => {
  const db = createTestDatabase(t);
  const draftId = createDraft(db, managerId);
  const draft = db.prepare('SELECT data_json FROM announcement_drafts WHERE id = ?').get(draftId);
  const data = JSON.parse(draft.data_json);
  data.template = 'custom';
  data.title = 'Community Update';
  db.prepare('UPDATE announcement_drafts SET data_json = ? WHERE id = ?')
    .run(JSON.stringify(data), draftId);
  const guild = createGuild();

  const addMenu = await handleAnnouncementManagerInteraction({
    ...openInteraction(guild),
    customId: `gv:ann:add_button:${draftId}`,
    message: {},
    isButton: () => true,
    isModalSubmit: () => false,
    update: async (payload) => payload,
  }, { db });
  const actionOptions = addMenu.components[0].components[0].toJSON().options;
  assert.deepEqual(actionOptions.slice(0, 5).map((option) => option.value), [
    'add_link', 'add_channel', 'add_role', 'add_private', 'add_reward',
  ]);

  const selectedAdd = await handleAnnouncementManagerInteraction({
    ...openInteraction(guild),
    customId: `gv:ann:edit:${draftId}`,
    message: {},
    values: ['add_button'],
    isStringSelectMenu: () => true,
    isButton: () => false,
    isModalSubmit: () => false,
    update: async (payload) => payload,
  }, { db });
  assert.equal(selectedAdd.components[0].components[0].toJSON().custom_id, `gv:ann:buttons:${draftId}`);

  let guide;
  await handleAnnouncementManagerInteraction({
    ...openInteraction(guild),
    customId: `gv:ann:action_guide:${draftId}`,
    message: {},
    isButton: () => true,
    isModalSubmit: () => false,
    reply: async (payload) => { guide = payload; return payload; },
  }, { db });
  assert.equal(guide.ephemeral, true);
  assert.match(guide.embeds[0].data.description, /HTTPS URL/);
  assert.match(guide.embeds[0].data.description, /economy reward/i);
});

test('all templates load and draft validation rejects unsafe URLs and invalid colors', async (t) => {
  const db = createTestDatabase(t);
  const ctx = { db };
  const templates = Object.keys(templateLabels);
  assert.deepEqual(templates, ['session_started', 'upcoming_session', 'special_event', 'custom']);
  const loaded = templates.map((template) => templateData(template, { hostId }, ctx));
  assert.equal(loaded[0].buttons[0].label, 'Launch Greenville RP');
  assert.ok(loaded[1].buttons.some((button) => button.type === 'channel'));
  assert.equal(loaded[2].buttons[0].type, 'channel');
  assert.equal(loaded[3].title, '');
  assert.deepEqual(loaded[3].buttons, []);

  assert.equal(parseColor('#4388D1'), 0x4388d1);
  assert.equal(parseColor('#abc'), null);
  assert.equal(isHttpsUrl('https://example.com/image.png'), true);
  assert.equal(isHttpsUrl('http://example.com/image.png'), false);
  const actionButtons = buildAnnouncementComponents({
    ...loaded[3],
    buttons: [
      { type: 'link', label: 'Launch', emoji: '🎮', target: 'https://example.com' },
      { type: 'channel', label: 'Open Channel', emoji: '📍', target: hostId },
      { type: 'role', label: 'Contact Role', emoji: '📨', target: managerRoleId },
      { type: 'feature', label: 'Wallet', emoji: '💰', action: 'wallet' },
    ],
  }, 'a'.repeat(32), config.SERVER_ID)[0].components.map((button) => button.toJSON());
  assert.equal(actionButtons[0].url, 'https://example.com');
  assert.equal(actionButtons[1].url, `https://discord.com/channels/${config.SERVER_ID}/${hostId}`);
  assert.equal(actionButtons[2].custom_id, `gv:ann:role:${'a'.repeat(32)}:${managerRoleId}`);
  assert.equal(actionButtons[3].custom_id, `gv:ann:feature:${'a'.repeat(32)}:3`);
  const invalid = {
    ...loaded[3],
    title: 'Announcement',
    color: 'not-hex',
    imageUrl: 'http://example.com/image.png',
    buttons: [{ type: 'link', label: 'Launch', emoji: '', target: 'javascript:alert(1)' }],
  };
  const errors = validateDraft(invalid).join('\n');
  assert.match(errors, /HEX value/);
  assert.match(errors, /HTTPS URL/);

  const draftId = createDraft(db, managerId);
  db.prepare('UPDATE announcement_drafts SET data_json = ? WHERE id = ?')
    .run(JSON.stringify(templateData('custom', {}, ctx)), draftId);
  const fields = {
    getTextInputValue: (key) => ({
      title: 'Edited title',
      description: 'Edited description',
      image: 'https://example.com/header.png',
      color: '#12AB34',
    })[key],
  };
  let editedReply;
  await handleAnnouncementManagerInteraction({
    ...openInteraction(createGuild()),
    customId: `gv:ann:content:${draftId}`,
    isButton: () => false,
    isModalSubmit: () => true,
    fields,
    reply: async (payload) => { editedReply = payload; return payload; },
  }, { db });

  const edited = JSON.parse(db.prepare('SELECT data_json FROM announcement_drafts WHERE id = ?').get(draftId).data_json);
  assert.equal(edited.title, 'Edited title');
  assert.equal(edited.imageUrl, 'https://example.com/header.png');
  assert.equal(edited.color, '#12AB34');
  assert.ok(editedReply.components);
});

test('Session Started template uses configured Quick Start defaults', (t) => {
  const db = createTestDatabase(t);
  for (const [key, value] of [
    ['SESSION_QUICK_START_NAME', 'Community Session'],
    ['SESSION_QUICK_START_DESCRIPTION', 'Tonight is a special event.'],
    ['SESSION_QUICK_START_IMAGE_URL', 'https://example.com/session.png'],
    ['SESSION_QUICK_START_COLOR', '#123456'],
    ['SESSION_QUICK_START_FOOTER', 'Join the community session'],
    ['SESSION_QUICK_START_BUTTON_URL', 'https://example.com/game'],
    ['SESSION_QUICK_START_BUTTON_URL_LABEL', 'Open the game'],
    ['SESSION_QUICK_START_BUTTON_URL_EMOJI', '🚗'],
    ['SESSION_QUICK_START_REWARD_AMOUNT', 250],
  ]) setConfigValue(db, key, value);

  const data = templateData('session_started', { hostId, sections: [] }, { db });
  assert.equal(data.title, 'Community Session');
  assert.equal(data.description, 'Tonight is a special event.');
  assert.equal(data.imageUrl, 'https://example.com/session.png');
  assert.equal(data.color, '#123456');
  assert.equal(data.destinationChannelId, config.SESSION_CHANNEL_ID);
  assert.equal(data.sessionRewardAmount, 250);
  const embed = buildAnnouncementEmbed(data, { guildId: config.SERVER_ID, sessionId: 7 });
  assert.match(embed.data.footer.text, /^Join the community session\n\nCheck-ins: 0/);
  assert.equal(embed.data.image.url, 'https://example.com/session.png');
  const buttons = buildAnnouncementComponents(data, 'a'.repeat(32), config.SERVER_ID, { sessionId: 7 })[0].components;
  assert.deepEqual(buttons.map((button) => button.data.label), ['Open the game', 'Check in']);
  assert.equal(buttons[1].data.emoji.name, '💵');
  assert.equal(buttons[1].data.custom_id, 'gv:session_checkin_reward:7');
  assert.ok(!buttons.some((button) => button.data.custom_id === 'gv:session_join:7'));
});

test('Session Started announcement editor saves its current content as future defaults', async (t) => {
  const db = createTestDatabase(t);
  const draftId = createDraft(db, managerId, hostId);
  const guild = createGuild();
  const editor = await handleAnnouncementManagerInteraction({
    ...openInteraction(guild),
    customId: `gv:ann:template:${draftId}`,
    values: ['session_started'],
    message: {},
    isButton: () => false,
    isModalSubmit: () => false,
    update: async (payload) => payload,
  }, { db });
  assert.ok(editor.components[1].components.some((button) => button.data.label === 'Save as Default'));
  const data = {
    ...templateData('session_started', { hostId, sections: [] }, { db }),
    title: 'Saved Community Session',
    description: 'A new default session announcement.',
    imageUrl: 'https://example.com/default-session.png',
    color: '#12AB34',
    sessionFooter: 'See you in Greenville.',
    sessionRewardAmount: 300,
    buttons: [{ type: 'link', label: 'Launch Server', emoji: '🎮', target: 'https://example.com/game', optional: true }],
  };
  db.prepare('UPDATE announcement_drafts SET data_json = ? WHERE id = ?').run(JSON.stringify(data), draftId);
  const saved = await handleAnnouncementManagerInteraction({
    ...openInteraction(guild),
    customId: `gv:ann:save_defaults:${draftId}`,
    message: {},
    isButton: () => true,
    update: async (payload) => payload,
  }, { db });

  assert.match(saved.content, /defaults saved/i);
  assert.equal(getConfigValue(db, 'SESSION_QUICK_START_NAME'), 'Saved Community Session');
  assert.equal(getConfigValue(db, 'SESSION_QUICK_START_DESCRIPTION'), 'A new default session announcement.');
  assert.equal(getConfigValue(db, 'SESSION_QUICK_START_IMAGE_URL'), 'https://example.com/default-session.png');
  assert.equal(getConfigValue(db, 'SESSION_QUICK_START_COLOR'), '#12AB34');
  assert.equal(getConfigValue(db, 'SESSION_QUICK_START_FOOTER'), 'See you in Greenville.');
  assert.equal(getConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL'), 'https://example.com/game');
  assert.equal(getConfigValue(db, 'SESSION_QUICK_START_REWARD_AMOUNT'), 300);
  const nextDraft = templateData('session_started', { hostId, sections: [] }, { db });
  assert.equal(nextDraft.title, 'Saved Community Session');
  assert.equal(nextDraft.description, 'A new default session announcement.');
});

test('announcement defaults can be saved per template and are shared with future drafts', async (t) => {
  const db = createTestDatabase(t);
  const emptyData = {
    title: '', description: '', imageUrl: '', color: '#4388D1', sections: [], buttons: [],
    destinationChannelId: null, mentionEveryone: false,
  };
  for (const template of ['upcoming_session', 'special_event']) {
    const data = templateData(template, emptyData, { db });
    data.title = `${template} shared default`;
    data.description = `Shared ${template} announcement content.`;
    data.buttons = [];
    saveAnnouncementTemplateDefaults(db, data);
    const nextDraft = templateData(template, emptyData, { db });
    assert.equal(nextDraft.title, data.title);
    assert.equal(nextDraft.description, data.description);
  }

  const draftId = createDraft(db, managerId);
  const customData = {
    ...templateData('custom', emptyData, { db }),
    title: 'Shared custom default',
    description: 'This default is shared with every manager.',
  };
  const editor = await handleAnnouncementManagerInteraction({
    ...openInteraction(createGuild()),
    customId: `gv:ann:template:${draftId}`,
    values: ['custom'],
    message: {},
    isButton: () => false,
    isModalSubmit: () => false,
    update: async (payload) => payload,
  }, { db });
  assert.ok(editor.components[1].components.some((button) => button.data.label === 'Save as Default'));
  db.prepare('UPDATE announcement_drafts SET data_json = ? WHERE id = ?').run(JSON.stringify(customData), draftId);
  const saved = await handleAnnouncementManagerInteraction({
    ...openInteraction(createGuild()),
    customId: `gv:ann:save_defaults:${draftId}`,
    message: {},
    isButton: () => true,
    update: async (payload) => payload,
  }, { db });
  assert.match(saved.content, /saved for all managers/i);
  const nextDraft = templateData('custom', emptyData, { db });
  assert.equal(nextDraft.title, 'Shared custom default');
  assert.equal(nextDraft.description, 'This default is shared with every manager.');
});

test('publish requires confirmation, authorizes managers, and prevents duplicate sends', async (t) => {
  const db = createTestDatabase(t);
  const guild = createGuild();
  const draftId = createDraft(db, managerId);
  const data = {
    ...templateData('custom', {}, { db }),
    title: 'Test Announcement',
    description: 'Details',
    imageUrl: 'https://example.com/announcement.png',
    buttonPosition: 'inside',
    imageDividerEnabled: true,
    buttonDividerEnabled: true,
    destinationChannelId: destinationId,
  };
  db.prepare('UPDATE announcement_drafts SET data_json = ? WHERE id = ?')
    .run(JSON.stringify(data), draftId);
  let publishedMessages = 0;
  let publishedPayload;
  const destination = {
    guildId: guild.id,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      publishedMessages += 1;
      publishedPayload = payload;
      return { channelId: destinationId, id: '1776064708795306156' };
    },
  };
  const client = { channels: { fetch: async (id) => id === destinationId ? destination : null } };
  const interaction = (action, userId = managerId) => {
    let lastReply;
    let lastUpdate;
    let deferred = false;
    return {
      ...openInteraction(guild, { id: userId, username: 'Manager' }),
      customId: `gv:ann:${action}:${draftId}`,
      client,
      message: {
        flags: {
          has: (flag) => action === 'confirm' && flag === MessageFlags.IsComponentsV2,
        },
      },
      isButton: () => true,
      get deferred() { return deferred; },
      deferUpdate: async () => { deferred = true; },
      editReply: async (payload) => {
        lastUpdate = payload;
        return payload;
      },
      update: async (payload) => {
        lastUpdate = payload;
        return payload;
      },
      reply: async (payload) => {
        lastReply = payload;
        return payload;
      },
      get lastReply() { return lastReply; },
      get lastUpdate() { return lastUpdate; },
    };
  };

  const previewInteraction = interaction('publish');
  const preview = await handleAnnouncementManagerInteraction(previewInteraction, { db });
  const previewContainer = preview.components[0].toJSON();
  assert.equal(preview.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
  assert.equal(Object.hasOwn(preview, 'content'), false);
  assert.ok(previewContainer.components.some((component) => component.type === 10
    && component.content.includes('Confirm publishing')));
  assert.ok(previewContainer.components.some((component) => component.type === 1
    && component.components.some((button) => button.label === 'Confirm Publish')));
  assert.equal(previewInteraction.deferred, true);
  assert.equal(publishedMessages, 0);

  const deniedInteraction = interaction('confirm', 'unauthorized-user');
  await handleAnnouncementManagerInteraction(deniedInteraction, { db });
  assert.ok(deniedInteraction.lastUpdate.flags & MessageFlags.IsComponentsV2);
  assert.match(deniedInteraction.lastUpdate.components[0].toJSON().components[0].content, /management roles only/i);
  assert.equal(publishedMessages, 0);

  const publishInteraction = interaction('confirm');
  const published = await handleAnnouncementManagerInteraction(publishInteraction, { db, client });
  assert.ok(published.flags & MessageFlags.IsComponentsV2);
  assert.equal(Object.hasOwn(published, 'content'), false);
  assert.match(published.components[0].toJSON().components[0].content, /Announcement published/);
  assert.equal(publishedMessages, 1);
  assert.equal(publishInteraction.deferred, true);
  assert.equal(publishedPayload.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
  assert.equal(Object.hasOwn(publishedPayload, 'content'), false);
  assert.equal(publishedPayload.components[0].toJSON().type, 17);
  const duplicateInteraction = interaction('confirm');
  await handleAnnouncementManagerInteraction(duplicateInteraction, { db, client });
  assert.match(duplicateInteraction.lastUpdate.components[0].toJSON().components[0].content, /already been published/i);
  assert.equal(publishedMessages, 1);
});

test('published announcement role buttons grant only the configured role', async (t) => {
  const db = createTestDatabase(t);
  const draftId = createDraft(db, managerId);
  const data = {
    ...templateData('custom', {}, { db }),
    title: 'Role Contact',
    buttons: [{ type: 'role', label: 'Contact Staff', target: managerRoleId }],
  };
  db.prepare("UPDATE announcement_drafts SET data_json = ?, status = 'published' WHERE id = ?")
    .run(JSON.stringify(data), draftId);
  const role = { id: managerRoleId, name: 'Admin' };
  const granted = [];
  const guild = {
    roles: { fetch: async (id) => id === managerRoleId ? role : null },
    members: {
      me: {
        permissions: { has: () => true },
        roles: { highest: { comparePositionTo: () => 1 } },
      },
    },
  };
  const interaction = {
    customId: `gv:ann:role:${draftId}:${managerRoleId}`,
    guild,
    user: { id: hostId },
    member: {
      roles: {
        add: async (grantedRole, reason) => { granted.push({ role: grantedRole, reason }); },
      },
    },
    reply: async (payload) => payload,
  };

  const reply = await handleAnnouncementManagerInteraction(interaction, { db });
  assert.deepEqual(granted, [{
    role,
    reason: `Announcement role button ${draftId}`,
  }]);
  assert.match(reply.content, /Role granted/);
});

test('announcement private buttons DM their configured text and reward buttons enforce persistent cooldowns', async (t) => {
  const db = createTestDatabase(t);
  const draftId = createDraft(db, managerId);
  const data = {
    ...templateData('custom', {}, { db }),
    title: 'Community rewards',
    buttons: [
      { type: 'private', label: 'Get details', emoji: '', message: 'Your private details.' },
      { type: 'reward', label: 'Claim reward', emoji: '💵', amount: 250, cooldownMinutes: 60 },
    ],
  };
  db.prepare(`
    UPDATE announcement_drafts
    SET data_json = ?, status = 'published', channel_id = ?, message_id = ?
    WHERE id = ?
  `).run(JSON.stringify(data), destinationId, 'published-message', draftId);

  let dm;
  let privateReply;
  await handleAnnouncementManagerInteraction({
    customId: `gv:ann:private:${draftId}:0`,
    message: { id: 'published-message' },
    channelId: destinationId,
    user: {
      id: hostId,
      send: async (payload) => { dm = payload; },
    },
    reply: async (payload) => { privateReply = payload; return payload; },
  }, { db });
  assert.equal(dm.content, 'Your private details.');
  assert.deepEqual(dm.allowedMentions, { parse: [] });
  assert.match(privateReply.content, /sent you a private message/i);
  assert.equal(privateReply.ephemeral, true);

  const firstClaim = claimPublishedReward(db, draftId, 1, hostId, new Date('2025-01-01T00:00:00Z'));
  assert.equal(firstClaim.claimed, true);
  assert.equal(firstClaim.amount, 250);
  const wallet = db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(hostId);
  assert.equal(wallet.wallet_balance, 250);

  const cooldownClaim = claimPublishedReward(db, draftId, 1, hostId, new Date('2025-01-01T00:30:00Z'));
  assert.equal(cooldownClaim.claimed, false);
  assert.equal(cooldownClaim.reason, 'cooldown');
  const afterCooldown = claimPublishedReward(db, draftId, 1, hostId, new Date('2025-01-01T01:00:00Z'));
  assert.equal(afterCooldown.claimed, true);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(hostId).wallet_balance, 500);

  const invalidDraftId = createDraft(db, managerId);
  db.prepare(`
    UPDATE announcement_drafts
    SET data_json = ?, status = 'published'
    WHERE id = ?
  `).run(JSON.stringify({
    ...data,
    buttons: [{ type: 'reward', label: 'Invalid reward', amount: 250, cooldownMinutes: 10081 }],
  }), invalidDraftId);
  const invalidClaim = claimPublishedReward(db, invalidDraftId, 0, hostId, new Date('2025-01-01T00:00:00Z'));
  assert.deepEqual(invalidClaim, { claimed: false, reason: 'unavailable' });
});