"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";

type Me = {
  user: { id: string; email: string; role: "OWNER" | "SUPPORT" };
};

type GameOption = { id: string; hasConfig: boolean };

export default function DashboardPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [games, setGames] = useState<GameOption[] | null>(null);

  useEffect(() => {
    fetch("/api/auth/me").then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      setMe(await response.json());
    });
    fetch("/api/workspace/games").then(async (response) => {
      if (response.ok) {
        const body = await response.json();
        setGames(body.games);
      }
    });
  }, []);

  const isOwner = me?.user.role === "OWNER";
  const hasAnyGame = (games?.length ?? 0) > 0;
  const hasConfiguredGame = (games ?? []).some((game) => game.hasConfig);
  // Wait for both role and games before deciding on the first-run state.
  const ready = me !== null && games !== null;

  return (
    <AppShell>
      <h1 className="page-title">Dashboard</h1>
      <p className="page-sub">
        {me ? (
          <>
            Signed in as <code>{me.user.email}</code> ·{" "}
            <span
              className={`badge ${me.user.role === "OWNER" ? "badge-blue" : "badge-green"}`}
            >
              {me.user.role}
            </span>
          </>
        ) : (
          "Loading..."
        )}
      </p>

      {ready && isOwner && !hasAnyGame && (
        <div className="card rise onboard">
          <span className="logo-mark lg" aria-hidden="true" />
          <h2>Connect your first game</h2>
          <p>
            Link a Roblox experience with a least-privilege Open Cloud key.
            Once it&apos;s connected, you and your support staff can safely
            look up players and restore their save data.
          </p>
          <a className="btn" href="/games/connect">
            Connect a game →
          </a>
        </div>
      )}

      {ready && !isOwner && !hasConfiguredGame && (
        <div className="card rise onboard">
          <h2>No games are set up yet</h2>
          <p>Ask your workspace owner to connect one before you can look up players.</p>
        </div>
      )}

      {ready && (isOwner ? hasAnyGame : hasConfiguredGame) && (
        <div className="tiles">
          <a className="tile rise" href="/players">
            <h3>
              Player lookup <span className="arrow">→</span>
            </h3>
            <p>find a player · view saves · versions</p>
          </a>
          <a className="tile rise" href="/audit">
            <h3>
              Audit log <span className="arrow">→</span>
            </h3>
            <p>every lookup, view and restore</p>
          </a>
          {isOwner && (
            <>
              <a className="tile rise" href="/games/connect">
                <h3>
                  Connect a game <span className="arrow">→</span>
                </h3>
                <p>api key · data store · verification</p>
              </a>
              <a className="tile rise" href="/invites">
                <h3>
                  Invites <span className="arrow">→</span>
                </h3>
                <p>add support staff to the workspace</p>
              </a>
            </>
          )}
        </div>
      )}
    </AppShell>
  );
}
