import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { createSearchIndex } from "../search.js";

// Mock the config module so getMessageJsonFiles uses our test channels.json
vi.mock("../config.js", () => ({
  CHANNELS_DATA_PATH: "", // Will be set per test
}));

import * as config from "../config.js";

describe("createSearchIndex", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "search-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("indexes top-level messages", async () => {
    const channelId = "C123TEST";
    const messages = [
      { ts: "1000.000", type: "message", text: "hello world" },
      { ts: "2000.000", type: "message", text: "goodbye world" },
    ];

    // Write test data
    fs.writeFileSync(path.join(tmpDir, `${channelId}.json`), JSON.stringify(messages));
    fs.writeFileSync(path.join(tmpDir, "channels.json"), JSON.stringify([{ id: channelId }]));
    // Point config at our channels.json
    (config as any).CHANNELS_DATA_PATH = path.join(tmpDir, "channels.json");

    const outFile = path.join(tmpDir, "search-index.json");
    await createSearchIndex(tmpDir, outFile);

    const index = JSON.parse(fs.readFileSync(outFile, "utf8"));
    // Index keys are namespaced with the channel file so a bare ts can
    // never collide across channels.
    expect(index[`${channelId}.json:1000.000`]).toEqual({
      text: "hello world",
      file: `${channelId}.json`,
      ts: "1000.000",
    });
    expect(index[`${channelId}.json:2000.000`].text).toBe("goodbye world");
    // Top-level messages should NOT have thread_ts
    expect(index[`${channelId}.json:1000.000`].thread_ts).toBeUndefined();
  });

  test("indexes thread replies with thread_ts", async () => {
    const channelId = "C456TEST";
    const messages = [
      {
        ts: "1000.000",
        type: "message",
        text: "thread parent",
        reply_count: 2,
        thread_ts: "1000.000",
        replies: [
          { ts: "1000.001", type: "message", text: "first reply", thread_ts: "1000.000" },
          { ts: "1000.002", type: "message", text: "second reply", thread_ts: "1000.000" },
        ],
      },
      { ts: "2000.000", type: "message", text: "standalone" },
    ];

    fs.writeFileSync(path.join(tmpDir, `${channelId}.json`), JSON.stringify(messages));
    fs.writeFileSync(path.join(tmpDir, "channels.json"), JSON.stringify([{ id: channelId }]));
    (config as any).CHANNELS_DATA_PATH = path.join(tmpDir, "channels.json");

    const outFile = path.join(tmpDir, "search-index.json");
    await createSearchIndex(tmpDir, outFile);

    const index = JSON.parse(fs.readFileSync(outFile, "utf8"));

    // Parent message indexed without thread_ts
    expect(index[`${channelId}.json:1000.000`].text).toBe("thread parent");
    expect(index[`${channelId}.json:1000.000`].thread_ts).toBeUndefined();

    // Replies indexed with thread_ts pointing to parent
    expect(index[`${channelId}.json:1000.001`]).toEqual({
      text: "first reply",
      file: `${channelId}.json`,
      ts: "1000.001",
      thread_ts: "1000.000",
    });
    expect(index[`${channelId}.json:1000.002`].text).toBe("second reply");
    expect(index[`${channelId}.json:1000.002`].thread_ts).toBe("1000.000");

    // Standalone message — no thread_ts
    expect(index[`${channelId}.json:2000.000`].thread_ts).toBeUndefined();
  });

  test("skips replies with no text content", async () => {
    const channelId = "C789TEST";
    const messages = [
      {
        ts: "1000.000",
        type: "message",
        text: "parent",
        reply_count: 1,
        replies: [
          { ts: "1000.001", type: "message" }, // no text
        ],
      },
    ];

    fs.writeFileSync(path.join(tmpDir, `${channelId}.json`), JSON.stringify(messages));
    fs.writeFileSync(path.join(tmpDir, "channels.json"), JSON.stringify([{ id: channelId }]));
    (config as any).CHANNELS_DATA_PATH = path.join(tmpDir, "channels.json");

    const outFile = path.join(tmpDir, "search-index.json");
    await createSearchIndex(tmpDir, outFile);

    const index = JSON.parse(fs.readFileSync(outFile, "utf8"));
    expect(index[`${channelId}.json:1000.000`]).toBeDefined();
    expect(index[`${channelId}.json:1000.001`]).toBeUndefined();
  });

  test("same ts in two channels does not collide", async () => {
    const messages = [
      { ts: "1000.000", type: "message", text: "in channel one" },
    ];
    fs.writeFileSync(path.join(tmpDir, "C111TEST.json"), JSON.stringify(messages));
    fs.writeFileSync(
      path.join(tmpDir, "C222TEST.json"),
      JSON.stringify([{ ts: "1000.000", type: "message", text: "in channel two" }])
    );
    fs.writeFileSync(
      path.join(tmpDir, "channels.json"),
      JSON.stringify([{ id: "C111TEST" }, { id: "C222TEST" }])
    );
    (config as any).CHANNELS_DATA_PATH = path.join(tmpDir, "channels.json");

    const outFile = path.join(tmpDir, "search-index.json");
    await createSearchIndex(tmpDir, outFile);

    const index = JSON.parse(fs.readFileSync(outFile, "utf8"));
    expect(index["C111TEST.json:1000.000"].text).toBe("in channel one");
    expect(index["C222TEST.json:1000.000"].text).toBe("in channel two");
  });

  test("falls back to scanning the data dir when channels.json is missing", async () => {
    // No channels.json written; mock points at a path that doesn't exist
    (config as any).CHANNELS_DATA_PATH = path.join(tmpDir, "does-not-exist.json");

    fs.writeFileSync(
      path.join(tmpDir, "C111TEST.json"),
      JSON.stringify([{ ts: "1000.000", type: "message", text: "scanned channel" }])
    );
    // Metadata files must not be mistaken for channel data
    fs.writeFileSync(path.join(tmpDir, "users.json"), JSON.stringify({}));
    fs.writeFileSync(path.join(tmpDir, "search-index.json"), JSON.stringify({}));

    const outFile = path.join(tmpDir, "search-index.json");
    await createSearchIndex(tmpDir, outFile);

    const index = JSON.parse(fs.readFileSync(outFile, "utf8"));
    expect(index["C111TEST.json:1000.000"].text).toBe("scanned channel");
    expect(Object.keys(index)).toHaveLength(1);
  });

  test("writes compact JSON (no pretty-print bloat)", async () => {
    const channelId = "C123TEST";
    fs.writeFileSync(
      path.join(tmpDir, `${channelId}.json`),
      JSON.stringify([{ ts: "1000.000", type: "message", text: "hello world" }])
    );
    fs.writeFileSync(path.join(tmpDir, "channels.json"), JSON.stringify([{ id: channelId }]));
    (config as any).CHANNELS_DATA_PATH = path.join(tmpDir, "channels.json");

    const outFile = path.join(tmpDir, "search-index.json");
    await createSearchIndex(tmpDir, outFile);

    const raw = fs.readFileSync(outFile, "utf8");
    expect(raw).not.toContain("\n");
    expect(JSON.parse(raw)["C123TEST.json:1000.000"].text).toBe("hello world");
  });
});
