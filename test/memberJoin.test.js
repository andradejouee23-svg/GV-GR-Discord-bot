const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { MessageFlags } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { setConfigValue } = require('../src/utils/discord');
const { buildWelcomeEmbed, welcomeNewMember } = require('../src/events/memberJoin');

const welcomeId = '1666064708795306156';
const howToJoinId = '1666064708795306157';
const rulesId = '1666064708795306158';

function makeTempDatabase(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-member-welcome-'));
  const db = createDatabase(path.join(directory, 'welcome.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

test('welcome panel preserves its avatar and staff settings control its buttons', async (t) => {
  const db = makeTempDatabase(t);
  for (const [key, value] of [
    ['WELCOME_CHANNEL_ID', welcomeId],
    ['HOW_TO_JOIN_CHANNEL_ID', howToJoinId],
    ['SERVER_RULES_CHANNEL_ID', rulesId],
    ['WELCOME_HOW_TO_JOIN_BUTTON_ENABLED', true],
    ['WELCOME_HOW_TO_JOIN_BUTTON_LABEL', 'Join Guide'],
    ['WELCOME_HOW_TO_JOIN_BUTTON_EMOJI', '🚀'],
    ['WELCOME_RULES_BUTTON_LABEL', 'Community Rules'],
    ['WELCOME_RULES_BUTTON_EMOJI', '🛡️'],
  ]) setConfigValue(db, key, value);
  db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, button_labels_json, header_image_url, header_image_position, updated_by, updated_at)
    VALUES ('welcome', ?, 'https://example.com/welcome.png', 'bottom', 'manager-id', ?)
  `).run(JSON.stringify([
    { label: 'Start Here', emoji: '🚀' },
    { label: 'Community Rules', emoji: '🛡️' },
  ]), new Date().toISOString());

  const avatarUrl = 'https://cdn.discordapp.com/avatars/player/avatar.png';
  const guild = {
    id: config.SERVER_ID,
    name: 'Greenville Roleplay',
    memberCount: 123,
    members: { me: {} },
    channels: {
      fetch: async (id) => ({ id, isTextBased: () => true }),
    },
    iconURL: () => 'https://cdn.discordapp.com/icons/server/server.png',
  };
  const member = {
    id: 'player-id',
    guild,
    user: { displayAvatarURL: () => avatarUrl },
  };
  const sent = [];
  const welcomeChannel = {
    id: welcomeId,
    guildId: guild.id,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => { sent.push(payload); return payload; },
  };
  const client = { channels: { fetch: async () => welcomeChannel } };

  const embed = buildWelcomeEmbed(member).toJSON();
  assert.equal(embed.title, 'WELCOME TO GV GR!');
  assert.match(embed.description, /<@player-id>/);
  assert.match(embed.description, /Greenville Roleplay/);
  assert.equal(embed.thumbnail.url, avatarUrl);
  assert.notEqual(embed.thumbnail.url, guild.iconURL());

  const customized = await welcomeNewMember(member, db, client);
  const customizedButtons = customized.components[0].components
    .flatMap((component) => component.components ?? [])
    .filter((button) => button.data?.style === 5);
  assert.deepEqual(customizedButtons.map((button) => button.data.label), ['Join Guide', 'Community Rules']);
  assert.deepEqual(customizedButtons.map((button) => button.data.emoji.name), ['🚀', '🛡️']);
  assert.deepEqual(customizedButtons.map((button) => button.data.url), [
    `https://discord.com/channels/${guild.id}/${howToJoinId}`,
    `https://discord.com/channels/${guild.id}/${rulesId}`,
  ]);

  assert.equal(sent.length, 1);
  assert.equal(customized.flags, MessageFlags.IsComponentsV2);
  assert.equal('embeds' in customized, false);
  assert.deepEqual(sent[0].allowedMentions, { users: [member.id] });
  const welcomePanel = sent[0].components[0].toJSON();
  assert.match(JSON.stringify(welcomePanel), new RegExp(avatarUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(welcomePanel.components.some((component) => component.type === 14 && component.divider));
  assert.ok(welcomePanel.components.findIndex((component) => component.type === 12)
    > welcomePanel.components.findIndex((component) => component.type === 9));
  assert.deepEqual(customizedButtons.map((button) => button.data.label), ['Join Guide', 'Community Rules']);

  db.prepare("UPDATE panel_editor_configs SET header_image_position = 'top' WHERE panel_key = 'welcome'").run();
  await welcomeNewMember(member, db, client);
  assert.equal(sent.length, 2);
  const topImagePanel = sent[1].components[0].toJSON();
  assert.equal(topImagePanel.components[0].type, 12);
  assert.equal(topImagePanel.components[1].type, 9);
});

test('welcome delivery works with only the welcome channel configured', async (t) => {
  const db = makeTempDatabase(t);
  for (const [key, value] of [
    ['WELCOME_CHANNEL_ID', welcomeId],
    ['HOW_TO_JOIN_CHANNEL_ID', howToJoinId],
    ['SERVER_RULES_CHANNEL_ID', rulesId],
  ]) setConfigValue(db, key, value);
  const guild = {
    id: config.SERVER_ID,
    name: 'Greenville Roleplay',
    memberCount: 123,
    members: { me: {} },
  };
  const member = {
    id: 'player-id',
    guild,
    user: { displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/player/avatar.png' },
  };
  const sent = [];
  const client = {
    channels: {
      fetch: async () => ({
        id: welcomeId,
        guildId: guild.id,
        isTextBased: () => true,
        permissionsFor: () => ({ has: () => true }),
        send: async (payload) => { sent.push(payload); return payload; },
      }),
    },
  };
  const result = await welcomeNewMember(member, db, client);
  assert.ok(result);
  assert.equal(result.flags, MessageFlags.IsComponentsV2);
  assert.equal(result.components.length, 1);
  const welcomeButtons = result.components[0].components
    .flatMap((component) => component.components ?? [])
    .filter((button) => button.data?.style === 5);
  assert.equal(welcomeButtons.length, 1);
  assert.equal(welcomeButtons[0].data.label, 'Server Rules');
  assert.equal(welcomeButtons[0].data.url, `https://discord.com/channels/${guild.id}/${rulesId}`);
  assert.equal(sent.length, 1);
});