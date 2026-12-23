const { randomUUID } = require('node:crypto');
const { createHash } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ThumbnailBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { getConfigValue, setConfigValue, validId } = require('../utils/discord');
const {
  createTikTokAuthorizationUrl,
  fetchTikTokDisplayLatest,
} = require('../services/tiktokDisplayApi');
const { fetchTwitchLatest } = require('../services/twitchApi');
const {
  defaultSocialLikeReward,
  getSocialLikeButtonSettings,
  getSocialLikeReply,
  getSocialLikeReward,
} = require('../utils/socialLikes');

const fetchTimeoutMs = 12_000;
const unchangedYouTubeLogState = new Map();
const youtubeChannelMetadataCache = new Map();
const youtubeLatestUploadCache = new Map();
const youtubeStatsCache = new Map();
const youtubeApiFailureLogState = new Map();
const tiktokFailureLogState = new Map();
const twitchFailureLogState = new Map();
const youtubeLatestUploadCacheMs = 60_000;
const youtubeChannelMetadataCacheMs = 60 * 60 * 1000;
const youtubeStatsCacheMs = 5 * 60 * 1000;

function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), fetchTimeoutMs);
  timer.unref();
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

function decodeXml(value) {
  return String(value ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function matchOne(text, expression) {
  return text.match(expression)?.[1] ?? '';
}

function parseCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function formatCount(value) {
  return Number.isSafeInteger(value) ? value.toLocaleString('en-US') : 'Unavailable';
}

function socialPlatformLabel(platform) {
  return {
    youtube: 'YouTube',
    tiktok: 'TikTok',
    twitch: 'Twitch',
  }[platform] ?? 'Social';
}

function socialUpdateContentKey(contentId) {
  return createHash('sha256').update(String(contentId ?? '')).digest('hex').slice(0, 32);
}

function versionSocialThumbnail(update) {
  const thumbnailUrl = String(update.thumbnailUrl ?? '');
  if (!thumbnailUrl) return '';
  try {
    const url = new URL(thumbnailUrl);
    const host = url.hostname.toLowerCase();
    const isYouTubeThumbnail = update.platform === 'youtube' && /^i\d*\.ytimg\.com$/.test(host);
    const isTwitchThumbnail = update.platform === 'twitch'
      && (host === 'jtvnw.net' || host.endsWith('.jtvnw.net'));
    if (!isYouTubeThumbnail && !isTwitchThumbnail) return thumbnailUrl;
    const version = update.thumbnailCacheKey
      ?? update.eventId
      ?? `${update.contentId}:${update.contentType}`;
    url.searchParams.set(
      'gvgr_thumbnail',
      createHash('sha256').update(String(version)).digest('hex').slice(0, 12),
    );
    return url.toString();
  } catch {
    return thumbnailUrl;
  }
}

function socialLikeProgress(count, platform = '', contentType = 'video', youtubeLiveStyle = 'live') {
  const safeCount = Number.isSafeInteger(count) && count >= 0 ? count : 0;
  if (platform === 'twitch') {
    const filled = Math.min(5, safeCount);
    return `💜 ${'💜'.repeat(filled)}${'♡'.repeat(5 - filled)} ✦ ${safeCount.toLocaleString('en-US')} likes`;
  }
  if (platform === 'youtube' && contentType === 'live' && youtubeLiveStyle !== 'regular') {
    const goal = 10;
    const filled = Math.min(goal, safeCount);
    const bar = `${'🟩'.repeat(filled)}${'⬜'.repeat(goal - filled)}`;
    const reached = safeCount >= goal;
    return `💚 LIVE LIKE METER\n╞${bar}╡ ${safeCount.toLocaleString('en-US')}/${goal} likes${reached ? ' • 🏁 GOAL REACHED!' : ''}`;
  }
  const filled = Math.min(10, safeCount);
  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${safeCount.toLocaleString('en-US')} likes`;
}

function logUnchangedYouTubeUpdate(channel, update) {
  const now = Date.now();
  const previous = unchangedYouTubeLogState.get(channel.channel_key);
  if (previous?.contentId === update.contentId && now - previous.loggedAt < 5 * 60 * 1000) return;
  unchangedYouTubeLogState.set(channel.channel_key, { contentId: update.contentId, loggedAt: now });
  console.info(
    `No new YouTube panel for ${channel.channel_name}: public feed still shows ${update.contentUrl}, which is already recorded.`,
  );
}

function socialLikeCount(db, guildId, contentKey) {
  return db.prepare(`
    SELECT COUNT(*) AS count FROM social_likes
    WHERE guild_id = ? AND content_key = ?
  `).get(guildId, contentKey).count;
}

function youtubeChannelId(url) {
  const match = String(url ?? '').match(/youtube\.com\/channel\/(UC[A-Za-z0-9_-]{20,30})/i);
  return match?.[1] ?? null;
}

function youtubeVideoId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    const hostname = parsed.hostname.toLowerCase();
    if (['youtu.be', 'www.youtu.be'].includes(hostname)) {
      return parsed.pathname.split('/').filter(Boolean)[0]?.match(/^[A-Za-z0-9_-]{11}$/)?.[0] ?? null;
    }
    if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(hostname)) {
      return null;
    }
    const id = parsed.pathname === '/watch'
      ? parsed.searchParams.get('v')
      : parsed.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/)?.[1];
    return id?.match(/^[A-Za-z0-9_-]{11}$/)?.[0] ?? null;
  } catch {
    return null;
  }
}

async function resolveYouTubeChannelId(url) {
  const direct = youtubeChannelId(url);
  if (direct) return direct;
  const response = await fetchWithTimeout(url, {
    headers: { 'user-agent': 'GV-GR-Discord-Bot/1.0' },
  });
  if (!response.ok) throw new Error(`YouTube channel page returned ${response.status}.`);
  const html = await response.text();
  const match = html.match(/(?:channelId|externalId|browse_id)["']?\s*[:=]\s*["']?(UC[A-Za-z0-9_-]{20,30})/i);
  if (!match) throw new Error('Could not resolve this YouTube channel URL to a channel ID.');
  return match[1];
}

async function youtubeApiJson(url, operation) {
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`YouTube API ${operation} request returned ${response.status}.`);
  return response.json();
}

async function fetchYouTubeChannelMetadata(channelId, youtubeApiKey, { forceRefresh = false } = {}) {
  const cached = youtubeChannelMetadataCache.get(channelId);
  if (!forceRefresh && cached && Date.now() - cached.cachedAt < youtubeChannelMetadataCacheMs) return cached.value;

  const data = await youtubeApiJson(
    `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${encodeURIComponent(channelId)}&key=${encodeURIComponent(youtubeApiKey)}`,
    'channels',
  );
  const channel = data.items?.[0];
  const uploadsPlaylistId = channel?.contentDetails?.relatedPlaylists?.uploads;
  let value = {
    uploadsPlaylistId,
    authorName: channel?.snippet?.title || '',
    authorAvatar: channel?.snippet?.thumbnails?.high?.url
      ?? channel?.snippet?.thumbnails?.default?.url
      ?? '',
    followerCount: parseCount(channel?.statistics?.subscriberCount),
  };
  if (uploadsPlaylistId) youtubeChannelMetadataCache.set(channelId, { value, cachedAt: Date.now() });
  return value;
}

async function fetchYouTubeLatestFromApi(channelId, youtubeApiKey) {
  const cached = youtubeLatestUploadCache.get(channelId);
  if (cached && Date.now() - cached.cachedAt < youtubeLatestUploadCacheMs) return cached.value;

  const channel = await fetchYouTubeChannelMetadata(channelId, youtubeApiKey);
  if (!channel.uploadsPlaylistId) {
    throw new Error(`YouTube API returned no uploads playlist for ${channelId}.`);
  }
  const data = await youtubeApiJson(
    `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=${encodeURIComponent(channel.uploadsPlaylistId)}&maxResults=1&key=${encodeURIComponent(youtubeApiKey)}`,
    'playlistItems',
  );
  const item = data.items?.[0]?.snippet;
  const videoId = item?.resourceId?.videoId;
  const title = item?.title?.trim();
  if (!videoId || !title) return null;

  const thumbnails = item.thumbnails ?? {};
  let value = {
    contentId: videoId,
    contentUrl: `https://www.youtube.com/watch?v=${videoId}`,
    contentTitle: title,
    authorName: item.videoOwnerChannelTitle || channel.authorName,
    authorAvatar: channel.authorAvatar,
    thumbnailUrl: thumbnails.maxres?.url
      ?? thumbnails.high?.url
      ?? thumbnails.medium?.url
      ?? thumbnails.default?.url
      ?? '',
    publishedAt: item.publishedAt || '',
    contentType: 'video',
  };
  const liveStatus = await fetchYouTubeLiveStatus(value.contentUrl);
  if (liveStatus) value.contentType = liveStatus;
  if (value.contentType === 'live') {
    try {
      const cachedStats = youtubeStatsCache.get(videoId)?.value;
      const stats = await fetchYouTubeStats(videoId, channelId, {
        forceRefresh: cachedStats?.contentType !== 'live',
        forceRefreshChannelMetadata: false,
      });
      value = {
        ...value,
        ...stats,
        contentType: liveStatus === 'live' ? 'live' : stats.contentType || value.contentType,
        thumbnailUrl: stats.thumbnailUrl || value.thumbnailUrl || '',
      };
    } catch (error) {
      console.error(`YouTube live metadata refresh failed for ${videoId}:`, error.message);
    }
  }
  youtubeLatestUploadCache.set(channelId, { value, cachedAt: Date.now() });
  return value;
}

function logYouTubeApiFallback(channelId, error) {
  const now = Date.now();
  const previous = youtubeApiFailureLogState.get(channelId);
  if (previous && now - previous < 5 * 60 * 1000) return;
  youtubeApiFailureLogState.set(channelId, now);
  console.error(`YouTube upload API lookup failed for ${channelId}; using the public feed:`, error.message);
}

function parseYouTubeFeed(xml) {
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1];
  if (!entry) return null;
  const videoId = matchOne(entry, /<yt:videoId>([^<]+)<\/yt:videoId>/i);
  const title = decodeXml(matchOne(entry, /<title>([\s\S]*?)<\/title>/i).trim());
  const author = decodeXml(matchOne(entry, /<author>[\s\S]*?<name>([\s\S]*?)<\/name>/i).trim());
  const publishedAt = matchOne(entry, /<published>([^<]+)<\/published>/i);
  const thumbnailUrl = matchOne(entry, /<media:thumbnail[^>]+url="([^"]+)"/i);
  if (!videoId || !title) return null;
  return {
    contentId: videoId,
    contentUrl: `https://www.youtube.com/watch?v=${videoId}`,
    contentTitle: title,
    authorName: author,
    thumbnailUrl,
    publishedAt,
    contentType: 'video',
  };
}

async function fetchYouTubeStats(videoId, channelId, {
  forceRefresh = false,
  forceRefreshChannelMetadata = forceRefresh,
} = {}) {
  const youtubeApiKey = process.env.YOUTUBE_API_KEY;
  if (!youtubeApiKey) return {};
  const cached = youtubeStatsCache.get(videoId);
  if (!forceRefresh && cached && Date.now() - cached.cachedAt < youtubeStatsCacheMs) return cached.value;
  const videoData = await youtubeApiJson(
    `https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet,liveStreamingDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(youtubeApiKey)}`,
    'videos',
  );
  const video = videoData.items?.[0];
  if (!video) return {};
  const sourceChannelId = video.snippet?.channelId || channelId;
  const channel = sourceChannelId
    ? await fetchYouTubeChannelMetadata(sourceChannelId, youtubeApiKey, {
      forceRefresh: forceRefreshChannelMetadata,
    })
    : {};

  const live = video.snippet?.liveBroadcastContent === 'live';
  const value = {
    contentType: live ? 'live' : 'video',
    viewerCount: parseCount(live
      ? video.liveStreamingDetails?.concurrentViewers
      : video.statistics?.viewCount),
    likeCount: parseCount(video.statistics?.likeCount),
    followerCount: channel.followerCount ?? null,
  };
  const authorAvatar = channel.authorAvatar;
  const authorName = video.snippet?.channelTitle || channel.authorName;
  const contentTitle = video.snippet?.title;
  const thumbnailUrl = video.snippet?.thumbnails?.maxres?.url
      ?? video.snippet?.thumbnails?.high?.url
      ?? video.snippet?.thumbnails?.medium?.url
      ?? video.snippet?.thumbnails?.default?.url
      ?? '';
  if (authorAvatar) value.authorAvatar = authorAvatar;
  if (authorName) value.authorName = authorName;
  if (contentTitle) value.contentTitle = contentTitle;
  if (thumbnailUrl) value.thumbnailUrl = thumbnailUrl;
  if (video.snippet?.publishedAt) value.publishedAt = video.snippet.publishedAt;
  if (sourceChannelId) value.channelId = sourceChannelId;
  const now = Date.now();
  for (const [cachedVideoId, entry] of youtubeStatsCache) {
    if (now - entry.cachedAt >= youtubeStatsCacheMs) youtubeStatsCache.delete(cachedVideoId);
  }
  youtubeStatsCache.set(videoId, { value, cachedAt: now });
  return value;
}

async function fetchYouTubeLiveStatus(videoUrl) {
  try {
    const response = await fetchWithTimeout(videoUrl, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; GV-GR-Discord-Bot/1.0)' },
    });
    if (!response.ok) return null;
    const html = await response.text();
    if (/["']isLiveContent["']\s*:\s*true/i.test(html)
      || /["']isLiveBroadcast["']\s*:\s*true/i.test(html)
      || /["']liveBroadcastDetails["']\s*:\s*\{[^}]*["']isLiveNow["']\s*:\s*true/i.test(html)) {
      return 'live';
    }
    return 'video';
  } catch {
    return null;
  }
}

async function fetchYouTubeLatest(channelUrl, authorAvatarUrl = '', { forceRefreshStats = false } = {}) {
  const channelId = await resolveYouTubeChannelId(channelUrl);
  let update;
  let usedYouTubeApi = false;
  const youtubeApiKey = process.env.YOUTUBE_API_KEY;
  if (youtubeApiKey) {
    try {
      update = await fetchYouTubeLatestFromApi(channelId, youtubeApiKey);
      usedYouTubeApi = Boolean(update);
    } catch (error) {
      logYouTubeApiFallback(channelId, error);
    }
  }
  if (!update) {
    const feedResponse = await fetchWithTimeout(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
    );
    if (!feedResponse.ok) throw new Error(`YouTube feed returned ${feedResponse.status}.`);
    update = parseYouTubeFeed(await feedResponse.text());
  }
  if (!update) throw new Error('YouTube returned no readable latest upload.');
  const liveStatus = usedYouTubeApi && update.contentType
    ? update.contentType
    : await fetchYouTubeLiveStatus(update.contentUrl);
  if (liveStatus !== 'live' && (!usedYouTubeApi || !update.authorName || !update.thumbnailUrl)) {
    const oembedResponse = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(update.contentUrl)}&format=json`,
    );
    if (oembedResponse.ok) {
      const oembed = await oembedResponse.json();
      update.authorName = oembed.author_name || update.authorName;
      update.contentTitle = oembed.title || update.contentTitle;
      update.thumbnailUrl = oembed.thumbnail_url || update.thumbnailUrl;
    }
  }
  try {
    const cachedStats = youtubeStatsCache.get(update.contentId)?.value;
    const stats = await fetchYouTubeStats(update.contentId, channelId, {
      forceRefresh: forceRefreshStats || (update.contentType === 'live' && cachedStats?.contentType !== 'live'),
    });
    const thumbnailUrl = forceRefreshStats || update.contentType === 'live'
      ? stats.thumbnailUrl || update.thumbnailUrl
      : update.thumbnailUrl || stats.thumbnailUrl;
    Object.assign(update, stats);
    update.thumbnailUrl = thumbnailUrl || '';
  } catch (error) {
    console.error(`YouTube count lookup failed for ${channelId}:`, error.message);
    if (forceRefreshStats) update.statsUnavailableReason = error.message;
  }
  if (forceRefreshStats && !process.env.YOUTUBE_API_KEY) {
    update.statsUnavailableReason = 'YOUTUBE_API_KEY is not configured.';
  }
  return {
    ...update,
    ...(liveStatus === 'live' ? { contentType: 'live' } : {}),
    platform: 'youtube',
    authorAvatar: authorAvatarUrl || update.authorAvatar || '',
    viewerCount: update.viewerCount ?? null,
    likeCount: update.likeCount ?? null,
    followerCount: update.followerCount ?? null,
  };
}

async function fetchYouTubeVideoByUrl(videoUrl) {
  const contentId = youtubeVideoId(videoUrl);
  if (!contentId) {
    throw new Error('Enter a secure YouTube video URL, such as https://youtu.be/VIDEO_ID.');
  }
  const contentUrl = `https://www.youtube.com/watch?v=${contentId}`;
  const update = {
    contentId,
    contentUrl,
    contentType: 'video',
  };
  if (process.env.YOUTUBE_API_KEY) {
    Object.assign(update, await fetchYouTubeStats(contentId, '', { forceRefresh: true }));
  } else {
    update.statsUnavailableReason = 'YOUTUBE_API_KEY is not configured.';
  }
  if (!update.contentTitle || !update.authorName || !update.thumbnailUrl) {
    const response = await fetchWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(contentUrl)}&format=json`,
    );
    if (!response.ok) throw new Error(`YouTube video details returned ${response.status}.`);
    const oembed = await response.json();
    update.contentTitle ||= oembed.title || '';
    update.authorName ||= oembed.author_name || '';
    update.thumbnailUrl ||= oembed.thumbnail_url || '';
  }
  if (!update.contentTitle) throw new Error('YouTube did not return a title for this video.');
  if (!update.contentType) {
    update.contentType = await fetchYouTubeLiveStatus(contentUrl) || 'video';
  }
  return {
    ...update,
    platform: 'youtube',
    authorAvatar: update.authorAvatar || '',
    viewerCount: update.viewerCount ?? null,
    likeCount: update.likeCount ?? null,
    followerCount: update.followerCount ?? null,
    publishedAt: update.publishedAt || '',
  };
}

function parseJsonScripts(html) {
  const values = [];
  const expression = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = expression.exec(html))) {
    const attributes = match[1];
    const type = attributes.match(/\btype\s*=\s*(["'])(.*?)\1/i)?.[2]?.toLowerCase();
    const id = attributes.match(/\bid\s*=\s*(["'])(.*?)\1/i)?.[2];
    if (type !== 'application/json'
      && !['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE', '__NEXT_DATA__', 'sigi-persisted-data'].includes(id)) {
      continue;
    }
    try { values.push(JSON.parse(match[2].trim())); } catch {}
  }
  return values;
}

function findTikTokLive(root) {
  if (!root || typeof root !== 'object') return null;
  if (Array.isArray(root)) {
    for (const value of root) {
      const found = findTikTokLive(value);
      if (found) return found;
    }
    return null;
  }
  for (const [key, value] of Object.entries(root)) {
    if (/liveRoom|live_room|LiveRoom/i.test(key) && value && typeof value === 'object') {
      const roomId = value.roomId ?? value.room_id ?? value.id;
      if (roomId) return value;
    }
    const found = findTikTokLive(value);
    if (found) return found;
  }
  return null;
}

function findTikTokItems(root) {
  if (!root || typeof root !== 'object') return [];
  if (Array.isArray(root)) {
    return root.flatMap(findTikTokItems);
  }
  if (root.ItemModule && typeof root.ItemModule === 'object') {
    return Object.values(root.ItemModule);
  }
  if ((root.id || root.aweme_id) && (root.video || root.stats)
    && (root.desc || root.title)) {
    return [root];
  }
  return Object.values(root).flatMap(findTikTokItems);
}

function extractTikTokUpdate(item, fallbackUrl) {
  if (!item || typeof item !== 'object') return null;
  const author = item.author ?? {};
  const authorStats = item.authorStats ?? author.stats ?? {};
  const stats = item.stats ?? {};
  const video = item.video ?? {};
  const id = String(item.id ?? item.aweme_id ?? '');
  const uniqueId = author.uniqueId ?? item.authorName ?? '';
  if (!id) return null;
  return {
    contentId: id,
    contentUrl: fallbackUrl.includes('/video/')
      ? fallbackUrl
      : `https://www.tiktok.com/@${uniqueId}/video/${id}`,
    contentTitle: item.desc ?? item.title ?? 'TikTok video',
    authorName: author.nickname ?? author.uniqueId ?? item.authorName ?? 'TikTok creator',
    authorAvatar: author.avatarLarger ?? author.avatarThumb ?? '',
    thumbnailUrl: video.cover ?? video.dynamicCover ?? item.cover ?? '',
    viewerCount: parseCount(stats.playCount ?? stats.play_count),
    likeCount: parseCount(stats.diggCount ?? stats.digg_count),
    followerCount: parseCount(authorStats.followerCount ?? authorStats.follower_count),
    publishedAt: item.createTime
      ? new Date(Number(item.createTime) * 1000).toISOString()
      : '',
    contentType: 'video',
  };
}

function parseOg(html) {
  const tags = {};
  for (const match of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attributes = {};
    for (const attribute of match[1].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attributes[attribute[1].toLowerCase()] = decodeXml(attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
    }
    const name = attributes.property ?? attributes.name;
    if (name && attributes.content !== undefined) tags[name.toLowerCase()] = attributes.content;
  }
  return tags;
}

async function fetchTikTokLatest(channelUrl, authorAvatarUrl = '') {
  const response = await fetchWithTimeout(channelUrl, {
    headers: {
      'user-agent': 'Mozilla/5.0 (compatible; GV-GR-Discord-Bot/1.0)',
      accept: 'text/html',
    },
  });
  if (!response.ok) throw new Error(`TikTok page returned ${response.status}.`);
  const html = await response.text();
  const jsonValues = parseJsonScripts(html);
  const live = jsonValues.map(findTikTokLive).find(Boolean);
  if (live) {
    const owner = live.owner ?? live.author ?? {};
    return {
      platform: 'tiktok',
      contentId: String(live.roomId ?? live.id),
      contentUrl: channelUrl,
      contentTitle: live.title ?? live.desc ?? 'TikTok LIVE',
      authorName: owner.nickname ?? owner.uniqueId ?? 'TikTok creator',
      authorAvatar: authorAvatarUrl || owner.avatarLarger || owner.avatarThumb || '',
      thumbnailUrl: live.cover ?? live.coverUrl ?? '',
      viewerCount: parseCount(live.viewerCount ?? live.stats?.viewerCount),
      likeCount: parseCount(live.likeCount ?? live.stats?.likeCount),
      followerCount: parseCount(owner.followerCount ?? live.authorStats?.followerCount),
      publishedAt: '',
      contentType: 'live',
    };
  }
  const items = jsonValues.flatMap(findTikTokItems)
    .map((item) => extractTikTokUpdate(item, channelUrl))
    .filter(Boolean)
    .sort((left, right) => Date.parse(right.publishedAt || 0) - Date.parse(left.publishedAt || 0));
  if (items.length) {
    return {
      ...items[0],
      platform: 'tiktok',
      authorAvatar: authorAvatarUrl || items[0].authorAvatar,
    };
  }
  const og = parseOg(html);
  if (og['og:url']?.includes('/video/') && og['og:title']) {
    return {
      platform: 'tiktok',
      contentId: og['og:url'],
      contentUrl: og['og:url'],
      contentTitle: og['og:title'],
      authorName: og['og:site_name'] ?? 'TikTok creator',
      authorAvatar: authorAvatarUrl,
      thumbnailUrl: og['og:image'] ?? '',
      viewerCount: null,
      likeCount: null,
      followerCount: null,
      publishedAt: '',
      contentType: 'video',
    };
  }
  throw new Error('TikTok blocked the public profile or did not expose a latest video. Use the manual post action for this channel.');
}

function logTikTokFailure(channel, error, source = 'check') {
  const key = `${source}:${channel.channel_key}`;
  const now = Date.now();
  const previous = tiktokFailureLogState.get(key);
  if (previous?.message === error.message && now - previous.loggedAt < 5 * 60 * 1000) return;
  tiktokFailureLogState.set(key, { message: error.message, loggedAt: now });
  const message = source === 'api'
    ? `Official TikTok API check failed for ${channel.channel_name}; using the public-page fallback: ${error.message}`
    : `Social update check failed for ${channel.channel_name}: ${error.message}`;
  console.error(message);
}

function logTwitchFailure(channel, error) {
  const now = Date.now();
  const previous = twitchFailureLogState.get(channel.channel_key);
  if (previous?.message === error.message && now - previous.loggedAt < 5 * 60 * 1000) return;
  twitchFailureLogState.set(channel.channel_key, { message: error.message, loggedAt: now });
  console.error(`Twitch update check failed for ${channel.channel_name}: ${error.message}`);
}

async function fetchTikTokLatestForChannel(db, channel) {
  const [apiResult, publicResult] = await Promise.allSettled([
    fetchTikTokDisplayLatest(db, channel),
    fetchTikTokLatest(channel.channel_url, channel.author_avatar_url),
  ]);
  const apiUpdate = apiResult.status === 'fulfilled' ? apiResult.value : null;
  if (apiResult.status === 'rejected') logTikTokFailure(channel, apiResult.reason, 'api');
  if (publicResult.status === 'rejected') {
    if (apiUpdate) return apiUpdate;
    throw publicResult.reason;
  }
  const publicUpdate = publicResult.value;
  if (publicUpdate.contentType === 'live') return publicUpdate;
  return apiUpdate ?? publicUpdate;
}

function addSocialChannel(db, guildId, platform, channelUrl, channelName, destinationChannelId,
  channelId = '', authorAvatarUrl = '', streamPingRoleId = '', videoPingRoleId = '') {
  if (!['youtube', 'tiktok', 'twitch'].includes(platform)) {
    throw new Error('Choose YouTube, TikTok, or Twitch.');
  }
  const isYouTubeUrl = /^https:\/\/(?:www\.|m\.)?youtube\.com\//i.test(channelUrl);
  const isTikTokUrl = /^https:\/\/(?:www\.)?tiktok\.com\//i.test(channelUrl);
  const isTwitchUrl = /^https:\/\/(?:www\.)?twitch\.tv\/[a-z0-9_]{1,25}\/?$/i.test(channelUrl);
  if (!isYouTubeUrl && !isTikTokUrl && !isTwitchUrl) {
    throw new Error('Enter a valid YouTube, TikTok, or Twitch HTTPS channel URL.');
  }
  if (!channelName?.trim() || channelName.length > 100) throw new Error('Channel name must contain 1–100 characters.');
  if (!validId(destinationChannelId)) throw new Error('Enter a valid destination Discord channel ID.');
  if (authorAvatarUrl && !/^https:\/\//i.test(authorAvatarUrl)) {
    throw new Error('The channel profile image must use a valid HTTPS URL.');
  }
  if (streamPingRoleId && !validId(streamPingRoleId)) {
    throw new Error('Enter a valid stream ping role ID.');
  }
  if (videoPingRoleId && !validId(videoPingRoleId)) {
    throw new Error('Enter a valid YouTube video ping role ID.');
  }
  const now = new Date().toISOString();
  const key = randomUUID().replaceAll('-', '');
  db.prepare(`
    INSERT INTO social_channels
      (channel_key, guild_id, platform, channel_url, channel_name, author_avatar_url,
       stream_ping_role_id, video_ping_role_id, destination_channel_id,
       enabled, last_content_id, last_content_url, last_checked_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?)
  `).run(key, guildId, platform, channelUrl, channelName.trim(), authorAvatarUrl.trim(),
    streamPingRoleId, videoPingRoleId, destinationChannelId, channelId || null, channelUrl, now, now);
  return key;
}

function getSocialChannels(db, guildId) {
  return db.prepare(`
    SELECT * FROM social_channels WHERE guild_id = ? ORDER BY updated_at DESC
  `).all(guildId);
}

function removeSocialChannel(db, guildId, channelKey) {
  return db.transaction(() => {
    const removed = db.prepare('DELETE FROM social_channels WHERE guild_id = ? AND channel_key = ?')
      .run(guildId, channelKey).changes > 0;
    if (removed) {
      db.prepare('DELETE FROM tiktok_oauth_tokens WHERE guild_id = ? AND channel_key = ?')
        .run(guildId, channelKey);
      db.prepare('DELETE FROM tiktok_oauth_states WHERE guild_id = ? AND channel_key = ?')
        .run(guildId, channelKey);
    }
    return removed;
  })();
}

function socialUpdatePayload(db, update, { componentsV2 = false } = {}) {
  const { getPanelEditorConfig, interpolatePanelText } = require('./panelEditor');
  const isTikTok = update.platform === 'tiktok';
  const isTwitch = update.platform === 'twitch';
  const isYouTubeLive = update.platform === 'youtube' && update.contentType === 'live';
  const isVideoReport = update.panelKey === 'video_report';
  const panelKey = isVideoReport ? 'video_report' : isTwitch ? 'social_update_twitch'
    : isTikTok ? 'social_update_tiktok' : 'social_update';
  const panel = getPanelEditorConfig(db, panelKey);
  const contentKey = socialUpdateContentKey(update.eventId ?? update.contentId);
  const communityLikeCount = socialLikeCount(db, update.guildId ?? config.SERVER_ID, contentKey);
  const likeReward = Number.isSafeInteger(update.likeReward)
    && update.likeReward >= 1 && update.likeReward <= 1_000_000_000
    ? update.likeReward
    : update.contentId === 'preview' ? getSocialLikeReward(db) : defaultSocialLikeReward;
  const platformName = isTwitch ? 'Twitch' : isTikTok ? 'TikTok' : 'YouTube';
  const variables = {
    author_name: update.authorName || 'Unknown creator',
    channel_name: update.authorName || 'Unknown creator',
    author_avatar: update.authorAvatar || '',
    content_title: update.contentTitle || 'New social update',
    thumbnail_url: versionSocialThumbnail(update),
    viewer_count: formatCount(update.viewerCount),
    like_count: formatCount(update.likeCount),
    follower_count: formatCount(update.followerCount),
    subscriber_count: formatCount(update.followerCount),
    platform: platformName,
    content_url: update.contentUrl,
    content_type: update.contentType === 'live' ? 'LIVE' : 'NEW VIDEO',
    published_at: update.publishedAt || 'Just now',
    game_name: update.gameName || '',
    social_status: isVideoReport ? '' : update.contentType === 'live'
      ? `GV GR is now live on ${platformName}`
      : 'GV GR New Video',
    twitch_status: update.contentType === 'live'
      ? `is now live on ${platformName}!`
      : `posted a new video on ${platformName}!`,
    social_like_count: communityLikeCount.toLocaleString('en-US'),
    social_like_progress: isVideoReport
      ? ''
      : socialLikeProgress(
        communityLikeCount,
        update.platform,
        update.contentType,
        getConfigValue(db, 'SOCIAL_YOUTUBE_LIVE_RATING_STYLE'),
      ),
  };
  const title = (interpolatePanelText(panel.title, variables)
    || variables.content_title).slice(0, 256);
  const description = interpolatePanelText(panel.description, variables).slice(0, 4000);
  const footer = interpolatePanelText(panel.footerText, variables);
  const author = {
    name: `${variables.platform} • ${variables.author_name}`.slice(0, 256),
  };
  if (variables.author_avatar) author.iconURL = variables.author_avatar;
  const accentColor = /^#?[0-9a-f]{6}$/i.test(panel.colorHex ?? '')
    ? Number.parseInt(panel.colorHex.replace(/^#/, ''), 16)
    : 0xFF0000;
  const embed = new EmbedBuilder()
    .setColor(accentColor)
    .setAuthor(author)
    .setTitle(title.slice(0, 256))
    .setDescription(description || ' ');
  if (variables.thumbnail_url) embed.setImage(variables.thumbnail_url);
  const statsText = isVideoReport
    ? `Viewer count: ${variables.viewer_count}\n`
      + `Like count: ${variables.like_count}\n`
      + `Subscriber count: ${variables.subscriber_count}`
    : isTwitch
    ? update.contentType === 'live'
      ? `🎮 ${variables.game_name || 'Live on Twitch'}\n👀 Twitch viewers: ${variables.viewer_count} watching`
      : `▶️ Twitch video views: ${variables.viewer_count}`
    : isTikTok ? ''
      : `Viewer/Play count: ${variables.viewer_count}\n`
        + `Like count: ${variables.like_count}\n`
        + `Follower count: ${variables.follower_count}`;
  const supportText = isVideoReport ? '' : `${isTwitch ? '**GV GR Support**'
    : isYouTubeLive ? '**💚 YouTube LIVE Like Rating**' : '**GV GR like support**'}\n${variables.social_like_progress}`;
  const ratingText = [statsText, supportText, footer ? `-# ${footer.slice(0, 2048)}` : '']
    .filter(Boolean)
    .join('\n');
  embed.addFields({ name: variables.content_type, value: ratingText.slice(0, 1024) });
  const label = panel.buttonLabels[0]?.label
    || (isTwitch && update.contentType === 'live' ? 'Watch Live' : `Open on ${variables.platform}`);
  const linkButton = new ButtonBuilder()
    .setLabel(label)
    .setStyle(ButtonStyle.Link)
    .setURL(variables.content_url);
  if (panel.buttonLabels[0]?.emoji) linkButton.setEmoji(panel.buttonLabels[0].emoji);
  const actionButtons = [linkButton];
  const supportsLikes = !isVideoReport
    && (update.contentType !== 'live' || isYouTubeLive || isTwitch);
  if (supportsLikes) {
    const likeButtonSettings = getSocialLikeButtonSettings(
      db, update.platform, isYouTubeLive ? '💚' : undefined,
    );
    const likeButton = new ButtonBuilder()
      .setCustomId(`gv:social:like:${contentKey}`)
      .setEmoji(likeButtonSettings.emoji)
      .setStyle(isYouTubeLive ? ButtonStyle.Success : ButtonStyle.Primary);
    if (likeButtonSettings.label || isYouTubeLive) {
      likeButton.setLabel(likeButtonSettings.label || 'Like LIVE');
    }
    actionButtons.push(likeButton);
  }
  const actionRow = new ActionRowBuilder().addComponents(actionButtons);
  if (componentsV2 || ['youtube', 'tiktok', 'twitch'].includes(update.platform)) {
    const container = new ContainerBuilder().setAccentColor(accentColor);
    const authorTitle = `## ${title}`;
    if (variables.author_avatar) {
      container.addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(authorTitle))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(variables.author_avatar)));
    } else {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(authorTitle));
    }
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    if (description) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
    if (variables.thumbnail_url) {
      container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(variables.thumbnail_url),
      ));
    }
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(ratingText));
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addActionRowComponents(actionRow);
    return {
      flags: MessageFlags.IsComponentsV2,
      embeds: [],
      components: [container],
      allowedMentions: { parse: [] },
    };
  }
  return {
    embeds: [embed],
    components: [actionRow],
    allowedMentions: { parse: [] },
  };
}

function socialUpdatePreviewPayload(db, variables = {}, platform = 'youtube', panelKey = null) {
  const contentUrl = platform === 'twitch'
    ? 'https://www.twitch.tv/gvgr'
    : 'https://www.youtube.com/watch?v=preview';
  const isLivePreview = variables.content_type === 'LIVE'
    || (platform === 'twitch' && !variables.content_type);
  return socialUpdatePayload(db, {
    platform,
    contentId: 'preview',
    likeReward: getSocialLikeReward(db),
    contentUrl,
    contentTitle: variables.content_title || (isLivePreview ? 'Example livestream' : 'Example new video'),
    authorName: variables.author_name || 'GV GR Creator',
    authorAvatar: variables.author_avatar || 'https://cdn.discordapp.com/embed/avatars/0.png',
    thumbnailUrl: variables.thumbnail_url || 'https://placehold.co/1200x675/1F1F1F/FFFFFF.png?text=Stream+Preview',
    viewerCount: 1234,
    likeCount: 456,
    followerCount: 7890,
    gameName: variables.game_name || 'Greenville',
    contentType: isLivePreview ? 'live' : 'video',
    publishedAt: new Date().toISOString(),
    ...(panelKey ? { panelKey } : {}),
  });
}

async function postSocialUpdate(client, db, channel, update) {
  const destination = await client.channels.fetch(channel.destination_channel_id);
  if (!destination?.isTextBased() || !destination.send) {
    throw new Error(`Destination channel ${channel.destination_channel_id} is unavailable.`);
  }

  const likeReward = getSocialLikeReward(db);
  const supportsLikes = update.panelKey !== 'video_report'
    && (update.contentType !== 'live' || update.platform === 'youtube' || update.platform === 'twitch');
  const savedUpdate = !supportsLikes ? update : {
    ...update,
    likeReward,
    likeReply: getSocialLikeReply(db, update.platform, likeReward, update.contentType),
  };
  const eventId = savedUpdate.eventId ?? savedUpdate.contentId;
  const savedStreamPingRole = db.prepare('SELECT value FROM settings WHERE key = ?')
    .get('SOCIAL_STREAM_PING_ROLE_ID');
  const savedVideoPingRole = db.prepare('SELECT value FROM settings WHERE key = ?')
    .get('SOCIAL_YOUTUBE_VIDEO_PING_ROLE_ID');
  const streamPingRoleId = savedStreamPingRole
    ? JSON.parse(savedStreamPingRole.value)
    : channel.stream_ping_role_id;
  const videoPingRoleId = savedVideoPingRole
    ? JSON.parse(savedVideoPingRole.value)
    : channel.video_ping_role_id;
  const pingRoleId = update.platform === 'twitch'
    ? (update.contentType === 'live' ? streamPingRoleId : '')
    : update.platform === 'youtube'
      ? (update.contentType === 'live'
        ? streamPingRoleId
        : videoPingRoleId)
      : '';
  const payload = socialUpdatePayload(db, {
    ...savedUpdate,
    guildId: channel.guild_id,
  });
  if (pingRoleId) {
    payload.content = `<@&${pingRoleId}>`;
    payload.allowedMentions = { parse: [], roles: [pingRoleId] };
  }
  const message = await destination.send(payload);
  const now = new Date().toISOString();
  const refreshAt = update.contentType === 'live'
    ? new Date(Date.parse(now) + 15 * 60 * 1000).toISOString()
    : update.platform === 'youtube'
      ? new Date(Date.parse(now) + 60 * 60 * 1000).toISOString()
    : null;
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, content_key, content_json,
       channel_id, message_id, refresh_at, refreshed_at, posted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(guild_id, channel_key, content_id) DO NOTHING
  `).run(channel.guild_id, channel.channel_key, eventId, update.contentUrl,
    socialUpdateContentKey(eventId), JSON.stringify(savedUpdate), destination.id,
    message.id, refreshAt, now);
  db.prepare(`
    UPDATE social_channels SET last_content_id = ?, last_content_url = ?, last_checked_at = ?, updated_at = ?
    WHERE channel_key = ? AND guild_id = ?
  `).run(update.contentId, update.contentUrl, now, now, channel.channel_key, channel.guild_id);
  console.info(
    `Posted ${update.platform} update ${eventId} to Discord channel ${destination.id} (message ${message.id}).`,
  );
  return message;
}

async function refreshDueYouTubeCounters(client, db, channel, now = new Date().toISOString()) {
  const rows = db.prepare(`
    SELECT * FROM social_update_history
    WHERE guild_id = ? AND channel_key = ? AND refresh_at <= ? AND refreshed_at IS NULL
    ORDER BY refresh_at, posted_at
  `).all(channel.guild_id, channel.channel_key, now);
  if (!rows.length) return;

  let channelId;
  for (const row of rows) {
    try {
      const update = JSON.parse(row.content_json);
      if (process.env.YOUTUBE_API_KEY) {
        channelId ??= await resolveYouTubeChannelId(channel.channel_url);
      }
      const stats = await fetchYouTubeStats(update.contentId, channelId, { forceRefresh: true });
      const refreshedUpdate = {
        ...update,
        viewerCount: stats.viewerCount ?? update.viewerCount ?? null,
        likeCount: stats.likeCount ?? update.likeCount ?? null,
        followerCount: stats.followerCount ?? update.followerCount ?? null,
        authorAvatar: stats.authorAvatar || update.authorAvatar || channel.author_avatar_url,
        contentType: stats.contentType || update.contentType,
        thumbnailUrl: stats.thumbnailUrl || update.thumbnailUrl || '',
        thumbnailCacheKey: now,
      };
      const destination = await client.channels.fetch(row.channel_id);
      const message = destination?.isTextBased()
        ? await destination.messages.fetch(row.message_id)
        : null;
      if (!message) {
        db.prepare(`
          UPDATE social_update_history SET refreshed_at = ?
          WHERE guild_id = ? AND channel_key = ? AND content_id = ? AND refreshed_at IS NULL
        `).run(now, row.guild_id, row.channel_key, row.content_id);
        console.warn(`YouTube update ${row.content_id} could not be refreshed because its Discord message is missing.`);
        continue;
      }
      await message.edit(socialUpdatePayload(db, {
        ...refreshedUpdate,
        guildId: row.guild_id,
      }, {
        componentsV2: message.flags?.has?.(MessageFlags.IsComponentsV2) ?? false,
      }));
      if (refreshedUpdate.contentType === 'live') {
        db.prepare(`
          UPDATE social_update_history SET content_json = ?, refresh_at = ?
          WHERE guild_id = ? AND channel_key = ? AND content_id = ? AND refreshed_at IS NULL
        `).run(JSON.stringify(refreshedUpdate), new Date(Date.parse(now) + 15 * 60_000).toISOString(),
          row.guild_id, row.channel_key, row.content_id);
      } else {
        db.prepare(`
          UPDATE social_update_history SET refreshed_at = ?, content_json = ?
          WHERE guild_id = ? AND channel_key = ? AND content_id = ? AND refreshed_at IS NULL
        `).run(now, JSON.stringify(refreshedUpdate), row.guild_id, row.channel_key, row.content_id);
      }
    } catch (error) {
      if (error?.code === 10003 || error?.code === 10008) {
        db.prepare(`
          UPDATE social_update_history SET refreshed_at = ?
          WHERE guild_id = ? AND channel_key = ? AND content_id = ? AND refreshed_at IS NULL
        `).run(now, row.guild_id, row.channel_key, row.content_id);
        console.warn(`YouTube update ${row.content_id} can no longer be refreshed because its Discord message is missing.`);
      } else {
        console.error(`Could not refresh YouTube counters for ${channel.channel_name}:`, error.message);
      }
    }
  }
}

async function refreshDueTwitchCounters(client, db, channel, now = new Date().toISOString()) {
  const rows = db.prepare(`
    SELECT * FROM social_update_history
    WHERE guild_id = ? AND channel_key = ? AND refresh_at <= ? AND refreshed_at IS NULL
    ORDER BY refresh_at, posted_at
  `).all(channel.guild_id, channel.channel_key, now);
  if (!rows.length) return;
  let latest;
  try {
    latest = await fetchTwitchLatest(channel);
  } catch (error) {
    console.error(`Could not refresh Twitch live counters for ${channel.channel_name}:`, error.message);
    return;
  }
  if (!latest || latest.contentType !== 'live') {
    const endedAt = now;
    db.prepare(`
      UPDATE social_update_history SET refreshed_at = ?
      WHERE guild_id = ? AND channel_key = ? AND refreshed_at IS NULL
        AND content_json LIKE '%"contentType":"live"%'
        AND refresh_at <= ?
    `).run(endedAt, channel.guild_id, channel.channel_key, now);
    return;
  }
  for (const row of rows) {
    try {
      const update = JSON.parse(row.content_json);
      if (update.contentType !== 'live') continue;
      const destination = await client.channels.fetch(row.channel_id);
      const message = destination?.isTextBased()
        ? await destination.messages.fetch(row.message_id)
        : null;
      if (!message) {
        db.prepare(`
          UPDATE social_update_history SET refreshed_at = ?
          WHERE guild_id = ? AND channel_key = ? AND content_id = ? AND refreshed_at IS NULL
        `).run(now, row.guild_id, row.channel_key, row.content_id);
        continue;
      }
      const refreshedUpdate = {
        ...update,
        contentTitle: latest.contentTitle,
        thumbnailUrl: latest.thumbnailUrl || '',
        viewerCount: latest.viewerCount,
        publishedAt: latest.publishedAt || update.publishedAt,
        thumbnailCacheKey: now,
      };
      await message.edit(socialUpdatePayload(db, {
        ...refreshedUpdate,
        guildId: row.guild_id,
      }, {
        componentsV2: message.flags?.has?.(MessageFlags.IsComponentsV2) ?? false,
      }));
      db.prepare(`
        UPDATE social_update_history SET content_json = ?, refresh_at = ?
        WHERE guild_id = ? AND channel_key = ? AND content_id = ? AND refreshed_at IS NULL
      `).run(JSON.stringify(refreshedUpdate), new Date(Date.parse(now) + 15 * 60_000).toISOString(),
        row.guild_id, row.channel_key, row.content_id);
    } catch (error) {
      if (error?.code === 10003 || error?.code === 10008) {
        db.prepare(`
          UPDATE social_update_history SET refreshed_at = ?
          WHERE guild_id = ? AND channel_key = ? AND content_id = ? AND refreshed_at IS NULL
        `).run(now, row.guild_id, row.channel_key, row.content_id);
      } else {
        console.error(`Could not refresh Twitch live counters for ${channel.channel_name}:`, error.message);
      }
    }
  }
}

async function handleSocialLikeButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:social:like:([a-f0-9]{32})$/);
  if (!match) return null;
  const contentKey = match[1];
  const history = ctx.db.prepare(`
    SELECT content_json, channel_key, content_id FROM social_update_history
    WHERE guild_id = ? AND content_key = ?
  `).get(interaction.guildId, contentKey);
  if (!history) {
    return interaction.reply({ content: 'This social update is no longer available.', ephemeral: true });
  }
  let update;
  try { update = JSON.parse(history.content_json); }
  catch {
    return interaction.reply({ content: 'This social update could not be opened.', ephemeral: true });
  }
  if (!['youtube', 'tiktok', 'twitch'].includes(update.platform)) {
    return interaction.reply({ content: 'This social update does not support likes.', ephemeral: true });
  }
  if (update.panelKey === 'video_report') {
    return interaction.reply({ content: 'Video Reports no longer have a rating button.', ephemeral: true });
  }
  const reward = Number.isSafeInteger(update.likeReward) && update.likeReward >= 1
    && update.likeReward <= 1_000_000_000
    ? update.likeReward
    : defaultSocialLikeReward;

  await interaction.deferReply({ ephemeral: true });
  const now = new Date().toISOString();
  let result;
  try {
    result = ctx.db.transaction(() => {
      const existing = ctx.db.prepare(`
        SELECT 1 FROM social_likes
        WHERE guild_id = ? AND content_key = ? AND user_id = ?
      `).get(interaction.guildId, contentKey, interaction.user.id);
      if (existing) return { alreadyLiked: true };
      const economy = require('./economy');
      const account = economy.ensureEconomyAccount(ctx.db, interaction.user.id, now);
      const walletAfter = account.wallet_balance + reward;
      const lifetimeAfter = account.lifetime_earnings + reward;
      if (!Number.isSafeInteger(walletAfter) || !Number.isSafeInteger(lifetimeAfter)) {
        throw new Error('This reward would exceed the safe account balance limit.');
      }
      ctx.db.prepare(`
        UPDATE economy_accounts SET wallet_balance = ?, lifetime_earnings = ?
        WHERE user_id = ?
      `).run(walletAfter, lifetimeAfter, interaction.user.id);
      ctx.db.prepare(`
        INSERT INTO social_likes
          (guild_id, content_key, user_id, amount, liked_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(interaction.guildId, contentKey, interaction.user.id, reward, now);
      economy.recordEconomyTransaction(ctx.db, {
        userId: interaction.user.id,
        type: 'social_like_reward',
        amount: reward,
        walletAfter,
        bankAfter: account.bank_balance,
        description: `${update.platform} ${update.contentType === 'live' ? 'stream' : 'video'} like reward`,
        metadata: { contentKey, platform: update.platform },
        idempotencyKey: `social_like:${interaction.guildId}:${contentKey}:${interaction.user.id}`,
        now,
      });
      return { alreadyLiked: false, walletAfter };
    })();
  } catch (error) {
    console.error(`Could not record ${update.platform} like ${contentKey}:`, error);
    return interaction.editReply({
      content: 'I could not record your like or reward. Please try again later.',
    });
  }
  if (result.alreadyLiked) {
    return interaction.editReply({ content: 'You already liked this update.' });
  }
  let countRefreshFailed = false;
  try {
    update = await refreshSocialCountersForLike(ctx.db, history, interaction.guildId, contentKey, update);
  } catch (error) {
    countRefreshFailed = true;
    console.error(`Could not refresh ${update.platform} counters ${contentKey}:`, error.message);
  }
  try {
    await interaction.message.edit(socialUpdatePayload(ctx.db, {
      ...update,
      guildId: interaction.guildId,
    }, {
      componentsV2: interaction.message.flags?.has?.(MessageFlags.IsComponentsV2) ?? false,
    }));
  } catch (error) {
    console.error(`Could not refresh ${update.platform} like progress ${contentKey}:`, error);
  }
  const reply = update.likeReply
    || getSocialLikeReply(ctx.db, update.platform, reward, update.contentType);
  return interaction.editReply({
    content: `${reply}\n**Wallet:** ${result.walletAfter.toLocaleString('en-US')} Dollars${countRefreshFailed ? '\nCounts could not be refreshed right now.' : ''}`,
  });
}

async function refreshSocialCountersForLike(db, history, guildId, contentKey, update, now = new Date()) {
  if (!['youtube', 'twitch'].includes(update.platform)) return update;
  if (update.platform === 'youtube' && !process.env.YOUTUBE_API_KEY) return update;
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const cutoffIso = new Date(nowDate.getTime() - 60_000).toISOString();
  const claimed = db.prepare(`
    UPDATE social_update_history SET counter_refreshed_at = ?
    WHERE guild_id = ? AND content_key = ?
      AND (counter_refreshed_at IS NULL OR counter_refreshed_at <= ?)
  `).run(nowIso, guildId, contentKey, cutoffIso);
  if (!claimed.changes) return update;

  let stats;
  if (update.platform === 'youtube') {
    const channel = db.prepare(`
      SELECT channel_url FROM social_channels WHERE guild_id = ? AND channel_key = ?
    `).get(guildId, history.channel_key);
    if (!channel) throw new Error('The configured YouTube channel for this update is unavailable.');
    const channelId = await resolveYouTubeChannelId(channel.channel_url);
    stats = await fetchYouTubeStats(update.contentId, channelId, { forceRefresh: true });
  } else {
    const channel = db.prepare(`
      SELECT * FROM social_channels WHERE guild_id = ? AND channel_key = ? AND platform = 'twitch'
    `).get(guildId, history.channel_key);
    if (!channel) throw new Error('The configured Twitch channel for this update is unavailable.');
    const latest = await fetchTwitchLatest(channel);
    if (!latest || latest.contentId !== update.contentId) return update;
    stats = latest;
  }
  const refreshed = {
    ...update,
    viewerCount: stats.viewerCount ?? update.viewerCount ?? null,
    likeCount: stats.likeCount ?? update.likeCount ?? null,
    followerCount: stats.followerCount ?? update.followerCount ?? null,
  };
  db.prepare(`
    UPDATE social_update_history SET content_json = ?
    WHERE guild_id = ? AND content_key = ?
  `).run(JSON.stringify(refreshed), guildId, contentKey);
  return refreshed;
}

async function handleSocialOpenButton(interaction, ctx) {
  const match = interaction.customId.match(/^gv:social:open:youtube:([a-f0-9]{32})$/);
  if (!match) return null;
  const history = ctx.db.prepare(`
    SELECT content_json FROM social_update_history
    WHERE guild_id = ? AND content_key = ?
  `).get(interaction.guildId, match[1]);
  if (!history) {
    return interaction.reply({ content: 'This YouTube update is no longer available.', ephemeral: true });
  }
  let update;
  try { update = JSON.parse(history.content_json); }
  catch {
    return interaction.reply({ content: 'This YouTube update could not be opened.', ephemeral: true });
  }
  const label = require('./panelEditor').getPanelEditorConfig(ctx.db, 'social_update')
    .buttonLabels[0]?.label || 'Open on YouTube';
  return interaction.reply({
    content: 'Open the YouTube update:',
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel(label)
        .setStyle(ButtonStyle.Link)
        .setURL(update.contentUrl),
    )],
    ephemeral: true,
  });
}

async function processSocialUpdates(client, db) {
  const channels = db.prepare(`
    SELECT * FROM social_channels WHERE enabled = 1 ORDER BY last_checked_at ASC
  `).all();
  let posted = 0;
  let failed = 0;
  for (const channel of channels) {
    try {
      if (channel.platform === 'youtube') {
        await refreshDueYouTubeCounters(client, db, channel);
      }
      if (channel.platform === 'twitch') {
        await refreshDueTwitchCounters(client, db, channel);
      }
      const update = channel.platform === 'youtube'
        ? await fetchYouTubeLatest(channel.channel_url, channel.author_avatar_url)
        : channel.platform === 'tiktok'
          ? await fetchTikTokLatestForChannel(db, channel)
          : await fetchTwitchLatest(channel);
      const now = new Date().toISOString();
      if (!update) {
        db.prepare(`
          UPDATE social_channels SET last_checked_at = ?, updated_at = ?
          WHERE channel_key = ? AND guild_id = ?
        `).run(now, now, channel.channel_key, channel.guild_id);
        continue;
      }
      const history = db.prepare(`
        SELECT content_id, content_json FROM social_update_history
        WHERE guild_id = ? AND channel_key = ? AND content_id = ?
      `).get(channel.guild_id, channel.channel_key, update.contentId);
      if (history) {
        const previousUpdate = JSON.parse(history.content_json);
        if (update.contentType === 'live' && previousUpdate.contentType !== 'live') {
          const liveEventId = `${update.contentId}:live`;
          const liveHistory = db.prepare(`
            SELECT 1 FROM social_update_history
            WHERE guild_id = ? AND channel_key = ? AND content_id = ?
          `).get(channel.guild_id, channel.channel_key, liveEventId);
          if (!liveHistory) {
            await postSocialUpdate(client, db, channel, { ...update, eventId: liveEventId });
            posted += 1;
            continue;
          }
        }
        if (channel.platform === 'youtube') {
          logUnchangedYouTubeUpdate(channel, update);
        }
        db.prepare(`
          UPDATE social_channels SET last_content_id = ?, last_content_url = ?, last_checked_at = ?, updated_at = ?
          WHERE channel_key = ? AND guild_id = ?
        `).run(update.contentId, update.contentUrl, now, now, channel.channel_key, channel.guild_id);
        continue;
      }

      if (update.contentId === channel.last_content_id && !history) {
        if (channel.platform === 'twitch') {
          db.prepare(`
            UPDATE social_channels SET last_content_url = ?, last_checked_at = ?, updated_at = ?
            WHERE channel_key = ? AND guild_id = ?
          `).run(update.contentUrl, now, now, channel.channel_key, channel.guild_id);
          continue;
        }
        await postSocialUpdate(client, db, channel, update);
        posted += 1;
        continue;
      }

      await postSocialUpdate(client, db, channel, update);
      posted += 1;
    } catch (error) {
      failed += 1;
      if (channel.platform === 'tiktok') logTikTokFailure(channel, error);
      else if (channel.platform === 'twitch') logTwitchFailure(channel, error);
      else console.error(`Social update check failed for ${channel.channel_name}:`, error.message);
    }
  }
  return { posted, failed };
}

function socialChannelModal(platform) {
  const fields = [
    ['channel-url', 'Channel URL', 512, ''],
    ['channel-name', 'Channel name', 100, ''],
    ['destination-channel', 'Destination channel ID', 20, ''],
    ['avatar-url', 'Channel profile image URL (optional)', 512, ''],
    ['ping-roles', 'Ping roles: stream|YouTube video (optional)', 100, ''],
  ];
  const modal = new ModalBuilder()
    .setCustomId(`mgmt:social:modal:add:${platform}`)
    .setTitle(`Add ${socialPlatformLabel(platform)} Channel`);
  for (const [id, label, maxLength] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(TextInputStyle.Short)
      .setRequired(!['channel-id', 'avatar-url', 'ping-roles'].includes(id))
      .setMaxLength(maxLength);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}

function socialPingRolesModal() {
  return new ModalBuilder()
    .setCustomId('mgmt:social:modal:ping_roles')
    .setTitle('Edit Social Ping Roles')
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('stream-role').setLabel('YouTube/Twitch stream role ID (blank removes)')
        .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20)),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId('video-role').setLabel('YouTube video ping role ID (blank removes)')
        .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(20)),
    );
}

function manualSocialModal() {
  const fields = [
    ['destination-channel', 'Destination channel ID', 20, ''],
    ['platform', 'Platform (youtube/tiktok/twitch)', 12, 'youtube'],
    ['author', 'Creator/account name', 100, ''],
    ['title', 'Video/live title', 200, ''],
    ['metadata', 'URL|thumbnail|avatar|viewers|likes|followers', 1500, ''],
  ];
  const modal = new ModalBuilder()
    .setCustomId('mgmt:social:modal:manual')
    .setTitle('Post a Social Update');
  for (const [id, label, maxLength, value] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(maxLength);
    if (value) input.setValue(value);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}

function socialDashboardPayload(db, guildId) {
  const channels = getSocialChannels(db, guildId);
  const hasGlobalStreamRole = Boolean(db.prepare('SELECT 1 FROM settings WHERE key = ?')
    .get('SOCIAL_STREAM_PING_ROLE_ID'));
  const hasGlobalVideoRole = Boolean(db.prepare('SELECT 1 FROM settings WHERE key = ?')
    .get('SOCIAL_YOUTUBE_VIDEO_PING_ROLE_ID'));
  const channelDescription = channels.length
    ? channels.map((channel) => {
      const streamPing = !hasGlobalStreamRole && channel.stream_ping_role_id
        ? ` • Stream ping <@&${channel.stream_ping_role_id}>` : '';
      const videoPing = !hasGlobalVideoRole && channel.video_ping_role_id
        ? ` • Video ping <@&${channel.video_ping_role_id}>` : '';
      return `**${channel.channel_name}** • ${channel.platform}\n<${channel.channel_url}> → <#${channel.destination_channel_id}>${streamPing}${videoPing}`;
    }).join('\n\n')
    : 'No YouTube, TikTok, or Twitch channels are configured.';
  const streamRole = getConfigValue(db, 'SOCIAL_STREAM_PING_ROLE_ID') || 'Not set';
  const videoRole = getConfigValue(db, 'SOCIAL_YOUTUBE_VIDEO_PING_ROLE_ID') || 'Not set';
  const embed = {
    color: config.EMBED_COLORS.info,
    title: '📡 GV GR • SOCIAL UPDATE CHANNELS',
    description: `**Global stream ping:** ${streamRole === 'Not set' ? streamRole : `<@&${streamRole}>`}\n**Global YouTube video ping:** ${videoRole === 'Not set' ? videoRole : `<@&${videoRole}>`}\n\n${channelDescription}`,
  };
  const components = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:social:add:youtube').setLabel('Add YouTube').setEmoji('▶️').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('mgmt:social:add:tiktok').setLabel('Add TikTok').setEmoji('🎵').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('mgmt:social:add:twitch').setLabel('Add Twitch').setEmoji('🟣').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:social:post').setLabel('Manual Post').setEmoji('📣').setStyle(ButtonStyle.Success),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:social:editor:youtube').setLabel('Edit YouTube Panel').setEmoji('🎨').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:social:editor:tiktok').setLabel('Edit TikTok Panel').setEmoji('🎨').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:social:editor:twitch').setLabel('Edit Twitch Panel').setEmoji('🎨').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:social:list').setLabel('Refresh Channel List').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:social:ping_roles').setLabel('Edit Ping Roles').setEmoji('🔔').setStyle(ButtonStyle.Primary),
    ),
  ];
  const removableChannels = channels.slice(0, 15);
  for (let index = 0; index < removableChannels.length; index += 5) {
    const removeButtons = removableChannels.slice(index, index + 5).map((channel) => (
      new ButtonBuilder()
        .setCustomId(`mgmt:social:remove:${channel.channel_key}`)
        .setLabel(`Remove ${channel.channel_name}`.slice(0, 80))
        .setStyle(ButtonStyle.Danger)
    ));
    components.push(new ActionRowBuilder().addComponents(...removeButtons));
  }
  if (channels.length > removableChannels.length) {
    embed.description += '\n\nMore than 15 channels are configured. Remove additional ones with `/social remove channel-key` (key: `/social list`).';
  }
  return {
    embeds: [embed],
    components,
    ephemeral: true,
  };
}

async function openSocialDashboard(interaction, ctx) {
  if (!await ensureManagement(interaction, ctx.db)) return;
  const payload = socialDashboardPayload(ctx.db, interaction.guildId);
  if (interaction.isChatInputCommand?.() || typeof interaction.update !== 'function') {
    return interaction.reply(payload);
  }
  return interaction.update(payload);
}

async function handleSocialManagementButton(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:social:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (['mgmt:social:add:youtube', 'mgmt:social:add:tiktok', 'mgmt:social:add:twitch']
    .includes(interaction.customId)) {
    const platform = interaction.customId.slice('mgmt:social:add:'.length);
    return interaction.showModal(socialChannelModal(platform));
  }
  if (interaction.customId === 'mgmt:social:post') {
    return interaction.showModal(manualSocialModal());
  }
  if (interaction.customId === 'mgmt:social:ping_roles') {
    return interaction.showModal(socialPingRolesModal());
  }
  if (['mgmt:social:editor:youtube', 'mgmt:social:editor:tiktok', 'mgmt:social:editor:twitch']
    .includes(interaction.customId)) {
    const platform = interaction.customId.slice('mgmt:social:editor:'.length);
    const panelKey = platform === 'twitch' ? 'social_update_twitch'
      : platform === 'tiktok' ? 'social_update_tiktok' : 'social_update';
    return require('./panelEditor').openPanelEditorForPanel(interaction, ctx, panelKey);
  }
  if (interaction.customId === 'mgmt:social:list') {
    return interaction.update(socialDashboardPayload(ctx.db, interaction.guildId));
  }
  const remove = interaction.customId.match(/^mgmt:social:remove:([a-f0-9]{32})$/);
  if (remove) {
    removeSocialChannel(ctx.db, interaction.guildId, remove[1]);
    return interaction.update(socialDashboardPayload(ctx.db, interaction.guildId));
  }
  return interaction.reply({ content: 'This social update control is not recognized.', ephemeral: true });
}

async function handleSocialManagementModal(interaction, ctx) {
  if (!interaction.customId.startsWith('mgmt:social:modal:')) return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  if (interaction.customId.startsWith('mgmt:social:modal:add:')) {
    const platform = interaction.customId.slice('mgmt:social:modal:add:'.length);
    if (!['youtube', 'tiktok', 'twitch'].includes(platform)) {
      return interaction.reply({ content: 'Choose YouTube, TikTok, or Twitch.', ephemeral: true });
    }
    const channelUrl = interaction.fields.getTextInputValue('channel-url').trim();
    const channelName = interaction.fields.getTextInputValue('channel-name').trim();
    const destinationChannelId = interaction.fields.getTextInputValue('destination-channel').trim();
    const authorAvatarUrl = interaction.fields.getTextInputValue('avatar-url')?.trim() ?? '';
    const pingParts = interaction.fields.getTextInputValue('ping-roles')?.trim().split('|').map((value) => value.trim()) ?? [];
    const streamPingRoleId = pingParts[0] || '';
    const videoPingRoleId = pingParts[1] || '';
    try {
      addSocialChannel(ctx.db, interaction.guildId, platform, channelUrl, channelName,
        destinationChannelId, '', authorAvatarUrl, streamPingRoleId, videoPingRoleId);
      return interaction.reply({
        content: `${socialPlatformLabel(platform)} channel added. Automatic checks run every 30 seconds; platform publishing delays may still apply.`,
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  if (interaction.customId === 'mgmt:social:modal:ping_roles') {
    const streamRoleId = interaction.fields.getTextInputValue('stream-role').trim();
    const videoRoleId = interaction.fields.getTextInputValue('video-role').trim();
    if (streamRoleId && !validId(streamRoleId)) {
      return interaction.reply({ content: 'Enter a valid stream ping role ID or leave it blank.', ephemeral: true });
    }
    if (videoRoleId && !validId(videoRoleId)) {
      return interaction.reply({ content: 'Enter a valid YouTube video ping role ID or leave it blank.', ephemeral: true });
    }
    setConfigValue(ctx.db, 'SOCIAL_STREAM_PING_ROLE_ID', streamRoleId);
    setConfigValue(ctx.db, 'SOCIAL_YOUTUBE_VIDEO_PING_ROLE_ID', videoRoleId);
    return interaction.reply({ content: 'Global social stream and YouTube video ping roles updated.', ephemeral: true });
  }
  if (interaction.customId === 'mgmt:social:modal:manual') {
    const platform = interaction.fields.getTextInputValue('platform').trim().toLowerCase();
    const destinationChannelId = interaction.fields.getTextInputValue('destination-channel').trim();
    const authorName = interaction.fields.getTextInputValue('author').trim();
    const contentTitle = interaction.fields.getTextInputValue('title').trim();
    const metadata = interaction.fields.getTextInputValue('metadata').split('|').map((value) => value.trim());
    const [contentUrl, thumbnailUrl, authorAvatar, viewerCount, likeCount, followerCount] = metadata;
    if (!['youtube', 'tiktok', 'twitch'].includes(platform) || !validId(destinationChannelId)
      || !/^https:\/\//i.test(contentUrl)) {
      return interaction.reply({ content: 'Enter youtube, tiktok, or twitch, a valid channel ID, and a valid HTTPS content URL.', ephemeral: true });
    }
    const channel = {
      guild_id: interaction.guildId,
      channel_key: 'manual',
      destination_channel_id: destinationChannelId,
    };
    try {
      await postSocialUpdate(interaction.client, ctx.db, channel, {
        platform,
        contentId: contentUrl,
        contentUrl,
        contentTitle,
        authorName,
        authorAvatar,
        thumbnailUrl,
        viewerCount: parseCount(viewerCount),
        likeCount: parseCount(likeCount),
        followerCount: parseCount(followerCount),
        contentType: 'video',
        publishedAt: '',
      });
      return interaction.reply({ content: 'The manual social update was posted.', ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: `I could not post the social update: ${error.message}`, ephemeral: true });
    }
  }
  return interaction.reply({ content: 'This social update form is not recognized.', ephemeral: true });
}

async function handleSocialCommand(interaction, ctx) {
  if (interaction.commandName !== 'social') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'panel') return openSocialDashboard(interaction, ctx);
  if (subcommand === 'list') {
    const channels = getSocialChannels(ctx.db, interaction.guildId);
    return interaction.reply({
      content: channels.length
        ? channels.map((channel) => `\`${channel.channel_key}\` • ${channel.channel_name} • ${channel.platform} → <#${channel.destination_channel_id}>`).join('\n')
        : 'No social channels are configured.',
      ephemeral: true,
    });
  }
  if (subcommand === 'remove') {
    const removed = removeSocialChannel(ctx.db, interaction.guildId,
      interaction.options.getString('channel-key', true));
    return interaction.reply({ content: removed ? 'Social channel removed.' : 'That social channel was not found.', ephemeral: true });
  }
  if (subcommand === 'connect-tiktok') {
    try {
      const channelKey = interaction.options.getString('channel-key', true);
      const url = createTikTokAuthorizationUrl(
        ctx.db, interaction.guildId, interaction.user.id, channelKey,
      );
      return interaction.reply({
        content: 'Connect the TikTok account that matches your configured TikTok channel. The bot requests access to its public profile and public videos only.',
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setLabel('Authorize TikTok')
            .setStyle(ButtonStyle.Link)
            .setURL(url),
        )],
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  if (subcommand === 'add') {
    try {
      const channelKey = addSocialChannel(
        ctx.db,
        interaction.guildId,
        interaction.options.getString('platform', true),
        interaction.options.getString('url', true),
        interaction.options.getString('name', true),
        interaction.options.getChannel('channel', true).id,
        '',
        interaction.options.getString('avatar-url') ?? '',
        interaction.options.getRole('stream-ping-role')?.id ?? '',
        interaction.options.getRole('video-ping-role')?.id ?? '',
      );
      return interaction.reply({ content: `Social channel added: \`${channelKey}\``, ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  return interaction.reply({ content: 'This social command is not available.', ephemeral: true });
}

async function handleVideoReportCommand(interaction, ctx) {
  if (interaction.commandName !== 'video-report') return null;
  if (!await ensureManagement(interaction, ctx.db)) return;
  const channelKey = interaction.options.getString('channel-key');
  const channel = channelKey
    ? ctx.db.prepare(`
      SELECT * FROM social_channels
      WHERE guild_id = ? AND channel_key = ? AND platform = 'youtube'
    `).get(interaction.guildId, channelKey)
    : ctx.db.prepare(`
      SELECT * FROM social_channels
      WHERE guild_id = ? AND platform = 'youtube'
      ORDER BY created_at DESC, channel_key LIMIT 1
    `).get(interaction.guildId);
  if (!channel) {
    return interaction.reply({
      content: 'That YouTube channel was not found. Check the key with `/social list`.',
      ephemeral: true,
    });
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const videoUrl = interaction.options.getString('video-url');
    const update = videoUrl
      ? await fetchYouTubeVideoByUrl(videoUrl)
      : await fetchYouTubeLatest(channel.channel_url, channel.author_avatar_url, { forceRefreshStats: true });
    update.authorAvatar ||= channel.author_avatar_url || '';
    update.eventId = `${update.contentId}:report:${randomUUID()}`;
    update.panelKey = 'video_report';
    await postSocialUpdate(interaction.client, ctx.db, channel, update);
    const warning = update.statsUnavailableReason
      ? ` Counts may show as unavailable: ${update.statsUnavailableReason}`
      : '';
    return interaction.editReply({ content: `YouTube Video Report posted to <#${channel.destination_channel_id}>.${warning}` });
  } catch (error) {
    console.error(`Could not create YouTube Video Report for ${channel.channel_name}:`, error);
    return interaction.editReply({ content: `I could not create the Video Report: ${error.message}` });
  }
}

async function handleVideoReportAutocomplete(interaction, ctx) {
  if (interaction.commandName !== 'video-report' || interaction.options.getFocused(true).name !== 'channel-key') return null;
  const query = interaction.options.getFocused().toLocaleLowerCase();
  const channels = ctx.db.prepare(`
    SELECT channel_key, channel_name FROM social_channels
    WHERE guild_id = ? AND platform = 'youtube'
    ORDER BY created_at DESC, channel_key LIMIT 100
  `).all(interaction.guildId)
    .filter((channel) => `${channel.channel_name} ${channel.channel_key}`.toLocaleLowerCase().includes(query))
    .slice(0, 25);
  return interaction.respond(channels.map((channel) => ({
    name: `${channel.channel_name} (${channel.channel_key})`.slice(0, 100),
    value: channel.channel_key,
  })));
}

module.exports = {
  addSocialChannel,
  fetchTikTokLatest,
  fetchYouTubeLatest,
  fetchYouTubeVideoByUrl,
  handleSocialCommand,
  handleVideoReportCommand,
  handleVideoReportAutocomplete,
  refreshSocialCountersForLike,
  handleSocialLikeButton,
  handleSocialOpenButton,
  handleSocialManagementButton,
  handleSocialManagementModal,
  openSocialDashboard,
  removeSocialChannel,
  processSocialUpdates,
  socialDashboardPayload,
  socialUpdateContentKey,
  socialUpdatePayload,
  socialUpdatePreviewPayload,
};
