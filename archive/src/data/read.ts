import fs from "fs-extra";

import { DATE_FILE, SLACK_ARCHIVE_DATA_PATH } from "../config.js";
import type { SlackArchiveData } from "@slack-archive/types";
import { SlackArchiveDataSchema } from "@slack-archive/types";
import { readJSON } from "../utils/data-load.js";
import { isValid, parseISO } from "date-fns";
import { logger } from "../utils/logger.js";

/**
 * Reads the last successful run date from a file.
 * If the file does not exist or contains an invalid date, it returns an empty string.
 * If the date is valid, it returns a formatted string with the date.
 * @returns {Promise<string>} A promise that resolves to a string with the last successful run date or an empty string.
 */
export async function getLastSuccessfulRun() {
  if (!fs.existsSync(DATE_FILE)) {
    return "";
  }

  const lastSuccessfulArchive = await fs.readFile(DATE_FILE, "utf-8");

  let date = null;

  try {
    date = parseISO(lastSuccessfulArchive);
  } catch (error) {
    return "";
  }

  if (date && isValid(date)) {
    return `Last successful run: ${date.toLocaleString()}`;
  }

  return "";
}

/**
 * Reads data about existing Slack channels and authentication from a JSON file.
 * If the file does not exist, it will return an object with an empty channels property.
 * A missing, corrupted, or schema-invalid file all degrade to empty channel
 * data instead of aborting the whole run — the next successful write
 * replaces the bad file.
 * @returns {Promise<SlackArchiveData>} A promise that resolves to an object containing channels and auth data.
 */
export async function getSlackArchiveData(): Promise<SlackArchiveData> {
  const returnIfEmpty: SlackArchiveData = { channels: {} };

  if (!fs.existsSync(SLACK_ARCHIVE_DATA_PATH)) {
    return returnIfEmpty;
  }

  let result: unknown;
  try {
    result = await readJSON(SLACK_ARCHIVE_DATA_PATH);
  } catch (error) {
    // A corrupted slack-archive.json previously threw uncaught and killed
    // the run — isolate the damage to this file.
    logger.error(
      `Failed to read ${SLACK_ARCHIVE_DATA_PATH} — starting with empty channel data`,
      { error: String(error) }
    );
    return returnIfEmpty;
  }

  // Validate at the boundary instead of blindly casting: this file drove
  // the merge logic for the whole run.
  const parsed = SlackArchiveDataSchema.safeParse(result);
  if (!parsed.success) {
    logger.error(
      `${SLACK_ARCHIVE_DATA_PATH} failed schema validation — starting with empty channel data`,
      { error: parsed.error.message }
    );
    return returnIfEmpty;
  }

  return { channels: parsed.data.channels || {}, auth: parsed.data.auth };
}
