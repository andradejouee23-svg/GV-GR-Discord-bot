const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchTwitchLatest } = require('../src/services/twitchApi');

function jsonResponse(data) {
  return { ok: true, status: 200, json: async () => data };
}

test('Twitch checks public LIVE status before requesting archived videos', async () => {
  const calls = [];
  const env = {
    TWITCH_CLIENT_ID: 'twitch-live-test-client',
    TWITCH_CLIENT_SECRET: 'twitch-live-test-secret',
  };
  const fetchImpl = async (url, options) => {
    const requestUrl = new URL(String(url));
    calls.push({ requestUrl, options });
    if (requestUrl.hostname === 'id.twitch.tv') {
      return jsonResponse({ access_token: 'live-app-token', expires_in: 3600 });
    }
    if (requestUrl.pathname === '/helix/users') {
      return jsonResponse({ data: [{
        id: 'broadcaster-123',
        login: 'gvgr',
        display_name: 'GV GR',
        profile_image_url: 'https://cdn.example.com/twitch-avatar.png',
      }] });
    }
    if (requestUrl.pathname === '/helix/streams') {
      return jsonResponse({ data: [{
        id: 'stream-123',
        title: 'Greenville Live',
        game_name: 'Greenville',
        viewer_count: 42,
        started_at: '2026-12-20T23:00:00Z',
        thumbnail_url: 'https://cdn.example.com/{width}x{height}.jpg',
      }] });
    }
    throw new Error(`Twitch should not request archived videos while live: ${requestUrl}`);
  };

  const update = await fetchTwitchLatest({
    channel_url: 'https://www.twitch.tv/gvgr',
    channel_name: 'GV GR',
    author_avatar_url: '',
  }, { env, fetchImpl });

  assert.equal(update.contentType, 'live');
  assert.equal(update.contentId, 'stream-123');
  assert.equal(update.contentTitle, 'Greenville Live');
  assert.equal(update.gameName, 'Greenville');
  assert.equal(update.viewerCount, 42);
  assert.equal(update.contentUrl, 'https://www.twitch.tv/gvgr');
  assert.equal(update.thumbnailUrl, 'https://cdn.example.com/1280x720.jpg');
  assert.deepEqual(calls.map(({ requestUrl }) => requestUrl.pathname), [
    '/oauth2/token',
    '/helix/users',
    '/helix/streams',
  ]);
  assert.equal(calls[1].options.headers.authorization, 'Bearer live-app-token');
  assert.equal(calls[1].options.headers['Client-Id'], env.TWITCH_CLIENT_ID);
});

test('Twitch uses the latest archived video when the channel is offline', async () => {
  const env = {
    TWITCH_CLIENT_ID: 'twitch-vod-test-client',
    TWITCH_CLIENT_SECRET: 'twitch-vod-test-secret',
  };
  const fetchImpl = async (url) => {
    const requestUrl = new URL(String(url));
    if (requestUrl.hostname === 'id.twitch.tv') {
      return jsonResponse({ access_token: 'vod-app-token', expires_in: 3600 });
    }
    if (requestUrl.pathname === '/helix/users') {
      return jsonResponse({ data: [{
        id: 'broadcaster-456',
        login: 'gvgr',
        display_name: 'GV GR',
        profile_image_url: 'https://cdn.example.com/twitch-avatar.png',
      }] });
    }
    if (requestUrl.pathname === '/helix/streams') return jsonResponse({ data: [] });
    if (requestUrl.pathname === '/helix/videos') {
      assert.equal(requestUrl.searchParams.get('type'), 'archive');
      assert.equal(requestUrl.searchParams.get('first'), '1');
      return jsonResponse({ data: [{
        id: 'video-456',
        title: 'Latest Twitch VOD',
        url: 'https://www.twitch.tv/videos/video-456',
        view_count: 99,
        created_at: '2026-12-20T22:00:00Z',
        thumbnail_url: 'https://cdn.example.com/{width}x{height}.jpg',
        game_name: 'Greenville',
      }] });
    }
    throw new Error(`Unexpected Twitch request: ${requestUrl}`);
  };

  const update = await fetchTwitchLatest({
    channel_url: 'https://twitch.tv/gvgr',
    channel_name: 'GV GR',
    author_avatar_url: '',
  }, { env, fetchImpl });

  assert.equal(update.contentType, 'video');
  assert.equal(update.contentId, 'video-456');
  assert.equal(update.contentUrl, 'https://www.twitch.tv/videos/video-456');
  assert.equal(update.viewerCount, 99);
  assert.equal(update.gameName, 'Greenville');
});

test('Twitch channel URLs reject non-channel and non-HTTPS links', async () => {
  const env = {
    TWITCH_CLIENT_ID: 'twitch-url-test-client',
    TWITCH_CLIENT_SECRET: 'twitch-url-test-secret',
  };
  await assert.rejects(
    fetchTwitchLatest({ channel_url: 'https://www.twitch.tv/videos/123' }, { env }),
    /channel URL/,
  );
  await assert.rejects(
    fetchTwitchLatest({ channel_url: 'http://www.twitch.tv/gvgr' }, { env }),
    /channel URL/,
  );
});
