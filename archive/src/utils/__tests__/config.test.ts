import { describe, expect, test } from "vitest";
import path from "node:path";
import { CONFIG_DIR, OUT_DIR, TOKEN_FILE, parseCliArguments } from "../../config.js";

describe("archive config paths", () => {
  test("CONFIG_DIR is a sibling of data/ under OUT_DIR", () => {
    expect(CONFIG_DIR).toBe(path.join(OUT_DIR, "config"));
  });

  test("TOKEN_FILE lives under CONFIG_DIR", () => {
    expect(TOKEN_FILE).toBe(path.join(CONFIG_DIR, ".token"));
  });
});

describe("parseCliArguments", () => {
  test("--snapshot-only parses as a boolean flag", () => {
    const result = parseCliArguments(["--automatic", "--snapshot-only"]);
    expect(result.error).toBeNull();
    expect(result.values["snapshot-only"]).toBe(true);
  });

  test("parses boolean and value flags", () => {
    const result = parseCliArguments([
      "--automatic",
      "--snapshot",
      "--snapshot-keep",
      "14",
      "--exclude-channels",
      "C111,C222",
    ]);
    expect(result.error).toBeNull();
    expect(result.values.automatic).toBe(true);
    expect(result.values.snapshot).toBe(true);
    expect(result.values["snapshot-keep"]).toBe("14");
    expect(result.values["exclude-channels"]).toBe("C111,C222");
  });

  test("unknown flags are a hard error, not silently ignored", () => {
    const result = parseCliArguments(["--automatic", "--snapshott"]);
    expect(result.values).toEqual({});
    expect(result.error).toMatch(/snapshott/);
  });

  test("missing value for a string option is an error", () => {
    const result = parseCliArguments(["--channel-types"]);
    expect(result.error).toMatch(/channel-types/);
  });

  test("no arguments yields empty values", () => {
    const result = parseCliArguments([]);
    expect(result.error).toBeNull();
    expect(result.values).toEqual({});
  });

  test("help flags parse without error", () => {
    expect(parseCliArguments(["--help"]).error).toBeNull();
    expect(parseCliArguments(["-h"]).error).toBeNull();
  });
});
