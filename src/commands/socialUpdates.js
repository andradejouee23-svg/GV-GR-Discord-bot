const { randomUUID } = require('node:crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../../config');
const { ensureManagement } = require('./staff');
const { validId } = require('../utils/discord');

const youtubeApiKey = process.env.YOUTUBE_API_KEY;
const fetchTimeoutMs = 12_000;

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

function youtubeChannelId(url) {
  const match = String(url ?? '').match(/youtube\.com\/channel\/(UC[A-Za-z0-9_-]{20,30})/i);
  return match?.[1] ?? null;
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

async function fetchYouTubeStats(videoId, channelId) {
  if (!youtubeApiKey) return {};
  const videoResponse = await fetchWithTimeout(
    `https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet,liveStreamingDetails&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(youtubeApiKey)}`,
  );
  if (!videoResponse.ok) throw new Error(`YouTube API videos request returned ${videoResponse.status}.`);
  const videoData = await videoResponse.json();
  const video = videoData.items?.[0];
  if (!video) return {};
  const channelResponse = await fetchWithTimeout(
    `https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${encodeURIComponent(channelId)}&key=${encodeURIComponent(youtubeApiKey)}`,
  );
  let followerCount = null;
  if (channelResponse.ok) {
    const channelData = await channelResponse.json();
    followerCount = parseCount(channelData.items?.[0]?.statistics?.subscriberCount);
  }
  const live = video.snippet?.liveBroadcastContent === 'live';
  return {
    contentType: live ? 'live' : 'video',
    viewerCount: parseCount(live
      ? video.liveStreamingDetails?.concurrentViewers
      : video.statistics?.viewCount),
    likeCount: parseCount(video.statistics?.likeCount),
    followerCount,
  };
}

async function fetchYouTubeLatest(channelUrl) {
  const channelId = await resolveYouTubeChannelId(channelUrl);
  const feedResponse = await fetchWithTimeout(
    `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
  );
  if (!feedResponse.ok) throw new Error(`YouTube feed returned ${feedResponse.status}.`);
  const update = parseYouTubeFeed(await feedResponse.text());
  if (!update) throw new Error('YouTube returned no readable latest upload.');
  const oembedResponse = await fetchWithTimeout(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(update.contentUrl)}&format=json`,
  );
  if (oembedResponse.ok) {
    const oembed = await oembedResponse.json();
    update.authorName = oembed.author_name || update.authorName;
    update.contentTitle = oembed.title || update.contentTitle;
    update.thumbnailUrl = oembed.thumbnail_url || update.thumbnailUrl;
  }
  try {
    Object.assign(update, await fetchYouTubeStats(update.contentId, channelId));
  } catch (error) {
    console.error(`YouTube count lookup failed for ${channelId}:`, error.message);
  }
  return { ...update, platform: 'youtube', authorAvatar: '' };
}

function parseJsonScripts(html) {
  const values = [];
  const expression = /<script[^>]*(?:type="application\/json"|id="__UNIVERSAL_DATA_FOR_REHYDRATION__")[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = expression.exec(html))) {
    try { values.push(JSON.parse(match[1].trim())); } catch {}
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
  for (const match of html.matchAll(/<meta[^>]+(?:property|name)="([^"]+)"[^>]+content="([^"]*)"[^>]*>/gi)) {
    tags[match[1].toLowerCase()] = decodeXml(match[2]);
  }
  return tags;
}

async function fetchTikTokLatest(channelUrl) {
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
      authorAvatar: owner.avatarLarger ?? owner.avatarThumb ?? '',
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
  if (items.length) return { ...items[0], platform: 'tiktok' };
  const og = parseOg(html);
  if (og['og:url'] && og['og:title']) {
    return {
      platform: 'tiktok',
      contentId: og['og:url'],
      contentUrl: og['og:url'],
      contentTitle: og['og:title'],
      authorName: og['og:site_name'] ?? 'TikTok creator',
      authorAvatar: '',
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

function addSocialChannel(db, guildId, platform, channelUrl, channelName, destinationChannelId, channelId = '') {
  if (!['youtube', 'tiktok'].includes(platform)) throw new Error('Choose YouTube or TikTok.');
  if (!/^https:\/\/(?:www\.)?(youtube\.com|tiktok\.com)\//i.test(channelUrl)) {
    throw new Error('Enter a valid YouTube or TikTok HTTPS channel URL.');
  }
  if (!channelName?.trim() || channelName.length > 100) throw new Error('Channel name must contain 1–100 characters.');
  if (!validId(destinationChannelId)) throw new Error('Enter a valid destination Discord channel ID.');
  const now = new Date().toISOString();
  const key = randomUUID().replaceAll('-', '');
  db.prepare(`
    INSERT INTO social_channels
      (channel_key, guild_id, platform, channel_url, channel_name, destination_channel_id,
       enabled, last_content_id, last_content_url, last_checked_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?)
  `).run(key, guildId, platform, channelUrl, channelName.trim(), destinationChannelId,
    channelId || null, channelUrl, now, now);
  return key;
}

function getSocialChannels(db, guildId) {
  return db.prepare(`
    SELECT * FROM social_channels WHERE guild_id = ? ORDER BY updated_at DESC
  `).all(guildId);
}

function removeSocialChannel(db, guildId, channelKey) {
  return db.prepare('DELETE FROM social_channels WHERE guild_id = ? AND channel_key = ?')
    .run(guildId, channelKey).changes > 0;
}

function socialUpdatePayload(db, update) {
  const { getPanelEditorConfig, interpolatePanelText } = require('./panelEditor');
  const panel = getPanelEditorConfig(db, 'social_update');
  const variables = {
    author_name: update.authorName || 'Unknown creator',
    author_avatar: update.authorAvatar || '',
    content_title: update.contentTitle || 'New social update',
    thumbnail_url: update.thumbnailUrl || '',
    viewer_count: formatCount(update.viewerCount),
    like_count: formatCount(update.likeCount),
    follower_count: formatCount(update.followerCount),
    platform: update.platform === 'youtube' ? 'YouTube' : 'TikTok',
    content_url: update.contentUrl,
    content_type: update.contentType === 'live' ? 'LIVE' : 'NEW VIDEO',
    published_at: update.publishedAt || 'Just now',
  };
  const title = interpolatePanelText(panel.title, variables) || variables.content_title;
  const description = interpolatePanelText(panel.description, variables) || variables.author_name;
  const footer = interpolatePanelText(panel.footerText, variables);
  const container = new ContainerBuilder().setAccentColor(config.EMBED_COLORS.info);
  if (variables.author_avatar) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(variables.author_avatar),
    ));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**${variables.platform} • ${variables.author_name}**`,
  ));
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `## ${title}\n${description}`,
  ));
  if (variables.thumbnail_url) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(variables.thumbnail_url),
    ));
  }
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `**${variables.content_type}**\n`
    + `Viewer/Play count: ${variables.viewer_count}\n`
    + `Like count: ${variables.like_count}\n`
    + `Follower count: ${variables.follower_count}`,
  ));
  if (footer) {
    container.addSeparatorComponents(new SeparatorBuilder()
      .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer}`));
  }
  const label = panel.buttonLabels[0]?.label || `Open on ${variables.platform}`;
  const linkButton = new ButtonBuilder()
    .setLabel(label)
    .setStyle(ButtonStyle.Link)
    .setURL(variables.content_url);
  if (panel.buttonLabels[0]?.emoji) linkButton.setEmoji(panel.buttonLabels[0].emoji);
  container.addSeparatorComponents(new SeparatorBuilder()
    .setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(linkButton));
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function socialUpdatePreviewPayload(db, variables = {}) {
  return socialUpdatePayload(db, {
    platform: 'youtube',
    contentId: 'preview',
    contentUrl: 'https://www.youtube.com/watch?v=preview',
    contentTitle: variables.content_title || 'Example livestream',
    authorName: variables.author_name || 'GV GR Creator',
    authorAvatar: variables.author_avatar || 'https://cdn.discordapp.com/embed/avatars/0.png',
    thumbnailUrl: variables.thumbnail_url || 'https://placehold.co/1200x675/1F1F1F/FFFFFF.png?text=Stream+Preview',
    viewerCount: 1234,
    likeCount: 456,
    followerCount: 7890,
    contentType: variables.content_type === 'LIVE' ? 'live' : 'live',
    publishedAt: new Date().toISOString(),
  });
}

async function postSocialUpdate(client, db, channel, update) {
  const destination = await client.channels.fetch(channel.destination_channel_id);
  if (!destination?.isTextBased() || !destination.send) {
    throw new Error(`Destination channel ${channel.destination_channel_id} is unavailable.`);
  }
  const message = await destination.send(socialUpdatePayload(db, update));
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO social_update_history
      (guild_id, channel_key, content_id, content_url, posted_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, channel_key, content_id) DO NOTHING
  `).run(channel.guild_id, channel.channel_key, update.contentId, update.contentUrl, now);
  db.prepare(`
    UPDATE social_channels SET last_content_id = ?, last_content_url = ?, last_checked_at = ?, updated_at = ?
    WHERE channel_key = ? AND guild_id = ?
  `).run(update.contentId, update.contentUrl, now, now, channel.channel_key, channel.guild_id);
  return message;
}

async function processSocialUpdates(client, db) {
  const channels = db.prepare(`
    SELECT * FROM social_channels WHERE enabled = 1 ORDER BY last_checked_at ASC
  `).all();
  let posted = 0;
  let failed = 0;
  for (const channel of channels) {
    try {
      const update = channel.platform === 'youtube'
        ? await fetchYouTubeLatest(channel.channel_url)
        : await fetchTikTokLatest(channel.channel_url);
      if (update.contentId === channel.last_content_id) {
        const now = new Date().toISOString();
        db.prepare('UPDATE social_channels SET last_checked_at = ?, updated_at = ? WHERE channel_key = ?')
          .run(now, now, channel.channel_key);
        continue;
      }
      await postSocialUpdate(client, db, channel, update);
      posted += 1;
    } catch (error) {
      failed += 1;
      console.error(`Social update check failed for ${channel.channel_name}:`, error.message);
    }
  }
  return { posted, failed };
}

function socialChannelModal(platform) {
  const fields = [
    ['channel-url', 'Channel URL', 512, ''],
    ['channel-name', 'Channel name', 100, ''],
    ['destination-channel', 'Destination channel ID', 20, ''],
    ['channel-id', 'Platform channel ID (optional)', 100, ''],
  ];
  const modal = new ModalBuilder()
    .setCustomId(`mgmt:social:modal:add:${platform}`)
    .setTitle(`Add ${platform === 'youtube' ? 'YouTube' : 'TikTok'} Channel`);
  for (const [id, label, maxLength] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(TextInputStyle.Short)
      .setRequired(id !== 'channel-id')
      .setMaxLength(maxLength);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}

function manualSocialModal() {
  const fields = [
    ['destination-channel', 'Destination channel ID', 20, ''],
    ['platform', 'Platform (youtube or tiktok)', 8, 'youtube'],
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
  const description = channels.length
    ? channels.map((channel) => `**${channel.channel_name}** • ${channel.platform}\n<${channel.channel_url}> → <#${channel.destination_channel_id}>`).join('\n\n')
    : 'No YouTube or TikTok channels are configured.';
  const embed = {
    color: config.EMBED_COLORS.info,
    title: '📡 GV GR • SOCIAL UPDATE CHANNELS',
    description,
  };
  const components = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:social:add:youtube').setLabel('Add YouTube').setEmoji('▶️').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('mgmt:social:add:tiktok').setLabel('Add TikTok').setEmoji('🎵').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('mgmt:social:post').setLabel('Manual Post').setEmoji('📣').setStyle(ButtonStyle.Success),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('mgmt:social:editor').setLabel('Open Social Panel Editor').setEmoji('🎨').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('mgmt:social:list').setLabel('Refresh Channel List').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    ),
  ];
  for (const channel of channels.slice(0, 3)) {
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`mgmt:social:remove:${channel.channel_key}`)
        .setLabel(`Remove ${channel.channel_name}`.slice(0, 80))
        .setStyle(ButtonStyle.Danger),
    ));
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
  if (interaction.customId === 'mgmt:social:add:youtube'
    || interaction.customId === 'mgmt:social:add:tiktok') {
    const platform = interaction.customId.endsWith('youtube') ? 'youtube' : 'tiktok';
    return interaction.showModal(socialChannelModal(platform));
  }
  if (interaction.customId === 'mgmt:social:post') {
    return interaction.showModal(manualSocialModal());
  }
  if (interaction.customId === 'mgmt:social:editor') {
    return require('./panelEditor').openPanelEditorForPanel(interaction, ctx, 'social_update');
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
    const platform = interaction.customId.endsWith('youtube') ? 'youtube' : 'tiktok';
    const channelUrl = interaction.fields.getTextInputValue('channel-url').trim();
    const channelName = interaction.fields.getTextInputValue('channel-name').trim();
    const destinationChannelId = interaction.fields.getTextInputValue('destination-channel').trim();
    const channelId = interaction.fields.getTextInputValue('channel-id').trim();
    try {
      addSocialChannel(ctx.db, interaction.guildId, platform, channelUrl, channelName,
        destinationChannelId, channelId);
      return interaction.reply({
        content: `${platform === 'youtube' ? 'YouTube' : 'TikTok'} channel added. Automatic checks will begin shortly.`,
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  if (interaction.customId === 'mgmt:social:modal:manual') {
    const platform = interaction.fields.getTextInputValue('platform').trim().toLowerCase();
    const destinationChannelId = interaction.fields.getTextInputValue('destination-channel').trim();
    const authorName = interaction.fields.getTextInputValue('author').trim();
    const contentTitle = interaction.fields.getTextInputValue('title').trim();
    const metadata = interaction.fields.getTextInputValue('metadata').split('|').map((value) => value.trim());
    const [contentUrl, thumbnailUrl, authorAvatar, viewerCount, likeCount, followerCount] = metadata;
    if (!['youtube', 'tiktok'].includes(platform) || !validId(destinationChannelId)
      || !/^https:\/\//i.test(contentUrl)) {
      return interaction.reply({ content: 'Enter youtube/tiktok, a valid channel ID, and a valid HTTPS content URL.', ephemeral: true });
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
  if (subcommand === 'add') {
    try {
      const channelKey = addSocialChannel(
        ctx.db,
        interaction.guildId,
        interaction.options.getString('platform', true),
        interaction.options.getString('url', true),
        interaction.options.getString('name', true),
        interaction.options.getChannel('channel', true).id,
      );
      return interaction.reply({ content: `Social channel added: \`${channelKey}\``, ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message, ephemeral: true });
    }
  }
  return interaction.reply({ content: 'This social command is not available.', ephemeral: true });
}

module.exports = {
  addSocialChannel,
  fetchTikTokLatest,
  fetchYouTubeLatest,
  handleSocialCommand,
  handleSocialManagementButton,
  handleSocialManagementModal,
  openSocialDashboard,
  processSocialUpdates,
  socialDashboardPayload,
  socialUpdatePayload,
  socialUpdatePreviewPayload,
};
