"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";

type Me = {
  user: { id: string; email: string; role: "OWNER" | "SUPPORT" };
};

export default function DashboardPage() {
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    fetch("/api/auth/me").then(async (response) => {
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      setMe(await response.json());
    });
  }, []);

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
        {me?.user.role === "OWNER" && (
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
    </AppShell>
  );
}
