import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { format } from "date-fns";
import { createSnapshot, rotateSnapshots, runSnapshot, runSnapshotOnly } from "../snapshot.js";

let scratch: string;

beforeEach(async () => {
  scratch = path.join(
    os.tmpdir(),
    `slack-archive-snapshot-test-${crypto.randomBytes(8).toString("hex")}`,
  );
  await fs.ensureDir(scratch);
});

afterEach(async () => {
  await fs.remove(scratch);
});

describe("createSnapshot", () => {
  test("copies dataDir into backupsDir/YYYY-MM-DD, excluding files/ by default", async () => {
    const dataDir = path.join(scratch, "data");
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(dataDir);
    await fs.writeFile(path.join(dataDir, "foo.json"), '{"hi":1}');
    await fs.ensureDir(path.join(dataDir, "files", "C123"));
    await fs.writeFile(path.join(dataDir, "files", "C123", "a.txt"), "hello");
    // Prefix safety: dirs that merely start with "files" must be copied.
    await fs.ensureDir(path.join(dataDir, "files-archive"));
    await fs.writeFile(path.join(dataDir, "files-archive", "b.txt"), "keep");

    await createSnapshot(dataDir, backupsDir, new Date("2026-04-12T10:00:00Z"));

    const target = path.join(backupsDir, "2026-04-12");
    expect(await fs.pathExists(target)).toBe(true);
    expect(await fs.readFile(path.join(target, "foo.json"), "utf8")).toBe('{"hi":1}');
    // Media tree excluded in the metadata-only default.
    expect(await fs.pathExists(path.join(target, "files"))).toBe(false);
    // ...but lookalike names survive.
    expect(
      await fs.readFile(path.join(target, "files-archive", "b.txt"), "utf8"),
    ).toBe("keep");
  });

  test("includes the files/ media tree when includeFiles is true", async () => {
    const dataDir = path.join(scratch, "data");
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(dataDir);
    await fs.writeFile(path.join(dataDir, "foo.json"), '{"hi":1}');
    await fs.ensureDir(path.join(dataDir, "files", "C123"));
    await fs.writeFile(path.join(dataDir, "files", "C123", "a.txt"), "hello");

    await createSnapshot(dataDir, backupsDir, new Date("2026-04-12T10:00:00Z"), {
      includeFiles: true,
    });

    const target = path.join(backupsDir, "2026-04-12");
    expect(
      await fs.readFile(path.join(target, "files", "C123", "a.txt"), "utf8"),
    ).toBe("hello");
  });

  test("overwrites an existing same-day snapshot (no merge)", async () => {
    const dataDir = path.join(scratch, "data");
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(dataDir);
    await fs.writeFile(path.join(dataDir, "new.json"), "new");

    // Pre-seed a stale snapshot with a file that should NOT survive.
    const staleTarget = path.join(backupsDir, "2026-04-12");
    await fs.ensureDir(staleTarget);
    await fs.writeFile(path.join(staleTarget, "old.json"), "old");

    await createSnapshot(dataDir, backupsDir, new Date("2026-04-12T10:00:00Z"));

    expect(await fs.pathExists(path.join(staleTarget, "new.json"))).toBe(true);
    expect(await fs.pathExists(path.join(staleTarget, "old.json"))).toBe(false);
  });
});

describe("rotateSnapshots", () => {
  test("keeps the N most recent dated directories, deletes the rest", async () => {
    const backupsDir = path.join(scratch, "backups");
    const dates = [
      "2026-04-06",
      "2026-04-07",
      "2026-04-08",
      "2026-04-09",
      "2026-04-10",
      "2026-04-11",
      "2026-04-12",
    ];
    for (const d of dates) {
      await fs.ensureDir(path.join(backupsDir, d));
    }

    await rotateSnapshots(backupsDir, 5);

    const remaining = (await fs.readdir(backupsDir)).sort();
    expect(remaining).toEqual([
      "2026-04-08",
      "2026-04-09",
      "2026-04-10",
      "2026-04-11",
      "2026-04-12",
    ]);
  });

  test("ignores entries that don't match YYYY-MM-DD", async () => {
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(path.join(backupsDir, "2026-04-12"));
    await fs.ensureDir(path.join(backupsDir, "2026-04-11"));
    await fs.ensureDir(path.join(backupsDir, "README.md"));
    await fs.ensureDir(path.join(backupsDir, "not-a-date"));
    await fs.writeFile(path.join(backupsDir, "stray.txt"), "hi");

    await rotateSnapshots(backupsDir, 5);

    const remaining = (await fs.readdir(backupsDir)).sort();
    expect(remaining).toEqual([
      "2026-04-11",
      "2026-04-12",
      "README.md",
      "not-a-date",
      "stray.txt",
    ]);
  });

  test("is a no-op when fewer dirs exist than keep count", async () => {
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(path.join(backupsDir, "2026-04-11"));
    await fs.ensureDir(path.join(backupsDir, "2026-04-12"));

    const deleted = await rotateSnapshots(backupsDir, 5);

    expect(deleted).toEqual([]);
    const remaining = (await fs.readdir(backupsDir)).sort();
    expect(remaining).toEqual(["2026-04-11", "2026-04-12"]);
  });

  test("is a no-op when backupsDir does not exist", async () => {
    const backupsDir = path.join(scratch, "does-not-exist");

    const deleted = await rotateSnapshots(backupsDir, 5);

    expect(deleted).toEqual([]);
    expect(await fs.pathExists(backupsDir)).toBe(false);
  });

  test("skips an undeletable snapshot instead of failing the rotation", async () => {
    const backupsDir = path.join(scratch, "backups");
    for (const d of ["2026-04-10", "2026-04-11", "2026-04-12"]) {
      await fs.ensureDir(path.join(backupsDir, d));
    }

    // Same root-owned-leftover simulation as the pruneStaleBackups test: an
    // undeletable dir must not stop the rotation or make a successful
    // snapshot report itself as failed.
    const stuck = path.join(backupsDir, "2026-04-10");
    await fs.writeFile(path.join(stuck, "old.json"), "{}");
    await fs.chmod(stuck, 0o500);

    try {
      const deleted = await rotateSnapshots(backupsDir, 2);

      expect(deleted).toEqual([]);
      expect((await fs.readdir(backupsDir)).sort()).toEqual([
        "2026-04-10",
        "2026-04-11",
        "2026-04-12",
      ]);
    } finally {
      await fs.chmod(stuck, 0o700);
    }
  });
});

describe("runSnapshot", () => {
  test("creates today's snapshot and rotates to keep 5", async () => {
    const dataDir = path.join(scratch, "data");
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(dataDir);
    await fs.writeFile(path.join(dataDir, "today.json"), "today");

    // Pre-seed 5 older snapshots; after runSnapshot there should be
    // 5 total (the 4 most recent existing + today's new one).
    const seededDates = [
      "2020-01-01",
      "2020-01-02",
      "2020-01-03",
      "2020-01-04",
      "2020-01-05",
    ];
    for (const d of seededDates) {
      await fs.ensureDir(path.join(backupsDir, d));
    }

    await runSnapshot(dataDir, backupsDir);

    const remaining = (await fs.readdir(backupsDir)).sort();
    // Today's dir is always >= 2026-04-12, so it sorts to the end
    // and the oldest seeded one (2020-01-01) gets pruned.
    expect(remaining.length).toBe(5);
    expect(remaining.includes("2020-01-01")).toBe(false);
    // Use the same local-time formatter as createSnapshot to avoid
    // a UTC-vs-local timezone off-by-one near midnight.
    const today = format(new Date(), "yyyy-MM-dd");
    expect(remaining.includes(today)).toBe(true);
    expect(
      await fs.readFile(path.join(backupsDir, today, "today.json"), "utf8"),
    ).toBe("today");
  });
});

describe("runSnapshotOnly", () => {
  test("snapshots the data dir and rotates, with no archive run involved", async () => {
    const dataDir = path.join(scratch, "data");
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(dataDir);
    await fs.writeFile(path.join(dataDir, "slack-archive.json"), "{}");
    // Two older snapshots, keep=2: the oldest must be rotated away.
    await fs.ensureDir(path.join(backupsDir, "2020-01-01"));
    await fs.ensureDir(path.join(backupsDir, "2020-01-02"));

    const today = format(new Date(), "yyyy-MM-dd");
    const target = await runSnapshotOnly(dataDir, backupsDir, 2);

    expect(target).toBe(path.join(backupsDir, today));
    expect(
      await fs.readFile(path.join(target, "slack-archive.json"), "utf8"),
    ).toBe("{}");

    const remaining = (await fs.readdir(backupsDir)).sort();
    expect(remaining.includes("2020-01-01")).toBe(false);
    expect(remaining).toContain(today);
  });

  test("refuses a missing data dir instead of rotating history away", async () => {
    const backupsDir = path.join(scratch, "backups");
    await fs.ensureDir(path.join(backupsDir, "2020-01-01"));

    await expect(
      runSnapshotOnly(path.join(scratch, "nope"), backupsDir, 0),
    ).rejects.toThrow(/does not exist/);

    // The good older snapshot is still there: the guard ran before any copy
    // or rotation, so a broken cron run can't eat history.
    expect(await fs.readdir(backupsDir)).toEqual(["2020-01-01"]);
  });

  test("refuses an empty data dir", async () => {
    const dataDir = path.join(scratch, "data");
    await fs.ensureDir(dataDir);

    await expect(
      runSnapshotOnly(dataDir, path.join(scratch, "backups")),
    ).rejects.toThrow(/is empty/);
  });
});
