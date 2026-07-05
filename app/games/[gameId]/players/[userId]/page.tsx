"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { JsonTree } from "@/components/JsonTree";

type EnvelopeInfo = {
  detected: boolean;
  dataField: string | null;
  envelopeFields: string[];
};

type SessionLockView = {
  status: "ACTIVE" | "INACTIVE" | "UNKNOWN";
  details: {
    reason: string;
    placeId: number | null;
    jobId: string | null;
    staleLock: boolean;
  };
};

type DiffEntry = {
  path: string;
  kind: "added" | "removed" | "changed";
  before?: unknown;
  after?: unknown;
};

type VersionDiffView = {
  available: boolean;
  dataField: string | null;
  dataDiff: DiffEntry[];
  envelopeDiff: DiffEntry[];
  note?: string;
};

type EntryView = {
  found: boolean;
  deleted: boolean;
  entryKey: string;
  dataStoreName: string;
  libraryType: string;
  value: unknown;
  versionId: string | null;
  versionCreateTime: string | null;
  envelope: EnvelopeInfo;
  sessionLock?: SessionLockView;
  message?: string;
  diff?: VersionDiffView;
};

type VersionSummary = {
  versionId: string;
  createTime: string | null;
  state: string | null;
};

type RestoreSource = { versionId?: string; undoOperationId?: string };

type RestorePrepareView = {
  confirmToken: string;
  confirmExpiresAt: string;
  source: { type: "version" | "backup"; id: string };
  target: { userId: string; username: string | null; displayName: string | null };
  entryKey: string;
  sessionLock: SessionLockView;
  currentVersionId: string | null;
  diff: VersionDiffView;
  reauthActive: boolean;
};

type RestoreResultView = {
  operationId: string;
  status: string;
  backupId: string;
  fromVersionId: string;
  toVersionId: string | null;
  warning: string | null;
  failureReason: string | null;
  replayed: boolean;
};

type RestoreOperationView = {
  id: string;
  status: string;
  createdAt: string;
  fromVersionId: string;
  backupId: string;
  warning: string | null;
  failureReason: string | null;
  undoOfOperationId: string | null;
};

function formatRelative(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function formatVersionTime(iso: string | null): string {
  if (!iso) {
    return "unknown time";
  }
  const date = new Date(iso);
  const absolute = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(date);
  return `${absolute} UTC — ${formatRelative(iso)}`;
}

function SessionLockBanner({ lock }: { lock: SessionLockView }) {
  const config = {
    ACTIVE: { className: "banner banner-red", lamp: "lamp lamp-red" },
    INACTIVE: { className: "banner banner-green", lamp: "lamp lamp-green" },
    UNKNOWN: { className: "banner banner-amber", lamp: "lamp lamp-amber" },
  }[lock.status];

  let headline: string;
  if (lock.status === "INACTIVE") {
    headline = lock.details.staleLock
      ? "No active session detected (a stale lock from a crashed server was found)"
      : "No active session detected";
  } else if (lock.status === "ACTIVE") {
    const where =
      lock.details.placeId !== null
        ? ` (Place ${lock.details.placeId}${lock.details.jobId ? `, Job ${lock.details.jobId}` : ""})`
        : "";
    headline = `Player appears IN-GAME${where}`;
  } else {
    headline = "Cannot determine session status — treat as online";
  }

  return (
    <div className={config.className}>
      <span className={config.lamp} />
      <strong>{headline}</strong>
      <small>{lock.details.reason}</small>
    </div>
  );
}

const DIFF_CLASS: Record<DiffEntry["kind"], { row: string; symbol: string }> = {
  added: { row: "diff-row diff-add", symbol: "+" },
  removed: { row: "diff-row diff-del", symbol: "-" },
  changed: { row: "diff-row diff-chg", symbol: "~" },
};

function shortValue(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined) {
    return "undefined";
  }
  return text.length > 120 ? `${text.slice(0, 120)}...` : text;
}

function DiffRow({ entry }: { entry: DiffEntry }) {
  const config = DIFF_CLASS[entry.kind];
  return (
    <li className={config.row}>
      {config.symbol} {entry.path === "" ? "(root)" : entry.path}:{" "}
      {entry.kind === "added" && <>(absent) -&gt; {shortValue(entry.after)}</>}
      {entry.kind === "removed" && (
        <>{shortValue(entry.before)} -&gt; (absent)</>
      )}
      {entry.kind === "changed" && (
        <>
          {shortValue(entry.before)} -&gt; {shortValue(entry.after)}
        </>
      )}
    </li>
  );
}

function VersionDiff({ diff }: { diff: VersionDiffView }) {
  if (!diff.available) {
    return <p className="empty">{diff.note ?? "Comparison unavailable."}</p>;
  }
  const totalChanges = diff.dataDiff.length + diff.envelopeDiff.length;
  if (totalChanges === 0) {
    return <p className="empty">This version is identical to the current data.</p>;
  }
  return (
    <div>
      {diff.dataField !== null && (
        <p className="hint" style={{ marginTop: 0 }}>
          Player data changes ({diff.dataDiff.length}); values shown as
          selected version -&gt; current.
        </p>
      )}
      {diff.dataDiff.length === 0 ? (
        <p className="empty">
          No changes in player data; unchanged fields are not listed.
        </p>
      ) : (
        <ul className="diff-list">
          {diff.dataDiff.map((entry) => (
            <DiffRow key={`${entry.kind}:${entry.path}`} entry={entry} />
          ))}
        </ul>
      )}
      {diff.envelopeDiff.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="hint" style={{ cursor: "pointer" }}>
            Internal library fields ({diff.envelopeDiff.length} changes)
          </summary>
          <ul className="diff-list" style={{ marginTop: 6 }}>
            {diff.envelopeDiff.map((entry) => (
              <DiffRow key={`${entry.kind}:${entry.path}`} entry={entry} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function EntryValue({ entry }: { entry: EntryView }) {
  const { envelope } = entry;
  if (!envelope.detected || envelope.dataField === null) {
    return <JsonTree value={entry.value} label="value" />;
  }
  const record = entry.value as Record<string, unknown>;
  const envelopeOnly: Record<string, unknown> = {};
  for (const field of envelope.envelopeFields) {
    envelopeOnly[field] = record[field];
  }
  return (
    <div>
      <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>
        Player data <code>{envelope.dataField}</code>
      </h3>
      <JsonTree value={record[envelope.dataField]} defaultOpenDepth={3} />
      <details style={{ marginTop: 14 }}>
        <summary className="hint" style={{ cursor: "pointer" }}>
          Library envelope ({envelope.envelopeFields.join(", ")})
        </summary>
        <div style={{ marginTop: 6 }}>
          <JsonTree value={envelopeOnly} defaultOpenDepth={1} />
        </div>
      </details>
    </div>
  );
}

export default function PlayerViewPage() {
  const params = useParams<{ gameId: string; userId: string }>();
  const { gameId, userId } = params;

  const [entry, setEntry] = useState<EntryView | null>(null);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionSummary[] | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [viewingVersion, setViewingVersion] = useState<EntryView | null>(null);
  const [busyVersionId, setBusyVersionId] = useState<string | null>(null);

  const [restorePrep, setRestorePrep] = useState<RestorePrepareView | null>(null);
  const [restoreSource, setRestoreSource] = useState<RestoreSource | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreResult, setRestoreResult] = useState<RestoreResultView | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [restores, setRestores] = useState<RestoreOperationView[] | null>(null);

  useEffect(() => {
    fetch(`/api/games/${gameId}/players/${userId}/entry`).then(
      async (response) => {
        if (response.status === 401) {
          window.location.href = "/login";
          return;
        }
        const body = await response.json().catch(() => null);
        if (!response.ok) {
          setEntryError(body?.error ?? "Failed to fetch player data");
          return;
        }
        setEntry(body.entry);
      }
    );
  }, [gameId, userId]);

  const loadVersions = useCallback(
    async (pageToken?: string) => {
      const url = pageToken
        ? `/api/games/${gameId}/players/${userId}/versions?pageToken=${encodeURIComponent(pageToken)}`
        : `/api/games/${gameId}/players/${userId}/versions`;
      const response = await fetch(url);
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setVersionsError(body?.error ?? "Failed to list versions");
        return;
      }
      setVersions((existing) =>
        pageToken ? [...(existing ?? []), ...body.versions] : body.versions
      );
      setNextPageToken(body.nextPageToken);
    },
    [gameId, userId]
  );

  useEffect(() => {
    loadVersions();
  }, [loadVersions]);

  const loadRestores = useCallback(async () => {
    const response = await fetch(
      `/api/games/${gameId}/players/${userId}/restores`
    );
    const body = await response.json().catch(() => null);
    if (response.ok) {
      setRestores(body.operations);
    }
  }, [gameId, userId]);

  useEffect(() => {
    loadRestores();
  }, [loadRestores]);

  async function refreshAfterRestore() {
    setViewingVersion(null);
    const response = await fetch(`/api/games/${gameId}/players/${userId}/entry`);
    const body = await response.json().catch(() => null);
    if (response.ok) {
      setEntry(body.entry);
    }
    await loadVersions();
    await loadRestores();
  }

  async function startRestorePrepare(source: RestoreSource) {
    setRestoreBusy(true);
    setRestoreError(null);
    setRestoreResult(null);
    setNeedPassword(false);
    const response = await fetch(
      `/api/games/${gameId}/players/${userId}/restore/prepare`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(source),
      }
    );
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      setRestoreError(body?.error ?? "Could not prepare the restore");
      setRestoreBusy(false);
      return;
    }
    setRestorePrep(body);
    setRestoreSource(source);
    setIdempotencyKey(crypto.randomUUID());
    setNeedPassword(!body.reauthActive);
    setRestoreBusy(false);
  }

  async function executePreparedRestore() {
    if (!restorePrep || !restoreSource || !idempotencyKey) {
      return;
    }
    setRestoreBusy(true);
    setRestoreError(null);
    const response = await fetch(
      `/api/games/${gameId}/players/${userId}/restore/execute`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...restoreSource,
          confirmToken: restorePrep.confirmToken,
          idempotencyKey,
        }),
      }
    );
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      if (body?.code === "REAUTH_REQUIRED") {
        setNeedPassword(true);
        setRestoreError("Please re-enter your password to continue.");
      } else {
        setRestoreError(body?.error ?? "Restore failed");
      }
      setRestoreBusy(false);
      return;
    }
    setRestoreResult(body.result);
    setRestorePrep(null);
    setRestoreSource(null);
    setRestoreBusy(false);
    if (body.result.status === "VERIFIED") {
      await refreshAfterRestore();
    } else {
      await loadRestores();
    }
  }

  async function submitReauth() {
    setRestoreBusy(true);
    setRestoreError(null);
    const response = await fetch("/api/auth/reauth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      setRestoreError(body?.error ?? "Password check failed");
      setRestoreBusy(false);
      return;
    }
    setPassword("");
    setNeedPassword(false);
    setRestoreBusy(false);
  }

  async function openVersion(versionId: string) {
    setBusyVersionId(versionId);
    const response = await fetch(
      `/api/games/${gameId}/players/${userId}/versions/${encodeURIComponent(versionId)}?withDiff=1`
    );
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      setVersionsError(body?.error ?? "Failed to fetch that version");
    } else {
      setViewingVersion(body.entry);
      setVersionsError(null);
    }
    setBusyVersionId(null);
  }

  const displayed = viewingVersion ?? entry;

  return (
    <AppShell>
      <h1 className="page-title">
        Player <code>{userId}</code>
      </h1>
      <p className="page-sub">
        <a href="/players">← New lookup</a>
        {entry && (
          <>
            {" "}
            · store <code>{entry.dataStoreName}</code> · key{" "}
            <code>{entry.entryKey}</code> ·{" "}
            <span className="badge badge-blue">{entry.libraryType}</span>
          </>
        )}
      </p>

      {entryError && <p className="error-text">{entryError}</p>}
      {!entry && !entryError && <p className="empty">Loading player data...</p>}

      {entry?.sessionLock && <SessionLockBanner lock={entry.sessionLock} />}

      {viewingVersion && (
        <div className="banner banner-amber rise">
          <strong>
            Viewing old version <code>{viewingVersion.versionId}</code>
          </strong>{" "}
          from {formatVersionTime(viewingVersion.versionCreateTime)} (read
          only).{" "}
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            onClick={() => setViewingVersion(null)}
          >
            Back to current
          </button>{" "}
          {viewingVersion.versionId && (
            <button
              className="btn btn-danger btn-sm"
              type="button"
              disabled={restoreBusy}
              onClick={() =>
                startRestorePrepare({ versionId: viewingVersion.versionId! })
              }
            >
              Restore this version...
            </button>
          )}
        </div>
      )}

      {restoreError && !restorePrep && (
        <p className="error-text">{restoreError}</p>
      )}

      {restorePrep && (
        <section className="hazard rise" style={{ marginBottom: 16 }}>
          <h2 style={{ margin: "8px 0 10px", fontSize: 19 }}>Confirm restore</h2>
          <p>
            Target player:{" "}
            <strong>
              {restorePrep.target.displayName ?? "(username unavailable)"}
            </strong>
            {restorePrep.target.username && (
              <> (@{restorePrep.target.username})</>
            )}{" "}
            · UserId <code>{restorePrep.target.userId}</code> · key{" "}
            <code>{restorePrep.entryKey}</code>
          </p>
          <p className="hint">
            Restoring from{" "}
            {restorePrep.source.type === "version" ? (
              <>
                version <code>{restorePrep.source.id}</code>
              </>
            ) : (
              <>
                backup <code>{restorePrep.source.id}</code> (undo)
              </>
            )}
            . A backup of the current data is taken automatically before
            writing.
          </p>
          <SessionLockBanner lock={restorePrep.sessionLock} />
          <h3 style={{ fontSize: 15, margin: "14px 0 8px" }}>What will change</h3>
          <VersionDiff diff={restorePrep.diff} />
          {restoreError && <p className="error-text">{restoreError}</p>}
          {needPassword ? (
            <div style={{ marginTop: 14 }}>
              <label className="label">
                Re-enter your password to enable the restore
              </label>
              <input
                className="input"
                style={{ maxWidth: 260, display: "inline-block" }}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />{" "}
              <button
                className="btn"
                type="button"
                onClick={submitReauth}
                disabled={restoreBusy || password.length === 0}
              >
                Confirm password
              </button>
            </div>
          ) : (
            <button
              className="btn btn-danger"
              type="button"
              onClick={executePreparedRestore}
              disabled={restoreBusy}
              style={{ marginTop: 8 }}
            >
              {restoreBusy ? "Restoring..." : "I checked the diff. Restore now."}
            </button>
          )}{" "}
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => {
              setRestorePrep(null);
              setRestoreSource(null);
              setRestoreError(null);
            }}
            disabled={restoreBusy}
            style={{ marginTop: 8 }}
          >
            Cancel
          </button>
        </section>
      )}

      {restoreResult && (
        <div
          className={`banner rise ${restoreResult.status === "VERIFIED" ? "banner-green" : "banner-red"}`}
        >
          <strong>
            Restore {restoreResult.status}
            {restoreResult.replayed ? " (replayed, no new write)" : ""}
          </strong>
          {restoreResult.failureReason && (
            <p style={{ margin: "6px 0 0" }}>{restoreResult.failureReason}</p>
          )}
          {restoreResult.warning && (
            <p
              className="banner banner-amber"
              style={{ margin: "10px 0 0" }}
            >
              <strong>Warning:</strong> {restoreResult.warning}
            </p>
          )}
          <small>
            operation {restoreResult.operationId} · backup{" "}
            {restoreResult.backupId} · from {restoreResult.fromVersionId}
            {restoreResult.toVersionId && <> · to {restoreResult.toVersionId}</>}
          </small>
        </div>
      )}

      {displayed && !displayed.found && (
        <div className="card rise">
          <p className="empty" style={{ padding: 0 }}>
            {displayed.message ?? "No save data found for this player."}
          </p>
        </div>
      )}

      {displayed && displayed.found && (
        <div className="card rise">
          {displayed.deleted && (
            <p className="error-text" style={{ marginTop: 0 }}>
              This entry appears to be deleted; the data below may be its last
              known state.
            </p>
          )}
          {!viewingVersion && displayed.versionCreateTime && (
            <p className="timestamp" style={{ marginTop: 0 }}>
              Current version <code>{displayed.versionId}</code> from{" "}
              {formatVersionTime(displayed.versionCreateTime)}
            </p>
          )}
          {viewingVersion?.diff && (
            <>
              <h3 style={{ fontSize: 15, margin: "0 0 8px" }}>
                Current vs selected version
              </h3>
              <VersionDiff diff={viewingVersion.diff} />
              <hr className="divider" />
            </>
          )}
          <EntryValue entry={displayed} />
        </div>
      )}

      <h2 style={{ fontSize: 19, margin: "30px 0 10px" }}>
        Version history <span className="hint">(last 30 days)</span>
      </h2>
      {versionsError && <p className="error-text">{versionsError}</p>}
      {versions === null && !versionsError && (
        <p className="empty">Loading versions...</p>
      )}
      {versions !== null && versions.length === 0 && (
        <p className="empty">No versions found in the last 30 days.</p>
      )}
      {versions !== null && versions.length > 0 && (
        <div className="card rise">
          {versions.map((version) => (
            <div key={version.versionId} className="rowline">
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={() => openVersion(version.versionId)}
                disabled={busyVersionId !== null}
                style={{ marginRight: 10 }}
              >
                {busyVersionId === version.versionId ? "Loading..." : "View"}
              </button>
              <span className="timestamp">
                {formatVersionTime(version.createTime)}
              </span>{" "}
              <code style={{ fontSize: 11 }}>{version.versionId}</code>
              {version.state === "DELETED" && (
                <span className="badge badge-red" style={{ marginLeft: 8 }}>
                  deleted
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {nextPageToken && (
        <button
          className="btn btn-ghost"
          style={{ marginTop: 12 }}
          type="button"
          onClick={() => loadVersions(nextPageToken)}
        >
          Load older versions
        </button>
      )}

      <h2 style={{ fontSize: 19, margin: "30px 0 10px" }}>Restore history</h2>
      {restores === null && <p className="empty">Loading...</p>}
      {restores !== null && restores.length === 0 && (
        <p className="empty">No restores have been performed for this player.</p>
      )}
      {restores !== null && restores.length > 0 && (
        <div className="card rise">
          {restores.map((operation) => (
            <div key={operation.id} className="rowline">
              <span
                className={`badge ${
                  operation.status === "VERIFIED"
                    ? "badge-green"
                    : operation.status === "FAILED"
                      ? "badge-red"
                      : operation.status === "UNDONE"
                        ? "badge-amber"
                        : "badge"
                }`}
              >
                {operation.status}
              </span>{" "}
              <span className="timestamp">
                {formatVersionTime(operation.createdAt)}
              </span>{" "}
              · from <code style={{ fontSize: 11 }}>{operation.fromVersionId}</code>
              {operation.undoOfOperationId && (
                <span className="hint"> (undo of {operation.undoOfOperationId})</span>
              )}
              {operation.warning && (
                <span style={{ color: "var(--warn)" }}> ⚠ {operation.warning}</span>
              )}
              {operation.failureReason && (
                <span className="error-text"> ({operation.failureReason})</span>
              )}{" "}
              {operation.status === "VERIFIED" && (
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  disabled={restoreBusy}
                  onClick={() =>
                    startRestorePrepare({ undoOperationId: operation.id })
                  }
                >
                  Undo
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </AppShell>
  );
}
