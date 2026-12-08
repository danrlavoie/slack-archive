import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { sortBy } from 'lodash-es';
import { getChannels, getUsers } from '../api/slack';
import type { Channel, Users } from '@slack-archive/types';
import {
  isBotChannel,
  isDmChannel,
  isPrivateChannel,
  isPublicChannel,
} from '../utils/channels';
import { SearchBar } from './SearchBar';

const ChannelLink = ({ channel, users }: { channel: Channel; users: Users }) => {
  const { workspaceId, channelId } = useParams();
  const isActive = channelId === channel.id;
  // channel.user only exists on IM channels — isDmChannel guards it.
  const dmUser = channel.user ? users[channel.user] : undefined;

  return (
    <Link
      to={`/ws/${workspaceId}/c/${channel.id}`}
      className={isActive ? 'active' : ''}
    >
      {isDmChannel(channel, users) && dmUser?.profile?.image_512 && (
        <img
          className="avatar"
          src={dmUser.profile.image_512}
          alt={dmUser.name}
        />
      )}
      <span># {channel.name}</span>
    </Link>
  );
};

export const ChannelSidebar = () => {
  const { data: channels = [] } = useQuery({
    queryKey: ['channels'],
    queryFn: getChannels
  });

  const { data: users = {} } = useQuery({
    queryKey: ['users'],
    queryFn: getUsers
  });

  const sortedChannels = sortBy(channels, "name");

  const publicChannels = sortedChannels
    .filter((channel) => isPublicChannel(channel) && !channel.is_archived)
    .map((channel) => (
      <li key={channel.id}>
        <ChannelLink channel={channel} users={users} />
      </li>
    ));

  const privateChannels = sortedChannels
    .filter((channel) => isPrivateChannel(channel) && !channel.is_archived)
    .map((channel) => (
      <li key={channel.id}>
        <ChannelLink channel={channel} users={users} />
      </li>
    ));

  const dmChannels = sortedChannels
    .filter((channel) => {
      if (!isDmChannel(channel, users)) return false;
      const user = channel.user ? users[channel.user] : undefined;
      return !user?.deleted;
    })
    .map((channel) => (
      <li key={channel.id}>
        <ChannelLink channel={channel} users={users} />
      </li>
    ));

  const botChannels = sortedChannels
    .filter((channel) => isBotChannel(channel, users))
    .map((channel) => (
      <li key={channel.id}>
        <ChannelLink channel={channel} users={users} />
      </li>
    ));

  return (
    <nav id="channels" aria-label="Channels">
      <SearchBar />
      <p className="section">Public Channels</p>
      <ul>{publicChannels}</ul>

      <p className="section">Private Channels</p>
      <ul>{privateChannels}</ul>

      <p className="section">Direct Messages</p>
      <ul>{dmChannels}</ul>

      <p className="section">Bots</p>
      <ul>{botChannels}</ul>
    </nav>
  );
};
