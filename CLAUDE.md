# PlayerOps

Web app for Roblox game owners and their support staff to safely restore player save data via Roblox Open Cloud DataStore APIs (v2 where available).

## Architecture (MANDATORY — never violate)

- Stack: Next.js App Router + TypeScript + PostgreSQL + Prisma.
- Strict layering, dependencies flow one way only:

  ```
  UI components -> API route handlers -> lib/services -> lib/roblox
                                                      -> lib/security
                                                      -> lib/audit
  ```

- Route handlers contain **no business logic**. They validate input, call a service, shape the response.
- Nothing outside `lib/roblox` may construct Roblox HTTP requests. No fetch calls to `apis.roblox.com` anywhere else, ever.
- All Roblox Open Cloud calls go through **one client module** in `lib/roblox` exposing typed methods. Services call those methods; they never build URLs, headers, or request bodies for Roblox.

## Security Rules (MANDATORY)

### API keys
- Open Cloud API keys are encrypted at rest with libsodium.
- Keys are decrypted only inside `lib/roblox`, at call time. They never leave that module in plaintext.
- Keys must never appear in: logs, error messages, stack traces, responses sent to the client, or Prisma query logs.
- The logger must redact anything matching an API-key pattern or the `x-api-key` header before output.

### Writes to Roblox
Every write (restore, rollback, any mutation) requires ALL of:
1. An existing PlayerOps backup row, created **before** the write.
2. A confirmation token from the UI.
3. An idempotency key.
4. An audit log entry via `lib/audit`.

A write missing any of these is a bug. Do not add code paths that skip them.

### Session locks
- Restores are **blocked** if a ProfileStore/ProfileService session lock appears active on the target entry. Never overwrite a live session.

### Roles
- Exactly two roles: `OWNER` and `SUPPORT`.
- `SUPPORT`: look up players, view data, perform restores.
- `OWNER`: everything SUPPORT can do, plus connect games, manage config, manage staff.
- Do not add roles or permissions beyond these.

## Scope Rules (MANDATORY)

MVP only. Explicitly **out of scope**:

- AI features
- Studio plugins
- Discord bots
- Raw arbitrary JSON editing
- Ticket systems
- Ban appeals
- Analytics
- Payments
- Mobile apps

If a task appears to require any of these, **stop and say so** instead of building them.

## Process Rules

- Work only on the files named in the current prompt. Do not refactor other layers "while you're there".
- Every phase ends with passing Vitest tests. Do not proceed to the next phase with failing tests.
- Never invent Open Cloud endpoints. If unsure of an endpoint's shape, say so and stub it behind an interface in `lib/roblox`.

## Glossary

| Term | Meaning |
|------|---------|
| **Universe ID** | The ID for an entire Roblox experience (game), spanning all its places. Open Cloud DataStore APIs are scoped to a universe, not a place. |
| **Data store** | A named key-value store within a universe (e.g. `PlayerData`). Created implicitly on first write from a game server. |
| **Scope** | An optional namespace inside a data store (default `global`). v2 APIs largely fold scope into the key path. |
| **Key** | The identifier for a single entry in a data store, typically derived from a player's UserId (e.g. `Player_12345`). |
| **Entry version** | An immutable snapshot of a key's value at a point in time. DataStore versioning lets us list and read old versions, which is the basis for restores. |
| **ProfileStore envelope** | The wrapper structure ProfileStore/ProfileService saves around the actual player data (`Data`, `MetaData`, session info, etc.). Restores must preserve the envelope, not just inner data. |
| **Session lock** | ProfileStore's marker inside the envelope metadata indicating a live game server currently owns the profile. Writing over an active lock corrupts or loses data, so restores are blocked while one appears active. |
