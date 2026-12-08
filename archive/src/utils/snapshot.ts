import fs from "fs-extra";
import path from "node:path";
import { format } from "date-fns";
import { logger } from "./logger.js";

/**
 * fs.copy filter that skips `dataDir/files` unless `includeFiles` is set.
 *
 * The files/ tree is append-only — the archiver never rewrites or deletes
 * media, only adds to it — and it holds ~97% of the archive's bytes. Media
 * therefore needs replication (the 3-2-1 rsync of appdata), not in-app
 * versioned copies; excluding it makes backups and snapshots metadata-only
 * (~3% of the data dir) while still covering everything a run can corrupt.
 */
export function copyFilter(dataDir: string, includeFiles: boolean) {
  return (src: string) => {
    if (includeFiles) return true;
    const rel = path.relative(dataDir, src);
    return rel !== "files" && !rel.startsWith(`files${path.sep}`);
  };
}

export interface SnapshotOptions {
  /** Include data/files/ media in the snapshot (default: metadata only). */
  includeFiles?: boolean;
}

/**
 * Copies `dataDir` into `backupsDir/YYYY-MM-DD/`, where the date comes
 * from the caller (injected for testability). If the target dir already
 * exists (e.g. a same-day re-snapshot), it is removed first so the
 * result is an exact mirror of the current dataDir, not a merge.
 * By default the `files/` media tree is excluded (see copyFilter).
 */
export async function createSnapshot(
  dataDir: string,
  backupsDir: string,
  date: Date,
  options: SnapshotOptions = {},
): Promise<string> {
  const dateDir = format(date, "yyyy-MM-dd");
  const target = path.join(backupsDir, dateDir);

  await fs.ensureDir(backupsDir);
  await fs.remove(target);
  await fs.copy(dataDir, target, {
    filter: copyFilter(dataDir, options.includeFiles ?? false),
  });

  return target;
}

const DATE_DIR_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Deletes all but the `keep` most recent YYYY-MM-DD directories under
 * `backupsDir`. Entries that don't match the date pattern are ignored
 * entirely (never listed, never deleted). A missing backupsDir is a
 * no-op, not an error.
 */
export async function rotateSnapshots(
  backupsDir: string,
  keep: number,
): Promise<string[]> {
  if (!(await fs.pathExists(backupsDir))) {
    return [];
  }

  const entries = await fs.readdir(backupsDir);
  const dateDirs = entries
    .filter((name) => DATE_DIR_PATTERN.test(name))
    .sort()
    .reverse(); // descending: newest first

  const toDelete = dateDirs.slice(keep);
  const deleted: string[] = [];
  for (const name of toDelete) {
    // Best-effort per entry, like pruneStaleBackups: a snapshot dir written by
    // an earlier run as root is undeletable for the container user, and one
    // such dir must not stop the rotation (nor make a successful snapshot
    // report itself as failed).
    try {
      await fs.remove(path.join(backupsDir, name));
      deleted.push(name);
    } catch (error) {
      logger.warn(
        `Could not delete snapshot ${name} — it is probably owned by another uid (a run as root). Delete it on the host or chown the appdata dir. Continuing.`,
        { error: String(error) },
      );
    }
  }
  return deleted;
}

/**
 * Take a dated snapshot of `dataDir` into `backupsDir`, then prune
 * old snapshots down to `keep` (default 5). Uses the current date.
 * Returns the path of the snapshot that was just created.
 */
export async function runSnapshot(
  dataDir: string,
  backupsDir: string,
  keep: number = 5,
  options: SnapshotOptions = {},
): Promise<string> {
  const target = await createSnapshot(dataDir, backupsDir, new Date(), options);
  await rotateSnapshots(backupsDir, keep);
  return target;
}

/**
 * Snapshot `dataDir` without archiving first — the `--snapshot-only` cron
 * path ("copy the latest archive somewhere safe"). No token, no Slack calls.
 *
 * Refuses a missing or empty data dir rather than snapshotting nothing: the
 * copy would be empty, and rotation would then delete a good older snapshot
 * in favour of it. Throwing is the point — the CLI turns it into a non-zero
 * exit so an operator sees it instead of silently losing history.
 */
export async function runSnapshotOnly(
  dataDir: string,
  backupsDir: string,
  keep: number = 5,
  options: SnapshotOptions = {},
): Promise<string> {
  if (!(await fs.pathExists(dataDir))) {
    throw new Error(`Refusing to snapshot: data dir ${dataDir} does not exist`);
  }
  if ((await fs.readdir(dataDir)).length === 0) {
    throw new Error(`Refusing to snapshot: data dir ${dataDir} is empty`);
  }

  return runSnapshot(dataDir, backupsDir, keep, options);
}
