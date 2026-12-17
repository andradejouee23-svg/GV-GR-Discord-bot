const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MessageFlags } = require('discord.js');
const { createDatabase } = require('../src/database');
const {
  handleCustomPanelButton,
  handleCustomPanelChannelSelect,
  handleCustomPanelModal,
  handleCustomPanelSelect,
  executePanelAction,
  panelPreviewPayload,
  parsePanelButtons,
  parsePanelDropdown,
  restorePanelVersion,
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
    reply: async (payload) => payload,
  };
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
  assert.ok(controls.components.flatMap((row) => row.components)
    .some((button) => button.data.custom_id === `gv:custom_panel:guide:${panel.panel_id}`));
  const guide = await handleCustomPanelButton(managerInteraction(`gv:custom_panel:guide:${panel.panel_id}`, db, client), { db });
  const guideText = JSON.stringify(guide.embeds[0].toJSON());
  for (const action of ['wallet', 'work', 'vehicle_register', 'vehicle_mine', 'panel:economy', 'form:<form-id>', 'replypanel:<panel-id>']) {
    assert.ok(guideText.includes(action), `Action guide is missing ${action}`);
  }
  assert.doesNotMatch(guideText, /atsv|driver_license/i);

  const edit = managerInteraction(`gv:custom_panel:edit:${panel.panel_id}`, db, client);
  edit.showModal = async (modal) => modal;
  assert.equal((await handleCustomPanelButton(edit, { db })).toJSON().custom_id, `gv:custom_panel:modal:edit:${panel.panel_id}`);
  const editValues = { name: 'Player panel', title: 'Player tools', description: '', color: '22AA44', footer: '' };
  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:edit:${panel.panel_id}`, db, client),
    fields: { getTextInputValue: (key) => editValues[key] },
  }, { db });
  assert.equal(db.prepare('SELECT name, title FROM custom_panels WHERE panel_id = ?').get(panel.panel_id).title, 'Player tools');

  const buttonEdit = managerInteraction(`gv:custom_panel:buttons:${panel.panel_id}`, db, client);
  buttonEdit.showModal = async (modal) => modal;
  assert.equal((await handleCustomPanelButton(buttonEdit, { db })).toJSON().custom_id, `gv:custom_panel:modal:buttons:${panel.panel_id}`);
  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panel.panel_id}`, db, client),
    fields: { getTextInputValue: () => 'Wallet||secondary|wallet\nShop||secondary|shop' },
  }, { db });
  const originalButtons = db.prepare('SELECT button_id, label FROM custom_panel_buttons WHERE panel_id = ? ORDER BY position').all(panel.panel_id);
  assert.equal(originalButtons.length, 2);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panel.panel_id}`, db, client),
    fields: { getTextInputValue: () => 'Shop||secondary|shop\nWallet||secondary|wallet' },
  }, { db });
  const reorderedButtons = db.prepare('SELECT button_id, label FROM custom_panel_buttons WHERE panel_id = ? ORDER BY position').all(panel.panel_id);
  assert.deepEqual(reorderedButtons, [
    { button_id: originalButtons[1].button_id, label: 'Shop' },
    { button_id: originalButtons[0].button_id, label: 'Wallet' },
  ]);

  const versions = await handleCustomPanelButton(managerInteraction(`gv:custom_panel:versions:${panel.panel_id}`, db, client), { db });
  assert.equal(versions.components[0].components[0].data.custom_id, `gv:custom_panel:version_select:${panel.panel_id}`);
  const originalVersion = db.prepare('SELECT version_id, snapshot_json FROM custom_panel_versions WHERE panel_id = ?')
    .all(panel.panel_id)
    .find((version) => {
      const snapshot = JSON.parse(version.snapshot_json);
      return snapshot.panel.title === 'Player tools'
        && snapshot.buttons.map((button) => button.label).join(',') === 'Wallet,Shop';
    });
  assert.ok(originalVersion);
  const preview = await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:version_select:${panel.panel_id}`, db, client),
    values: [originalVersion.version_id],
  }, { db });
  assert.equal(preview.components[0].components[0].data.custom_id,
    `gv:custom_panel:restore:${panel.panel_id}:${originalVersion.version_id}`);
  await handleCustomPanelButton(managerInteraction(
    `gv:custom_panel:restore:${panel.panel_id}:${originalVersion.version_id}`, db, client,
  ), { db });
  const restoredPanel = db.prepare('SELECT title FROM custom_panels WHERE panel_id = ?').get(panel.panel_id);
  const restoredButtons = db.prepare('SELECT button_id, label FROM custom_panel_buttons WHERE panel_id = ? ORDER BY position').all(panel.panel_id);
  assert.equal(restoredPanel.title, 'Player tools');
  assert.deepEqual(restoredButtons, originalButtons);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panel.panel_id}`, db, client),
    fields: { getTextInputValue: () => 'Website|🌐|primary|link:https://example.com/rules' },
  }, { db });
  const linkPreview = panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panel.panel_id));
  assert.equal(linkPreview.components[0].components[0].toJSON().style, 5);
  assert.equal(linkPreview.components[0].components[0].toJSON().url, 'https://example.com/rules');
  const maximumUrl = `https://example.com/${'a'.repeat(492)}`;
  assert.equal(maximumUrl.length, 512);
  assert.equal(parsePanelButtons(db, guildId, `Long URL||primary|link:${maximumUrl}`).error, undefined);
  assert.match(parsePanelButtons(db, guildId, `Long URL||primary|link:${maximumUrl}x`).error, /valid HTTPS URL/i);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:edit:${panel.panel_id}`, db, client),
    fields: { getTextInputValue: (key) => ({ name: 'Player panel', title: '', description: '', color: '#4388D1', footer: '' })[key] },
  }, { db });
  const blankTitleEdit = managerInteraction(`gv:custom_panel:edit:${panel.panel_id}`, db, client);
  blankTitleEdit.showModal = async (modal) => modal.toJSON();
  const blankTitleModal = await handleCustomPanelButton(blankTitleEdit, { db });
  assert.equal(blankTitleModal.components[1].components[0].value, undefined);
  assert.equal(panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panel.panel_id)).embeds[0].toJSON().title, undefined);
});

test('custom panel selection shows details and private reply panels stay private', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'b'.repeat(32);
  const privatePanelId = 'c'.repeat(32);
  insertPanel(db, { panelId, title: null, description: null });
  insertPanel(db, { panelId: privatePanelId, title: 'Private Tools', description: 'Only for you.' });
  db.prepare("UPDATE custom_panels SET title = 'Private Tools', description = 'Only for you.' WHERE panel_id = ?")
    .run(privatePanelId);
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, 'Private Panel', '', 'primary', 'panel', ?)
  `).run('d'.repeat(32), panelId, `replypanel:${privatePanelId}`);

  const selected = await handleCustomPanelSelect({
    ...managerInteraction('gv:custom_panel:select', db, {}),
    values: [panelId],
    update: async (payload) => payload,
  }, { db });
  assert.match(selected.embeds[0].data.description, new RegExp(panelId));
  assert.equal(selected.components.length, 2);

  const privateResult = await executePanelAction({
    ...managerInteraction('gv:custom_panel:button:test', db, {}),
    reply: async (payload) => payload,
  }, { db }, 'panel', `replypanel:${privatePanelId}`);
  assert.equal(privateResult.ephemeral, true);
  assert.equal(privateResult.ephemeral, true);
  assert.match(JSON.stringify(privateResult.embeds), /Private Tools|Only for you/);
});

test('custom panel actions accept only supported features, enabled forms, and panel keys', (t) => {
  const db = openStore(t);
  const formId = createUniversalForm(db, guildId, managerId, {
    name: 'Test form',
    destinationChannelId: newChannelId,
  });

  addOrUpdateQuestion(db, formId, null, { label: 'Details', answerType: 'short', required: true });
  assert.deepEqual(setFormEnabled(db, formId, true), { enabled: true });

  const parsed = parsePanelButtons(db, guildId, [
    'Wallet||secondary|wallet',
    `Apply|📝|success|form:${formId}`,
    'Economy||primary|panel:economy',
  ].join('\n'));
  assert.equal(parsed.buttons.length, 3);
  assert.equal(parsed.buttons[1].type, 'form');
  assert.equal(parsePanelButtons(db, guildId, 'Give money||success|give_money').buttons[0].value, 'give_money');
  assert.match(parsePanelButtons(db, guildId, 'Run code||danger|shell').error, /supported feature/i);
  assert.match(parsePanelButtons(db, guildId, 'Apply||success|form:missing').error, /enabled Universal Form/i);
  assert.match(parsePanelButtons(db, guildId, 'Wallet||invalid|wallet').error, /supported style/i);
});

test('custom panel dropdowns publish supported actions and return custom replies privately', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'c'.repeat(32);
  const privatePanelId = 'f'.repeat(32);
  insertPanel(db, { panelId });
  insertPanel(db, { panelId: privatePanelId });
  const parsed = parsePanelDropdown(db, guildId, 'Choose a tool', [
    'Private reply|Only you can see this||reply:Your application is ready.',
    `Private panel|Show the custom panel||replypanel:${privatePanelId}`,
    'Website|Open the community website|🌐|link:https://example.com',
    `Role|Request a configured role||role:${newChannelId}`,
    `Channel|Open a server channel||channel:${newChannelId}`,
    'DM|Send yourself a private note||dm:Your request was received.',
  ].join('\n'));
  assert.equal(parsed.options.length, 6);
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
      : `Private reply|Only you can see this||reply:Your application is ready.\nPrivate panel|Show the custom panel||replypanel:${privatePanelId}\nWallet|View your balance||wallet` },
  }, { db });

  const saved = db.prepare('SELECT * FROM custom_panel_dropdowns WHERE panel_id = ?').get(panelId);
  const option = JSON.parse(saved.options_json)[0];
  const panel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  const preview = panelPreviewPayload(db, panel);
  const menu = preview.components.find((row) => row.components[0].data.custom_id === `gv:custom_panel:menu:${panelId}`);
  assert.ok(menu);
  assert.doesNotThrow(() => menu.toJSON());
  assert.equal(menu.components[0].options[0].data.label, 'Private reply');
  assert.equal(menu.components[0].options[1].data.label, 'Private panel');
  assert.equal(menu.components[0].options[2].data.label, 'Wallet');

  const dropdownEdit = managerInteraction(`gv:custom_panel:dropdown:${panelId}`, db, {});
  dropdownEdit.showModal = async (value) => value;
  const dropdownModal = await handleCustomPanelButton(dropdownEdit, { db });
  assert.match(dropdownModal.components[1].components[0].data.value, /reply:Your application is ready/);
  assert.match(dropdownModal.components[1].components[0].data.value, new RegExp(`replypanel:${privatePanelId}`));
  assert.doesNotMatch(dropdownModal.components[1].components[0].data.value, /panel:reply:/);

  await handleCustomPanelModal({
    ...managerInteraction(`gv:custom_panel:modal:buttons:${panelId}`, db, {}),
    fields: { getTextInputValue: () => `Private reply||primary|reply:Your application is ready.\nPrivate panel||secondary|replypanel:${privatePanelId}` },
  }, { db });
  const buttonsEdit = managerInteraction(`gv:custom_panel:buttons:${panelId}`, db, {});
  buttonsEdit.showModal = async (value) => value;
  const reopenedButtons = await handleCustomPanelButton(buttonsEdit, { db });
  assert.match(reopenedButtons.components[0].components[0].data.value, /reply:Your application is ready/);
  assert.match(reopenedButtons.components[0].components[0].data.value, new RegExp(`replypanel:${privatePanelId}`));

  setConfigValue(db, 'ECONOMY_MANAGEMENT_ROLE_ID', managerRoleId);
  const moneyPanelId = 'e'.repeat(32);
  insertPanel(db, { panelId: moneyPanelId });
  db.prepare(`
    INSERT INTO custom_panel_buttons
      (button_id, panel_id, position, label, emoji, style, action_type, action_value)
    VALUES (?, ?, 0, 'Give Money', '', 'success', 'feature', 'give_money')
  `).run('d'.repeat(32), moneyPanelId);
  let moneyModal;
  await handleCustomPanelButton({
    ...managerInteraction(`gv:custom_panel:button:${'d'.repeat(32)}`, db, {}),
    showModal: async (value) => { moneyModal = value; return value; },
  }, { db });
  assert.equal(moneyModal.data.custom_id, 'gv:economy:modal:staff-balance');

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
  assert.equal(response.embeds[0].data.title, 'Panel title');

  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:menu:${panelId}`, db, {}),
    values: [menu.components[0].options[2].data.value],
    reply: async (payload) => { response = payload; return payload; },
  }, { db });
  assert.equal(response.ephemeral, true);
  assert.match(response.embeds[0].data.title, /Wallet/i);
});

test('custom panels can place buttons inside or outside a container and toggle a divider', async (t) => {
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
  assert.equal(layout.components[0].components[0].data.custom_id, `gv:custom_panel:layout_position:${panelId}`);

  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_position:${panelId}`, db, {}),
    values: ['inside'],
    update: async (payload) => payload,
  }, { db });
  await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_divider:${panelId}`, db, {}),
    values: ['on'],
    update: async (payload) => payload,
  }, { db });

  const savedPanel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  assert.equal(savedPanel.button_position, 'inside');
  assert.equal(savedPanel.divider_enabled, 1);
  const preview = panelPreviewPayload(db, savedPanel);
  assert.equal(preview.flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(preview.embeds, []);
  const children = preview.components[0].toJSON().components;
  assert.ok(children.some((component) => component.type === 14), 'expected a Discord divider');
  assert.ok(children.some((component) => component.type === 1), 'expected buttons inside the container');

  const outside = await handleCustomPanelSelect({
    ...managerInteraction(`gv:custom_panel:layout_position:${panelId}`, db, {}),
    values: ['outside'],
    update: async (payload) => payload,
  }, { db });
  assert.equal(outside.components[0].components[0].data.custom_id, `gv:custom_panel:layout_position:${panelId}`);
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
  assert.equal(panelPreviewPayload(db, panel).embeds[0].toJSON().image.url, 'https://example.com/panel.png');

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
  assert.equal(panelPreviewPayload(db, standardPanel).embeds[0].toJSON().image.url, 'https://example.com/panel.png');

  const altTextVersion = db.prepare('SELECT * FROM custom_panel_versions WHERE panel_id = ?')
    .all(panelId)
    .find((version) => JSON.parse(version.snapshot_json).panel.image_mode === 'alt_text');
  assert.ok(altTextVersion);
  assert.deepEqual(restorePanelVersion(db, standardPanel, altTextVersion, managerId), { ok: true });
  const restoredPanel = db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId);
  assert.equal(restoredPanel.image_alt_text, 'Greenville community logo');
  assert.equal(panelPreviewPayload(db, restoredPanel).flags, MessageFlags.IsComponentsV2);
});

test('custom panel preview renders without an optional footer and publishes one reusable message', async (t) => {
  const db = openStore(t);
  setConfigValue(db, 'role_management', [managerRoleId]);
  const panelId = 'a'.repeat(32);
  const oldMessageId = '1666064708795306161';
  insertPanel(db, { panelId, channelId: oldChannelId, messageId: oldMessageId });
  assert.equal(panelPreviewPayload(db, db.prepare('SELECT * FROM custom_panels WHERE panel_id = ?').get(panelId)).embeds[0].toJSON().title, 'Panel title');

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
  await handleCustomPanelButton(interaction, { db });
  assert.equal(db.prepare('SELECT archived_at IS NOT NULL AS archived FROM custom_panels WHERE panel_id = ?').get(panelId).archived, 1);
  assert.deepEqual(disabledComponents, []);
});
