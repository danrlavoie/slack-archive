// Standard library imports
import path from "path";
import { uniqBy } from "lodash-es";

// Third-party library imports
import ora from "ora";

// Internal utility imports
import { logger } from "./utils/logger.js";
import { createBackup, deleteBackup, deleteOlderBackups, pruneStaleBackups } from "./utils/backup.js";
import { runSnapshot, runSnapshotOnly } from "./utils/snapshot.js";
import { getUsers } from "./utils/data-load.js";

// Internal config and constants
import {
  AUTOMATIC_MODE,
  BACKUPS_DIR,
  CHANNELS_DATA_PATH,
  DATA_DIR,
  EMOJIS_DATA_PATH,
  INCLUDE_FILES,
  NO_SEARCH,
  SEARCH_FILE_PATH,
  SLACK_ARCHIVE_DATA_PATH,
  SNAPSHOT_KEEP,
  SNAPSHOT_MODE,
  SNAPSHOT_ONLY,
  USERS_DATA_PATH,
} from "./config.js";

// Internal data read/write
import {
  writeLastSuccessfulArchiveDate,
  writeAndMerge,
  writeChannelData,
} from "./data/write.js";
import { getLastSuccessfulRun, getSlackArchiveData } from "./data/read.js";

// Internal prompt utilities
import {
  getToken,
  selectChannelTypes,
  selectChannels,
  shouldMergeFiles,
} from "./utils/prompt.js";

// Slack API and download utilities
import {
  downloadAvatars,
  downloadChannels,
  downloadEmojiList,
  downloadEmojis,
  downloadExtras,
  downloadFilesForChannel,
  downloadMessages,
  getAuthTest,
} from "./slack.js";

// Search index
import { createSearchIndex } from "./search.js";

/** --snapshot-keep, with the documented default and validation applied. */
function snapshotKeep(): number {
  const keep = SNAPSHOT_KEEP ? Number(SNAPSHOT_KEEP) : 5;
  return Number.isFinite(keep) && keep > 0 ? keep : 5;
}

export async function main() {
  // --snapshot-only: snapshot the existing data dir and exit. Deliberately
  // ahead of the token/channel work so this cron path cannot be blocked by
  // Slack being unreachable, a stale token, or an archive pass failing —
  // the dated copy is the whole point of the job.
  if (SNAPSHOT_ONLY) {
    logger.info(
      "Running in snapshot-only mode. No archiving will be performed."
    );
    const target = await runSnapshotOnly(
      DATA_DIR,
      BACKUPS_DIR,
      snapshotKeep(),
      { includeFiles: INCLUDE_FILES },
    );
    logger.info(`Snapshot created at ${target}`);
    return;
  }

  const lastSuccessfulArchive = await getLastSuccessfulRun();
  logger.info(`Welcome to slack-archive. ${lastSuccessfulArchive}`);

  if (AUTOMATIC_MODE) {
    logger.info(
      "Running in automatic mode. No user interaction will be required."
    );
  }

  try {
    // Get authentication token for downloading stuff
    logger.debug("Getting Slack token");
    const token = await getToken();

    // Safety backups are transient copies left behind by failed runs. Prune
    // them before creating a new one so a crash loop can't accumulate
    // unbounded full copies of the data dir. (Interactive runs decide at the
    // end via deleteOlderBackups' prompt instead.)
    if (AUTOMATIC_MODE) {
      await pruneStaleBackups(BACKUPS_DIR);
    }

    // Create a backup of the existing data directory. Metadata-only by
    // default: media (files/) is append-only and covered by the 3-2-1
    // mirror of appdata; only --include-files copies it.
    const backupDir = path.join(BACKUPS_DIR, `data_backup_${Date.now()}`);
    await createBackup(backupDir, { includeFiles: INCLUDE_FILES });

    // Load existing data
    const channelsAndAuth = await getSlackArchiveData();
    const users = await getUsers();

    // Test authentication results
    const authTestResult = await getAuthTest(token);
    if (!authTestResult) {
      logger.error(
        "Authentication failed. Deleting backup and exiting process."
      );
      await deleteBackup(backupDir);
      process.exit(-1);
    }
    channelsAndAuth.auth = authTestResult;

    // Select what channels to download
    const channelTypes = await selectChannelTypes();
    const channels = await downloadChannels(
      { types: channelTypes.join(",") },
      users
    );
    const selectedChannels = await selectChannels(
      channels,
      channelsAndAuth.channels
    );

    // Download and save emoji mappings to a file
    const emojis = await downloadEmojiList();

    let failedChannels = 0;
    for (const [i, channel] of selectedChannels.entries()) {
      if (!channel.id) {
        logger.warn(`Skipping channel with no ID`, { channel });
        continue;
      }
      // Do we already have everything?
      channelsAndAuth.channels[channel.id] =
        channelsAndAuth.channels[channel.id] || {};
      if (channelsAndAuth.channels[channel.id].fullyDownloaded) {
        continue;
      }

      // Isolate per-unit: one bad channel (corrupt on-disk JSON, an API
      // error) must not abort the whole run — log it and archive the rest.
      try {
        // Download messages & users
        let downloadData = await downloadMessages(
          channel,
          i,
          selectedChannels.length
        );
        const result = downloadData.messages;
        const sortedUniqueResult = uniqBy(result, "ts").sort((a, b) => {
          return parseFloat(b.ts || "0") - parseFloat(a.ts || "0");
        });
        const { is_archived, is_im, is_user_deleted } = channel;
        if (is_archived || (is_im && is_user_deleted)) {
          channelsAndAuth.channels[channel.id].fullyDownloaded = true;
        }
        channelsAndAuth.channels[channel.id].messages = result.length;

        // Download extra content (threads, users) — mutates message.replies in place
        await downloadExtras(channel, sortedUniqueResult, users);
        await downloadEmojis(sortedUniqueResult, emojis);
        await downloadAvatars();

        // Write the channel message data to disk (after replies are populated)
        await writeChannelData(channel.id, sortedUniqueResult);

        // Download files. This needs to run after the messages are saved to disk
        // since it uses the message data to find which files to download.
        await downloadFilesForChannel(channel.id);
      } catch (channelError) {
        failedChannels++;
        logger.error(
          `Failed to archive channel ${channel.name || channel.id} — continuing with the remaining channels`,
          { error: String(channelError) }
        );
      }
    }
    if (failedChannels > 0) {
      logger.warn(
        `${failedChannels} of ${selectedChannels.length} channels failed this run`
      );
    }

    // If user chose not to merge, shouldMergeFiles() already cleared the dir.
    // Either way, writeAndMerge handles both fresh writes and merges.
    await shouldMergeFiles();
    await writeAndMerge(EMOJIS_DATA_PATH, emojis);
    await writeAndMerge(CHANNELS_DATA_PATH, selectedChannels);
    await writeAndMerge(USERS_DATA_PATH, users);
    await writeAndMerge(SLACK_ARCHIVE_DATA_PATH, channelsAndAuth);

    // Create search index (unless --no-search was passed)
    if (NO_SEARCH) {
      logger.info("Skipping search index build (--no-search)");
    } else {
      const spinner = ora("Building search index").start();
      await createSearchIndex(DATA_DIR, SEARCH_FILE_PATH);
      spinner.succeed("Search index created");
    }

    // Cleanup and save final state
    await deleteBackup(backupDir);
    if (!AUTOMATIC_MODE) {
      // In automatic mode, pruneStaleBackups at the start of the next run
      // collects anything a failed run left behind.
      await deleteOlderBackups();
    }
    await writeLastSuccessfulArchiveDate();

    if (SNAPSHOT_MODE) {
      try {
        const target = await runSnapshot(DATA_DIR, BACKUPS_DIR, snapshotKeep(), {
          includeFiles: INCLUDE_FILES,
        });
        logger.info(`Snapshot created at ${target}`);
      } catch (snapshotError) {
        // Archive already succeeded; don't let snapshot failure taint the run.
        logger.error("Snapshot failed (archive itself was successful)", {
          error: snapshotError,
        });
      }
    }

    logger.info("Archive process complete");
  } catch (error) {
    logger.error("Archive process failed", { error: String(error) });
    throw error;
  }
}

main().catch((error) => {
  // String(error), not { error }: a plain Error's `message` is non-enumerable,
  // so winston's JSON format serializes it as {} and the reason is lost.
  logger.error("Exiting due to error", { error: String(error) });
  process.exit(1);
});
