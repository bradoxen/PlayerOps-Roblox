# Things Not Fully Verified

Everything here works in tests but rests on an assumption I could not confirm against the real world. Each item says where the assumption lives and how to burn it down. Ordered by how likely it is to bite.

## Roblox Open Cloud v2 (lib/roblox) — verify with one real read-only session

Live drill against the real API ran 2026-07-04/05 with the connected test game (universe 10447713923). Results:

1. **Prefix filter grammar** — STILL UNVERIFIED (`buildPrefixFilter()`, `id_prefix:"<prefix>"`). The wizard verification succeeded without needing the key search, so this path never ran live. Given how the revision filter turned out (docs and reality disagree), treat this as likely wrong until exercised.
2. **RESOLVED (live): revision time filter — there isn't a usable one.** Every format was rejected with INVALID_ARGUMENT: camelCase `revisionCreateTime >= "<iso>"`, snake_case `revision_create_time` with both millisecond and second precision, despite storage.md mentioning the snake_case field. No filter is sent; the 30-day window is applied app-side in `listPlayerVersions`.
3. **RESOLVED (docs + live): fetching a specific version** — the `?revisionId=` query param is silently IGNORED (returns the latest entry; caught because the response carried the latest version id). The documented form is path-based: `entries/{key}@{revisionId}`, now implemented and confirmed live: each version returns its OWN data (verified 3 distinct versions).
4. **RESOLVED (live): un-scoped path serves scope `global`** — wizard step 3 and all entry reads work with scope "global" via the un-scoped path.
5. **RESOLVED (live): list field names** — `dataStores` (list stores) and `dataStoreEntries` + `nextPageToken` (list revisions) parse correctly; `revisionId`/`revisionCreateTime` present on revision rows. Real entry envelope also confirmed: Data, MetaData, GlobalUpdates, RobloxMetaData, UserIds, plus an undocumented `WasOverwritten` field.

17. **RESOLVED (live): reading an old version needs its own key permission.** With read/list/update granted, `:listRevisions` works but `entries/{key}@{revision}` returned PERMISSION_DENIED until the key was granted `universe-datastores.versions:list` and `universe-datastores.versions:read` (exact operation names, now in the wizard instructions). After adding them, version reads and restores work.

5b. **RESOLVED (live, full restore + undo drill 2026-07-05): UpdateDataStoreEntry is `PATCH .../entries/{key}` with body `{ value, users, attributes }`** — confirmed working end-to-end. Restored a corrupted ProfileStore profile from a healthy version: the splice preserved the current envelope (MetaData/GlobalUpdates/RobloxMetaData/UserIds/WasOverwritten) and swapped only Data; VERIFY deep-equal passed; a new revision id was returned. Idempotent replay returned the stored result with no second write. Undo restored the pre-restore backup and flipped the original operation to UNDONE. The target user was re-resolved to the real username via the public users API.

5c. **No Roblox-side idempotency (Phase 8)** — Open Cloud has no documented idempotency header, so `idempotencyKey` is enforced app-side only: the unique RestoreOperation row is created BEFORE the write, so a retry replays the stored row and never re-writes. Residual risk: a crash mid-write leaves an operation stuck in PENDING; it shows as PENDING in the restore history and needs manual inspection (check the entry's current version) before deciding to re-run with a fresh key.

Also unconfirmed, lower risk:

6. **Error body shape** — assumed `{ code, message }` (google.rpc style). Parsing is defensive, so a different shape degrades to status-based codes rather than crashing.
7. **Retry-After format** — only integer seconds parsed; an HTTP-date value falls back to exponential backoff silently.
8. **RESOLVED (live): users.roblox.com response** — the restore drill re-resolved UserId 2872342725 to real username/displayName via `getUserInfo`, confirming the `{ id, name, displayName }` shape.

8b. **RESOLVED (live): revision list ordering** — `:listRevisions` returns newest-first (observed: the 4 real versions came back descending by revisionCreateTime), matching the app's per-page sort. "Load older versions" paginates correctly.

## Web app

9. **RESOLVED (Phase 4)** — libsodium-wrappers ESM bug did break `next build` the moment routes imported crypto, exactly as predicted. Note: `serverExternalPackages` was NOT sufficient (Node's ESM resolver still hits the broken .mjs); the working fix is a webpack alias to the CJS build in `next.config.mjs`, mirroring vitest. If the build is ever switched to Turbopack, this alias must be ported (`turbopack.resolveAlias`).
10. **RESOLVED (local run, 2026-07-04)** — `prisma migrate dev --name init` applied cleanly against a real PostgreSQL 17.4 (portable install at `C:\Users\Administrator\playerops-postgres`); migration committed as `prisma/migrations/20260704145506_init`. Full auth/invite/RBAC flow exercised end-to-end against the live DB: owner registration, session lifecycle, invite creation + single-use enforcement, SUPPORT registration bound to the workspace, 403 on owner-only routes, audit rows written.
11. **BigInt serialization** — `universeId` and `robloxUserId` are Prisma BigInt. `JSON.stringify` throws on BigInt, so any route returning those rows must map them to strings first. Phase 4 established the pattern (GameView maps `String(universeId)`); every future view over Backup/AuditLog/RestoreOperation rows must do the same for `robloxUserId`/`targetUserId`.
12. **argon2 prebuilds on the deploy target** — installs clean on this Windows machine; whatever hosts production needs prebuilt binaries too (Linux x64/arm64 are covered by the package, but verify at deploy time).

## Roblox test harness

13. **Player.Chatted with TextChatService** — assumed it fires for default-channel messages in new places. If commands do nothing in the live place, this is why (fall back to legacy chat or TextChatService commands).
14. **ProfileStore autosave cadence (~5 min)** — stated in SEEDING.md from memory of the library source, not measured.
15. **RESOLVED (live): version-per-UTC-hour semantics hold** — playing across separate UTC hours produced separate versions (observed timestamps 20:57, 21:20 on day 1; 11:58, 12:02 on day 2), matching SEEDING.md's premise. The corruption drill's healthy/corrupt versions landed in distinct hours as designed.
16. **ProfileStore envelope lock fields — MOSTLY RESOLVED (Phase 7)** — field names and thresholds were taken from the fetched module sources, not memory: ProfileStore `MetaData.ActiveSession = [place_id, game_job_id, unique_session_id]`, `LastUpdate` in os.time() seconds, `ASSUME_DEAD = 630`s; ProfileService `ActiveSession = [place_id, game_job_id]`, `AssumeDeadSessionLock = 1800`s; Lua nil serializes as an absent key. Remaining step: the fixtures in `tests/fixtures/session-lock/` are source-derived — replace them with real captures from the test game (in-game, after clean leave, after server kill) under the same file names to confirm serialization end-to-end.
