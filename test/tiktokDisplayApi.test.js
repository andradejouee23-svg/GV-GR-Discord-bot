const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const { addSocialChannel, removeSocialChannel } = require('../src/commands/socialUpdates');
const {
  completeTikTokAuthorization,
  createTikTokAuthorizationUrl,
  createTikTokOAuthServer,
  decryptToken,
  fetchTikTokDisplayLatest,
} = require('../src/services/tiktokDisplayApi');

const guildId = '1551269087492047058';
const managerId = '1556064273472421888';
const destinationId = '1666064708795306158';
const encryptionKey = Buffer.alloc(32, 7).toString('base64');
const env = {
  TIKTOK_CLIENT_KEY: 'test-client-key',
  TIKTOK_CLIENT_SECRET: 'test-client-secret',
  TIKTOK_REDIRECT_URI: 'https://bot.example.com/tiktok/oauth/callback',
  TIKTOK_TOKEN_ENCRYPTION_KEY: encryptionKey,
};

function createStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-tiktok-api-'));
  const db = createDatabase(path.join(directory, 'tiktok.sqlite'));
  t.after(() => {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

function jsonResponse(data) {
  return { ok: true, status: 200, json: async () => data };
}

test('TikTok authorization requests public profile and video scopes with short-lived state', (t) => {
  const db = createStore(t);
  const now = new Date('2026-12-20T23:00:00.000Z');
  const channelKey = addSocialChannel(
    db, guildId, 'tiktok', 'https://www.tiktok.com/@gvgr', 'GV GR', destinationId,
  );
  const url = new URL(createTikTokAuthorizationUrl(db, guildId, managerId, channelKey, { env, now }));
  const savedState = db.prepare('SELECT * FROM tiktok_oauth_states WHERE state = ?')
    .get(url.searchParams.get('state'));

  assert.equal(url.origin, 'https://www.tiktok.com');
  assert.equal(url.pathname, '/v2/auth/authorize/');
  assert.equal(url.searchParams.get('client_key'), env.TIKTOK_CLIENT_KEY);
  assert.equal(url.searchParams.get('scope'), 'user.info.basic,video.list');
  assert.equal(url.searchParams.get('redirect_uri'), env.TIKTOK_REDIRECT_URI);
  assert.equal(savedState.guild_id, guildId);
  assert.equal(savedState.channel_key, channelKey);
  assert.equal(savedState.user_id, managerId);
  assert.equal(savedState.expires_at, '2026-12-20T23:10:00.000Z');
});

test('TikTok OAuth stores encrypted tokens and the official API yields the latest public video', async (t) => {
  const db = createStore(t);
  const now = new Date('2026-12-20T23:00:00.000Z');
  const channelKey = addSocialChannel(
    db, guildId, 'tiktok', 'https://www.tiktok.com/@gvgr', 'GV GR', destinationId,
  );
  const authUrl = new URL(createTikTokAuthorizationUrl(db, guildId, managerId, channelKey, { env, now }));
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/oauth/token/')) {
      return jsonResponse({
        data: {
          access_token: 'plain-access-token',
          refresh_token: 'plain-refresh-token',
          open_id: 'tiktok-open-id',
          expires_in: 86_400,
          refresh_expires_in: 31_536_000,
        },
      });
    }
    if (String(url).includes('/user/info/')) {
      return jsonResponse({
        data: { user: { open_id: 'tiktok-open-id', display_name: 'GV GR', avatar_url: 'https://cdn.example.com/avatar.png' } },
      });
    }
    if (String(url).includes('/video/list/')) {
      return jsonResponse({
        data: {
          videos: [
            {
              id: 'older-video',
              create_time: 1_798_000_000,
              title: 'Older',
              share_url: 'https://www.tiktok.com/@gvgr/video/older-video',
            },
            {
              id: 'latest-video',
              create_time: 1_798_100_000,
              video_description: 'Latest public upload',
              cover_image_url: 'https://cdn.example.com/latest-cover.png',
              share_url: 'https://www.tiktok.com/@gvgr/video/latest-video',
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected TikTok API request: ${url}`);
  };
  const connected = await completeTikTokAuthorization(db, {
    state: authUrl.searchParams.get('state'),
    code: 'authorization-code',
    env,
    now,
    fetchImpl,
  });
  const stored = db.prepare('SELECT * FROM tiktok_oauth_tokens WHERE channel_key = ?').get(channelKey);
  const update = await fetchTikTokDisplayLatest(db, {
    guild_id: guildId,
    channel_key: channelKey,
    channel_name: 'GV GR',
    channel_url: 'https://www.tiktok.com/@gvgr',
    author_avatar_url: '',
  }, { env, now: new Date('2026-12-20T23:01:00.000Z'), fetchImpl });

  assert.deepEqual(connected, { guildId, displayName: 'GV GR' });
  assert.equal(stored.open_id, 'tiktok-open-id');
  assert.doesNotMatch(stored.access_token_encrypted, /plain-access-token/);
  assert.doesNotMatch(stored.refresh_token_encrypted, /plain-refresh-token/);
  assert.equal(decryptToken(stored.access_token_encrypted, Buffer.from(encryptionKey, 'base64')),
    'plain-access-token');
  assert.equal(update.contentId, 'latest-video');
  assert.equal(update.contentTitle, 'Latest public upload');
  assert.equal(update.contentUrl, 'https://www.tiktok.com/@gvgr/video/latest-video');
  assert.equal(update.authorName, 'GV GR');
  assert.equal(update.authorAvatar, 'https://cdn.example.com/avatar.png');
  assert.equal(update.thumbnailUrl, 'https://cdn.example.com/latest-cover.png');
  assert.equal(requests.filter((request) => request.url.includes('/video/list/')).length, 1);
  assert.equal(requests[2].options.headers.authorization, 'Bearer plain-access-token');
  assert.equal(removeSocialChannel(db, guildId, channelKey), true);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tiktok_oauth_tokens').get().count, 0);
});

test('TikTok refresh rotates and persists encrypted access and refresh tokens', async (t) => {
  const db = createStore(t);
  const now = new Date('2026-12-20T23:00:00.000Z');
  const channelKey = addSocialChannel(
    db, guildId, 'tiktok', 'https://www.tiktok.com/@gvgr', 'GV GR', destinationId,
  );
  const authUrl = new URL(createTikTokAuthorizationUrl(db, guildId, managerId, channelKey, { env, now }));
  await completeTikTokAuthorization(db, {
    state: authUrl.searchParams.get('state'),
    code: 'authorization-code',
    env,
    now,
    fetchImpl: async (url) => (String(url).includes('/oauth/token/')
      ? jsonResponse({ data: {
        access_token: 'old-access-token',
        refresh_token: 'old-refresh-token',
        open_id: 'tiktok-open-id',
        expires_in: 86_400,
        refresh_expires_in: 31_536_000,
      } })
      : jsonResponse({ data: { user: { open_id: 'tiktok-open-id', display_name: 'GV GR' } } })),
  });
  db.prepare('UPDATE tiktok_oauth_tokens SET access_expires_at = ? WHERE channel_key = ?')
    .run(now.toISOString(), channelKey);
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/oauth/token/')) {
      return jsonResponse({ data: {
        access_token: 'rotated-access-token',
        refresh_token: 'rotated-refresh-token',
        open_id: 'tiktok-open-id',
        expires_in: 86_400,
        refresh_expires_in: 31_536_000,
      } });
    }
    return jsonResponse({ data: { videos: [{
      id: 'refreshed-video',
      title: 'After refresh',
      share_url: 'https://www.tiktok.com/@gvgr/video/refreshed-video',
    }] } });
  };
  const update = await fetchTikTokDisplayLatest(db, {
    guild_id: guildId,
    channel_key: channelKey,
    channel_name: 'GV GR',
    channel_url: 'https://www.tiktok.com/@gvgr',
  }, { env, now: new Date('2026-12-20T23:01:00.000Z'), fetchImpl });
  const stored = db.prepare('SELECT * FROM tiktok_oauth_tokens WHERE channel_key = ?').get(channelKey);

  assert.equal(update.contentId, 'refreshed-video');
  assert.equal(requests[0].options.body.get('grant_type'), 'refresh_token');
  assert.equal(decryptToken(stored.access_token_encrypted, Buffer.from(encryptionKey, 'base64')),
    'rotated-access-token');
  assert.equal(decryptToken(stored.refresh_token_encrypted, Buffer.from(encryptionKey, 'base64')),
    'rotated-refresh-token');
});

test('TikTok OAuth callback consumes state once and does not expose credentials in its response', async (t) => {
  const db = createStore(t);
  const channelKey = addSocialChannel(
    db, guildId, 'tiktok', 'https://www.tiktok.com/@gvgr', 'GV GR', destinationId,
  );
  const authUrl = new URL(createTikTokAuthorizationUrl(db, guildId, managerId, channelKey, { env }));
  const server = createTikTokOAuthServer(db, {
    port: 0,
    env,
    fetchImpl: async (url) => (String(url).includes('/oauth/token/')
      ? jsonResponse({ data: {
        access_token: 'callback-access-token',
        refresh_token: 'callback-refresh-token',
        open_id: 'callback-open-id',
        expires_in: 86_400,
        refresh_expires_in: 31_536_000,
      } })
      : jsonResponse({ data: { user: { open_id: 'callback-open-id', display_name: 'GV GR' } } })),
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/tiktok/oauth/callback?state=${authUrl.searchParams.get('state')}&code=callback-code`,
  );
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(body, /TikTok connected as GV GR/);
  assert.doesNotMatch(body, /callback-access-token|callback-refresh-token/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tiktok_oauth_states').get().count, 0);
});

test('public app, Terms, and Privacy pages are served for TikTok setup', async (t) => {
  const db = createStore(t);
  const server = createTikTokOAuthServer(db, { port: 0, env });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const homeResponse = await fetch(baseUrl);
  const home = await homeResponse.text();
  assert.equal(homeResponse.status, 200);
  assert.match(homeResponse.headers.get('content-type'), /text\/html/);
  assert.match(home, /href="\/terms-of-service"/);
  assert.match(home, /href="\/privacy-policy"/);
  assert.match(home, /does not upload or publish videos to TikTok/);

  const termsResponse = await fetch(`${baseUrl}/terms-of-service`);
  const terms = await termsResponse.text();
  assert.equal(termsResponse.status, 200);
  assert.match(terms, /Terms of Service/);
  assert.match(terms, /gvgrstudios@gmail\.com/);

  const privacyResponse = await fetch(`${baseUrl}/privacy-policy`);
  const privacy = await privacyResponse.text();
  assert.equal(privacyResponse.status, 200);
  assert.match(privacy, /video\.list/);
  assert.match(privacy, /AES-256-GCM/);
  assert.match(privacy, /notification history may remain/i);
});
