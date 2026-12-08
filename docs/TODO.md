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

## 2. Slack API currency check (web research) — ✅ COMPLETE (2026-12-07)

**Verdict: everything the archiver uses is fully supported; no deprecations
announced. No changes required to keep working.** Verified against
docs.slack.dev method pages, the official changelog, and the npm registry.

- `auth.test`, `conversations.list`, `conversations.history`,
  `conversations.replies`, `users.info`, `emoji.list` — all ✅ supported,
  all document user tokens (`xoxp`) as current. No sunset notices.
- **Rate limits:** May 29 2025 changelog moved `conversations.history`/
  `conversations.replies` Tier 3 → Tier 1 (1 req/min, limit=15) for
  *commercially distributed non-Marketplace* apps. **Internal customer-built
  apps are explicitly exempt** — this archiver keeps 50+ req/min with
  limit up to 1000. Constraint: never activate public/commercial
  distribution for the Slack app, or bulk archiving becomes impractical.
- **User tokens:** no deprecation announced; still the documented pattern.
- Classic-app deprecation paused (not applicable — README flow builds a
  granular app). `files.upload` retired (archiver never uploads).
  GET-with-body 400 change (Feb 2027) doesn't apply (SDK sends POSTs).
- **`@slack/web-api` v7 is the old major:** v8.0.0 shipped Jul 2026,
  current 8.6.0 (Dec 2026). v8 = axios→native fetch, Node ≥20, removed
  methods (`files.upload`, `rtm.start`, `workflows.*`) — none used here;
  `paginate()` unchanged. Migration is essentially a version bump.
- Docs moved: `api.slack.com/methods/...` → `docs.slack.dev/reference/methods/...`
  (old URLs redirect).

**Follow-ups — ✅ DONE (2026-12-08):** all three were implemented along with a
workspace-wide dependency refresh (`pnpm audit`: 121 vulnerabilities → 0):

1. `@slack/web-api` bumped to `^8.6.0` (archiver + types). No code changes
   needed — deep type paths and `paginate()` unchanged in v8.
2. `downloadURL()` reworked: Bearer token only sent to Slack-owned hosts
   (`files.slack.com` / `*.slack.com`), redirects followed manually with the
   allowlist re-evaluated per hop, node-fetch dropped in favor of native
   fetch, non-2xx responses no longer written to disk.
3. HTML-trap guard: `text/html` responses rejected unless the file's Slack
   mimetype is HTML. Emoji downloads now pass `authorize: false` (public
   CDN, no token sent).
4. Also: token redaction in logs (`redactToken()`), zod 3 → 4.6.6 (types
   package only — two-arg `z.record` was already the v4 API), in-range
   refresh of all manifests (react-router-dom 7.18.7 closes 15 high
   advisories, axios 1.22.0 closes 36, vite 6.4.6, vitest 4.1.12, etc.).

**Deferred (next image/tooling pass):** Express 4 → 5 + `@types/express` 5;
ESLint 9 → 10, `@vitejs/plugin-react` 4 → 6, `@types/node` 20/24 → 26;
`emoji-datasource` 15 → 16 and `html-react-parser` 5 → 6 (runtime majors,
need QA); CI actions still target deprecated Node 20 runtime
(`actions/checkout@v4`, `setup-node@v4`, `docker/build-push-action@v6`).

## 3. Rethink backup strategy in light of 3-2-1 — ✅ IMPLEMENTED (2026-12-08)

**Model chosen: split by mutability.** Measured composition of the data
dir: `files/` media = 97% of bytes, JSON metadata = 3% (local archive:
623 MB media / 19.5 MB JSON; production ≈ 4.45 GB / ~150 MB). Media is
append-only — the archiver never rewrites or deletes it — so it needs
*replication* (Dan's 3-2-1 rsync of appdata), not in-app versioned copies.
Metadata is rewritten on every run and is the only thing a bad merge or a
wipe can destroy — it needs *versioning*, and it's tiny.

Implementation: the pre-run safety backup and
`--snapshot` snapshots are **metadata-only by default** (JSONs + avatars +
emojis; `files/` excluded via a shared copy filter). Escape hatches:

- `--include-files` — include `files/` media in the safety backup and
  snapshots (use for an occasional full frozen copy, e.g. quarterly).
- `--snapshot-keep N` — rotation count (default 5); cadence and count are
  now purely cron-side decisions. Daily snapshots with keep 14 cut the
  metadata recovery point from 7 days to 1 at ~150 MB/day.

Restore story: copy the JSONs/avatars/emojis from a snapshot back into
`data/`, take `files/` from any 3-2-1 mirror. Media never changes, so any
mirror copy is valid.

Options rejected (reasoning preserved):

- **Compression as primary strategy** — media is already-compressed
  (GIF/MP4/PNG) and is 97% of bytes, so full-snapshot compression saves
  ~3%; compressed archives also defeat rsync delta transfer. Fine as a
  later touch at the corgi-backup layer (150 MB of JSON → ~15 MB zstd),
  unnecessary in-app.
- **Hardlink dedupe** — requires converting every writer to atomic
  temp+rename (`outputFileSync` truncates in place, which would corrupt
  hardlinked snapshot copies), and hardlinks don't survive rsync to
  corgi-backup or the remote servers (they expand back to full copies).
  High complexity, downstream savings ≈ zero.

**Remaining ops recommendation (outside this repo):** Dan's corgi-backup
rsync is a plain mirror, which faithfully propagates deletions/corruption —
exactly his "overwrite a clean copy with nothing" fear. Add versioning at
that layer: e.g. `rsync -a --delete --backup --backup-dir=/mnt/user/corgi-backup/prev/`
(or btrfs/ZFS snapshots on the backup target). Then even if in-app
snapshots were dropped entirely, the mirror would still be a real backup.

## 4. Code quality audit — ✅ COMPLETE (2026-12-08)

Full findings (56 items: archiver/infra 13, backend 20, frontend 23) live in
**`docs/code-quality-audit-2026-12.md`** — severity-ordered, all high/critical
claims re-verified by a second pass. Headlines:

- 🔴 Two unauthenticated path-traversal bugs in the backend
  (`/api/messages/:channelId`, `/api/emoji/:name`) — raw URL params joined
  into filesystem paths; Express URI-decodes `..%2F`.
- 🔴 Stored XSS in the frontend search results
  (`dangerouslySetInnerHTML` with unescaped message text).
- 🔴 `initUnicodeEmoji()` is never called — every standard unicode
  reaction renders as a broken image.
- 🔴 `shouldMergeFiles()` "No" wipes data + backups + the token file.
- 🟠 The backend test suite double-runs stale compiled tests from `dist/`
  ("20 passed" = 10 real tests × 2) — and CI runs no tests at all.
- Plus ~50 medium/low items (dead code, write-only cache, missing error
  states, cross-channel race in pagination, Express-5-incompatible
  catch-all, unbounded container logs, …).

Suggested fix order (batch 1 = security, 2 = test/CI trust, 3 =
reliability) is at the bottom of the audit doc.

**Batches 1 + 2 ✅ fixed 2026-12-08 (commit `32ba70c`)** — traversals, XSS,
unicode emoji, cors/json removal, query-param validation, error logging,
`USER node` (web), honest backend test count, clean builds, CI test step,
`downloadURL` unit tests, `archiver.out` gitignored.

**Batch 3 ✅ fixed 2026-12-08 (commit `3388ed9` / `6aa58ce`)** — frontend
error states + cross-channel race, backend write-only cache removed,
search mtime caching, paginate edge cases (regression-tested),
graceful shutdown, healthcheck.

**Batch 4 ✅ fixed 2026-12-08 (commits `c34d311` / `317f341` / `6dc89c3`)** —
every remaining low/medium audit item. Details in the audit doc.
Behavior changes worth knowing:

- **Search index format changed** (keys are now `<file>:<ts>`, compact
  JSON). The backend serves old and new shapes unchanged, and the
  frontend never reads the key, so a deployed old index keeps working
  until the next archiver run rewrites it.
- **CLI is now strict**: unknown flags hard-fail with usage (`--help`
  added). `--no-search` actually works now (was parsed but never
  consumed). Interactive/cron invocations using only documented flags
  are unaffected.
- **Avatars are no longer force-refetched every run** — delete a
  user's avatar file to refresh it.
- **Archiver container runs as `USER node` (uid 1000)** — before
  deploying the new archiver image to Corgi, the bind-mounted appdata
  must be writable by uid 1000:
  `chown -R 1000:100 /mnt/user/appdata/slack-archive`
  Otherwise the daily run fails with EACCES on every write.
- **Follow-up: the chown above is necessary but not sufficient.** The
  first `USER node` deploy on Corgi died at import time with
  `EACCES: permission denied, mkdir '/app/logs'` — winston's file
  transports write to `path.join(process.cwd(), 'logs')` = `/app/logs`,
  which is image-internal (no bind mount) and root-owned. Same class:
  `OUT_DIR/.last-successful-run` (`DATE_FILE`) sits at
  `/app/slack-archive`, which the data/backups/config mounts do not
  cover. `docker/archiver.Dockerfile` now pre-creates and chowns both
  paths to `node`; those are the only writes outside
  DATA_DIR/BACKUPS_DIR. Also fixed: `writeLastSuccessfulArchiveDate()`
  did not await its own `write()`, so a failure there escaped as an
  unhandled rejection *after* the run reported success and the safety
  backup was already deleted.

**Still open** (deliberately deferred): ChannelView scroll/observer
refactor + virtualization (high regression risk, no value until
channels get huge); server-side `?q=` filtering of the search index;
deferred dependency majors below.
