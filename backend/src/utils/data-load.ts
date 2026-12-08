import fs from 'fs-extra';
import path from 'path';
import {
  CHANNELS_DATA_PATH,
  EMOJIS_DATA_PATH,
  EMOJIS_DIR,
  getChannelDataFilePath,
  SEARCH_DATA_PATH,
  USERS_DATA_PATH
} from '../config.js';
import type { ArchiveMessage, User, Channel, SearchIndex } from '@slack-archive/types';

/**
 * Reads and parses a JSON file, returning `returnIfEmpty` when it does
 * not exist. No sync existsSync probe (that stalled the event loop per
 * request) — ENOENT is caught from the read itself.
 */
async function getFile<T>(filePath: string, returnIfEmpty: T): Promise<T> {
  try {
    return await fs.readJSON(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return returnIfEmpty;
    }
    throw error;
  }
}

export async function getMessages(channelId: string): Promise<ArchiveMessage[]> {
  return getFile<ArchiveMessage[]>(getChannelDataFilePath(channelId), []);
}

export async function getUsers(): Promise<Record<string, User>> {
  return getFile(USERS_DATA_PATH, {});
}

export async function getEmoji(): Promise<Record<string, string>> {
  return getFile(EMOJIS_DATA_PATH, {});
}

export async function getChannels(): Promise<Channel[]> {
  return getFile(CHANNELS_DATA_PATH, []);
}

// The search index can be large; parsing it on every request stalls the
// event loop. Cache the parsed result and re-parse only when the file's
// mtime changes (i.e. once per archiver run).
let searchIndexCache: { mtimeMs: number; data: SearchIndex } | null = null;

export async function getSearchFile(): Promise<SearchIndex> {
  let mtimeMs: number;
  try {
    ({ mtimeMs } = await fs.stat(SEARCH_DATA_PATH));
  } catch {
    return {}; // no index yet — empty, not an error
  }

  if (searchIndexCache && searchIndexCache.mtimeMs === mtimeMs) {
    return searchIndexCache.data;
  }

  const data = await fs.readJSON(SEARCH_DATA_PATH);
  searchIndexCache = { mtimeMs, data };
  return data;
}

export async function getEmojiFile(name: string): Promise<string | null> {
  try {
    // Defense in depth against path traversal via URI-decoded names:
    // routes validate the charset, but refuse anything that could escape
    // EMOJIS_DIR (no '.', '/', '%', ...) before joining.
    if (!/^[A-Za-z0-9_+:-]+$/.test(name)) {
      return null;
    }
    // Try common extensions (async — no sync existsSync per request)
    for (const ext of ['.png', '.gif', '.jpg']) {
      const fullPath = path.join(EMOJIS_DIR, `${name}${ext}`);
      if (await fs.pathExists(fullPath)) {
        return fullPath;
      }
    }
    return null;
  } catch (error) {
    console.error(`Error finding emoji file ${name}:`, error);
    return null;
  }
}