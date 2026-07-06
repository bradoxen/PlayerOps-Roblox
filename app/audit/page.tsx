"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { formatWhen } from "@/lib/ui/time";

const ACTIONS = [
  "game.connected",
  "config.updated",
  "config.keys_searched",
  "invite.created",
  "staff.joined",
  "player.lookup",
  "player.viewed",
  "player.version_viewed",
  "restore.prepared",
  "restore.started",
  "restore.backup_created",
  "restore.confirmed",
  "restore.written",
  "restore.verified",
  "restore.failed",
  "restore.undone",
];

type AuditEntry = {
  id: string;
  action: string;
  createdAt: string;
  actorId: string;
  actorEmail: string | null;
  gameId: string | null;
  gameName: string | null;
  targetUserId: string | null;
  details: Record<string, unknown> | null;
};

type AuditResponse = {
  entries: AuditEntry[];
  actors: Array<{ id: string; email: string }>;
  nextBefore: string | null;
};

function actionBadgeClass(action: string): string {
  if (action === "restore.verified") return "badge badge-green";
  if (action === "restore.failed") return "badge badge-red";
  if (action.startsWith("restore.")) return "badge badge-amber";
  if (action.startsWith("player.")) return "badge badge-blue";
  return "badge";
}

function detailText(details: Record<string, unknown> | null): string {
  if (!details) {
    return "";
  }
  const interesting = [
    "operationId",
    "backupId",
    "fromVersionId",
    "toVersionId",
    "versionId",
    "entryKey",
    "dataStoreName",
    "sourceType",
    "sourceId",
    "step",
    "reason",
    "found",
    "warning",
    "username",
    "matchCount",
    "invitedById",
  ];
  return interesting
    .filter((key) => details[key] !== undefined)
    .map((key) => `${key}=${JSON.stringify(details[key])}`)
    .join("  ");
}

/** A short human sentence describing what an audit entry means. */
function actionSentence(entry: AuditEntry): string {
  const who = entry.targetUserId ? `player ${entry.targetUserId}` : "a player";
  const game = entry.gameName ?? "a game";
  switch (entry.action) {
    case "game.connected":
      return `Connected ${game}`;
    case "config.updated":
      return `Updated ${game}'s data store settings`;
    case "config.keys_searched":
      return `Searched keys for ${who}`;
    case "invite.created":
      return "Created a staff invite";
    case "staff.joined":
      return "Joined the workspace";
    case "player.lookup":
      return `Looked up ${who}`;
    case "player.viewed":
      return `Viewed ${who}'s save`;
    case "player.version_viewed":
      return `Viewed an old version of ${who}'s save`;
    case "restore.prepared":
      return `Prepared a restore for ${who}`;
    case "restore.started":
      return `Started a restore for ${who}`;
    case "restore.backup_created":
      return `Backed up ${who}'s current save`;
    case "restore.confirmed":
      return `Confirmed a restore for ${who}`;
    case "restore.written":
      return `Wrote restored data for ${who}`;
    case "restore.verified":
      return `Restored ${who}`;
    case "restore.failed":
      return `A restore for ${who} did not complete`;
    case "restore.undone":
      return `Undid a restore for ${who}`;
    case "restore.detail_viewed":
      return `Viewed a past restore for ${who}`;
    default:
      return entry.action;
  }
}

export default function AuditPage() {
  const [actorId, setActorId] = useState("");
  const [action, setAction] = useState("");
  const [targetUserId, setTargetUserId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const [data, setData] = useState<AuditResponse | null>(null);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (before?: string) => {
      setBusy(true);
      setError(null);
      const params = new URLSearchParams();
      if (actorId) params.set("actorId", actorId);
      if (action) params.set("action", action);
      if (targetUserId.trim()) params.set("targetUserId", targetUserId.trim());
      if (from) params.set("from", new Date(from).toISOString());
      if (to) params.set("to", new Date(`${to}T23:59:59Z`).toISOString());
      if (before) params.set("before", before);
      const response = await fetch(`/api/audit?${params.toString()}`);
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setError(body?.error ?? "Failed to load the audit log");
        setBusy(false);
        return;
      }
      setData(body);
      setEntries((existing) => (before ? [...existing, ...body.entries] : body.entries));
      setBusy(false);
    },
    [actorId, action, targetUserId, from, to]
  );

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <AppShell>
      <h1 className="page-title">Audit log</h1>
      <p className="page-sub">
        Every lookup, view, config change, and restore step in this workspace.
      </p>

      <div className="card rise" style={{ marginBottom: 16 }}>
        <div className="toolbar">
          <div className="field">
            <label className="label">Actor</label>
            <select
              className="select"
              value={actorId}
              onChange={(e) => setActorId(e.target.value)}
            >
              <option value="">All</option>
              {(data?.actors ?? []).map((actor) => (
                <option key={actor.id} value={actor.id}>
                  {actor.email}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label">Action</label>
            <select
              className="select"
              value={action}
              onChange={(e) => setAction(e.target.value)}
            >
              <option value="">All</option>
              {ACTIONS.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="label">Player UserId</label>
            <input
              className="input"
              style={{ width: 130 }}
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="label">From</label>
            <input
              className="input"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="label">To</label>
            <input
              className="input"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <button className="btn" type="button" onClick={() => load()} disabled={busy}>
            {busy ? "Loading..." : "Apply"}
          </button>
        </div>
      </div>

      {error && <p className="error-text">{error}</p>}
      {data && entries.length === 0 && (
        <p className="empty">No audit entries match.</p>
      )}

      {entries.length > 0 && (
        <div className="card rise">
          {entries.map((entry) => {
            const technical = entry.details ? detailText(entry.details) : "";
            return (
              <div key={entry.id} className="rowline">
                <span className="timestamp">{formatWhen(entry.createdAt)}</span>{" "}
                <span className={actionBadgeClass(entry.action)}>{entry.action}</span>{" "}
                <span style={{ color: "var(--dim)" }}>
                  by {entry.actorEmail ?? entry.actorId}
                </span>
                <div style={{ fontSize: 14, marginTop: 3 }}>
                  {actionSentence(entry)}
                </div>
                {technical && (
                  <details style={{ marginTop: 3 }}>
                    <summary className="hint" style={{ cursor: "pointer" }}>
                      Technical details
                    </summary>
                    <div
                      className="mono"
                      style={{
                        color: "var(--faint)",
                        fontSize: 11.5,
                        marginTop: 3,
                      }}
                    >
                      {technical}
                    </div>
                  </details>
                )}
                {entry.gameId && entry.targetUserId && (
                  <div style={{ fontSize: 12, marginTop: 3 }}>
                    <a href={`/games/${entry.gameId}/players/${entry.targetUserId}`}>
                      View player →
                    </a>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {data?.nextBefore && (
        <button
          className="btn btn-ghost"
          style={{ marginTop: 14 }}
          type="button"
          onClick={() => load(data.nextBefore ?? undefined)}
          disabled={busy}
        >
          Load older entries
        </button>
      )}
    </AppShell>
  );
}
