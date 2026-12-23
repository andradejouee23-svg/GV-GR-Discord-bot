const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ChannelType } = require('discord.js');
const config = require('../config');
const { createDatabase } = require('../src/database');
const { handleButton } = require('../src/buttons');
const { setConfigValue } = require('../src/utils/discord');
const {
  getTownJobOptions,
  handleTownJobsCommand,
  handleTownJobsManagementButton,
  handleTownJobsManagementChannelSelect,
  handleTownJobsManagementModal,
  handleTownJobsManagementSelect,
  makeJobComponents,
  openTownJobsManagementDashboard,
  townJobsManagementPayload,
  townJobsPanelPayload,
} = require('../src/commands/townJobs');

const managerRoleId = '1556064708795306157';
const managerId = 'town-jobs-manager';
const panelChannelId = '1666064708795306156';
const jobRoleIds = [
  '1666064708795306157',
  '1666064708795306158',
  '1666064708795306159',
];

function createEnvironment(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-town-jobs-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('role_management', JSON.stringify([managerRoleId]));

  const manager = { id: managerId, roles: { cache: new Map([[managerRoleId, { id: managerRoleId, name: 'Admin' }]]) } };
  const roles = new Map(jobRoleIds.map((id, index) => [id, { id, name: `Job ${index + 1}`, position: index + 1, managed: false }]));
  const members = new Map();
  const guild = {
    id: config.SERVER_ID,
    ownerId: 'server-owner',
    roles: { fetch: async (id) => roles.get(id) ?? null },
    members: {
      me: { permissions: { has: () => true }, roles: { highest: { position: 100 } } },
      fetch: async (id) => {
        if (id === managerId) return manager;
        return members.get(id) ?? { id, roles: { cache: new Map() } };
      },
    },
  };
  const posts = [];
  const edits = [];
  let retiredPanels = 0;
  const channels = new Map();
  const channel = {
    id: panelChannelId,
    type: 0,
    guildId: guild.id,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => {
      posts.push(payload);
      return { id: '1776064708795306156' };
    },
    messages: { fetch: async () => ({
      author: { id: 'townjobs-bot' },
      edit: async (payload) => { edits.push(payload); return { id: '1776064708795306156' }; },
      delete: async () => { retiredPanels += 1; },
    }) },
  };
  channels.set(panelChannelId, channel);
  const client = { user: { id: 'townjobs-bot' }, channels: { fetch: async (id) => channels.get(id) ?? null } };
  return { db, guild, client, roles, members, posts, edits, channel, channels, get retiredPanels() { return retiredPanels; } };
}

function commandInteraction(env, subcommand, options = {}, userId = managerId) {
  const manager = userId === managerId;
  let lastReply;
  return {
    commandName: 'townjobs',
    guild: env.guild,
    client: env.client,
    user: { id: userId, username: manager ? 'Manager' : 'Player' },
    options: { getSubcommand: () => subcommand, ...options },
    reply: async (payload) => { lastReply = payload; return payload; },
    get lastReply() { return lastReply; },
  };
}

function managementInteraction(env, customId, overrides = {}) {
  return {
    customId,
    guild: env.guild,
    guildId: env.guild.id,
    client: env.client,
    user: { id: managerId },
    reply: async (payload) => payload,
    update: async (payload) => payload,
    showModal: async (modal) => modal,
    ...overrides,
  };
}

function jobOptions(values = {}) {
  return {
    getString: (name) => values[name] ?? null,
    getRole: () => values.role ?? null,
    getChannel: () => values.channel ?? null,
  };
}

function addMember(env, id) {
  const cache = new Map();
  const member = {
    id,
    roles: {
      cache,
      add: async (roleId) => cache.set(typeof roleId === 'string' ? roleId : roleId.id, env.roles.get(typeof roleId === 'string' ? roleId : roleId.id)),
      remove: async (roleId) => cache.delete(typeof roleId === 'string' ? roleId : roleId.id),
    },
  };
  env.members.set(id, member);
  return member;
}

test('management configures roles and updates one persistent panel message', async (t) => {
  const env = createEnvironment(t);
  const unauthorizedInteraction = commandInteraction(env, 'add', jobOptions({
    label: 'Police', role: env.roles.get(jobRoleIds[0]),
  }), 'regular-player');
  await handleTownJobsCommand(unauthorizedInteraction, { db: env.db });
  assert.match(unauthorizedInteraction.lastReply.content, /management roles only/i);

  const configure = await handleTownJobsCommand(commandInteraction(env, 'configure', jobOptions({
    title: 'Town Jobs',
    description: 'Choose a role below.',
    channel: env.channel,
  })), { db: env.db });
  assert.match(configure.content, /Updated Town Jobs panel settings/);

  const first = await handleTownJobsCommand(commandInteraction(env, 'add', jobOptions({
    label: 'State Police',
    role: env.roles.get(jobRoleIds[0]),
    description: 'Serve the community.',
    emoji: '🚓',
    action: 'toggle',
    style: 'primary',
  })), { db: env.db });
  assert.match(first.content, /Added/);
  const duplicate = await handleTownJobsCommand(commandInteraction(env, 'add', jobOptions({
    label: 'Duplicate Police',
    role: env.roles.get(jobRoleIds[0]),
  })), { db: env.db });
  assert.match(duplicate.content, /already assigned/);
  assert.equal(getTownJobOptions(env.db).length, 1);

  const firstPublish = await handleTownJobsCommand(commandInteraction(env, 'panel', {
    getChannel: () => null,
  }), { db: env.db });
  const secondPublish = await handleTownJobsCommand(commandInteraction(env, 'panel', {
    getChannel: () => null,
  }), { db: env.db });
  assert.match(firstPublish.content, /published/);
  assert.match(secondPublish.content, /updated/);
  assert.equal(env.posts.length, 1);
  assert.equal(env.edits.length, 1);
  assert.equal(env.posts[0].flags, 32768);
  assert.equal('embeds' in env.posts[0], false);
  const panel = env.posts[0].components[0].toJSON();
  assert.equal(panel.type, 17);
  assert.equal(panel.components[0].type, 12);
  assert.match(panel.components[0].items[0].media.url, /GV\+GR\+Town\+Jobs/);
  assert.ok(panel.components.some((component) => component.type === 14 && component.divider));
  const publicPanelText = panel.components.filter((component) => component.type === 10).map((component) => component.content).join('\n');
  assert.doesNotMatch(publicPanelText, /<@&/);
  for (const roleId of jobRoleIds) assert.equal(publicPanelText.includes(roleId), false);
  assert.match(publicPanelText, /Choose a role below/);
  assert.doesNotMatch(publicPanelText, /Available Town Jobs|State Police|Serve the community|Select the button below/);
  const roleButtons = panel.components.filter((component) => component.type === 1).flatMap((row) => row.components);
  assert.equal(roleButtons[0].custom_id, `gv:townjobs:role:${getTownJobOptions(env.db)[0].id}`);
  assert.equal(roleButtons[0].emoji.name, '🚓');
  assert.deepEqual(getTownJobOptions(env.db).map((job) => job.roleId), [jobRoleIds[0]]);

  const movedChannel = {
    ...env.channel,
    id: '1666064708795306159',
    send: async () => ({ id: '1776064708795306157' }),
    messages: { fetch: async () => { throw new Error('No panel in this channel'); } },
  };
  env.channels.set(movedChannel.id, movedChannel);
  const moved = await handleTownJobsCommand(commandInteraction(env, 'panel', {
    getChannel: () => movedChannel,
  }), { db: env.db });
  assert.match(moved.content, /published/);
  assert.equal(env.retiredPanels, 1);
});

test('Town Jobs panel payload keeps image, text, divider and role actions inside one V2 container', (t) => {
  const env = createEnvironment(t);
  setConfigValue(env.db, 'TOWN_JOBS_ROLE_OPTIONS', [{
    id: 'a1b2c3d4', roleId: jobRoleIds[0], label: 'Police', description: 'Serve the community.',
    emoji: '🚓', action: 'give', style: 'primary',
  }]);
  const payload = townJobsPanelPayload(env.db);
  const panel = payload.components[0].toJSON();
  assert.equal(payload.flags, 32768);
  assert.equal('embeds' in payload, false);
  assert.deepEqual(panel.components.map((component) => component.type), [12, 10, 14, 1]);
});

test('Town Jobs publishes to a forum and refreshes the same permanent forum post', async (t) => {
  const env = createEnvironment(t);
  const forumId = '1666064708795306162';
  const threadId = '1666064708795306163';
  let creates = 0;
  let edits = 0;
  const thread = {
    id: threadId,
    parentId: forumId,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async () => starterMessage },
  };
  const starterMessage = {
    id: '1776064708795306164',
    author: { id: env.client.user.id },
    edit: async () => { edits += 1; return starterMessage; },
  };
  const forum = {
    id: forumId,
    type: ChannelType.GuildForum,
    guildId: env.guild.id,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    threads: { create: async () => { creates += 1; return { ...thread, fetchStarterMessage: async () => starterMessage }; } },
  };
  env.channels.set(forumId, forum);
  env.channels.set(threadId, thread);

  const publish = () => handleTownJobsManagementChannelSelect(managementInteraction(env, 'mgmt:townjobs:channel', {
    values: [forumId],
  }), { db: env.db });
  await publish();
  assert.equal(JSON.parse(env.db.prepare("SELECT value FROM settings WHERE key = 'TOWN_JOBS_PANEL_CHANNEL_ID'").get().value), threadId);
  await publish();
  assert.equal(creates, 1);
  assert.equal(edits, 1);
});

test('Town Jobs panel renders the compact rating line and a configurable review button', (t) => {
  const env = createEnvironment(t);
  const now = new Date().toISOString();
  env.db.prepare(`
    INSERT INTO panel_review_settings
      (guild_id, panel_key, enabled, button_label, button_emoji, updated_at)
    VALUES (?, 'townjobs', 1, 'Rate careers', '<a:gvfire:12345678901234567>', ?)
  `).run(config.SERVER_ID, now);
  const payload = townJobsPanelPayload(env.db);
  const panel = payload.components[0].toJSON();
  assert.match(JSON.stringify(panel), /Rating: ☆☆☆☆☆/);
  const review = panel.components.flatMap((component) => component.components ?? [])
    .find((component) => component.custom_id === 'gv:panel_review:vote:permanent:townjobs');
  assert.ok(review);
  assert.equal(review.emoji.id, '12345678901234567');
});

test('management dashboard exposes per-job editing and audited salary controls', async (t) => {
  const env = createEnvironment(t);
  const job = {
    id: 'a1b2c3d4',
    roleId: jobRoleIds[0],
    label: 'State Police',
    description: 'Serve the community.',
    emoji: '🚓',
    action: 'toggle',
    style: 'primary',
  };
  env.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('TOWN_JOBS_ROLE_OPTIONS', JSON.stringify([job]));

  const dashboard = await openTownJobsManagementDashboard(managementInteraction(env, 'mgmt:townjobs'), { db: env.db });
  assert.ok(dashboard.components.flatMap((row) => row.components).some((component) => component.toJSON().custom_id === 'mgmt:townjobs:select'));
  const addModal = await handleTownJobsManagementButton(managementInteraction(env, 'mgmt:townjobs:add'), { db: env.db });
  assert.equal(addModal.toJSON().custom_id, 'mgmt:townjobs:modal:add');
  await handleTownJobsManagementModal(managementInteraction(env, 'mgmt:townjobs:modal:add', {
    fields: {
      getTextInputValue: (key) => ({
        role_id: jobRoleIds[1],
        label: 'Fire Service',
        description: 'Support the community.',
        emoji: '🚒',
        action: 'give',
      }[key]),
    },
  }), { db: env.db });
  assert.equal(getTownJobOptions(env.db).length, 2);

  const selected = await handleTownJobsManagementSelect(managementInteraction(env, 'mgmt:townjobs:select', {
    values: [job.id],
  }), { db: env.db });
  assert.ok(selected.components.flatMap((row) => row.components).some((component) => component.toJSON().custom_id === `mgmt:townjobs:salary:${job.id}`));
  assert.ok(selected.components.flatMap((row) => row.components).some((component) => component.toJSON().custom_id === `mgmt:townjobs:activity:${job.id}`));

  await handleTownJobsManagementButton(managementInteraction(env, `mgmt:townjobs:enabled:${job.id}`), { db: env.db });
  assert.equal(getTownJobOptions(env.db)[0].enabled, false);
  await handleTownJobsManagementButton(managementInteraction(env, `mgmt:townjobs:available:${job.id}`), { db: env.db });
  assert.equal(getTownJobOptions(env.db)[0].available, false);
  const disabledButton = makeJobComponents(getTownJobOptions(env.db))[0].components[0].toJSON();
  assert.equal(disabledButton.disabled, true);
  const cooldownModal = await handleTownJobsManagementButton(managementInteraction(env, `mgmt:townjobs:cooldown:${job.id}`), { db: env.db });
  assert.equal(cooldownModal.toJSON().custom_id, `mgmt:townjobs:modal:cooldown:${job.id}`);
  await handleTownJobsManagementModal(managementInteraction(env, `mgmt:townjobs:modal:cooldown:${job.id}`, {
    fields: { getTextInputValue: () => '45' },
  }), { db: env.db });
  assert.equal(getTownJobOptions(env.db)[0].cooldownMinutes, 45);
  const activityView = await handleTownJobsManagementButton(managementInteraction(env, `mgmt:townjobs:activity:${job.id}`), { db: env.db });
  assert.match(activityView.embeds[0].data.description, /No Work activity/);

  const editModal = await handleTownJobsManagementButton(managementInteraction(env, `mgmt:townjobs:edit:${job.id}`), { db: env.db });
  assert.equal(editModal.toJSON().custom_id, `mgmt:townjobs:modal:edit:${job.id}`);
  const edited = { label: 'Traffic Police', description: 'Keep roads safe.', emoji: '🚔', action: 'give', style: 'success' };
  await handleTownJobsManagementModal(managementInteraction(env, `mgmt:townjobs:modal:edit:${job.id}`, {
    fields: { getTextInputValue: (key) => edited[key] },
  }), { db: env.db });
  assert.equal(getTownJobOptions(env.db)[0].label, 'Traffic Police');
  assert.equal(getTownJobOptions(env.db)[0].cooldownMinutes, 45);
  assert.equal(getTownJobOptions(env.db)[0].enabled, false);
  assert.equal(getTownJobOptions(env.db)[0].available, false);

  const salaryModal = await handleTownJobsManagementButton(managementInteraction(env, `mgmt:townjobs:salary:${job.id}`), { db: env.db });
  assert.equal(salaryModal.toJSON().custom_id, `mgmt:townjobs:modal:salary:${job.id}`);
  await handleTownJobsManagementModal(managementInteraction(env, `mgmt:townjobs:modal:salary:${job.id}`, {
    fields: { getTextInputValue: () => '2500' },
  }), { db: env.db });
  assert.equal(env.db.prepare('SELECT salary, enabled FROM economy_job_salaries WHERE role_id = ?').get(job.roleId).salary, 2500);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS count FROM staff_audit_logs WHERE action = 'economy_salary_added'").get().count, 1);

  await handleTownJobsManagementButton(managementInteraction(env, `mgmt:townjobs:salary_toggle:${job.id}`), { db: env.db });
  assert.equal(env.db.prepare('SELECT enabled FROM economy_job_salaries WHERE role_id = ?').get(job.roleId).enabled, 0);

  const published = await handleTownJobsManagementChannelSelect(managementInteraction(env, 'mgmt:townjobs:channel', {
    values: [panelChannelId],
  }), { db: env.db });
  assert.match(published.content, /Town Jobs panel published/);
});

test('role buttons assign, toggle, remove, and respect configured role behavior', async (t) => {
  const env = createEnvironment(t);
  const job = { id: 'a1b2c3d4', roleId: jobRoleIds[0], label: 'State Police', description: '', emoji: '', action: 'toggle', style: 'success' };
  const removeJob = { id: 'd4c3b2a1', roleId: jobRoleIds[1], label: 'Leave Fire', description: '', emoji: '', action: 'remove', style: 'danger' };
  const giveJob = { id: '1234abcd', roleId: jobRoleIds[2], label: 'DOT', description: '', emoji: '', action: 'give', style: 'secondary' };
  env.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('TOWN_JOBS_ROLE_OPTIONS', JSON.stringify([job, removeJob, giveJob]));
  const member = addMember(env, 'town-jobs-player');
  let reply;
  const click = async (id) => handleButton({
    customId: `gv:townjobs:role:${id}`,
    guild: env.guild,
    user: { id: member.id },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db: env.db });

  await click(job.id);
  assert.equal(member.roles.cache.has(job.roleId), true);
  assert.match(reply.content, /Assigned/);
  await click(job.id);
  assert.equal(member.roles.cache.has(job.roleId), false);
  assert.match(reply.content, /Removed/);

  member.roles.cache.set(removeJob.roleId, env.roles.get(removeJob.roleId));
  await click(removeJob.id);
  assert.equal(member.roles.cache.has(removeJob.roleId), false);
  assert.match(reply.content, /Removed/);

  await click(giveJob.id);
  assert.equal(member.roles.cache.has(giveJob.roleId), true);
  await click(giveJob.id);
  assert.match(reply.content, /already have/);
  setConfigValue(env.db, 'TOWN_JOBS_ROLE_OPTIONS', [
    job,
    removeJob,
    { ...giveJob, available: false },
  ]);
  await click(giveJob.id);
  assert.match(reply.content, /currently unavailable/i);
  assert.equal(member.roles.cache.has(giveJob.roleId), true);
  assert.deepEqual(getTownJobOptions(env.db).map((option) => option.roleId), jobRoleIds);
});

test('job buttons reject unavailable settings and role hierarchy failures', async (t) => {
  const env = createEnvironment(t);
  const job = { id: 'a1b2c3d4', roleId: jobRoleIds[0], label: 'Police', description: '', emoji: '', action: 'give', style: 'primary' };
  env.guild.members.me.roles.highest.position = 1;
  const addReply = await handleTownJobsCommand(commandInteraction(env, 'add', jobOptions({
    label: job.label,
    role: env.roles.get(job.roleId),
  })), { db: env.db });
  assert.match(addReply.content, /move the bot's highest role above/i);
  assert.equal(getTownJobOptions(env.db).length, 0);

  env.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('TOWN_JOBS_ROLE_OPTIONS', JSON.stringify([job]));
  const member = addMember(env, 'town-jobs-player');
  let reply;
  await handleButton({
    customId: `gv:townjobs:role:${job.id}`,
    guild: env.guild,
    user: { id: member.id },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db: env.db });
  assert.match(reply.content, /move the bot's highest role above/i);
  assert.equal(member.roles.cache.has(job.roleId), false);

  env.guild.members.me.roles.highest.position = 100;
  env.guild.members.me.permissions.has = () => false;
  await handleButton({
    customId: `gv:townjobs:role:${job.id}`,
    guild: env.guild,
    user: { id: member.id },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db: env.db });
  assert.match(reply.content, /missing the Manage Roles permission/i);
  assert.equal(member.roles.cache.has(job.roleId), false);
});