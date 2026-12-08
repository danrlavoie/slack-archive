import { useRef, useEffect, useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { getChannels, getUsers } from '../api/slack';
import { Header } from './Header';
import { ParentMessage } from './ParentMessage';
import { useChannelMessages } from '../hooks/useChannelMessages';
import { useMessageAnchor } from '../hooks/useMessageAnchor';

export const ChannelView = () => {
  const { channelId, messageTs } = useParams();

  const {
    messages,
    isLoading,
    isLoadingOlder,
    isLoadingNewer,
    error,
    hasOlder,
    hasNewer,
    loadOlder,
    loadNewer,
    retry,
  } = useChannelMessages();

  const { data: users = {} } = useQuery({
    queryKey: ['users'],
    queryFn: getUsers
  });

  const {
    data: channels = [],
    isLoading: channelsLoading,
    isError: channelsError,
  } = useQuery({
    queryKey: ['channels'],
    queryFn: getChannels
  });

  const channel = channels.find(c => c.id === channelId);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const bottomSentinelRef = useRef<HTMLDivElement>(null);
  const prevScrollHeightRef = useRef<number>(0);
  const hasInitiallyScrolledRef = useRef(false);
  const prevChannelRef = useRef<string | undefined>(undefined);

  // Reset initial scroll flag when channel changes
  useEffect(() => {
    if (prevChannelRef.current !== channelId) {
      prevChannelRef.current = channelId;
      hasInitiallyScrolledRef.current = false;
    }
  }, [channelId]);

  // Initial scroll position — bottom for newest page, or anchor for search
  useEffect(() => {
    if (isLoading || hasInitiallyScrolledRef.current) return;
    const container = scrollContainerRef.current;
    if (!container || messages.length === 0) return;

    hasInitiallyScrolledRef.current = true;

    if (!messageTs) {
      // No anchor — scroll to bottom (newest messages)
      container.scrollTop = container.scrollHeight;
    }
    // If messageTs exists, useMessageAnchor handles the scroll
  }, [isLoading, messages.length, messageTs]);

  useMessageAnchor(isLoading);

  // Preserve scroll position when older messages are prepended
  const handlePrependRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  // Record the pre-fetch scrollHeight baseline, then only arm the
  // adjustment when loadOlder actually applied a page — it can bail
  // (another load in flight, no older pages) or fail (network), and a
  // stuck-armed flag would mis-fire the scroll adjustment on the next
  // unrelated messages change.
  const wrappedLoadOlder = useCallback(async () => {
    const container = scrollContainerRef.current;
    if (container) {
      prevScrollHeightRef.current = container.scrollHeight;
    }
    handlePrependRef.current = await loadOlder();
  }, [loadOlder]);

  // After older messages prepend, adjust scrollTop
  useEffect(() => {
    if (!handlePrependRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    // Use requestAnimationFrame to wait for DOM update — tracked so it
    // can be cancelled if the component unmounts first.
    rafRef.current = requestAnimationFrame(() => {
      const newScrollHeight = container.scrollHeight;
      const delta = newScrollHeight - prevScrollHeightRef.current;
      container.scrollTop += delta;
      handlePrependRef.current = false;
    });
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      handlePrependRef.current = false;
    };
  }, [messages]); // Triggers when messages array changes after prepend

  // IntersectionObserver for infinite scroll sentinels
  useEffect(() => {
    const container = scrollContainerRef.current;
    const topEl = topSentinelRef.current;
    const bottomEl = bottomSentinelRef.current;
    if (!container || !topEl || !bottomEl) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target === topEl && hasOlder && !isLoadingOlder) {
            wrappedLoadOlder();
          } else if (entry.target === bottomEl && hasNewer && !isLoadingNewer) {
            loadNewer();
          }
        }
      },
      { root: container, rootMargin: '200px' }
    );

    observer.observe(topEl);
    observer.observe(bottomEl);

    return () => observer.disconnect();
  }, [hasOlder, hasNewer, isLoadingOlder, isLoadingNewer, wrappedLoadOlder, loadNewer]);

  // The channels list may still be loading (or failed) — "Channel not
  // found" is only accurate once it has actually arrived.
  if (channelsLoading) {
    return <div id="messages"><div className="loading">Loading channels...</div></div>;
  }
  if (channelsError) {
    return <div id="messages"><div className="loading">Failed to load channels.</div></div>;
  }
  if (!channel) {
    return <div id="messages">Channel not found</div>;
  }

  return (
    <div id="messages" ref={scrollContainerRef}>
      <Header channel={channel} />
      {isLoading && (
        <div className="loading" role="status">Loading messages...</div>
      )}
      {!isLoading && error && messages.length === 0 && (
        <div className="loading">
          {error}{' '}
          <button onClick={retry}>Retry</button>
        </div>
      )}
      {messages.length > 0 && error && (
        <div className="loading">{error}</div>
      )}

      <div className="messages-list">
        <div ref={topSentinelRef} className="scroll-sentinel" />
        {isLoadingOlder && (
          <div className="loading-indicator">Loading older messages...</div>
        )}

        {!isLoading && messages.length === 0 ? (
          <span>No messages were ever sent!</span>
        ) : (
          messages.map(message => (
            <ParentMessage
              key={message.ts}
              message={message}
              channelId={channelId!}
              users={users}
            />
          ))
        )}

        {isLoadingNewer && (
          <div className="loading-indicator">Loading newer messages...</div>
        )}
        <div ref={bottomSentinelRef} className="scroll-sentinel" />
      </div>
    </div>
  );
};
