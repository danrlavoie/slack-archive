import type { Channel, Users } from '@slack-archive/types';

export function isPublicChannel(channel: Channel): boolean {
  return !channel.is_im && !channel.is_mpim && !channel.is_private;
}

export function isPrivateChannel(channel: Channel): boolean {
  return !channel.is_im && !channel.is_mpim && !! channel.is_private;
}

// `channel.user` is only present on IM channels — never trust it without
// checking is_im first, or `channel.user in users` would test the literal
// key "undefined".

export function isDmChannel(channel: Channel, users: Users): boolean {
  return !!channel.is_im && !!channel.user && channel.user in users;
}

export function isBotChannel(channel: Channel, users: Users): boolean {
  return !!channel.is_im && !isDmChannel(channel, users);
}
