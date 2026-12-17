const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { EmbedBuilder, MessageFlags, StickerFormatType } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const {
  applyPanelCustomization,
  getPanelEditorConfig,
  handlePanelEditorButton,
  handlePanelEditorCommand,
  handlePanelEditorModal,
  handlePanelEditorSelect,
  panelDefinitions,
  renderPanelEmbed,
  renderPanelPayload,
} = require('../src/commands/panelEditor');
const { setConfigValue } = require('../src/utils/discord');
const { issueTicket } = require('../src/commands/tickets');
const { clockIn } = require('../src/services/clock');

const managerId = '1666064708795306156';
const managerRoleId = '1556064708795306157';
const channelId = '1666064708795306158';
const oldMessageId = '1666064708795306159';
const botId = '1666064708795306160';

function setup(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-panel-editor-'));
  const filename = path.join(directory, 'panel.sqlite');
  let db = createDatabase(filename);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  setConfigValue(db, 'role_management', [managerRoleId]);
  setConfigValue(db, 'ECONOMY_PANEL_MESSAGE_CHANNEL_ID', channelId);
  setConfigValue(db, 'ECONOMY_PANEL_MESSAGE_ID', oldMessageId);
  const manager = { id: managerId, roles: { cache: new Map([[managerRoleId, {}]]) } };
  const guild = { id: config.SERVER_ID, members: { fetch: async () => manager, me: {} } };
  const sends = [];
  const edits = [];
  const deleted = [];
  const channel = {
    id: channelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => { sends.push(payload); return { id: `new-message-${sends.length}` }; },
    messages: { fetch: async () => ({ author: { id: botId }, edit: async (payload) => { edits.push(payload); return payload; }, delete: async () => { deleted.push(oldMessageId); } }) },
  };
  const client = {
    user: { id: botId },
    guilds: { cache: new Map([[config.SERVER_ID, guild]]) },
    channels: { fetch: async () => channel },
  };
  return {
    get db() { return db; },
    reopen() { db.close(); db = createDatabase(filename); return db; },
    guild, client, sends, edits, deleted,
  };
}

function managerInteraction(env, properties = {}) {
  return {
    user: { id: managerId, username: 'Manager' },
    guild: env.guild,
    client: env.client,
    reply: async (payload) => payload,
    ...properties,
  };
}

test('panel editor previews and saves separate HEX/image/text settings while refreshing existing buttons', async (t) => {
  const env = setup(t);
  const opened = await handlePanelEditorCommand({ ...managerInteraction(env), commandName: 'panel-editor' }, { db: env.db });
  assert.equal(opened.components[0].components[0].data.custom_id, 'gv:panel_editor:select');
  const openedCustomIds = opened.components
    .flatMap((row) => row.components)
    .map((component) => component.data.custom_id)
    .filter(Boolean);
  assert.equal(new Set(openedCustomIds).size, openedCustomIds.length);
  const editorKeys = opened.components[0].components[0].options.map((option) => option.data.value);
  assert.ok(['economy_games', 'economy_game_result', 'ticket_citation', 'police_dashboard'].every((key) => editorKeys.includes(key)));

  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(preview.embeds[0].data.title, /Preview/);
  const textId = preview.components[0].components[0].data.custom_id;
  const textModal = await handlePanelEditorButton(managerInteraction(env, { customId: textId, showModal: async (modal) => modal }), { db: env.db });
  const textPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: textModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      title: 'GV GR • Community Economy',
      description: 'A refreshed economy experience for Greenville.',
      footer: 'GV GR • Community',
      author: 'Greenville Roleplay',
      buttons: 'Open wallet|💳',
    }[key]) },
  }), { db: env.db });
  assert.match(textPreview.embeds[0].data.title, /GV GR • Community Economy/);

  const sectionsModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: textPreview.components[0].components[5].data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const sectionsPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: sectionsModal.data.custom_id,
    fields: { getTextInputValue: () => '1|COMMUNITY SERVICES|Browse Greenville products|inline' },
  }), { db: env.db });
  assert.match(sectionsPreview.embeds[0].data.fields[0].name, /COMMUNITY SERVICES/);

  const colorModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: sectionsPreview.components[0].components[2].data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const invalidColor = await handlePanelEditorModal(managerInteraction(env, {
    customId: colorModal.data.custom_id,
    fields: { getTextInputValue: () => '#12GG00' },
  }), { db: env.db });
  assert.match(invalidColor.content, /valid six-digit HEX/);
  const colorPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: colorModal.data.custom_id,
    fields: { getTextInputValue: () => '#5865F2' },
  }), { db: env.db });
  assert.equal(colorPreview.embeds[0].data.color, 0x5865f2);

  const imageModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: colorPreview.components[0].components[3].data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const imagePreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: imageModal.data.custom_id,
    fields: { getTextInputValue: (key) => key === 'image' ? 'https://example.com/gv-header.png' : 'Greenville economy banner' },
  }), { db: env.db });
  assert.equal(imagePreview.embeds[0].data.image.url, 'https://example.com/gv-header.png');
  assert.match(imagePreview.embeds[0].data.title, /GV GR • Community Economy/);

  const save = await handlePanelEditorButton(managerInteraction(env, {
    customId: imagePreview.components[1].components[0].data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(save.content, /customization saved/);
  const saved = getPanelEditorConfig(env.db, 'economy');
  assert.equal(saved.title, 'GV GR • Community Economy');
  assert.equal(saved.colorHex, '#5865F2');
  assert.equal(saved.headerImageUrl, 'https://example.com/gv-header.png');
  assert.equal(saved.headerImageAltText, 'Greenville economy banner');
  assert.equal(saved.buttonLabels[0].label, 'Open wallet');
  assert.equal(env.sends.length, 0);
  assert.equal(env.edits.length, 1);
  assert.equal(env.edits[0].flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /GV GR • Community Economy/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /COMMUNITY SERVICES/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /https:\/\/example\.com\/gv-header\.png/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /Greenville economy banner/);
  assert.ok(env.edits[0].components[0].components
    .flatMap((component) => component.components ?? [])
    .some((button) => button.data?.custom_id === 'gv:economy:wallet'));
  assert.equal(env.deleted.length, 0);

  const secondPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select', values: ['economy'], update: async (payload) => payload,
  }), { db: env.db });
  const positionPreview = await handlePanelEditorButton(managerInteraction(env, {
    customId: secondPreview.components[0].components[4].data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.equal(positionPreview.embeds.length, 1);
  assert.equal(positionPreview.embeds[0].data.image.url, 'https://example.com/gv-header.png');
  await handlePanelEditorButton(managerInteraction(env, {
    customId: positionPreview.components[1].components[0].data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.equal(getPanelEditorConfig(env.db, 'economy').headerImagePosition, 'bottom');
  const savedBottomPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select', values: ['economy'], update: async (payload) => payload,
  }), { db: env.db });
  const removeImageModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: savedBottomPreview.components[0].components[3].data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const removeImagePreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: removeImageModal.data.custom_id,
    fields: { getTextInputValue: () => '' },
  }), { db: env.db });
  await handlePanelEditorButton(managerInteraction(env, {
    customId: removeImagePreview.components[1].components[0].data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.equal(getPanelEditorConfig(env.db, 'economy').headerImageUrl, '');
  assert.equal(getPanelEditorConfig(env.db, 'economy').headerMessageId, null);
  assert.equal(env.deleted.length, 0);
});

test('built-in panel editor moves Economy buttons inside or outside its Components V2 container', async (t) => {
  const env = setup(t);
  const now = new Date().toISOString();
  env.db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, button_position, updated_by, updated_at)
    VALUES ('economy', 'outside', ?, ?)
  `).run(managerId, now);
  const outside = await renderPanelPayload(env.db, 'economy', env.client);
  assert.equal(outside.components.length, 4);
  assert.equal(outside.components[0].toJSON().components.some((component) => component.type === 1), false);
  assert.equal(outside.components.slice(1).every((component) => component.toJSON().type === 1), true);

  env.db.prepare('UPDATE panel_editor_configs SET button_position = ? WHERE panel_key = ?').run('inside', 'economy');
  const inside = await renderPanelPayload(env.db, 'economy', env.client);
  assert.equal(inside.components.length, 1);
  assert.equal(inside.components[0].toJSON().components.filter((component) => component.type === 1).length, 3);
});

test('staff duty panel defaults to in-panel controls', async (t) => {
  const env = setup(t);
  env.guild.members.cache = { filter: () => ({ size: 0 }) };
  env.guild.members.fetch = async () => {};
  const payload = await renderPanelPayload(env.db, 'staff', env.client);
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  assert.equal(payload.components.length, 1);
  const rows = payload.components[0].components.filter((component) => component.data?.type === 1);
  assert.ok(rows.some((row) => row.components.some((button) => button.data.custom_id === 'gv:ann:open')));
  assert.ok(rows.some((row) => row.components.some((button) => button.data.custom_id === 'gv:center:checkin')));
});

test('staff panel templates can display the live check-in count', async (t) => {
  const env = setup(t);
  const now = new Date().toISOString();
  for (const [id, username] of [['staff-one', 'Staff One'], ['staff-two', 'Staff Two']]) {
    clockIn(env.db, { id, username, roleName: 'Moderator' }, now);
  }
  env.db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, description, updated_by, updated_at)
    VALUES ('staff', 'Currently checked in: {{checkin_count}}', ?, ?)
  `).run(managerId, now);
  const payload = await renderPanelPayload(env.db, 'staff', env.client);
  assert.match(JSON.stringify(payload), /Currently checked in: 2/);
});

test('Panel Editor saves shared Quick Start Session defaults', async (t) => {
  const env = setup(t);
  const opened = await handlePanelEditorCommand(managerInteraction(env, { commandName: 'panel-editor' }), { db: env.db });
  const defaultsButton = opened.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id === 'gv:panel_editor:session_extra_buttons');
  assert.ok(defaultsButton);

  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: defaultsButton.data.custom_id,
    showModal: async (value) => value,
  }), { db: env.db });
  assert.equal(modal.data.custom_id, 'gv:panel_editor:modal:session_extra_buttons');
  const saved = await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      name: 'Community Session',
      description: 'Join us for Greenville RP.',
      footer: 'See you in town.',
      'button-label': 'Check In',
      'button-emoji': '✅',
    }[key]) },
  }), { db: env.db });
  assert.match(saved.content, /Quick Start buttons saved/);
  const defaults = require('../src/commands/operations').getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.titleTemplate, '{{name}}');
});

test('Panel Editor saves multiple Quick Start link buttons and divider settings', async (t) => {
  const env = setup(t);
  const opened = await handlePanelEditorCommand(managerInteraction(env, { commandName: 'panel-editor' }), { db: env.db });
  const extraButton = opened.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id === 'gv:panel_editor:session_extra_buttons');
  assert.ok(extraButton);
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: extraButton.data.custom_id,
    showModal: async (value) => value,
  }), { db: env.db });
  const saved = await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      title: '{{name}} • GV GR Live',
      divider: 'yes',
      buttons: 'link|Discord Server|🎮|https://discord.gg/example|link\nreward|Claim Money|💵|500|success',
    }[key]) },
  }), { db: env.db });
  assert.match(saved.content, /2 action buttons/);
  const defaults = require('../src/commands/operations').getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.extraButtons.length, 2);
  assert.equal(defaults.dividerEnabled, true);
  assert.equal(defaults.titleTemplate, '{{name}} • GV GR Live');
});

test('panel editor button-position dropdown saves the selected layout', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const selector = preview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:button_position:'));
  assert.ok(selector);

  const inside = await handlePanelEditorSelect(managerInteraction(env, {
    customId: selector.data.custom_id,
    values: ['inside'],
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(inside.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:button_position:'))
    .data.placeholder, /inside panel/i);
  await handlePanelEditorButton(managerInteraction(env, {
    customId: inside.components.flatMap((row) => row.components)
      .find((component) => component.data.custom_id.startsWith('gv:panel_editor:save:')).data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.equal(getPanelEditorConfig(env.db, 'economy').buttonPosition, 'inside');

  const nextPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const outsideSelector = nextPreview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:button_position:'));
  const outside = await handlePanelEditorSelect(managerInteraction(env, {
    customId: outsideSelector.data.custom_id,
    values: ['outside'],
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(outside.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:button_position:'))
    .data.placeholder, /outside panel/i);
  await handlePanelEditorButton(managerInteraction(env, {
    customId: outside.components.flatMap((row) => row.components)
      .find((component) => component.data.custom_id.startsWith('gv:panel_editor:save:')).data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.equal(getPanelEditorConfig(env.db, 'economy').buttonPosition, 'outside');
});

test('panel editor clears inherited author text when the saved override is blank', (t) => {
  const env = setup(t);
  env.db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, author_text, updated_by, updated_at)
    VALUES ('economy', '', ?, ?)
  `).run(managerId, new Date().toISOString());
  const embed = new EmbedBuilder().setAuthor({ name: 'Old panel author' });
  const customized = applyPanelCustomization(env.db, 'economy', embed).embed;
  assert.equal(customized.toJSON().author, undefined);
});

test('panel editor turns available server sticker IDs into panel images and rejects Lottie stickers', async (t) => {
  const env = setup(t);
  const panelPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const imageButtonId = panelPreview.components[0].components[3].data.custom_id;
  const imageModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: imageButtonId,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const stickerId = '123456789012345678';
  const stickerUrl = `https://cdn.discordapp.com/stickers/${stickerId}.png`;
  const submitSticker = (format) => managerInteraction(env, {
    guild: {
      ...env.guild,
      stickers: {
        fetch: async (id) => {
          assert.equal(id, stickerId);
          return { available: true, format, url: stickerUrl };
        },
      },
    },
    customId: imageModal.data.custom_id,
    fields: { getTextInputValue: () => stickerId },
  });

  const lottieResponse = await handlePanelEditorModal(submitSticker(StickerFormatType.Lottie), { db: env.db });
  assert.match(lottieResponse.content, /PNG, APNG, or GIF/i);

  const stickerPreview = await handlePanelEditorModal(submitSticker(StickerFormatType.APNG), { db: env.db });
  assert.equal(stickerPreview.embeds[0].data.image.url, stickerUrl);
  const saved = await handlePanelEditorButton(managerInteraction(env, {
    customId: stickerPreview.components[1].components[0].data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(saved.content, /customization saved/i);
  assert.equal(getPanelEditorConfig(env.db, 'economy').headerImageUrl, stickerUrl);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), new RegExp(stickerUrl));
});

test('panel editor exposes editable arcade and game-result templates while citation facts remain separate', (t) => {
  const env = setup(t);
  for (const key of ['economy_games', 'economy_game_result', 'ticket_citation']) {
    assert.ok(panelDefinitions[key], `Missing panel editor template: ${key}`);
  }

  const arcade = renderPanelEmbed(env.db, 'economy_games', { max_bet: '$12,000 Dollars' });
  assert.match(arcade.data.description, /\$12,000 Dollars/);

  const gameResult = renderPanelEmbed(env.db, 'economy_game_result', {
    game_name: 'Blackjack',
    player_id: managerId,
    result: 'won a Blackjack hand.',
    wager: '$50 Dollars',
    payout: '$100 Dollars',
  });
  assert.match(gameResult.data.title, /Blackjack Result/);
  assert.match(gameResult.data.description, /won a Blackjack hand/);
  assert.match(gameResult.data.description, /\$100 Dollars/);

  const citation = renderPanelEmbed(env.db, 'ticket_citation', {
    ticket_id: 1234,
    status: 'OPEN',
    member: '<@driver>',
    officer: '<@officer>',
    fine: '$250',
    reason: 'Speeding',
    deadline: 'in 48 hours',
  });
  assert.match(citation.data.title, /#1234/);
  assert.match(citation.data.description, /<@driver>/);
  assert.doesNotMatch(citation.data.description, /Speeding|in 48 hours|Officer/);
});

test('citation editor changes only display text and refreshes saved public ticket panels', async (t) => {
  const env = setup(t);
  const ticket = issueTicket(env.db, {
    guildId: config.SERVER_ID,
    userId: 'citation-driver',
    issuerId: managerId,
    reason: 'Speeding',
    fineAmount: 250,
  });
  env.db.prepare('UPDATE tickets SET public_channel_id = ?, public_message_id = ? WHERE ticket_id = ?')
    .run(channelId, oldMessageId, ticket.ticket_id);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['ticket_citation'],
    update: async (payload) => payload,
  }), { db: env.db });
  const textButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:text:'));
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: textButton.data.custom_id,
    showModal: async (value) => value,
  }), { db: env.db });
  assert.deepEqual(modal.components.map((row) => row.components[0].data.custom_id), ['title', 'description', 'footer']);
  const updatedPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      title: 'GV GR Ticket #{{ticket_id}}',
      description: 'Please review this citation.',
      footer: 'Questions? Use Contact Officer.',
    }[key]) },
  }), { db: env.db });
  assert.match(updatedPreview.embeds[0].data.description, /Example citation reason/);
  assert.match(updatedPreview.embeds[0].data.description, /Payment deadline/);
  const saveButton = updatedPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'));
  const saved = await handlePanelEditorButton(managerInteraction(env, {
    customId: saveButton.data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(saved.content, /[12]\)/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /Please review this citation/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /Payment deadline/);
  assert.equal(env.edits[0].flags, MessageFlags.IsComponentsV2);
  assert.equal(getPanelEditorConfig(env.db, 'ticket_citation').title, 'GV GR Ticket #{{ticket_id}}');
});

test('police dashboard can be edited in Panel Editor and its public message is refreshed', async (t) => {
  const env = setup(t);
  setConfigValue(env.db, 'POLICE_DASHBOARD_PANEL_CHANNEL_ID', channelId);
  setConfigValue(env.db, 'POLICE_DASHBOARD_PANEL_MESSAGE_ID', oldMessageId);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['police_dashboard'],
    update: async (payload) => payload,
  }), { db: env.db });
  const textButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:text:'));
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: textButton.data.custom_id,
    showModal: async (value) => value,
  }), { db: env.db });
  const textPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      title: 'GV GR Public Police Panel',
      description: 'Public overview with private officer actions.',
      footer: 'GV GR Police',
    }[key]) },
  }), { db: env.db });
  const saveButton = textPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'));
  await handlePanelEditorButton(managerInteraction(env, {
    customId: saveButton.data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.equal(env.edits[0].flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /GV GR Public Police Panel/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /private officer actions/);
});

test('panel editor refreshes the existing Vehicle Registration panel without changing its button IDs', async (t) => {
  const env = setup(t);
  setConfigValue(env.db, 'VEHICLE_REGISTRATION_CHANNEL_ID', channelId);
  setConfigValue(env.db, 'vehicle_panel_message_id', oldMessageId);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['vehicle'],
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(preview.embeds[0].data.title, /Preview/);

  const textModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: preview.components[0].components[0].data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const textPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: textModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      title: 'GV GR Vehicle Services',
      description: 'Register roleplay vehicles here.',
      footer: '',
      author: '',
      buttons: 'Submit registration|📝\nMy vehicles|🚘',
    }[key]) },
  }), { db: env.db });
  await handlePanelEditorButton(managerInteraction(env, {
    customId: textPreview.components[1].components[0].data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });

  assert.equal(env.edits.length, 1);
  assert.equal(env.edits[0].flags, MessageFlags.IsComponentsV2);
  const container = env.edits[0].components[0].toJSON();
  assert.match(JSON.stringify(container), /GV GR Vehicle Services/);
  assert.deepEqual(container.components.find((component) => component.type === 1).components.map((button) => button.custom_id), [
    'gv:vehicle:register',
    'gv:vehicle:mine',
  ]);
});

test('panel section edits replace old vehicle instructions and blank sections clear them', (t) => {
  const env = setup(t);
  const now = new Date().toISOString();
  env.db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, description, fields_json, fields_replace, updated_by, updated_at)
    VALUES ('vehicle', 'Only this instruction remains.', ?, 1, ?, ?)
  `).run(JSON.stringify([{ index: 0, name: 'New requirements', value: 'Only this instruction remains.', inline: false }]), managerId, now);
  const payload = require('../src/commands/vehicles').vehiclePanelPayload(env.db);
  const display = JSON.stringify(payload.components[0].toJSON());
  assert.match(display, /New requirements/);
  assert.doesNotMatch(display, /CIVILIAN VEHICLES ONLY|Prepare|Decision and status/);

  env.db.prepare('UPDATE panel_editor_configs SET description = ?, fields_json = ?, fields_replace = 1 WHERE panel_key = ?')
    .run('Replacement text only.', '[]', 'vehicle');
  const clearedPayload = require('../src/commands/vehicles').vehiclePanelPayload(env.db);
  const clearedDisplay = JSON.stringify(clearedPayload.components[0].toJSON());
  assert.doesNotMatch(clearedDisplay, /CIVILIAN VEHICLES ONLY|Prepare|Decision and status/);
});

test('Town Jobs editor only changes display text and its in-panel top image', async (t) => {
  const env = setup(t);
  const roleId = '1666064708795306151';
  setConfigValue(env.db, 'TOWN_JOBS_PANEL_CHANNEL_ID', channelId);
  setConfigValue(env.db, 'TOWN_JOBS_PANEL_MESSAGE_ID', oldMessageId);
  setConfigValue(env.db, 'TOWN_JOBS_ROLE_OPTIONS', [{
    id: 'a1b2c3d4', roleId, label: 'Mechanic', description: 'Repair civilian vehicles.',
    emoji: '🛠️', action: 'give', style: 'primary',
  }]);

  let preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select', values: ['townjobs'], update: async (payload) => payload,
  }), { db: env.db });
  assert.match(getPanelEditorConfig(env.db, 'townjobs').headerImageUrl, /placehold\.co/);
  assert.deepEqual(preview.components.flatMap((row) => row.components).map((button) => button.data.custom_id.split(':')[2]), [
    'text', 'image', 'save', 'cancel', 'button_position', 'channel',
  ]);
  const textModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: preview.components[0].components[0].data.custom_id, showModal: async (modal) => modal,
  }), { db: env.db });
  preview = await handlePanelEditorModal(managerInteraction(env, {
    customId: textModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      title: 'Greenville Careers',
      description: 'Select a civilian career and read its task before joining.',
    }[key]) },
  }), { db: env.db });

  const imageModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: preview.components[0].components[1].data.custom_id, showModal: async (modal) => modal,
  }), { db: env.db });
  preview = await handlePanelEditorModal(managerInteraction(env, {
    customId: imageModal.data.custom_id,
    fields: { getTextInputValue: () => 'https://example.com/town-jobs.png' },
  }), { db: env.db });

  const saved = await handlePanelEditorButton(managerInteraction(env, {
    customId: preview.components[1].components[0].data.custom_id, update: async (payload) => payload,
  }), { db: env.db });
  assert.match(saved.content, /customization saved/);
  assert.equal(env.edits.length, 1);
  const rendered = env.edits[0];
  assert.equal(rendered.flags, 32768);
  assert.deepEqual(rendered.embeds, []);
  const container = rendered.components[0].toJSON();
  assert.equal(container.components[0].items[0].media.url, 'https://example.com/town-jobs.png');
  const display = container.components.filter((component) => component.type === 10).map((component) => component.content).join('\n');
  assert.match(display, /Greenville Careers/);
  assert.match(display, /Select a civilian career/);
  assert.equal(JSON.stringify(container).includes(roleId), false);
  assert.deepEqual(container.components.filter((component) => component.type === 1).flatMap((row) => row.components).map((button) => button.label), ['Mechanic']);

  env.reopen();
  const persistedSettings = getPanelEditorConfig(env.db, 'townjobs');
  assert.equal(persistedSettings.title, 'Greenville Careers');
  assert.equal(persistedSettings.headerImageUrl, 'https://example.com/town-jobs.png');
});
