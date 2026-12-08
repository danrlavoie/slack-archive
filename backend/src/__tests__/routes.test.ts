import { afterAll, describe, expect, test } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import request from 'supertest';

// ---------------------------------------------------------------------------
// Fixture: a complete fake archive, built BEFORE importing the app (the
// config module resolves DATA_DIR from ARCHIVE_DATA_DIR at load time).
// A "honeypot" secret file sits OUTSIDE the data dir — every traversal
// probe below would read it if the route guards failed.
// ---------------------------------------------------------------------------

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-routes-'));
const dataDir = path.join(tmpRoot, 'data');

fs.outputJSONSync(path.join(dataDir, 'channels.json'), [
  { id: 'C123TEST', name: 'general' },
]);
fs.outputJSONSync(path.join(dataDir, 'users.json'), {
  U1: { id: 'U1', name: 'alice' },
});
fs.outputJSONSync(path.join(dataDir, 'emojis.json'), {
  test: 'https://example.com/test.png',
});
fs.outputJSONSync(path.join(dataDir, 'search-index.json'), {
  'C123TEST.json:1000.000': {
    text: 'hello world',
    file: 'C123TEST.json',
    ts: '1000.000',
  },
});
fs.outputJSONSync(
  path.join(dataDir, 'C123TEST.json'),
  Array.from({ length: 10 }, (_, i) => ({
    ts: `${1000 + i}.000000`,
    type: 'message',
    text: `msg-${i}`,
  }))
);
fs.outputFileSync(path.join(dataDir, 'emojis', 'test.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

// Honeypots OUTSIDE the data dir
fs.outputJSONSync(path.join(tmpRoot, 'secret.json'), { secret: true });
fs.outputFileSync(path.join(tmpRoot, 'secret.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

process.env.ARCHIVE_DATA_DIR = dataDir;
process.env.FRONTEND_DIST_DIR = path.join(tmpRoot, 'no-such-dist'); // no SPA mount in tests

const { app } = await import('../app.js');

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('API routes', () => {
  test('GET /api/channels serves the channel list', async () => {
    const res = await request(app).get('/api/channels');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: 'C123TEST', name: 'general' }]);
  });

  test('GET /api/users serves users', async () => {
    const res = await request(app).get('/api/users');
    expect(res.status).toBe(200);
    expect(res.body.U1.name).toBe('alice');
  });

  test('GET /api/emoji serves the emoji map', async () => {
    const res = await request(app).get('/api/emoji');
    expect(res.status).toBe(200);
    expect(res.body.test).toBe('https://example.com/test.png');
  });

  test('GET /api/search serves the index', async () => {
    const res = await request(app).get('/api/search');
    expect(res.status).toBe(200);
    expect(res.body['C123TEST.json:1000.000'].text).toBe('hello world');
  });

  test('unmatched /api route returns JSON 404', async () => {
    const res = await request(app).get('/api/nothing-here');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });
});

describe('GET /api/messages/:channelId', () => {
  test('returns the full channel without a cursor', async () => {
    const res = await request(app).get('/api/messages/C123TEST');
    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(10);
    expect(res.body.hasOlder).toBe(false);
    expect(res.body.hasNewer).toBe(false);
  });

  test('limit caps the page and sets hasOlder', async () => {
    const res = await request(app).get('/api/messages/C123TEST?limit=5');
    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(5);
    expect(res.body.hasOlder).toBe(true);
  });

  test('before/around cursors paginate correctly', async () => {
    const before = await request(app).get('/api/messages/C123TEST?before=1005.000000&limit=3');
    expect(before.body.messages.map((m: { ts: string }) => m.ts)).toEqual([
      '1002.000000', '1003.000000', '1004.000000',
    ]);
    const around = await request(app).get('/api/messages/C123TEST?around=1005.000000&limit=3');
    expect(around.status).toBe(200);
    expect(around.body.messages).toHaveLength(3);
  });

  test('repeated cursor params (arrays) are rejected with 400', async () => {
    for (const cursor of ['before', 'after', 'around']) {
      const res = await request(app).get(`/api/messages/C123TEST?${cursor}=1.000&${cursor}=2.000`);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(`Invalid ${cursor} cursor`);
    }
  });

  test('garbage and repeated limit params are rejected with 400', async () => {
    const garbage = await request(app).get('/api/messages/C123TEST?limit=abc');
    expect(garbage.status).toBe(400);
    expect(garbage.body.error).toBe('Invalid limit');
    const repeated = await request(app).get('/api/messages/C123TEST?limit=5&limit=6');
    expect(repeated.status).toBe(400);
  });

  test('unknown channel ID yields empty messages, not an error', async () => {
    const res = await request(app).get('/api/messages/C404TEST');
    expect(res.status).toBe(200);
    expect(res.body.messages).toEqual([]);
  });

  test('path traversal via URI-decoded channel ID is rejected with 400', async () => {
    // Express decodes %2F → '/' before the route sees the param
    const probes = [
      '..%2Fsecret', // ../secret → escapes DATA_DIR
      'C123TEST%2F..%2F..%2F..%2Fetc%2Fpasswd',
      '..%5Csecret', // backslash variant
      '.', '..',
    ];
    for (const probe of probes) {
      const res = await request(app).get(`/api/messages/${probe}`);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid channel ID');
    }
  });
});

describe('GET /api/emoji/:name', () => {
  test('serves an archived emoji image', async () => {
    const res = await request(app).get('/api/emoji/test');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/png/);
  });

  test('missing emoji is a 404', async () => {
    const res = await request(app).get('/api/emoji/nope');
    expect(res.status).toBe(404);
  });

  test('path traversal via URI-decoded emoji name is rejected with 400', async () => {
    const probes = [
      '..%2Fsecret',
      '..%2F..%2F..%2Fsecret',
      '..%5Csecret',
      '..',
    ];
    for (const probe of probes) {
      const res = await request(app).get(`/api/emoji/${probe}`);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Invalid emoji name');
    }
  });
});
