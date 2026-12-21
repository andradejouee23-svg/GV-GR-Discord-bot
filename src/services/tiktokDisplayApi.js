const {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} = require('node:crypto');
const { createServer } = require('node:http');

const authorizationUrl = 'https://www.tiktok.com/v2/auth/authorize/';
const tokenUrl = 'https://open.tiktokapis.com/v2/oauth/token/';
const apiBaseUrl = 'https://open.tiktokapis.com/v2/';
const callbackPath = '/tiktok/oauth/callback';
const stateLifetimeMs = 10 * 60 * 1000;
const requestTimeoutMs = 12_000;

function getTikTokAppConfig(env = process.env) {
  const missing = ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'TIKTOK_REDIRECT_URI',
    'TIKTOK_TOKEN_ENCRYPTION_KEY'].filter((key) => !env[key]?.trim());
  if (missing.length) {
    throw new Error(`Configure ${missing.join(', ')} in Railway before connecting TikTok.`);
  }
  const redirectUri = new URL(env.TIKTOK_REDIRECT_URI);
  if (redirectUri.pathname !== callbackPath || redirectUri.search || redirectUri.hash
    || (redirectUri.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(redirectUri.hostname))) {
    throw new Error(`TIKTOK_REDIRECT_URI must be an HTTPS URL ending in ${callbackPath}.`);
  }
  const encryptionKey = Buffer.from(env.TIKTOK_TOKEN_ENCRYPTION_KEY.trim(), 'base64');
  if (encryptionKey.length !== 32) {
    throw new Error('TIKTOK_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
  return {
    clientKey: env.TIKTOK_CLIENT_KEY.trim(),
    clientSecret: env.TIKTOK_CLIENT_SECRET.trim(),
    redirectUri: redirectUri.toString(),
    encryptionKey,
  };
}

function encryptToken(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'),
    encrypted.toString('base64')].join('.');
}

function decryptToken(value, key) {
  const [version, ivText, tagText, encryptedText] = String(value).split('.');
  if (version !== 'v1' || !ivText || !tagText || !encryptedText) {
    throw new Error('Stored TikTok token has an unsupported encrypted format.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivText, 'base64'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedText, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function createTikTokAuthorizationUrl(db, guildId, userId, channelKey, {
  env = process.env,
  now = new Date(),
} = {}) {
  const app = getTikTokAppConfig(env);
  const channel = db.prepare(`
    SELECT channel_key FROM social_channels
    WHERE channel_key = ? AND guild_id = ? AND platform = 'tiktok' AND enabled = 1
  `).get(channelKey, guildId);
  if (!channel) throw new Error('Choose an enabled TikTok channel from /social list first.');
  const state = randomBytes(32).toString('hex');
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + stateLifetimeMs).toISOString();
  db.prepare('DELETE FROM tiktok_oauth_states WHERE expires_at <= ?').run(createdAt);
  db.prepare(`
    INSERT INTO tiktok_oauth_states (state, guild_id, channel_key, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(state, guildId, channelKey, userId, expiresAt, createdAt);
  const url = new URL(authorizationUrl);
  url.search = new URLSearchParams({
    client_key: app.clientKey,
    response_type: 'code',
    scope: 'user.info.basic,video.list',
    redirect_uri: app.redirectUri,
    state,
  }).toString();
  return url.toString();
}

function consumeTikTokOAuthState(db, state, now = new Date()) {
  if (typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state)) return null;
  return db.transaction(() => {
    const row = db.prepare(`
      SELECT * FROM tiktok_oauth_states WHERE state = ? AND expires_at > ?
    `).get(state, now.toISOString());
    db.prepare('DELETE FROM tiktok_oauth_states WHERE state = ?').run(state);
    return row ?? null;
  })();
}

async function fetchTikTokJson(url, options, fetchImpl, operation) {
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
    const apiError = payload.error;
    const errorCode = typeof apiError === 'string' ? apiError : apiError?.code;
    if (!response.ok || (errorCode && errorCode !== 'ok')) {
      const detail = (typeof apiError === 'string' ? payload.error_description : apiError?.message)
        || errorCode || `HTTP ${response.status}`;
      throw new Error(`${operation} failed: ${detail}`);
    }
    return payload.data ?? payload;
  } finally {
    clearTimeout(timeout);
  }
}

async function requestTikTokToken(form, app, fetchImpl) {
  const data = await fetchTikTokJson(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...form,
      client_key: app.clientKey,
      client_secret: app.clientSecret,
    }),
  }, fetchImpl, 'TikTok token request');
  if (!data.access_token || !data.refresh_token || !data.open_id) {
    throw new Error('TikTok token response omitted required account credentials.');
  }
  return data;
}

async function fetchTikTokProfile(accessToken, fetchImpl) {
  const fields = new URLSearchParams({
    fields: 'open_id,display_name,avatar_url',
  });
  const data = await fetchTikTokJson(`${apiBaseUrl}user/info/?${fields}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  }, fetchImpl, 'TikTok profile request');
  if (!data.user) throw new Error('TikTok profile response did not include a user.');
  return data.user;
}

async function completeTikTokAuthorization(db, {
  state,
  code,
  env = process.env,
  now = new Date(),
  fetchImpl = fetch,
}) {
  const app = getTikTokAppConfig(env);
  const stateRow = consumeTikTokOAuthState(db, state, now);
  if (!stateRow) throw new Error('TikTok authorization link expired or was already used. Run /social connect-tiktok again.');
  const channel = db.prepare(`
    SELECT 1 FROM social_channels
    WHERE channel_key = ? AND guild_id = ? AND platform = 'tiktok' AND enabled = 1
  `).get(stateRow.channel_key, stateRow.guild_id);
  if (!channel) throw new Error('The TikTok channel was removed or disabled before authorization completed.');
  if (typeof code !== 'string' || !code) {
    throw new Error('TikTok did not return an authorization code. Run /social connect-tiktok again.');
  }

  const tokenData = await requestTikTokToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: app.redirectUri,
  }, app, fetchImpl);
  const profile = await fetchTikTokProfile(tokenData.access_token, fetchImpl);
  const displayName = typeof profile.display_name === 'string' ? profile.display_name : '';
  const avatarUrl = typeof profile.avatar_url === 'string' ? profile.avatar_url : '';
  const accessExpiresAt = new Date(now.getTime() + Number(tokenData.expires_in) * 1000);
  const refreshExpiresAt = Number.isFinite(Number(tokenData.refresh_expires_in))
    ? new Date(now.getTime() + Number(tokenData.refresh_expires_in) * 1000).toISOString()
    : null;
  if (!Number.isFinite(accessExpiresAt.getTime())) {
    throw new Error('TikTok token response contained an invalid expiry.');
  }
  db.prepare(`
    INSERT INTO tiktok_oauth_tokens
      (channel_key, guild_id, open_id, display_name, avatar_url, access_token_encrypted,
       refresh_token_encrypted, access_expires_at, refresh_expires_at, authorized_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel_key) DO UPDATE SET
      guild_id = excluded.guild_id,
      open_id = excluded.open_id,
      display_name = excluded.display_name,
      avatar_url = excluded.avatar_url,
      access_token_encrypted = excluded.access_token_encrypted,
      refresh_token_encrypted = excluded.refresh_token_encrypted,
      access_expires_at = excluded.access_expires_at,
      refresh_expires_at = excluded.refresh_expires_at,
      authorized_by = excluded.authorized_by,
      updated_at = excluded.updated_at
  `).run(
    stateRow.channel_key,
    stateRow.guild_id,
    tokenData.open_id,
    displayName,
    avatarUrl,
    encryptToken(tokenData.access_token, app.encryptionKey),
    encryptToken(tokenData.refresh_token, app.encryptionKey),
    accessExpiresAt.toISOString(),
    refreshExpiresAt,
    stateRow.user_id,
    now.toISOString(),
  );
  return { guildId: stateRow.guild_id, displayName };
}

async function getTikTokAccessToken(db, channelKey, {
  env = process.env,
  now = new Date(),
  fetchImpl = fetch,
} = {}) {
  const row = db.prepare('SELECT * FROM tiktok_oauth_tokens WHERE channel_key = ?').get(channelKey);
  if (!row) return null;
  const app = getTikTokAppConfig(env);
  const refreshAt = Date.parse(row.access_expires_at) - 5 * 60 * 1000;
  if (now.getTime() < refreshAt) {
    return {
      accessToken: decryptToken(row.access_token_encrypted, app.encryptionKey),
      row,
    };
  }
  if (row.refresh_expires_at && Date.parse(row.refresh_expires_at) <= now.getTime()) {
    throw new Error('TikTok authorization expired. Run /social connect-tiktok again.');
  }
  const refreshToken = decryptToken(row.refresh_token_encrypted, app.encryptionKey);
  const tokenData = await requestTikTokToken({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  }, app, fetchImpl);
  const refreshExpiresAt = Number.isFinite(Number(tokenData.refresh_expires_in))
    ? new Date(now.getTime() + Number(tokenData.refresh_expires_in) * 1000).toISOString()
    : row.refresh_expires_at;
  const accessExpiresAt = new Date(now.getTime() + Number(tokenData.expires_in) * 1000);
  if (!Number.isFinite(accessExpiresAt.getTime())) {
    throw new Error('TikTok refresh response contained an invalid expiry.');
  }
  db.prepare(`
    UPDATE tiktok_oauth_tokens
    SET access_token_encrypted = ?, refresh_token_encrypted = ?, access_expires_at = ?,
        refresh_expires_at = ?, updated_at = ?
    WHERE channel_key = ?
  `).run(
    encryptToken(tokenData.access_token, app.encryptionKey),
    encryptToken(tokenData.refresh_token, app.encryptionKey),
    accessExpiresAt.toISOString(),
    refreshExpiresAt,
    now.toISOString(),
    channelKey,
  );
  return {
    accessToken: tokenData.access_token,
    row: { ...row, display_name: row.display_name, avatar_url: row.avatar_url },
  };
}

async function fetchTikTokDisplayLatest(db, channel, options = {}) {
  const token = await getTikTokAccessToken(db, channel.channel_key, options);
  if (!token) return null;
  const fields = new URLSearchParams({
    fields: 'id,title,video_description,create_time,cover_image_url,share_url',
  });
  const data = await fetchTikTokJson(`${apiBaseUrl}video/list/?${fields}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token.accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ max_count: 20 }),
  }, options.fetchImpl ?? fetch, 'TikTok video list request');
  const video = (Array.isArray(data.videos) ? data.videos : [])
    .filter((item) => item?.id)
    .sort((left, right) => Number(right.create_time ?? 0) - Number(left.create_time ?? 0))[0];
  if (!video) return null;
  const contentId = String(video.id);
  const createTime = Number(video.create_time);
  const username = channel.channel_url.match(/tiktok\.com\/@([^/?#]+)/i)?.[1];
  return {
    platform: 'tiktok',
    contentId,
    contentUrl: video.share_url || (username
      ? `https://www.tiktok.com/@${username}/video/${contentId}`
      : 'https://www.tiktok.com/'),
    contentTitle: video.title || video.video_description || 'TikTok video',
    authorName: token.row.display_name || channel.channel_name || 'TikTok creator',
    authorAvatar: channel.author_avatar_url || token.row.avatar_url || '',
    thumbnailUrl: video.cover_image_url || '',
    viewerCount: null,
    likeCount: null,
    followerCount: null,
    publishedAt: Number.isFinite(createTime) && createTime > 0
      ? new Date(createTime * 1000).toISOString()
      : '',
    contentType: 'video',
  };
}

function consumeTikTokOAuthStateForDenial(db, state) {
  return consumeTikTokOAuthState(db, state);
}

function createTikTokOAuthServer(db, {
  port = process.env.PORT,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  if (port === undefined || port === null || port === '') return null;
  const parsedPort = Number(port);
  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    throw new Error('PORT must be a valid TCP port for the TikTok OAuth callback server.');
  }
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (request.method === 'GET' && url.pathname === '/health') {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('ok');
      return;
    }
    if (request.method !== 'GET' || url.pathname !== callbackPath) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }
    const finish = async () => {
      const state = url.searchParams.get('state');
      if (url.searchParams.has('error')) {
        consumeTikTokOAuthStateForDenial(db, state);
        throw new Error('TikTok authorization was cancelled. Run /social connect-tiktok again.');
      }
      const connection = await completeTikTokAuthorization(db, {
        state,
        code: url.searchParams.get('code'),
        env,
        fetchImpl,
      });
      response.writeHead(200, {
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      });
      response.end(`TikTok connected${connection.displayName ? ` as ${connection.displayName}` : ''}. Return to Discord; you can close this page.`);
    };
    finish().catch((error) => {
      response.writeHead(400, {
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      });
      response.end(error.message);
    });
  });
  server.listen(parsedPort, '0.0.0.0');
  server.on('error', (error) => {
    console.error('TikTok OAuth callback server failed:', error.message);
  });
  return server;
}

module.exports = {
  callbackPath,
  completeTikTokAuthorization,
  createTikTokAuthorizationUrl,
  createTikTokOAuthServer,
  decryptToken,
  encryptToken,
  fetchTikTokDisplayLatest,
  getTikTokAppConfig,
  getTikTokAccessToken,
};
