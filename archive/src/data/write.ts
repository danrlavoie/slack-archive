import fs from "fs-extra";
import { differenceBy } from "lodash-es";

import { retry } from "../utils/backup.js";
import { DATE_FILE, getChannelDataFilePath } from "../config.js";
import { logger } from "../utils/logger.js";
import type { ArchiveMessage } from "@slack-archive/types";

/**
 * Writes a raw string to a file. (The only caller writes the
 * last-successful-run date; JSON writes go through writeAndMerge /
 * writeChannelData.)
 */
export async function write(filePath: string, data: string) {
  await retry({ name: `Writing ${filePath}` }, () => {
    fs.outputFileSync(filePath, data);
  });
}

/**
 * Writes data to a file, merging it with existing data if the file already exists.
 * If the file contains an array, it will merge the new data into the existing array,
 * ensuring no duplicates based on the `id` property.
 * If the file contains an object, it will merge the new data into the existing object.
 * Any existing data will be preserved unless it conflicts with the new data.
 * If asked to write data that is not an array or object, it will log an error.
 * @param filePath 
 * @param newData 
 */
export async function writeAndMerge(filePath: string, newData: any) {
  await retry({ name: `Writing ${filePath}` }, () => {
    let dataToWrite = newData;

    if (fs.existsSync(filePath)) {
      const oldData = fs.readJSONSync(filePath);

      if (Array.isArray(oldData)) {
        if (newData && newData[0] && newData[0].id) {
          // Take the old data, exclude aything that is in the new data,
          // and then add the new data
          dataToWrite = [
            ...differenceBy(oldData, newData, (v: any) => v.id),
            ...newData,
          ];
        } else {
          dataToWrite = [...oldData, ...newData];
        }
      } else if (typeof newData === "object") {
        dataToWrite = { ...oldData, ...newData };
      } else {
        logger.error(`writeAndMerge: Did not understand type of data`, {
          filePath,
          newData,
        });
      }
    }

    fs.outputFileSync(filePath, JSON.stringify(dataToWrite, undefined, 2));
  });
}

/**
 * Writes the current date to a file indicating the last successful archive date.
 * This is used to track when the last successful archive operation was performed.
 */
export async function writeLastSuccessfulArchiveDate() {
  const now = new Date();
  // Must be awaited: write() only throws asynchronously on failure (retry()
  // waits between attempts), so without the await a failed write — e.g. OUT_DIR
  // not writable by the container user — surfaced as an unhandled rejection
  // after main() had already resolved and the safety backup was deleted.
  await write(DATE_FILE, now.toISOString());
}

export async function writeChannelData(channelId: string, result: ArchiveMessage[]) {
    fs.outputFileSync(
      getChannelDataFilePath(channelId),
      JSON.stringify(result, undefined, 2)
    );
}