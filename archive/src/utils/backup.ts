import { AUTOMATIC_MODE, BACKUPS_DIR, DATA_DIR, NO_BACKUP } from "../config.js";
import { copyFilter, SnapshotOptions } from "./snapshot.js";
import fs from "fs-extra";
import { rimraf } from "rimraf";
import path from "path";
import { confirm } from "@inquirer/prompts";
import { logger } from "./logger.js";

export interface RetryOptions {
    retries: number;
    name?: string;
}

const defaultOptions: RetryOptions = {
    retries: 3,
};

/**
 * Utility function to retry an operation a specified number of times
 * with a delay between attempts. If the operation fails, it will
 * log a warning and retry after a delay, up to the specified number
 * of retries. If all attempts fail, it will throw the last error.
 * @param options {Partial<RetryOptions>} Options for the retry mechanism, i.e. name of operation
 * @param operation A JS function to be executed. If it throws an error, it will be retried.
 * @param attempt count of the current attempt, starts at 0.
 * @returns {Promise<T>} A promise that resolves to the result of the operation if successful.
 * @throws {Error} Throws the last error if all retry attempts fail.
 */
export async function retry<T>(
    options: Partial<RetryOptions>,
    operation: () => T,
    attempt = 0,
): Promise<T> {
    let mergedOptions = { ...defaultOptions, ...options };

    try {
        return operation();
    } catch (error) {
        if (attempt >= mergedOptions.retries) {
            throw error;
        }

        const ms = 250 + attempt * 250;

        if (mergedOptions.name) {
            logger.warn(`Operation "${options.name}" failed, retrying in ${ms}ms`);
        }

        await wait(ms);

        return retry(options, operation, attempt + 1);
    }
}

/**
 * Helper function to wait for a specified number of milliseconds.
 * This is used to introduce a delay between retries in the retry function.
 * @param ms {number} The number of milliseconds to wait. Defaults to 250ms.
 * @returns {Promise<void>} A promise that resolves after the specified delay through setTimeout.
 */
function wait(ms = 250) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

/**
 * Creates a backup of the current data directory by copying its contents
 * to a specified backup directory. If the data directory does not exist
 * or is empty, no backup is created. If the NO_BACKUP flag is set, no
 * backup will be created regardless of the data directory's state.
 * @param backupDir Path to the backup directory where the data will be copied.
 * @returns {Promise<void>} Promise that resolves when the backup is created or skipped.
 */
export async function createBackup(
    backupDir: string,
    options: SnapshotOptions = {},
) {
    logger.debug('Creating backup');
    if (NO_BACKUP) {
        logger.info("Skipping backup creation due to NO_BACKUP flag.");
        return;
    }
    if (!fs.existsSync(DATA_DIR)) {
        logger.info("No data directory found. Skipping backup creation.");
        return;
    }

    const hasFiles = fs.readdirSync(DATA_DIR);

    if (hasFiles.length === 0) {
        logger.info("Data directory is empty. Skipping backup creation.");
        return;
    }

    logger.info(`Existing data directory found. Creating backup: ${backupDir}`);

    await fs.copy(DATA_DIR, backupDir, {
        filter: copyFilter(DATA_DIR, options.includeFiles ?? false),
    });

    logger.info(`Backup created.`);
}

/**
 * Deletes a backup directory permanently if it exists. If the directory
 * does not exist, the function will return without doing anything.
 *
 * Deletion is always permanent (rimraf). The archiver runs on servers and
 * inside Docker where there is no trash to move to: `trash` either fails
 * headless, or worse "succeeds" by copying a bind-mounted directory into
 * the container's writable layer.
 * @param backupDir Path to the backup directory to be deleted.
 * If the directory does not exist, the function will return without doing anything.
 * @returns {Promise<void>} Promise that resolves when the backup is deleted or skipped.
 */
export async function deleteBackup(backupDir: string) {
    if (!fs.existsSync(backupDir)) {
        return;
    }

    try {
        await rimraf(backupDir);
    } catch (error) {
        logger.error(`Deleting backup failed.`, { error });
    }
}

const SAFETY_BACKUP_PATTERN = /^data_backup_(\d+)$/;

/**
 * Lists pre-run safety backups (data_backup_<timestamp> directories) in
 * `backupsDir`, newest first. Dated snapshot dirs (YYYY-MM-DD) and anything
 * else are ignored.
 */
function listSafetyBackups(
    backupsDir: string,
): Array<{ name: string; path: string; ts: number }> {
    if (!fs.existsSync(backupsDir)) {
        return [];
    }

    return fs
        .readdirSync(backupsDir)
        .flatMap((entry) => {
            const match = SAFETY_BACKUP_PATTERN.exec(entry);
            if (!match) return [];

            const dir = path.join(backupsDir, entry);
            if (!fs.statSync(dir).isDirectory()) return [];

            return [{ name: entry, path: dir, ts: Number(match[1]) }];
        })
        .sort((a, b) => b.ts - a.ts); // newest first
}

/**
 * Garbage-collects stale pre-run safety backups: deletes all but the `keep`
 * newest `data_backup_*` directories under `backupsDir`.
 *
 * Safety backups are transient — every run creates one and deletes it on
 * success; only failed runs leave theirs behind. Because a failed run never
 * reaches its own cleanup, this must run at the START of a run (before the
 * new backup is created) so a crash loop cannot accumulate unbounded full
 * copies of the data dir. Dated snapshot dirs are left to
 * `rotateSnapshots()` (the weekly rotation).
 * @param backupsDir Directory containing the backups.
 * @param keep How many of the newest safety backups to retain (default 0).
 * @returns {Promise<Array<string>>} Names of the deleted backup directories.
 */
export async function pruneStaleBackups(
    backupsDir: string,
    keep = 0,
): Promise<Array<string>> {
    const stale = listSafetyBackups(backupsDir).slice(keep);

    const pruned: Array<string> = [];

    // Best-effort per entry. A leftover can be undeletable for the container
    // user: files written by an earlier run of the container as root, or the
    // root-owned `.Trash-0/` scaffolding the pre-rimraf trash-based
    // deleteBackup left behind. Housekeeping must never abort an archive run
    // (same per-unit isolation as the channel loop) — warn and move on.
    for (const backup of stale) {
        try {
            await rimraf(backup.path);
            pruned.push(backup.name);
        } catch (error) {
            logger.warn(
                `Could not delete stale safety backup ${backup.name} — it is probably owned by another uid (a run as root). Delete it on the host or chown the appdata dir. Continuing.`,
                { error: String(error) },
            );
        }
    }

    if (pruned.length > 0) {
        logger.info(
            `Pruned ${pruned.length} stale safety backup(s): ${pruned.join(", ")}`,
        );
    }

    return pruned;
}

/**
 * Deletes older backups found in the OUT_DIR directory.
 * It checks for directories that start with "data_backup_" and prompts the user
 * to confirm deletion. If the AUTOMATIC_MODE flag is set, it will skip the deletion
 * and log a message instead.
 * If the user confirms, it will delete the directories.
 * @returns {Promise<void>} Promise that resolves when older backups are deleted or skipped.
 */
export async function deleteOlderBackups() {
    try {
        const oldBackupNames: Array<string> = [];
        const oldBackupPaths: Array<string> = [];

        for (const entry of fs.readdirSync(BACKUPS_DIR)) {
            const isBackup = entry.startsWith("data_backup_");
            if (!isBackup) continue;

            const dir = path.join(BACKUPS_DIR, entry);
            if (!fs.statSync(dir).isDirectory()) continue;

            oldBackupPaths.push(dir);
            oldBackupNames.push(entry);
        }

        if (oldBackupPaths.length === 0) return;

        if (AUTOMATIC_MODE) {
            logger.info(
                `Found existing older backups, but in automatic mode: Proceeding without deleting them.`,
            );
            return;
        }

        const del = await confirm({
            default: true,
            message: `We've found existing backups (${oldBackupNames.join(
                ", ",
            )}). Do you want to delete them?`,
        });

        if (del) {
            oldBackupPaths.forEach((v) => fs.removeSync(v));
            logger.info(`Deleted old backups: ${oldBackupNames.join(", ")}`);
        }
    } catch (error) {
        logger.error("Error while deleting older backups", { error });
    }
}