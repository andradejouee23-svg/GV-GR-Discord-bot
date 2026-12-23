const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const Database = require('better-sqlite3');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDatabase } = require('../src/database');
const {
  addSocialChannel,
  fetchTikTokLatest,
  fetchYouTubeLatest,
  fetchYouTubeVideoByUrl,
  handleSocialLikeButton,
  handleSocialCommand,
  handleVideoReportCommand,
  handleVideoReportAutocomplete,
  refreshSocialCountersForLike,
  handleSocialOpenButton,
  handleSocialManagementButton,
  handleSocialManagementModal,
  processSocialUpdates,
  socialDashboardPayload,
  socialUpdateContentKey,
  socialUpdatePayload,
} = require('../src/commands/socialUpdates');
const { setConfigValue } = require('../src/utils/discord');
const {
  completeTikTokAuthorization,
  createTikTokAuthorizationUrl,
} = require('../src/services/tiktokDisplayApi');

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

function findSocialLikeButton(payload) {
  return payload.components.flatMap((container) => container.components ?? [])
    .flatMap((component) => component.components ?? [component])
    .find((component) => component.data?.custom_id?.startsWith('gv:social:like:'));
}

test('social channel migration preserves existing channels and enables Twitch', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gv-gr-twitch-migration-'));
  const filename = path.join(directory, 'social.sqlite');
  let db;
  t.after(() => {
    if (db?.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const legacyDb = new Database(filename);
  legacyDb.exec(`
    CREATE TABLE social_channels (
      channel_key TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('youtube', 'tiktok')),
      channel_url TEXT NOT NULL,
      channel_name TEXT NOT NULL,
      author_avatar_url TEXT NOT NULL DEFAULT '',
      destination_channel_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      last_content_id TEXT,
      last_content_url TEXT,
      last_checked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO social_channels
      (channel_key, guild_id, platform, channel_url, channel_name,
       destination_channel_id, created_at, updated_at)
    VALUES ('legacy-channel', '${guildId}', 'youtube',
      'https://www.youtube.com/channel/UC123456789012345678901', 'Legacy Creator',
      '${destinationChannelId}', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
  `);
  legacyDb.close();

  db = createDatabase(filename);
  assert.equal(db.prepare('SELECT channel_name FROM social_channels WHERE channel_key = ?')
    .get('legacy-channel').channel_name, 'Legacy Creator');
  const twitchKey = addSocialChannel(
    db, guildId, 'twitch', 'https://www.twitch.tv/gvgr', 'GV GR Twitch', destinationChannelId,
  );
  assert.equal(db.prepare('SELECT platform FROM social_channels WHERE channel_key = ?')
    .get(twitchKey).platform, 'twitch');
});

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
    const likeButton = findSocialLikeButton(payload);
    assert.equal(likeButton.data.label, undefined);
    assert.equal(likeButton.data.emoji.name, '❤️');
    assert.doesNotMatch(serialized, /Viewer\/Play count|Follower count/);
    assert.equal(payload.flags, require('discord.js').MessageFlags.IsComponentsV2);
    assert.equal('embeds' in payload, false);
    assert.equal(payload.components[0].toJSON().components[0].accessory.media.url,
      'https://cdn.example.com/tiktok-avatar.png');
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
      message: {
        flags: { has: () => true },
        edit: async (payload) => { editedPanel = payload; return payload; },
      },
    };
    await handleSocialLikeButton(interaction, { db });
    assert.match(reply.content, /Thanks for liking! \$150 added/);
    assert.equal(editedPanel.flags, require('discord.js').MessageFlags.IsComponentsV2);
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
  assert.match(serialized, /GV GR like support/);
  const likeButton = findSocialLikeButton(payload);
  assert.equal(likeButton.data.label, undefined);
  assert.equal(likeButton.data.emoji.name, '❤️');
  assert.equal(payload.flags, require('discord.js').MessageFlags.IsComponentsV2);
  assert.equal('embeds' in payload, false);
  const container = payload.components[0].toJSON();
  assert.equal(container.components[0].accessory.media.url, 'https://cdn.example.com/avatar.png');
  const gallery = container.components.find((component) => component.type === 12);
  assert.equal(gallery.items[0].media.url, 'https://cdn.example.com/thumbnail.png');
  assert.doesNotMatch(serialized, /gv:social:open:youtube:/);
});

test('social update image URLs bypass stale Twitch and YouTube CDN cache entries', (t) => {
  const db = createStore(t);
  const imageUrl = (platform, contentId, eventId, thumbnailCacheKey) => {
    const payload = socialUpdatePayload(db, {
      platform,
      contentId,
      eventId,
      thumbnailCacheKey,
      contentUrl: platform === 'twitch'
        ? 'https://www.twitch.tv/gvgr'
        : `https://www.youtube.com/watch?v=${contentId}`,
      contentTitle: 'Live',
      authorName: 'GV GR',
      thumbnailUrl: platform === 'twitch'
        ? 'https://static-cdn.jtvnw.net/previews-ttv/live_user_gvgr-1280x720.jpg'
        : `https://i.ytimg.com/vi/${contentId}/hqdefault.jpg`,
      contentType: 'live',
    });
    const container = payload.components[0].toJSON();
    return container.components.find((component) => component.type === 12).items[0].media.url;
  };

  const twitchFirstStream = imageUrl('twitch', 'stream-1');
  const twitchNextStream = imageUrl('twitch', 'stream-2');
  assert.notEqual(twitchFirstStream, twitchNextStream);
  assert.match(twitchNextStream, /gvgr_thumbnail=/);

  const youtubeVideo = imageUrl('youtube', 'youtube-live', 'youtube-live');
  const youtubeLive = imageUrl('youtube', 'youtube-live', 'youtube-live:live');
  const youtubeLiveRefresh = imageUrl('youtube', 'youtube-live', 'youtube-live:live', 'refresh-2');
  assert.notEqual(youtubeVideo, youtubeLive);
  assert.notEqual(youtubeLive, youtubeLiveRefresh);
  assert.match(youtubeLiveRefresh, /gvgr_thumbnail=/);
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

test('all social panel editors interpolate shared platform variables', (t) => {
  const db = createStore(t);
  const panels = [
    ['youtube', 'social_update', 'YouTube', '#FF0000'],
    ['tiktok', 'social_update_tiktok', 'TikTok', '#FF0000'],
    ['twitch', 'social_update_twitch', 'Twitch', '#9146FF'],
  ];

  for (const [platform, panelKey, platformName, accent] of panels) {
    db.prepare(`
      INSERT INTO panel_editor_configs
        (panel_key, title, description, color_hex, updated_by, updated_at)
      VALUES (?, '{{platform}} · {{channel_name}} · {{content_type}}',
        '{{social_status}} | {{twitch_status}} | {{game_name}} | {{published_at}}',
        ?, 'test-manager', ?)
    `).run(panelKey, accent, new Date().toISOString());
    const payload = socialUpdatePayload(db, {
      platform,
      guildId,
      contentId: `${platform}-variables`,
      contentUrl: `https://example.com/${platform}`,
      contentTitle: 'Variable Test',
      authorName: 'Sample Channel',
      gameName: 'Greenville',
      contentType: 'video',
      publishedAt: '2026-12-20T23:00:00Z',
    });
    const serialized = JSON.stringify(payload);
    assert.equal(payload.components[0].toJSON().accent_color,
      platform === 'twitch' ? 0x9146FF : 0xFF0000);
    assert.ok(serialized.includes(`${platformName} · Sample Channel · NEW VIDEO`));
    assert.ok(serialized.includes(`GV GR New Video | posted a new video on ${platformName}! | Greenville | 2026-12-20T23:00:00Z`));
    assert.doesNotMatch(serialized, /{{[a-z_]+}}/i);
  }
});

test('social panels share the divider layout and Twitch uses purple with one heart support counter', (t) => {
  const db = createStore(t);
  const payload = socialUpdatePayload(db, {
    platform: 'twitch',
    guildId,
    contentId: 'twitch-live-123',
    contentUrl: 'https://www.twitch.tv/gvgr',
    contentTitle: 'Greenville Roleplay',
    authorName: 'GV GR',
    authorAvatar: 'https://cdn.example.com/twitch-avatar.png',
    thumbnailUrl: 'https://cdn.example.com/twitch-live.png',
    viewerCount: 42,
    gameName: 'Greenville',
    contentType: 'live',
  });
  const serialized = JSON.stringify(payload);
  const container = payload.components[0].toJSON();
  const componentText = container.components
    .flatMap((component) => component.components ?? [component])
    .filter((component) => component.type === 10)
    .map((component) => component.content);

  assert.equal(payload.flags, require('discord.js').MessageFlags.IsComponentsV2);
  assert.equal('embeds' in payload, false);
  assert.equal(container.accent_color, 0x9146FF);
  assert.match(componentText[0], /## Greenville Roleplay/);
  assert.match(componentText[1], /GV GR is now live on Twitch · GV GR/);
  assert.match(componentText[2], /🎮 Greenville/);
  assert.match(componentText[2], /👀 Twitch viewers: 42 watching/);
  assert.match(componentText[2], /GV GR Support/);
  assert.equal((serialized.match(/💜 .*♡.* ✦ 0 likes/g) ?? []).length, 1);
  assert.match(serialized, /https:\/\/cdn\.example\.com\/twitch-live\.png/);
  assert.deepEqual(container.components.map((component) => component.type), [9, 14, 10, 12, 14, 10, 14, 1]);
  assert.equal(container.components.at(-1).type, 1);
  const likeButton = findSocialLikeButton(payload);
  assert.equal(likeButton.data.label, undefined);
  assert.equal(likeButton.data.emoji.name, '💜');
  assert.equal(likeButton.data.style, require('discord.js').ButtonStyle.Primary);
  assert.doesNotMatch(serialized, /LIVE LIKE METER/);
  assert.match(serialized, /"url":"https:\/\/www\.twitch\.tv\/gvgr"/);
});

test('social like buttons use separately configurable emojis and optional labels', (t) => {
  const db = createStore(t);
  setConfigValue(db, 'SOCIAL_YOUTUBE_LIKE_BUTTON_LABEL', 'Support');
  setConfigValue(db, 'SOCIAL_YOUTUBE_LIKE_BUTTON_EMOJI', '⭐');
  setConfigValue(db, 'SOCIAL_TIKTOK_LIKE_BUTTON_LABEL', '');
  setConfigValue(db, 'SOCIAL_TIKTOK_LIKE_BUTTON_EMOJI', '💚');
  const update = {
    contentId: 'custom-like-button',
    contentUrl: 'https://example.com/post',
    contentTitle: 'Post title',
    authorName: 'Creator',
    contentType: 'video',
  };
  const youtube = socialUpdatePayload(db, { ...update, platform: 'youtube' });
  const tiktok = socialUpdatePayload(db, { ...update, platform: 'tiktok' });
  const youtubeLike = findSocialLikeButton(youtube);
  const tiktokLike = findSocialLikeButton(tiktok);
  assert.equal(youtubeLike.data.label, 'Support');
  assert.equal(youtubeLike.data.emoji.name, '⭐');
  assert.equal(tiktokLike.data.label, undefined);
  assert.equal(tiktokLike.data.emoji.name, '💚');
});

test('Twitch polling posts a live event to the configured Discord destination', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.twitch.tv/gvgr';
  addSocialChannel(db, guildId, 'twitch', channelUrl, 'GV GR Twitch', destinationChannelId);
  const originalClientId = process.env.TWITCH_CLIENT_ID;
  const originalClientSecret = process.env.TWITCH_CLIENT_SECRET;
  const originalFetch = global.fetch;
  process.env.TWITCH_CLIENT_ID = 'social-poll-test-client';
  process.env.TWITCH_CLIENT_SECRET = 'social-poll-test-secret';
  let live = true;
  let archiveCreatedAt = '2026-12-20T22:00:00Z';
  global.fetch = async (url) => {
    const requestUrl = new URL(String(url));
    if (requestUrl.hostname === 'id.twitch.tv') {
      return { ok: true, status: 200, json: async () => ({ access_token: 'social-app-token', expires_in: 3600 }) };
    }
    if (requestUrl.pathname === '/helix/users') {
      return { ok: true, status: 200, json: async () => ({ data: [{
        id: 'broadcaster-social',
        login: 'gvgr',
        display_name: 'GV GR',
        profile_image_url: 'https://cdn.example.com/twitch-avatar.png',
      }] }) };
    }
    if (requestUrl.pathname === '/helix/streams') {
      return { ok: true, status: 200, json: async () => ({ data: live ? [{
        id: 'stream-social',
        title: 'Greenville Live',
        game_name: 'Greenville',
        viewer_count: 7,
        started_at: '2026-12-20T23:00:00Z',
        thumbnail_url: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_gvgr-{width}x{height}.jpg',
      }] : [] }) };
    }
    if (requestUrl.pathname === '/helix/videos') {
      return { ok: true, status: 200, json: async () => ({ data: [{
        id: 'archive-social',
        title: 'Greenville Archive',
        url: 'https://www.twitch.tv/videos/archive-social',
        created_at: archiveCreatedAt,
        view_count: 100,
        stream_id: 'stream-social',
      }] }) };
    }
    throw new Error(`Unexpected Twitch request: ${requestUrl}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalClientId === undefined) delete process.env.TWITCH_CLIENT_ID;
    else process.env.TWITCH_CLIENT_ID = originalClientId;
    if (originalClientSecret === undefined) delete process.env.TWITCH_CLIENT_SECRET;
    else process.env.TWITCH_CLIENT_SECRET = originalClientSecret;
  });

  const sent = [];
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        send: async (payload) => {
          sent.push(payload);
          return { id: 'twitch-live-panel' };
        },
      }),
    },
  };

  const result = await processSocialUpdates(client, db);
  const history = db.prepare(`
    SELECT content_id, content_json FROM social_update_history
    WHERE guild_id = ? AND channel_key = ?
  `).get(guildId, db.prepare('SELECT channel_key FROM social_channels WHERE channel_url = ?')
    .get(channelUrl).channel_key);

  assert.deepEqual(result, { posted: 1, failed: 0 });
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(sent[0]), /GV GR is now live on Twitch/);
  assert.equal(sent[0].flags, require('discord.js').MessageFlags.IsComponentsV2);
  assert.match(JSON.stringify(sent[0]), /1280x720\.jpg/);
  assert.match(JSON.stringify(sent[0]), /gvgr_thumbnail=/);
  assert.equal(history.content_id, 'stream-social');
  assert.equal(JSON.parse(history.content_json).gameName, 'Greenville');

  live = false;
  const staleArchiveResult = await processSocialUpdates(client, db);
  assert.deepEqual(staleArchiveResult, { posted: 0, failed: 0 });
  assert.equal(sent.length, 1);
});

test('Twitch polling ignores archived videos and never announces them', async (t) => {
  const db = createStore(t);
  const originalClientId = process.env.TWITCH_CLIENT_ID;
  const originalClientSecret = process.env.TWITCH_CLIENT_SECRET;
  const originalFetch = global.fetch;
  process.env.TWITCH_CLIENT_ID = 'twitch-baseline-test-client';
  process.env.TWITCH_CLIENT_SECRET = 'twitch-baseline-test-secret';
  let archiveId = 'old-archive';
  let archiveCreatedAt = '2026-12-19T00:00:00Z';
  global.fetch = async (url) => {
    const requestUrl = new URL(String(url));
    if (requestUrl.hostname === 'id.twitch.tv') {
      return { ok: true, status: 200, json: async () => ({ access_token: 'baseline-token', expires_in: 3600 }) };
    }
    if (requestUrl.pathname === '/helix/users') {
      return { ok: true, status: 200, json: async () => ({ data: [{
        id: 'broadcaster-baseline',
        login: 'gvgr',
        display_name: 'GV GR',
        profile_image_url: 'https://cdn.example.com/twitch-avatar.png',
      }] }) };
    }
    if (requestUrl.pathname === '/helix/streams') {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    if (requestUrl.pathname === '/helix/videos') {
      return { ok: true, status: 200, json: async () => ({ data: [{
        id: archiveId,
        title: 'Twitch Archive',
        url: `https://www.twitch.tv/videos/${archiveId}`,
        created_at: archiveCreatedAt,
        view_count: 100,
        thumbnail_url: 'https://cdn.example.com/twitch-archive.jpg',
      }] }) };
    }
    throw new Error(`Unexpected Twitch request: ${requestUrl}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalClientId === undefined) delete process.env.TWITCH_CLIENT_ID;
    else process.env.TWITCH_CLIENT_ID = originalClientId;
    if (originalClientSecret === undefined) delete process.env.TWITCH_CLIENT_SECRET;
    else process.env.TWITCH_CLIENT_SECRET = originalClientSecret;
  });

  addSocialChannel(db, guildId, 'twitch', 'https://www.twitch.tv/gvgr',
    'GV GR Twitch', destinationChannelId);
  const channel = db.prepare('SELECT * FROM social_channels WHERE platform = ?').get('twitch');
  db.prepare('UPDATE social_channels SET created_at = ? WHERE channel_key = ?')
    .run('2026-12-20T00:00:00.000Z', channel.channel_key);
  const sent = [];
  const client = {
    channels: {
      fetch: async (id) => ({
        id,
        isTextBased: () => true,
        send: async (payload) => {
          sent.push(payload);
          return { id: `twitch-archive-${sent.length}` };
        },
      }),
    },
  };

  const baseline = await processSocialUpdates(client, db);
  assert.deepEqual(baseline, { posted: 0, failed: 0 });
  assert.equal(sent.length, 0);
  archiveId = 'new-archive';
  archiveCreatedAt = new Date().toISOString();
  const newArchive = await processSocialUpdates(client, db);
  assert.deepEqual(newArchive, { posted: 0, failed: 0 });
  assert.equal(sent.length, 0);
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

test('YouTube LIVE uses a green one-time like button and a capped live-only rating meter', async (t) => {
  const db = createStore(t);
  const contentId = 'youtube-live-like-123';
  const contentKey = socialUpdateContentKey(contentId);
  const update = {
    platform: 'youtube',
    contentId,
    contentUrl: `https://www.youtube.com/watch?v=${contentId}`,
    contentTitle: 'YouTube LIVE Like Reward',
    authorName: 'GV GR',
    contentType: 'live',
  };
  const initialPayload = socialUpdatePayload(db, update);
  const initialLikeButton = findSocialLikeButton(initialPayload);
  assert.equal(initialLikeButton.data.style, require('discord.js').ButtonStyle.Success);
  assert.equal(initialLikeButton.data.label, 'Like LIVE');
  assert.equal(initialLikeButton.data.emoji.name, '💚');
  assert.match(JSON.stringify(initialPayload), /💚 LIVE LIKE METER\\n╞⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜╡ 0\/10 likes/);
  setConfigValue(db, 'SOCIAL_YOUTUBE_LIKE_BUTTON_EMOJI', '🌱');
  assert.equal(findSocialLikeButton(socialUpdatePayload(db, update)).data.emoji.name, '🌱');

  const insertLike = db.prepare(`
    INSERT INTO social_likes (guild_id, content_key, user_id, amount, liked_at)
    VALUES (?, ?, ?, 0, ?)
  `);
  for (let index = 0; index < 10; index += 1) {
    insertLike.run(guildId, contentKey, `existing-live-liker-${index}`, new Date().toISOString());
  }
  const reachedPayload = socialUpdatePayload(db, update);
  assert.match(JSON.stringify(reachedPayload), /10\/10 likes • 🏁 GOAL REACHED!/);

  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_key, content_json, posted_at)
    VALUES (?, 'youtube-live', ?, ?, ?, ?, ?)
  `).run(guildId, contentId, update.contentUrl, contentKey, JSON.stringify(update),
    new Date().toISOString());
  let reply;
  let editedPanel;
  const interaction = {
    customId: `gv:social:like:${contentKey}`,
    guildId,
    user: { id: 'youtube-live-liker', username: 'YouTube LIVE Liker' },
    deferReply: async () => { interaction.deferred = true; },
    editReply: async (payload) => { reply = payload; return payload; },
    message: {
      flags: { has: () => true },
      edit: async (payload) => { editedPanel = payload; return payload; },
    },
  };
  await handleSocialLikeButton(interaction, { db });
  assert.match(reply.content, /YouTube stream/);
  assert.match(JSON.stringify(editedPanel), /11\/10 likes • 🏁 GOAL REACHED!/);
  const wallet = db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
    .get('youtube-live-liker').wallet_balance;
  await handleSocialLikeButton(interaction, { db });
  assert.equal(db.prepare('SELECT wallet_balance FROM economy_accounts WHERE user_id = ?')
    .get('youtube-live-liker').wallet_balance, wallet);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM social_likes WHERE guild_id = ? AND content_key = ?')
    .get(guildId, contentKey).count, 11);
});

test('YouTube LIVE rating style can use the regular post meter without changing Twitch', (t) => {
  const db = createStore(t);
  setConfigValue(db, 'SOCIAL_YOUTUBE_LIVE_RATING_STYLE', 'regular');
  const liveUpdate = {
    platform: 'youtube',
    contentId: 'youtube-live-regular-meter',
    contentUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
    contentTitle: 'Live stream',
    authorName: 'Creator',
    contentType: 'live',
  };
  const youtube = JSON.stringify(socialUpdatePayload(db, liveUpdate));
  const twitch = JSON.stringify(socialUpdatePayload(db, { ...liveUpdate, platform: 'twitch' }));
  assert.match(youtube, /▱▱▱▱▱▱▱▱▱▱ 0 likes/);
  assert.doesNotMatch(youtube, /LIVE LIKE METER/);
  assert.match(twitch, /💜 .*♡.* ✦ 0 likes/);
});

test('YouTube Video Report posts latest uploads and supports an explicit video URL', async (t) => {
  const db = createStore(t);
  const managerRoleId = '1666064708795306158';
  setConfigValue(db, 'role_management', [managerRoleId]);
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678901';
  const channelKey = addSocialChannel(
    db, guildId, 'youtube', channelUrl, 'Configured Creator', destinationChannelId,
  );
  db.prepare('INSERT INTO staff (user_id, username, role_name, first_seen_at) VALUES (?, ?, ?, ?)')
    .run('manager-id', 'Manager', 'Admin', new Date().toISOString());
  db.prepare('INSERT INTO staff_profiles (user_id, status, status_reason, updated_at) VALUES (?, ?, ?, ?)')
    .run('manager-id', 'active', '', new Date().toISOString());
  const originalFetch = global.fetch;
  const originalApiKey = process.env.YOUTUBE_API_KEY;
  delete process.env.YOUTUBE_API_KEY;
  const sent = [];
  global.fetch = async (url) => {
    const requestUrl = String(url);
    if (requestUrl.includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => `<feed><entry><yt:videoId>abcdefghijk</yt:videoId><title>Latest upload</title><author><name>Configured Creator</name></author><published>2026-01-02T03:04:05Z</published><media:thumbnail url="https://cdn.example.com/latest.png"/></entry></feed>`,
      };
    }
    if (requestUrl.includes('/oembed')) {
      return {
        ok: true,
        json: async () => ({
          title: 'Latest upload',
          author_name: 'Configured Creator',
          thumbnail_url: 'https://cdn.example.com/latest.png',
        }),
      };
    }
    return { ok: true, text: async () => '<html></html>' };
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalApiKey;
  });
  const channel = {
    id: destinationChannelId,
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { id: `video-report-${sent.length}` };
    },
  };
  const makeInteraction = (videoUrl = null) => {
    const interaction = {
      commandName: 'video-report',
      guildId,
      user: { id: 'manager-id' },
      member: { roles: { cache: new Map([[managerRoleId, {}]]) } },
      guild: { ownerId: 'server-owner' },
      client: { channels: { fetch: async () => channel } },
      options: {
        getString: (name) => ({
          'channel-key': channelKey,
          'video-url': videoUrl,
        }[name]),
      },
      deferReply: async () => { interaction.deferred = true; },
      reply: async (payload) => payload,
      editReply: async (payload) => payload,
    };
    return interaction;
  };

  const response = await handleVideoReportCommand(makeInteraction(), { db });
  assert.match(response.content, /Video Report posted/);
  assert.match(response.content, /YOUTUBE_API_KEY is not configured/);
  const latestText = sent[0].components[0].toJSON().components
    .filter((component) => component.type === 10)
    .map((component) => component.content)
    .join('\n');
  assert.match(latestText, /Configured Creator \| Latest upload/);
  assert.match(latestText, /Viewer count: Unavailable/);
  assert.match(latestText, /Like count: Unavailable/);
  assert.match(latestText, /Subscriber count: Unavailable/);
  assert.doesNotMatch(JSON.stringify(sent[0]), /GV GR VIDEO SUPPORT|gv:social:like:/);
  const saved = db.prepare(`
    SELECT content_json, content_key FROM social_update_history WHERE guild_id = ? AND channel_key = ?
  `).get(guildId, channelKey);
  const savedUpdate = JSON.parse(saved.content_json);
  assert.equal(savedUpdate.panelKey, 'video_report');
  assert.doesNotMatch(JSON.stringify(socialUpdatePayload(db, savedUpdate)), /GV GR VIDEO SUPPORT|gv:social:like:/);
  const oldRating = await handleSocialLikeButton({
    customId: `gv:social:like:${saved.content_key}`,
    guildId,
    user: { id: 'manager-id' },
    reply: async (payload) => payload,
  }, { db });
  assert.match(oldRating.content, /Video Reports no longer have a rating button/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM social_likes').get().count, 0);
  db.prepare(`
    INSERT INTO panel_editor_configs (panel_key, footer_text, updated_by, updated_at)
    VALUES ('video_report', '', 'test-manager', ?)
    ON CONFLICT(panel_key) DO UPDATE SET footer_text = ''
  `).run(new Date().toISOString());
  assert.match(JSON.stringify(socialUpdatePayload(db, savedUpdate)), /Viewer count: Unavailable/);

  const explicit = await fetchYouTubeVideoByUrl('https://youtu.be/zyxwvutsrqp');
  assert.equal(explicit.contentId, 'zyxwvutsrqp');
  assert.equal(explicit.contentTitle, 'Latest upload');
  await assert.rejects(fetchYouTubeVideoByUrl('https://example.com/not-youtube'), /secure YouTube video URL/);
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
  const originalApiKey = process.env.YOUTUBE_API_KEY;
  delete process.env.YOUTUBE_API_KEY;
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
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalApiKey;
  });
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
  const originalApiKey = process.env.YOUTUBE_API_KEY;
  delete process.env.YOUTUBE_API_KEY;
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
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalApiKey;
  });
  const update = await fetchYouTubeLatest('https://www.youtube.com/channel/UC123456789012345678901');
  assert.equal(update.contentType, 'live');
});

test('YouTube LIVE is confirmed before its viewer, like, and subscriber counts are fetched', async (t) => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.YOUTUBE_API_KEY;
  process.env.YOUTUBE_API_KEY = 'test-key';
  const requests = [];
  global.fetch = async (url) => {
    const requestUrl = String(url);
    requests.push(requestUrl);
    if (requestUrl.includes('/youtube/v3/channels')) {
      return {
        ok: true,
        json: async () => ({ items: [{
          snippet: { title: 'Creator', thumbnails: { high: { url: 'https://example.com/avatar.png' } } },
          statistics: { subscriberCount: '100' },
          contentDetails: { relatedPlaylists: { uploads: 'uploads-playlist' } },
        }] }),
      };
    }
    if (requestUrl.includes('/youtube/v3/playlistItems')) {
      return {
        ok: true,
        json: async () => ({ items: [{
          snippet: {
            resourceId: { videoId: 'priority-live' },
            title: 'Live Now',
            publishedAt: '2026-12-20T23:00:00Z',
            thumbnails: { high: { url: 'https://i.ytimg.com/vi/priority-live/old.jpg' } },
          },
        }] }),
      };
    }
    if (requestUrl.includes('watch?v=priority-live')) {
      return { ok: true, text: async () => '{"isLiveContent":true}' };
    }
    if (requestUrl.includes('/youtube/v3/videos?')) {
      return {
        ok: true,
        json: async () => ({ items: [{
          snippet: {
            liveBroadcastContent: 'live',
            thumbnails: { high: { url: 'https://i.ytimg.com/vi/priority-live/current-live.jpg' } },
          },
          statistics: { viewCount: '900', likeCount: '70' },
          liveStreamingDetails: { concurrentViewers: '123' },
        }] }),
      };
    }
    throw new Error(`Unexpected request while loading LIVE counts: ${requestUrl}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalApiKey;
  });

  const update = await fetchYouTubeLatest(
    'https://www.youtube.com/channel/UC123456789012345678901',
  );

  assert.equal(update.contentType, 'live');
  assert.equal(update.contentId, 'priority-live');
  assert.equal(update.thumbnailUrl, 'https://i.ytimg.com/vi/priority-live/current-live.jpg');
  assert.equal(update.viewerCount, 123);
  assert.equal(update.likeCount, 70);
  assert.equal(update.followerCount, 100);
  assert.deepEqual(requests.map((url) => (
    url.includes('/youtube/v3/channels') ? 'channel-metadata'
      : url.includes('/youtube/v3/playlistItems') ? 'uploads-playlist'
        : url.includes('watch?v=priority-live') ? 'live-status'
          : url.includes('/youtube/v3/videos') ? 'live-counts' : 'unexpected'
  )), ['channel-metadata', 'uploads-playlist', 'live-status', 'live-counts']);
});

test('YouTube falls back to the public feed when upload API discovery fails', async (t) => {
  const originalFetch = global.fetch;
  const originalApiKey = process.env.YOUTUBE_API_KEY;
  process.env.YOUTUBE_API_KEY = 'fallback-test-key';
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678902';
  global.fetch = async (url) => {
    const requestUrl = String(url);
    if (requestUrl.includes('/youtube/v3/channels')) {
      return { ok: false, status: 403 };
    }
    if (requestUrl.includes('/youtube/v3/videos?')) {
      return { ok: false, status: 403 };
    }
    if (requestUrl.includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>rss-fallback</yt:videoId><title>Fallback</title><author><name>Creator</name></author><published>2026-12-20T23:00:00Z</published></entry></feed>',
      };
    }
    if (requestUrl.includes('watch?v=rss-fallback')) {
      return { ok: true, text: async () => '{"isLiveContent":true}' };
    }
    throw new Error(`Unexpected request: ${requestUrl}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalApiKey;
  });

  const update = await fetchYouTubeLatest(channelUrl);
  assert.equal(update.contentId, 'rss-fallback');
  assert.equal(update.contentType, 'live');
  assert.equal(update.viewerCount, null);
  assert.equal(update.likeCount, null);
  assert.equal(update.followerCount, null);
});

test('YouTube livestream transition posts one LIVE panel for the existing video', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678901';
  addSocialChannel(db, guildId, 'youtube', channelUrl, 'GV GR Creator', destinationChannelId);
  setConfigValue(db, 'SOCIAL_STREAM_PING_ROLE_ID', '1666064708795306161');
  setConfigValue(db, 'SOCIAL_YOUTUBE_VIDEO_PING_ROLE_ID', '1666064708795306162');
  const sent = [];
  let live = false;
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/feeds/videos.xml')) {
      return {
        ok: true,
        text: async () => '<feed><entry><yt:videoId>transition-123</yt:videoId><title>Stream</title><author><name>Creator</name></author><published>2026-12-20T18:00:00Z</published><media:thumbnail url="https://i.ytimg.com/vi/transition-123/hqdefault.jpg"/></entry></feed>',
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
  assert.match(JSON.stringify(sent[0]), /GV GR New Video/);
  const firstThumbnail = sent[0].components[0].toJSON().components
    .find((component) => component.type === 12).items[0].media.url;
  live = true;
  await processSocialUpdates(client, db);
  assert.equal(sent.length, 2);
  assert.match(JSON.stringify(sent[1]), /GV GR is now live on YouTube/);
  assert.equal(sent[0].content, '<@&1666064708795306162>');
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: ['1666064708795306162'] });
  assert.equal(sent[1].content, '<@&1666064708795306161>');
  assert.deepEqual(sent[1].allowedMentions, { parse: [], roles: ['1666064708795306161'] });
  const liveThumbnail = sent[1].components[0].toJSON().components
    .find((component) => component.type === 12).items[0].media.url;
  assert.notEqual(liveThumbnail, firstThumbnail);
  const liveLikeButton = findSocialLikeButton(sent[1]);
  assert.equal(liveLikeButton.data.style, require('discord.js').ButtonStyle.Success);
  assert.equal(liveLikeButton.data.emoji.name, '💚');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM social_update_history').get().count, 2);

  await processSocialUpdates(client, db);
  assert.equal(sent.length, 2);
});

test('YouTube counters refresh once exactly one hour after posting', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.youtube.com/channel/UC987654321098765432109';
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
      thumbnailUrl: 'https://i.ytimg.com/vi/refresh-video/old.jpg',
      viewerCount: 10,
      likeCount: 2,
      followerCount: 100,
      contentType: 'video',
    }), destinationChannelId, 'refresh-message',
    new Date(now.getTime() - 1000).toISOString(), now.toISOString());
  let edits = 0;
  let editedPayload;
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
            edit: async (payload) => { edits += 1; editedPayload = payload; },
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
  const refreshed = JSON.parse(db.prepare('SELECT content_json FROM social_update_history WHERE content_key = ?')
    .get(contentKey).content_json);
  assert.equal(refreshed.thumbnailUrl, 'https://i.ytimg.com/vi/refresh-video/old.jpg');
  assert.ok(refreshed.thumbnailCacheKey);
  assert.match(JSON.stringify(editedPayload), /gvgr_thumbnail=/);
  assert.ok(db.prepare('SELECT refreshed_at FROM social_update_history WHERE content_key = ?')
    .get(contentKey).refreshed_at);
});

test('YouTube refreshes due older panels even after a newer upload is posted', async (t) => {
  const db = createStore(t);
  const channelUrl = 'https://www.youtube.com/channel/UC987654321098765432109';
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
      thumbnailUrl: 'https://i.ytimg.com/vi/older-video/old.jpg',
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
            snippet: {
              liveBroadcastContent: 'none',
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/older-video/current.jpg' } },
            },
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
            contentDetails: { relatedPlaylists: { uploads: 'uploads-playlist' } },
          }],
        }),
      };
    }
    if (requestUrl.includes('/youtube/v3/playlistItems?')) {
      return {
        ok: true,
        json: async () => ({
          items: [{
            snippet: {
              resourceId: { videoId: 'newer-video' },
              title: 'New Upload',
              publishedAt: '2026-12-20T19:00:00Z',
              videoOwnerChannelTitle: 'Creator',
              thumbnails: { high: { url: 'https://cdn.example.com/newer.png' } },
            },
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
  assert.match(oldPanel, /current\.jpg/);
  assert.match(oldPanel, /gvgr_thumbnail=/);
  assert.equal(JSON.parse(db.prepare(`
    SELECT content_json FROM social_update_history
    WHERE guild_id = ? AND channel_key = ? AND content_id = 'older-video'
  `).get(guildId, channel.channel_key).content_json).thumbnailUrl,
  'https://i.ytimg.com/vi/older-video/current.jpg');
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
  const likeButton = findSocialLikeButton(sent[0]);
  assert.equal(likeButton.data.label, undefined);
  assert.equal(likeButton.data.emoji.name, '❤️');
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

test('/social connect-tiktok creates an ephemeral official authorization link', async (t) => {
  const db = createStore(t);
  const roleId = '1666064708795306158';
  const channelKey = addSocialChannel(
    db,
    guildId,
    'tiktok',
    'https://www.tiktok.com/@gvgr',
    'GV GR',
    destinationChannelId,
  );
  const keys = {
    TIKTOK_CLIENT_KEY: process.env.TIKTOK_CLIENT_KEY,
    TIKTOK_CLIENT_SECRET: process.env.TIKTOK_CLIENT_SECRET,
    TIKTOK_REDIRECT_URI: process.env.TIKTOK_REDIRECT_URI,
    TIKTOK_TOKEN_ENCRYPTION_KEY: process.env.TIKTOK_TOKEN_ENCRYPTION_KEY,
  };
  Object.assign(process.env, {
    TIKTOK_CLIENT_KEY: 'test-client-key',
    TIKTOK_CLIENT_SECRET: 'test-client-secret',
    TIKTOK_REDIRECT_URI: 'https://bot.example.com/tiktok/oauth/callback',
    TIKTOK_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  });
  t.after(() => {
    for (const [key, value] of Object.entries(keys)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  setConfigValue(db, 'role_management', [roleId]);
  let reply;
  await handleSocialCommand({
    commandName: 'social',
    guildId,
    user: { id: 'manager-id' },
    member: { roles: { cache: new Map([[roleId, {}]]) } },
    options: {
      getSubcommand: () => 'connect-tiktok',
      getString: (name) => (name === 'channel-key' ? channelKey : null),
    },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db });

  assert.equal(reply.ephemeral, true);
  assert.equal(reply.components[0].components[0].data.label, 'Authorize TikTok');
  const authUrl = new URL(reply.components[0].components[0].data.url);
  assert.equal(authUrl.searchParams.get('scope'), 'user.info.basic,video.list');
  assert.equal(db.prepare('SELECT user_id FROM tiktok_oauth_states WHERE state = ?')
    .get(authUrl.searchParams.get('state')).user_id, 'manager-id');
  assert.equal(db.prepare('SELECT channel_key FROM tiktok_oauth_states WHERE state = ?')
    .get(authUrl.searchParams.get('state')).channel_key, channelKey);
});

test('authorized TikTok API videos still post when public profile scraping is blocked', async (t) => {
  const db = createStore(t);
  const channelKey = addSocialChannel(
    db,
    guildId,
    'tiktok',
    'https://www.tiktok.com/@gvgr',
    'GV GR',
    destinationChannelId,
  );
  const envKeys = {
    TIKTOK_CLIENT_KEY: process.env.TIKTOK_CLIENT_KEY,
    TIKTOK_CLIENT_SECRET: process.env.TIKTOK_CLIENT_SECRET,
    TIKTOK_REDIRECT_URI: process.env.TIKTOK_REDIRECT_URI,
    TIKTOK_TOKEN_ENCRYPTION_KEY: process.env.TIKTOK_TOKEN_ENCRYPTION_KEY,
  };
  Object.assign(process.env, {
    TIKTOK_CLIENT_KEY: 'test-client-key',
    TIKTOK_CLIENT_SECRET: 'test-client-secret',
    TIKTOK_REDIRECT_URI: 'https://bot.example.com/tiktok/oauth/callback',
    TIKTOK_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  });
  const authNow = new Date();
  const authUrl = new URL(createTikTokAuthorizationUrl(
    db, guildId, 'manager-id', channelKey, { now: authNow },
  ));
  await completeTikTokAuthorization(db, {
    state: authUrl.searchParams.get('state'),
    code: 'authorization-code',
    now: authNow,
    fetchImpl: async (url) => (String(url).includes('/oauth/token/')
      ? {
        ok: true,
        json: async () => ({ data: {
          access_token: 'authorized-access-token',
          refresh_token: 'authorized-refresh-token',
          open_id: 'authorized-open-id',
          expires_in: 86_400,
          refresh_expires_in: 31_536_000,
        } }),
      }
      : {
        ok: true,
        json: async () => ({ data: { user: { open_id: 'authorized-open-id', display_name: 'GV GR' } } }),
      }),
  });
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/video/list/')) {
      return {
        ok: true,
        json: async () => ({ data: { videos: [{
          id: 'api-video-123',
          title: 'Found through official API',
          create_time: 1_798_100_000,
          share_url: 'https://www.tiktok.com/@gvgr/video/api-video-123',
        }] } }),
      };
    }
    if (String(url) === 'https://www.tiktok.com/@gvgr') {
      return { ok: false, status: 403, text: async () => '' };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(envKeys)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const sent = [];
  const client = {
    channels: {
      fetch: async () => ({
        id: destinationChannelId,
        isTextBased: () => true,
        send: async (payload) => { sent.push(payload); return { id: 'api-video-message' }; },
      }),
    },
  };

  const result = await processSocialUpdates(client, db);
  assert.equal(result.posted, 1);
  assert.equal(result.failed, 0);
  assert.match(JSON.stringify(sent[0]), /Found through official API/);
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
  await handleSocialManagementModal({
    customId: 'mgmt:social:modal:add:twitch',
    guildId,
    user: { id: 'manager-id' },
    member: { roles: { cache: new Map([['1666064708795306158', {}]]) } },
    fields: {
      getTextInputValue: (key) => ({
        'channel-url': 'https://www.twitch.tv/gvgr',
        'channel-name': 'GV GR Twitch',
        'destination-channel': destinationChannelId,
        'channel-id': '',
        'avatar-url': '',
      }[key]),
    },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db });
  assert.match(reply.content, /Twitch channel added/);
  const dashboard = socialDashboardPayload(db, guildId);
  assert.match(JSON.stringify(dashboard), /GV GR Creator/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:editor:youtube/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:editor:tiktok/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:add:twitch/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:editor:twitch/);
  assert.match(JSON.stringify(dashboard), /mgmt:social:remove:/);

  let rolesModal;
  await handleSocialManagementButton({
    customId: 'mgmt:social:ping_roles',
    guildId,
    user: { id: 'manager-id' },
    member: { roles: { cache: new Map([['1666064708795306158', {}]]) } },
    showModal: async (modal) => { rolesModal = modal; return modal; },
  }, { db });
  const roleFieldIds = rolesModal.components.map((row) => row.components[0].data.custom_id);
  assert.deepEqual(roleFieldIds, ['stream-role', 'video-role']);
  await handleSocialManagementModal({
    customId: 'mgmt:social:modal:ping_roles',
    guildId,
    user: { id: 'manager-id' },
    member: { roles: { cache: new Map([['1666064708795306158', {}]]) } },
    fields: { getTextInputValue: (key) => ({
      'stream-role': '1666064708795306161',
      'video-role': '1666064708795306162',
    }[key]) },
    reply: async (payload) => { reply = payload; return payload; },
  }, { db });
  assert.match(reply.content, /Global social stream and YouTube video ping roles updated/);
  assert.equal(JSON.stringify(socialDashboardPayload(db, guildId)).includes('<@&1666064708795306161>'), true);
});

test('social dashboard lays out removal buttons for four channels without dropping any', (t) => {
  const db = createStore(t);
  const channelKeys = [
    addSocialChannel(db, guildId, 'youtube', 'https://www.youtube.com/channel/UC123456789012345678901', 'YouTube Creator', destinationChannelId),
    addSocialChannel(db, guildId, 'tiktok', 'https://www.tiktok.com/@creator', 'TikTok Creator', destinationChannelId),
    addSocialChannel(db, guildId, 'twitch', 'https://www.twitch.tv/gvgr', 'Twitch Creator', destinationChannelId),
    addSocialChannel(db, guildId, 'youtube', 'https://www.youtube.com/channel/UC234567890123456789012', 'Second YouTube', destinationChannelId),
  ];
  const dashboard = socialDashboardPayload(db, guildId);
  const actionRows = dashboard.components;
  const removeIds = actionRows.flatMap((row) => row.components)
    .map((button) => button.data.custom_id)
    .filter((id) => id.startsWith('mgmt:social:remove:'));
  assert.equal(actionRows.length, 3);
  assert.deepEqual(new Set(removeIds), new Set(channelKeys.map((key) => `mgmt:social:remove:${key}`)));
});

test('Video Report autocomplete lists configured YouTube channels and filters by name or key', async (t) => {
  const db = createStore(t);
  const firstKey = addSocialChannel(db, guildId, 'youtube',
    'https://www.youtube.com/channel/UC123456789012345678901', 'GV GR Creator', destinationChannelId);
  addSocialChannel(db, guildId, 'twitch', 'https://www.twitch.tv/gvgr', 'GV GR Twitch', destinationChannelId);
  const choices = [];
  await handleVideoReportAutocomplete({
    commandName: 'video-report',
    guildId,
    options: {
      getFocused: (includeDetails) => includeDetails
        ? { name: 'channel-key', value: 'creator' }
        : 'creator',
    },
    respond: async (value) => { choices.push(...value); },
  }, { db });
  assert.equal(choices.length, 1);
  assert.equal(choices[0].value, firstKey);
  assert.match(choices[0].name, /GV GR Creator/);
});

test('YouTube counter refresh fetches fresh statistics at most once per minute', async (t) => {
  const db = createStore(t);
  const originalKey = process.env.YOUTUBE_API_KEY;
  const originalFetch = global.fetch;
  process.env.YOUTUBE_API_KEY = 'social-counter-test-key';
  const channelUrl = 'https://www.youtube.com/channel/UC123456789012345678901';
  const channelKey = addSocialChannel(db, guildId, 'youtube', channelUrl, 'GV GR Creator', destinationChannelId);
  const contentId = 'counter-refresh-video';
  const contentKey = socialUpdateContentKey(contentId);
  const update = {
    platform: 'youtube',
    contentId,
    contentUrl: `https://www.youtube.com/watch?v=${contentId}`,
    contentType: 'video',
    viewerCount: 1,
    likeCount: 2,
    followerCount: 3,
  };
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_key, content_json, posted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(guildId, channelKey, contentId, update.contentUrl, contentKey,
    JSON.stringify(update), new Date().toISOString());
  const calls = [];
  global.fetch = async (url) => {
    const requestUrl = new URL(String(url));
    calls.push(requestUrl.pathname);
    if (requestUrl.pathname.endsWith('/videos')) {
      return {
        ok: true,
        json: async () => ({ items: [{
          snippet: { channelId: 'UC123456789012345678901', liveBroadcastContent: 'none' },
          statistics: { viewCount: '1234', likeCount: '56' },
        }] }),
      };
    }
    if (requestUrl.pathname.endsWith('/channels')) {
      return {
        ok: true,
        json: async () => ({ items: [{
          contentDetails: { relatedPlaylists: { uploads: 'uploads' } },
          statistics: { subscriberCount: '789' },
        }] }),
      };
    }
    throw new Error(`Unexpected YouTube counter request: ${requestUrl}`);
  };
  t.after(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = originalKey;
  });

  const history = { channel_key: channelKey };
  const first = await refreshSocialCountersForLike(db, history, guildId, contentKey, update,
    new Date('2027-01-01T00:00:00.000Z'));
  const second = await refreshSocialCountersForLike(db, history, guildId, contentKey, first,
    new Date('2027-01-01T00:00:30.000Z'));
  const stored = JSON.parse(db.prepare(`
    SELECT content_json FROM social_update_history WHERE guild_id = ? AND content_key = ?
  `).get(guildId, contentKey).content_json);
  assert.deepEqual(calls, ['/youtube/v3/videos', '/youtube/v3/channels']);
  assert.equal(first.viewerCount, 1234);
  assert.equal(first.likeCount, 56);
  assert.equal(first.followerCount, 789);
  assert.deepEqual(second, first);
  assert.equal(stored.viewerCount, 1234);
  assert.equal(db.prepare(`
    SELECT counter_refreshed_at FROM social_update_history WHERE guild_id = ? AND content_key = ?
  `).get(guildId, contentKey).counter_refreshed_at, '2027-01-01T00:00:00.000Z');
});
