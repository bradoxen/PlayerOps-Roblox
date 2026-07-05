# Security Review — Phase 9 (2026-07-04)

Review of the codebase as of end of Phase 8, against the five requested
areas. Findings reported here BEFORE fixes; the Status column records what
was then done in this phase. Each fixed finding has a test locking it down.

## (a) Decrypted key reaching logs / errors / client responses / Prisma logs

Traced every path the key takes: request body at connect → `encryptSecret`
immediately → decrypted only inside `lib/roblox/factory` closure → request
header in `client.requestJson` local scope.

- Prisma query logging is disabled (`lib/db.ts`, `log: ["warn", "error"]`). OK.
- `handleApiError` routes unexpected errors through the redacting logger;
  Error messages/stacks are sanitized; 40+ char base64 runs are redacted
  (keys are ~48 chars). OK.
- Roblox error bodies are truncated to 500 chars and never include request
  headers. Key never appears in `RobloxApiError`. OK (existing leak tests).
- `keyLastFour` (4 chars) is stored and shown by design.

**No exploitable path found.** Existing tests already sweep console output,
response bodies, Prisma call args, and audit rows for the plaintext key.

## (b) API routes missing requireRole/requireAuth

Full route inventory: every route calls `requireAuth`/`requireRole` except
the intentional public set: `/api/health`, `/api/auth/register`,
`/api/auth/login`, `/api/auth/logout`.

- **F6 (LOW → MITIGATED in Phase 10): no rate limiting** on login/register/
  reauth — password brute force was possible at the app layer. Phase 10
  added an in-memory fixed-window limiter (`lib/security/rateLimit.ts`):
  login 10/5min per IP, register 5/10min per IP, re-auth 10/5min per user,
  restore prepare 15/min and execute 5/min per user, with Retry-After on
  429s and route tests. Limits are per instance (single-host deploy, see
  DEPLOY.md); a proxy-level limit remains recommended defense-in-depth.
- **FIXED (guardrail):** a static test now scans every `app/api/**/route.ts`
  and fails if any file outside the public allowlist lacks an auth call, so
  a future route cannot ship unguarded.

## (c) Roblox writes outside restore.ts

- `updateEntry` is defined once in `lib/roblox/client.ts` and called only
  from `lib/services/restore.ts`. No other write verbs exist (already
  asserted by a client test).
- **FIXED (guardrail):** static test asserts `apis.roblox.com` appears only
  under `lib/roblox/`, `.updateEntry(` only in the client and restore
  service, and `decryptSecret(` only in `lib/security/crypto.ts` +
  `lib/roblox/factory.ts`.

## (d) Audit-log gaps on read/write paths

- **F3 (MEDIUM, FIXED): staff lifecycle was unaudited.** Invite creation and
  invite-based registration wrote no audit rows, so the answer to "who added
  this SUPPORT user?" did not exist. Added `invite.created` (details exclude
  the invite token) and `staff.joined` (details include invitedById).
- **F4 (MEDIUM, FIXED): owner key search was unaudited.** `search-keys`
  lists and scans player entry keys with no trace. Added
  `config.keys_searched` with data store, searched UserId, and match count.
- Version timeline listing and datastore-name listing remain unaudited —
  accepted: metadata only, no player data values returned.

## (e) IDOR — cross-workspace references

- `gameId` access: `getAccessibleGame` (players/restore/audit paths) checks
  `game.ownerId === (user.workspaceOwnerId ?? user.id)`; owner-only game
  routes check `ownerId === user.id`. Backup/operation lookups in the undo
  path verify `gameId` and `robloxUserId` linkage. Foreign-workspace access
  tested already (404, no audit). OK.
- **F1 (HIGH, FIXED): idempotency replay lacked an ownership check.**
  `executeRestore` returned the stored result for ANY existing
  `idempotencyKey` before validating game access, so a key from another
  workspace's operation (unguessable UUID in practice, but structurally
  wrong) would disclose that operation's status/backup/version ids — and
  the check also ran before workspace validation entirely. Fixed: game
  access is validated first, and a replayed operation must match the same
  game and player or the request fails with `IDEMPOTENCY_KEY_REUSED`.
- **F7 (LOW, reported, deferred): first-user OWNER race** — two concurrent
  first registrations could both pass `count === 0`. Single-operator MVP
  risk accepted; noted for a serializable transaction later.
- **F8 (LOW, reported, accepted): invite tokens travel in URLs**
  (`/register?invite=...`) and can leak via logs/referrers. Mitigated by
  single-use + 7-day expiry.

## Additional findings outside the requested areas

- **F2 (MEDIUM, FIXED): confirmation token not bound to the data it
  confirmed.** The token proved the user saw *a* diff, not the diff of the
  data being overwritten: if the entry changed between prepare and execute,
  the operator would overwrite data they never saw. Fixed: the token now
  carries the current entry version id from the diff screen; CONFIRM fails
  the operation if the live entry version differs, forcing a re-prepare.
- **F5 (MEDIUM, FIXED): unbounded password/email length.** argon2id hashing
  of megabyte passwords is a cheap CPU exhaustion vector (register, login,
  reauth). Fixed: password capped at 128 chars at registration and checked
  before any hash verification on login/reauth (generic error, no oracle);
  email capped at 254.
- CSRF: session cookie is `SameSite=Lax` and all mutations are JSON POSTs —
  cross-site form posts cannot set `content-type: application/json`;
  accepted for MVP without CSRF tokens.

## Summary

| # | Severity | Area | Finding | Status |
|---|----------|------|---------|--------|
| F1 | HIGH | (e) | Idempotency replay without ownership check | FIXED + test |
| F2 | MED | integrity | Confirm token not bound to current version | FIXED + test |
| F3 | MED | (d) | Staff lifecycle unaudited | FIXED + tests |
| F4 | MED | (d) | Key search unaudited | FIXED + test |
| F5 | MED | DoS | Unbounded password/email length | FIXED + tests |
| F6 | LOW | (b) | No rate limiting on auth endpoints | MITIGATED (Phase 10 in-app limiter + tests) |
| F7 | LOW | (e) | First-user OWNER race | Deferred |
| F8 | LOW | (e) | Invite token in URL | Accepted (single-use) |
| — | — | (b)(c) | Static guardrail tests for route auth + Roblox/key boundaries | ADDED |
