import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// slack.ts pulls token + path helpers from config.js; mock it so tests
// never touch the real cwd-derived paths or a real token.
vi.mock("../config.js", () => ({
  config: { token: "xoxp-test-token" },
  EMOJIS_DIR: "/tmp/test-emojis",
  getAvatarFilePath: (id: string, ext: string) => `/tmp/test-avatars/${id}${ext}`,
  getChannelUploadFilePath: (id: string, name: string) =>
    `/tmp/test-files/${id}/${name}`,
}));

import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { downloadURL } from "../slack.js";

let scratch: string;
const fetchMock = vi.fn();

beforeEach(async () => {
  scratch = path.join(
    os.tmpdir(),
    `slack-archive-dl-test-${crypto.randomBytes(8).toString("hex")}`,
  );
  await fs.ensureDir(scratch);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.remove(scratch);
});

/**
 * Minimal Response-shaped object for the mocked global fetch — only the
 * members downloadURL reads.
 */
function mockResponse(opts: {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}) {
  const status = opts.status ?? 200;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name: string) => opts.headers?.[name.toLowerCase()] ?? null,
    },
    arrayBuffer: async () => new TextEncoder().encode(opts.body ?? "file-content"),
  };
}

function target() {
  return path.join(scratch, `file-${crypto.randomBytes(4).toString("hex")}.png`);
}

describe("downloadURL auth allowlist", () => {
  test("sends the Bearer token to files.slack.com", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({}));
    const filePath = target();
    await downloadURL("https://files.slack.com/files-pri/T123/f.png", filePath);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer xoxp-test-token");
    expect(await fs.readFile(filePath, "utf8")).toBe("file-content");
  });

  test("never sends the token to a non-Slack host", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({}));
    await downloadURL("https://evil.example.com/f.png", target());

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers).toEqual({});
  });

  test("never sends the token over http:// even to a Slack host", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({}));
    await downloadURL("http://files.slack.com/f.png", target());

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers).toEqual({});
  });

  test("authorize: false sends no token even to a Slack host", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({}));
    await downloadURL("https://files.slack.com/f.png", target(), {
      authorize: false,
    });

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers).toEqual({});
  });
});

describe("downloadURL redirects", () => {
  test("drops the Authorization header when redirected off Slack hosts", async () => {
    fetchMock
      .mockResolvedValueOnce(
        mockResponse({
          status: 302,
          headers: { location: "https://cdn.example.com/signed-url.png" },
        }),
      )
      .mockResolvedValueOnce(mockResponse({ body: "signed" }));
    const filePath = target();
    await downloadURL("https://files.slack.com/files-pri/T123/f.png", filePath);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [redirectUrl, redirectInit] = fetchMock.mock.calls[0];
    expect(redirectInit.headers.Authorization).toBe("Bearer xoxp-test-token");

    const [finalUrl, finalInit] = fetchMock.mock.calls[1];
    expect(finalUrl).toBe("https://cdn.example.com/signed-url.png");
    expect(finalInit.headers).toEqual({}); // pre-signed URL carries its own auth
    expect(await fs.readFile(filePath, "utf8")).toBe("signed");
  });

  test("keeps the Authorization header when redirected to another Slack host", async () => {
    fetchMock
      .mockResolvedValueOnce(
        mockResponse({
          status: 301,
          headers: { location: "https://files.slack.com/files-tmb/T123/f.png" },
        }),
      )
      .mockResolvedValueOnce(mockResponse({}));
    await downloadURL("https://files.slack.com/files-pri/T123/f.png", target());

    const [, secondInit] = fetchMock.mock.calls[1];
    expect(secondInit.headers.Authorization).toBe("Bearer xoxp-test-token");
  });

  test("gives up after MAX_REDIRECTS hops without writing a file", async () => {
    const redirect = mockResponse({
      status: 302,
      headers: { location: "https://files.slack.com/loop.png" },
    });
    fetchMock.mockResolvedValue(redirect);
    const filePath = target();
    await downloadURL("https://files.slack.com/loop.png", filePath);

    expect(fetchMock).toHaveBeenCalledTimes(6); // MAX_REDIRECTS + 1
    expect(await fs.pathExists(filePath)).toBe(false);
  });
});

describe("downloadURL response validation", () => {
  test("does not write error responses (HTTP 404)", async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({ status: 404, body: "not found" }));
    const filePath = target();
    await downloadURL("https://files.slack.com/missing.png", filePath);

    expect(await fs.pathExists(filePath)).toBe(false);
  });

  test("refuses to save an HTML sign-in page as a file", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        headers: { "content-type": "text/html; charset=utf-8" },
        body: "<html><body>Please sign in</body></html>",
      }),
    );
    const filePath = target();
    await downloadURL("https://files.slack.com/f.png", filePath);

    expect(await fs.pathExists(filePath)).toBe(false);
  });

  test("allows an HTML response when the file really is HTML", async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        headers: { "content-type": "text/html" },
        body: "<p>legit page</p>",
      }),
    );
    const filePath = target();
    await downloadURL("https://files.slack.com/f.html", filePath, {
      expectedMimetype: "text/html",
    });

    expect(await fs.readFile(filePath, "utf8")).toBe("<p>legit page</p>");
  });

  test("skips the download when the file already exists (default)", async () => {
    const filePath = target();
    await fs.writeFile(filePath, "already-here");
    await downloadURL("https://files.slack.com/f.png", filePath);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await fs.readFile(filePath, "utf8")).toBe("already-here");
  });
});
