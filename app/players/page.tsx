"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "@/components/AppShell";
import { friendlyError } from "@/lib/ui/errorMessages";

type GameOption = {
  id: string;
  name: string;
  universeId: string;
  hasConfig: boolean;
};

type Confirmation = {
  userId: string;
  username: string | null;
  displayName: string | null;
};

export default function PlayerSearchPage() {
  const [games, setGames] = useState<GameOption[] | null>(null);
  const [gameId, setGameId] = useState("");
  const [query, setQuery] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/workspace/games").then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      const body = await response.json();
      setGames(body.games);
      const firstConfigured = body.games.find(
        (game: GameOption) => game.hasConfig
      );
      if (firstConfigured) {
        setGameId(firstConfigured.id);
      }
    });
  }, []);

  async function handleSearch(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setConfirmation(null);
    const trimmed = query.trim();
    if (!trimmed || !gameId) {
      return;
    }
    if (/^\d+$/.test(trimmed)) {
      setConfirmation({ userId: trimmed, username: null, displayName: null });
      return;
    }
    setBusy(true);
    const response = await fetch(`/api/games/${gameId}/players/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: trimmed }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      setError(friendlyError(body));
      setBusy(false);
      return;
    }
    const body = await response.json();
    setConfirmation({
      userId: body.resolved.userId,
      username: body.resolved.username,
      displayName: body.resolved.displayName,
    });
    setBusy(false);
  }

  const selectedGame = games?.find((game) => game.id === gameId);

  return (
    <AppShell>
      <h1 className="page-title">Player lookup</h1>
      <p className="page-sub">
        Search by username or numeric UserId, confirm the match, then view
        saves and version history.
      </p>

      {games !== null && games.length === 0 && (
        <div className="banner banner-amber rise">
          No games connected yet. An owner can{" "}
          <a href="/games/connect">connect one</a>.
        </div>
      )}

      <div className="card rise">
        <form onSubmit={handleSearch}>
          <div className="field">
            <label className="label">Game</label>
            {games === null ? (
              <div className="select" style={{ color: "var(--faint)" }}>
                Loading your games…
              </div>
            ) : (
              <select
                className="select"
                value={gameId}
                onChange={(e) => {
                  setGameId(e.target.value);
                  setConfirmation(null);
                }}
              >
                <option value="">Select a game...</option>
                {games.map((game) => (
                  <option key={game.id} value={game.id}>
                    {game.name}
                    {game.hasConfig ? "" : " (not configured)"}
                  </option>
                ))}
              </select>
            )}
          </div>
          {selectedGame && !selectedGame.hasConfig && (
            <p className="error-text">
              This game is not configured yet, so player data cannot be
              fetched.
            </p>
          )}
          <div className="field">
            <label className="label">Username or UserId</label>
            <input
              className="input"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setConfirmation(null);
              }}
              placeholder="builderman or 156"
              required
            />
            <p className="hint" style={{ marginTop: 6 }}>
              Type a Roblox username or paste a numeric UserId. We&apos;ll
              confirm the exact player before showing any data.
            </p>
          </div>
          <button
            className="btn"
            type="submit"
            disabled={busy || !gameId || games === null}
          >
            {busy ? "Resolving..." : "Search player"}
          </button>
        </form>
        {error && (
          <p className="error-text" style={{ marginBottom: 0 }}>
            {error}
          </p>
        )}
      </div>

      {confirmation && (
        <div className="card rise" style={{ marginTop: 14 }}>
          <p style={{ marginTop: 0 }}>
            {confirmation.username ? (
              <>
                Found <strong>{confirmation.displayName}</strong> (@
                {confirmation.username}) · UserId{" "}
                <code>{confirmation.userId}</code>.
              </>
            ) : (
              <>
                Look up UserId <code>{confirmation.userId}</code> directly (no
                username lookup performed).
              </>
            )}{" "}
            Is this the right player?
          </p>
          <button
            className="btn"
            type="button"
            onClick={() => {
              window.location.href = `/games/${gameId}/players/${confirmation.userId}`;
            }}
          >
            Yes, view this player
          </button>{" "}
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => setConfirmation(null)}
          >
            No, search again
          </button>
        </div>
      )}
    </AppShell>
  );
}
