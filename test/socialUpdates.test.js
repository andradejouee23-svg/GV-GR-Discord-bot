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
  handleSocialLikeButton,
  handleSocialOpenButton,
  handleSocialManagementModal,
  processSocialUpdates,
  socialDashboardPayload,
  socialUpdateContentKey,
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

test('social update history adds its content key before creating the index on legacy databases', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-social-migration-'));
  const filename = path.join(directory, 'social.sqlite');
  let db;
  t.after(() => {
    if (db?.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  db = createDatabase(filename);
  db.exec(`
    DROP INDEX social_update_history_content_key;
    ALTER TABLE social_update_history DROP COLUMN content_key;
  `);
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_json, posted_at)
    VALUES (?, ?, ?, ?, '{}', ?)
  `).run(guildId, 'youtube', 'legacy-video', 'https://youtu.be/legacy-video',
    '2026-12-20T00:00:00.000Z');
  db.close();

  db = createDatabase(filename);
  const columns = new Set(db.pragma('table_info(social_update_history)').map((column) => column.name));
  const indexes = db.pragma('index_list(social_update_history)').map((index) => index.name);
  assert.ok(columns.has('content_key'));
  assert.ok(indexes.includes('social_update_history_content_key'));
  assert.equal(db.prepare('SELECT content_id FROM social_update_history WHERE guild_id = ?')
    .get(guildId).content_id, 'legacy-video');
});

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
    contentType: 'video',
    publishedAt: '2026-12-20T18:00:00.000Z',
  });

  test('TikTok social payload hides counters and adds like progress plus reward', (t) => {
    const db = createStore(t);
    const payload = socialUpdatePayload(db, {
      platform: 'tiktok',
      guildId,
      contentId: 'tiktok-123',
      contentUrl: 'https://www.tiktok.com/@creator/video/123',
      contentTitle: 'TikTok Update',
      authorName: 'TikTok Creator',
      authorAvatar: 'https://cdn.example.com/tiktok-avatar.png',
      thumbnailUrl: 'https://cdn.example.com/tiktok-thumb.png',
      viewerCount: 2000,
      likeCount: 300,
      followerCount: 1000,
      contentType: 'video',
    });
    const serialized = JSON.stringify(payload);
    assert.match(serialized, /TikTok Creator/);
    assert.match(serialized, /TikTok Update/);
    assert.match(serialized, /▱▱▱▱▱▱▱▱▱▱ 0 likes/);
    assert.match(serialized, /Like Video • \+\$150/);
    assert.doesNotMatch(serialized, /Viewer\/Play count|Follower count/);
  });

  test('TikTok like grants $150 once and refreshes progress', async (t) => {
    const db = createStore(t);
    setConfigValue(db, 'SOCIAL_TIKTOK_LIKE_REPLY', 'Thanks for liking! $150 added.');
    const contentId = 'tiktok-456';
    const contentKey = socialUpdateContentKey(contentId);
    const update = {
      platform: 'tiktok',
      contentId,
      contentUrl: 'https://www.tiktok.com/@creator/video/456',
      contentTitle: 'TikTok Reward',
      authorName: 'TikTok Creator',
      authorAvatar: 'https://cdn.example.com/avatar.png',
      thumbnailUrl: 'https://cdn.example.com/thumb.png',
      contentType: 'video',
    };
    db.prepare(`
      INSERT INTO social_update_history
        (guild_id, channel_key, content_id, content_url, content_key, content_json, posted_at)
      VALUES (?, 'channel', ?, ?, ?, ?, ?)
    `).run(guildId, contentId, update.contentUrl, contentKey, JSON.stringify(update),
      new Date().toISOString());
    let reply;
    let editedPanel;
    const interaction = {
      customId: `gv:social:like:${contentKey}`,
      guildId,
      user: { id: 'liker-id', username: 'Liker' },
      deferReply: async () => { interaction.deferred = true; },
      editReply: async (payload) => { reply = payload; return payload; },
      reply: async (payload) => { reply = payload; return payload; },
      message: { edit: async (payload) => { editedPanel = payload; return payload; } },
    };
    await handleSocialLikeButton(interaction, { db });
    assert.match(reply.content, /Thanks for liking! \$150 added/);
    assert.match(JSON.stringify(editedPanel), /▰▱▱▱▱▱▱▱▱▱ 1 likes/);
    assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
      .get('liker-id').wallet_balance, 150);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM social_likes WHERE content_key = ?')
      .get(contentKey).count, 1);

    let duplicateReply;
    await handleSocialLikeButton({
      ...interaction,
      deferred: false,
      editReply: async (payload) => { duplicateReply = payload; return payload; },
    }, { db });
    assert.match(duplicateReply.content, /already liked/);
    assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
      .get('liker-id').wallet_balance, 150);
  });
  const serialized = JSON.stringify(payload);
  assert.match(serialized, /GV GR Creator/);
  assert.match(serialized, /Friday Night Live/);
  assert.match(serialized, /1,234/);
  assert.match(serialized, /456/);
  assert.match(serialized, /7,890/);
  assert.match(serialized, /https:\/\/cdn\.example\.com\/thumbnail\.png/);
  assert.match(serialized, /"style":5/);
  assert.match(serialized, /"url":"https:\/\/www\.youtube\.com\/watch\?v=video-id"/);
  assert.match(serialized, /Like Video • \+\$150/);
  assert.match(serialized, /GV GR like support/);
  const componentData = payload.components[0].toJSON().components;
  const authorSection = componentData.find((component) => component.type === 9);
  assert.equal(authorSection.accessory.type, 11);
  assert.equal(authorSection.accessory.media.url, 'https://cdn.example.com/avatar.png');
  const galleries = componentData.filter((component) => component.type === 12);
  assert.equal(galleries.length, 1);
  assert.doesNotMatch(JSON.stringify(galleries), /avatar\.png/);
  assert.doesNotMatch(serialized, /gv:social:open:youtube:/);
});

test('legacy YouTube open buttons still return a direct link reply', async (t) => {
  const db = createStore(t);
  const contentId = 'youtube-open';
  const contentKey = socialUpdateContentKey(contentId);
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_key, content_json, posted_at)
    VALUES (?, 'youtube', ?, ?, ?, ?, ?)
  `).run(guildId, contentId, 'https://www.youtube.com/watch?v=youtube-open',
    contentKey, JSON.stringify({
      platform: 'youtube',
      contentId,
      contentUrl: 'https://www.youtube.com/watch?v=youtube-open',
    }), new Date().toISOString());
  let reply;
  await handleSocialOpenButton({
    customId: `gv:social:open:youtube:${contentKey}`,
    guildId,
    reply: async (payload) => { reply = payload; return payload; },
  }, { db });
  assert.equal(reply.ephemeral, true);
  assert.equal(reply.components[0].components[0].data.style, 5);
  assert.equal(reply.components[0].components[0].data.url,
    'https://www.youtube.com/watch?v=youtube-open');
});

test('YouTube likes use the configured one-time reward and update the panel counter', async (t) => {
  const db = createStore(t);
  setConfigValue(db, 'SOCIAL_LIKE_REWARD', 250);
  const contentId = 'youtube-like-123';
  const contentKey = socialUpdateContentKey(contentId);
  const update = {
    platform: 'youtube',
    contentId,
    contentUrl: `https://www.youtube.com/watch?v=${contentId}`,
    contentTitle: 'YouTube Like Reward',
    authorName: 'GV GR',
    authorAvatar: 'https://cdn.example.com/avatar.png',
    thumbnailUrl: 'https://cdn.example.com/thumb.png',
    contentType: 'video',
    likeReward: 250,
    likeReply: 'Thanks for supporting GV GR on YouTube!',
  };
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_key, content_json, posted_at)
    VALUES (?, 'youtube', ?, ?, ?, ?, ?)
  `).run(guildId, contentId, update.contentUrl, contentKey, JSON.stringify(update),
    new Date().toISOString());
  let reply;
  let editedPanel;
  const interaction = {
    customId: `gv:social:like:${contentKey}`,
    guildId,
    user: { id: 'youtube-liker', username: 'YouTube Liker' },
    deferReply: async () => { interaction.deferred = true; },
    editReply: async (payload) => { reply = payload; return payload; },
    message: { edit: async (payload) => { editedPanel = payload; return payload; } },
  };
  await handleSocialLikeButton(interaction, { db });
  assert.match(reply.content, /Thanks for supporting GV GR on YouTube/);
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
    .get('youtube-liker').wallet_balance, 250);
  assert.match(JSON.stringify(editedPanel), /GV GR like support/);
  assert.match(JSON.stringify(editedPanel), /1 likes/);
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

test('YouTube mobile channel links resolve handles and detect Shorts uploads', async (t) => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.YOUTUBE_API_KEY;
  delete process.env.YOUTUBE_API_KEY;
  const channelUrl = 'https://m.youtube.com/@GVGR-STUDIOS';
  global.fetch = async (url) => {
    const requestUrl = String(url);
    if (requestUrl === channelUrl) {
      return { ok: true, text: async () => '{"externalId":"UC123456789012345678901"}' };
    }
    if (requestUrl.includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>short-123</yt:videoId><title>New Short</title><author><name>GV GR</name></author><published>2026-12-20T22:32:40Z</published></entry></feed>',
      };
    }
    if (requestUrl.includes('oembed')) {
      return { ok: true, json: async () => ({ title: 'New Short', author_name: 'GV GR' }) };
    }
    if (requestUrl.includes('watch?v=short-123')) {
      return { ok: true, text: async () => '{"isLiveContent":false}' };
    }
    throw new Error(`Unexpected URL ${requestUrl}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalApiKey;
  });

  const update = await fetchYouTubeLatest(channelUrl);
  assert.equal(update.contentId, 'short-123');
  assert.equal(update.contentTitle, 'New Short');
  assert.equal(update.contentUrl, 'https://www.youtube.com/watch?v=short-123');
});

test('YouTube live status falls back to the public watch page', async (t) => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>live-123</yt:videoId><title>Live Now</title><author><name>Author</name></author><published>2026-12-20T18:00:00Z</published></entry></feed>',
      };
    }
    if (String(url).includes('oembed')) {
      return {
        ok: true,
        json: async () => ({ title: 'Live Now', author_name: 'Author' }),
      };
    }
    if (String(url).includes('watch?v=live-123')) {
      return {
        ok: true,
        text: async () => '{"isLiveContent":true,"liveBroadcastDetails":{"isLiveNow":true}}',
      };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  t.after(() => { global.fetch = originalFetch; });
  const update = await fetchYouTubeLatest('https://www.youtube.com/channel/UC123456789012345678901');
  assert.equal(update.contentType, 'live');
});

test('YouTube livestream transition posts one LIVE panel for the existing video', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678901';
  addSocialChannel(db, guildId, 'youtube', channelUrl, 'GV GR Creator', destinationChannelId);
  const sent = [];
  let live = false;
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>transition-123</yt:videoId><title>Stream</title><author><name>Creator</name></author><published>2026-12-20T18:00:00Z</published></entry></feed>',
      };
    }
    if (String(url).includes('oembed')) {
      return { ok: true, json: async () => ({ title: 'Stream', author_name: 'Creator' }) };
    }
    if (String(url).includes('watch?v=transition-123')) {
      return { ok: true, text: async () => `{"isLiveContent":${live}}` };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  t.after(() => { global.fetch = originalFetch; });
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        send: async (payload) => { sent.push(payload); return { id: `stream-message-${sent.length}` }; },
      }),
    },
  };

  await processSocialUpdates(client, db);
  assert.match(JSON.stringify(sent[0]), /NEW VIDEO/);
  live = true;
  await processSocialUpdates(client, db);
  assert.equal(sent.length, 2);
  assert.match(JSON.stringify(sent[1]), /LIVE/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM social_update_history').get().count, 2);

  await processSocialUpdates(client, db);
  assert.equal(sent.length, 2);
});

test('YouTube counters refresh once exactly one hour after posting', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678901';
  addSocialChannel(db, guildId, 'youtube', channelUrl, 'GV GR Creator', destinationChannelId);
  const contentId = 'refresh-video';
  const contentKey = socialUpdateContentKey(contentId);
  const now = new Date();
  db.prepare(`
    UPDATE social_channels SET last_content_id = ?, last_checked_at = ?, updated_at = ?
    WHERE guild_id = ? AND channel_url = ?
  `).run(contentId, now.toISOString(), now.toISOString(), guildId, channelUrl);
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_key, content_json,
       channel_id, message_id, refresh_at, refreshed_at, posted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `).run(guildId, db.prepare('SELECT channel_key FROM social_channels WHERE channel_url = ?')
    .get(channelUrl).channel_key, contentId,
    'https://www.youtube.com/watch?v=refresh-video', contentKey, JSON.stringify({
      platform: 'youtube',
      contentId,
      contentUrl: 'https://www.youtube.com/watch?v=refresh-video',
      contentTitle: 'Refresh Test',
      authorName: 'GV GR Creator',
      viewerCount: 10,
      likeCount: 2,
      followerCount: 100,
      contentType: 'video',
    }), destinationChannelId, 'refresh-message',
    new Date(now.getTime() - 1000).toISOString(), now.toISOString());
  let edits = 0;
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>refresh-video</yt:videoId><title>Refresh Test</title><author><name>GV GR Creator</name></author><published>2026-12-20T18:00:00Z</published></entry></feed>',
      };
    }
    if (String(url).includes('oembed')) {
      return {
        ok: true,
        json: async () => ({ title: 'Refresh Test', author_name: 'GV GR Creator' }),
      };
    }
    if (String(url).includes('watch?v=refresh-video')) {
      return { ok: true, text: async () => '{"isLiveContent":false}' };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  t.after(() => { global.fetch = originalFetch; });
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        messages: {
          fetch: async () => ({
            edit: async () => { edits += 1; },
          }),
        },
      }),
    },
  };
  const first = await processSocialUpdates(client, db);
  const second = await processSocialUpdates(client, db);
  assert.equal(first.posted, 0);
  assert.equal(second.posted, 0);
  assert.equal(edits, 1);
  assert.ok(db.prepare('SELECT refreshed_at FROM social_update_history WHERE content_key = ?')
    .get(contentKey).refreshed_at);
});

test('YouTube refreshes due older panels even after a newer upload is posted', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678901';
  addSocialChannel(db, guildId, 'youtube', channelUrl, 'GV GR Creator', destinationChannelId);
  const channel = db.prepare('SELECT * FROM social_channels WHERE guild_id = ?').get(guildId);
  const now = new Date();
  db.prepare(`
    UPDATE social_channels SET last_content_id = ?, last_content_url = ?, last_checked_at = ?
    WHERE channel_key = ?
  `).run('older-video', 'https://www.youtube.com/watch?v=older-video', now.toISOString(), channel.channel_key);
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_key, content_json,
       channel_id, message_id, refresh_at, posted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(guildId, channel.channel_key, 'older-video', 'https://www.youtube.com/watch?v=older-video',
    socialUpdateContentKey('older-video'), JSON.stringify({
      platform: 'youtube',
      contentId: 'older-video',
      contentUrl: 'https://www.youtube.com/watch?v=older-video',
      contentTitle: 'Older Upload',
      authorName: 'GV GR Creator',
      viewerCount: 10,
      likeCount: 2,
      followerCount: 50,
      contentType: 'video',
    }), destinationChannelId, 'older-message',
    new Date(now.getTime() - 1000).toISOString(), now.toISOString());

  const originalApiKey = process.env.YOUTUBE_API_KEY;
  process.env.YOUTUBE_API_KEY = 'test-key';
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const requestUrl = String(url);
    if (requestUrl.includes('/youtube/v3/videos?')) {
      const videoId = new URL(requestUrl).searchParams.get('id');
      return {
        ok: true,
        json: async () => ({
          items: [{
            snippet: { liveBroadcastContent: 'none' },
            statistics: { viewCount: videoId === 'older-video' ? '88' : '900', likeCount: '7' },
          }],
        }),
      };
    }
    if (requestUrl.includes('/youtube/v3/channels?')) {
      return {
        ok: true,
        json: async () => ({
          items: [{
            snippet: { thumbnails: { high: { url: 'https://cdn.example.com/avatar.png' } } },
            statistics: { subscriberCount: '900' },
          }],
        }),
      };
    }
    if (requestUrl.includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>newer-video</yt:videoId><title>New Upload</title><author><name>Creator</name></author><published>2026-12-20T19:00:00Z</published></entry></feed>',
      };
    }
    if (requestUrl.includes('oembed')) {
      return { ok: true, json: async () => ({ title: 'New Upload', author_name: 'Creator' }) };
    }
    if (requestUrl.includes('watch?v=newer-video')) {
      return { ok: true, text: async () => '{"isLiveContent":false}' };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalApiKey;
  });

  let oldMessagePayload;
  const sent = [];
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        messages: {
          fetch: async () => ({ edit: async (payload) => { oldMessagePayload = payload; } }),
        },
        send: async (payload) => { sent.push(payload); return { id: 'newer-message' }; },
      }),
    },
  };

  await processSocialUpdates(client, db);
  const oldPanel = JSON.stringify({
    ...oldMessagePayload,
    components: oldMessagePayload.components.map((component) => component.toJSON()),
  });
  assert.match(oldPanel, /88/);
  assert.match(oldPanel, /7/);
  assert.match(oldPanel, /900/);
  assert.ok(db.prepare(`
    SELECT refreshed_at FROM social_update_history
    WHERE guild_id = ? AND channel_key = ? AND content_id = 'older-video'
  `).get(guildId, channel.channel_key).refreshed_at);
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /New Upload/);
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

test('TikTok parser accepts SIGI_STATE metadata without mistaking profile metadata for a video', async (t) => {
  const originalFetch = global.fetch;
  let profileHasVideo = true;
  global.fetch = async (url) => {
    const directVideo = String(url).includes('/@creator/video/321');
    return {
      ok: true,
      text: async () => {
        if (directVideo) {
          return `<meta content="TikTok Video" property="og:title"><meta content="https://www.tiktok.com/@creator/video/321" property="og:url">`;
        }
        if (!profileHasVideo) return '<meta content="Creator Profile" property="og:title"><meta content="https://www.tiktok.com/@creator" property="og:url">';
        return `
        <script id='SIGI_STATE'>
        {"ItemModule":{"321":{"id":"321","desc":"SIGI_STATE upload","author":{"uniqueId":"creator"},"stats":{"playCount":42},"video":{"cover":"https://cdn.example.com/sigi-cover.png"}}}}
        </script>
      `;
      },
    };
  };
  t.after(() => { global.fetch = originalFetch; });

  const update = await fetchTikTokLatest('https://www.tiktok.com/@creator');
  assert.equal(update.contentId, '321');
  assert.equal(update.contentTitle, 'SIGI_STATE upload');
  assert.equal(update.viewerCount, 42);
  assert.equal(update.thumbnailUrl, 'https://cdn.example.com/sigi-cover.png');

  const directVideo = await fetchTikTokLatest('https://www.tiktok.com/@creator/video/321');
  assert.equal(directVideo.contentId, 'https://www.tiktok.com/@creator/video/321');
  assert.equal(directVideo.contentTitle, 'TikTok Video');
  profileHasVideo = false;
  await assert.rejects(
    fetchTikTokLatest('https://www.tiktok.com/@creator'),
    /did not expose a latest video/,
  );
});

test('TikTok LIVE posts a separate panel with the live thumbnail', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.tiktok.com/@creator';
  addSocialChannel(db, guildId, 'tiktok', channelUrl, 'TikTok Creator', destinationChannelId);
  const sent = [];
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    text: async () => `
      <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
      {"__DEFAULT_SCOPE__":{"LiveRoom":{"roomId":"room-456","title":"Creator LIVE","owner":{"nickname":"TikTok Creator"},"cover":"https://cdn.example.com/live-cover.png","stats":{"viewerCount":45}}}}
      </script>
    `,
  });
  t.after(() => { global.fetch = originalFetch; });
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        send: async (payload) => { sent.push(payload); return { id: 'live-message' }; },
      }),
    },
  };

  const first = await processSocialUpdates(client, db);
  const second = await processSocialUpdates(client, db);
  assert.equal(first.posted, 1);
  assert.equal(second.posted, 0);
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /LIVE/);
  assert.match(JSON.stringify(sent[0]), /https:\/\/cdn\.example\.com\/live-cover\.png/);
});

test('TikTok polling posts a separate TikTok panel once', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.tiktok.com/@creator';
  addSocialChannel(db, guildId, 'tiktok', channelUrl, 'TikTok Creator', destinationChannelId,
    '', 'https://cdn.example.com/profile.png');
  const sent = [];
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    text: async () => `
      <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
      {"__DEFAULT_SCOPE__":{"ItemModule":{"789":{"id":"789","desc":"TikTok Poll","createTime":1766253600,"author":{"nickname":"TikTok Creator","uniqueId":"creator","avatarLarger":"https://cdn.example.com/item-avatar.png"},"stats":{"playCount":2000,"diggCount":300},"video":{"cover":"https://cdn.example.com/tiktok-cover.png"}}}}}
      </script>
    `,
  });
  t.after(() => { global.fetch = originalFetch; });
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        send: async (payload) => { sent.push(payload); return { id: 'tik-tok-message' }; },
      }),
    },
  };
  const first = await processSocialUpdates(client, db);
  const second = await processSocialUpdates(client, db);
  assert.equal(first.posted, 1);
  assert.equal(second.posted, 0);
  assert.equal(sent.length, 1);
  const serialized = JSON.stringify(sent[0]);
  assert.match(serialized, /TikTok Poll/);
  assert.match(serialized, /Like Video • \+\$150/);
  assert.doesNotMatch(serialized, /Viewer\/Play count|Follower count/);
  assert.match(serialized, /https:\/\/cdn\.example\.com\/profile\.png/);
});

test('social channel registration accepts mobile YouTube channel URLs', (t) => {
  const db = createStore(t);
  const channelUrl = 'https://m.youtube.com/@GVGR-STUDIOS';
  addSocialChannel(db, guildId, 'youtube', channelUrl, 'GV GR', destinationChannelId);
  assert.equal(db.prepare('SELECT channel_url FROM social_channels WHERE guild_id = ?')
    .get(guildId).channel_url, channelUrl);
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
        'avatar-url': 'https://cdn.example.com/channel-avatar.png',
      }[key]),
    },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db });
  assert.match(reply.content, /YouTube channel added/);
  assert.equal(db.prepare('SELECT author_avatar_url FROM social_channels WHERE guild_id = ?')
    .get(guildId).author_avatar_url, 'https://cdn.example.com/channel-avatar.png');
  const dashboard = socialDashboardPayload(db, guildId);
  assert.match(JSON.stringify(dashboard), /GV GR Creator/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:editor:youtube/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:editor:tiktok/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:remove:/);
});
