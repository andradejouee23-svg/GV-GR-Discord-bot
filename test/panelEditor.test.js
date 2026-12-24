const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  StickerFormatType,
} = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const {
  applyPanelCustomization,
  applyPanelButtonPosition,
  getPanelEditorConfig,
  handlePanelEditorButton,
  handlePanelEditorCommand,
  handlePanelEditorChannelSelect,
  handlePanelEditorModal,
  handlePanelEditorSelect,
  normalizeEditorV2Payload,
  openPanelEditorForPanel,
  handlePermanentRoleGateButton,
  panelDefinitions,
  renderPanelEmbed,
  renderPanelPayload,
  refreshExistingPanel,
} = require('../src/commands/panelEditor');
const { handlePanelReviewButton, getReviewCount } = require('../src/commands/panelReviews');
const { getConfigValue, setConfigValue } = require('../src/utils/discord');
const { issueTicket } = require('../src/commands/tickets');
const { createBusiness } = require('../src/services/businesses');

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
    send: async (payload) => { sends.push(payload); return { id: '1666064708795306160' }; },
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

function flattenComponents(payload) {
  const result = [];
  const visit = (component) => {
    result.push(component);
    component.components?.forEach(visit);
  };
  payload.components?.forEach(visit);
  return result;
}

test('Components V2 editor updates omit the forbidden legacy embeds field', () => {
  const converted = normalizeEditorV2Payload({
    message: { flags: { has: () => true } },
  }, {}, {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('editor:test').setLabel('Test').setStyle(ButtonStyle.Primary),
    )],
  });

  assert.equal(converted.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in converted, false);

  const recovered = normalizeEditorV2Payload({
    message: { flags: { bitfield: MessageFlags.IsComponentsV2 } },
  }, {}, {
    embeds: [new EmbedBuilder().setTitle('Legacy editor response')],
    components: [],
  });
  assert.ok(recovered.flags & MessageFlags.IsComponentsV2);
  assert.equal('embeds' in recovered, false);
  assert.match(JSON.stringify(recovered.components), /Legacy editor response/);
});

test('selecting Components V2 business panels opens a separate private editor response', async (t) => {
  const env = setup(t);
  for (const panelKey of ['business_hub', 'business_listing']) {
    let selectorUpdate;
    let privateEditor;
    await handlePanelEditorSelect(managerInteraction(env, {
      customId: 'gv:panel_editor:select',
      values: [panelKey],
      deferUpdate: async function deferUpdate() { this.deferred = true; },
      update: async () => { throw new Error('deferred selects must use editReply'); },
      editReply: async (payload) => { selectorUpdate = payload; return payload; },
      followUp: async (payload) => { privateEditor = payload; return payload; },
    }), { db: env.db });

    assert.match(selectorUpdate.content, /editor opened in a private panel below/);
    assert.deepEqual(selectorUpdate.embeds, []);
    assert.equal('flags' in selectorUpdate, false);
    assert.ok(privateEditor.flags & MessageFlags.IsComponentsV2);
    assert.ok(privateEditor.flags & MessageFlags.Ephemeral);
    assert.ok(privateEditor.components.length > 0);
  }
});

test('Panel Editor can select every panel from a Components V2 message', async (t) => {
  const env = setup(t);
  for (const panelKey of Object.keys(panelDefinitions)) {
    let response;
    let privateEditor;
    let acknowledgements = 0;
    await handlePanelEditorSelect(managerInteraction(env, {
      customId: 'gv:panel_editor:select',
      values: [panelKey],
      message: { flags: { bitfield: MessageFlags.IsComponentsV2 } },
      deferUpdate: async () => { acknowledgements += 1; },
      update: async () => { throw new Error(`Panel ${panelKey} used StringSelectMenuInteraction.update()`); },
      editReply: async (payload) => { response = payload; return payload; },
      followUp: async (payload) => { privateEditor = payload; return payload; },
    }), { db: env.db });

    assert.equal(acknowledgements, 1, `${panelKey} selection should be acknowledged`);
    assert.ok(response, `${panelKey} selection should update the editor message`);
    assert.equal('embeds' in response, false, `${panelKey} response must not include legacy embeds`);
    assert.ok(response.flags & MessageFlags.IsComponentsV2, `${panelKey} response should preserve Components V2`);
    if (privateEditor) {
      assert.equal('embeds' in privateEditor, false);
      assert.ok(privateEditor.flags & MessageFlags.IsComponentsV2);
      const serialized = JSON.parse(JSON.stringify(privateEditor.components));
      const inspect = (component) => {
        if (component?.type === 3) {
          const defaults = (component.options ?? []).filter((option) => option.default).length;
          assert.ok(defaults <= 1, `${panelKey} select menus must not exceed one default value`);
        }
        (component?.components ?? []).forEach(inspect);
      };
      serialized.forEach(inspect);
    }
  }
});

test('Business Listing editor publishes the selected business and saves its current configuration', async (t) => {
  const env = setup(t);
  const created = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Publish Test Business',
    logoUrl: 'https://example.com/logo.png',
  });
  assert.equal(created.ok, true, created.error);
  const businessId = created.business.business_id;
  const forumId = '1666064708795306161';
  env.client.channels.fetch = async () => ({
    id: forumId,
    guildId: config.SERVER_ID,
    type: ChannelType.GuildForum,
  });

  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  const draftRow = env.db.prepare("SELECT * FROM panel_editor_drafts WHERE panel_key = 'business_listing'").get();
  const draftData = JSON.parse(draftRow.data_json);
  draftData.currentBusinessId = businessId;
  draftData.publishChannelId = forumId;
  draftData.title = 'Published from the editor';
  env.db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ?')
    .run(JSON.stringify(draftData), draftRow.draft_id);

  const publishButton = flattenComponents(preview).find((component) =>
    component.data?.custom_id === `gv:panel_editor:pl:${draftRow.draft_id}:${businessId}:${created.business.revision}`);
  assert.ok(publishButton, 'Business Listing preview should expose Publish Listing');

  const businesses = require('../src/commands/businesses');
  const originalPublish = businesses.publishBusinessPanel;
  let published;
  businesses.publishBusinessPanel = async (...args) => {
    published = args;
    return { ok: true, updated: false };
  };
  let response;
  let deferred = false;
  try {
    await handlePanelEditorButton(managerInteraction(env, {
      customId: publishButton.data.custom_id,
      guildId: config.SERVER_ID,
      deferred: false,
      replied: false,
      deferReply: async function deferReply() { deferred = true; this.deferred = true; },
      editReply: async (payload) => { response = payload; return payload; },
    }), { db: env.db });
  } finally {
    businesses.publishBusinessPanel = originalPublish;
  }

  assert.equal(deferred, true, 'publishing should acknowledge before doing work');
  assert.match(response.content, /Publish Test Business.*published/i);
  assert.equal(published[2], businessId);
  assert.equal(published[3], config.SERVER_ID);
  assert.equal(getPanelEditorConfig(env.db, 'business_listing').title, 'Published from the editor');
  assert.equal(getConfigValue(env.db, 'BUSINESS_LISTING_FORUM_ID'), forumId);
});

test('Business Listing editor asks for the selected business header and logo images', async (t) => {
  const env = setup(t);
  const created = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Image Editor Market',
    bannerUrl: 'https://example.com/original-banner.png',
    logoUrl: 'https://example.com/original-logo.png',
  });
  assert.equal(created.ok, true, created.error);

  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  const draftRow = env.db.prepare("SELECT * FROM panel_editor_drafts WHERE panel_key = 'business_listing'").get();
  const draftData = JSON.parse(draftRow.data_json);
  draftData.currentBusinessId = created.business.business_id;
  env.db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ?')
    .run(JSON.stringify(draftData), draftRow.draft_id);

  const imageButton = flattenComponents(preview).find((component) =>
    component.data?.custom_id?.startsWith('gv:panel_editor:image:'));
  assert.ok(imageButton);
  assert.equal(imageButton.data.label, 'Edit Business Images');
  let modal;
  await handlePanelEditorButton(managerInteraction(env, {
    customId: imageButton.data.custom_id,
    showModal: async (value) => { modal = value; return value; },
  }), { db: env.db });
  const modalJson = modal.data?.toJSON?.() ?? modal.toJSON();
  assert.ok(modalJson.components.some((row) => row.components[0].custom_id === 'banner'));
  assert.ok(modalJson.components.some((row) => row.components[0].custom_id === 'logo'));

  const updated = await handlePanelEditorModal(managerInteraction(env, {
    customId: modalJson.custom_id,
    fields: { getTextInputValue: (key) => ({
      banner: 'https://example.com/new-banner.png',
      logo: 'https://example.com/new-logo.png',
    }[key]) },
  }), { db: env.db });
  assert.match(updated.content, /header and logo saved/i);
  const business = env.db.prepare('SELECT banner_url, logo_url FROM businesses WHERE business_id = ?')
    .get(created.business.business_id);
  assert.equal(business.banner_url, 'https://example.com/new-banner.png');
  assert.equal(business.logo_url, 'https://example.com/new-logo.png');
});

test('Business Listing editor banner position control updates the selected business', async (t) => {
  const env = setup(t);
  const created = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Position Test Market',
    bannerUrl: 'https://example.com/banner.png',
    logoUrl: 'https://example.com/logo.png',
  });
  assert.equal(created.ok, true, created.error);

  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  const draftRow = env.db.prepare("SELECT * FROM panel_editor_drafts WHERE panel_key = 'business_listing'").get();
  const draftData = JSON.parse(draftRow.data_json);
  draftData.currentBusinessId = created.business.business_id;
  env.db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ?')
    .run(JSON.stringify(draftData), draftRow.draft_id);

  const positionButton = flattenComponents(preview).find((component) =>
    component.data?.custom_id?.startsWith('gv:panel_editor:position:'));
  assert.ok(positionButton);
  await handlePanelEditorButton(managerInteraction(env, {
    customId: positionButton.data.custom_id,
    update: async (payload) => payload,
    editReply: async (payload) => payload,
  }), { db: env.db });
  assert.equal(env.db.prepare('SELECT banner_position FROM businesses WHERE business_id = ?')
    .get(created.business.business_id).banner_position, 'bottom');
});

test('Business Listing editor exposes job required roles for the selected business', async (t) => {
  const env = setup(t);
  const created = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Job Roles Market',
    logoUrl: 'https://example.com/logo.png',
  });
  assert.equal(created.ok, true, created.error);
  const job = require('../src/services/businesses').createBusinessJob(env.db, {
    businessId: created.business.business_id,
    ownerId: managerId,
    title: 'Mechanic',
    salary: 100,
    slots: 2,
  });
  assert.equal(job.ok, true, job.error);

  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  const draftRow = env.db.prepare("SELECT * FROM panel_editor_drafts WHERE panel_key = 'business_listing'").get();
  const draftData = JSON.parse(draftRow.data_json);
  draftData.currentBusinessId = created.business.business_id;
  env.db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ?')
    .run(JSON.stringify(draftData), draftRow.draft_id);

  preview = null;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  const roleButton = flattenComponents(preview).find((component) => component.data?.label === 'Job Required Roles');
  assert.ok(roleButton);
  let jobPicker;
  await handlePanelEditorButton(managerInteraction(env, {
    customId: roleButton.data.custom_id,
    reply: async (payload) => { jobPicker = payload; return payload; },
  }), { db: env.db });
  const jobSelect = flattenComponents(jobPicker).find((component) =>
    component.data?.custom_id?.startsWith('gv:panel_editor:j_job:'));
  assert.ok(jobSelect);
  let modal;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: jobSelect.data.custom_id,
    values: [job.job.job_id],
    showModal: async (value) => { modal = value; return value; },
  }), { db: env.db });
  const modalJson = modal.toJSON();
  const label = modalJson.components[0];
  assert.equal(label.component?.type ?? label.components?.[0]?.type, 6, 'job required role uses a role dropdown');
});

test('business editor dropdowns acknowledge and render their selected business', async (t) => {
  const env = setup(t);
  const business = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Dropdown Test Business',
    logoUrl: 'https://example.com/logo.png',
  });
  assert.equal(business.ok, true, business.error);

  for (const panelKey of ['business_listing', 'business_open']) {
    await handlePanelEditorSelect(managerInteraction(env, {
      customId: 'gv:panel_editor:select',
      values: [panelKey],
      deferUpdate: async function deferUpdate() { this.deferred = true; },
      editReply: async (payload) => payload,
      followUp: async (payload) => payload,
    }), { db: env.db });
    const draftId = env.db.prepare('SELECT draft_id FROM panel_editor_drafts WHERE panel_key = ?')
      .get(panelKey).draft_id;

    let response;
    let acknowledged = false;
    await handlePanelEditorSelect(managerInteraction(env, {
      customId: `gv:panel_editor:business:${draftId}`,
      values: [business.business.business_id],
      message: { flags: { bitfield: MessageFlags.IsComponentsV2 } },
      deferUpdate: async () => { acknowledged = true; },
      update: async () => { throw new Error('business selects must edit the acknowledged response'); },
      editReply: async (payload) => { response = payload; return payload; },
    }), { db: env.db });

    assert.equal(acknowledged, true, `${panelKey} business select should be acknowledged`);
    assert.ok(response.flags & MessageFlags.IsComponentsV2);
    assert.equal('embeds' in response, false);
    assert.match(JSON.stringify(response.components), /Dropdown Test Business/);
  }
});

test('business editor upgrades a legacy preview before editing it as Components V2', async (t) => {
  const env = setup(t);
  const business = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Legacy Preview Business',
    logoUrl: 'https://example.com/logo.png',
  });
  assert.equal(business.ok, true, business.error);
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    deferUpdate: async function deferUpdate() { this.deferred = true; },
    editReply: async (payload) => payload,
    followUp: async (payload) => payload,
  }), { db: env.db });
  const draftId = env.db.prepare("SELECT draft_id FROM panel_editor_drafts WHERE panel_key = 'business_listing'")
    .get().draft_id;

  const edits = [];
  let acknowledged = false;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: `gv:panel_editor:business:${draftId}`,
    values: [business.business.business_id],
    message: { flags: { bitfield: 0 }, embeds: [{}], components: [] },
    deferUpdate: async () => { acknowledged = true; },
    editReply: async (payload) => { edits.push(payload); return payload; },
  }), { db: env.db });

  assert.equal(acknowledged, true);
  assert.equal(edits.length, 2, 'legacy content should be cleared before the V2 preview is sent');
  assert.deepEqual(edits[0], { content: 'Updating editor...', embeds: [], components: [] });
  assert.ok(edits[1].flags & MessageFlags.IsComponentsV2);
  assert.equal('embeds' in edits[1], false);
  assert.match(JSON.stringify(edits[1].components), /Legacy Preview Business/);
});

test('business editor can reset its unsaved draft and contact staff', async (t) => {
  const env = setup(t);
  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['business_hub'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  const draft = env.db.prepare("SELECT * FROM panel_editor_drafts WHERE panel_key = 'business_hub'").get();
  const data = JSON.parse(draft.data_json);
  data.title = 'Broken unsaved title';
  data.publishChannelId = channelId;
  env.db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ?')
    .run(JSON.stringify(data), draft.draft_id);

  const reset = await handlePanelEditorButton(managerInteraction(env, {
    customId: `gv:panel_editor:reset:${draft.draft_id}`,
    message: { flags: { bitfield: MessageFlags.IsComponentsV2 } },
    update: async (payload) => payload,
  }), { db: env.db });
  const resetDraft = JSON.parse(env.db.prepare('SELECT data_json FROM panel_editor_drafts WHERE draft_id = ?')
    .get(draft.draft_id).data_json);
  assert.equal(resetDraft.title, panelDefinitions.business_hub.title);
  assert.equal(resetDraft.publishChannelId, channelId);
  assert.doesNotMatch(JSON.stringify(reset.components), /Broken unsaved title/);

  const supportButton = flattenComponents(preview).find((component) =>
    component.data?.custom_id === `gv:panel_editor:business_support:${draft.draft_id}`);
  assert.ok(supportButton);
  const customPanels = require('../src/commands/customPanels');
  const originalOpenSupportTicket = customPanels.openSupportTicket;
  let supportInteraction;
  customPanels.openSupportTicket = async (interaction) => {
    supportInteraction = interaction;
    return 'support ticket opened';
  };
  try {
    const supportResult = await handlePanelEditorButton(managerInteraction(env, {
      customId: supportButton.data.custom_id,
    }), { db: env.db });
    assert.equal(supportResult, 'support ticket opened');
    assert.ok(supportInteraction);
  } finally {
    customPanels.openSupportTicket = originalOpenSupportTicket;
  }
});

test('Panel Editor home exposes the Custom Panel Action Guide', async (t) => {
  const env = setup(t);
  const menu = await handlePanelEditorCommand(managerInteraction(env, {
    commandName: 'panel-editor',
  }), { db: env.db });
  const guideButton = menu.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id === 'gv:panel_editor:action_guide');
  assert.ok(guideButton);
  const guide = await handlePanelEditorButton(managerInteraction(env, {
    customId: guideButton.data.custom_id,
  }), { db: env.db });
  assert.match(guide.embeds[0].data.title, /Custom Panel Action Guide/);
  assert.match(guide.embeds[0].data.fields.map((field) => field.value).join('\n'), /support_ticket/);
});

test('Business Listing editor selects and saves a forum target, keeping listing buttons inside the panel', async (t) => {
  const env = setup(t);
  const business = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Editor Forum Market',
    logoUrl: 'https://example.com/logo.png',
  });
  assert.equal(business.ok, true, business.error);

  const forumId = '1666064708795306161';
  const thread = {
    id: 'listing-thread',
    parentId: forumId,
    fetchStarterMessage: async () => ({ author: { id: botId } }),
    send: async () => ({ id: 'listing-reply' }),
  };
  const forum = {
    id: forumId,
    guildId: config.SERVER_ID,
    type: ChannelType.GuildForum,
    isTextBased: () => true,
    threads: { create: async () => thread },
  };
  env.client.channels.fetch = async (id) => id === forumId ? forum : null;
  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });

  const channelSelect = preview.components.flatMap((component) => component.components ?? [])
    .flatMap((component) => component.components ?? [component])
    .find((component) => component.data?.custom_id?.startsWith('gv:panel_editor:channel:'));
  assert.ok(channelSelect);
  assert.ok(channelSelect.data.channel_types.includes(ChannelType.GuildForum));
  const draftId = env.db.prepare("SELECT draft_id FROM panel_editor_drafts WHERE panel_key = 'business_listing'")
    .get().draft_id;
  assert.equal(JSON.parse(env.db.prepare('SELECT data_json FROM panel_editor_drafts WHERE draft_id = ?')
    .get(draftId).data_json).buttonPosition, 'inside');
  await handlePanelEditorChannelSelect(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: `gv:panel_editor:channel:${draftId}`,
    values: [forumId],
    deferUpdate: async () => {},
    editReply: async (payload) => payload,
  }), { db: env.db });
  await handlePanelEditorButton(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: `gv:panel_editor:save:${draftId}`,
    deferUpdate: async () => {},
    editReply: async (payload) => payload,
  }), { db: env.db });

  assert.equal(getConfigValue(env.db, 'BUSINESS_LISTING_FORUM_ID'), forumId);
  assert.equal(env.db.prepare('SELECT public_thread_id FROM businesses WHERE business_id = ?')
    .get(business.business.business_id).public_thread_id, 'listing-thread');
  assert.equal(getPanelEditorConfig(env.db, 'business_listing').buttonPosition, 'inside');
});

test('Business Hub and Listing text editors accept optional titles and expose owner fields as variables', async (t) => {
  const env = setup(t);
  const business = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Variable Market',
    logoUrl: 'https://example.com/logo.png',
  });
  assert.equal(business.ok, true, business.error);
  env.db.prepare(`
    INSERT INTO business_custom_fields (business_id, field_key, label, value, position)
    VALUES (?, 'delivery_zone', 'Delivery Zone', 'Downtown', 0)
  `).run(business.business.business_id);

  for (const panelKey of ['business_hub', 'business_listing']) {
    await handlePanelEditorSelect(managerInteraction(env, {
      guildId: config.SERVER_ID,
      customId: 'gv:panel_editor:select',
      values: [panelKey],
      update: async () => {},
      followUp: async () => {},
    }), { db: env.db });
    const draftId = env.db.prepare('SELECT draft_id FROM panel_editor_drafts WHERE panel_key = ?')
      .get(panelKey).draft_id;
    let textModal;
    await handlePanelEditorButton(managerInteraction(env, {
      customId: `gv:panel_editor:text:${draftId}`,
      showModal: async (modal) => { textModal = modal; },
    }), { db: env.db });
    assert.ok(textModal);

    let response;
    await handlePanelEditorModal(managerInteraction(env, {
      guildId: config.SERVER_ID,
      customId: textModal.data.custom_id,
      fields: { getTextInputValue: (key) => ({
        title: '',
        description: 'Updated business information',
        footer: '',
        author: '',
      })[key] ?? '' },
      reply: async (payload) => { response = payload; return payload; },
    }), { db: env.db });
    assert.ok(response.flags & MessageFlags.IsComponentsV2);
    if (panelKey === 'business_listing') {
      assert.match(JSON.stringify(response.components), /business_custom_delivery_zone/);
    }
    const savedDraft = env.db.prepare('SELECT data_json FROM panel_editor_drafts WHERE draft_id = ?')
      .get(draftId);
    assert.equal(JSON.parse(savedDraft.data_json).description, 'Updated business information');
    assert.equal(JSON.parse(savedDraft.data_json).title, '');
  }
});

test('business-specific fields and buttons edit only the selected business and reject stale forms', async (t) => {
  const env = setup(t);
  const business = createBusiness(env.db, {
    guildId: config.SERVER_ID,
    ownerId: managerId,
    name: 'Panel Editor Tire Shop',
    description: 'A shop for editor testing.',
    logoUrl: 'https://example.com/tire-logo.png',
  });
  assert.equal(business.ok, true, business.error);

  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: 'gv:panel_editor:select',
    values: ['business_listing'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  const draftId = env.db.prepare("SELECT draft_id FROM panel_editor_drafts WHERE panel_key = 'business_listing'")
    .get().draft_id;
  const fieldsButton = flattenComponents(preview)
    .find((component) => component.data?.label === 'Fields & Buttons');
  assert.ok(fieldsButton);
  assert.match(fieldsButton.data.custom_id, new RegExp(business.business.business_id));

  let fieldsModal;
  await handlePanelEditorButton(managerInteraction(env, {
    customId: fieldsButton.data.custom_id,
    showModal: async (modal) => { fieldsModal = modal; return modal; },
  }), { db: env.db });
  assert.ok(fieldsModal);
  assert.ok(fieldsModal.toJSON().components.length <= 5);
  let response;
  await handlePanelEditorModal(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: fieldsModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      fields: 'Phone | 555-0100\nHours | Daily',
      actions: 'Apply | 📝 | primary | apply\nShop | 🛍️ | success | shop',
    })[key] },
    reply: async (payload) => { response = payload; return payload; },
  }), { db: env.db });
  assert.match(response.content, /Fields and buttons saved for \*\*Panel Editor Tire Shop\*\*/);
  assert.deepEqual(env.db.prepare(`
    SELECT label, value FROM business_custom_fields WHERE business_id = ? ORDER BY position
  `).all(business.business.business_id), [
    { label: 'Phone', value: '555-0100' },
    { label: 'Hours', value: 'Daily' },
  ]);
  assert.deepEqual(env.db.prepare(`
    SELECT label, action_type FROM business_panel_actions WHERE business_id = ? ORDER BY position
  `).all(business.business.business_id), [
    { label: 'Apply', action_type: 'apply' },
    { label: 'Shop', action_type: 'shop' },
  ]);

  let staleResponse;
  await handlePanelEditorButton(managerInteraction(env, {
    customId: fieldsButton.data.custom_id,
    reply: async (payload) => { staleResponse = payload; return payload; },
  }), { db: env.db });
  assert.match(staleResponse.content, /not the latest version/i);
  assert.ok(env.db.prepare('SELECT 1 FROM panel_editor_drafts WHERE draft_id = ?').get(draftId));
});

test('Business Open Announcement is editable separately and saves its announcement channel', async (t) => {
  const env = setup(t);
  let preview;
  await handlePanelEditorSelect(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: 'gv:panel_editor:select',
    values: ['business_open'],
    update: async () => {},
    followUp: async (payload) => { preview = payload; return payload; },
  }), { db: env.db });
  assert.match(JSON.stringify(preview.components), /business_session_name/);
  assert.match(JSON.stringify(preview.components), /TIRE\+LOGO/);

  const openChannelId = '1666064708795306162';
  const channel = {
    id: openChannelId,
    guildId: config.SERVER_ID,
    type: ChannelType.GuildText,
    isTextBased: () => true,
  };
  env.client.channels.fetch = async (id) => id === openChannelId ? channel : null;
  const draftId = env.db.prepare("SELECT draft_id FROM panel_editor_drafts WHERE panel_key = 'business_open'")
    .get().draft_id;
  let ratingStylePreview;
  await handlePanelEditorSelect(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: `gv:panel_editor:layout:${draftId}`,
    values: ['business_rating_dropdown'],
    deferUpdate: async function deferUpdate() { this.deferred = true; },
    editReply: async (payload) => { ratingStylePreview = payload; return payload; },
  }), { db: env.db });
  assert.equal(getConfigValue(env.db, 'BUSINESS_RATING_STYLE'), 'dropdown');
  assert.match(JSON.stringify(ratingStylePreview.components), /Business ratings saved as dropdown/);

  let channelPreview;
  await handlePanelEditorChannelSelect(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: `gv:panel_editor:channel:${draftId}`,
    values: [openChannelId],
    deferUpdate: async () => {},
    editReply: async (payload) => { channelPreview = payload; return payload; },
  }), { db: env.db });
  const saveButton = flattenComponents(channelPreview)
    .find((component) => component.data?.custom_id === `gv:panel_editor:save:${draftId}`);
  let saved;
  await handlePanelEditorButton(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: saveButton.data.custom_id,
    deferUpdate: async () => {},
    editReply: async (payload) => { saved = payload; return payload; },
  }), { db: env.db });
  assert.equal(getConfigValue(env.db, 'BUSINESS_OPEN_ALERT_CHANNEL_ID'), openChannelId);
  assert.match(saved.content, /Business Open Announcement customization saved/);
  assert.deepEqual(saved.components, []);
});

test('Business Open Editor shows a retry message if its private panel cannot be delivered', async (t) => {
  const env = setup(t);
  const edits = [];
  await handlePanelEditorSelect(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: 'gv:panel_editor:select',
    values: ['business_open'],
    update: async () => {},
    editReply: async (payload) => { edits.push(payload); return payload; },
    followUp: async () => { throw new Error('Discord rejected the preview'); },
  }), { db: env.db });
  assert.match(edits.at(-1).content, /Could not open the Business Open Announcement editor/i);
  assert.deepEqual(edits.at(-1).components, []);
});

test('older Panel Editor drafts cannot overwrite a newer saved version', async (t) => {
  const env = setup(t);
  const previews = [];
  for (let index = 0; index < 2; index += 1) {
    await handlePanelEditorSelect(managerInteraction(env, {
      guildId: config.SERVER_ID,
      customId: 'gv:panel_editor:select',
      values: ['business_listing'],
      update: async () => {},
      followUp: async (payload) => { previews.push(payload); return payload; },
    }), { db: env.db });
  }
  const drafts = env.db.prepare(`
    SELECT draft_id, data_json FROM panel_editor_drafts
    WHERE panel_key = 'business_listing' ORDER BY created_at, rowid
  `).all();
  assert.equal(drafts.length, 2);
  const firstData = JSON.parse(drafts[0].data_json);
  const secondData = JSON.parse(drafts[1].data_json);
  firstData.title = 'Latest Listing Template';
  secondData.title = 'Old Listing Template';
  env.db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ?')
    .run(JSON.stringify(firstData), drafts[0].draft_id);
  env.db.prepare('UPDATE panel_editor_drafts SET data_json = ? WHERE draft_id = ?')
    .run(JSON.stringify(secondData), drafts[1].draft_id);

  await handlePanelEditorButton(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: `gv:panel_editor:save:${drafts[0].draft_id}`,
    deferUpdate: async () => {},
    editReply: async () => {},
  }), { db: env.db });
  let staleSave;
  await handlePanelEditorButton(managerInteraction(env, {
    guildId: config.SERVER_ID,
    customId: `gv:panel_editor:save:${drafts[1].draft_id}`,
    deferUpdate: async () => {},
    editReply: async (payload) => { staleSave = payload; return payload; },
  }), { db: env.db });
  assert.match(staleSave.content, /not the latest version.*reopen/i);
  assert.deepEqual(staleSave.components, []);
  assert.equal(getPanelEditorConfig(env.db, 'business_listing').title, 'Latest Listing Template');
});

test('panel editor previews and saves separate HEX/image/text settings while refreshing existing buttons', async (t) => {
  const env = setup(t);
  const opened = await handlePanelEditorCommand({ ...managerInteraction(env), commandName: 'panel-editor' }, { db: env.db });
  assert.equal(opened.components[0].components[0].data.custom_id, 'gv:panel_editor:select');
  const editorKeys = opened.components[0].components[0].options.map((option) => option.data.value);
  assert.ok(['economy_games', 'economy_game_result', 'economy_leaderboard', 'ticket_citation', 'police_dashboard', 'session_quick_start'].every((key) => editorKeys.includes(key)));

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
    customId: textPreview.components[0].components[4].data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const sectionsPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: sectionsModal.data.custom_id,
    fields: { getTextInputValue: () => '1|COMMUNITY SERVICES|Browse Greenville products|inline' },
  }), { db: env.db });
  assert.match(sectionsPreview.embeds[0].data.fields[0].name, /COMMUNITY SERVICES/);

  const colorModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: sectionsPreview.components[0].components[1].data.custom_id,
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
    customId: colorPreview.components[0].components[2].data.custom_id,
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
    customId: secondPreview.components[0].components[3].data.custom_id,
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
    customId: savedBottomPreview.components[0].components[2].data.custom_id,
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

test('Panel Editor acknowledges its command before checking management access', async (t) => {
  const env = setup(t);
  let acknowledged = false;
  const fetchMember = env.guild.members.fetch;
  env.guild.members.fetch = async (...args) => {
    assert.equal(acknowledged, true, 'the command should be acknowledged before fetching the member');
    return fetchMember(...args);
  };
  let opened;
  const result = await handlePanelEditorCommand({
    ...managerInteraction(env),
    commandName: 'panel-editor',
    deferReply: async function deferReply(options) {
      assert.deepEqual(options, { flags: MessageFlags.Ephemeral });
      this.deferred = true;
      acknowledged = true;
    },
    editReply: async (payload) => {
      opened = payload;
      return payload;
    },
  }, { db: env.db });

  assert.equal(result, opened);
  assert.equal(opened.components.length, 4);
  assert.ok(opened.components.every((row) => row.components.length === 1));
  assert.ok(opened.components.slice(0, 2).every((row) => row.components[0].options.length <= 25));
});

test('session and permanent panel text inputs preserve custom emoji markup and button emojis', async (t) => {
  const env = setup(t);
  const customEmoji = '<:gvfire:12345678901234567>';
  let preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });
  const contentButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':session_content:'));
  const contentModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: contentButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  preview = await handlePanelEditorModal(managerInteraction(env, {
    customId: contentModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      name: `Community ${customEmoji}`,
      description: `Join ${customEmoji}`,
      image: '',
      color: '#4388D1',
      footer: `Session ${customEmoji}`,
    }[key]) },
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(preview.embeds[0].data.title, /<:gvfire:12345678901234567>/);
  assert.match(preview.embeds[0].data.description, /<:gvfire:12345678901234567>/);
  assert.match(preview.embeds[0].data.footer.text, /<:gvfire:12345678901234567>/);

  preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const textButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':text:'));
  const textModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: textButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  preview = await handlePanelEditorModal(managerInteraction(env, {
    customId: textModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      title: `Economy ${customEmoji}`,
      description: `Wallet ${customEmoji}`,
      footer: `Footer ${customEmoji}`,
      author: `GV ${customEmoji}`,
      buttons: `Wallet|${customEmoji}`,
    }[key]) },
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(preview.embeds[0].data.title, /<:gvfire:12345678901234567>/);
  assert.match(preview.embeds[0].data.description, /<:gvfire:12345678901234567>/);
  assert.match(preview.embeds[0].data.footer.text, /<:gvfire:12345678901234567>/);
  assert.match(preview.embeds[0].data.author.name, /<:gvfire:12345678901234567>/);
  const saveButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':save:'));
  await handlePanelEditorButton(managerInteraction(env, {
    customId: saveButton.data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  const saved = getPanelEditorConfig(env.db, 'economy');
  assert.equal(saved.buttonLabels[0].emoji, customEmoji);
});

test('Panel Editor rejects unavailable custom button emojis before saving', async (t) => {
  const env = setup(t);
  env.guild.emojis = {
    fetch: async () => { throw new Error('Unknown Emoji'); },
  };
  let preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const textButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':text:'));
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: textButton.data.custom_id,
    showModal: async (payload) => payload,
  }), { db: env.db });
  let reply;
  await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    guild: env.guild,
    fields: { getTextInputValue: (key) => ({
      title: 'Economy',
      description: 'Wallet',
      footer: '',
      author: '',
      buttons: 'Wallet|<:missing:12345678901234567>',
    }[key]) },
    reply: async (payload) => { reply = payload; return payload; },
  }), { db: env.db });
  assert.match(reply.content, /custom emoji.*unavailable/i);
});

test('Panel Editor publishes and updates a persistent public Economy Leaderboard panel', async (t) => {
  const env = setup(t);
  setConfigValue(env.db, 'ECONOMY_LEADERBOARD_PANEL_CHANNEL_ID', channelId);
  const first = await refreshExistingPanel(env.client, env.db, 'economy_leaderboard', { headerImageUrl: '' });
  assert.equal(first.refreshed, true);
  assert.equal(env.sends.length, 1);
  assert.equal(env.sends[0].flags, MessageFlags.IsComponentsV2);
  assert.equal(JSON.parse(env.db.prepare("SELECT value FROM settings WHERE key = 'ECONOMY_LEADERBOARD_PANEL_MESSAGE_ID'").get().value), '1666064708795306160');

  const second = await refreshExistingPanel(env.client, env.db, 'economy_leaderboard', { headerImageUrl: '' });
  assert.equal(second.refreshed, true);
  assert.equal(env.edits.length, 1);
  assert.equal(env.edits[0].flags, MessageFlags.IsComponentsV2);
});

test('Panel Editor saves a reaction-gate button and refreshes the published panel', async (t) => {
  const env = setup(t);
  setConfigValue(env.db, 'ECONOMY_LEADERBOARD_PANEL_CHANNEL_ID', channelId);
  setConfigValue(env.db, 'ECONOMY_LEADERBOARD_PANEL_MESSAGE_ID', oldMessageId);
  const destinationPanelId = 'c'.repeat(32);
  const now = new Date().toISOString();
  env.db.prepare(`
    INSERT INTO custom_panels
      (panel_id, guild_id, name, title, description, color_hex, footer_text, created_by, created_at, updated_at)
    VALUES (?, ?, 'Rules Panel', 'Rules', 'Read carefully.', '#4388D1', '', ?, ?, ?)
  `).run(destinationPanelId, config.SERVER_ID, managerId, now, now);

  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy_leaderboard'],
    update: async (payload) => payload,
  }), { db: env.db });
  const gateButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':reaction_gate:'));
  assert.ok(gateButton);
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: gateButton.data.custom_id,
    showModal: async (payload) => payload,
  }), { db: env.db });
  const values = {
    'message-link': `https://discord.com/channels/${config.SERVER_ID}/${channelId}/${oldMessageId}`,
    reaction: '✅',
    'panel-id': destinationPanelId,
    'button-label': 'Read Rules',
    'button-emoji': '🔒',
  };
  const gateResponses = [];
  const saved = await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    guildId: config.SERVER_ID,
    deferred: true,
    fields: { getTextInputValue: (key) => values[key] },
    deferUpdate: async () => { throw new Error('Modal submit was already acknowledged'); },
    editReply: async (payload) => { gateResponses.push(payload.content); return payload; },
  }), { db: env.db });

  assert.match(gateResponses[0], /Updating the published panel/);
  assert.match(gateResponses[1], /published panel was updated/i);
  assert.match(saved.content, /saved.*published panel was updated/i);
  assert.equal(env.db.prepare('SELECT required_emoji FROM panel_reaction_gate_actions WHERE panel_key = ?')
    .get('economy_leaderboard').required_emoji, '✅');
  const gateComponent = env.edits[0].components[0].toJSON().components
    .flatMap((component) => component.type === 1 ? component.components : []);
  assert.ok(gateComponent.some((component) => component.custom_id === 'gv:reaction_gate:permanent:economy_leaderboard'));
});

test('Panel review ratings advance once per member and switch to a disabled success state at five votes', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const reviewControl = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':review:'));
  assert.ok(reviewControl);
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: reviewControl.data.custom_id,
    showModal: async (payload) => payload,
  }), { db: env.db });
  const values = {
    enabled: 'yes',
    'button-label': '',
    'button-emoji': '👍',
    'rating-emojis': '⭐|☆',
    'success-emoji': '🏆',
  };
  const acknowledgements = [];
  const modalInteraction = managerInteraction(env, {
    customId: modal.data.custom_id,
    guildId: config.SERVER_ID,
    deferred: true,
    fields: { getTextInputValue: (key) => values[key] },
    deferUpdate: async () => { throw new Error('Modal submit was already acknowledged'); },
    editReply: async (payload) => { acknowledgements.push(payload.content); return payload; },
  });
  const save = await handlePanelEditorModal(modalInteraction, { db: env.db });
  assert.match(save.content, /review rating settings saved/i);
  assert.match(acknowledgements[0], /Updating the published panel/);
  assert.match(acknowledgements[1], /published panel was updated/i);
  let latestPayload = env.edits[0];
  assert.match(JSON.stringify(latestPayload.components.map((component) => component.toJSON())),
    /Rating: ☆☆☆☆☆/);
  const allComponents = (components) => components.flatMap((component) => [
    component,
    ...allComponents(component.components ?? []),
  ]);
  const reviewButton = allComponents(latestPayload.components)
    .find((component) => component.data?.custom_id === 'gv:panel_review:vote:permanent:economy');
  assert.equal(reviewButton.data.label, undefined);
  assert.equal(reviewButton.data.emoji.name, '👍');

  const vote = async (userId) => handlePanelReviewButton({
    customId: 'gv:panel_review:vote:permanent:economy',
    guildId: config.SERVER_ID,
    user: { id: userId },
    client: env.client,
    message: {
      components: latestPayload.components,
      edit: async (payload) => { latestPayload = payload; return payload; },
    },
    deferReply: async function deferReply() { this.deferred = true; },
    editReply: async (payload) => payload,
    reply: async (payload) => payload,
  }, { db: env.db });
  const firstVote = await vote('reviewer-0');
  assert.match(firstVote.content, /⭐☆☆☆☆/);
  const duplicateVote = await vote('reviewer-0');
  assert.match(duplicateVote.content, /already rated/i);
  assert.equal(getReviewCount(env.db, config.SERVER_ID, 'permanent', 'economy'), 1);
  for (let index = 1; index < 5; index += 1) await vote(`reviewer-${index}`);

  assert.equal(getReviewCount(env.db, config.SERVER_ID, 'permanent', 'economy'), 5);
  assert.match(JSON.stringify(latestPayload.components.map((component) => component.toJSON())), /Rating: 🏆/);
  const ratingButton = allComponents(latestPayload.components)
    .find((component) => component.data?.custom_id === 'gv:panel_review:vote:permanent:economy');
  assert.equal(ratingButton.data.disabled, true);
  assert.equal(ratingButton.data.label, 'Rating Complete');
  const fullVote = await vote('reviewer-5');
  assert.match(fullVote.content, /maximum rating/i);
  assert.equal(getReviewCount(env.db, config.SERVER_ID, 'permanent', 'economy'), 5);

  env.reopen();
  assert.equal(getReviewCount(env.db, config.SERVER_ID, 'permanent', 'economy'), 5);
});

test('Panel Editor offers both rating designs and saves the framed meter selection', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const layoutMenu = preview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:'));
  const options = layoutMenu.toJSON().options.map((option) => option.label);
  assert.ok(options.includes('Rating design: Classic Stars'));
  assert.ok(options.includes('Rating design: Framed Meter'));

  await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutMenu.data.custom_id,
    values: ['review_style_bar'],
    deferUpdate: async () => {},
    editReply: async (payload) => payload,
  }), { db: env.db });
  assert.equal(env.db.prepare(`
    SELECT display_style FROM panel_review_settings WHERE guild_id = ? AND panel_key = 'economy'
  `).get(config.SERVER_ID).display_style, 'bar');
});

test('YouTube Panel Editor saves the LIVE rating style and exposes Video Report templates', async (t) => {
  const env = setup(t);
  const youtubePreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['social_update'],
    update: async (payload) => payload,
  }), { db: env.db });
  const layoutMenu = youtubePreview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:'));
  const styleOptions = layoutMenu.toJSON().options;
  assert.ok(styleOptions.some((option) => option.value === 'youtube_live_rating_green'));
  assert.ok(styleOptions.some((option) => option.value === 'youtube_live_rating_regular'));
  await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutMenu.data.custom_id,
    values: ['youtube_live_rating_regular'],
    deferUpdate: async () => {},
    editReply: async (payload) => payload,
  }), { db: env.db });
  assert.equal(getConfigValue(env.db, 'SOCIAL_YOUTUBE_LIVE_RATING_STYLE'), 'regular');

  assert.ok(panelDefinitions.video_report);
  env.db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, footer_text, updated_by, updated_at)
    VALUES ('video_report', '{{social_like_progress}}', 'test-manager', ?)
    ON CONFLICT(panel_key) DO UPDATE SET footer_text = '{{social_like_progress}}'
  `).run(new Date().toISOString());
  const reportPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['video_report'],
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(reportPreview.embeds[0].data.title, /VIDEO ACHIEVEMENT/);
  assert.match(reportPreview.embeds[0].data.description, /GV GR Creator \| Example new video/);
  assert.equal(reportPreview.embeds[0].data.footer, undefined);
  assert.doesNotMatch(JSON.stringify(reportPreview), /gv:panel_editor:social_like:/);
  assert.doesNotMatch(JSON.stringify(reportPreview), /\{\{social_like_(?:progress|count)\}\}/);
  const variables = reportPreview.embeds[0].data.fields
    .flatMap((field) => field.value);
  assert.match(variables.join('\n'), /\{\{subscriber_count\}\}/);

  const reportPayload = await renderPanelPayload(env.db, 'video_report', env.client);
  assert.equal(reportPayload.flags, MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(reportPayload), /Subscriber count: 7,890/);
  assert.match(JSON.stringify(reportPayload), /Like count: 456/);
  assert.doesNotMatch(JSON.stringify(reportPayload), /GV GR VIDEO SUPPORT|gv:social:like:/);
});

test('Panel Editor manages all Quick Start Session defaults and clears replaced values', async (t) => {
  const env = setup(t);
  const open = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(open.embeds[0].data.title, /Preview/);
  assert.ok(open.components[0].components.some((button) => button.data.custom_id.includes(':session_content:')));

  const contentModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: open.components[0].components.find((button) => button.data.custom_id.includes(':session_content:')).data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const contentPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: contentModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      name: 'Community Session',
      description: '',
      image: '',
      color: '#112233',
      footer: '',
    }[key]) },
    update: async (payload) => payload,
  }), { db: env.db });
  const operations = require('../src/commands/operations');
  let defaults = operations.getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.name, 'Community Session');
  assert.equal(defaults.description, '');
  assert.equal(defaults.imageUrl, null);
  assert.equal(defaults.color, 0x112233);
  assert.equal(defaults.footer, '');
  assert.match(contentPreview.embeds[0].data.title, /Community Session/);

  assert.ok(contentPreview.components.flatMap((row) => row.components)
    .some((button) => button.data.custom_id.includes(':session_reward:')));
  assert.ok(!contentPreview.components.flatMap((row) => row.components)
    .some((button) => button.data.custom_id.includes(':session_join:')));
  const rewardButton = contentPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':session_reward:'));
  const rewardModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: rewardButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const rewardPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: rewardModal.data.custom_id,
    fields: {
      getTextInputValue: (key) => key === 'reward' ? '75'
        : key === 'button-label' ? 'Get Reward' : '',
      getCheckboxGroup: () => [],
    },
    update: async (payload) => payload,
  }), { db: env.db });
  defaults = operations.getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.rewardAmount, 75);
  assert.equal(defaults.checkinButtonLabel, 'Get Reward');
  const sessionButtons = operations.makeSessionButtons(1, defaults).flatMap((row) => row.components);
  assert.equal(sessionButtons.filter((button) => button.data.custom_id === 'gv:session_checkin_reward:1').length, 1);
  assert.equal(sessionButtons.find((button) => button.data.custom_id === 'gv:session_checkin_reward:1').data.label, 'Get Reward');
  assert.ok(!sessionButtons.some((button) => button.data.custom_id === 'gv:session_join:1'));

  const linkButton = rewardPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':session_link:'));
  const linkModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: linkButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  await handlePanelEditorModal(managerInteraction(env, {
    customId: linkModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      url: 'https://example.com/game',
      label: 'Open Game',
      emoji: '<:gvfire:12345678901234567>',
    }[key]) },
    update: async (payload) => payload,
  }), { db: env.db });

  const updated = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });
  defaults = operations.getSessionQuickStartDefaults(env.db);
  const customEmojiLink = operations.makeSessionButtons(1, defaults)[0].components[0].toJSON();
  assert.equal(customEmojiLink.emoji.id, '12345678901234567');
  assert.equal(customEmojiLink.emoji.name, 'gvfire');
  const removeLinkModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: updated.components.flatMap((row) => row.components)
      .find((button) => button.data.custom_id.includes(':session_link:')).data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  await handlePanelEditorModal(managerInteraction(env, {
    customId: removeLinkModal.data.custom_id,
    fields: { getTextInputValue: (key) => ({ url: '', label: '', emoji: '' }[key]) },
    update: async (payload) => payload,
  }), { db: env.db });
  defaults = operations.getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.buttonUrl, null);
  assert.equal(defaults.buttonUrlLabel, '');
  assert.doesNotThrow(() => operations.makeSessionButtons(1, defaults)[0].toJSON());

  const actionsButton = updated.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':session_actions:'));
  const destinationPanelId = 'd'.repeat(32);
  const now = new Date().toISOString();
  env.db.prepare(`
    INSERT INTO custom_panels
      (panel_id, guild_id, name, title, description, color_hex, footer_text, created_by, created_at, updated_at)
    VALUES (?, ?, 'Rules Panel', 'Rules', 'Read carefully.', '#4388D1', '', ?, ?, ?)
  `).run(destinationPanelId, config.SERVER_ID, managerId, now, now);
  const reactionGateAction = `reaction_gate:https://discord.com/channels/${config.SERVER_ID}/${channelId}/${oldMessageId};✅;${destinationPanelId}`;
  const actionsModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: actionsButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const actionsPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: actionsModal.data.custom_id,
    guildId: config.SERVER_ID,
    fields: { getTextInputValue: () => `Private Reply|ℹ️|primary|reply:Session details are available here.\nSupport Ticket|🎫|success|support_ticket\nRead Rules||primary|${reactionGateAction}` },
    update: async (payload) => payload,
  }), { db: env.db });
  defaults = operations.getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.extraButtons.length, 3);
  assert.deepEqual(defaults.extraButtons.map((button) => button.action_value), [
    'reply:Session details are available here.',
    'support_ticket',
    reactionGateAction,
  ]);
  const sessionButtonIds = operations.makeSessionButtons(1, defaults).flatMap((row) => row.components)
    .map((button) => button.toJSON().custom_id)
    .filter(Boolean);
  assert.ok(sessionButtonIds.includes('gv:session_extra:1:action:0'));
  assert.ok(sessionButtonIds.includes('gv:session_extra:1:action:1'));

  const clearActionsButton = actionsPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':session_actions:'));
  const clearActionsModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: clearActionsButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  await handlePanelEditorModal(managerInteraction(env, {
    customId: clearActionsModal.data.custom_id,
    fields: { getTextInputValue: () => '' },
    update: async (payload) => payload,
  }), { db: env.db });
  assert.deepEqual(operations.getSessionQuickStartDefaults(env.db).extraButtons, []);
});

test('Quick Start preview moves check-in variables with their text instead of retaining footer copies', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });
  const contentButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':session_content:'));
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: contentButton.data.custom_id,
    showModal: async (value) => value,
  }), { db: env.db });
  const updated = await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      name: 'Community Session {{checkin_count}} {{active_staff_checkins}}',
      description: 'Last check-in: {{last_checkin}}',
      image: '',
      color: '#112233',
      footer: 'Published {{sent_at}}',
    }[key]) },
    update: async (payload) => payload,
  }), { db: env.db });

  assert.equal(updated.embeds[0].data.title, 'Preview • Community Session 12 0');
  assert.match(updated.embeds[0].data.description, /Last check-in: [A-Z][a-z]{2} \d{1,2}, \d{4}/);
  assert.match(updated.embeds[0].data.footer.text, /^Published <t:\d+:f>$/);
  assert.doesNotMatch(updated.embeds[0].data.footer.text, /Check-ins:|Last check-in:/);
  assert.match(updated.embeds[0].data.fields.find((field) => field.name === 'Template variables').value,
    /active_staff_checkins/);
});

test('Quick Start Panel Editor clears its optional title when the title field is blank', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });
  const contentButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':session_content:'));
  const modal = await handlePanelEditorButton(managerInteraction(env, {
    customId: contentButton.data.custom_id,
    showModal: async (value) => value,
  }), { db: env.db });
  assert.equal(modal.toJSON().components[0].components[0].required, false);

  const updated = await handlePanelEditorModal(managerInteraction(env, {
    customId: modal.data.custom_id,
    fields: { getTextInputValue: (key) => ({
      name: '',
      description: '',
      image: '',
      color: '#4388D1',
      footer: '',
    }[key]) },
    update: async (payload) => payload,
  }), { db: env.db });

  assert.equal(require('../src/commands/operations').getSessionQuickStartDefaults(env.db).name, '');
  assert.match(updated.embeds[0].data.title, /Preview • No title/);
  assert.match(updated.embeds[0].data.footer.text, /Check-ins: 12/);
  assert.doesNotMatch(updated.embeds[0].data.footer.text, /GV GR • RP Session/);
});

test('Quick Start editor saves image, dividers, and in-panel button placement', async (t) => {
  const env = setup(t);
  let preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });

  const imageButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:image:'));
  const imageModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: imageButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  preview = await handlePanelEditorModal(managerInteraction(env, {
    customId: imageModal.data.custom_id,
    fields: {
      getTextInputValue: (key) => key === 'image'
        ? 'https://example.com/session.png'
        : key === 'alt'
          ? 'Session banner'
          : '',
    },
    update: async (payload) => payload,
  }), { db: env.db });

  const positionButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:position:'));
  preview = await handlePanelEditorButton(managerInteraction(env, {
    customId: positionButton.data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  const layoutId = preview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:')).data.custom_id;
  preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutId,
    values: ['image_divider_on'],
    update: async (payload) => payload,
  }), { db: env.db });
  preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutId,
    values: ['button_divider_on'],
    update: async (payload) => payload,
  }), { db: env.db });
  const buttonPositionId = preview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:button_position:')).data.custom_id;
  preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: buttonPositionId,
    values: ['inside'],
    update: async (payload) => payload,
  }), { db: env.db });
  const saveButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'));
  await handlePanelEditorButton(managerInteraction(env, {
    customId: saveButton.data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });

  const defaults = require('../src/commands/operations').getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.imageUrl, 'https://example.com/session.png');
  assert.equal(defaults.headerImageAltText, 'Session banner');
  assert.equal(defaults.headerImagePosition, 'bottom');
  assert.equal(defaults.imageDividerEnabled, true);
  assert.equal(defaults.buttonDividerEnabled, true);
  assert.equal(defaults.buttonPosition, 'inside');

  const payload = applyPanelButtonPosition({
    embeds: [new EmbedBuilder().setTitle('Session').setImage(defaults.imageUrl)],
    components: require('../src/commands/operations').makeSessionButtons(1, defaults),
  }, defaults.buttonPosition, { ...defaults, headerImageUrl: defaults.imageUrl });
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  const container = payload.components[0].toJSON();
  const galleryIndex = container.components.findIndex((component) => component.type === 12);
  assert.equal(container.components[galleryIndex].items[0].description, 'Session banner');
  assert.equal(container.components[galleryIndex + 1].type, 14);
  const actionRowIndex = container.components.findIndex((component) => component.type === 1);
  assert.equal(container.components[actionRowIndex - 1].type, 14);
});

test('Quick Start editor exposes its guide, reaction-gated reward, and enableable rating', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });
  const controls = preview.components.flatMap((row) => row.components);
  const guideButton = controls.find((button) => button.data.custom_id.includes(':session_guide:'));
  const guide = await handlePanelEditorButton(managerInteraction(env, {
    customId: guideButton.data.custom_id,
  }), { db: env.db });
  assert.match(guide.embeds[0].data.title, /Quick Start Action Guide/);
  assert.match(guide.embeds[0].data.description, /same check-in button again/);

  const rewardButton = controls.find((button) => button.data.custom_id.includes(':session_reward:'));
  const rewardModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: rewardButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  assert.equal(rewardModal.toJSON().components.length, 5);
  const invalidReaction = await handlePanelEditorModal(managerInteraction(env, {
    customId: rewardModal.data.custom_id,
    guildId: config.SERVER_ID,
    fields: {
      getTextInputValue: (key) => ({
        reward: '50',
        'button-label': 'Check in',
        'reaction-message-link': 'https://example.com/not-a-discord-message',
        'reaction-emoji': '✅',
      }[key]),
      getCheckboxGroup: () => ['required'],
    },
  }), { db: env.db });
  assert.match(invalidReaction.content, /valid same-server Discord message link/);
  assert.equal(require('../src/commands/operations').getSessionQuickStartDefaults(env.db).requireReaction, false);

  const reactionLink = `https://discord.com/channels/${config.SERVER_ID}/1666064708795306158/1666064708795306159`;
  await handlePanelEditorModal(managerInteraction(env, {
    customId: rewardModal.data.custom_id,
    guildId: config.SERVER_ID,
    fields: {
      getTextInputValue: (key) => ({
        reward: '50',
        'button-label': 'Check in',
        'reaction-message-link': reactionLink,
        'reaction-emoji': '<a:rules:12345678901234567>',
      }[key]),
      getCheckboxGroup: () => ['required'],
    },
    update: async (payload) => payload,
  }), { db: env.db });
  const operations = require('../src/commands/operations');
  let defaults = operations.getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.requireReaction, true);
  assert.equal(defaults.reactionMessageLink, reactionLink);
  assert.equal(defaults.requiredReactionEmoji, '<a:rules:12345678901234567>');
  env.reopen();
  defaults = operations.getSessionQuickStartDefaults(env.db);
  assert.equal(defaults.requireReaction, true);
  assert.equal(defaults.requiredReactionEmoji, '<a:rules:12345678901234567>');

  let refreshedPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (payload) => payload,
  }), { db: env.db });
  const reactionOffModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: refreshedPreview.components.flatMap((row) => row.components)
      .find((button) => button.data.custom_id.includes(':session_reward:')).data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  refreshedPreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: reactionOffModal.data.custom_id,
    guildId: config.SERVER_ID,
    fields: {
      getTextInputValue: (key) => ({ reward: '50', 'button-label': 'Check in' }[key] ?? ''),
      getCheckboxGroup: () => [],
    },
    update: async (payload) => payload,
  }), { db: env.db });
  assert.equal(operations.getSessionQuickStartDefaults(env.db).requireReaction, false);

  const startedAt = new Date().toISOString();
  env.db.prepare(`
    INSERT INTO sessions (name, host_id, host_name, channel_id, message_id, started_at, panel_config_json)
    VALUES ('Quick Start', ?, ?, ?, ?, ?, ?)
  `).run(managerId, 'Manager', channelId, oldMessageId, startedAt, JSON.stringify({
    titleTemplate: 'Quick Start',
    descriptionTemplate: 'Join us.',
    footerTemplate: '',
    color: 0x4388D1,
    extraButtons: [],
    buttonPosition: 'outside',
  }));
  const ratingButton = refreshedPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':review:'));
  const ratingModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: ratingButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const ratingFields = (enabled) => ({
    getTextInputValue: (key) => ({
      enabled,
      'button-label': '',
      'button-emoji': '👍',
      'rating-emojis': '⭐|☆',
      'success-emoji': '🏆',
    }[key]),
  });
  const quickStartAcknowledgements = [];
  await handlePanelEditorModal(managerInteraction(env, {
    customId: ratingModal.data.custom_id,
    guildId: config.SERVER_ID,
    deferred: true,
    fields: ratingFields('yes'),
    deferUpdate: async () => { throw new Error('Modal submit was already acknowledged'); },
    editReply: async (payload) => { quickStartAcknowledgements.push(payload.content); return payload; },
  }), { db: env.db });
  assert.match(quickStartAcknowledgements[0], /Updating the published panel/);
  assert.match(quickStartAcknowledgements[1], /published panel was updated/i);
  const quickStartReviewButton = env.edits.at(-1).components.flatMap((row) => row.components ?? [])
    .find((button) => button.data.custom_id === 'gv:panel_review:vote:session:1');
  assert.ok(quickStartReviewButton);
  assert.equal(quickStartReviewButton.data.label, undefined);
  assert.equal(quickStartReviewButton.data.emoji.name, '👍');
  let quickStartReviewReply;
  await handlePanelReviewButton({
    customId: 'gv:panel_review:vote:session:1',
    guildId: config.SERVER_ID,
    user: { id: 'quick-start-rater' },
    message: { edit: async (updated) => { env.edits.push(updated); return updated; } },
    deferReply: async () => {},
    editReply: async (response) => { quickStartReviewReply = response; return response; },
  }, { db: env.db });
  assert.match(quickStartReviewReply.content, /⭐☆☆☆☆/);
  assert.match(env.edits.at(-1).embeds[0].data.footer.text, /Rating: ⭐☆☆☆☆ \(1\/5\)/);
  assert.doesNotMatch(env.edits.at(-1).embeds[0].data.description, /Rating:/);
  assert.equal(quickStartReviewButton.data.style, 1);
  const panelConfig = {
    titleTemplate: 'Quick Start',
    descriptionTemplate: 'Join us.',
    footerTemplate: 'Session details',
    color: 0x4388D1,
    extraButtons: [],
    buttonPosition: 'outside',
  };
  let payload = operations.quickStartSessionPayload(env.db, 1, panelConfig, 0, null, new Date().toISOString());
  assert.doesNotMatch(payload.embeds[0].data.description, /Rating:/);
  assert.match(payload.embeds[0].data.footer.text, /^Session details/);
  assert.match(payload.embeds[0].data.footer.text, /Rating: ⭐☆☆☆☆ \(1\/5\)/);
  assert.ok(payload.components.flatMap((row) => row.components ?? [])
    .some((button) => button.data.custom_id === 'gv:panel_review:vote:session:1'));

  const enabledPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['session_quick_start'],
    update: async (updated) => updated,
  }), { db: env.db });
  const disableButton = enabledPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.includes(':review:'));
  const disableModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: disableButton.data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  await handlePanelEditorModal(managerInteraction(env, {
    customId: disableModal.data.custom_id,
    guildId: config.SERVER_ID,
    fields: ratingFields('no'),
    deferUpdate: async () => {},
    editReply: async (updated) => updated,
  }), { db: env.db });
  payload = operations.quickStartSessionPayload(env.db, 1, panelConfig, 0, null, new Date().toISOString());
  assert.doesNotMatch(payload.embeds[0].data.description ?? '', /Rating:/);
  assert.match(payload.embeds[0].data.footer.text, /^Session details/);
  assert.doesNotMatch(payload.embeds[0].data.footer.text, /Rating:/);
  assert.ok(!payload.components.flatMap((row) => row.components ?? [])
    .some((button) => button.data.custom_id === 'gv:panel_review:vote:session:1'));
  assert.doesNotMatch(env.edits.at(-1).embeds[0].data.description ?? '', /Rating:/);
  assert.doesNotMatch(env.edits.at(-1).embeds[0].data.footer?.text ?? '', /Rating:/);
  assert.ok(!env.edits.at(-1).components.flatMap((row) => row.components ?? [])
    .some((button) => button.data.custom_id === 'gv:panel_review:vote:session:1'));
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

test('Panel Editor save and layout controls acknowledge before slow refreshes', async (t) => {
  const env = setup(t);
  let preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const layoutId = preview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:'))
    .data.custom_id;
  let layoutDeferred = false;
  let layoutReply;
  preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutId,
    values: ['button_divider_on'],
    deferUpdate: async () => { layoutDeferred = true; },
    editReply: async (payload) => { layoutReply = payload; return payload; },
  }), { db: env.db });
  assert.equal(layoutDeferred, true);
  assert.ok(layoutReply);

  const saveButton = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'));
  let saveDeferred = false;
  let saveReply;
  await handlePanelEditorButton(managerInteraction(env, {
    customId: saveButton.data.custom_id,
    deferUpdate: async () => { saveDeferred = true; },
    editReply: async (payload) => { saveReply = payload; return payload; },
  }), { db: env.db });
  assert.equal(saveDeferred, true);
  assert.match(saveReply.content, /customization saved/i);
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
  const imageButtonId = panelPreview.components[0].components[2].data.custom_id;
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

test('panel editor exposes editable arcade and game-result templates while citation facts remain separate', async (t) => {
  const env = setup(t);
  for (const key of ['economy_games', 'economy_game_result', 'economy_leaderboard', 'connect_four_challenge', 'connect_four_active', 'connect_four_completed', 'ticket_citation', 'testing_pass_result', 'testing_fail_result']) {
    assert.ok(panelDefinitions[key], `Missing panel editor template: ${key}`);
  }
  const activePreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['connect_four_active'],
    update: async (payload) => payload,
  }), { db: env.db });
  const variableList = activePreview.embeds[0].data.fields.find((field) => field.name === 'Supported template variables');
  assert.match(variableList.value, /\{\{current_turn\}\}/);
  assert.match(variableList.value, /\{\{member_name\}\}/);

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

  const passResult = renderPanelEmbed(env.db, 'testing_pass_result', {
    test_name: 'GV GR Driver License Knowledge Test',
    player: '<@player>',
    score: 8,
    total: 10,
    passing_score: 7,
    score_percent: 80,
    passing_percent: 70,
    result: 'passed',
  });
  assert.match(passResult.data.title, /GV GR Driver License Knowledge Test.*PASSED/);
  assert.match(passResult.data.description, /<@player>/);
  assert.match(passResult.data.description, /8\/10/);
  assert.match(passResult.data.description, /80%/);
  assert.match(passResult.data.description, /7\/10 \(70%\)/);

  const failResult = renderPanelEmbed(env.db, 'testing_fail_result', {
    test_name: 'GV GR Driver License Knowledge Test',
    player: '<@player>',
    score: 6,
    total: 10,
    passing_score: 7,
    score_percent: 60,
    passing_percent: 70,
    result: 'failed',
  });
  assert.match(failResult.data.title, /GV GR Driver License Knowledge Test.*NOT PASSED/);
  assert.match(failResult.data.description, /60%/);
  assert.match(failResult.data.description, /7\/10 \(70%\)/);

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
  const imageButton = updatedPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:image:'));
  const imageModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: imageButton.data.custom_id,
    showModal: async (value) => value,
  }), { db: env.db });
  const imagePreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: imageModal.data.custom_id,
    fields: { getTextInputValue: (key) => key === 'image' ? 'https://example.com/citation.png' : 'Public citation information image' },
  }), { db: env.db });
  const layoutId = imagePreview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:')).data.custom_id;
  const layoutPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutId,
    values: ['image_divider_on'],
    update: async (payload) => payload,
  }), { db: env.db });
  const finalPreview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutId,
    values: ['button_divider_on'],
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(layoutPreview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:')).data.placeholder, /Image divider on/);
  const saveButton = finalPreview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'));
  const saved = await handlePanelEditorButton(managerInteraction(env, {
    customId: saveButton.data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });
  assert.match(saved.content, /1\)/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /Please review this citation/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /Payment deadline/);
  assert.match(JSON.stringify(env.edits[0].components[0].toJSON()), /Speeding/);
  assert.equal(env.edits[0].flags, MessageFlags.IsComponentsV2);
  const citationComponents = env.edits[0].components[0].toJSON().components;
  const imageIndex = citationComponents.findIndex((component) => component.type === 12);
  assert.equal(citationComponents[imageIndex].items[0].description, 'Public citation information image');
  assert.equal(citationComponents[imageIndex + 1].type, 14);
  const buttonIndex = citationComponents.findIndex((component) => component.type === 1);
  assert.equal(citationComponents[buttonIndex - 1].type, 14);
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
    'gv:application:driver_license',
    'gv:vehicle:insurance',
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

test('Town Jobs editor changes text, image placement, and button layout', async (t) => {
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
    'text', 'image', 'position', 'save', 'cancel', 'reaction_gate', 'role_gate', 'review', 'button_position', 'layout', 'channel',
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
  assert.equal('embeds' in rendered, false);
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

test('permanent panel layout saves image alt text and dividers for embed and Components V2 panels', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select', values: ['driver_license'], update: async (payload) => payload,
  }), { db: env.db });
  const imageModal = await handlePanelEditorButton(managerInteraction(env, {
    customId: preview.components[0].components.find((button) => button.data.custom_id.startsWith('gv:panel_editor:image:')).data.custom_id,
    showModal: async (modal) => modal,
  }), { db: env.db });
  const imagePreview = await handlePanelEditorModal(managerInteraction(env, {
    customId: imageModal.data.custom_id,
    fields: { getTextInputValue: (key) => key === 'image' ? 'https://example.com/driver-test.png' : 'A road sign used in the driver test' },
  }), { db: env.db });
  const layoutId = imagePreview.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:')).data.custom_id;
  const imageDivider = await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutId, values: ['image_divider_on'], update: async (payload) => payload,
  }), { db: env.db });
  const buttonDivider = await handlePanelEditorSelect(managerInteraction(env, {
    customId: layoutId, values: ['button_divider_on'], update: async (payload) => payload,
  }), { db: env.db });
  assert.match(imageDivider.components.flatMap((row) => row.components)
    .find((component) => component.data.custom_id.startsWith('gv:panel_editor:layout:')).data.placeholder, /Image divider on/);
  await handlePanelEditorButton(managerInteraction(env, {
    customId: buttonDivider.components[1].components[0].data.custom_id,
    update: async (payload) => payload,
  }), { db: env.db });

  const saved = getPanelEditorConfig(env.db, 'driver_license');
  assert.equal(saved.headerImageAltText, 'A road sign used in the driver test');
  assert.equal(saved.imageDividerEnabled, true);
  assert.equal(saved.buttonDividerEnabled, true);
  const rendered = await renderPanelPayload(env.db, 'driver_license', env.client);
  assert.equal(rendered.flags, MessageFlags.IsComponentsV2);
  const container = rendered.components.find((component) => component.data?.type === 17);
  const items = container.toJSON().components;
  const imageIndex = items.findIndex((component) => component.type === 12);
  assert.equal(items[imageIndex].items[0].description, 'A road sign used in the driver test');
  assert.equal(items[imageIndex + 1].type, 14);
  assert.equal(items.at(-1).type, 14);
  assert.ok(rendered.components.slice(1).some((component) => component.data?.type === 1));

  const legacyPayload = applyPanelButtonPosition({
    embeds: [new EmbedBuilder().setTitle('Legacy panel').setDescription('Panel details.')],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('gv:test:open').setLabel('Open').setStyle(ButtonStyle.Primary),
    )],
  }, 'outside', {
    headerImageUrl: 'https://example.com/legacy.png',
    headerImageAltText: 'Legacy panel image',
    headerImagePosition: 'top',
    imageDividerEnabled: true,
    buttonDividerEnabled: true,
  });
  assert.equal(legacyPayload.flags, MessageFlags.IsComponentsV2);
  const legacyContainer = legacyPayload.components[0].toJSON();
  assert.equal(legacyContainer.components[0].items[0].description, 'Legacy panel image');
  assert.equal(legacyContainer.components[1].type, 14);
  assert.equal(legacyContainer.components.at(-1).type, 14);
  assert.equal(legacyPayload.components[1].components[0].data.custom_id, 'gv:test:open');
});

test('permanent panel image, divider, and layout settings publish and update every managed panel', async (t) => {
  const env = setup(t);
  env.guild.members.cache = { filter: () => ({ size: 0 }) };
  env.guild.members.fetch = async () => {};
  setConfigValue(env.db, 'TOWN_JOBS_ROLE_OPTIONS', [{
    id: 'a1b2c3d4', roleId: managerRoleId, label: 'Mechanic', description: 'Repair vehicles.',
    emoji: '', action: 'give', style: 'primary',
  }]);

  const targets = {
    staff: ['STAFF_ACTIVITY_CHANNEL_ID', 'panel_message'],
    police_dashboard: ['POLICE_DASHBOARD_PANEL_CHANNEL_ID', 'POLICE_DASHBOARD_PANEL_MESSAGE_ID'],
    economy: ['ECONOMY_PANEL_MESSAGE_CHANNEL_ID', 'ECONOMY_PANEL_MESSAGE_ID'],
    economy_daily: ['ECONOMY_DAILY_PANEL_MESSAGE_CHANNEL_ID', 'ECONOMY_DAILY_PANEL_MESSAGE_ID'],
    economy_leaderboard: ['ECONOMY_LEADERBOARD_PANEL_CHANNEL_ID', 'ECONOMY_LEADERBOARD_PANEL_MESSAGE_ID'],
    forms: ['FORMS_PANEL_CHANNEL_ID', 'FORMS_PANEL_MESSAGE_ID'],
    townjobs: ['TOWN_JOBS_PANEL_CHANNEL_ID', 'TOWN_JOBS_PANEL_MESSAGE_ID'],
    vehicle: ['VEHICLE_REGISTRATION_CHANNEL_ID', 'vehicle_panel_message_id'],
    atsv: ['ATSV_PANEL_CHANNEL_ID', 'ATSV_PANEL_MESSAGE_ID'],
    driver_license: ['DRIVER_LICENSE_PANEL_CHANNEL_ID', 'DRIVER_LICENSE_PANEL_MESSAGE_ID'],
  };
  const now = new Date().toISOString();
  for (const [panelKey, [channelConfig, messageConfig]] of Object.entries(targets)) {
    setConfigValue(env.db, channelConfig, channelId);
    setConfigValue(env.db, messageConfig, oldMessageId);
    const position = panelDefinitions[panelKey].buttonPosition ?? 'auto';
    env.db.prepare(`
      INSERT INTO panel_editor_configs (
        panel_key, header_image_url, header_image_alt_text, header_image_position,
        image_divider_enabled, button_divider_enabled, button_position, updated_by, updated_at
      ) VALUES (?, ?, ?, 'bottom', 1, 1, ?, ?, ?)
    `).run(
      panelKey,
      `https://example.com/${panelKey}.png`,
      `${panelKey} accessible image description`,
      position,
      managerId,
      now,
    );

    const data = getPanelEditorConfig(env.db, panelKey);
    const result = await refreshExistingPanel(env.client, env.db, panelKey, data);
    assert.equal(result.refreshed, true, `${panelKey} should update its saved message`);
    const payload = env.edits.at(-1);
    assert.equal(payload.flags, MessageFlags.IsComponentsV2, `${panelKey} should render as Components V2`);
    const container = payload.components.find((component) => component.data?.type === 17).toJSON();
    const imageIndex = container.components.findIndex((component) => component.type === 12);
    assert.notEqual(imageIndex, -1, `${panelKey} should include its configured image`);
    assert.equal(container.components[imageIndex].items[0].description, `${panelKey} accessible image description`);
    assert.equal(container.components[imageIndex + 1].type, 14, `${panelKey} should divide after the image`);
    const buttonIndex = container.components.findIndex((component) => component.type === 1);
    if (buttonIndex === -1) assert.equal(container.components.at(-1).type, 14);
    else assert.equal(container.components[buttonIndex - 1].type, 14);
  }
  assert.equal(env.edits.length, Object.keys(targets).length);

  setConfigValue(env.db, 'DRIVER_LICENSE_PANEL_MESSAGE_ID', null);
  const sendResult = await refreshExistingPanel(env.client, env.db, 'driver_license', getPanelEditorConfig(env.db, 'driver_license'));
  assert.equal(sendResult.refreshed, true);
  assert.equal(env.sends.length, 1, 'a missing saved message should publish a replacement');
});

test('Panel Editor channel selection acknowledges before authorization and updates the editor', async (t) => {
  const env = setup(t);
  const preview = await handlePanelEditorSelect(managerInteraction(env, {
    customId: 'gv:panel_editor:select',
    values: ['economy'],
    update: async (payload) => payload,
  }), { db: env.db });
  const draftId = preview.components.flatMap((row) => row.components)
    .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'))
    .data.custom_id.split(':').at(-1);
  let acknowledged = false;
  let editedReply;
  const interaction = managerInteraction(env, {
    customId: `gv:panel_editor:channel:${draftId}`,
    guildId: config.SERVER_ID,
    values: [channelId],
    deferUpdate: async () => { acknowledged = true; interaction.deferred = true; },
    editReply: async (payload) => { editedReply = payload; return payload; },
  });

  test('Vehicle panel channel selection and save publishes a new panel message', async (t) => {
    const env = setup(t);
    setConfigValue(env.db, 'VEHICLE_REGISTRATION_CHANNEL_ID', channelId);
    setConfigValue(env.db, 'vehicle_panel_message_id', null);
    const preview = await handlePanelEditorSelect(managerInteraction(env, {
      customId: 'gv:panel_editor:select',
      values: ['vehicle'],
      update: async (payload) => payload,
    }), { db: env.db });
    const draftId = preview.components.flatMap((row) => row.components)
      .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'))
      .data.custom_id.split(':').at(-1);
    const channelInteraction = managerInteraction(env, {
      customId: `gv:panel_editor:channel:${draftId}`,
      guildId: config.SERVER_ID,
      values: [channelId],
      deferUpdate: async () => { channelInteraction.deferred = true; },
      editReply: async (payload) => payload,
    });

    test('permanent panel role gates protect links and use the editable denied panel', async (t) => {
      const env = setup(t);
      const roleId = '1666064708795306158';
      const now = new Date().toISOString();
      env.db.prepare(`
        INSERT INTO panel_role_gate_actions
          (guild_id, panel_key, role_id, action_token, button_label, button_emoji, updated_by, updated_at)
        VALUES (?, 'economy', ?, 'link:https://example.com', 'Role Link', '🛡️', ?, ?)
      `).run(config.SERVER_ID, roleId, managerId, now);
      env.guild.memberCount = 1234;
      env.db.prepare(`
        INSERT INTO panel_editor_configs
          (panel_key, title, description, footer_text, author_text, color_hex,
           header_image_url, header_image_alt_text, header_image_position,
           image_divider_enabled, title_divider_enabled, button_divider_enabled,
           button_position, fields_json, fields_replace, button_labels_json,
           updated_by, updated_at)
        VALUES ('economy', '', 'Current members: {{member_count}}', '', '', '#1F7AE0',
          '', '', 'top', 0, 0, 0, 'inside', '[]', 0, '[]', ?, ?)
      `).run(managerId, now);

      const guild = {
        ...env.guild,
        id: config.SERVER_ID,
        name: 'GV GR',
        memberCount: 123,
        roles: { fetch: async () => ({ id: roleId, name: 'Central Role' }) },
      };
      let denied;
      await handlePermanentRoleGateButton({
        customId: 'gv:role_gate:permanent:economy',
        guildId: config.SERVER_ID,
        guild,
        client: { guilds: { cache: new Map([[config.SERVER_ID, guild]]) } },
        user: { id: 'member-id', username: 'Member' },
        member: { roles: { cache: new Map() } },
        reply: async (payload) => { denied = payload; return payload; },
      }, { db: env.db });
      assert.equal(denied.ephemeral, true);
      assert.match(JSON.stringify(denied.components), /Role Required/);

      let allowed;
      await handlePermanentRoleGateButton({
        customId: 'gv:role_gate:permanent:economy',
        guildId: config.SERVER_ID,
        guild,
        client: { guilds: { cache: new Map([[config.SERVER_ID, guild]]) } },
        user: { id: 'member-id', username: 'Member' },
        member: { roles: { cache: new Map([[roleId, {}]]) } },
        reply: async (payload) => { allowed = payload; return payload; },
      }, { db: env.db });
      assert.equal(allowed.components[0].components[0].data.style, 5);
      assert.equal(allowed.components[0].components[0].data.url, 'https://example.com');

      const economyPayload = await renderPanelPayload(env.db, 'economy', env.client);
      assert.match(JSON.stringify(economyPayload), /gv:role_gate:permanent:economy/);
      assert.match(JSON.stringify(economyPayload), /Current members: 1,234/);
    });

    test('Panel Editor saves a permanent role-gate action and exposes the denied panel', async (t) => {
      const env = setup(t);
      const preview = await handlePanelEditorSelect(managerInteraction(env, {
        customId: 'gv:panel_editor:select',
        values: ['economy'],
        update: async (payload) => payload,
      }), { db: env.db });
      const roleGateButton = preview.components.flatMap((row) => row.components)
        .find((button) => button.data.custom_id.includes(':role_gate:'));
      assert.ok(roleGateButton);
      const modal = await handlePanelEditorButton(managerInteraction(env, {
        customId: roleGateButton.data.custom_id,
        guildId: config.SERVER_ID,
        showModal: async (payload) => payload,
      }), { db: env.db });
      assert.equal(modal.data.custom_id.includes(':role_gate:'), true);

      const acknowledgements = [];
      await handlePanelEditorModal(managerInteraction(env, {
        customId: modal.data.custom_id,
        guildId: config.SERVER_ID,
        fields: { getTextInputValue: (key) => ({
          'role-id': '1666064708795306158',
          action: 'link:https://example.com',
          'button-label': 'Central Link',
          'button-emoji': '🛡️',
        }[key]) },
        editReply: async (payload) => { acknowledgements.push(payload.content); return payload; },
      }), { db: env.db });
      const saved = env.db.prepare(`
        SELECT role_id, action_token, button_label FROM panel_role_gate_actions
        WHERE guild_id = ? AND panel_key = 'economy'
      `).get(config.SERVER_ID);
      assert.equal(saved.role_id, '1666064708795306158');
      assert.equal(saved.action_token, 'link:https://example.com');
      assert.equal(saved.button_label, 'Central Link');
      assert.match(acknowledgements.at(-1), /role-gated action saved/);

      const deniedPreview = await handlePanelEditorSelect(managerInteraction(env, {
        customId: 'gv:panel_editor:select',
        values: ['role_gate_denied'],
        update: async (payload) => payload,
      }), { db: env.db });
      assert.match(deniedPreview.embeds[0].data.description, /Required Role/);
    });

    test('Social Update panel opens from the management action and renders dynamic preview variables', async (t) => {
      const env = setup(t);
      let opened;
      await openPanelEditorForPanel({
        user: { id: managerId },
        guild: env.guild,
        guildId: config.SERVER_ID,
        reply: async (payload) => { opened = payload; return payload; },
      }, { db: env.db }, 'social_update');
      assert.ok(opened);
      assert.match(JSON.stringify(opened), /Example new video/);
      assert.match(JSON.stringify(opened), /Social update variables/);
      assert.match(JSON.stringify(opened), /\{\{viewer_count\}\}.*example: 1,234/);
      assert.match(JSON.stringify(opened), /\{\{follower_count\}\}.*example: 7,890/);
      assert.match(JSON.stringify(opened), /\{\{published_at\}\}/);
      const payload = await renderPanelPayload(env.db, 'social_update', env.client);
      assert.match(JSON.stringify(payload), /GV GR Creator/);
      assert.match(JSON.stringify(payload), /Example new video/);
      assert.match(JSON.stringify(payload), /## Example new video/);
      assert.match(JSON.stringify(payload), /GV GR New Video · GV GR Creator/);
      assert.equal(payload.components[0].toJSON().accent_color, 0xFF0000);
      const likeButton = payload.components[0].components
        .flatMap((component) => component.components ?? [])
        .find((button) => button.data.custom_id?.startsWith('gv:social:like:'));
      assert.equal(likeButton.data.label, undefined);
      assert.equal(likeButton.data.emoji.name, '❤️');
      assert.match(JSON.stringify(payload), /"style":5/);
      assert.doesNotMatch(JSON.stringify(payload), /gv:social:open:youtube:/);
    });

    test('social Panel Editors share variable support and migrate old defaults without overwriting custom settings', (t) => {
      const env = setup(t);
      const panelDefaults = [
        ['social_update', '#FF0000'],
        ['social_update_tiktok', '#FF0000'],
        ['social_update_twitch', '#9146FF'],
      ];
      for (const [panelKey, expectedColor] of panelDefaults) {
        const defaults = getPanelEditorConfig(env.db, panelKey);
        assert.equal(defaults.title, '{{content_title}}');
        assert.equal(defaults.description, '{{social_status}} · {{channel_name}}');
        assert.equal(defaults.colorHex, expectedColor);
      }

      env.db.prepare(`
        INSERT INTO panel_editor_configs
          (panel_key, title, description, color_hex, updated_by, updated_at)
        VALUES ('social_update', '{{content_title}}',
          '{{author_name}} • {{content_type}}', '#4388D1', ?, ?)
      `).run(managerId, new Date().toISOString());
      assert.equal(getPanelEditorConfig(env.db, 'social_update').title, '{{content_title}}');
      assert.equal(getPanelEditorConfig(env.db, 'social_update').description,
        '{{social_status}} · {{channel_name}}');
      assert.equal(getPanelEditorConfig(env.db, 'social_update').colorHex, '#FF0000');

      env.db.prepare(`
        INSERT INTO panel_editor_configs
          (panel_key, title, description, color_hex, updated_by, updated_at)
        VALUES ('social_update_twitch', '{{content_title}}',
          '{{social_status}} · {{channel_name}}', '#FF0000', ?, ?)
      `).run(managerId, new Date().toISOString());
      assert.equal(getPanelEditorConfig(env.db, 'social_update_twitch').colorHex, '#9146FF');

      env.db.prepare(`
        UPDATE panel_editor_configs SET title = ?, color_hex = ?
        WHERE panel_key = 'social_update'
      `).run('Custom {{content_title}}', '#00FF00');
      assert.equal(getPanelEditorConfig(env.db, 'social_update').title, 'Custom {{content_title}}');
      assert.equal(getPanelEditorConfig(env.db, 'social_update').colorHex, '#00FF00');
    });

    test('YouTube and TikTok editors configure the shared like reward and separate replies', async (t) => {
      const env = setup(t);
      let opened;
      await openPanelEditorForPanel({
        user: { id: managerId },
        guild: env.guild,
        guildId: config.SERVER_ID,
        reply: async (payload) => { opened = payload; return payload; },
      }, { db: env.db }, 'social_update_tiktok');
      const likeButton = opened.components.flatMap((row) => row.components)
        .find((button) => button.data.custom_id.includes(':social_like:'));
      assert.ok(likeButton);
      const modal = await handlePanelEditorButton(managerInteraction(env, {
        customId: likeButton.data.custom_id,
        showModal: async (payload) => payload,
      }), { db: env.db });
      assert.match(modal.data.custom_id, /:social_like:/);
      const inputs = modal.components.map((row) => row.components[0]);
      assert.equal(inputs[0].data.custom_id, 'reward');
      assert.equal(inputs[0].data.value, '150');
      assert.equal(inputs[1].data.custom_id, 'button-emoji');
      assert.equal(inputs[1].data.value, '❤️');
      assert.equal(inputs[2].data.custom_id, 'button-label');
      assert.equal(inputs[2].data.required, false);
      assert.equal(inputs[3].data.custom_id, 'reply');
      await handlePanelEditorModal(managerInteraction(env, {
        customId: modal.data.custom_id,
        fields: {
          getTextInputValue: (key) => ({
            reward: '250',
            'button-emoji': '💚',
            'button-label': '',
            reply: 'Thanks for liking! Your $250 reward is ready.',
          }[key]),
        },
        update: async (payload) => payload,
      }), { db: env.db });
      assert.equal(getConfigValue(env.db, 'SOCIAL_LIKE_REWARD'), 250);
      assert.equal(getConfigValue(env.db, 'SOCIAL_TIKTOK_LIKE_REPLY'),
        'Thanks for liking! Your $250 reward is ready.');
      assert.equal(getConfigValue(env.db, 'SOCIAL_TIKTOK_LIKE_BUTTON_EMOJI'), '💚');
      assert.equal(getConfigValue(env.db, 'SOCIAL_TIKTOK_LIKE_BUTTON_LABEL'), '');

      let youtubeOpened;
      await openPanelEditorForPanel({
        user: { id: managerId },
        guild: env.guild,
        guildId: config.SERVER_ID,
        reply: async (payload) => { youtubeOpened = payload; return payload; },
      }, { db: env.db }, 'social_update');
      const youtubeLikeButton = youtubeOpened.components.flatMap((row) => row.components)
        .find((button) => button.data.custom_id.includes(':social_like:'));
      assert.ok(youtubeLikeButton);
      const youtubeModal = await handlePanelEditorButton(managerInteraction(env, {
        customId: youtubeLikeButton.data.custom_id,
        showModal: async (payload) => payload,
      }), { db: env.db });
      assert.match(youtubeModal.data.title, /YouTube Like Button & Reward/);
      assert.equal(youtubeModal.components[0].components[0].data.value, '250');
      await handlePanelEditorModal(managerInteraction(env, {
        customId: youtubeModal.data.custom_id,
        fields: {
          getTextInputValue: (key) => ({
            reward: '250',
            'button-emoji': '⭐',
            'button-label': 'Support',
            reply: 'Thanks for supporting GV GR on YouTube!',
          }[key]),
        },
        update: async (payload) => payload,
      }), { db: env.db });
      assert.equal(getConfigValue(env.db, 'SOCIAL_YOUTUBE_LIKE_REPLY'),
        'Thanks for supporting GV GR on YouTube!');
      assert.equal(getConfigValue(env.db, 'SOCIAL_YOUTUBE_LIKE_BUTTON_EMOJI'), '⭐');
      assert.equal(getConfigValue(env.db, 'SOCIAL_YOUTUBE_LIKE_BUTTON_LABEL'), 'Support');
    });

    test('Twitch has its own purple panel editor and like-reply setting', async (t) => {
      const env = setup(t);
      const preview = await renderPanelPayload(env.db, 'social_update_twitch', env.client);
      assert.equal(preview.flags, require('discord.js').MessageFlags.IsComponentsV2);
      assert.equal('embeds' in preview, false);
      assert.equal(preview.components[0].toJSON().accent_color, 0x9146FF);
      assert.match(JSON.stringify(preview), /"url":"https:\/\/www\.twitch\.tv\/gvgr"/);
      assert.match(JSON.stringify(preview), /is now live on Twitch/);
      assert.match(JSON.stringify(preview), /Greenville/);
      assert.match(JSON.stringify(preview), /GV GR Support/);

      let opened;
      await openPanelEditorForPanel({
        user: { id: managerId },
        guild: env.guild,
        guildId: config.SERVER_ID,
        reply: async (payload) => { opened = payload; return payload; },
      }, { db: env.db }, 'social_update_twitch');
      assert.match(JSON.stringify(opened), /Social update variables/);
      assert.match(JSON.stringify(opened), /\{\{game_name\}\}.*Greenville/);
      assert.match(JSON.stringify(opened), /\{\{content_url\}\}.*https:\/\/www\.twitch\.tv\/gvgr/);
      const likeButton = opened.components.flatMap((row) => row.components)
        .find((button) => button.data.custom_id.includes(':social_like:'));
      assert.ok(likeButton);
      const modal = await handlePanelEditorButton(managerInteraction(env, {
        customId: likeButton.data.custom_id,
        showModal: async (payload) => payload,
      }), { db: env.db });
      assert.match(modal.data.title, /Twitch Like Button & Reward/);
      await handlePanelEditorModal(managerInteraction(env, {
        customId: modal.data.custom_id,
        fields: {
          getTextInputValue: (key) => ({
            reward: '200',
            'button-emoji': '🟣',
            'button-label': 'Send Love',
            reply: 'Thanks for sending GV GR some love!',
          }[key]),
        },
        update: async (payload) => payload,
      }), { db: env.db });
      assert.equal(getConfigValue(env.db, 'SOCIAL_TWITCH_LIKE_REPLY'),
        'Thanks for sending GV GR some love!');
      assert.equal(getConfigValue(env.db, 'SOCIAL_TWITCH_LIKE_BUTTON_EMOJI'), '🟣');
      assert.equal(getConfigValue(env.db, 'SOCIAL_TWITCH_LIKE_BUTTON_LABEL'), 'Send Love');
    });
    await handlePanelEditorChannelSelect(channelInteraction, { db: env.db });
    const saveButton = preview.components.flatMap((row) => row.components)
      .find((button) => button.data.custom_id.startsWith('gv:panel_editor:save:'));
    let saved;
    await handlePanelEditorButton(managerInteraction(env, {
      customId: saveButton.data.custom_id,
      update: async (payload) => { saved = payload; return payload; },
    }), { db: env.db });
    assert.equal(env.sends.length, 1);
    assert.match(saved.content, /Vehicle Registration Panel customization saved/);
    assert.equal(env.db.prepare("SELECT value FROM settings WHERE key = 'vehicle_panel_message_id'")
      .get().value, '"1666064708795306160"');
  });
  await handlePanelEditorChannelSelect(interaction, { db: env.db });
  assert.equal(acknowledged, true);
  assert.ok(editedReply);
  assert.ok(editedReply.components.some((row) => row.components
    .some((component) => component.data?.custom_id?.startsWith('gv:panel_editor:save:'))));
  const draft = env.db.prepare('SELECT data_json FROM panel_editor_drafts WHERE draft_id = ?')
    .get(draftId);
  assert.equal(JSON.parse(draft.data_json).publishChannelId, channelId);
});

test('premade panel publishing reports Discord send failures explicitly', async (t) => {
  const env = setup(t);
  const channel = {
    id: channelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    send: async () => { throw new Error('Discord rejected the premade panel payload'); },
    messages: {
      fetch: async () => ({
        author: { id: botId },
        edit: async () => { throw new Error('Discord rejected the premade panel payload'); },
      }),
    },
  };
  env.client.channels.fetch = async () => channel;
  const result = await refreshExistingPanel(env.client, env.db, 'economy', {
    headerImageUrl: '',
  });
  assert.equal(result.refreshed, false);
  assert.equal(result.reason, 'publish');
  assert.match(result.error, /Discord rejected the premade panel payload/);
});

test('giveaway panel editor updates render the saved image, alt text, and dividers', async (t) => {
  const env = setup(t);
  const now = new Date().toISOString();
  const giveawayId = 'c0ffee00-0000-4000-8000-000000000001';
  env.db.prepare(`
    INSERT INTO giveaways (
      giveaway_id, guild_id, channel_id, message_id, prize, winner_count, entry_limit,
      status, ends_at, winners_json, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'Example prize', 1, 0, 'active', ?, '[]', ?, ?, ?)
  `).run(giveawayId, config.SERVER_ID, channelId, oldMessageId,
    new Date(Date.now() + 60 * 60_000).toISOString(), managerId, now, now);
  env.db.prepare(`
    INSERT INTO panel_editor_configs (
      panel_key, header_image_url, header_image_alt_text, header_image_position,
      image_divider_enabled, title_divider_enabled, button_divider_enabled, button_position, updated_by, updated_at
    ) VALUES ('giveaway', 'https://example.com/giveaway.png', 'Giveaway prize image', 'bottom', 1, 1, 1, 'inside', ?, ?)
  `).run(managerId, now);

  const result = await refreshExistingPanel(env.client, env.db, 'giveaway', getPanelEditorConfig(env.db, 'giveaway'));
  assert.equal(result.refreshed, true);
  const payload = env.edits[0];
  assert.equal(payload.flags, MessageFlags.IsComponentsV2);
  const container = payload.components[0].toJSON();
  const imageIndex = container.components.findIndex((component) => component.type === 12);
  assert.equal(container.components[imageIndex].items[0].description, 'Giveaway prize image');
  assert.equal(container.components[imageIndex + 1].type, 14);
  const titleIndex = container.components.findIndex((component) => component.type === 10 && component.content.startsWith('## '));
  assert.equal(container.components[titleIndex + 1].type, 14);
  const buttonIndex = container.components.findIndex((component) => component.type === 1);
  assert.equal(container.components[buttonIndex - 1].type, 14);
});
