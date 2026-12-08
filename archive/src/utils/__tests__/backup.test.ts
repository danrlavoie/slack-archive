import { afterEach, beforeEach, describe, expect, test } from "vitest";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { pruneStaleBackups } from "../backup.js";

let scratch: string;

beforeEach(async () => {
  scratch = path.join(
    os.tmpdir(),
    `slack-archive-backup-test-${crypto.randomBytes(8).toString("hex")}`,
  );
  await fs.ensureDir(scratch);
});

afterEach(async () => {
  await fs.remove(scratch);
});

function makeBackupsDir(...entries: string[]) {
  const backupsDir = path.join(scratch, "backups");
  for (const entry of entries) {
    fs.ensureDirSync(path.join(backupsDir, entry));
  }
  return backupsDir;
}

describe("pruneStaleBackups", () => {
  test("deletes all data_backup_* dirs with default keep=0, newest first", async () => {
    const backupsDir = makeBackupsDir(
      "data_backup_1000",
      "data_backup_2000",
      "data_backup_3000",
    );

    const deleted = await pruneStaleBackups(backupsDir);

    expect(deleted).toEqual([
      "data_backup_3000",
      "data_backup_2000",
      "data_backup_1000",
    ]);
    expect(await fs.readdir(backupsDir)).toEqual([]);
  });

  test("keeps the newest N backups when keep > 0", async () => {
    const backupsDir = makeBackupsDir(
      "data_backup_1000",
      "data_backup_2000",
      "data_backup_3000",
    );

    const deleted = await pruneStaleBackups(backupsDir, 1);

    expect(deleted).toEqual(["data_backup_2000", "data_backup_1000"]);
    expect(await fs.readdir(backupsDir)).toEqual(["data_backup_3000"]);
  });

  test("never touches dated snapshot dirs or unrelated entries", async () => {
    const backupsDir = makeBackupsDir(
      "data_backup_1000",
      "2026-04-12",
      "2026-04-19",
      "data_backup_not-a-number",
      "something-else",
    );
    fs.writeFileSync(path.join(backupsDir, "data_backup_5000.txt"), "file");

    const deleted = await pruneStaleBackups(backupsDir);

    expect(deleted).toEqual(["data_backup_1000"]);
    expect((await fs.readdir(backupsDir)).sort()).toEqual([
      "2026-04-12",
      "2026-04-19",
      "data_backup_5000.txt",
      "data_backup_not-a-number",
      "something-else",
    ]);
  });

  test("missing backupsDir is a no-op", async () => {
    const deleted = await pruneStaleBackups(path.join(scratch, "nope"));
    expect(deleted).toEqual([]);
  });

  test("empty backupsDir is a no-op", async () => {
    const backupsDir = makeBackupsDir();
    const deleted = await pruneStaleBackups(backupsDir);
    expect(deleted).toEqual([]);
  });
});
