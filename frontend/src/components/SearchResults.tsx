import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams, useParams, Link } from 'react-router-dom';
import { getSearchIndex, getChannels } from '../api/slack';
import type { Channel } from '@slack-archive/types';

function channelIdFromFile(file: string): string {
  // file is "CL0AVQ3T3.json" → "CL0AVQ3T3"
  return file.replace('.json', '');
}

function channelName(channelId: string, channels: Channel[]): string {
  return channels.find(c => c.id === channelId)?.name ?? channelId;
}

function formatTs(ts: string): string {
  const date = new Date(Number(ts) * 1000);
  return date.toLocaleString();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Splits the snippet into [before, match, between, match, after] parts.
 * The caller renders matches inside a real <mark> element, so React
 * escapes everything — never assemble HTML strings for message text
 * (it is user-generated and executes in every archive viewer's browser).
 */
function highlightParts(text: string, query: string): string[] {
  if (!query) return [text];
  return text.split(new RegExp(`(${escapeRegExp(query)})`, 'gi'));
}

export const SearchResults = () => {
  const { workspaceId } = useParams();
  const [searchParams] = useSearchParams();
  const query = searchParams.get('q') ?? '';

  const {
    data: searchIndex = {},
    isLoading: indexLoading,
    isError: indexError,
  } = useQuery({
    queryKey: ['searchIndex'],
    queryFn: getSearchIndex,
    staleTime: 5 * 60 * 1000, // cache for 5 minutes
  });

  const { data: channels = [] } = useQuery({
    queryKey: ['channels'],
    queryFn: getChannels,
  });

  const lowerQuery = query.toLowerCase();
  // Memoized: the full filter+sort+slice over the (potentially large)
  // index should only recompute when the index, query, or channels
  // actually change — not on every unrelated re-render. Runs before the
  // early returns below so the hook order stays unconditional.
  // totalMatches is counted *before* the 100-result cap so the header
  // can report the real number ("showing first 100") instead of always
  // capping out at exactly 100.
  const { results, totalMatches } = useMemo(() => {
    if (!query) return { results: [], totalMatches: 0 };
    const matches = Object.entries(searchIndex)
      .filter(([, entry]) => entry.text.toLowerCase().includes(lowerQuery))
      .sort(
        ([idA, entryA], [idB, entryB]) =>
          Number(entryB.ts ?? idB) - Number(entryA.ts ?? idA)
      );
    return {
      totalMatches: matches.length,
      results: matches
        .slice(0, 100) // cap displayed results for performance
        .map(([id, entry]) => {
          const chId = channelIdFromFile(entry.file);
          return { id, ...entry, channelId: chId, channelName: channelName(chId, channels) };
        }),
    };
  }, [searchIndex, lowerQuery, query, channels]);

  if (indexLoading) {
    return (
      <div id="messages">
        <div className="loading" role="status">Loading search index...</div>
      </div>
    );
  }

  if (indexError) {
    return (
      <div id="messages">
        <div className="loading">Failed to load the search index.</div>
      </div>
    );
  }

  return (
    <div id="messages">
      <div className="header">
        <h1>Search results</h1>
        <p className="search-query">
          {query
            ? totalMatches > results.length
              ? `${totalMatches} results for "${query}" (showing first ${results.length})`
              : `${totalMatches} result${totalMatches === 1 ? '' : 's'} for "${query}"`
            : 'Enter a search term'}
        </p>
      </div>

      <div className="search-results">
        {results.length === 0 && query && (
          <div className="search-empty">No messages matched your search.</div>
        )}
        <ul>
          {results.map((result) => {
            // Truncate text around the match for a snippet
            const matchIdx = result.text.toLowerCase().indexOf(lowerQuery);
            const snippetStart = Math.max(0, matchIdx - 60);
            const snippetEnd = Math.min(result.text.length, matchIdx + query.length + 60);
            const snippet =
              (snippetStart > 0 ? '...' : '') +
              result.text.slice(snippetStart, snippetEnd) +
              (snippetEnd < result.text.length ? '...' : '');

            return (
              <li key={result.id}>
                <Link to={
                  result.thread_ts
                    ? `/ws/${workspaceId}/c/${result.channelId}/t/${result.thread_ts}/m/${result.ts}`
                    : `/ws/${workspaceId}/c/${result.channelId}/m/${result.ts}`
                }>
                  <div className="search-result-channel">
                    #{result.channelName}
                    {result.thread_ts && <span className="search-result-thread"> · in thread</span>}
                  </div>
                  <div className="search-result-text">
                    {highlightParts(snippet, query).map((part, i) =>
                      i % 2 === 1 ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>
                    )}
                  </div>
                  <div className="search-result-meta">{formatTs(result.ts ?? result.id)}</div>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};
