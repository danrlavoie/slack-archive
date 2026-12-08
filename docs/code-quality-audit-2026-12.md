# Code-quality audit — 2026-12-08

Fresh-eyes review of the whole repo. Archiver + workspace infra reviewed
directly; backend and frontend reviewed in parallel. Every high/critical
finding below was independently re-verified by a second pass (file read or
live test run) before being recorded.

Severity legend: 🔴 fix soon (security/correctness), 🟠 real bug,
🟡 worth doing, ⚪ style/cleanup.

## Archiver + workspace infra

- 🔴 ~~**`shouldMergeFiles()` wipes everything on "No"**~~ — ✅ FIXED 2026-12-08 (wipe scoped to DATA_DIR; backups/ and config/.token survive) — `fs.emptyDirSync(OUT_DIR)`
  (prompt.ts:62) deletes data + backups + `config/.token` behind a single
  interactive confirm. Scope to DATA_DIR at most, double-confirm.
- 🔴 ~~**CI never runs tests**~~ — ✅ FIXED 2026-12-08 (`pnpm -r test` added to the validate job) — `ci.yml` validate = `pnpm -r build` +
  frontend lint; all 55+ tests run nowhere. Add `pnpm -r test`.
- 🟠 ~~**One bad file aborts the whole run**~~ — ✅ FIXED 2026-12-08 (per-channel try/catch in
  the archive loop; corrupted `slack-archive.json` degrades to empty data;
  emoji `filePath` undefined guarded) — corrupted `slack-archive.json`
  throws uncaught (read.ts:50); a missing emoji file →
  `getEmojiFilePath()` returns undefined → `filePath!` →
  `fs.existsSync(undefined)` throws (slack.ts:206). Isolate per-unit.
- 🟠 ~~**`downloadURL()` has zero tests**~~ — ✅ FIXED 2026-12-08 (11 mocked-fetch tests: allowlist, redirect hops, HTML trap, non-2xx, dedupe) despite being the security-critical
  download path hardened this week. Add mocked-fetch tests.
- 🟡 ~~Ad-hoc CLI parsing (config.ts)~~ — ✅ FIXED 2026-12-08 (`util.parseArgs`
  strict: unknown flags hard-fail with usage, `--help`/`-h` added,
  `--no-search` actually wired up) — no `--help`, unknown flags silently
  ignored (the amplifier of the stale-image incident). Use `util.parseArgs`.
- 🟡 ~~Deleted users refetch per message, every run~~ — ✅ FIXED 2026-12-08
  (users.info failures cached per-run; cached deleted users never refetched)
  (slack.ts:162 — failures
  not cached).
- 🟡 ~~Winston logs to `cwd/logs/` unbounded~~ — ✅ FIXED 2026-12-08 (maxsize
  5MB × 3 rotated files per transport) (logger.ts:5) — in the container,
  `/app/logs` grows forever. Add rotation or stdout-only.
- 🟡 ~~Zod schemas never executed~~ — ✅ FIXED 2026-12-08 (scoped):
  `SlackArchiveDataSchema` validates `slack-archive.json` at the load
  boundary (the file that had already corrupted in practice); the unused
  `SearchFile*`/`SearchMessage*` schemas were deleted instead of kept as
  blind-cast cargo. `SearchIndexSchema` stays type-only: validating a
  multi-MB index would cost seconds per request/parse for data the
  archiver itself is the sole producer of — all loads are blind casts; validate at
  boundaries or drop zod.
- 🟡 ~~Search index: global `ts` key can collide across channels;
  `getMessageJsonFiles` silently indexes nothing when channels.json is
  absent (comment promises a regex fallback that doesn't exist);
  pretty-printed output bloats ~10x.~~ — ✅ FIXED 2026-12-08 (keys
  namespaced `<file>:<ts>`; real dir-scan fallback excluding metadata
  files; compact JSON output; index format version bump — backend serves
  both old and new shapes unchanged, frontend keys off `entry.ts`/`entry.file`).
- ⚪ ~~Dead code~~ — ✅ FIXED 2026-12-08 (all removed): `archiver.out` gitignored 2026-12-08 + archive
  `getSearchFile()`/`readFile()`/`SEARCH_DATA_PATH` (legacy
  `search.js`, magic `slice(21)`) (data-load.ts:58-69); archive
  `getEmoji()` (data-load.ts:50); `SearchFileSchema`/`SearchFile`/
  `SearchMessageSchema`/`SearchMessage` in packages/types (unimported
  everywhere).
- ⚪ ~~`downloadAvatars` force-refetches every run; `downloadEmoji` alias
  recursion lacks cycle guard; `(total so far: ${...}` missing ")";
  `write()`'s `data: any`; `archiver.out` should be gitignored; Docker
  images run as root.~~ — ✅ FIXED 2026-12-08 (force-refetch dropped — delete
  an avatar file to refresh; `seen` set guards alias cycles; counter
  inlined; `write()` typed `string`; `USER node` in archiver.Dockerfile —
  deploy note: bind-mounted appdata must be writable by uid 1000).

## Backend (20 findings)

**Security:**

- 🔴 ~~**Path traversal in `/api/messages/:channelId`**~~ — ✅ FIXED 2026-12-08 — Express URI-decodes
  params; `path.join(DATA_DIR, ${channelId}.json)` (config.ts:24-26) with
  `..%2F` reaches any `.json` the node process can read, unauthenticated.
  Validate against Slack channel-ID format and/or assert the resolved
  path stays under DATA_DIR.
- 🔴 ~~**Path traversal in `/api/emoji/:name`**~~ — ✅ FIXED 2026-12-08 — `path.join(EMOJIS_DIR,
  ${name}${ext})` (data-load.ts:59-73, server.ts:72-83) serves any
  .png/.gif/.jpg on the filesystem. Validate the emoji-name charset.
- 🟡 ~~**`cors()` with defaults on an unauthenticated API**~~ — ✅ FIXED 2026-12-08 (cors() and express.json() removed) (server.ts:19) —
  any website open in a LAN browser can read the whole archive
  cross-origin. SPA is same-origin; drop cors() or pin the origin.
- 🟡 ~~Web container runs as root~~ — ✅ FIXED 2026-12-08 (`USER node` in web.Dockerfile; watch appdata read perms on deploy) (docker/web.Dockerfile);
  combined with the mounted archive.
- 🟡 ~~No SIGTERM handling / no `init: true`~~ — ✅ FIXED 2026-12-08 (graceful shutdown handler + `init: true`) → `docker stop` SIGKILLs after
  10s (server.ts:101, docker-compose.yml).
- ⚪ ~~No HEALTHCHECK in image or compose.~~ — ✅ FIXED 2026-12-08 (node-fetch healthcheck in web.Dockerfile)

**Correctness:**

- 🟠 ~~**The test suite lies**~~ — ✅ FIXED 2026-12-08 (backend vitest.config.ts with src-scoped include; build now rimrafs dist): `pnpm test` reports "20 passed" but only 10
  source tests exist — vitest picks up the stale compiled copy in
  `dist/utils/__tests__/`. Verified live (verbose reporter shows each test
  running twice). Fix: exclude `dist/**` in vitest config + clean dist
  in the build script.
- 🟠 ~~**Stale `dist/types/slack.js`**~~ — ✅ FIXED 2026-12-08 (clean-build script; orphan deleted) — compiled orphan from a deleted
  module, copied into the production Docker image every build.
- 🟠 ~~**`messagesCache` is write-only**~~ — ✅ FIXED 2026-12-08 (cache removed; getMessages reads per request) — `cachedOk` defaults false and no
  caller passes it; every request re-reads and re-caches full channel
  arrays into an unbounded module-global (data-load.ts:13-30).
- 🟠 ~~`/api/search` re-parses the entire index per request~~ — ✅ FIXED 2026-12-08 (mtime-cached parsed index; server-side `?q=` filtering still a future item)
  search index synchronously per request (server.ts:63-70) — event-loop
  stall + pointless full-index download to the client.
- 🟠 ~~`ensureAscending` samples only first/last elements~~ — ✅ FIXED 2026-12-08 (full scan, sort on disorder; regression test added) (paginate.ts:9-17) —
  a stray newer message at index 0 breaks the binary-search precondition.
- 🟠 ~~Duplicate-ts after-cursor skips only one match~~ — ✅ FIXED 2026-12-08 (skips all; regression test added) (paginate.ts:62) —
  client can re-anchor and infinite-scroll-loop.
- 🟠 ~~Repeated query params become arrays~~ — ✅ FIXED 2026-12-08 (cursor/limit validation, 400 on bad input); `as` casts hide it → silent
  mis-pagination instead of 400 (server.ts:36-37).
- 🟠 ~~All six catch blocks discard the error~~ — ✅ FIXED 2026-12-08 (console.error with route context) — 500s are undiagnosable in
  Docker logs; default handler leaks stack traces outside prod.
- 🟠 ~~`app.get('*')` is Express-5-incompatible~~ — ✅ FIXED 2026-12-08 (app.use fallback + `/api`-exact JSON 404 outside the dist branch) (path-to-regexp v8) —
  blocks the planned express 5 bump; `/api` exact path falls to index.html.
- 🟠 ~~`getMessages` typed `Message[]`~~ — ✅ FIXED 2026-12-08 (ArchiveMessage[])
  (replies invisible to types) (data-load.ts:23 vs types).
- 🟠 ~~sync `existsSync` per request~~ — ✅ FIXED 2026-12-08 (async reads, ENOENT caught from the read itself) — event
  loop stalls on cold storage (data-load.ts:16,45,63-67).
- ⚪ ~~`express.json()` mounted on a read-only GET API~~ — ✅ FIXED 2026-12-08 (removed); ~~unused exports
  (`readFile`, `FILES_DIR`, `AVATARS_DIR`); only paginate has tests — no
  route/traversal/cursor-array coverage anywhere.~~ — ✅ also fixed 2026-12-08:
  unused exports removed (`readFile` gone with the legacy search.js path,
  `FILES_DIR`/`AVATARS_DIR` deleted; `cors`+`@types/cors` deps dropped);
  supertest route suite added (17 tests: all routes, cursor/limit array
  rejection, URI-decoded traversal probes with honeypot files outside
  DATA_DIR, JSON 404).

## Frontend (23 findings)

**Critical:**

- 🔴 ~~**`initUnicodeEmoji()` is never called**~~ — ✅ FIXED 2026-12-08 (invoked at module load) (utils/emoji.ts:6, grep: zero
  call sites) — every standard unicode reaction renders as a broken
  image, because Emoji.tsx falls back to `/api/emoji/<name>` which only
  serves custom archived emoji. The bundled emoji-datasource JSON is
  currently dead weight. Fix is one line: invoke at module load.

**High:**

- 🔴 ~~**Stored XSS in search results**~~ — ✅ FIXED 2026-12-08 (dangerouslySetInnerHTML removed; matches render as real <mark> nodes) — `dangerouslySetInnerHTML={{
  __html: highlightMatch(snippet, query) }}` (SearchResults.tsx:107-109)
  with unescaped message text; any workspace member's posted HTML executes
  in every archive viewer's browser, same-origin with the API. Escape the
  snippet before wrapping the match (or render React nodes).
- 🟠 ~~**Initial channel load has no error handling**~~ — ✅ FIXED 2026-12-08 (error state + retry UI) (useChannelMessages.ts:58-67)
  — a failed fetch leaves "Loading messages..." forever, plus unhandled
  rejection.
- 🟠 ~~**Cross-channel race**~~ — ✅ FIXED 2026-12-08 (channelId re-checked before setPages) — in-flight `loadOlder/loadNewer` resolve after
  a channel switch and inject channel A's messages into channel B
  (useChannelMessages.ts:72-106; the `cancelled` flag only guards initial
  load).

**Medium:**

- 🟠 ~~"Channel not found" flashes while channels load~~ — ✅ FIXED 2026-12-08 (loading/error states for the channels query) and masks real fetch
  errors (ChannelView.tsx:123-125, ThreadView.tsx:39-41).
- 🟠 ~~Thread and search queries have no error states~~ — ✅ FIXED 2026-12-08 — failures render
  misleading "not found"/"no results" text.
- 🟠 ~~`handlePrependRef` set before `loadOlder` can early-return~~ — ✅ FIXED 2026-12-08 (armed only when a page was applied) → stuck
  flag mis-fires scroll adjustment later (ChannelView.tsx:72-94).
- 🟠 ~~`loadOlder/loadNewer` rejections unhandled~~ — ✅ FIXED 2026-12-08 (caught, surfaced as transient error state) (observer callbacks).
- 🟡 ~~QueryClient defaults refetch large static payloads~~ — ✅ FIXED 2026-12-08 (staleTime 5min, retry 1) on every
  navigation/focus (App.tsx:10) — set `staleTime: Infinity` for archive
  data.
- 🟡 ~~`useMessageAnchor` timer cleanup returned from inside setTimeout is
  discarded (useMessageAnchor.ts:19-24)~~ — ✅ FIXED 2026-12-08 (both timers
  tracked in an array and cleared in the effect cleanup) — dead cleanup.
- 🟡 ~~rAF not cancelled on unmount~~ — ✅ FIXED 2026-12-08 (tracked + cancelled in cleanup) (ChannelView.tsx:82-94).
- 🟡 ~~Search results filter+sort unmemoized~~ — ✅ FIXED 2026-12-08 (useMemo keyed on index/query/channels) — recomputed every render
  (SearchResults.tsx:56-69).
- ℹ️ ~~Verified: the `useMemo` lint warning (SlackText.tsx:64) is NOT a
  staleness bug (callbacks close only over `users`, which is in deps);
  naive fix would disable memoization. Move the callbacks object inside
  the memo body.~~ — ✅ FIXED 2026-12-08 (callbacks moved inside the memo
  body; unreachable blockquote text-node branch also removed).

**Low:**

- ⚪ ~~Dead code~~ — ✅ FIXED 2026-12-08: unreachable blockquote text-node branch
  (SlackText.tsx:49-58, verified unreachable at runtime); dead users query in
  SearchResults (removed earlier); unused `getEmoji` export; unused
  HeaderProps.users; App.css/react.svg unreferenced.
- ⚪ ~~Stale Vite template CSS (index.css) fighting main.scss.~~ — ✅ FIXED
  2026-12-08 (index.css deleted; main.scss fully resets body/html).
- ⚪ ~~Local `Attachment`/`Page` interfaces duplicate @slack-archive/types.~~ — ✅
  FIXED 2026-12-08 (Attachment.tsx uses the shared loose `Attachment` type;
  useChannelMessages uses `PaginatedMessages`).
- ⚪ ~~`channel.user!` footguns (`"undefined" in users`); non-null assertions.~~ — ✅
  FIXED 2026-12-08 (channels.ts guards `channel.user` before use; ChannelSidebar
  resolves the DM user once without assertions).
- ⚪ ~~Files.tsx: console.warn in prod, redundant condition, fragile
  `.replace('.ext', '.png')`.~~ — ✅ FIXED 2026-12-08 (unrenderable files filtered
  before map; extension swap anchored to end of path).
- ⚪ ~~Result count reported after the 100-cap slice — always "100 results".~~ — ✅
  FIXED 2026-12-08 (total counted before the slice; shows "N results (showing
  first 100)" when capped).
- ⚪ ~~A11y: no label on search input, title-only reactions, no `<nav>`
  landmark, no aria-live on loading.~~ — ✅ FIXED 2026-12-08 (aria-label on the
  search input; reactions get role="img" + aria-label mirroring the tooltip;
  sidebar is a `<nav aria-label>`; `role="status"` on loading states).
- ⚪ ~~`@` alias in vite.config not mirrored in tsconfig.~~ — ✅ FIXED 2026-12-08
  (`paths` added to tsconfig.app.json).
- ⚪ ChannelView mixes fetching/scroll/observer concerns; list unvirtualized
  (fine until channels get huge). — **still open, deliberately deferred**: a
  refactor here is high-regression-risk with no test harness for scroll
  behavior; revisit together with virtualization if channels grow.

## Suggested fix order

1. **Security batch** (small, high value): both backend traversals +
   zod validation of params, frontend XSS escape, emoji init one-liner,
   drop `cors()` (same-origin SPA), `USER node` in both Dockerfiles.
2. **Trust-hygiene batch**: vitest exclude `dist/**` + clean builds,
   delete stale dist artifacts, add `pnpm -r test` to CI, downloadURL
   unit tests.
3. **Reliability batch**: frontend error states + cross-channel race,
   backend cache removal-or-fix, search caching, error logging
   middleware, paginate edge cases.
4. The rest opportunistically.
