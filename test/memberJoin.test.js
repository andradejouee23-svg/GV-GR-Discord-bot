const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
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

test('welcome embed preserves the avatar while panel editor customizes buttons linked to configured channels', async (t) => {
  const db = makeTempDatabase(t);
  for (const [key, value] of [
    ['WELCOME_CHANNEL_ID', welcomeId],
    ['HOW_TO_JOIN_CHANNEL_ID', howToJoinId],
    ['SERVER_RULES_CHANNEL_ID', rulesId],
  ]) setConfigValue(db, key, value);
  db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, description, button_labels_json, updated_by, updated_at)
    VALUES ('welcome', ?, ?, 'manager-id', ?)
  `).run('Welcome <@{{player_id}}>! {{member}} • Members {{member_count}} • {{current_time}}', JSON.stringify([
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

  const customizedButtons = (await welcomeNewMember(member, db, client)).components[0].components;
  assert.deepEqual(customizedButtons.map((button) => button.data.label), ['Start Here', 'Community Rules']);
  assert.deepEqual(customizedButtons.map((button) => button.data.emoji.name), ['🚀', '🛡️']);
  assert.deepEqual(customizedButtons.map((button) => button.data.url), [
    `https://discord.com/channels/${guild.id}/${howToJoinId}`,
    `https://discord.com/channels/${guild.id}/${rulesId}`,
  ]);

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].allowedMentions, { users: [member.id] });
  assert.equal(sent[0].embeds[0].data.thumbnail.url, avatarUrl);
  assert.match(sent[0].embeds[0].data.description, /^Welcome <@player-id>! <@player-id> • Members 123 • <t:\d+:F>$/);
  assert.deepEqual(sent[0].components[0].components.map((button) => button.data.label), ['Start Here', 'Community Rules']);
});

test('welcome message sends with only the welcome channel configured', async (t) => {
  const db = makeTempDatabase(t);
  setConfigValue(db, 'WELCOME_CHANNEL_ID', welcomeId);
  setConfigValue(db, 'HOW_TO_JOIN_CHANNEL_ID', null);
  setConfigValue(db, 'SERVER_RULES_CHANNEL_ID', null);
  const guild = {
    id: config.SERVER_ID,
    name: 'Greenville Roleplay',
    memberCount: 124,
    members: { me: {} },
  };
  const member = {
    id: 'new-player',
    guild,
    displayName: 'New Player',
    user: { username: 'New Player', displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/new-player/avatar.png' },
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
  const result = await welcomeNewMember(member, db, client);
  assert.ok(result);
  assert.equal(sent.length, 1);
  assert.match(sent[0].embeds[0].data.description, /<@new-player>/);
  assert.equal(sent[0].components.length, 0);
});