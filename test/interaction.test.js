const assert = require('node:assert/strict');
const test = require('node:test');
const { acknowledgeModalSubmit } = require('../src/utils/interaction');

test('modal submissions are acknowledged immediately and late replies edit the deferred response', async () => {
  let deferCount = 0;
  let edited;
  const interaction = {
    deferred: false,
    replied: false,
    deferReply: async (payload) => {
      deferCount += 1;
      interaction.deferred = true;
      assert.equal(payload.flags, 64);
    },
    editReply: async (payload) => {
      edited = payload;
      return payload;
    },
  };
  await acknowledgeModalSubmit(interaction);
  await interaction.reply({ content: 'Invalid value.', ephemeral: true });
  assert.equal(deferCount, 1);
  assert.deepEqual(edited, { content: 'Invalid value.' });
  await acknowledgeModalSubmit(interaction);
  assert.equal(deferCount, 1);
  await interaction.update({ content: 'Updated.', ephemeral: true });
  assert.deepEqual(edited, { content: 'Updated.' });
});
