const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ChannelType } = require('discord.js');
const { createDatabase } = require('../src/database');
const { handleStaffCommand } = require('../src/commands/staff');
const { getConfigValue } = require('../src/utils/discord');

const channelId = '1666064708795306156';
const guildId = '1551269087492047058';

function openStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-staff-config-'));
  const db = createDatabase(path.join(directory, 'staff-config.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function channelConfigInteraction(values) {
  return {
    commandName: 'staffconfig',
    guildId,
    guild: { ownerId: 'manager-id' },
    user: { id: 'manager-id' },
    member: { id: 'manager-id', roles: { cache: new Map() } },
    options: {
      getSubcommand: () => 'channel',
      getString: (name) => values[name] ?? null,
      getBoolean: (name) => values[name] ?? null,
      getChannel: () => values.channel ?? { id: channelId, type: ChannelType.GuildText, guildId },
    },
    reply: async (payload) => payload,
  };
}

test('staffconfig channel updates welcome button destination, label, emoji, and enabled state', async (t) => {
  const db = openStore(t);
  const response = await handleStaffCommand(channelConfigInteraction({
    setting: 'SERVER_RULES_CHANNEL_ID',
    'button-label': 'Community Guidelines',
    'button-emoji': '🛡️',
    'button-enabled': false,
  }), { db });

  assert.match(response.content, /Community Guidelines/);
  assert.equal(getConfigValue(db, 'SERVER_RULES_CHANNEL_ID'), channelId);
  assert.equal(getConfigValue(db, 'WELCOME_RULES_BUTTON_LABEL'), 'Community Guidelines');
  assert.equal(getConfigValue(db, 'WELCOME_RULES_BUTTON_EMOJI'), '🛡️');
  assert.equal(getConfigValue(db, 'WELCOME_RULES_BUTTON_ENABLED'), false);
});

test('staffconfig supports a forum destination for business listings and rejects text channels', async (t) => {
  const db = openStore(t);
  const forumId = '1666064708795306157';
  const response = await handleStaffCommand(channelConfigInteraction({
    setting: 'BUSINESS_LISTING_FORUM_ID',
    channel: { id: forumId, type: ChannelType.GuildForum, guildId },
  }), { db });

  assert.match(response.content, /Business Listing Forum/);
  assert.equal(getConfigValue(db, 'BUSINESS_LISTING_FORUM_ID'), forumId);

  const rejected = await handleStaffCommand(channelConfigInteraction({
    setting: 'BUSINESS_LISTING_FORUM_ID',
    channel: { id: channelId, type: ChannelType.GuildText, guildId },
  }), { db });
  assert.match(rejected.content, /must be configured with a forum/i);
  assert.equal(getConfigValue(db, 'BUSINESS_LISTING_FORUM_ID'), forumId);
});

test('staffconfig forum option is registered with Discord forum channel support', () => {
  const { commands } = require('../src/commands/definitions');
  const staffConfig = commands.find((command) => command.name === 'staffconfig');
  const channelSubcommand = staffConfig.options.find((option) => option.name === 'channel');
  const setting = channelSubcommand.options.find((option) => option.name === 'setting');
  const channel = channelSubcommand.options.find((option) => option.name === 'channel');

  assert.ok(setting.choices.some((choice) => choice.value === 'BUSINESS_LISTING_FORUM_ID'));
  assert.ok(channel.channel_types.includes(ChannelType.GuildForum));
});
