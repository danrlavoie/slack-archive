import express from 'express';
import fs from 'fs-extra';
import path from 'path';
import {
  getChannels,
  getMessages,
  getUsers,
  getEmoji,
  getSearchFile,
  getEmojiFile
} from './utils/data-load.js';
import { paginateMessages } from './utils/paginate.js';
import { DATA_DIR, FRONTEND_DIST_DIR } from './config.js';

const app = express();
const port = process.env.PORT || 3100;

// The SPA is served same-origin by this same process, so no CORS is needed.
// (Default `cors()` would send `Access-Control-Allow-Origin: *` on an
// unauthenticated archive API, letting any website read the archive
// cross-origin through a LAN user's browser.)
// No express.json() either: every route is a read-only GET.

// Slack conversation IDs: alphanumeric (historically C/D/G-prefixed).
// This charset also makes path traversal via URI-decoded params
// impossible (no '.', '/', or '%').
const CHANNEL_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
// Slack emoji short names: letters, digits, '_', '+', '-', ':'.
const EMOJI_NAME_PATTERN = /^[A-Za-z0-9_+:-]+$/;
const CURSOR_PATTERN = /^\d+(\.\d+)?$/;

/**
 * Express delivers repeated query params (?a=1&a=2) as arrays, and any
 * garbage as-is. Cursors must be single numeric strings (Slack ts values)
 * and limit a single integer — anything else is a client error.
 * Returns an error message, or null when all params are valid.
 */
function invalidQueryParams(query: Record<string, unknown>): string | null {
  for (const key of ['before', 'after', 'around']) {
    const value = query[key];
    if (value !== undefined && (Array.isArray(value) || !CURSOR_PATTERN.test(String(value)))) {
      return `Invalid ${key} cursor`;
    }
  }
  const limit = query.limit;
  if (limit !== undefined && (Array.isArray(limit) || !/^\d+$/.test(String(limit)))) {
    return 'Invalid limit';
  }
  return null;
}

app.use('/static', express.static(DATA_DIR));

// API Routes
app.get('/api/channels', async (req, res) => {
  try {
    const channels = await getChannels();
    res.json(channels);
  } catch (error) {
    console.error('GET /api/channels failed:', error);
    res.status(500).json({ error: 'Failed to fetch channels' });
  }
});

app.get('/api/messages/:channelId', async (req, res) => {
  try {
    const { channelId } = req.params;
    if (!CHANNEL_ID_PATTERN.test(channelId)) {
      return res.status(400).json({ error: 'Invalid channel ID' });
    }
    const invalid = invalidQueryParams(req.query as Record<string, unknown>);
    if (invalid) {
      return res.status(400).json({ error: invalid });
    }
    const messages = await getMessages(channelId);
    const { before, after, around } = req.query as Record<string, string | undefined>;
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 250, 1), 1000);
    const result = paginateMessages(messages, { before, after, around }, limit);
    res.json(result);
  } catch (error) {
    console.error('GET /api/messages failed:', error);
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

app.get('/api/users', async (req, res) => {
  try {
    const users = await getUsers();
    res.json(users);
  } catch (error) {
    console.error('GET /api/users failed:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

app.get('/api/emoji', async (req, res) => {
  try {
    const emoji = await getEmoji();
    res.json(emoji);
  } catch (error) {
    console.error('GET /api/emoji failed:', error);
    res.status(500).json({ error: 'Failed to fetch emoji' });
  }
});

app.get('/api/search', async (req, res) => {
  try {
    const searchData = await getSearchFile();
    res.json(searchData);
  } catch (error) {
    console.error('GET /api/search failed:', error);
    res.status(500).json({ error: 'Failed to fetch search data' });
  }
});

app.get('/api/emoji/:name', async (req, res) => {
  const { name } = req.params;
  if (!EMOJI_NAME_PATTERN.test(name)) {
    return res.status(400).json({ error: 'Invalid emoji name' });
  }
  try {
    const emojiPath = await getEmojiFile(name);
    if (!emojiPath) {
      return res.status(404).json({ error: 'Emoji not found' });
    }
    res.sendFile(emojiPath);
  } catch (error) {
    console.error('GET /api/emoji/:name failed:', error);
    res.status(500).json({ error: 'Failed to fetch emoji' });
  }
});

// JSON 404 for unmatched /api routes — mounted before the SPA fallback
// and outside the dist-exists branch, so dev and prod answer alike.
// (app.use instead of app.get('*') also keeps this Express-5 compatible —
// path-to-regexp v8 rejects bare '*'.)
app.use((req, res, next) => {
  if (/^\/api(\/|$)/.test(req.path)) {
    return res.status(404).json({ error: 'Not found' });
  }
  next();
});

// SPA fallback — MUST come after all /api/* routes.
// Gated on FRONTEND_DIST_DIR existing so dev mode (where the frontend
// is served by Vite on a separate port) is unaffected.
if (fs.existsSync(FRONTEND_DIST_DIR)) {
  app.use(express.static(FRONTEND_DIST_DIR));
  app.use((req, res) => {
    res.sendFile(path.join(FRONTEND_DIST_DIR, 'index.html'));
  });
  console.log(`Serving frontend SPA from ${FRONTEND_DIST_DIR}`);
} else {
  console.log(`FRONTEND_DIST_DIR not found at ${FRONTEND_DIST_DIR} — skipping SPA mount (dev mode)`);
}

const server = app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});

// Docker sends SIGTERM on `docker stop`; without a handler the process
// waits out the 10s timeout and gets SIGKILLed mid-request.
function shutdown() {
  console.log('Shutting down gracefully...');
  server.close(() => process.exit(0));
  // Drain deadline: force-exit if connections refuse to close.
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
