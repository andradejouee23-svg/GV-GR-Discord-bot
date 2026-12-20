const customEmojiPattern = /^<(a?):([A-Za-z0-9_]{2,32}):(\d{17,20})>$/;
const allowedEmojiCharacter = /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\p{Emoji_Component}|\u200d|\ufe0f|\u20e3|[\u{e0020}-\u{e007f}]|[\u2605\u2606])$/u;
const emojiBaseCharacter = /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|\u20e3|[\u2605\u2606])$/u;
const graphemeSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

function parseDiscordEmoji(value) {
  if (typeof value !== 'string' || !value || value !== value.trim()) return null;
  const custom = value.match(customEmojiPattern);
  if (custom) return { type: 'custom', id: custom[3] };

  const segments = [...graphemeSegmenter.segment(value)];
  if (segments.length !== 1) return null;
  const characters = [...value];
  if (!characters.every((character) => allowedEmojiCharacter.test(character))
    || !characters.some((character) => emojiBaseCharacter.test(character))) {
    return null;
  }
  const regionalIndicators = characters.filter((character) => /\p{Regional_Indicator}/u.test(character));
  if (regionalIndicators.length && regionalIndicators.length !== 2) return null;
  return { type: 'unicode' };
}

module.exports = { parseDiscordEmoji };
