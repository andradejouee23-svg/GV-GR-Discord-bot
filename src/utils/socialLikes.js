const { getConfigValue } = require('./discord');

const defaultSocialLikeReward = 150;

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

function getSocialLikeReply(db, platform, reward = getSocialLikeReward(db)) {
  const savedReply = getConfigValue(db, socialLikeReplyKey(platform));
  if (typeof savedReply === 'string' && savedReply.trim()) return savedReply.trim();
  const platformName = {
    youtube: 'YouTube',
    tiktok: 'TikTok',
    twitch: 'Twitch',
  }[platform] ?? 'TikTok';
  const contentType = platform === 'twitch' ? 'stream' : 'video';
  return `Thanks for liking this ${platformName} ${contentType}! Your $${reward} reward was added.`;
}

module.exports = {
  defaultSocialLikeReward,
  getSocialLikeReply,
  getSocialLikeReward,
  socialLikeReplyKey,
};
