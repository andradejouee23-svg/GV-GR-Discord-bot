const assert = require('node:assert/strict');
const test = require('node:test');
const { commands } = require('../src/commands/definitions');

test('slash commands serialize within Discord limits and economy games remain directly accessible', () => {
  const economy = commands.find((command) => command.name === 'economy');
  const games = commands.find((command) => command.name === 'game');
  const forms = commands.find((command) => command.name === 'forms');

  assert.ok(economy);
  assert.ok(economy.options.length <= 25);
  assert.deepEqual(games.options.map((option) => option.name), [
    'blackjack', 'coinflip', 'roulette', 'chicken', 'dice', 'scratch', 'slots', 'mines', 'lucky-draw',
  ]);
  const gameBets = games.options.flatMap((subcommand) => subcommand.options ?? [])
    .filter((option) => option.name === 'bet');
  assert.equal(gameBets.length, games.options.length);
  assert.ok(gameBets.every((option) => /configured currency.*before playing/i.test(option.description)));
  assert.ok(forms.options.some((option) => option.name === 'builder'));
});

test('management-only top-level commands are registered after player-facing commands', () => {
  const managementNames = [
    'staff-panel', 'clear-bot-messages', 'management-dashboard', 'panel-editor',
    'forms', 'owner-dashboard', 'staffwarn', 'staffnotes', 'staffhistory',
    'staffannounce', 'mod', 'staffconfig', 'police-dashboard', 'townjobs', 'salary',
  ];
  const lastPlayerCommand = Math.max(...commands
    .map((command, index) => managementNames.includes(command.name) ? -1 : index));
  for (const name of managementNames) {
    assert.ok(commands.findIndex((command) => command.name === name) > lastPlayerCommand, `${name} should be grouped at the end`);
  }
});
