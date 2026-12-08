# Project TODO

Issues registered 2026-12-07 after reviewing the deployed state on Corgi.
Not all will be tackled in one session; this file is the durable record.

---

## 1. Backup scheme broken — backups dir exploding with `data_backup_*` dirs

**Symptom (Corgi):** `/mnt/user/appdata/slack-archive/backups/` has ~90
`data_backup_<epoch-ms>` directories, roughly one per day, from 2026-07-22
through today. Intended design: a lightweight weekly rotation keeping ~5
records. No `YYYY-MM-DD` snapshot dirs exist at all.

**Root cause analysis (from code):**

The `data_backup_<ts>` dirs are the archiver's *pre-run safety copy*:
`createBackup()` (`archive/src/cli.ts`) copies the entire data dir (including
all downloaded files/videos) before every run, and deletes it only on the
success path. Three defects combine:

1. **Stale image on the server.** The weekly cron passes `--snapshot`, yet
   zero `YYYY-MM-DD` snapshot dirs exist — the snapshot feature (commit
   f839911 / 3c2bf87, 2026-04-12) isn't running. And one `data_backup_*`
   survives per *successful* day, which only happens if `deleteBackup` can't
   delete. Both point to the deployed image predating 2026-05-01 (fe3fe2a):
   in older code, `deleteBackup` tried `trash()` (which fails headless / in
   Docker) and then *refused* to delete permanently unless `TRASH_HARDER=1`
   was set — logging `Set TRASH_HARDER=1 to delete files permanently.` and
   leaking one full copy per run. `docker run --rm img:latest` does not pull
   when a local image with that tag exists, and `docker start -a` reuses the
   container's original image — so the server runs the old build indefinitely
   without an explicit `docker pull`.
2. **No orphan collection.** If a run fails anywhere between backup creation
   and cleanup (API error, crash, OOM), its safety copy stays forever, and
   `deleteOlderBackups()` explicitly does nothing in `--automatic` mode.
3. **Heavy by design.** The safety copy is a full copy of a data dir dominated
   by media — gigabytes of daily I/O for a copy that should live ~1 hour.

**Fix (this repo):**

- `deleteBackup` now deletes permanently (`rimraf`) — no `trash`. In a server
  container there is no trash to move to, and `trash` could even "succeed" by
  copying the bind-mounted dir into the container's writable layer.
- New `pruneStaleBackups()` GC, run at the *start* of every automatic run:
  deletes all leftover `data_backup_*` dirs before creating the new one, so
  crashed runs can't accumulate unbounded copies. At most one safety copy
  exists at a time. Dated snapshot dirs are untouched (weekly rotation owns
  those, keep=5).
- Interactive (`non --automatic`) runs keep the existing end-of-run confirm
  prompt.

**Fix (server, manual):**

1. `docker pull ghcr.io/danrlavoie/slack-archive-archiver:latest` and recreate
   the `slack-archive-archiver` container from the fresh image (confirm its
   `Cmd` includes `--automatic`, and consider `--use-previous-channel-config`).
2. One-time cleanup of accumulated dirs, e.g.
   `find /mnt/user/appdata/slack-archive/backups -maxdepth 1 -type d -name 'data_backup_*' -exec rm -rf {} +`
   (keep the newest one if the last archive run failed).
3. Check for old copies trapped in the container's writable layer:
   `docker ps -as` — if it shows GBs, recreate the container.
4. Verify: `docker images` creation date; next run's log should mention
   snapshot creation and no `TRASH_HARDER` line.

**Open question:** why accumulation started 2026-07-22 (not earlier) —
plausibly `trash()` "succeeded" before then by moving copies into the
container's writable layer until it filled. Check `docker ps -as` size.

---

## 2. Slack API currency check (web research)

Verify the archiver's Slack API usage (methods in `archive/src/slack.ts`,
`@slack/web-api` v7) against current Slack docs: still supported? anything
deprecated or sunscheduled? Adjust if needed.

## 3. Rethink backup strategy in light of 3-2-1

Dan is building a 3-2-1 scheme that syncs the whole appdata dir off-box,
which covers most redundancy needs. The original reason for rotating weekly
snapshots was fear of a bad sync destroying the working archive. Goal: keep
protection against "archive run corrupts/deletes the working DB" without
maintaining gigabytes of duplicate media. Ideas to evaluate:

- Smaller safety surface: snapshot only JSON metadata, not `files/`
  (media is append-only by nature; metadata is what a bad merge can ruin).
- Hardlink-based snapshots (`cp -al`) on XFS — but only safe if writers
  replace files atomically (write-temp-then-rename); audit `write.ts`.
- Reduce weekly snapshot count now that 3-2-1 sync exists (e.g. keep 2-3).
- Daily runs could use `--no-backup` once weekly snapshots + 3-2-1 give
  a recent recovery point.

## 4. Code quality audit

Fresh-eyes review of the whole repo (much of it written with older Claude
models). Areas already flagged:

- `archive/src/utils/prompt.ts:14` logs the Slack token verbatim
  (`Using token xoxp-...`) — should be redacted.
- CLI flags are parsed ad-hoc from `process.argv` in `config.ts` — no
  `--help`, no validation, unknown flags silently ignored (this is how the
  stale image ran `--snapshot` as a no-op without anyone noticing).
- `shouldMergeFiles` interactive path calls `fs.emptyDirSync(OUT_DIR)` —
  wipes the *entire* archive on a "No" answer; at minimum scope it to DATA_DIR
  and double-confirm.
- Mixed `fs-extra` sync calls inside `async` functions; `writeChannelData`
  has no `retry` unlike every other writer.
- `deleteOlderBackups` interactive prompt swallows all errors via catch.
