const tokenEndpoint = 'https://id.twitch.tv/oauth2/token';
const apiEndpoint = 'https://api.twitch.tv/helix/';
const requestTimeoutMs = 12_000;

let tokenCache = null;
let tokenRequest = null;

function getTwitchAppConfig(env = process.env) {
  const clientId = env.TWITCH_CLIENT_ID?.trim();
  const clientSecret = env.TWITCH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('Configure TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in Railway before adding Twitch.');
  }
  return { clientId, clientSecret };
}

async function fetchJson(url, options, fetchImpl, operation) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
  timeout.unref?.();
  try {
    const response = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`${operation} returned invalid JSON.`);
    }
    if (!payload || typeof payload !== 'object') {
      throw new Error(`${operation} returned an invalid response.`);
    }
    if (!response.ok) {
      throw new Error(`${operation} failed: ${payload.message || payload.error || `HTTP ${response.status}`}`);
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

async function getTwitchAppAccessToken({ env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const app = getTwitchAppConfig(env);
  if (tokenCache?.clientId === app.clientId && tokenCache.expiresAt > now + 60_000) {
    return tokenCache.accessToken;
  }
  if (tokenRequest?.clientId === app.clientId) return tokenRequest.promise;

  const request = (async () => {
    const url = new URL(tokenEndpoint);
    url.search = new URLSearchParams({
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: 'client_credentials',
    }).toString();
    const payload = await fetchJson(url, { method: 'POST' }, fetchImpl, 'Twitch token request');
    if (!payload.access_token || !Number.isFinite(Number(payload.expires_in))) {
      throw new Error('Twitch token response omitted the access token or expiry.');
    }
    tokenCache = {
      clientId: app.clientId,
      accessToken: payload.access_token,
      expiresAt: now + Number(payload.expires_in) * 1000,
    };
    return tokenCache.accessToken;
  })();
  tokenRequest = { clientId: app.clientId, promise: request };
  try {
    return await request;
  } finally {
    if (tokenRequest?.promise === request) tokenRequest = null;
  }
}

async function fetchTwitchApi(path, params, {
  env = process.env,
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const app = getTwitchAppConfig(env);
  const accessToken = await getTwitchAppAccessToken({ env, fetchImpl, now });
  const url = new URL(path, apiEndpoint);
  url.search = new URLSearchParams(params).toString();
  const payload = await fetchJson(url, {
    headers: {
      'Client-Id': app.clientId,
      authorization: `Bearer ${accessToken}`,
    },
  }, fetchImpl, `Twitch ${path.split('/').filter(Boolean).at(-1)} request`);
  if (!Array.isArray(payload.data)) {
    throw new Error(`Twitch ${path.split('/').filter(Boolean).at(-1)} response did not include data.`);
  }
  return payload.data;
}

function twitchLoginFromUrl(channelUrl) {
  let url;
  try {
    url = new URL(channelUrl);
  } catch {
    throw new Error('Enter a valid Twitch channel URL.');
  }
  if (url.protocol !== 'https:' || !['twitch.tv', 'www.twitch.tv'].includes(url.hostname.toLowerCase())) {
    throw new Error('Enter a Twitch channel URL such as https://www.twitch.tv/channelname.');
  }
  const match = url.pathname.match(/^\/([a-z0-9_]{1,25})\/?$/i);
  if (!match) {
    throw new Error('Use a Twitch channel URL, not a video, clip, or dashboard link.');
  }
  return match[1];
}

function parseTwitchCount(value) {
  const count = Number(value);
  return value !== undefined && value !== null && Number.isSafeInteger(count) && count >= 0
    ? count
    : null;
}

function thumbnailUrl(value) {
  return String(value ?? '')
    .replaceAll('{width}', '1280')
    .replaceAll('{height}', '720');
}

async function fetchTwitchLatest(channel, options = {}) {
  const login = twitchLoginFromUrl(channel.channel_url);
  const users = await fetchTwitchApi('users', { login }, options);
  const user = users[0];
  if (!user?.id) throw new Error(`Twitch channel "${login}" was not found.`);

  const userOptions = { user_id: user.id };
  const streams = await fetchTwitchApi('streams', userOptions, options);
  const stream = streams[0];
  if (stream) {
    return {
      platform: 'twitch',
      contentId: String(stream.id),
      contentUrl: `https://www.twitch.tv/${user.login || login}`,
      contentTitle: stream.title || 'Live on Twitch',
      authorName: user.display_name || channel.channel_name || login,
      authorAvatar: channel.author_avatar_url || user.profile_image_url || '',
      thumbnailUrl: thumbnailUrl(stream.thumbnail_url),
      viewerCount: parseTwitchCount(stream.viewer_count),
      likeCount: null,
      followerCount: null,
      gameName: stream.game_name || '',
      publishedAt: stream.started_at || '',
      contentType: 'live',
    };
  }

  const videos = await fetchTwitchApi('videos', {
    ...userOptions,
    type: 'archive',
    first: '1',
  }, options);
  const video = videos[0];
  if (!video?.id) return null;
  return {
    platform: 'twitch',
    contentId: String(video.id),
    contentUrl: video.url || `https://www.twitch.tv/${user.login || login}/video/${video.id}`,
    contentTitle: video.title || 'Twitch video',
    authorName: user.display_name || channel.channel_name || login,
    authorAvatar: channel.author_avatar_url || user.profile_image_url || '',
    thumbnailUrl: thumbnailUrl(video.thumbnail_url),
    viewerCount: parseTwitchCount(video.view_count),
    likeCount: null,
    followerCount: null,
    gameName: video.game_name || '',
    streamId: video.stream_id || '',
    publishedAt: video.created_at || '',
    contentType: 'video',
  };
}

module.exports = {
  fetchTwitchLatest,
  getTwitchAppAccessToken,
  getTwitchAppConfig,
  twitchLoginFromUrl,
};
