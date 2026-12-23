const assert = require('node:assert/strict');
const test = require('node:test');
const { commands } = require('../src/commands/definitions');

test('slash commands serialize within Discord limits and economy games remain directly accessible', () => {
  const economy = commands.find((command) => command.name === 'economy');
  const games = commands.find((command) => command.name === 'game');
  const forms = commands.find((command) => command.name === 'forms');
  const memberCount = commands.find((command) => command.name === 'member-count');
  const business = commands.find((command) => command.name === 'business');

  assert.ok(economy);
  assert.ok(economy.options.length <= 25);
  assert.deepEqual(games.options.map((option) => option.name), [
    'blackjack', 'coinflip', 'roulette', 'chicken', 'dice', 'scratch', 'slots', 'mines', 'lucky-draw',
  ]);
  assert.ok(forms.options.some((option) => option.name === 'builder'));
  assert.ok(memberCount);
  assert.deepEqual(business.options.map((option) => option.name), ['panel', 'publish']);
});

test('management-only top-level commands are registered after player-facing commands', () => {
  const managementNames = [
    'staff-panel', 'clear-bot-messages', 'management-dashboard', 'panel-editor',
    'forms', 'owner-dashboard', 'staffwarn', 'staffnotes', 'staffhistory',
    'staffannounce', 'mod', 'staffconfig', 'police-dashboard', 'townjobs', 'salary',
    'giveaway', 'emergency', 'social', 'insurance', 'video-report', 'business',
  ];
  const lastPlayerCommand = Math.max(...commands
    .map((command, index) => managementNames.includes(command.name) ? -1 : index));
  for (const name of managementNames) {
    assert.ok(commands.findIndex((command) => command.name === name) > lastPlayerCommand, `${name} should be grouped at the end`);
  }
});

test('social add command places required options before optional options', () => {
  const social = commands.find((command) => command.name === 'social');
  const socialAdd = social.options.find((option) => option.name === 'add');
  assert.ok(social.options.some((option) => option.name === 'connect-tiktok'));
  assert.deepEqual(socialAdd.options[0].choices.map((choice) => choice.value),
    ['youtube', 'tiktok', 'twitch']);
  assert.deepEqual(socialAdd.options.map((option) => Boolean(option.required)), [
    true, true, true, true, false, false, false,
  ]);
});
