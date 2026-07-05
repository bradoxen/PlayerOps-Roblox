# Session lock fixtures

These envelopes are derived from the ProfileStore/ProfileService module
sources (saved-profile structure comments and lock-steal logic), not
captured from a live game yet.

When capturing real fixtures from the test game, replace the file contents
but keep the file names; the tests read these files and pin a fixed "now"
of 2026-07-04T12:00:00Z (epoch 1783166400), so adjust `LastUpdate` values
relative to that when swapping in captures:

- `profilestore-active.json` — captured while a player is in-game
- `profilestore-released.json` — captured after a clean leave (ActiveSession absent)
- `profilestore-stale.json` — captured after killing the server (lock left behind, LastUpdate old)
- `profileservice-active.json` — same as active but from a ProfileService game
- `plain-save.json` — a non-envelope save
- `garbage.json` — intentionally malformed
