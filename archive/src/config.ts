import { parseArgs } from "node:util";
import path from "path";

export const config = {
  token: process.env.SLACK_TOKEN,
};

/**
 * CLI options accepted by the archiver. Parsed with `util.parseArgs` in
 * strict mode, so any other flag is a hard error — a typo'd or
 * unsupported flag must fail loudly, never be silently ignored (an old
 * deployed image silently ignoring `--snapshot` is what caused a month
 * of missing snapshots; see docs/TODO.md §1).
 */
const CLI_OPTIONS = {
  "automatic": { type: "boolean" },
  "use-previous-channel-config": { type: "boolean" },
  "channel-types": { type: "string" },
  "exclude-channels": { type: "string" },
  "no-backup": { type: "boolean" },
  "no-search": { type: "boolean" },
  "snapshot": { type: "boolean" },
  "snapshot-keep": { type: "string" },
  "snapshot-only": { type: "boolean" },
  "include-files": { type: "boolean" },
  "help": { type: "boolean", short: "h" },
} as const;

export const CLI_USAGE = `Usage: slack-archive-archiver [options]

Options:
  --automatic                       Run without interactive prompts (required
                                    for cron/containers)
  --use-previous-channel-config     Reuse the previous run's channel selection
  --channel-types <types>            Comma-separated channel types to download
                                    (e.g. "public_channel,private_channel")
  --exclude-channels <id,id,...>    Exclude specific channel IDs
  --no-backup                       Skip the pre-run safety backup
  --no-search                       Skip building the search index
  --snapshot                        Create a dated snapshot after archiving
  --snapshot-keep <n>               Dated snapshots to keep (default 5)
  --snapshot-only                   Snapshot the current data dir without
                                    archiving (no Slack API calls, no token)
  --include-files                   Include files/ media in backups/snapshots
  -h, --help                        Show this help

Environment: SLACK_TOKEN, ARCHIVE_OUT_DIR, ARCHIVE_DATA_DIR, LOG_LEVEL`;

export interface CliParseResult {
  values: Partial<Record<keyof typeof CLI_OPTIONS, string | boolean>>;
  error: string | null;
}

/**
 * Pure parser used both at module load (with the real argv) and from the
 * tests. Returns the error message instead of throwing so the caller can
 * print usage and exit cleanly.
 */
export function parseCliArguments(argv: string[]): CliParseResult {
  try {
    const { values } = parseArgs({
      args: argv,
      options: CLI_OPTIONS,
      strict: true,
      allowPositionals: true,
    });
    return { values, error: null };
  } catch (error) {
    return { values: {}, error: (error as Error).message };
  }
}

// Parse the real CLI args once at module load — but never when the
// module is loaded by a test runner (vitest sets VITEST), where argv
// belongs to the runner, not the archiver.
const cli: CliParseResult = process.env.VITEST
  ? { values: {}, error: null }
  : parseCliArguments(process.argv.slice(2));

if (cli.error) {
  console.error(`\n${cli.error}\n`);
  console.error(CLI_USAGE);
  process.exit(1);
}
if (cli.values.help) {
  console.log(CLI_USAGE);
  process.exit(0);
}

export const AUTOMATIC_MODE = cli.values.automatic === true;
export const USE_PREVIOUS_CHANNEL_CONFIG =
  cli.values["use-previous-channel-config"] === true;
export const CHANNEL_TYPES =
  (cli.values["channel-types"] as string | undefined) ?? null;
export const NO_BACKUP = cli.values["no-backup"] === true;
export const NO_SEARCH = cli.values["no-search"] === true;
export const SNAPSHOT_MODE = cli.values.snapshot === true;
/**
 * Take a dated snapshot of the existing data dir and exit, without archiving:
 * no token, no Slack API calls, no pre-run safety backup. This is the mode a
 * cron "copy the latest archive somewhere safe" job wants — `--snapshot`
 * alone still runs a full archive pass first, which makes the snapshot
 * hostage to that pass succeeding (and to Slack being reachable at all).
 */
export const SNAPSHOT_ONLY = cli.values["snapshot-only"] === true;
export const SNAPSHOT_KEEP =
  (cli.values["snapshot-keep"] as string | undefined) ?? null;
/**
 * Include data/files/ media in the pre-run safety backup and in snapshots.
 * Default (off) makes backups metadata-only (~3% of the data dir): media is
 * append-only — the archiver never rewrites or deletes files/ — so it only
 * needs replication (3-2-1 mirror), not in-app versioned copies.
 */
export const INCLUDE_FILES = cli.values["include-files"] === true;
export const EXCLUDE_CHANNELS =
  (cli.values["exclude-channels"] as string | undefined) ?? null;

export const BASE_DIR = process.cwd();
export const OUT_DIR = path.join(BASE_DIR, process.env.ARCHIVE_OUT_DIR || "slack-archive");
export const CONFIG_DIR = path.join(OUT_DIR, "config");
export const TOKEN_FILE = path.join(CONFIG_DIR, ".token");
export const DATE_FILE = path.join(OUT_DIR, ".last-successful-run");
export const DATA_DIR = path.join(OUT_DIR, "data");
export const FILES_DIR = path.join(DATA_DIR, "files");
export const AVATARS_DIR = path.join(DATA_DIR, "avatars");
export const EMOJIS_DIR = path.join(DATA_DIR, "emojis");
export const BACKUPS_DIR = path.join(OUT_DIR, "backups");

export const CHANNELS_DATA_PATH = path.join(DATA_DIR, "channels.json");
export const USERS_DATA_PATH = path.join(DATA_DIR, "users.json");
export const EMOJIS_DATA_PATH = path.join(DATA_DIR, "emojis.json");
export const SEARCH_FILE_PATH = path.join(DATA_DIR, "search-index.json");
export const SLACK_ARCHIVE_DATA_PATH = path.join(
  DATA_DIR,
  "slack-archive.json",
);

export function getChannelDataFilePath(channelId: string) {
  return path.join(DATA_DIR, `${channelId}.json`);
}

export function getChannelUploadFilePath(channelId: string, fileName: string) {
  return path.join(FILES_DIR, channelId, fileName);
}

export function getAvatarFilePath(userId: string, extension: string) {
  return path.join(AVATARS_DIR, `${userId}${extension}`);
}
