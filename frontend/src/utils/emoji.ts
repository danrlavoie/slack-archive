const _unicodeEmoji: Record<string, string> = {};

import emojiData from 'emoji-datasource';

export function initUnicodeEmoji() {
  for (const emoji of emojiData) {
    _unicodeEmoji[emoji.short_name as string] = emoji.unified;
  }
}

// Populate the lookup at module load. Without this, isEmojiUnicode()
// always returns false and every standard unicode reaction falls back to
// /api/emoji/<name> (which only serves custom archived emoji) and renders
// as a broken image.
initUnicodeEmoji();

export function isEmojiUnicode(name: string) {
  return !!_unicodeEmoji[name];
}

export function getEmojiUnicode(name: string) {
  const unified = _unicodeEmoji[name];
  if (!unified) return '';
  
  const split = unified.split("-");
  return split
    .map((code) => String.fromCodePoint(parseInt(code, 16)))
    .join("");
}