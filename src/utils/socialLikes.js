const { getConfigValue } = require('./discord');

const defaultSocialLikeReward = 150;
const socialLikeButtonSettings = {
  youtube: {
    labelKey: 'SOCIAL_YOUTUBE_LIKE_BUTTON_LABEL',
    emojiKey: 'SOCIAL_YOUTUBE_LIKE_BUTTON_EMOJI',
    defaultEmoji: '❤️',
  },
  tiktok: {
    labelKey: 'SOCIAL_TIKTOK_LIKE_BUTTON_LABEL',
    emojiKey: 'SOCIAL_TIKTOK_LIKE_BUTTON_EMOJI',
    defaultEmoji: '❤️',
  },
  twitch: {
    labelKey: 'SOCIAL_TWITCH_LIKE_BUTTON_LABEL',
    emojiKey: 'SOCIAL_TWITCH_LIKE_BUTTON_EMOJI',
    defaultEmoji: '💜',
  },
};

function getSocialLikeReward(db) {
  const reward = getConfigValue(db, 'SOCIAL_LIKE_REWARD');
  return Number.isSafeInteger(reward) && reward >= 1 && reward <= 1_000_000_000
    ? reward
    : defaultSocialLikeReward;
}

function socialLikeReplyKey(platform) {
  return {
    youtube: 'SOCIAL_YOUTUBE_LIKE_REPLY',
    tiktok: 'SOCIAL_TIKTOK_LIKE_REPLY',
    twitch: 'SOCIAL_TWITCH_LIKE_REPLY',
  }[platform] ?? 'SOCIAL_TIKTOK_LIKE_REPLY';
}

function socialLikeButtonSettingKeys(platform) {
  const settings = socialLikeButtonSettings[platform];
  if (!settings) throw new Error(`Unsupported social like button platform: ${platform}`);
  return { label: settings.labelKey, emoji: settings.emojiKey };
}

function getSocialLikeButtonSettings(db, platform, defaultEmoji) {
  const settings = socialLikeButtonSettings[platform];
  if (!settings) throw new Error(`Unsupported social like button platform: ${platform}`);
  const savedLabel = getConfigValue(db, settings.labelKey);
  const savedEmoji = getConfigValue(db, settings.emojiKey);
  return {
    label: typeof savedLabel === 'string' ? savedLabel.trim() : '',
    emoji: typeof savedEmoji === 'string' && savedEmoji.trim()
      ? savedEmoji.trim()
      : defaultEmoji || settings.defaultEmoji,
  };
}

function getSocialLikeReply(db, platform, reward = getSocialLikeReward(db), contentType = 'video') {
  const savedReply = getConfigValue(db, socialLikeReplyKey(platform));
  if (typeof savedReply === 'string' && savedReply.trim()) return savedReply.trim();
  const platformName = {
    youtube: 'YouTube',
    tiktok: 'TikTok',
    twitch: 'Twitch',
  }[platform] ?? 'TikTok';
  const contentName = platform === 'twitch' || contentType === 'live' ? 'stream' : 'video';
  return `Thanks for liking this ${platformName} ${contentName}! Your $${reward} reward was added.`;
}

module.exports = {
  defaultSocialLikeReward,
  getSocialLikeReply,
  getSocialLikeReward,
  getSocialLikeButtonSettings,
  socialLikeButtonSettingKeys,
  socialLikeReplyKey,
};
