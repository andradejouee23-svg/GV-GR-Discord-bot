const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const {
  addSocialChannel,
  fetchTikTokLatest,
  fetchYouTubeLatest,
  handleSocialManagementModal,
  processSocialUpdates,
  socialDashboardPayload,
  socialUpdatePayload,
} = require('../src/commands/socialUpdates');
const { setConfigValue } = require('../src/utils/discord');

const guildId = '1551269087492047058';
const destinationChannelId = '1666064708795306158';

function createStore(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-social-'));
  const db = createDatabase(path.join(directory, 'social.sqlite'));
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

test('social update payload renders author, title, thumbnail, counts, and link', (t) => {
  const db = createStore(t);
  const payload = socialUpdatePayload(db, {
    platform: 'youtube',
    contentId: 'video-id',
    contentUrl: 'https://www.youtube.com/watch?v=video-id',
    contentTitle: 'Friday Night Live',
    authorName: 'GV GR Creator',
    authorAvatar: 'https://cdn.example.com/avatar.png',
    thumbnailUrl: 'https://cdn.example.com/thumbnail.png',
    viewerCount: 1234,
    likeCount: 456,
    followerCount: 7890,
    contentType: 'live',
    publishedAt: '2026-12-20T18:00:00.000Z',
  });
  const serialized = JSON.stringify(payload);
  assert.match(serialized, /GV GR Creator/);
  assert.match(serialized, /Friday Night Live/);
  assert.match(serialized, /1,234/);
  assert.match(serialized, /456/);
  assert.match(serialized, /7,890/);
  assert.match(serialized, /https:\/\/www\.youtube\.com\/watch\?v=video-id/);
});

test('YouTube channel polling detects a latest upload and posts it once', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678901';
  addSocialChannel(db, guildId, 'youtube', channelUrl, 'GV GR Creator', destinationChannelId);
  const sent = [];
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => `
          <feed><entry>
            <yt:videoId>video-123</yt:videoId>
            <title>New Upload</title>
            <published>2026-12-20T18:00:00Z</published>
            <author><name>GV GR Creator</name></author>
            <media:thumbnail url="https://cdn.example.com/thumb.png"/>
          </entry></feed>
        `,
      };
    }
    if (String(url).includes('oembed')) {
      return {
        ok: true,
        json: async () => ({
          title: 'New Upload',
          author_name: 'GV GR Creator',
          thumbnail_url: 'https://cdn.example.com/thumb.png',
        }),
      };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  t.after(() => { global.fetch = originalFetch; });
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        send: async (payload) => { sent.push(payload); return { id: 'posted-message' }; },
      }),
    },
  };
  const first = await processSocialUpdates(client, db);
  const second = await processSocialUpdates(client, db);
  assert.equal(first.posted, 1);
  assert.equal(first.failed, 0);
  assert.equal(second.posted, 0);
  assert.equal(sent.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM social_update_history').get().count, 1);
});

test('YouTube latest parser accepts a channel feed and oEmbed metadata', async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>abc123</yt:videoId><title>Title</title><author><name>Author</name></author><published>2026-12-20T18:00:00Z</published></entry></feed>',
      };
    }
    return {
      ok: true,
      json: async () => ({ title: 'Title', author_name: 'Author', thumbnail_url: 'https://example.com/thumb.png' }),
    };
  };
  t.after(() => { global.fetch = originalFetch; });
  const update = await fetchYouTubeLatest('https://www.youtube.com/channel/UC123456789012345678901');
  assert.equal(update.contentId, 'abc123');
  assert.equal(update.authorName, 'Author');
  assert.equal(update.contentTitle, 'Title');
});

test('TikTok latest parser reads public profile JSON and counts', async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    text: async () => `
      <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
      {"__DEFAULT_SCOPE__":{"ItemModule":{"123":{"id":"123","desc":"TikTok Update","createTime":1766253600,"author":{"nickname":"TikTok Creator","uniqueId":"creator","avatarLarger":"https://cdn.example.com/tiktok-avatar.png","stats":{"followerCount":1000}},"stats":{"playCount":2000,"diggCount":300},"video":{"cover":"https://cdn.example.com/tiktok-cover.png"}}}}}
      </script>
    `,
  });

  test('social channel management saves a channel and exposes editor controls', async (t) => {
    const db = createStore(t);
    setConfigValue(db, 'role_management', ['1666064708795306158']);
    let reply;
    await handleSocialManagementModal({
      customId: 'mgmt:social:modal:add:youtube',
      guildId,
      user: { id: 'manager-id' },
      member: { roles: { cache: new Map([['1666064708795306158', {}]]) } },
      fields: {
        getTextInputValue: (key) => ({
          'channel-url': 'https://www.youtube.com/channel/UC123456789012345678901',
          'channel-name': 'GV GR Creator',
          'destination-channel': destinationChannelId,
          'channel-id': '',
        }[key]),
      },
      reply: async (payload) => { reply = payload; return payload; },
    }, { db });
    assert.match(reply.content, /YouTube channel added/);
    const dashboard = socialDashboardPayload(db, guildId);
    assert.match(JSON.stringify(dashboard), /GV GR Creator/);
    assert.match(JSON.stringify(dashboard), /mgmt:social:editor/);
    assert.match(JSON.stringify(dashboard), /mgmt:social:remove:/);
  });
  t.after(() => { global.fetch = originalFetch; });
  const update = await fetchTikTokLatest('https://www.tiktok.com/@creator');
  assert.equal(update.platform, 'tiktok');
  assert.equal(update.contentId, '123');
  assert.equal(update.authorName, 'TikTok Creator');
  assert.equal(update.viewerCount, 2000);
  assert.equal(update.likeCount, 300);
  assert.equal(update.followerCount, 1000);
  assert.equal(update.thumbnailUrl, 'https://cdn.example.com/tiktok-cover.png');
});
