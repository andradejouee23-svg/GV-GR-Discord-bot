const assert = require('node:assert/strict');
const test = require('node:test');
const { handleMemberCountCommand, memberCountPayload } = require('../src/commands/memberCount');

test('member-count command replies publicly with the current server count', async () => {
  let reply;
  await handleMemberCountCommand({
    commandName: 'member-count',
    guild: { memberCount: 1234 },
    reply: async (payload) => { reply = payload; return payload; },
  }, {});
  assert.ok(reply);
  assert.equal(reply.ephemeral, undefined);
  assert.match(JSON.stringify(reply.components), /1,234/);
});

test('member-count panel handles unavailable counts safely', () => {
  const payload = memberCountPayload({ memberCount: null });
  assert.match(JSON.stringify(payload.components), /0/);
});
