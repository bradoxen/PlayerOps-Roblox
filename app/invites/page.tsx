"use client";

import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";

type InviteView = {
  id: string;
  token: string;
  registerPath: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
};

function inviteStatus(invite: InviteView): "used" | "expired" | "active" {
  if (invite.usedAt) {
    return "used";
  }
  if (new Date(invite.expiresAt).getTime() <= Date.now()) {
    return "expired";
  }
  return "active";
}

const STATUS_BADGE: Record<string, string> = {
  active: "badge badge-green",
  used: "badge",
  expired: "badge badge-amber",
};

export default function InvitesPage() {
  const [invites, setInvites] = useState<InviteView[] | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [busy, setBusy] = useState(false);

  async function loadInvites() {
    const response = await fetch("/api/invites");
    if (response.status === 401) {
      window.location.href = "/login";
      return;
    }
    if (response.status === 403) {
      setForbidden(true);
      return;
    }
    const body = await response.json();
    setInvites(body.invites);
  }

  useEffect(() => {
    loadInvites();
  }, []);

  async function handleCreate() {
    setBusy(true);
    await fetch("/api/invites", { method: "POST" });
    await loadInvites();
    setBusy(false);
  }

  if (forbidden) {
    return (
      <AppShell>
        <div className="banner banner-amber">
          Owner access required. <a href="/dashboard">Back to dashboard</a>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <h1 className="page-title">Invites</h1>
      <p className="page-sub">
        Invite links register a SUPPORT user into your workspace. Links expire
        after 7 days and are single use.
      </p>

      <button className="btn rise" type="button" onClick={handleCreate} disabled={busy}>
        {busy ? "Creating..." : "Create invite link"}
      </button>

      <div style={{ marginTop: 18 }}>
        {invites === null ? (
          <p className="empty">Loading...</p>
        ) : invites.length === 0 ? (
          <p className="empty">No invites yet.</p>
        ) : (
          <div className="card rise">
            {invites.map((invite) => {
              const status = inviteStatus(invite);
              return (
                <div key={invite.id} className="rowline">
                  <span className={STATUS_BADGE[status]}>{status}</span>{" "}
                  <code>
                    {typeof window !== "undefined"
                      ? `${window.location.origin}${invite.registerPath}`
                      : invite.registerPath}
                  </code>
                  <div className="timestamp" style={{ marginTop: 4 }}>
                    expires {new Date(invite.expiresAt).toLocaleString()}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
