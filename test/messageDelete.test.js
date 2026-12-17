const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { logMessageDeletion } = require('../src/events/messageDelete');
const { setConfigValue } = require('../src/utils/discord');

function makeStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-message-delete-'));
  const db = createDatabase(path.join(directory, 'test.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  setConfigValue(db, 'MESSAGE_DELETE_LOGGING_ENABLED', true);
  setConfigValue(db, 'STAFF_LOG_CHANNEL_ID', '1666064708795306156');
  return db;
}

test('message deletion log shows only the deleted message and its attachments', async (t) => {
  const db = makeStore(t);
  let payload;
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (value) => { payload = value; return { id: 'log-message' }; },
      }),
    },
  };
  await logMessageDeletion({
    id: '1776064708795306156',
    guild: { id: 'guild-id' },
    author: { id: 'buyer-id', username: 'Buyer', bot: false },
    channelId: 'channel-id',
    content: 'Please review this deleted post.',
    attachments: new Map([['file', {
      name: 'receipt.png',
      url: 'https://cdn.example.com/receipt.png',
      contentType: 'image/png',
    }]]),
  }, client, db);

  assert.equal(payload.embeds[0].data.title, '🗑️ Deleted Message');
  assert.equal(payload.embeds[0].data.description,
    'Please review this deleted post.\n[receipt.png](https://cdn.example.com/receipt.png)');
  assert.deepEqual(payload.embeds[0].data.fields.map((field) => field.name), ['Author', 'Channel', 'Message ID']);
  assert.equal(payload.embeds[0].data.fields[0].value, 'Buyer (buyer-id)');
  assert.equal(payload.embeds[0].data.fields[1].value, '<#channel-id>');
  assert.equal(payload.embeds[0].data.fields[2].value, '1776064708795306156');
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.match(db.prepare("SELECT reason FROM moderation_logs WHERE action = 'message_delete'").get().reason, /Please review this deleted post/);
});

test('message deletion log uses a concise fallback when the message has no text', async (t) => {
  const db = makeStore(t);
  let payload;
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (value) => { payload = value; return { id: 'log-message' }; },
      }),
    },
  };
  await logMessageDeletion({
    id: '1776064708795306157',
    guild: { id: 'guild-id' },
    author: { id: 'buyer-id', username: 'Buyer', bot: false },
    channelId: 'channel-id',
    content: '',
    attachments: new Map(),
  }, client, db);
  assert.equal(payload.embeds[0].data.description, '(No text content was captured.)');
  assert.equal(payload.embeds[0].data.fields[2].value, '1776064708795306157');
});

test('message deletion log captures embed-only content for staff review', async (t) => {
  const db = makeStore(t);
  let payload;
  const client = {
    channels: {
      fetch: async () => ({
        isTextBased: () => true,
        send: async (value) => { payload = value; return { id: 'log-message' }; },
      }),
    },
  };
  await logMessageDeletion({
    id: '1776064708795306158',
    guild: { id: 'guild-id' },
    author: { id: 'reporter-id', username: 'Reporter', bot: false },
    channelId: 'channel-id',
    content: '',
    attachments: new Map(),
    embeds: [{ title: 'Help request', description: 'Please review this report.', fields: [{ name: 'Issue', value: 'I need help.' }] }],
  }, client, db);
  assert.match(payload.embeds[0].data.description, /Help request\nPlease review this report\.\nIssue\nI need help\./);
  assert.equal(payload.embeds[0].data.fields[0].value, 'Reporter (reporter-id)');
});
