# PlayerOps Build Log

Running log of what has been built, phase by phase. Updated at the end of every phase.

Unverified assumptions and known risks live in [VERIFY.md](VERIFY.md); check it before each phase.

## Phase 0: Project definition and Roblox test harness (done)

- `CLAUDE.md` — architecture, security, scope, and process rules plus glossary
- `test-harness/TestHarness.server.luau` — ProfileStore test place script: session handling, joinCount increment, 50 coins/min drip, admin-only `/corrupt` `/show` `/save` chat commands, clean session end
- `test-harness/SEEDING.md` — plan for generating DataStore version history (one version per UTC hour, healthy → healthy → corrupt sequence, session lock test scenarios, 30-day expiry notes)

## Phase 1: Foundation (done)

- Next.js App Router + TypeScript scaffold at repo root (`package.json`, `tsconfig.json`, `next.config.mjs`, `vitest.config.ts`)
- `prisma/schema.prisma` — User, Game, GameConfig, Backup, AuditLog (append-only, doc-commented), RestoreOperation; enums Role, LibraryType, RestoreStatus; Roblox IDs as BigInt
- `lib/security/crypto.ts` — encryptSecret/decryptSecret with libsodium crypto_secretbox; MASTER_KEY (32-byte base64) read at call time; format base64(nonce || ciphertext)
- `lib/logger.ts` — JSON-line logger; redacts apiKey/x-api-key/authorization fields and any 40+ char base64-ish string; sanitizes Error messages/stacks; handles circular refs
- `app/api/health/route.ts` — health check; minimal layout/page
- `.env.example`, `README.md`
- Tests: 14 passing (crypto round-trip, tamper detection, wrong key, missing key, malformed payload; logger redaction cases)
- Workaround: vitest aliases `libsodium-wrappers` to its CJS build (the package's ESM entry imports a file it does not ship)

## Phase 2: Auth and roles (done)

- `prisma/schema.prisma` — added Session (tokenHash, expiresAt, lastAuthenticatedAt) and Invite (token, createdById, expiresAt, usedAt/usedById) models; User gained workspaceOwnerId (SUPPORT users are bound to the OWNER who invited them)
- `lib/db.ts` — Prisma client singleton; query logging disabled so secrets can never hit logs
- `lib/security/password.ts` — argon2id hash/verify (argon2 npm package)
- `lib/security/session.ts` — signed httpOnly session cookie (HMAC-SHA256 via SESSION_SECRET env); DB-backed sessions storing only SHA-256 of the token; 7-day expiry enforced on read with expired-row cleanup; 10-minute re-auth window: hasRecentAuth() + requireRecentAuth() built for later sensitive actions; startSession/endSession/markReauthenticated
- `lib/security/rbac.ts` — requireAuth() and requireRole() used by all protected API routes (401 unauthenticated, 403 wrong role)
- `lib/security/errors.ts` — HttpError(status, message, code)
- `lib/http.ts` — handleApiError(); unexpected errors go through the redacting logger
- `lib/services/auth.ts` — registerUser (first user becomes OWNER; everyone else needs a valid unused unexpired invite and becomes SUPPORT in the inviter's workspace; invite consumed in a transaction), loginUser (generic error to avoid enumeration), confirmPassword (for re-auth)
- `lib/services/invites.ts` — createInvite (single-use, 7-day expiry, random token), listInvites
- API routes: POST /api/auth/register, /api/auth/login, /api/auth/logout, /api/auth/reauth; GET /api/auth/me; GET+POST /api/invites (OWNER only)
- Pages: /login, /register (reads ?invite= token), /invites (OWNER invite management with copyable links), /dashboard (empty shell with role display and logout)
- `.env.example` — added SESSION_SECRET
- Tests: 35 passing total. New: SUPPORT gets 403 on owner-only endpoints (GET+POST), 401 without cookie, 401 on tampered cookie without a DB hit, expired session returns 401 and is deleted, OWNER can create/list invites; cookie sign/verify/tamper; re-auth window boundaries; argon2id round-trip
- `next build` and `tsc --noEmit` pass; argon2 and @prisma/client are on Next's default server-externals list, no config change needed

Not built (deferred by design): password reset, invite revocation, middleware-based page guards (APIs are the enforcement point; pages redirect client-side).

## Phase 3: Read-only Roblox Open Cloud client (done)

- `lib/roblox/client.ts` — RobloxOpenCloudClient class constructed with { universeId, getDecryptedKey }; key fetched per HTTP attempt, held only in request-local scope, never stored on the instance, never logged; injectable fetchImpl and sleep for tests
- Methods (v2 API, base https://apis.roblox.com/cloud/v2, header x-api-key): listDataStores, listEntries (prefix + pageToken), getEntry (value + metadata + version info), listEntryVersions (:listRevisions, minTime/maxTime + pageToken), getEntryVersion; plus resolveUsername via public POST users.roblox.com/v1/usernames/users (no API key sent)
- `lib/roblox/errors.ts` — RobloxApiError { status, code, retryable }; codes mapped from body or HTTP status (401 UNAUTHENTICATED, 403 PERMISSION_DENIED, 404 NOT_FOUND, 429 RESOURCE_EXHAUSTED, 5xx retryable)
- `lib/roblox/types.ts` — wire types (defensive, all-optional) separated from normalized domain types (EntryRecord, EntryVersionSummary, etc.) so shape fixes stay inside lib/roblox
- 429 handling: max 3 retries, Retry-After header respected (seconds), else exponential backoff 500/1000/2000ms
- Pagination: pageToken in, nextPageToken out (empty string normalized to null)
- TODO(VERIFY) markers on unconfirmed API details, each isolated in one helper/method: ListDataStoreEntries prefix filter grammar; revision time filter; fetching a revision value via revisionId query param; whether the un-scoped entries path equals scope "global"; the "dataStoreEntries" list field name
- Tests: 13 new (48 total) with mocked fetch only — success mappings, 401/403/404 normalization, 429 retry with Retry-After + backoff timing, retry exhaustion after 4 attempts, 3-page pagination, username resolve (asserts no x-api-key header), and a leak test asserting the key never appears in console output, thrown error message/stack, JSON.stringify(client), or JSON.stringify(error)

No write methods (set/update/delete) — deliberately not implemented in this phase.

## Phase 4: Game connection and configuration (done)

- `lib/roblox/factory.ts` — createClientForGame(); the ONLY place stored keys are decrypted, inside lib/roblox, at call time, per HTTP attempt
- `lib/audit.ts` — recordAuditEvent(); create-only module (append-only enforced by API surface); detailsJson passes through the logger's redaction before persisting, so key material cannot be stored even by a buggy caller
- `lib/logger.ts` — exported redactForLog() for lib/audit (additive change only)
- `lib/services/games.ts` — connectGame (validate inputs, encrypt key immediately, validate via listDataStores, store, audit game.connected), listGames, listGameDataStores, saveConfigWithVerification (verification fetch MUST succeed before upsert + audit config.updated), searchKeysForUser (prefix page + up-to-3-page contains-scan, template inference, read-only); mapRobloxError distinguishes 401 bad key (ROBLOX_KEY_INVALID) from 403 missing scope/IP (ROBLOX_KEY_FORBIDDEN) with static messages
- `prisma/schema.prisma` — Game.keyLastFour (the only part of the key ever rendered)
- Routes (all OWNER-only, thin): GET+POST /api/games, GET /api/games/[gameId]/datastores, POST /api/games/[gameId]/config (verify-then-save in one atomic endpoint), POST /api/games/[gameId]/config/search-keys
- `app/games/connect/page.tsx` — 3-step wizard: least-privilege key instructions (read/list/update only, single experience, IP allowlist, expiry) + immediate key validation with distinct bad-key vs missing-scope errors; live data store pick + scope + template presets/custom + libraryType; verification by test UserId with entry preview; assist offers key search whose suggestions only fill the form — owner must re-verify to apply (never auto-applied). Key input cleared from state after submit; only last 4 chars shown after
- `next.config.mjs` — libsodium-wrappers aliased to CJS build for next build (VERIFY.md item 9 hit exactly as predicted; serverExternalPackages was not enough because Node's ESM resolver still picked the broken .mjs)
- Tests: 9 new (57 total) — SUPPORT 403 on all five routes; key never in response body, console output, prisma call args, or audit rows (swept via afterEach console assertion + serialized mock calls); 401 vs 403 mapped to distinct codes with nothing stored; config NOT saved when verification fetch 404s (no upsert, no audit); config saved + audited after successful fetch; template without {userId} rejected before any Roblox call; key search suggests inferred templates and performs zero writes
- `next build` + `tsc --noEmit` pass

## Phase 5: Player lookup and read-only viewing (done)

- `lib/services/entry-key.ts` — buildEntryKey/validateTemplate/presets extracted to a pure module (games.ts now imports from it); testable without DB mocks
- `lib/services/envelope.ts` — detectEnvelope(): object with object `Data` plus at least one of MetaData/GlobalUpdates/RobloxMetaData/UserIds; PLAIN never splits; session-lock fields deliberately not interpreted (VERIFY.md item 16 still open for Phase 6)
- `lib/services/players.ts` — workspace-scoped access for BOTH roles (game accessible iff game.ownerId === user.workspaceOwnerId ?? user.id): listAccessibleGames, resolvePlayer (audits player.lookup), getPlayerEntry (audits player.viewed with found flag; 404 from Roblox becomes found:false empty state), listPlayerVersions (last 30 days, newest-first within page, Roblox 404 → empty list), getPlayerEntryVersion (audits player.version_viewed; 404 → friendly expired-version message); unconfigured game → 409 GAME_NOT_CONFIGURED before any Roblox call
- `lib/audit.ts` — AuditAction extended with player.lookup / player.viewed / player.version_viewed
- Routes (requireAuth, both roles): GET /api/workspace/games; POST /api/games/[gameId]/players/resolve; GET .../players/[userId]/entry, .../versions (?pageToken), .../versions/[versionId]
- `components/JsonTree.tsx` — read-only collapsible tree (details/summary, depth-based default open)
- `app/players/page.tsx` — search box accepting username or numeric UserId; numeric skips resolution; username resolves via the users API; explicit confirmation step showing resolved userId + username before any data fetch
- `app/games/[gameId]/players/[userId]/page.tsx` — entry view with Data/envelope visual split (envelope collapsed by default), version timeline with "Tue 12 Mar, 14:00 UTC — 3 days ago" style timestamps, load-more pagination, click-to-view old versions read-only with a banner + back-to-current; empty/deleted/error states in plain language
- Tests: 23 new (80 total) — key construction for all presets + custom + multi-placeholder; envelope detection on ProfileStore- and ProfileService-shaped fixtures plus negatives (PLAIN, no siblings, non-objects); SUPPORT can view (200) and audit rows written with correct action/actor/targetUserId BigInt for lookup/view/version-view; no-save empty state still audited with found:false; foreign-workspace SUPPORT gets 404 with no audit; unconfigured game 409 with no Roblox call; version list sorted newest-first; empty timeline on Roblox 404
- `next build` + `tsc --noEmit` pass

## Phase 6: JSON diff (done)

- `lib/services/diff.ts` — pure structural diff, zero external calls: diffJson(before, after) emits added/removed/changed leaves with dotted paths ("Data.coins", "Data.inventory[2]"); equal subtrees emit nothing; type changes (object vs array vs primitive vs null) are one changed leaf carrying both whole values; null is distinct from absent (null→absent = removed with before:null, absent→null = added with after:null, null→x = changed); arrays are index-based with the middle-insertion limitation documented in code and pinned by a test; partitionDiffByField() splits Data-rooted paths from the rest ("Data" does not match "DataStore")
- Wiring stays layered: version endpoint accepts ?withDiff=1 → players service fetches the current entry alongside the version and computes the diff server-side (direction: selected old version → current); no current entry → diff.available:false with a note; response partitioned into dataDiff/envelopeDiff using envelope detection
- UI (player page): selecting a version shows "Current vs selected version" — changed paths highlighted (+/-/~ with color), only changed paths listed so unchanged subtrees are inherently collapsed; envelope changes in a collapsed details section labeled "Internal library fields (N changes)"; identical version → plain "identical" message
- Golden-file fixtures: tests/fixtures/diff/ holds a real ProfileStore-shaped old version + corrupted current + profilestore-diff.golden.json (9 expected entries); test compares diffJson output to the golden exactly, plus a partition assertion (6 Data entries, 3 MetaData entries)
- Tests: 23 new (103 total) — diff unit coverage (nested tables, arrays incl. objects-in-arrays and root arrays, type changes, null/absent distinction, root primitive, empty diff), partition edge cases, golden-file match, and 2 route tests (withDiff returns partitioned diff; missing current → available:false)
- `next build` + `tsc --noEmit` pass

## Phase 7: Session-lock detection (done)

- Field names NOT guessed: fetched the actual module sources from GitHub before coding. ProfileStore.luau: `MetaData.ActiveSession = {place_id, game_job_id, unique_session_id}` (positional Lua table → JSON array), `MetaData.LastUpdate = os.time()` seconds, `ASSUME_DEAD = 630` seconds. ProfileService.lua: `ActiveSession = {place_id, game_job_id}` (2 elements), `AssumeDeadSessionLock = 30 * 60` (1800s). Lua nil fields are absent from JSON, so a released session means the ActiveSession key is missing, not null
- `lib/roblox/sessionLock.ts` — detectSessionLock(value, libraryType, now?) → { status: ACTIVE | INACTIVE | UNKNOWN, details }: lock present + LastUpdate within the library's own dead-lock threshold → ACTIVE (with placeId/jobId/sessionId, lastUpdate, secondsSinceUpdate); ActiveSession absent → INACTIVE (released); lock present but past threshold → INACTIVE with staleLock:true; PLAIN always UNKNOWN; malformed anything (non-array ActiveSession, wrong element types, missing/invalid LastUpdate, garbage value) → UNKNOWN. Doc comment cites both sources and states the caller contract: UNKNOWN = not safe to restore automatically
- Per-library thresholds are real behavior differences: a 900s-old lock is ACTIVE under ProfileService (1800s) but stale under ProfileStore (630s) — pinned by a test
- Wired into getPlayerEntry (current entry only); player page shows the status banner: green "No active session detected" (with stale-lock note when applicable), red "Player appears IN-GAME (Place X, Job Y)", amber "Cannot determine — treat as online", each with the detection reason in small text
- Fixtures: tests/fixtures/session-lock/ (active, released, stale, ProfileService active, plain, garbage) + README. Currently source-derived; drop in real captures from the test game under the same file names to close VERIFY item 16 fully (tests pin now = 2026-07-04T12:00:00Z, epoch 1783166400)
- Tests: 15 new (118 total) — fixture cases for all five required scenarios plus ProfileService, per-library threshold divergence, boundary at exactly ASSUME_DEAD, clock-skew tolerance, non-array/wrong-type/missing-LastUpdate UNKNOWNs, and 2 route tests (ACTIVE lock surfaces in the entry response; PLAIN config yields UNKNOWN)
- `next build` + `tsc --noEmit` pass

## Phase 8: The restore pipeline (done)

- `lib/roblox/client.ts` — updateEntry(): the ONLY write method in the codebase (PATCH .../entries/{key} with body { value, users, attributes }; TODO(VERIFY) on the exact v2 shape); refuses to run without an idempotency key; no create/delete/set/increment methods exist (asserted by test). Also getUserInfo() via the public users API for target re-resolution
- `lib/security/confirm.ts` — HMAC-signed short-lived confirmation tokens (10 min TTL) binding gameId + userId + source type + source id; generated only by the prepare (diff) endpoint
- `prisma/schema.prisma` — RestoreOperation.detailsJson (step outcomes, toVersionId, warning, failure step/reason, undo linkage)
- `lib/services/restore.ts` — executeRestore() as a strict persisted state machine:
  - CHECK: re-fetch current entry (missing entry → NO_CURRENT_ENTRY, nothing to splice into), session-lock detection aborts unless INACTIVE (ACTIVE → SESSION_ACTIVE, UNKNOWN → SESSION_UNKNOWN; note: this makes PLAIN restores impossible by design since PLAIN is always UNKNOWN), target re-resolved via users API
  - BACKUP: full current value + current version id stored as a Backup row BEFORE anything else; backup failure aborts the whole operation with no write
  - CONFIRM: confirmation token must match this exact restore source + 10-minute password re-auth (also enforced fail-fast at the route before any side effects); mismatch → operation FAILED, nothing written
  - WRITE: buildRestorePayload() splices the SELECTED version's Data into the CURRENT envelope for ProfileStore/ProfileService (current MetaData/GlobalUpdates/RobloxMetaData/UserIds preserved; old envelopes never written wholesale; non-envelope shapes → SPLICE_IMPOSSIBLE); current entry's users/attributes passed through to preserve Roblox metadata
  - VERIFY: re-fetch, deep-equal Data via diffJson; mismatch → FAILED with differing paths; session became ACTIVE mid-pipeline → VERIFIED with a prominent may-be-overwritten warning instructing re-restore after the player leaves
  - Audit at every step: restore.prepared/started/backup_created/confirmed/written/verified/failed/undone, always carrying backup id and from/to version ids
- UNDO: prepare/execute with undoOperationId runs the SAME pipeline sourcing the original operation's Backup row (fresh backup of current taken first); original operation flipped to UNDONE
- Idempotency: RestoreOperation.idempotencyKey unique; replay returns the stored result with replayed:true and zero Roblox calls; the operation row is created before WRITE so a crash-then-retry can never double-write
- Routes (both roles; SUPPORT can restore): POST .../restore/prepare, POST .../restore/execute, GET .../restores
- UI (player page): "Restore this version..." on the version view → confirm panel (target username+userId, source, session-lock banner, full diff, auto-backup notice) → password re-entry inline when the 10-minute window lapsed → result panel with warning display; restore history list with per-operation status/warning/failure and one-click Undo through the same confirm flow
- Fixture correction: profilestore-current.json ActiveSession fixed to the real positional-array shape derived in Phase 7 (golden diff updated)
- Tests: 23 new (141 total) — splice correctness on ProfileStore fixtures (envelope preserved by reference, Data swapped, non-envelope refusal); full pipeline happy path as SUPPORT with audit sequence asserted; abort on ACTIVE and UNKNOWN locks (no backup, no op row, no write); abort on backup failure (no op row, no write); verify-mismatch → FAILED with audit trail; session-became-ACTIVE warning; undo path (fresh backup, original Data restored, original op UNDONE); idempotent replay (stored result, zero Roblox calls); mismatched confirm token → FAILED at CONFIRM with nothing written; stale re-auth → 403 at the route with zero side effects; prepare returns token/target/lock/diff and blocks on ACTIVE; updateEntry contract tests + no-other-write-methods assertion; confirmation token round-trip/expiry/tamper
- `next build` + `tsc --noEmit` pass

## Phase 9: Audit UI and security review (done)

- `lib/services/audit-log.ts` + GET /api/audit + `app/audit/page.tsx` — workspace-scoped audit viewer for both roles: rows limited to the workspace's games plus game-less rows (staff lifecycle) by workspace members; filters for actor (dropdown of members), action, player UserId, and date range; cursor pagination (before=createdAt); restore rows render operation/backup/from/to ids and link to the player page (versions + restore history); BigInt targetUserId mapped to string
- Security review REPORTED first in SECURITY-REVIEW.md (findings F1-F8 across the five requested areas), then fixed:
  - F1 HIGH (IDOR): executeRestore replayed any existing idempotencyKey BEFORE workspace validation, disclosing foreign operation results. Fixed: access check first; replayed op must match game+player or 409 IDEMPOTENCY_KEY_REUSED. Test proves foreign op details (down to the version id) never leak
  - F2 MED: confirmation token now binds the current entry version id (cv) seen on the diff screen; CONFIRM fails if the live entry changed since prepare, forcing a re-prepare. Test locks it
  - F3 MED (audit gap): invite.created (details exclude the token — tested) and staff.joined (invitedById) now audited
  - F4 MED (audit gap): config.keys_searched audited with data store, searched UserId, match count
  - F5 MED (DoS): password capped at 128 chars (register 400; login/reauth generic 401 before any argon2 work), email capped at 254. Tests assert no hashing/DB work on oversized input
  - F6/F7/F8 LOW: rate limiting (deferred to proxy), first-OWNER race (deferred), invite token in URL (accepted, single-use) — documented in SECURITY-REVIEW.md
- `tests/security/boundaries.test.ts` — static guardrails that fail the suite if: apis.roblox.com or users.roblox.com is referenced outside lib/roblox; .updateEntry( is called outside lib/services/restore.ts; decryptSecret( is used outside crypto.ts + factory.ts; any app/api route lacks requireAuth/requireRole outside the 4-route public allowlist
- Tests: 14 new (155 total): audit API scoping/filters/validation/auth, staff.joined + invite.created audits, oversized credential rejection, stale-cv CONFIRM failure, foreign idempotency key rejection, key-search audit, 5 static boundary checks
- `next build` + `tsc --noEmit` pass

## Phase 10: Deployment (done)

- `lib/security/rateLimit.ts` — fixed-window in-memory limiter (explicitly single-instance; documented in DEPLOY.md); RateLimitError carries retryAfterSeconds and handleApiError sets the Retry-After header on 429s
- Limits wired into routes: login 10/5min per IP (first x-forwarded-for hop), register 5/10min per IP, re-auth 10/5min per user, restore prepare 15/min per user, restore execute 5/min per user; limiter runs before body parsing (auth routes) / right after requireAuth (restore routes) so garbage requests are counted too. Closes SECURITY-REVIEW F6 (status updated to MITIGATED)
- `DEPLOY.md` — runbook for a Railway/Render/Fly-class single host: env checklist table (DATABASE_URL, MASTER_KEY, SESSION_SECRET, NODE_ENV) with secret generation commands and storage/rotation rules (lose MASTER_KEY = every stored key unrecoverable; SESSION_SECRET rotation = mass logout, safe); HTTPS-only cookie note (Secure flag keys off NODE_ENV=production, already in code since Phase 2); first-migration reality check (no committed migration exists yet — `prisma migrate dev --name init` locally, commit, then `migrate deploy` as the release command); platform build/start/release commands; `npm run verify` as the only CI step; first-boot checklist including registering the OWNER immediately (registration is open until the first user exists); outbound-IP discovery for key restriction (`curl api.ipify.org` from the instance, platform dashboards, and the non-static-egress caveat: symptom is sudden ROBLOX_KEY_FORBIDDEN everywhere)
- `package.json` — added `verify` (typecheck + test + build) and `prisma:deploy` scripts; README links the runbook
- Tests: 7 new (162 total) — limiter unit tests (window, reset, key isolation, 429 error shape, x-forwarded-for parsing) and route tests (11th login from one IP → 429 with Retry-After while another IP passes; 6th restore execution per user → 429)
- `next build` + `tsc --noEmit` pass
- Not added, per the prompt: monitoring stacks, CI pipelines beyond the test-run step

## Local run: Step 1 (done, 2026-07-04)

- Docker unavailable on this machine → portable PostgreSQL 17.4 (official EDB zip binaries, no installer/admin/service) at `C:\Users\Administrator\playerops-postgres` (bin + data + postgres.log); trust auth, localhost only, port 5432
- `.env` created with local DATABASE_URL + freshly generated MASTER_KEY and SESSION_SECRET (never echoed to output)
- `prisma migrate dev --name init` applied against the real DB → `prisma/migrations/20260704145506_init` (closes VERIFY.md item 10; commit this folder)
- Verified live against localhost:3000: first registration → OWNER; /api/auth/me; invite created; logout invalidates the cookie (401 after); SUPPORT registered via invite and bound to the owner's workspace; SUPPORT → 403 on POST /api/invites; used invite rejected on reuse; owner re-login OK; audit log shows invite.created + staff.joined; all 7 pages return 200
- Local accounts: lubaibsaad@gmail.com / playerops-local-1 (OWNER), support@playerops.local / playerops-local-2 (SUPPORT) — local dev only, rotate if this DB ever leaves the machine
- Postgres restart after reboot: `C:\Users\Administrator\playerops-postgres\pgsql\bin\pg_ctl.exe -D C:\Users\Administrator\playerops-postgres\data -l C:\Users\Administrator\playerops-postgres\postgres.log start`

## Local run: Step 2 — real game connected + live API burn-down (2026-07-04/05)

- Design pass applied first (dark ops-console UI, Bricolage Grotesque + JetBrains Mono, app shell sidebar, status lamps, hazard-striped restore zone); zero logic changes; 162 tests + build stayed green
- User connected "PlayerOps Test" (universe 10447713923) through the wizard: key validated, PlayerData listed, verification fetch succeeded ({userId} template, ProfileStore)
- Live read drill findings (code fixed + VERIFY.md updated):
  - Entry fetch, envelope detection (incl. undocumented WasOverwritten field), and session lock (INACTIVE after clean leave, ActiveSession absent) all correct against real data
  - :listRevisions works; response field names confirmed; two real versions from sessions in different UTC hours (matches the seeding model)
  - Revision time filter: REMOVED — live API rejects every tested format (camelCase and snake_case, ms and s precision) with INVALID_ARGUMENT despite docs; 30-day window now applied app-side
  - getEntryVersion: the ?revisionId= param was SILENTLY IGNORED (returned latest — dangerous); fixed to the documented path form entries/{key}@{revisionId}
  - New finding: reading an old version requires a separate DataStore version-read key permission (403 otherwise); wizard least-privilege instructions updated to include it
- Blocked on user: add the version-read operation to the API key, then seed corruption (/corrupt + /save in a UTC hour after a healthy one) for the restore + undo drill

## Local run: Step 3 — full restore + undo drill against real Roblox (2026-07-05, MVP end-to-end complete)

- User granted `universe-datastores.versions:list` + `:read` (exact op names now in wizard) and seeded corruption (/corrupt + /save in a new UTC hour). Timeline: 4 real versions, healthy `...000B` (coins 1700, sword) vs corrupted `...000D` (coins 50, inventory wiped)
- @revision addressing confirmed: each of 3 versions returned its OWN data (the earlier ?revisionId= bug would have returned latest)
- prepare: target re-resolved to real username via public users API; lock INACTIVE; confirm token bound to current version id; diff correct (coins 1700->50, sword removed)
- execute (the last unverified assumption — PATCH updateEntry): **VERIFIED against live Roblox**. Backup taken first, splice preserved current envelope and swapped only Data, VERIFY deep-equal passed, new revision `...000E` returned. Account confirmed healthy after (coins 1700, sword, all envelope fields intact)
- idempotent replay: same key -> replayed:true, same operationId, zero new writes
- undo: sourced the pre-restore backup, diff corrupted->healthy, VERIFIED, wrote `...000F`, current reverted to corrupted, original op flipped to UNDONE with the undo op linked
- final restore left the test account healthy (good-citizen cleanup)
- VERIFY.md items closed by this drill: 3 (@revision), 5b (PATCH write), 8 (users API), 8b (revision ordering newest-first), 15 (version-per-UTC-hour), 17 (version-read permission). Only item 1 (prefix filter grammar for key search) remains unexercised
- Every code path in the restore pipeline now proven against the real API. MVP is functionally complete end-to-end.

## Deployment prep (2026-07-05)

- Project pushed to its own GitHub repo: github.com/awabsaad226-hub/PlayerOps (initial commit f2a7953, branch main). Previously the project had no repo of its own — it sat untracked inside a home-directory git repo
- Deployment shape chosen: **app runs locally on the PC for now**, **database on Supabase** (cloud), later lift-and-shift the app to Vercel/Hostinger pointing at the same Supabase DB
- Supabase wired up: `.env` DATABASE_URL switched from portable local Postgres to the Supabase **Session pooler** (port 5432, `aws-1-ap-southeast-2.pooler.supabase.com`); password URL-encoded (@ → %40). `prisma migrate deploy` applied the init migration to Supabase cleanly; owner account re-registered and verified against the cloud DB. Local portable Postgres no longer in use (still installed if needed)
- NOTE for the later Vercel move: serverless functions open many short-lived connections, so on Vercel use the **Transaction pooler (port 6543)** for DATABASE_URL plus a **DIRECT_URL** (session pooler 5432) for migrations in schema.prisma. Also, Vercel has no fixed outbound IP — the Roblox key IP-allowlist won't apply there (rely on the key's universe-scope + least-privilege + expiry). Both are non-issues while running locally
- Roblox key IP-allowlist (deploy step 4): already satisfied — app runs on this PC, whose public IP (154.192.128.255) is already on the key allowlist. Home IPs drift; symptom of a change is ROBLOX_KEY_FORBIDDEN on every call
- Outstanding for the user: re-connect the game through the wizard (fresh Supabase DB has no games; the encrypted key lived in the old local Postgres)

## UX overhaul + per-field restore (2026-07-05)

- Roblox-flavored theme (earlier this session): Studio dark palette + electric-blue accent, brand red on destructive actions, Montserrat brand font, tilted-square logo mark, depth/gradients/glows. Then de-teched: moved chrome (labels, inputs, badges, dates) from monospace to sans; mono kept only for keys/version-ids/raw JSON
- Friendly player-data display: `components/PlayerData.tsx` renders Data as human stat rows (Coins: 1,700; Inventory as chips; Join Count, Level…) instead of a raw JSON tree; humanizes keys; numbers/arrays/objects/booleans each rendered readably; raw JSON kept behind an "Advanced · library envelope" details toggle
- Removed the ugly version-id hashes from the UI — version history now shows only friendly timestamps ("Sun 5 Jul, 12:06 UTC · 10 hours ago"); the id is still used internally for restore
- **Per-field restore** (new capability, all safety guards intact): view a version → "Compare & restore" shows each field side-by-side (this version vs current) with a per-field Restore button on changed fields, plus "Restore entire version". Backend: `RestoreSourceInput.fields?`, `buildRestorePayload` merges only chosen keys into current Data (absent-in-source key ⇒ removed), confirm token binds the exact fields (`f`), diff filtered to those fields, audit records fields. Undo still restores the whole pre-restore backup
- Spacious layout (content-col max 780px) and production mode (pages ~15ms vs multi-second dev compiles)
- Tests: 166 total (4 new per-field: partial splice keeps other fields, absent-field removal, per-field execute writes only the field, token bound to full-restore rejected for a field execute). typecheck + build clean

## Restore race-hardening + per-item restore + history detail (2026-07-05)

- Race hardening: added a FINAL RE-CHECK step in executeRestore immediately before the write — re-reads the entry, aborts (FAILED, no write) if a live session lock appeared OR the version changed since CHECK (i.e. the player came online during the restore). Open Cloud has no atomic CAS, so this shrinks the window to one round trip; post-write VERIFY still catches a session appearing in the final instant. prepare() already blocks when the player is online at click time. 2 new tests (version-changed guard, lock-appeared guard); updated 5 write-reaching tests for the extra getEntry
- Per-item restore from the current save: each field row now has a "⟲ Restore" button → opens a version picker ("restore Coins from which save?") → confirm shows the exact old→new value. Backend per-field restore (fields[]) drives it; only the chosen field changes
- UI reloads the entry after a blocked/failed restore so the session-lock banner reflects reality
- Clickable restore history: each past restore expands to show, via a new GET .../restores/[operationId] endpoint + getRestoreDetail service (audited restore.detail_viewed), the player's data AS IT WAS right before that restore (from the stored Backup row), plus what was restored (fields/whole). Verified live against Supabase
- Tests: 168 total; typecheck + build clean

## UX/copy/display hardening pass (2026-07-05) — presentational only, no logic/tests touched

- Fixed a real typo bug: connect wizard libraryType default was "PROFILEST ORE" (stray space) → "PROFILESTORE"; the Save Library select default now matches a valid LibraryType (previously an unchanged submit sent an invalid value the config service rejected)
- `lib/ui/errorMessages.ts` — pure friendlyError(body) maps known API codes (ROBLOX_KEY_INVALID/FORBIDDEN, ENTRY_NOT_FOUND, SESSION_ACTIVE/UNKNOWN, GAME_NOT_CONFIGURED, REAUTH_REQUIRED) to what-happened/why/next-step sentences; falls back to body.error then generic. Routed everywhere that did setError(body?.error ?? …): connect, players, player page (entry/versions/version/prepare/execute/reauth). Connect wizard keeps the raw code under an "Advanced details" toggle
- `lib/ui/time.ts` — extracted formatWhen (pure); player page and audit page both import it
- Connect wizard: Universe-ID helper text (not Place ID), API-key instructions as a numbered checklist with the 5 exact scope strings as copyable code chips + "Do NOT grant create or delete", and step-3 success now renders the fetched value via PlayerDataView with raw JSON + version id moved into a collapsed "Advanced details"
- Player header: game NAME added (from existing /api/workspace/games), library badge shown only for OWNER (role from existing /api/auth/me)
- Full-version restore confirm: compact "What will change" list (Coins: 0 → 1,000, Inventory: (empty) → 3 items) computed client-side from the same dataOf() the compare view uses; falls back to the generic sentence when unavailable; does not change what's sent
- Dashboard first-run: OWNER with zero games sees a single "Connect your first game" card; SUPPORT with no configured game sees "ask your owner"; normal tiles once a game exists
- Audit rows: friendly formatWhen timestamp, a human sentence per action ("Restored player 123", "Viewed player 123's save", "Connected MyGame"), raw key=value moved under a per-row "Technical details" collapsible; action badge + actor kept
- No changes to lib/services, lib/roblox, route handler logic, prisma schema, or any test file. `npm run verify` green (typecheck + 168 tests + build)
