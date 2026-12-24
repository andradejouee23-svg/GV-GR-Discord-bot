const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { createDatabase } = require('../src/database');
const {
  handleCustomPanelButton,
  handleCustomPanelChannelSelect,
  handleCustomPanelModal,
  handleCustomPanelSelect,
  executePanelAction,
  executeRoleGateAction,
  panelPreviewPayload,
  parsePanelButtons,
  parseRoleGateAction,
  parseReactionGateAction,
  parsePanelDropdown,
} = require('../src/commands/customPanels');
const { addOrUpdateQuestion, createUniversalForm, setFormEnabled } = require('../src/commands/universalForms');
const { setConfigValue } = require('../src/utils/discord');

const guildId = '1551269087492047058';
const managerId = '1666064708795306156';
const managerRoleId = '1666064708795306158';
const oldChannelId = '1666064708795306159';
const newChannelId = '1666064708795306160';

function openStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-custom-panels-'));
  const db = createDatabase(path.join(directory, 'panels.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function managerGuild() {
  return {
    members: {
      fetch: async (userId) => ({
        id: userId,
        roles: { cache: new Map(userId === managerId ? [[managerRoleId, {}]] : []) },
      }),
    },
  };
}

function insertPanel(db, { panelId, channelId = null, messageId = null }) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO custom_panels
      (panel_id, guild_id, name, title, description, color_hex, footer_text, channel_id, message_id, created_by, created_at, updated_at)
    VALUES (?, ?, 'Test panel', 'Panel title', '', '#4388D1', '', ?, ?, ?, ?, ?)
  `).run(panelId, guildId, channelId, messageId, managerId, now, now);
}

function managerInteraction(customId, db, client) {
  return {
    customId,
    guildId,
    guild: { ...managerGuild(), members: { ...managerGuild().members, me: {} } },
    user: { id: managerId },
    client,
    values: [newChannelId],
    update: async (payload) => payload,
    deferUpdate: async () => {},
    editReply: async (payload) => payload,
    followUp: async (payload) => payload,
    reply: async (payload) => payload,
  };
}

function flattenComponents(components) {
  return components.flatMap((component) => [
    component,
    ...flattenComponents(component.components ?? []),
  ]);
}

test('management can create and edit a custom panel and save validated buttons', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const client = {};
  const create = managerInteraction('gv:custom_panel:create', db, client);
  create.showModal = async (modal) => modal;
  assert.equal((await handleCustomPanelButton(create, { db })).toJSON().custom_id, 'gv:custom_panel:modal:create');

  const createValues = {
    name: 'Community panel',
    title: '',
    description: 'Useful player tools.',
    color: '#4388D1',
    footer: '',
  };
  await handleCustomPanelModal({
    ...managerInteraction('gv:custom_panel:modal:create', db, client),
    fields: { getTextInputValue: (key) => createValues[key] },
  }, { db });
  const panel = db.prepare('SELECT * FROM custom_panels WHERE guild_id = ?').get(guildId);
  assert.equal(panel.name, 'Community panel');
  assert.equal(panel.title, '');
  const controls = await handleCustomPanelSelect({
    ...managerInteraction('gv:custom_panel:select', db, client),
    values: [panel.panel_id],
  }, { db });
  assert.ok(flattenComponents(controls.components)
    .some((button) => button.data.custom_id === `gv:custom_panel:guide:${panel.panel_id}`));
  assert.ok(flattenComponents(controls.components)
    .some((button) => button.data.custom_id === `gv:custom_panel:delete:${panel.panel_id}`
      && button.data.label === 'Delete Panel'));
  const guide = await handleCustomPanelButton(managerInteraction(`gv:custom_panel:guide:${panel.panel_id}`, db, client), { db });
  const guideText = JSON.stringify(guide.embeds[0].toJSON());
  for (const action of [
    'wallet', 'work', 'vehicle_register', 'vehicle_mine', 'atsv', 'driver_license', 'panel:economy',
    'form:<form-id>', 'support_ticket', 'staff_checkin', 'staff_checkout', 'staff_stats',
    'staff_leaderboard', 'staff_weekly', 'staff_streak', 'announcement', 'economy_management',
    'forms_management', 'vehicles_management', 'clear_bot_messages', 'session_quick_start',
    'session_start', 'session_end',
  ]) {
    assert.ok(guideText.includes(action), `Action guide is missing ${action}`);
  }
  const staffActionLines = [
    'Staff Check In||success|staff_checkin',
    'Staff Check Out||danger|staff_checkout',
    'My Stats||primary|staff_stats',
    'Leaderboard||primary|staff_leaderboard',
    'Weekly Goal||secondary|staff_weekly',
    'My Streak||secondary|staff_streak',
    'Announcement||primary|announcement',
    'Economy||success|economy_management',
    'Forms||primary|forms_management',
    'Vehicles||secondary|vehicles_management',
    'Clear Bot Messages||danger|clear_bot_messages',
    'Quick Start||success|session_quick_start',
    'Start Session||success|session_start',
    'End Session||danger|session_end',
  ].join('\n');
  assert.equal(parsePanelButtons(db, guildId, staffActionLines).error, undefined);
});

test('managing a custom panel acknowledges its dropdown before authorization', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'f'.repeat(32);
  insertPanel(db, { panelId });
  const interaction = managerInteraction('gv:custom_panel:select', db, {});
  const order = [];
  let response;
  const fetchMember = interaction.guild.members.fetch;
  interaction.guild.members.fetch = async (...args) => {
    order.push('authorization');
    assert.equal(interaction.deferred, true);
    return fetchMember(...args);
  };
  interaction.deferUpdate = async function deferUpdate() {
    order.push('acknowledged');
    this.deferred = true;
  };
  interaction.update = async () => { throw new Error('deferred panel selects must use editReply'); };
  interaction.editReply = async (payload) => {
    order.push('updated');
    response = payload;
    return payload;
  };
  let editorPanel;
  interaction.followUp = async (payload) => {
    order.push('opened');
    editorPanel = payload;
    return payload;
  };
  interaction.values = [panelId];

  await handleCustomPanelSelect(interaction, { db });

  assert.deepEqual(order, ['acknowledged', 'authorization', 'updated', 'opened']);
  assert.match(response.content, /editor opened/i);
  assert.deepEqual(response.components, []);
  assert.ok(editorPanel.flags & MessageFlags.IsComponentsV2);
  assert.equal('embeds' in editorPanel, false);
  assert.ok(flattenComponents(editorPanel.components)
    .some((component) => component.data?.custom_id === `gv:custom_panel:guide:${panelId}`));

  const failedFollowUp = managerInteraction('gv:custom_panel:select', db, {});
  failedFollowUp.values = [panelId];
  failedFollowUp.followUp = async () => { throw new Error('Discord rejected the editor panel'); };
  let visibleError;
  failedFollowUp.editReply = async (payload) => { visibleError = payload; return payload; };
  await handleCustomPanelSelect(failedFollowUp, { db });
  assert.match(visibleError.content, /Could not open the Test panel editor/i);
});

test('custom panel Add Action offers supported presets and saves a selected feature action', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'e'.repeat(32);
  insertPanel(db, { panelId });
  const client = {};

  const groupPicker = await handleCustomPanelButton(
    managerInteraction(`gv:custom_panel:add_action:${panelId}`, db, client),
    { db },
  );
  const groupSelect = groupPicker.components[0].components[0].toJSON();
  assert.equal(groupSelect.custom_id, `gv:custom_panel:add_action_group:${panelId}`);

  const actionMenu = await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:add_action_group:${panelId}`, db, client),
    values: ['feature_0'],
    update: async (payload) => payload,
  }, { db });
  const actionSelect = actionMenu.components[0].components[0].toJSON();
  assert.ok(actionSelect.options.some((option) => option.value === 'staff_checkin'));

  let modal;
  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:add_action:feature_0:${panelId}`, db, client),
    values: ['staff_checkin'],
    showModal: async (value) => { modal = value; return value; },
  }, { db });
  assert.match(modal.data.custom_id, /modal:add_action_\d+:/);

  await handleCustomPanelModal({
    ...managerInteraction(modal.data.custom_id, db, client),
    fields: {
      getTextInputValue: (key) => ({
        label: 'Staff Check In',
        emoji: '🕐',
        style: 'success',
        action: 'staff_checkin',
      })[key],
    },
  }, { db });
  assert.deepEqual(db.prepare(`
    SELECT label, action_type, action_value FROM custom_panel_buttons WHERE panel_id = ?
  `).get(panelId), {
    label: 'Staff Check In',
    action_type: 'feature',
    action_value: 'staff_checkin',
  });

  const edit = managerInteraction(`gv:custom_panel:edit:${panelId}`, db, client);
  edit.showModal = async (modal) => modal;
  assert.equal((await handleCustomPanelButton(edit, { db })).toJSON().custom_id, `gv:custom_panel:modal:edit:${panelId}`);
  const editValues = { name: 'Player panel', title: 'Player tools', description: '', color: '22AA44', footer: '' };
  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:edit:${panelId}`, db, client),
    fields: { getTextInputValue: (key) => editValues[key] },
  }, { db });
  assert.equal(db.prepare('SELECT name, title FROM custom_panels WHERE panel_id = ?').get(panelId).title, 'Player tools');

  const buttonEdit = managerInteraction(`gv:custom_panel:buttons:${panelId}`, db, client);
  buttonEdit.showModal = async (modal) => modal;
  assert.equal((await handleCustomPanelButton(buttonEdit, { db })).toJSON().custom_id, `gv:custom_panel:modal:buttons:${panelId}`);
  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panelId}`, db, client),
    fields: { getTextInputValue: () => 'Wallet||secondary|wallet\nShop||secondary|shop', getCheckboxGroup: () => [] },
  }, { db });
  const originalButtons = db.prepare('SELECT button_id, label FROM custom_panel_buttons WHERE panel_id = ? ORDER BY position').all(panelId);
  assert.equal(originalButtons.length, 2);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panelId}`, db, client),
    fields: { getTextInputValue: () => 'Shop||secondary|shop\nWallet||secondary|wallet', getCheckboxGroup: () => [] },
  }, { db });
  const reorderedButtons = db.prepare('SELECT button_id, label FROM custom_panel_buttons WHERE panel_id = ? ORDER BY position').all(panelId);
  assert.deepEqual(reorderedButtons, [
    { button_id: originalButtons[1].button_id, label: 'Shop' },
    { button_id: originalButtons[0].button_id, label: 'Wallet' },
  ]);

  const panelControlPreview = await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:select`, db, client),
    values: [panelId],
  }, { db });
  assert.ok(!flattenComponents(panelControlPreview.components)
    .some((button) => button.data?.custom_id?.includes(':versions:')));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM custom_panel_versions WHERE panel_id = ?')
    .get(panelId).count, 0);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panelId}`, db, client),
    fields: { getTextInputValue: () => 'Website|🌐|primary|link:https://example.com/rules', getCheckboxGroup: () => [] },
  }, { db });
  const linkPreview = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId));
  const linkButton = linkPreview.components.flatMap((component) => component.components ?? [])
    .find((component) => component.data?.style === 5);
  assert.equal(linkButton.toJSON().style, 5);
  assert.equal(linkButton.toJSON().url, 'https://example.com/rules');
  const maximumUrl = `https://example.com/${'a'.repeat(492)}`;
  assert.equal(maximumUrl.length, 512);
  assert.equal(parsePanelButtons(db, guildId, `Long URL||primary|link:${maximumUrl}`).error, undefined);
  assert.match(parsePanelButtons(db, guildId, `Long URL||primary|link:${maximumUrl}x`).error, /valid HTTPS URL/i);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:edit:${panelId}`, db, client),
    fields: { getTextInputValue: (key) => ({ name: 'Player panel', title: '', description: '', color: '#4388D1', footer: '' })[key] },
  }, { db });
  const blankTitleEdit = managerInteraction(`gv:custom_panel:edit:${panelId}`, db, client);
  blankTitleEdit.showModal = async (modal) => modal.toJSON();
  const blankTitleModal = await handleCustomPanelButton(blankTitleEdit, { db });
  assert.equal(blankTitleModal.components[1].components[0].value, undefined);
  const blankTitlePreview = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId));
  assert.equal('embeds' in blankTitlePreview, false);
  assert.doesNotMatch(JSON.stringify(blankTitlePreview.components[0].toJSON()), /## Player tools/);
});

test('published custom-panel Staff Center actions preserve interaction methods and acknowledge clicks', async (t) => {
  const db = openStore(t);
  const panelId = 'a'.repeat(32);
  const staffId = 'panel-staff';
  const staffRoleId = '1666064708795306161';
  const actions = [
    'staff_checkin',
    'staff_checkout',
    'staff_stats',
    'staff_leaderboard',
    'staff_weekly',
    'staff_streak',
  ];
  insertPanel(db, { panelId });
  setConfigValue(db, 'role_staff', [staffRoleId]);
  const parsed = parsePanelButtons(db, guildId,
    actions.map((action, index) => `Staff action ${index}||primary|${action}`).join('\n'));
  assert.equal(parsed.error, undefined);
  for (const button of parsed.buttons) {
    db.prepare(`
      INSERT INTO custom_panel_buttons
        (button_id, panel_id, position, label, emoji, style, action_type, action_value)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('b'.repeat(31) + button.position, panelId, button.position, button.label, button.emoji,
      button.style, button.type, button.value);
  }

  for (const button of db.prepare('SELECT button_id FROM custom_panel_buttons ORDER BY position').all()) {
    let response;
    const interaction = {
      customId: `gv:custom_panel:button:${button.button_id}`,
      guildId,
      guild: { ownerId: 'server-owner' },
      member: { id: staffId, roles: { cache: new Map([[staffRoleId, { name: 'Staff' }]]) } },
      user: { id: staffId, username: 'Panel Staff' },
      client: { channels: { fetch: async () => null } },
      deferred: false,
      deferReply: async () => { interaction.deferred = true; },
      editReply: async (payload) => { response = payload; return payload; },
    };

    await handleCustomPanelButton(interaction, { db });
    assert.equal(interaction.deferred, true);
    assert.ok(response, `Custom panel action ${button.button_id} should respond.`);
  }
});

test('custom-panel Economy and session actions preserve Discord interaction methods', async (t) => {
  const db = openStore(t);
  const panelId = 'a'.repeat(32);
  const economyRoleId = '1666064708795306162';
  const staffRoleId = '1666064708795306163';
  const sessionChannelId = '1666064708795306164';
  const roles = new Map([
    [managerRoleId, {}],
    [economyRoleId, {}],
    [staffRoleId, {}],
  ]);
  setConfigValue(db, 'role_management', [managerRoleId]);
  setConfigValue(db, 'role_staff', [staffRoleId]);
  setConfigValue(db, 'ECONOMY_MANAGEMENT_ROLE_ID', economyRoleId);
  setConfigValue(db, 'SESSION_CHANNEL_ID', sessionChannelId);
  setConfigValue(db, 'STAFF_LOG_CHANNEL_ID', null);
  setConfigValue(db, 'STAFF_ACTIVITY_CHANNEL_ID', null);
  insertPanel(db, { panelId });

  const sent = [];
  const edited = [];
  const channel = {
    id: sessionChannelId,
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { id: `session-message-${sent.length}`, channelId: sessionChannelId };
    },
    messages: {
      fetch: async () => ({
        author: { id: 'panel-bot' },
        edit: async (payload) => { edited.push(payload); },
      }),
    },
  };
  const client = {
    user: { id: 'panel-bot' },
    channels: { fetch: async () => channel },
  };
  const member = {
    id: managerId,
    roles: { cache: roles },
  };
  const guild = {
    id: guildId,
    ownerId: 'server-owner',
    iconURL: () => null,
    members: { fetch: async () => ({ ...member, user: { username: 'Panel Manager' } }) },
  };
  const interactionMethods = {
    reply: async function (payload) { this.response = payload; return payload; },
    showModal: async function (modal) { this.modal = modal; return modal; },
  };
  const interaction = Object.assign(Object.create(interactionMethods), {
    customId: `gv:custom_panel:button:${'b'.repeat(32)}`,
    guildId,
    guild,
    member,
    user: { id: managerId, username: 'Panel Manager' },
    client,
  });
  const parsed = parsePanelButtons(db, guildId, [
    'Economy||success|economy_management',
    'Start Session||success|session_start',
    'Quick Start||success|session_quick_start',
    'End Session||danger|session_end',
  ].join('\n'));
  assert.equal(parsed.error, undefined);

  await executePanelAction(interaction, { db }, parsed.buttons[0].type, parsed.buttons[0].value);
  assert.equal(interaction.response.ephemeral, true);
  assert.match(interaction.response.embeds[0].data.title, /Economy/i);

  await executePanelAction(interaction, { db }, parsed.buttons[1].type, parsed.buttons[1].value);
  assert.equal(interaction.modal.data.custom_id, `gv:session_panel_start:${managerId}`);

  await executePanelAction(interaction, { db }, parsed.buttons[2].type, parsed.buttons[2].value);
  assert.match(interaction.response.content, /Session #1 started/);
  assert.equal(db.prepare("SELECT status FROM sessions WHERE id = 1").get().status, 'active');
  assert.equal(sent.length, 1);

  await executePanelAction(interaction, { db }, parsed.buttons[3].type, parsed.buttons[3].value);
  assert.match(interaction.response.content, /Session #1 ended/);
  assert.equal(db.prepare("SELECT status FROM sessions WHERE id = 1").get().status, 'completed');
  assert.equal(edited.length, 1);
});

test('all custom panels render Discord headings and custom emoji in titles, buttons, and dropdowns', (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'c'.repeat(32);
  const emoji = '<a:gvfire:12345678901234567>';
  insertPanel(db, { panelId });
  db.prepare('UPDATE custom_panels SET title = ?, description = ? WHERE panel_id = ?')
    .run('# <a:gvfire:12345678901234567> Community', '# Welcome\n## Start here\n**Read the rules**', panelId);
  const parsedButtons = parsePanelButtons(db, guildId, `Open wallet|${emoji}|success|wallet`);
  assert.equal(parsedButtons.buttons[0].emoji, emoji);
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, ?, ?, ?, ?, ?)
  `).run('a'.repeat(32), panelId, parsedButtons.buttons[0].label, parsedButtons.buttons[0].emoji,
    parsedButtons.buttons[0].style, parsedButtons.buttons[0].type, parsedButtons.buttons[0].value);

  const parsedDropdown = parsePanelDropdown(db, guildId, 'Choose an action',
    `View wallet|Show balance|${emoji}|wallet`);
  assert.equal(parsedDropdown.options[0].emoji, emoji);
  db.prepare('INSERT INTO custom_panel_dropdowns (panel_id, placeholder, options_json) VALUES (?, ?, ?)')
    .run(panelId, parsedDropdown.placeholder, JSON.stringify(parsedDropdown.options));

  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  const preview = panelPreviewPayload(db, panel);
  assert.equal(preview.flags, MessageFlags.IsComponentsV2);
  const serialized = JSON.stringify(preview.components[0].toJSON());
  assert.match(serialized, /# <a:gvfire:12345678901234567> Community/);
  assert.match(serialized, /## Start here/);
  const controls = preview.components.flatMap((component) => component.components ?? []);
  const actionButton = controls.find((component) => component.data?.type === 2);
  const dropdown = controls.find((component) => component.data?.type === 3);
  assert.equal(actionButton.toJSON().emoji.id, '12345678901234567');
  assert.equal(actionButton.toJSON().emoji.animated, true);
  assert.equal(dropdown.toJSON().options[0].emoji.id, '12345678901234567');
  assert.equal(dropdown.toJSON().options[0].emoji.animated, true);
});

test('custom panels support the member-count variable', (t) => {
  const db = openStore(t);
  const panelId = '1'.repeat(32);
  insertPanel(db, { panelId });
  db.prepare('UPDATE custom_panels SET description = ? WHERE panel_id = ?')
    .run('Current members: {{member_count}}', panelId);
  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  const payload = panelPreviewPayload(db, panel, {
    variables: { member_count: 1234 },
  });
  assert.match(JSON.stringify(payload), /Current members: 1234/);
});

test('custom panel actions accept only supported features, enabled forms, and panel keys', (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Test form',
    destinationChannelId: newChannelId,
  });

  test('custom panel role-gate actions support protected links, roles, rewards, and reply panels', (t) => {
    const db = openStore(t);
    const roleId = '1666064708795306158';
    const replyPanelId = 'b'.repeat(32);
    db.prepare(`
      INSERT INTO custom_panels
        (panel_id, guild_id, name, title, description, color_hex, footer_text, created_by, created_at, updated_at)
      VALUES (?, ?, 'Reply panel', 'Reply', '', '#4388D1', '', 'manager', ?, ?)
    `).run(replyPanelId, guildId, new Date().toISOString(), new Date().toISOString());

    for (const action of [
      `role_gate:${roleId};link:https://example.com`,
      `role_gate:${roleId};role:${roleId}`,
      `role_gate:${roleId};reward:500`,
      `role_gate:${roleId};reply-panel:${replyPanelId}`,
    ]) {
      assert.ok(parseRoleGateAction(db, guildId, action));
    }
    assert.equal(parseRoleGateAction(db, guildId,
      `role_gate:${roleId};form:missing`), null);
  });

  test('custom panel role-gate actions deny missing roles and run protected links for eligible members', async (t) => {
    const db = openStore(t);
    const roleId = '1666064708795306158';
    const action = `role_gate:${roleId};link:https://example.com`;
    const guild = {
      id: guildId,
      name: 'GV GR',
      memberCount: 123,
      roles: {
        fetch: async () => ({ id: roleId, name: 'Central Role' }),
      },
      members: {
        fetch: async () => ({ roles: { cache: new Map() } }),
      },
    };
    let denied;
    await executeRoleGateAction({
      guildId,
      guild,
      client: { guilds: { cache: new Map([[guildId, guild]]) } },
      user: { id: 'member-id', username: 'Member' },
      member: { roles: { cache: new Map() } },
      reply: async (payload) => { denied = payload; return payload; },
    }, { db }, action);
    assert.equal(denied.ephemeral, true);
    assert.match(JSON.stringify(denied.components), /Role Required/);
    assert.match(
      JSON.stringify(denied.components),
      /<@member-id>, you need the \*\*Central Role\*\* role to use this action\./,
    );

    let allowed;
    await executeRoleGateAction({
      guildId,
      guild,
      client: { guilds: { cache: new Map([[guildId, guild]]) } },
      user: { id: 'member-id', username: 'Member' },
      member: { roles: { cache: new Map([[roleId, {}]]) } },
      reply: async (payload) => { allowed = payload; return payload; },
    }, { db }, action);
    assert.equal(allowed.ephemeral, true);
    assert.equal(allowed.components[0].components[0].data.style, 5);
    assert.equal(allowed.components[0].components[0].data.url, 'https://example.com');
  });

  const privatePanelId = 'd'.repeat(32);
  insertPanel(db, { panelId: privatePanelId });

  addOrUpdateQuestion(db, formId, null, { label: 'Details', answerType: 'short', required: true });
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });

  const parsed = parsePanelButtons(db, guildId, [
    'Wallet||secondary|wallet',
    `Apply|📝|success|form:${formId}`,
    'Economy||primary|panel:economy',
    'Public Leaderboard|🏆|primary|public_leaderboard',
    `Details||primary|reply-panel:${privatePanelId}`,
    'Claim 250||success|reward:250',
    'Check in||success|checkin',
  ].join('\n'));
  assert.equal(parsed.buttons.length, 7);
  assert.equal(parsed.buttons[1].type, 'form');
  assert.deepEqual(
    { type: parsed.buttons[3].type, value: parsed.buttons[3].value },
    { type: 'feature', value: 'public_leaderboard' },
  );
  assert.match(parsePanelButtons(db, guildId, 'Run code||danger|shell').error, /supported feature/i);
  assert.match(parsePanelButtons(db, guildId, 'Apply||success|form:missing').error, /enabled Universal Form/i);
  assert.match(parsePanelButtons(db, guildId, 'Wallet||invalid|wallet').error, /supported style/i);
  assert.match(parsePanelButtons(db, guildId, 'Claim||success|reward:0').error, /1 to 1,000,000,000/i);
  assert.equal(parsePanelButtons(db, guildId, 'Check in||success|checkin').buttons[0].value, 'checkin');
});

test('custom panel button and dropdown parsers accept emoji sequences and reject non-emoji text', (t) => {
  const db = openStore(t);
  const validEmojis = ['👨‍👩‍👧‍👦', '🇨🇦', '1️⃣', '🏳️‍🌈', '👍🏽'];
  for (const emoji of validEmojis) {
    assert.equal(parsePanelButtons(db, guildId, `Action|${emoji}|primary|wallet`).error, undefined);
    assert.equal(parsePanelDropdown(db, guildId, 'Choose', `Action||${emoji}|wallet`).error, undefined);
  }

  for (const emoji of ['not-an-emoji', ':smile:', '😀 😀', '1', '<:broken:1234>']) {
    assert.match(parsePanelButtons(db, guildId, `Action|${emoji}|primary|wallet`).error, /invalid emoji/i);
    assert.match(parsePanelDropdown(db, guildId, 'Choose', `Action||${emoji}|wallet`).error, /invalid emoji/i);
  }
});

test('custom-panel support tickets create private channels, prevent duplicates, and can be closed', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_staff', [managerRoleId]);
  setConfigValue(db, 'role_support_admin', [managerRoleId]);
  const parsed = parsePanelButtons(db, guildId, 'Get Help|🎫|primary|support_ticket');
  assert.equal(parsed.error, undefined);
  assert.deepEqual(
    { type: parsed.buttons[0].type, value: parsed.buttons[0].value },
    { type: 'panel', value: 'support_ticket' },
  );
  const sent = [];
  let channelOptions;
  const channel = {
    id: '1666064708795306161',
    send: async (payload) => { sent.push(payload); },
    permissionOverwrites: { edit: async () => {} },
    delete: async () => {},
  };
  const guild = {
    id: guildId,
    roles: { cache: new Map([[managerRoleId, {}]]) },
    members: { me: { id: '1666064708795306162' } },
    channels: { create: async (options) => { channelOptions = options; return channel; } },
  };
  const interaction = {
    customId: '',
    guildId,
    guild,
    user: { id: 'support-player', username: 'Support Player' },
    deferReply: async () => {},
    editReply: async (payload) => payload,
    reply: async (payload) => payload,
  };
  const panelId = 'e'.repeat(32);
  const buttonId = 'f'.repeat(32);
  insertPanel(db, { panelId });
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, 'Get Help', '🎫', 'primary', 'panel', 'support_ticket')
  `).run(buttonId, panelId);
  const opened = await handleCustomPanelButton({
    ...interaction,
    customId: `gv:custom_panel:button:${buttonId}`,
  }, { db });
  assert.match(opened.content, /private support ticket is open/);
  assert.ok(channelOptions.permissionOverwrites[0].deny.includes(PermissionFlagsBits.ViewChannel));
  assert.equal(channelOptions.permissionOverwrites.find((overwrite) => overwrite.id === interaction.user.id)?.id, interaction.user.id);
  assert.equal(sent[0].flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(sent[0].components[0].toJSON()), /Close Ticket/);
  assert.match(JSON.stringify(sent[0].components[0].toJSON()), new RegExp(`<@&${managerRoleId}>`));
  assert.deepEqual(sent[0].allowedMentions.roles, [managerRoleId]);
  const ticket = db.prepare('SELECT * FROM support_tickets WHERE user_id = ?').get(interaction.user.id);
  assert.equal(ticket.status, 'open');
  assert.equal(ticket.channel_id, channel.id);

  const duplicate = await handleCustomPanelButton({
    ...interaction,
    customId: `gv:custom_panel:button:${buttonId}`,
    reply: async (payload) => payload,
  }, { db });
  assert.match(duplicate.content, /already have an open support ticket/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM support_tickets WHERE user_id = ?').get(interaction.user.id).count, 1);

  let closed;
  let deleted = false;
  await handleCustomPanelButton({
    customId: `gv:support_ticket:close:${ticket.ticket_id}`,
    guildId,
    channelId: channel.id,
    channel: { ...channel, delete: async () => { deleted = true; } },
    member: { roles: { cache: new Map() } },
    user: { id: interaction.user.id },
    message: { edit: async (payload) => { closed = payload; } },
    reply: async (payload) => payload,
  }, { db });
  assert.equal(db.prepare('SELECT status FROM support_tickets WHERE ticket_id = ?').get(ticket.ticket_id).status, 'closed');
  assert.match(JSON.stringify(closed.components[0].toJSON()), /Ticket Closed/);
  assert.equal(deleted, true);
});

test('reaction gates validate exact reactions and privately show the destination panel or denial link', async (t) => {
  const db = openStore(t);
  const panelId = 'a'.repeat(32);
  insertPanel(db, { panelId });
  db.prepare('UPDATE custom_panels SET name = ?, title = ?, description = ? WHERE panel_id = ?')
    .run('Rules Complete', '## Rules Complete', '**Welcome** <a:gvfire:12345678901234567>', panelId);
  const messageLink = `https://discord.com/channels/${guildId}/${oldChannelId}/${newChannelId}`;
  const actionValue = `reaction_gate:${messageLink};✅;${panelId}`;
  const parsed = parseReactionGateAction(db, guildId, actionValue);
  assert.equal(parsed.requiredEmoji, '✅');
  assert.equal(parsed.destinationPanelName, 'Rules Complete');
  assert.equal(parseReactionGateAction(db, '1551269087492047059', actionValue), null);
  assert.equal(parseReactionGateAction(db, guildId,
    `reaction_gate:${messageLink};<a:rules:12345678901234567>;${panelId}`).requiredEmoji,
  '<a:rules:12345678901234567>');
  assert.equal(parsePanelButtons(db, guildId, `Read Rules||primary|${actionValue}`).error, undefined);
  assert.match(parsePanelButtons(db, guildId,
    `Read Rules||primary|reaction_gate:https://example.com/${guildId}/${oldChannelId}/${newChannelId};✅;${panelId}`).error,
  /same-server-message-link/i);

  const makeInteraction = (userId, reactionUsers, reactionEmoji = { name: '✅', id: null }) => {
    let response;
    const reaction = {
      emoji: reactionEmoji,
      users: { fetch: async (options) => typeof reactionUsers === 'function' ? reactionUsers(options) : reactionUsers },
    };
    const channel = {
      guildId,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      messages: {
        fetch: async (options) => {
          assert.deepEqual(options, { message: newChannelId, force: true });
          return {
          guildId,
          reactions: { cache: { find: (predicate) => predicate(reaction) ? reaction : undefined } },
          };
        },
      },
    };
    return {
      get response() { return response; },
      interaction: {
        guildId,
        user: { id: userId, username: userId },
        guild: { members: { me: {} } },
        client: { channels: { fetch: async () => channel } },
        deferReply: async function deferReply() { this.deferred = true; },
        editReply: async (payload) => { response = payload; return payload; },
        reply: async (payload) => { response = payload; return payload; },
      },
    };
  };
  const allowedUsers = new Map([['gate-player', { id: 'gate-player' }]]);
  const allowed = makeInteraction('gate-player', allowedUsers);
  await executePanelAction(allowed.interaction, { db }, 'panel', actionValue);
  assert.equal(allowed.response.ephemeral, true);
  assert.match(JSON.stringify(allowed.response.components), /Rules Complete/);
  assert.match(JSON.stringify(allowed.response.components), /<a:gvfire:12345678901234567>/);

  const denied = makeInteraction('unreacted-player', new Map());
  await executePanelAction(denied.interaction, { db }, 'panel', actionValue);
  assert.equal(denied.response.ephemeral, true);
  assert.match(JSON.stringify(denied.response.components), new RegExp(messageLink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(JSON.stringify(denied.response.components), /React to the message/);

  const retryUsers = new Map();
  const immediateRetry = makeInteraction('rapid-retry-player', retryUsers);
  await executePanelAction(immediateRetry.interaction, { db }, 'panel', actionValue);
  retryUsers.set('rapid-retry-player', { id: 'rapid-retry-player' });
  await executePanelAction(immediateRetry.interaction, { db }, 'panel', actionValue);
  assert.match(JSON.stringify(immediateRetry.response.components), /Rules Complete/);

  const customReactionAction = `reaction_gate:${messageLink};<a:rules:12345678901234567>;${panelId}`;
  const customReaction = makeInteraction(
    'custom-reaction-player',
    new Map([['custom-reaction-player', { id: 'custom-reaction-player' }]]),
    { name: 'rules', id: '12345678901234567', animated: true },
  );
  await executePanelAction(customReaction.interaction, { db }, 'panel', customReactionAction);
  assert.match(JSON.stringify(customReaction.response.components), /Rules Complete/);

  const variationSelectorGate = `reaction_gate:${messageLink};❤️;${panelId}`;
  const variationSelectorReaction = makeInteraction(
    'variation-selector-player',
    new Map([['variation-selector-player', { id: 'variation-selector-player' }]]),
    { name: '❤', id: null },
  );
  await executePanelAction(variationSelectorReaction.interaction, { db }, 'panel', variationSelectorGate);
  assert.match(JSON.stringify(variationSelectorReaction.response.components), /Rules Complete/);

  const firstPage = new Map(Array.from({ length: 100 }, (_, index) => [
    `page-${index}`,
    { id: `page-${index}` },
  ]));
  const fetchOptions = [];
  const paginated = makeInteraction('late-reactor', (options) => {
    fetchOptions.push(options);
    return options.after
      ? new Map([['late-reactor', { id: 'late-reactor' }]])
      : firstPage;
  });
  await executePanelAction(paginated.interaction, { db }, 'panel', actionValue);
  assert.equal(fetchOptions.length, 2);
  assert.equal(fetchOptions[1].after, 'page-99');
  assert.match(JSON.stringify(paginated.response.components), /Rules Complete/);
});

test('custom panel review actions preserve custom emoji and update the five-symbol meter', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'b'.repeat(32);
  const buttonId = 'd'.repeat(32);
  insertPanel(db, { panelId });
  const parsed = parsePanelButtons(db, guildId, 'Review|<a:gvfire:12345678901234567>|success|review');
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.buttons[0].value, 'review');
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, ?, ?, ?, ?, ?)
  `).run(buttonId, panelId, parsed.buttons[0].label, parsed.buttons[0].emoji,
    parsed.buttons[0].style, parsed.buttons[0].type, parsed.buttons[0].value);

  let latestPanel = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId));
  assert.match(JSON.stringify(latestPanel.components.map((component) => component.toJSON())), /Rating: ☆☆☆☆☆/);
  assert.match(JSON.stringify(latestPanel.components.map((component) => component.toJSON())), /"id":"12345678901234567"/);

  const castVote = async (userId) => {
    let response;
    await handleCustomPanelButton({
      customId: `gv:custom_panel:button:${buttonId}`,
      guildId,
      user: { id: userId },
      client: {},
      message: { edit: async (payload) => { latestPanel = payload; return payload; } },
      deferReply: async function deferReply() { this.deferred = true; },
      editReply: async (payload) => { response = payload; return payload; },
      reply: async (payload) => { response = payload; return payload; },
    }, { db });
    return response;
  };
  assert.match((await castVote('panel-reviewer')).content, /⭐☆☆☆☆/);
  assert.match(JSON.stringify(latestPanel.components.map((component) => component.toJSON())), /Rating: ⭐☆☆☆☆/);
  assert.match((await castVote('panel-reviewer')).content, /already rated/i);
  assert.match((await castVote('panel-reviewer-2')).content, /⭐⭐☆☆☆/);
  assert.match((await castVote('panel-reviewer-3')).content, /⭐⭐⭐☆☆/);
  assert.match((await castVote('panel-reviewer-4')).content, /⭐⭐⭐⭐☆/);
  assert.match((await castVote('panel-reviewer-5')).content, /🏆/);
  assert.match(JSON.stringify(latestPanel.components.map((component) => component.toJSON())),
    /Rating: 🏆 \(5\/5\)/);
  const completedReviewButton = latestPanel.components
    .flatMap((component) => component.components ?? [])
    .find((component) => component.data?.custom_id === `gv:custom_panel:button:${buttonId}`);
  assert.equal(completedReviewButton.data.disabled, true);
  assert.equal(completedReviewButton.data.label, 'Rating Complete');
  assert.equal(completedReviewButton.data.emoji.name, '🏆');
});

test('custom panel rating design is saved per panel and renders the framed meter', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'e'.repeat(32);
  insertPanel(db, { panelId });
  const buttons = parsePanelButtons(db, guildId, 'Review|⭐|success|review').buttons;
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, ?, ?, ?, ?, ?)
  `).run('f'.repeat(32), panelId, buttons[0].label, buttons[0].emoji,
    buttons[0].style, buttons[0].type, buttons[0].value);

  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:rating_style:${panelId}`, db, {}),
    values: ['bar'],
  }, { db });

  assert.equal(db.prepare(`
    SELECT display_style FROM panel_review_settings WHERE guild_id = ? AND panel_key = ?
  `).get(guildId, panelId).display_style, 'bar');
  const rendered = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId));
  assert.match(JSON.stringify(rendered.components.map((component) => component.toJSON())), /Rating: ▰ ☆☆☆☆☆ ▰/);
});

test('reaction checkbox gates one-time prizes and keeps custom panel check-ins and ratings visible', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'c'.repeat(32);
  const publishedPanelMessageId = '1666064708792047061';
  insertPanel(db, { panelId, channelId: oldChannelId, messageId: publishedPanelMessageId });

  const messageLink = `https://discord.com/channels/${guildId}/${oldChannelId}/${newChannelId}`;
  const requiredEmoji = '<a:rules:12345678901234567>';
  const prizeButtonEmoji = '<a:gvfire:12345678901234568>';
  const editorInteraction = managerInteraction(`gv:custom_panel:buttons:${panelId}`, db, {});
  editorInteraction.showModal = async (modal) => modal;
  const editor = await handleCustomPanelButton(editorInteraction, { db });
  const modalJson = editor.toJSON();
  const checkbox = modalJson.components.find((component) => component.component.type === 22);
  assert.equal(checkbox.component.options[0].default, false);

  const values = {
    buttons: `Claim Prize|${prizeButtonEmoji}|success|reward:250\nRate Panel|⭐|secondary|review`,
    'reaction-message-link': messageLink,
    'reaction-emoji': requiredEmoji,
  };
  const invalidMessageLink = `https://discord.com/channels/999999999999999999/${oldChannelId}/${newChannelId}`;
  const invalidSettings = await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panelId}`, db, {}),
    fields: {
      getTextInputValue: (key) => key === 'reaction-message-link' ? invalidMessageLink : values[key],
      getCheckboxGroup: () => ['required'],
    },
  }, { db });
  assert.match(invalidSettings.content, /same-server Discord message link/i);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM custom_panel_buttons WHERE panel_id = ?')
    .get(panelId).count, 0);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panelId}`, db, {}),
    fields: {
      getTextInputValue: (key) => values[key],
      getCheckboxGroup: (key) => key === 'require-reaction' ? ['required'] : [],
    },
  }, { db });

  const claimButton = db.prepare(`
    SELECT * FROM custom_panel_buttons WHERE panel_id = ? AND position = 0
  `).get(panelId);
  const reviewButton = db.prepare(`
    SELECT * FROM custom_panel_buttons WHERE panel_id = ? AND position = 1
  `).get(panelId);
  const claimButtonId = claimButton.button_id;
  const reviewButtonId = reviewButton.button_id;
  assert.equal(claimButton.action_value,
    `reaction_checkin_reward:${messageLink};${requiredEmoji};250`);
  assert.match(JSON.stringify(panelPreviewPayload(db, db.prepare(
    'SELECT * FROM custom_panels WHERE panel_id = ?',
  ).get(panelId))), /"id":"12345678901234568"/);
  const reopenEditor = managerInteraction(`gv:custom_panel:buttons:${panelId}`, db, {});
  reopenEditor.showModal = async (modal) => modal;
  const reopenedModal = (await handleCustomPanelButton(reopenEditor, { db })).toJSON();
  assert.equal(reopenedModal.components.find((component) => component.component.type === 22)
    .component.options[0].default, true);
  assert.equal(reopenedModal.components.find((component) => component.component.custom_id === 'reaction-message-link')
    .component.value, messageLink);
  assert.equal(reopenedModal.components.find((component) => component.component.custom_id === 'reaction-emoji')
    .component.value, requiredEmoji);

  const users = new Map();
  let latestPublishedPanel;
  const reaction = {
    emoji: { name: 'rules', id: '12345678901234567', animated: true },
    users: { fetch: async () => users },
  };
  const sourceMessage = {
    guildId,
    reactions: { cache: { find: (predicate) => predicate(reaction) ? reaction : undefined } },
  };
  const client = {
    channels: {
      fetch: async (targetChannelId) => ({
        id: targetChannelId,
        guildId,
        isTextBased: () => true,
        permissionsFor: () => ({ has: () => true }),
        messages: {
          fetch: async (options) => {
            const targetMessageId = typeof options === 'string' ? options : options.message;
            if (targetMessageId === newChannelId) assert.equal(options.force, true);
            return targetMessageId === publishedPanelMessageId
              ? { edit: async (payload) => { latestPublishedPanel = payload; return payload; } }
              : sourceMessage;
          },
        },
      }),
    },
  };
  const click = async (buttonId, userId) => {
    let response;
    await handleCustomPanelButton({
      customId: `gv:custom_panel:button:${buttonId}`,
      guildId,
      guild: { members: { me: {} } },
      user: { id: userId, username: userId },
      client,
      deferReply: async function deferReply() { this.deferred = true; },
      editReply: async (payload) => { response = payload; return payload; },
      reply: async (payload) => { response = payload; return payload; },
      message: { edit: async (payload) => { latestPublishedPanel = payload; return payload; } },
    }, { db });
    return response;
  };

  const blocked = await click(claimButtonId, 'prize-claimer');
  assert.match(JSON.stringify(blocked), /React with <a:rules:12345678901234567>/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM economy_transactions').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM custom_panel_checkins WHERE panel_id = ?').get(panelId).count, 0);

  users.set('prize-claimer', { id: 'prize-claimer' });
  const claimed = await click(claimButtonId, 'prize-claimer');
  assert.match(claimed.content, /You are checked in!/);
  assert.match(claimed.content, /Check-ins:\*\* 1/);
  assert.match(claimed.content, /received \*\*250 Dollars\*\*/);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
    .get('prize-claimer').wallet_balance, 250);
  assert.equal(db.prepare('SELECT count FROM custom_panel_checkins WHERE panel_id = ? AND action_id = ?')
    .get(panelId, claimButtonId).count, 1);
  assert.match(JSON.stringify(latestPublishedPanel), /Check-ins: 1/);
  assert.match(JSON.stringify(latestPublishedPanel), /Rating: ☆☆☆☆☆ \(0\/5\)/);

  users.set('race-claimer', { id: 'race-claimer' });
  const concurrentClaims = await Promise.all([
    click(claimButtonId, 'race-claimer'),
    click(claimButtonId, 'race-claimer'),
  ]);
  assert.equal(concurrentClaims.filter((response) => /already claimed/i.test(response.content)).length, 1);
  assert.equal(concurrentClaims.filter((response) => /You are checked in!/i.test(response.content)).length, 1);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
    .get('race-claimer').wallet_balance, 250);
  assert.equal(db.prepare('SELECT count FROM custom_panel_checkins WHERE panel_id = ? AND action_id = ?')
    .get(panelId, claimButtonId).count, 2);

  const duplicate = await click(claimButtonId, 'prize-claimer');
  assert.match(duplicate.content, /already claimed/i);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
    .get('prize-claimer').wallet_balance, 250);
  assert.equal(db.prepare('SELECT count FROM custom_panel_checkins WHERE panel_id = ? AND action_id = ?')
    .get(panelId, claimButtonId).count, 2);

  for (let index = 0; index < 5; index += 1) {
    await click(reviewButtonId, `rating-user-${index}`);
  }
  assert.match(JSON.stringify(latestPublishedPanel), /Check-ins: 2 • Rating: 🏆 \(5\/5\)/);
  const allComponents = (components) => components.flatMap((component) => [
    component,
    ...allComponents(component.components ?? []),
  ]);
  const completedRating = allComponents(latestPublishedPanel.components)
    .find((component) => component.data?.custom_id === `gv:custom_panel:button:${reviewButtonId}`);
  assert.equal(completedRating.data.disabled, true);
  assert.equal(completedRating.data.style, 3);
  assert.equal(completedRating.data.label, 'Rating Complete');
  assert.equal(completedRating.data.emoji.name, '🏆');
});

test('custom panel dropdowns publish supported actions and return custom replies privately', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'c'.repeat(32);
  insertPanel(db, { panelId });
  const parsed = parsePanelDropdown(db, guildId, 'Choose a tool', [
    'Private reply|Only you can see this||reply:Your application is ready.',
    'Website|Open the community website|🌐|link:https://example.com',
    `Role|Request a configured role||role:${newChannelId}`,
    `Channel|Open a server channel||channel:${newChannelId}`,
    'DM|Send yourself a private note||dm:Your request was received.',
  ].join('\n'));
  assert.equal(parsed.options.length, 5);
  assert.match(parsePanelDropdown(db, guildId, '', 'Run code|||shell').error, /supported feature/i);

  const open = managerInteraction(`gv:custom_panel:dropdown:${panelId}`, db, {});
  open.showModal = async (modal) => modal;
  const modal = await handleCustomPanelButton(open, { db });
  assert.equal(modal.data.custom_id, `gv:custom_panel:modal:dropdown:${panelId}`);
  assert.doesNotThrow(() => modal.toJSON());
  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:dropdown:${panelId}`, db, {}),
    fields: { getTextInputValue: (key) => key === 'placeholder'
      ? 'Choose a tool'
      : 'Private reply|Only you can see this||reply:Your application is ready.\nWallet|View your balance||wallet' },
  }, { db });

  const saved = db.prepare('SELECT * FROM custom_panel_dropdowns WHERE panel_id = ?').get(panelId);
  const option = JSON.parse(saved.options_json)[0];
  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  const preview = panelPreviewPayload(db, panel);
  const menu = preview.components.find((row) => row.components[0].data.custom_id === `gv:custom_panel:menu:${panelId}`);
  assert.ok(menu);
  assert.doesNotThrow(() => menu.toJSON());
  assert.equal(menu.components[0].options[0].data.label, 'Private reply');
  assert.equal(menu.components[0].options[1].data.label, 'Wallet');

  let response;
  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:menu:${panelId}`, db, {}),
    values: [option.option_id],
    reply: async (payload) => { response = payload; return payload; },
  }, { db });
  assert.equal(response.ephemeral, true);
  assert.equal(response.content, 'Your application is ready.');

  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:menu:${panelId}`, db, {}),
    values: [menu.components[0].options[1].data.value],
    reply: async (payload) => { response = payload; return payload; },
  }, { db });
  assert.equal(response.ephemeral, true);
  assert.match(response.embeds[0].data.title, /Wallet/i);
});

test('custom panels can reply privately with another panel, credit one-time rewards, and count check-ins', async (t) => {
  const db = openStore(t);
  const sourceId = 'e'.repeat(32);
  const targetId = 'f'.repeat(32);
  insertPanel(db, { panelId: sourceId, channelId: oldChannelId, messageId: 'source-message' });
  insertPanel(db, { panelId: targetId });
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, 'Private details', '', 'primary', 'panel', ?),
           (?, ?, 1, 'Claim reward', '🎁', 'success', 'panel', 'reward:250'),
           (?, ?, 2, 'Check in', '', 'success', 'panel', 'checkin')
  `).run(
    '1'.repeat(32), sourceId, `reply-panel:${targetId}`,
    '2'.repeat(32), sourceId,
    '3'.repeat(32), sourceId,
  );
  db.prepare('UPDATE custom_panels SET description = ? WHERE panel_id = ?')
    .run('Welcome, {{member_name}} of {{server_name}}. Total check-ins: {{checkin_count}}', targetId);
  db.prepare('UPDATE custom_panels SET description = ? WHERE panel_id = ?')
    .run('Total check-ins: {{checkin_count}}', sourceId);

  let privateResponse;
  await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:button:${'1'.repeat(32)}`, db, {}),
    user: { id: managerId, username: 'Panel Tester' },
    guild: { ...managerGuild(), name: 'Greenville Test', memberCount: 9 },
    reply: async (payload) => { privateResponse = payload; return payload; },
  }, { db });
  assert.equal(privateResponse.ephemeral, true);
  assert.ok(privateResponse.components?.length || privateResponse.embeds?.length);
  assert.match(JSON.stringify(privateResponse), /Welcome, Panel Tester/);
  assert.match(JSON.stringify(privateResponse), /Greenville Test/);
  assert.match(JSON.stringify(privateResponse), /Total check-ins: 0/);

  let rewardResponse;
  await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:button:${'2'.repeat(32)}`, db, {}),
    reply: async (payload) => { rewardResponse = payload; return payload; },
  }, { db });
  assert.equal(rewardResponse.ephemeral, true);
  assert.match(rewardResponse.content, /received/i);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(managerId).wallet_balance, 250);

  await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:button:${'2'.repeat(32)}`, db, {}),
    reply: async (payload) => { rewardResponse = payload; return payload; },
  }, { db });
  assert.match(rewardResponse.content, /already received/i);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get(managerId).wallet_balance, 250);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE type = 'custom_panel_reward'").get().count, 1);

  let checkinResponse;
  let publishedPanel;
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: { fetch: async () => ({ edit: async (payload) => { publishedPanel = payload; } }) },
      }),
    },
  };
  await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:button:${'3'.repeat(32)}`, db, {}),
    client,
    deferReply: async () => {},
    editReply: async (payload) => { checkinResponse = payload; return payload; },
  }, { db });
  assert.match(checkinResponse.content, /You are checked in/);
  assert.match(checkinResponse.content, /Check-ins:\*\* 1/);
  assert.match(JSON.stringify(publishedPanel), /Total check-ins: 1/);
  const updatedSource = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(sourceId));
  assert.match(JSON.stringify(updatedSource), /Total check-ins: 1/);
  await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:button:${'3'.repeat(32)}`, db, {}),
    client,
    deferReply: async () => {},
    editReply: async (payload) => { checkinResponse = payload; return payload; },
  }, { db });
  assert.match(checkinResponse.content, /Check-ins:\*\* 2/);
  assert.equal(db.prepare('SELECT count FROM custom_panel_checkins WHERE panel_id = ? AND action_id = ?')
    .get(sourceId, '3'.repeat(32)).count, 2);
  assert.match(JSON.stringify(publishedPanel), /Total check-ins: 2/);
  const updatedPanel = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(targetId));
  assert.match(JSON.stringify(updatedPanel), /Total check-ins: 0/);
});

test('custom panels can position buttons and independently add image and button dividers', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'd'.repeat(32);
  insertPanel(db, { panelId });
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, 'Open Wallet', '', 'primary', 'feature', 'wallet')
  `).run('e'.repeat(32), panelId);
  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  assert.equal(panel.button_position, 'outside');
  assert.equal(panel.divider_enabled, 0);

  const layout = await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:layout:${panelId}`, db, {}),
    update: async (payload) => payload,
  }, { db });
  const layoutControls = layout.components[0].toJSON().components
    .filter((component) => component.type === 1)
    .flatMap((component) => component.components);
  assert.ok(layoutControls.some((component) => component.custom_id === `gv:custom_panel:layout_position:${panelId}`));

  db.prepare("UPDATE custom_panels SET image_url = 'https://example.com/panel.png' WHERE panel_id = ?").run(panelId);
  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_position:${panelId}`, db, {}),
    values: ['inside'],
    update: async (payload) => payload,
  }, { db });
  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_image_divider:${panelId}`, db, {}),
    values: ['on'],
    update: async (payload) => payload,
  }, { db });
  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_button_divider:${panelId}`, db, {}),
    values: ['on'],
    update: async (payload) => payload,
  }, { db });

  const savedPanel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  assert.equal(savedPanel.button_position, 'inside');
  assert.equal(savedPanel.divider_enabled, 1);
  assert.equal(savedPanel.image_divider_enabled, 1);
  assert.equal(savedPanel.button_divider_enabled, 1);
  const preview = panelPreviewPayload(db, savedPanel);
  assert.equal(preview.flags, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in preview, false);
  const children = preview.components[0].toJSON().components;
  assert.equal(children.filter((component) => component.type === 14).length, 2, 'expected independent image and button dividers');
  assert.ok(children.findIndex((component) => component.type === 12)
    < children.findIndex((component) => component.type === 14));
  assert.ok(children.some((component) => component.type === 1), 'expected buttons inside the container');

  const outside = await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_position:${panelId}`, db, {}),
    values: ['outside'],
    update: async (payload) => payload,
  }, { db });
  const outsideControls = outside.components[0].toJSON().components
    .filter((component) => component.type === 1)
    .flatMap((component) => component.components);
  assert.ok(outsideControls.some((component) => component.custom_id === `gv:custom_panel:layout_position:${panelId}`));
  const outsidePreview = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId));
  assert.equal(outsidePreview.components.length, 2);
  assert.equal(outsidePreview.components[1].components[0].data.label, 'Open Wallet');

  db.prepare('UPDATE custom_panels SET button_position = ?, divider_enabled = 1, channel_id = ?, message_id = ? WHERE panel_id = ?')
    .run('inside', oldChannelId, 'published-message', panelId);
  let archivedPayload;
  const client = {
    user: { id: 'bot-id' },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: {
          fetch: async () => ({
            author: { id: 'bot-id' },
            edit: async (payload) => { archivedPayload = payload; },
          }),
        },
      }),
    },
  };
  await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:archive_confirm:${panelId}`, db, client),
    client,
  }, { db });
  assert.equal(archivedPayload.flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(archivedPayload.components[0].toJSON()), /Archived panel/);
});

test('custom panel image mode supports standard display and editable alt text', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'f'.repeat(32);
  insertPanel(db, { panelId });
  const imageModal = await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:image:${panelId}`, db, {}),
    showModal: async (modal) => modal,
  }, { db });
  assert.equal(imageModal.toJSON().components.length, 2);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:image:${panelId}`, db, {}),
    fields: {
      getTextInputValue: (key) => ({
        image: 'https://example.com/panel.png',
        alt: 'Greenville community logo',
      }[key] ?? ''),
    },
  }, { db });
  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  assert.match(JSON.stringify(panelPreviewPayload(db, panel).components[0].toJSON()), /https:\/\/example\.com\/panel\.png/);

  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_image:${panelId}`, db, {}),
    values: ['alt_text'],
    update: async (payload) => payload,
  }, { db });
  const altTextPanel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  assert.equal(altTextPanel.image_mode, 'alt_text');
  const altTextPreview = panelPreviewPayload(db, altTextPanel);
  assert.equal(altTextPreview.flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(altTextPreview.components[0].toJSON()), /Greenville community logo/);

  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_image:${panelId}`, db, {}),
    values: ['standard'],
    update: async (payload) => payload,
  }, { db });
  const standardPanel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  assert.equal(standardPanel.image_mode, 'standard');
  assert.equal(standardPanel.image_alt_text, 'Greenville community logo');
  assert.match(JSON.stringify(panelPreviewPayload(db, standardPanel).components[0].toJSON()), /https:\/\/example\.com\/panel\.png/);

  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM custom_panel_versions WHERE panel_id = ?')
    .get(panelId).count, 0);
});

test('custom panel preview renders without an optional footer and publishes one reusable message', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'a'.repeat(32);
  const oldMessageId = '1666064708795306161';
  insertPanel(db, { panelId, channelId: oldChannelId, messageId: oldMessageId });
  const initialPreview = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId));
  assert.match(JSON.stringify(initialPreview.components[0].toJSON()), /## Panel title/);

  let edited = 0;
  let sent = 0;
  let deleted = 0;
  const oldMessage = {
    id: oldMessageId,
    author: { id: 'bot-id' },
    edit: async (payload) => { edited += 1; return { ...oldMessage, ...payload }; },
    delete: async () => { deleted += 1; },
  };
  const oldChannel = {
    id: oldChannelId,
    guildId,
    isTextBased: () => true,
    send: async () => { throw new Error('Republishing must not send a duplicate.'); },
    permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async () => oldMessage },
  };
  const newChannel = {
    id: newChannelId,
    guildId,
    isTextBased: () => true,
    send: async (payload) => { sent += 1; return { id: 'new-message', ...payload }; },
    permissionsFor: () => ({ has: () => true }),
  };
  const client = {
    user: { id: 'bot-id' },
    channels: { fetch: async (id) => {
      selectionOrder.push('channel');
      return id === oldChannelId ? oldChannel : newChannel;
    } },
  };
  const selectionOrder = [];
  const sameChannel = {
    ...managerInteraction(`gv:custom_panel:channel:${panelId}`, db, client),
    values: [oldChannelId],
  };
  sameChannel.deferUpdate = async () => { selectionOrder.push('acknowledged'); };
  const fetchManager = sameChannel.guild.members.fetch;
  sameChannel.guild.members.fetch = async (userId) => {
    selectionOrder.push('authorization');
    return fetchManager(userId);
  };
  sameChannel.guild.members.me = null;
  sameChannel.guild.members.fetchMe = async () => ({ id: 'bot-id' });
  await handleCustomPanelChannelSelect(sameChannel, { db });
  assert.equal(selectionOrder[0], 'acknowledged');
  assert.ok(selectionOrder.indexOf('acknowledged') < selectionOrder.indexOf('authorization'));
  assert.equal(edited, 1);
  assert.equal(sent, 0);

  await handleCustomPanelChannelSelect(managerInteraction(`gv:custom_panel:channel:${panelId}`, db, client), { db });
  assert.equal(sent, 1);
  assert.equal(deleted, 1);
  assert.equal(db.prepare('SELECT channel_id, message_id FROM custom_panels WHERE panel_id = ?').get(panelId).message_id, 'new-message');
});

test('custom panel preview and layout acknowledge with the matching interaction method', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'd'.repeat(32);
  insertPanel(db, { panelId });

  let previewDeferred = false;
  let previewReply;
  const previewInteraction = {
    ...managerInteraction(`gv:custom_panel:preview:${panelId}`, db, {}),
    deferReply: async ({ ephemeral }) => {
      previewDeferred = true;
      previewInteraction.deferred = true;
      assert.equal(ephemeral, true);
    },
    editReply: async (payload) => {
      previewReply = payload;
      return payload;
    },
  };
  await handleCustomPanelButton(previewInteraction, { db });
  assert.equal(previewDeferred, true);
  assert.ok(previewReply);
  assert.match(JSON.stringify(previewReply.components[0].toJSON()), /## Panel title/);

  let layoutDeferred = false;
  let layoutReply;
  const layoutInteraction = {
    ...managerInteraction(`gv:custom_panel:layout:${panelId}`, db, {}),
    message: { flags: { has: (flag) => flag === MessageFlags.IsComponentsV2 } },
    deferUpdate: async () => {
      layoutDeferred = true;
      layoutInteraction.deferred = true;
    },
    editReply: async (payload) => {
      layoutReply = payload;
      return payload;
    },
  };
  await handleCustomPanelButton(layoutInteraction, { db });
  assert.equal(layoutDeferred, true);
  assert.ok(layoutReply);
  assert.equal(layoutReply.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in layoutReply, false);
  const layoutChildren = layoutReply.components[0].toJSON().components;
  const layoutText = layoutChildren.filter((component) => component.type === 10);
  const layoutControls = layoutChildren.filter((component) => component.type === 1)
    .flatMap((component) => component.components);
  assert.ok(layoutText.length);
  assert.ok(layoutText.every((component) => component.content.trim().length > 0));
  assert.ok(layoutControls.some((component) => component.custom_id === `gv:custom_panel:layout_position:${panelId}`));

  let savedLayout;
  const layoutSelect = {
    ...managerInteraction(`gv:custom_panel:layout_position:${panelId}`, db, {}),
    values: ['outside'],
    message: { flags: { has: (flag) => flag === MessageFlags.IsComponentsV2 } },
    deferUpdate: async function deferUpdate() { this.deferred = true; },
    update: async () => { throw new Error('deferred layout selects must use editReply'); },
    editReply: async (payload) => { savedLayout = payload; return payload; },
  };
  await handleCustomPanelSelect(layoutSelect, { db });
  assert.equal(savedLayout.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in savedLayout, false);

  let detailsPayload;
  const layoutBack = {
    ...managerInteraction(`gv:custom_panel:layout_back:${panelId}`, db, {}),
    message: { flags: { has: (flag) => flag === MessageFlags.IsComponentsV2 } },
    update: async (payload) => { detailsPayload = payload; return payload; },
  };
  await handleCustomPanelButton(layoutBack, { db });
  assert.equal(detailsPayload.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in detailsPayload, false);
});

test('panel publishing acknowledges channel selections before authorization and reports denials', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'c'.repeat(32);
  let deferred = false;
  let reply;
  let fetchedChannel = false;
  const interaction = managerInteraction(`gv:custom_panel:channel:${panelId}`, db, {
    channels: { fetch: async () => { fetchedChannel = true; return null; } },
  });

  interaction.user = { id: 'unprivileged-user' };
  interaction.deferred = false;
  interaction.deferUpdate = async () => { deferred = true; interaction.deferred = true; };
  interaction.editReply = async (payload) => { reply = payload; return payload; };

  await handleCustomPanelChannelSelect(interaction, { db });
  assert.equal(deferred, true);
  assert.match(reply.content, /configured management roles only/);
  assert.equal(fetchedChannel, false);
});

test('panel publishing reports Discord send failures instead of stopping silently', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'e'.repeat(32);
  insertPanel(db, { panelId });
  let reply;
  const interaction = {
    ...managerInteraction(`gv:custom_panel:channel:${panelId}`, db, {
      user: { id: 'bot-id' },
      channels: {
        fetch: async () => ({
          id: newChannelId,
          guildId,
          isTextBased: () => true,
          send: async () => { throw new Error('Discord rejected the panel payload'); },
        }),
      },
    }),
    values: [newChannelId],
    deferUpdate: async () => { interaction.deferred = true; },
    followUp: async (payload) => { reply = payload; return payload; },
  };
  await handleCustomPanelChannelSelect(interaction, { db });
  assert.match(reply.content, /Discord rejected the panel payload/);
  assert.equal(db.prepare('SELECT channel_id, message_id FROM custom_panels WHERE panel_id = ?')
    .get(panelId).channel_id, null);
});

test('custom panels publish to a forum and refresh the same permanent forum post', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'd'.repeat(32);
  const forumId = '1666064708795306162';
  const threadId = '1666064708795306163';
  insertPanel(db, { panelId });
  db.prepare('UPDATE custom_panels SET title = ?, description = ?, button_position = ? WHERE panel_id = ?')
    .run('', '', 'inside', panelId);
  let creates = 0;
  let edits = 0;
  let createOptions;
  let forumPostOptions;
  const thread = {
    id: threadId,
    parentId: forumId,
    isTextBased: () => true,
    messages: { fetch: async () => starterMessage },
    fetchStarterMessage: async () => starterMessage,
  };
  const starterMessage = {
    id: '1776064708795306164',
    author: { id: 'bot-id' },
    channel: thread,
    edit: async () => { edits += 1; return starterMessage; },
  };
  const forum = {
    id: forumId,
    type: ChannelType.GuildForum,
    guildId,
    isTextBased: () => true,
    threads: { create: async (options) => { creates += 1; forumPostOptions = options; return thread; } },
  };
  const client = {
    user: { id: 'bot-id' },
    channels: { fetch: async (id) => id === forumId ? forum : id === threadId ? thread : null },
  };
  const publish = () => ({
    ...managerInteraction(`gv:custom_panel:channel:${panelId}`, db, client),
    values: [forumId],
    deferUpdate: async () => {},
    followUp: async (payload) => { forumChoice = payload; return payload; },
  });

  let forumChoice;
  await handleCustomPanelChannelSelect(publish(), { db });
  assert.match(forumChoice.content, /Choose how to publish/);
  const createPost = managerInteraction(
    forumChoice.components[0].components[0].data.custom_id, db, client,
  );
  createPost.deferUpdate = async () => { createPost.deferred = true; };
  createPost.editReply = async (payload) => { createOptions = payload; return payload; };
  await handleCustomPanelButton(createPost, { db });
  const forumContainer = forumPostOptions.message.components[0].toJSON();
  assert.ok(forumContainer.components.some((component) => component.type === 10
    && component.content.trim() === 'This panel has no text or image content configured.'));
  assert.equal(db.prepare('SELECT channel_id, message_id FROM custom_panels WHERE panel_id = ?').get(panelId).channel_id, threadId);
  await handleCustomPanelChannelSelect(publish(), { db });
  const refreshPost = managerInteraction(
    forumChoice.components[0].components[0].data.custom_id, db, client,
  );
  refreshPost.deferUpdate = async () => { refreshPost.deferred = true; };
  refreshPost.editReply = async (payload) => { createOptions = payload; return payload; };
  await handleCustomPanelButton(refreshPost, { db });
  assert.equal(creates, 1);
  assert.equal(edits, 1);
});

test('custom panels can be published into an existing forum post', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'a'.repeat(32);
  const forumId = '1666064708795306164';
  const threadId = '1666064708795306165';
  insertPanel(db, { panelId });
  let postedPayload;
  const forumPost = {
    id: threadId,
    parentId: forumId,
    type: ChannelType.PublicThread,
    guildId,
    isTextBased: () => true,
    send: async (payload) => {
      postedPayload = payload;
      return { id: '1776064708795306166', channelId: threadId };
    },
  };
  const forum = { id: forumId, type: ChannelType.GuildForum, guildId };
  const client = {
    channels: {
      fetch: async (id) => id === forumId ? forum : id === threadId ? forumPost : null,
    },
  };
  let publishPrompt;
  const publishButton = {
    ...managerInteraction(`gv:custom_panel:publish:${panelId}`, db, client),
    reply: async (payload) => { publishPrompt = payload; return payload; },
  };
  await handleCustomPanelButton(publishButton, { db });
  const channelTypes = publishPrompt.components[0].components[0].toJSON().channel_types;
  assert.ok(!channelTypes.includes(ChannelType.PublicThread));
  assert.ok(channelTypes.includes(ChannelType.GuildForum));

  const replies = [];
  let forumChoice;
  await handleCustomPanelChannelSelect({
    ...managerInteraction(`gv:custom_panel:channel:${panelId}`, db, client),
    values: [forumId],
    deferUpdate: async () => {},
    followUp: async (payload) => { forumChoice = payload; replies.push(payload); return payload; },
  }, { db });
  assert.match(forumChoice.content, /Choose how to publish/);
  const existingPostButtonId = forumChoice.components[0].components[1].data.custom_id;
  let existingPostSelector;
  await handleCustomPanelButton({
    ...managerInteraction(existingPostButtonId, db, client),
    editReply: async (payload) => { existingPostSelector = payload; return payload; },
  }, { db });
  const threadSelectCustomId = existingPostSelector.components[0].components[0].data.custom_id;
  assert.match(threadSelectCustomId, /forum_post/);
  assert.ok(existingPostSelector.components[0].components[0].toJSON().channel_types.includes(ChannelType.PublicThread));
  await handleCustomPanelChannelSelect({
    ...managerInteraction(threadSelectCustomId, db, client),
    values: [threadId],
    deferUpdate: async () => {},
    followUp: async (payload) => { replies.push(payload); return payload; },
  }, { db });
  assert.ok(postedPayload);
  assert.equal(db.prepare('SELECT channel_id, message_id FROM custom_panels WHERE panel_id = ?').get(panelId).channel_id, threadId);
  assert.match(replies.at(-1).content, /published in/);
});

test('panel publishing rejects custom emoji unavailable to the bot', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'f'.repeat(32);
  insertPanel(db, { panelId });
  const parsed = parsePanelButtons(db, guildId,
    `Open|<:missing:12345678901234567>|primary|wallet`);
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, ?, ?, 'primary', 'feature', 'wallet')
  `).run('f'.repeat(32), panelId, parsed.buttons[0].label, parsed.buttons[0].emoji);
  let reply;
  const interaction = {
    ...managerInteraction(`gv:custom_panel:channel:${panelId}`, db, {
      channels: { fetch: async () => ({ id: newChannelId, guildId, isTextBased: () => true, send: async () => ({ id: 'sent' }) }) },
    }),
    values: [newChannelId],
    guild: {
      ...managerGuild(),
      emojis: { fetch: async () => { throw new Error('Unknown Emoji'); } },
    },
    deferUpdate: async () => { interaction.deferred = true; },
    followUp: async (payload) => { reply = payload; return payload; },
  };
  await handleCustomPanelChannelSelect(interaction, { db });
  assert.match(reply.content, /custom emoji.*unavailable/i);
  assert.equal(db.prepare('SELECT channel_id, message_id FROM custom_panels WHERE panel_id = ?')
    .get(panelId).channel_id, null);
});

test('panel publishing catches invalid emoji in an existing draft before sending to Discord', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'a'.repeat(32);
  insertPanel(db, { panelId });
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, 'Open', 'not-an-emoji', 'primary', 'feature', 'wallet')
  `).run('b'.repeat(32), panelId);
  let reply;
  let channelFetches = 0;
  const interaction = {
    ...managerInteraction(`gv:custom_panel:channel:${panelId}`, db, {
      channels: { fetch: async () => { channelFetches += 1; return null; } },
    }),
    values: [newChannelId],
    followUp: async (payload) => { reply = payload; return payload; },
  };
  await handleCustomPanelChannelSelect(interaction, { db });
  assert.match(reply.content, /not a valid Discord Unicode or custom emoji/i);
  assert.equal(channelFetches, 0);
});

test('custom panel preview rejects custom emoji unavailable to the bot', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'f'.repeat(32);
  insertPanel(db, { panelId });
  const parsed = parsePanelButtons(db, guildId,
    `Open|<:missing:12345678901234567>|primary|wallet`);
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, ?, ?, 'primary', 'feature', 'wallet')
  `).run('f'.repeat(32), panelId, parsed.buttons[0].label, parsed.buttons[0].emoji);
  let reply;
  const interaction = {
    ...managerInteraction(`gv:custom_panel:preview:${panelId}`, db, {}),
    guild: {
      ...managerGuild(),
      emojis: { fetch: async () => { throw new Error('Unknown Emoji'); } },
    },
    deferReply: async () => { interaction.deferred = true; },
    editReply: async (payload) => { reply = payload; return payload; },
  };
  await handleCustomPanelButton(interaction, { db });
  assert.match(reply.content, /custom emoji.*unavailable/i);
});

test('custom panel archive is management-only and disables published controls', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'b'.repeat(32);
  insertPanel(db, { panelId, channelId: oldChannelId, messageId: 'old-message' });
  let disabledComponents;
  const client = {
    user: { id: 'bot-id' },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: {
          fetch: async () => ({
            author: { id: 'bot-id' },
            edit: async (payload) => { disabledComponents = payload.components; },
          }),
        },
      }),
    },
  };
  const interaction = managerInteraction(`gv:custom_panel:archive_confirm:${panelId}`, db, client);
  interaction.message = { flags: { has: (flag) => flag === MessageFlags.IsComponentsV2 } };
  let response;
  interaction.update = async (payload) => { response = payload; return payload; };
  await handleCustomPanelButton(interaction, { db });
  assert.equal(db.prepare('SELECT archived_at IS NOT NULL AS archived FROM custom_panels WHERE panel_id = ?').get(panelId).archived, 1);
  assert.equal(response.flags, MessageFlags.IsComponentsV2);
  assert.equal(Object.hasOwn(response, 'content'), false);
  assert.equal(disabledComponents.length, 1);
  assert.equal(disabledComponents[0].data.type, 17);
  assert.equal(disabledComponents[0].components.some((component) => component.data.type === 1), false);
});

test('archive confirmation prompt updates a Components V2 management message safely', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'a'.repeat(32);
  insertPanel(db, { panelId });
  const interaction = managerInteraction(`gv:custom_panel:archive:${panelId}`, db, {});
  interaction.message = { flags: { has: (flag) => flag === MessageFlags.IsComponentsV2 } };
  let response;
  interaction.update = async (payload) => { response = payload; return payload; };

  await handleCustomPanelButton(interaction, { db });

  assert.equal(response.flags, MessageFlags.IsComponentsV2);
  assert.equal(Object.hasOwn(response, 'content'), false);
  assert.match(JSON.stringify(response.components[0].toJSON()), /Confirm Archive/);
});

test('custom panel deletion removes saved data and published post with a V2-safe response', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'c'.repeat(32);
  insertPanel(db, { panelId, channelId: oldChannelId, messageId: 'published-message' });
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, action_type, action_value)
    VALUES ('button-id', ?, 0, 'Open', 'feature', 'wallet')
  `).run(panelId);
  db.prepare('INSERT INTO custom_panel_dropdowns (panel_id, placeholder, options_json) VALUES (?, ?, ?)')
    .run(panelId, 'Choose', '[]');
  db.prepare('INSERT INTO custom_panel_checkins (panel_id, action_id, count) VALUES (?, ?, 3)')
    .run(panelId, 'button-id');
  db.prepare(`
    INSERT INTO custom_panel_versions (version_id, panel_id, reason, snapshot_json, created_by, created_at)
    VALUES ('version-id', ?, 'saved', '{}', ?, ?)
  `).run(panelId, managerId, new Date().toISOString());
  db.prepare('INSERT INTO panel_review_settings (guild_id, panel_key, updated_at) VALUES (?, ?, ?)')
    .run(guildId, panelId, new Date().toISOString());
  db.prepare(`
    INSERT INTO panel_review_votes (guild_id, target_type, target_id, user_id, created_at)
    VALUES (?, 'custom', ?, 'reviewer-id', ?)
  `).run(guildId, panelId, new Date().toISOString());
  db.prepare(`
    INSERT INTO panel_edit_locks (scope, target_id, actor_id, expires_at, updated_at)
    VALUES ('custom_panel', ?, 'other-manager', ?, ?)
  `).run(panelId, new Date(Date.now() + 60_000).toISOString(), new Date().toISOString());

  let publishedDeleted = false;
  const client = {
    user: { id: 'bot-id' },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: {
          fetch: async () => ({
            author: { id: 'bot-id' },
            delete: async () => { publishedDeleted = true; },
          }),
        },
      }),
    },
  };
  const interaction = managerInteraction(`gv:custom_panel:delete_confirm:${panelId}`, db, client);
  interaction.message = { flags: { has: (flag) => flag === MessageFlags.IsComponentsV2 } };
  let response;
  interaction.update = async (payload) => { response = payload; return payload; };
  await handleCustomPanelButton(interaction, { db });

  assert.equal(publishedDeleted, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM custom_panels WHERE panel_id = ?').get(panelId).count, 0);
  for (const [table, column] of [
    ['custom_panel_buttons', 'panel_id'],
    ['custom_panel_dropdowns', 'panel_id'],
    ['custom_panel_checkins', 'panel_id'],
    ['custom_panel_versions', 'panel_id'],
    ['panel_review_settings', 'panel_key'],
    ['panel_review_votes', 'target_id'],
    ['panel_edit_locks', 'target_id'],
  ]) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = ?`)
      .get(panelId).count, 0, `${table} should be removed`);
  }
  assert.equal(response.flags, MessageFlags.IsComponentsV2);
  assert.equal(Object.hasOwn(response, 'content'), false);
  assert.match(JSON.stringify(response.components[0].toJSON()), /permanently deleted/i);
});

test('custom panel deletion keeps saved data when its published post cannot be removed', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'd'.repeat(32);
  insertPanel(db, { panelId, channelId: oldChannelId, messageId: 'published-message' });
  const client = {
    user: { id: 'bot-id' },
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        messages: {
          fetch: async () => ({
            author: { id: 'bot-id' },
            delete: async () => { throw new Error('Missing Manage Messages permission'); },
          }),
        },
      }),
    },
  };
  const interaction = managerInteraction(`gv:custom_panel:delete_confirm:${panelId}`, db, client);
  let response;
  interaction.reply = async (payload) => { response = payload; return payload; };
  await handleCustomPanelButton(interaction, { db });

  assert.ok(db.prepare('SELECT panel_id FROM custom_panels WHERE panel_id = ?').get(panelId));
  assert.match(response.content, /saved configuration was kept/i);
  assert.match(response.content, /Missing Manage Messages permission/);
});
