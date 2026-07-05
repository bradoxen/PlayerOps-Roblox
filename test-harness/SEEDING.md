# Seeding Version History for Restore Testing

## How versions actually accumulate

- The first write to a key in each UTC hour creates a new version record. Every later write in that same hour updates that record in place. So each key gets at most one restorable version per UTC hour, and its content is the LAST write of that hour.
- Versions expire 30 days after being superseded by a newer write. The latest version never expires. Run restore tests within 30 days of seeding.
- Writes happen more often than you might expect: `StartSessionAsync` writes at join (session lock), ProfileStore auto-saves roughly every 5 minutes, `EndSession` writes at leave, and `/save` writes on demand. All of these collapse into the same hourly version.

Consequence: to get distinct versions, sessions must land in different UTC hours. You do not need to play for an hour, only to cross an hour boundary between sessions (e.g. join at 13:55, again at 14:05, again at 15:02).

## Seeding sequence (three versions: two healthy, one corrupted)

**Hour A — baseline healthy**
1. Set `ADMIN_USER_ID` in the harness script, publish, join the live place (not Studio).
2. Play 2-3 minutes (coins tick +50/min), run `/show` to note values, then `/save` and leave.
3. Result: version A = healthy early state (joinCount 1, coins ~200).

**Hour B — newer healthy (the restore target)**
4. After the next UTC hour boundary, rejoin, play a few minutes, `/save`, leave.
5. Result: version B = healthy later state (joinCount 2, more coins).

**Hour C — corruption (current live state)**
6. After another UTC hour boundary, rejoin, `/show` (confirm healthy), then `/corrupt`, `/show` (coins 0, inventory empty), `/save`, leave.
7. Result: version C = corrupted, and it is now the latest value.

## Verifying with the external tool

- List versions for data store `PlayerData`, scope `global`, key `tostring(UserId)`. Expect three versions with timestamps roughly an hour apart.
- Each stored value is a ProfileStore envelope: player fields live under `Data`, alongside session metadata. `/corrupt` only touches `Data`, so every version has a valid envelope.
- Restore version B over C, rejoin, and `/show` should print the pre-corruption coins and inventory (joinCount will then increment again on that join).

## Session lock scenarios

- Lock active: stay in the game and attempt a restore. The tool must detect the active session lock in the envelope metadata and block the write. Leave, wait a few seconds, retry, and it should proceed.
- Stale lock: shut the server down abruptly (or crash a Studio test with API access on). The lock persists until ProfileStore steals it on next session start, which is useful for testing "appears active" heuristics.

## Notes

- Prefer the published place over Studio: Studio play-tests with API access write to the same live DataStores but end sessions less cleanly.
- Multiple `/save` calls in one hour prove the tool sees the latest value change without creating extra versions, which is itself worth one test.
