const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { EmbedBuilder } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { handleButton } = require('../src/buttons');
const { createPanelComponents } = require('../src/commands/clock');
const { handlePanelReviewButton } = require('../src/commands/panelReviews');
const { applyPanelButtonPosition } = require('../src/utils/panelLayout');
const {
  getSessionQuickStartDefaults,
  handleOperationsCommand,
  handleSessionPanelModal,
  makeSessionButtons,
  normalizeSessionQuickStartName,
  sessionFooterText,
  sessionQuickStartTitle,
} = require('../src/commands/operations');
const { setConfigValue } = require('../src/utils/discord');

const sessionChannelId = '1666064708795306156';
const staffRoleId = '1556064708795306156';
const managerRoleId = '1556064708795306157';
const staffId = '1666064708795306157';
const managerId = '1666064708795306158';

function sessionButtons(payload) {
  return payload.components.flatMap((component) => {
    const data = component.toJSON?.() ?? component;
    const rows = data.type === 17 ? data.components.filter((child) => child.type === 1) : [data];
    return rows.flatMap((row) => row.components ?? []);
  });
}

function sessionPanelText(payload) {
  return (payload.components ?? []).flatMap((component) => {
    const data = component.toJSON?.() ?? component;
    return data.type === 17 ? data.components : [];
  }).filter((component) => component.type === 10).map((component) => component.content).join('\n');
}

function sessionPayloadText(payload) {
  const embeds = (payload.embeds ?? []).map((embed) => {
    const data = embed.toJSON?.() ?? embed.data ?? embed;
    return [data.title, data.description, data.footer?.text].filter(Boolean).join('\n');
  });
  return [...embeds, sessionPanelText(payload)].join('\n');
}

test('staff panel starts and ends a branded RP session announcement through buttons and a modal', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-session-panel-'));
  const db = createDatabase(path.join(directory, 'session.sqlite'));
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  setConfigValue(db, 'role_staff', [staffRoleId]);
  setConfigValue(db, 'role_management', [managerRoleId]);
  setConfigValue(db, 'SESSION_CHANNEL_ID', sessionChannelId);

  const memberFor = (id) => ({
    id,
    user: { username: id === staffId ? 'SessionHost' : 'Manager' },
    roles: { cache: new Map([[id === staffId ? staffRoleId : managerRoleId, {}]]) },
  });
  const memberCache = new Map([[staffId, memberFor(staffId)], [managerId, memberFor(managerId)]]);
  const sent = [];
  const edits = [];
  const channel = {
    id: sessionChannelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { id: `session-message-${sent.length}`, channelId: sessionChannelId };
    },
    messages: { fetch: async () => ({ author: { id: 'session-bot' }, edit: async (payload) => { edits.push(payload); return payload; } }) },
  };
  const guild = {
    id: config.SERVER_ID,
    ownerId: 'owner',
    iconURL: () => null,
    members: { fetch: async (id) => memberCache.get(id), me: {} },
  };
  const client = { user: { id: 'session-bot' }, channels: { fetch: async () => channel } };
  const panelButtons = createPanelComponents().flatMap((row) => row.components);
  assert.ok(panelButtons.some((button) => button.data.custom_id === 'mgmt:economy' && button.data.label === 'Economy'));
  assert.ok(panelButtons.some((button) => button.data.custom_id === 'gv:session_panel:quick-start' && button.data.label === 'Quick Start Session'));
  assert.ok(panelButtons.some((button) => button.data.custom_id === 'gv:session_panel:start' && button.data.label === 'Start RP Session'));
  assert.ok(panelButtons.some((button) => button.data.custom_id === 'gv:session_panel:end' && button.data.label === 'End Session'));

  let modal;
  await handleButton({
    customId: 'gv:session_panel:start',
    user: { id: staffId, username: 'SessionHost' },
    guild,
    client,
    showModal: async (value) => { modal = value; return value; },
    reply: async (payload) => payload,
  }, { db, client });
  assert.equal(modal.data.custom_id, `gv:session_panel_start:${staffId}`);

  let startedReply;
  await handleSessionPanelModal({
    customId: modal.data.custom_id,
    user: { id: staffId, username: 'SessionHost' },
    guild,
    client,
    fields: { getTextInputValue: (key) => key === 'name' ? 'Friday Cruise Night' : 'Meet at the dealership.' },
    reply: async (payload) => { startedReply = payload; return payload; },
  }, { db, client });
  assert.match(startedReply.content, /Session #1 started/);
  assert.match(sessionPanelText(sent[0]), /## Friday Cruise Night/);
  assert.match(sessionPanelText(sent[0]), /SESSION LIVE/);
  assert.ok(sessionButtons(sent[0]).some((button) => button.custom_id === 'gv:session_checkin_reward:1'));
  assert.ok(!sessionButtons(sent[0]).some((button) => button.custom_id === 'gv:session_join:1'));
  assert.equal(db.prepare("SELECT status FROM sessions WHERE id = 1").get().status, 'active');

  let duplicateReply;
  await handleButton({
    customId: 'gv:session_panel:start',
    user: { id: staffId, username: 'SessionHost' },
    guild,
    client,
    reply: async (payload) => { duplicateReply = payload; return payload; },
  }, { db, client });
  assert.match(duplicateReply.content, /already active/);

  let endedReply;
  await handleButton({
    customId: 'gv:session_panel:end',
    user: { id: managerId, username: 'Manager' },
    guild,
    client,
    reply: async (payload) => { endedReply = payload; return payload; },
  }, { db, client });
  assert.match(endedReply.content, /Session #1 ended/);
  assert.equal(db.prepare("SELECT status FROM sessions WHERE id = 1").get().status, 'completed');
  assert.match(sessionPanelText(edits[0]), /RP Session Ended/);
  assert.ok(!sessionButtons(edits[0]).length);
  assert.equal(sent.filter((payload) => payload.embeds?.[0]?.data.title === '🎙️ RP Session Ended').length, 0);
  const messageCountBeforeRepeat = sent.length;
  let repeatedEndReply;
  await handleButton({
    customId: 'gv:session_panel:end',
    user: { id: managerId, username: 'Manager' },
    guild,
    client,
    reply: async (payload) => { repeatedEndReply = payload; return payload; },
  }, { db, client });
  assert.match(repeatedEndReply.content, /no active RP session/i);
  assert.equal(sent.length, messageCountBeforeRepeat);
  assert.equal(edits.length, 1);

  setConfigValue(db, 'SESSION_QUICK_START_DESCRIPTION',
    'Admins on duty: {{active_staff_checkins}}\nHost: {{host}}');
  let quickReply;
  await handleButton({
    customId: 'gv:session_panel:quick-start',
    user: { id: staffId, username: 'SessionHost' },
    guild,
    client,
    reply: async (payload) => { quickReply = payload; return payload; },
  }, { db, client });
  assert.match(quickReply.content, /Session #2 started/);
  const quickSession = db.prepare('SELECT * FROM sessions WHERE id = 2').get();
  assert.equal(quickSession.name, 'Greenville RP Session');
  assert.equal(quickSession.status, 'active');
  assert.equal(quickSession.channel_id, sessionChannelId);
  assert.ok(quickSession.message_id);
  const quickAnnouncement = sent.find((payload) => sessionPanelText(payload).includes('Greenville RP Session'));
  assert.match(sessionPanelText(quickAnnouncement), /Admins on duty: 0/);
  assert.match(sessionPanelText(quickAnnouncement), new RegExp(`Host: <@${staffId}>`));
  assert.doesNotMatch(sessionPanelText(quickAnnouncement), /Started|Session\s+#/);
  assert.ok(sessionButtons(quickAnnouncement).some((button) => button.custom_id === 'gv:session_checkin_reward:2'));
  assert.ok(!sessionButtons(quickAnnouncement).some((button) => button.custom_id === 'gv:session_join:2'));

  const staffCenterInteraction = (customId) => ({
    customId,
    guildId: config.SERVER_ID,
    user: { id: managerId, username: 'Manager' },
    member: memberFor(managerId),
    guild,
    client,
    deferReply: async () => {},
    editReply: async (payload) => payload,
    reply: async (payload) => payload,
  });
  await handleButton(staffCenterInteraction('gv:center:checkin'), { db, client });
  assert.match(sessionPanelText(edits.at(-1)), /Admins on duty: 1/);
  await handleButton(staffCenterInteraction('gv:center:checkout'), { db, client });
  assert.match(sessionPanelText(edits.at(-1)), /Admins on duty: 0/);

  db.prepare(`
    INSERT INTO panel_review_settings (guild_id, panel_key, enabled, updated_by, updated_at)
    VALUES (?, 'session_quick_start', 1, ?, ?)
  `).run(config.SERVER_ID, managerId, new Date().toISOString());
  db.prepare('UPDATE sessions SET channel_id = NULL, message_id = NULL WHERE id = 2').run();
  await handleButton({
    customId: 'gv:session_panel:end',
    user: { id: managerId, username: 'Manager' },
    guild,
    client,
    reply: async (payload) => payload,
  }, { db, client });
  assert.equal(db.prepare('SELECT status FROM sessions WHERE id = 2').get().status, 'completed');
  const endedPanel = sent.findLast((payload) => sessionPayloadText(payload).includes('RP Session Ended'));
  assert.ok(endedPanel);
  assert.match(sessionPayloadText(endedPanel), /RP Session Ended/);
  assert.match(sessionPayloadText(endedPanel), /Rating: ☆☆☆☆☆ \(0\/5\)/);
  let refreshedPanel;
  const reviewMessage = {
    components: endedPanel.components,
    embeds: endedPanel.embeds,
    edit: async (payload) => { refreshedPanel = payload; return payload; },
  };
  await handlePanelReviewButton({
    customId: 'gv:panel_review:vote:session:2',
    guildId: config.SERVER_ID,
    user: { id: 'reviewer-id' },
    message: reviewMessage,
    deferReply: async () => {},
    editReply: async (payload) => payload,
  }, { db });
  const refreshedText = sessionPayloadText(refreshedPanel);
  assert.match(refreshedText, /RP Session Ended/);
  assert.match(refreshedText, /Rating: ⭐☆☆☆☆ \(1\/5\)/);
  assert.match(refreshedText, new RegExp(`Host:[^\\n]*<@${staffId}>`));
  assert.doesNotMatch(refreshedText, /SESSION LIVE/);
  await handlePanelReviewButton({
    customId: 'gv:panel_review:vote:session:2',
    guildId: config.SERVER_ID,
    user: { id: 'second-reviewer-id' },
    message: reviewMessage,
    deferReply: async () => {},
    editReply: async (payload) => payload,
  }, { db });
  const secondRefreshedText = sessionPayloadText(refreshedPanel);
  assert.match(secondRefreshedText, /Rating: ⭐⭐☆☆☆ \(2\/5\)/);
  assert.match(secondRefreshedText, new RegExp(`Host:[^\\n]*<@${staffId}>`));
});

test('Quick Start keeps its link and combines a one-time reward with check-in', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-session-reward-'));
  const db = createDatabase(path.join(directory, 'session.sqlite'));
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  setConfigValue(db, 'role_staff', [staffRoleId]);
  setConfigValue(db, 'role_management', [managerRoleId]);
  setConfigValue(db, 'SESSION_CHANNEL_ID', sessionChannelId);
  setConfigValue(db, 'SESSION_QUICK_START_BUTTON_URL', 'https://example.com/join');
  const animatedEmoji = '<a:gvfire:12345678901234567>';
  const requiredEmoji = '<a:rules:12345678901234568>';
  const rulesChannelId = '1666064708795306158';
  const rulesMessageId = '1666064708795306159';
  let playerReacted = false;
  setConfigValue(db, 'SESSION_QUICK_START_NAME', `**Cruise Night** ${animatedEmoji} • {{checkin_count}}`);
  setConfigValue(db, 'SESSION_QUICK_START_DESCRIPTION',
    'Meet at the **main dealership**. Last: {{last_checkin}}.');
  setConfigValue(db, 'SESSION_QUICK_START_FOOTER', 'Published: {{sent_at}}');
  setConfigValue(db, 'SESSION_QUICK_START_BUTTON_LABEL', 'Join the convoy');
  setConfigValue(db, 'SESSION_QUICK_START_CHECKIN_LABEL', 'Check in + money');
  setConfigValue(db, 'SESSION_QUICK_START_REWARD_AMOUNT', 50);
  setConfigValue(db, 'SESSION_QUICK_START_REQUIRE_REACTION', 1);
  setConfigValue(db, 'SESSION_QUICK_START_REACTION_MESSAGE_LINK',
    `https://discord.com/channels/${config.SERVER_ID}/${rulesChannelId}/${rulesMessageId}`);
  setConfigValue(db, 'SESSION_QUICK_START_REACTION_EMOJI', requiredEmoji);
  setConfigValue(db, 'SESSION_QUICK_START_EXTRA_BUTTONS', [{
    label: 'Read Rules',
    emoji: animatedEmoji,
    style: 'secondary',
    action_type: 'feature',
    action_value: 'wallet',
  }, {
    label: 'Review',
    emoji: '👍',
    style: 'success',
    action_type: 'feature',
    action_value: 'review',
  }]);

  const memberFor = (id, roleId) => ({
    id,
    user: { username: id === staffId ? 'Host' : 'Manager' },
    roles: { cache: new Map([[roleId, {}]]) },
  });
  const members = new Map([
    [staffId, memberFor(staffId, staffRoleId)],
    [managerId, memberFor(managerId, managerRoleId)],
  ]);
  let publishedMessage;
  const sent = [];
  const channel = {
    id: sessionChannelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      const message = {
        id: 'quick-start-message',
        channelId: sessionChannelId,
        author: { id: 'session-bot' },
        embeds: payload.embeds,
        components: payload.components,
        edit: async (updated) => {
          if (updated.embeds) message.embeds = updated.embeds;
          if (updated.components) message.components = updated.components;
          return message;
        },
      };
      if (payload.components) publishedMessage = message;
      return message;
    },
    messages: { fetch: async (id) => id === publishedMessage?.id ? publishedMessage : null },
  };
  const rulesChannel = {
    id: rulesChannelId,
    guildId: config.SERVER_ID,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    messages: {
      fetch: async (options) => {
        assert.deepEqual(options, { message: rulesMessageId, force: true });
        return {
          guildId: config.SERVER_ID,
          reactions: {
            cache: [{
              emoji: { id: '12345678901234568' },
              users: { fetch: async () => new Map(playerReacted ? [['player-id', {}]] : []) },
            }],
          },
        };
      },
    },
  };
  const guild = {
    id: config.SERVER_ID,
    ownerId: 'owner',
    iconURL: () => null,
    members: { fetch: async (id) => members.get(id) ?? null, me: {} },
  };
  const client = {
    user: { id: 'session-bot' },
    channels: { fetch: async (id) => id === rulesChannelId ? rulesChannel : channel },
  };

  let startReply;
  await handleButton({
    customId: 'gv:session_panel:quick-start',
    user: { id: staffId, username: 'Host' },
    guild,
    client,
    reply: async (payload) => { startReply = payload; return payload; },
  }, { db, client });

  assert.match(startReply.content, /Session #1 started/);
  assert.equal(sent.filter((payload) => payload.components).length, 1);
  const buttons = sessionButtons({ components: publishedMessage.components });
  assert.ok(!buttons.some((button) => button.custom_id === 'gv:session_join:1'));
  assert.match(sessionPanelText({ components: publishedMessage.components }), /## \*\*Cruise Night\*\* <a:gvfire:12345678901234567> • 0/);
  assert.match(sessionPanelText({ components: publishedMessage.components }), /Meet at the \*\*main dealership\*\*\. Last: Not yet\./);
  assert.match(sessionPanelText({ components: publishedMessage.components }), /Published: <t:\d+:f>/);
  assert.match(sessionPanelText({ components: publishedMessage.components }), /Rating: ☆☆☆☆☆/);
  assert.doesNotMatch(sessionPanelText({ components: publishedMessage.components }), /Check-ins:|Last check-in:/);
  assert.doesNotMatch(sessionPanelText({ components: publishedMessage.components }), /SESSION LIVE|Host|Started|Session\s+#/);
  assert.equal(buttons[0].style, 5);
  assert.equal(buttons[0].url, 'https://example.com/join');
  assert.equal(buttons[1].custom_id, 'gv:session_checkin_reward:1');
  assert.equal(buttons[1].label, 'Check in + money');
  assert.equal(buttons[2].label, 'Read Rules');
  assert.equal(buttons[2].emoji.id, '12345678901234567');
  assert.equal(buttons[3].label, 'Review');
  const savedPanelConfig = JSON.parse(db.prepare('SELECT panel_config_json FROM sessions WHERE id = 1').get().panel_config_json);
  assert.equal(savedPanelConfig.requireReaction, true);
  assert.equal(savedPanelConfig.requiredReactionEmoji, requiredEmoji);

  let gatedReply;
  await handleButton({
    customId: buttons[1].custom_id,
    user: { id: 'player-id', username: 'Player' },
    guild,
    guildId: config.SERVER_ID,
    client,
    channelId: sessionChannelId,
    message: publishedMessage,
    deferReply: async () => {},
    editReply: async (payload) => { gatedReply = payload; return payload; },
  }, { db, client });
  assert.equal(gatedReply.flags, require('discord.js').MessageFlags.IsComponentsV2);
  assert.match(gatedReply.components[0].toJSON().components[0].content, /React with <a:rules:/);
  assert.equal(db.prepare('SELECT checkin_count FROM sessions WHERE id = 1').get().checkin_count, 0);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get('player-id'), undefined);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM session_reward_claims WHERE session_id = 1").get().count, 0);

  let reviewReply;
  await handleButton({
    customId: buttons[3].custom_id,
    user: { id: 'session-reviewer', username: 'Reviewer' },
    channelId: sessionChannelId,
    message: publishedMessage,
    deferReply: async function deferReply() { this.deferred = true; },
    editReply: async (payload) => { reviewReply = payload; return payload; },
  }, { db, client });
  assert.match(reviewReply.content, /⭐☆☆☆☆/);
  assert.match(sessionPanelText({ components: publishedMessage.components }), /Rating: ⭐☆☆☆☆/);
  assert.equal(buttons[1].emoji.name, '💵');
  assert.equal(buttons[1].style, 3);
  assert.equal(db.prepare('SELECT reward_amount FROM sessions WHERE id = 1').get().reward_amount, 50);

  let firstClaim;
  playerReacted = true;
  await handleButton({
    customId: buttons[1].custom_id,
    user: { id: 'player-id', username: 'Player' },
    guild,
    guildId: config.SERVER_ID,
    client,
    channelId: sessionChannelId,
    message: publishedMessage,
    deferReply: async () => {},
    editReply: async (payload) => { firstClaim = payload; return payload; },
  }, { db, client });
  assert.match(firstClaim.content, /You are checked in!/);
  assert.match(firstClaim.content, /received \*\*\$50 Dollars\*\*/);
  assert.match(sessionPanelText({ components: publishedMessage.components }),
    /## \*\*Cruise Night\*\* <a:gvfire:12345678901234567> • 1/);
  assert.match(sessionPanelText({ components: publishedMessage.components }), /Last: [A-Z][a-z]{2} \d{1,2}, \d{4},/);
  assert.match(sessionPanelText({ components: publishedMessage.components }), /Published: <t:\d+:f>/);
  assert.doesNotMatch(sessionPanelText({ components: publishedMessage.components }), /Check-ins:|Last check-in:/);
  assert.doesNotMatch(sessionPanelText({ components: publishedMessage.components }), /Check-ins:|Last check-in:/);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get('player-id').wallet_balance, 50);
  assert.equal(db.prepare('SELECT lifetime_earnings FROM economy_accounts WHERE user_id = ?').get('player-id').lifetime_earnings, 50);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM economy_transactions WHERE user_id = ? AND type = 'session_join_reward'").get('player-id').count, 1);
  assert.equal(db.prepare('SELECT checkin_count FROM sessions WHERE id = 1').get().checkin_count, 1);

  let duplicateClaim;
  await handleButton({
    customId: buttons[1].custom_id,
    user: { id: 'player-id', username: 'Player' },
    guild,
    guildId: config.SERVER_ID,
    client,
    channelId: sessionChannelId,
    message: publishedMessage,
    deferReply: async () => {},
    editReply: async (payload) => { duplicateClaim = payload; return payload; },
  }, { db, client });
  assert.match(duplicateClaim.content, /already checked in/i);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get('player-id').wallet_balance, 50);

  let countReply;
  await handleOperationsCommand({
    commandName: 'session',
    user: { id: managerId, username: 'Manager' },
    guild,
    client,
    options: { getSubcommand: () => 'players', getInteger: () => 12 },
    reply: async (payload) => { countReply = payload; return payload; },
  }, { db, client });
  assert.match(countReply.content, /12 players in game/);
  assert.equal(db.prepare('SELECT display_player_count FROM sessions WHERE id = 1').get().display_player_count, 12);
  assert.match(sessionPanelText({ components: publishedMessage.components }), /Players in game\*\*\n12/);
  assert.equal(sessionButtons({ components: publishedMessage.components })[0].url, 'https://example.com/join');
});

test('management can edit Quick Start defaults and the saved image, style, and button persist after restart', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-session-defaults-'));
  const databasePath = path.join(directory, 'session.sqlite');
  let db = createDatabase(databasePath);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  setConfigValue(db, 'role_management', [managerRoleId]);
  const guild = {
    id: config.SERVER_ID,
    ownerId: 'owner',
    members: { fetch: async (id) => id === managerId ? { id, roles: { cache: new Map([[managerRoleId, {}]]) } } : null },
  };
  const values = {
    name: 'Friday Convoy',
    description: 'Meet at the main dealership at 7 PM.',
    'image-url': 'https://example.com/convoy.jpg',
    color: '#36A765',
    footer: 'GV GR • Friday Night',
    'button-label': 'Join the convoy',
    'button-emoji': '🚘',
    'button-url': 'https://example.com/greenville',
    'button-url-label': 'Open the game',
    'button-url-emoji': '🎮',
    'reward-amount': 50,
    'custom-actions': 'Check In|<:gvcheck:12345678901234567>|success|checkin',
  };
  let reply;
  await handleOperationsCommand({
    commandName: 'session',
    guild,
    user: { id: managerId },
    options: {
      getSubcommand: () => 'configure',
      getString: (key) => values[key] ?? null,
      getBoolean: () => false,
      getInteger: (key) => key === 'reward-amount' ? values['reward-amount'] : null,
    },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db });
  assert.match(reply.content, /Saved Quick Start Session defaults/);
  db.close();
  db = createDatabase(databasePath);
  const defaults = getSessionQuickStartDefaults(db);
  assert.equal(defaults.name, values.name);
  assert.equal(defaults.compactText, true);
  assert.equal(defaults.description, values.description);
  assert.equal(defaults.imageUrl, values['image-url']);
  assert.equal(defaults.color, 0x36a765);
  assert.equal(defaults.footer, values.footer);
  assert.equal(defaults.rewardAmount, 50);
  assert.equal(defaults.extraButtons[0].action_value, 'checkin');
  assert.equal(defaults.extraButtons[0].emoji, '<:gvcheck:12345678901234567>');
  let removeTitleReply;
  await handleOperationsCommand({
    commandName: 'session',
    guild,
    user: { id: managerId },
    options: {
      getSubcommand: () => 'configure',
      getString: () => null,
      getBoolean: (key) => key === 'remove-title',
      getInteger: () => null,
    },
    reply: async (payload) => { removeTitleReply = payload; return payload; },
  }, { db });
  assert.match(removeTitleReply.content, /name/);
  assert.equal(getSessionQuickStartDefaults(db).name, '');

  const quickStartButtons = makeSessionButtons(42, defaults)
    .flatMap((row) => row.components.map((button) => button.toJSON()));
  assert.ok(!quickStartButtons.some((button) => button.custom_id === 'gv:session_join:42'));
  const linkButton = quickStartButtons[0];
  assert.equal(linkButton.label, 'Open the game');
  assert.equal(linkButton.emoji.name, '🎮');
  assert.equal(linkButton.url, 'https://example.com/greenville');
  const rewardButton = quickStartButtons[1];
  assert.equal(rewardButton.label, 'Check in');
  assert.equal(rewardButton.emoji.name, '💵');
  assert.equal(rewardButton.custom_id, 'gv:session_checkin_reward:42');
  const rewardWithoutLink = makeSessionButtons(42, { ...defaults, buttonUrl: null })[0].components
    .map((button) => button.toJSON()).find((button) => button.custom_id === 'gv:session_checkin_reward:42');
  assert.ok(rewardWithoutLink);
  const checkinButton = quickStartButtons[2];
  assert.equal(checkinButton.custom_id, 'gv:session_extra:42:action:0');
  assert.equal(checkinButton.emoji.id, '12345678901234567');

  await handleOperationsCommand({
    commandName: 'session',
    guild,
    user: { id: managerId },
    options: {
      getSubcommand: () => 'configure',
      getString: () => null,
      getBoolean: () => false,
      getInteger: (key) => key === 'reward-amount' ? 0 : null,
    },
    reply: async (payload) => payload,
  }, { db });
  const disabledDefaults = getSessionQuickStartDefaults(db);
  assert.equal(disabledDefaults.rewardAmount, 0);
  const linkOnlyButtons = makeSessionButtons(42, disabledDefaults)
    .flatMap((row) => row.components.map((button) => button.toJSON()));
  assert.equal(linkOnlyButtons.length, 3);
  assert.equal(linkOnlyButtons[0].url, 'https://example.com/greenville');
  assert.equal(linkOnlyButtons[1].custom_id, 'gv:session_checkin_reward:42');
  assert.equal(linkOnlyButtons[2].custom_id, 'gv:session_extra:42:action:0');
});

test('Quick Start custom panel actions are routed and return private replies', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-session-actions-'));
  const db = createDatabase(path.join(directory, 'session.sqlite'));
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO sessions (id, name, host_id, host_name, started_at, status)
    VALUES (42, 'Action Test', ?, 'Host', ?, 'active')
  `).run(staffId, now);
  setConfigValue(db, 'SESSION_QUICK_START_EXTRA_BUTTONS', [{
    label: 'Details',
    emoji: 'ℹ️',
    style: 'primary',
    action_type: 'panel',
    action_value: 'reply:Session details are available here.',
  }]);
  let response;
  await handleButton({
    customId: 'gv:session_extra:42:action:0',
    guildId: config.SERVER_ID,
    channelId: sessionChannelId,
    user: { id: staffId },
    reply: async (payload) => { response = payload; return payload; },
  }, { db });
  assert.equal(response.content, 'Session details are available here.');
  assert.equal(response.ephemeral, true);
});

test('Quick Start check-in actions persist the counter and refresh the active session panel', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-session-checkin-'));
  const db = createDatabase(path.join(directory, 'session.sqlite'));
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  setConfigValue(db, 'SESSION_QUICK_START_EXTRA_BUTTONS', [{
    label: 'Check in',
    emoji: null,
    style: 'success',
    action_type: 'panel',
    action_value: 'checkin',
  }]);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO sessions (id, name, host_id, host_name, started_at, status, channel_id, message_id, reward_amount)
    VALUES (42, 'Check-in Test', ?, 'Host', ?, 'active', ?, ?, 10)
  `).run(staffId, now, sessionChannelId, 'session-message-42');

  const message = {
    id: 'session-message-42',
    channelId: sessionChannelId,
    embeds: [new EmbedBuilder().setTitle('Check-in Test').addFields({ name: 'Check-ins', value: '0', inline: true })],
    edit: async ({ embeds }) => { message.embeds = embeds; },
  };
  const interaction = {
    customId: 'gv:session_extra:42:action:0',
    guildId: config.SERVER_ID,
    channelId: sessionChannelId,
    user: { id: 'checkin-user' },
    message,
    deferReply: async () => {},
    editReply: async (payload) => payload,
  };

  const first = await handleButton(interaction, { db });
  assert.match(first.content, /You are checked in!.*1/);
  assert.equal(db.prepare('SELECT checkin_count FROM sessions WHERE id = 42').get().checkin_count, 1);
  assert.equal(message.embeds[0].data.fields.some((field) => field.name === 'Check-ins'), false);
  assert.match(message.embeds[0].data.footer.text, /Check-ins: 1/);
  assert.match(message.embeds[0].data.footer.text, /Last check-in:/);
  assert.match(message.embeds[0].data.footer.text, /Sent: <t:\d+:f>/);

  let rewardReply;
  await handleButton({
    ...interaction,
    customId: 'gv:session_checkin_reward:42',
    editReply: async (payload) => { rewardReply = payload; return payload; },
  }, { db });
  assert.match(rewardReply.content, /already checked in/i);
  assert.match(rewardReply.content, /received \*\*\$10 Dollars\*\*/);
  assert.equal(db.prepare('SELECT checkin_count FROM sessions WHERE id = 42').get().checkin_count, 1);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?').get('checkin-user').wallet_balance, 10);

  const second = await handleButton(interaction, { db });
  assert.match(second.content, /already checked in/i);
  assert.equal(db.prepare('SELECT checkin_count FROM sessions WHERE id = 42').get().checkin_count, 1);
  assert.match(message.embeds[0].data.footer.text, /Check-ins: 1/);
});

test('Quick Start titles remove legacy branding and allow an empty title', () => {
  assert.equal(normalizeSessionQuickStartName('🎙️ GV GR • 🎙️ GV GR • Friday Cruise'), 'Friday Cruise');
  assert.equal(sessionQuickStartTitle('🎙️ GV GR • Friday Cruise'), 'Friday Cruise');
  assert.equal(sessionQuickStartTitle(''), '');
  assert.match(sessionFooterText('', 1, '2026-01-15T17:05:00.000Z'), /Last check-in: Jan 15, 2026, 12:05 PM EST/);
});

test('session panels keep compact text around the image divider and use a short check-in button', () => {
  const embed = new EmbedBuilder()
    .setAuthor({ name: 'GV GR • GREENVILLE ROLEPLAY' })
    .setTitle('Friday Cruise')
    .setDescription('Meet at the dealership.')
    .setFooter({ text: 'Greenville Roleplay' });
  const payload = applyPanelButtonPosition({
    embeds: [embed],
    components: makeSessionButtons(7, { buttonUrl: null, rewardAmount: 50 }),
  }, 'inside', {
    headerImageUrl: 'https://example.com/session.png',
    headerImagePosition: 'top',
    imageDividerEnabled: true,
    buttonDividerEnabled: true,
    compactText: true,
  });
  const parts = payload.components[0].components.map((component) => component.toJSON());
  const text = parts.find((component) => component.type === 10).content;
  assert.match(text, /-# GV GR • GREENVILLE ROLEPLAY\n## Friday Cruise/);
  assert.doesNotMatch(text, /\n\n/);
  assert.equal(parts[0].type, 12);
  assert.equal(parts[1].type, 14);
  const checkin = parts.flatMap((component) => component.components ?? [])
    .find((button) => button.custom_id === 'gv:session_checkin_reward:7');
  assert.equal(checkin.label, 'Check in');
  assert.equal(checkin.emoji.name, '💵');
  assert.equal(checkin.style, 3);
});
