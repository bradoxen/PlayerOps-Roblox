"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { JsonTree } from "@/components/JsonTree";
import {
  humanizeKey,
  PlayerDataCompare,
  PlayerDataView,
  summarizeValue,
} from "@/components/PlayerData";
import { formatWhen } from "@/lib/ui/time";
import { friendlyError } from "@/lib/ui/errorMessages";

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
};

type VersionSummary = {
  versionId: string;
  createTime: string | null;
  state: string | null;
};

type RestoreSource = {
  versionId?: string;
  undoOperationId?: string;
  fields?: string[];
};

type RestorePrepareView = {
  confirmToken: string;
  source: { type: "version" | "backup"; id: string };
  target: { userId: string; username: string | null; displayName: string | null };
  entryKey: string;
  sessionLock: SessionLockView;
  currentVersionId: string | null;
  fields: string[] | null;
  reauthActive: boolean;
};

type RestoreResultView = {
  operationId: string;
  status: string;
  backupId: string;
  toVersionId: string | null;
  warning: string | null;
  failureReason: string | null;
  replayed: boolean;
};

type RestoreOperationView = {
  id: string;
  status: string;
  createdAt: string;
  warning: string | null;
  failureReason: string | null;
  undoOfOperationId: string | null;
};

type RestoreDetailView = {
  operationId: string;
  status: string;
  createdAt: string;
  fields: string[] | null;
  sourceType: string | null;
  beforeData: unknown;
  libraryType: string;
};

type ChangedField = { field: string; from: string; to: string };

/** Top-level fields that differ between a version and current (display only). */
function changedFields(versionData: unknown, currentData: unknown): ChangedField[] {
  const ver =
    versionData && typeof versionData === "object" && !Array.isArray(versionData)
      ? (versionData as Record<string, unknown>)
      : {};
  const cur =
    currentData && typeof currentData === "object" && !Array.isArray(currentData)
      ? (currentData as Record<string, unknown>)
      : {};
  const keys = [...new Set([...Object.keys(cur), ...Object.keys(ver)])];
  const out: ChangedField[] = [];
  for (const key of keys) {
    if (JSON.stringify(cur[key]) !== JSON.stringify(ver[key])) {
      // Restoring this version sets current -> the version's value.
      out.push({
        field: key,
        from: summarizeValue(cur[key]),
        to: summarizeValue(ver[key]),
      });
    }
  }
  return out;
}

/** The player's actual data (Data field for envelopes, whole value for plain). */
function dataOf(entry: EntryView): unknown {
  if (entry.envelope.detected && entry.envelope.dataField) {
    const record = entry.value as Record<string, unknown> | null;
    return record ? record[entry.envelope.dataField] : entry.value;
  }
  return entry.value;
}

function SessionLockBanner({ lock }: { lock: SessionLockView }) {
  const cfg = {
    ACTIVE: { className: "banner banner-red", lamp: "lamp lamp-red" },
    INACTIVE: { className: "banner banner-green", lamp: "lamp lamp-green" },
    UNKNOWN: { className: "banner banner-amber", lamp: "lamp lamp-amber" },
  }[lock.status];
  let headline: string;
  if (lock.status === "INACTIVE") {
    headline = lock.details.staleLock
      ? "Safe to restore — no active session (a stale lock from a crashed server was found)"
      : "Safe to restore — player is not in game";
  } else if (lock.status === "ACTIVE") {
    const where =
      lock.details.placeId !== null ? ` (Place ${lock.details.placeId})` : "";
    headline = `Player appears IN-GAME right now${where} — restore is blocked`;
  } else {
    headline = "Can't confirm if the player is online — restore is blocked to be safe";
  }
  return (
    <div className={cfg.className}>
      <span className={cfg.lamp} />
      <strong>{headline}</strong>
      <small>{lock.details.reason}</small>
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
  const [busyField, setBusyField] = useState<string | null>(null);
  const [fieldPicker, setFieldPicker] = useState<string | null>(null);
  const [expandedOp, setExpandedOp] = useState<string | null>(null);
  const [opDetail, setOpDetail] = useState<Record<string, RestoreDetailView>>({});
  const [opDetailLoading, setOpDetailLoading] = useState(false);
  const [role, setRole] = useState<"OWNER" | "SUPPORT" | null>(null);
  const [gameName, setGameName] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/auth/me").then(async (response) => {
      if (response.ok) {
        const body = await response.json();
        setRole(body.user.role);
      }
    });
    fetch("/api/workspace/games").then(async (response) => {
      if (response.ok) {
        const body = await response.json();
        const match = body.games.find(
          (game: { id: string; name: string }) => game.id === gameId
        );
        if (match) {
          setGameName(match.name);
        }
      }
    });
  }, [gameId]);

  const loadEntry = useCallback(async () => {
    const response = await fetch(`/api/games/${gameId}/players/${userId}/entry`);
    if (response.status === 401) {
      window.location.href = "/login";
      return;
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      setEntryError(friendlyError(body));
      return;
    }
    setEntry(body.entry);
  }, [gameId, userId]);

  useEffect(() => {
    loadEntry();
  }, [loadEntry]);

  const loadVersions = useCallback(
    async (pageToken?: string) => {
      const url = pageToken
        ? `/api/games/${gameId}/players/${userId}/versions?pageToken=${encodeURIComponent(pageToken)}`
        : `/api/games/${gameId}/players/${userId}/versions`;
      const response = await fetch(url);
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setVersionsError(friendlyError(body));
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

  async function openVersion(versionId: string) {
    setBusyVersionId(versionId);
    const response = await fetch(
      `/api/games/${gameId}/players/${userId}/versions/${encodeURIComponent(versionId)}`
    );
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      setVersionsError(friendlyError(body));
    } else {
      setViewingVersion(body.entry);
      setVersionsError(null);
      setRestoreResult(null);
    }
    setBusyVersionId(null);
  }

  async function startRestorePrepare(source: RestoreSource) {
    setRestoreBusy(true);
    setBusyField(source.fields && source.fields.length === 1 ? source.fields[0] : null);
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
    setBusyField(null);
    if (!response.ok) {
      setRestoreError(friendlyError(body));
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
      }
      setRestoreError(friendlyError(body));
      setRestoreBusy(false);
      return;
    }
    setRestoreResult(body.result);
    setRestorePrep(null);
    setRestoreSource(null);
    setRestoreBusy(false);
    if (body.result.status === "VERIFIED") {
      setViewingVersion(null);
      await loadEntry();
      await loadVersions();
      await loadRestores();
    } else {
      // Reload the entry so the session-lock banner reflects reality (e.g.
      // the restore was blocked because the player just came online).
      await loadEntry();
      await loadRestores();
    }
  }

  async function toggleOpDetail(operationId: string) {
    if (expandedOp === operationId) {
      setExpandedOp(null);
      return;
    }
    setExpandedOp(operationId);
    if (!opDetail[operationId]) {
      setOpDetailLoading(true);
      const response = await fetch(
        `/api/games/${gameId}/players/${userId}/restores/${operationId}`
      );
      const body = await response.json().catch(() => null);
      if (response.ok) {
        setOpDetail((existing) => ({ ...existing, [operationId]: body.detail }));
      }
      setOpDetailLoading(false);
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
      setRestoreError(friendlyError(body));
      setRestoreBusy(false);
      return;
    }
    setPassword("");
    setNeedPassword(false);
    setRestoreBusy(false);
  }

  function cancelRestore() {
    setRestorePrep(null);
    setRestoreSource(null);
    setRestoreError(null);
    setNeedPassword(false);
  }

  // Display-only "what will change" list for a whole-version restore, computed
  // from the same data the compare view uses. Never affects what is sent.
  const wholeVersionChanges =
    restorePrep &&
    (!restorePrep.fields || restorePrep.fields.length === 0) &&
    restorePrep.source.type === "version" &&
    viewingVersion &&
    entry
      ? changedFields(dataOf(viewingVersion), dataOf(entry))
      : [];

  return (
    <AppShell>
      <div className="content-col">
        <h1 className="page-title">
          {entry ? "Player save" : "Loading…"}
        </h1>
        <p className="page-sub">
          <a href="/players">← New lookup</a>
          {gameName && <> · {gameName}</>}
          {entry && (
            <>
              {" "}· UserId <code>{userId}</code>
              {role === "OWNER" && (
                <>
                  {" "}·{" "}
                  <span className="badge badge-blue">{entry.libraryType}</span>
                </>
              )}
            </>
          )}
        </p>

        {entryError && <p className="error-text">{entryError}</p>}
        {!entry && !entryError && <p className="empty">Loading player data…</p>}

        {entry?.sessionLock && <SessionLockBanner lock={entry.sessionLock} />}

        {/* ---- restore confirm (hazard) ---- */}
        {restorePrep && (
          <section className="hazard rise" style={{ marginBottom: 18 }}>
            <h2 style={{ margin: "8px 0 12px", fontSize: 20 }}>
              Confirm restore
            </h2>
            <p>
              Player{" "}
              <strong>
                {restorePrep.target.displayName ?? `UserId ${restorePrep.target.userId}`}
              </strong>
              {restorePrep.target.username && <> (@{restorePrep.target.username})</>}
            </p>
            <p className="hint">
              {restorePrep.fields && restorePrep.fields.length > 0 ? (
                <>
                  Restoring{" "}
                  <strong style={{ color: "var(--warn)" }}>
                    {restorePrep.fields.map(humanizeKey).join(", ")}
                  </strong>{" "}
                  from this version. Every other field keeps its current value.
                </>
              ) : restorePrep.source.type === "backup" ? (
                <>Undoing a previous restore (returns the whole save to its pre-restore state).</>
              ) : (
                <>Restoring the whole save to this version.</>
              )}{" "}
              A backup of the current data is taken automatically first.
            </p>
            <SessionLockBanner lock={restorePrep.sessionLock} />
            {wholeVersionChanges.length > 0 && (
              <div style={{ margin: "4px 0 10px" }}>
                <div className="label" style={{ marginBottom: 4 }}>
                  What will change
                </div>
                <ul className="change-list">
                  {wholeVersionChanges.map((change) => (
                    <li key={change.field}>
                      {humanizeKey(change.field)}:{" "}
                      <span className="change-from">{change.from}</span> →{" "}
                      <span className="change-to">{change.to}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {restoreError && <p className="error-text">{restoreError}</p>}
            {needPassword ? (
              <div style={{ marginTop: 8 }}>
                <label className="label">
                  Re-enter your password to enable the restore
                </label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <input
                    className="input"
                    style={{ maxWidth: 260 }}
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                  <button
                    className="btn"
                    type="button"
                    onClick={submitReauth}
                    disabled={restoreBusy || password.length === 0}
                  >
                    Confirm password
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
                <button
                  className="btn btn-danger"
                  type="button"
                  onClick={executePreparedRestore}
                  disabled={restoreBusy}
                >
                  {restoreBusy ? "Restoring…" : "Yes, restore now"}
                </button>
                <button
                  className="btn btn-ghost"
                  type="button"
                  onClick={cancelRestore}
                  disabled={restoreBusy}
                >
                  Cancel
                </button>
              </div>
            )}
          </section>
        )}

        {restoreError && !restorePrep && <p className="error-text">{restoreError}</p>}

        {restoreResult && (
          <div
            className={`banner rise ${restoreResult.status === "VERIFIED" ? "banner-green" : "banner-red"}`}
          >
            <strong>
              {restoreResult.status === "VERIFIED"
                ? "✓ Restore complete"
                : `Restore ${restoreResult.status.toLowerCase()}`}
              {restoreResult.replayed ? " (already done — no new write)" : ""}
            </strong>
            {restoreResult.failureReason && (
              <p style={{ margin: "6px 0 0" }}>{restoreResult.failureReason}</p>
            )}
            {restoreResult.warning && (
              <p className="banner banner-amber" style={{ margin: "10px 0 0" }}>
                <strong>Heads up:</strong> {restoreResult.warning}
              </p>
            )}
          </div>
        )}

        {/* ---- current save ---- */}
        {entry && !entry.found && (
          <div className="card rise">
            <p className="empty" style={{ padding: 0 }}>
              {entry.message ?? "No save data found for this player."}
            </p>
          </div>
        )}

        {entry && entry.found && !viewingVersion && (
          <div className="card rise">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                gap: 12,
                marginBottom: 6,
              }}
            >
              <h2 style={{ margin: 0, fontSize: 19 }}>Current save</h2>
              <span className="timestamp">
                saved {formatWhen(entry.versionCreateTime)}
              </span>
            </div>
            {entry.deleted && (
              <p className="error-text">
                This entry looks deleted; the data below may be its last known
                state.
              </p>
            )}
            <PlayerDataView
              data={dataOf(entry)}
              disabled={restoreBusy || (versions?.length ?? 0) < 2}
              onRestoreField={(field) => {
                setFieldPicker(field);
                setViewingVersion(null);
                setRestoreResult(null);
                setRestoreError(null);
              }}
            />
            {(versions?.length ?? 0) < 2 && (
              <p className="hint" style={{ marginTop: 10 }}>
                Restore needs an earlier saved version to restore from. None yet.
              </p>
            )}
            {entry.envelope.detected && (
              <details style={{ marginTop: 16 }}>
                <summary className="hint" style={{ cursor: "pointer" }}>
                  Advanced · library envelope ({entry.envelope.envelopeFields.join(", ")})
                </summary>
                <div style={{ marginTop: 8 }}>
                  <JsonTree value={entry.value} defaultOpenDepth={1} />
                </div>
              </details>
            )}
          </div>
        )}

        {/* ---- pick which version to restore a single field from ---- */}
        {fieldPicker && versions && (
          <div className="card rise" style={{ marginTop: 14 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                gap: 12,
              }}
            >
              <h3 style={{ margin: 0, fontSize: 17 }}>
                Restore <span style={{ color: "var(--accent-2)" }}>{humanizeKey(fieldPicker)}</span>
              </h3>
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={() => setFieldPicker(null)}
              >
                ✕ Cancel
              </button>
            </div>
            <p className="hint" style={{ marginTop: 6 }}>
              Choose the save to restore <strong>{humanizeKey(fieldPicker)}</strong> from.
              Only this field changes — everything else stays as it is now. You&apos;ll
              see the exact value and confirm on the next screen.
            </p>
            <div style={{ marginTop: 6 }}>
              {versions.slice(1).map((version) => (
                <div
                  key={version.versionId}
                  className="rowline"
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <span className="timestamp">{formatWhen(version.createTime)}</span>
                  <button
                    className="btn btn-sm"
                    type="button"
                    disabled={restoreBusy}
                    onClick={() => {
                      const field = fieldPicker;
                      setFieldPicker(null);
                      startRestorePrepare({
                        versionId: version.versionId,
                        fields: [field],
                      });
                    }}
                  >
                    Use this save
                  </button>
                </div>
              ))}
              {versions.length < 2 && (
                <p className="empty">No earlier versions to restore from.</p>
              )}
            </div>
          </div>
        )}

        {/* ---- compare a selected version (per-field restore) ---- */}
        {viewingVersion && entry && (
          <div className="card rise">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                gap: 12,
                marginBottom: 4,
              }}
            >
              <h2 style={{ margin: 0, fontSize: 19 }}>Compare & restore</h2>
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={() => setViewingVersion(null)}
              >
                ✕ Close
              </button>
            </div>
            <p className="hint" style={{ marginTop: 0 }}>
              Version from {formatWhen(viewingVersion.versionCreateTime)}. Restore
              individual fields, or the whole version.
            </p>
            <div style={{ margin: "12px 0 18px" }}>
              <button
                className="btn btn-danger"
                type="button"
                disabled={restoreBusy}
                onClick={() =>
                  viewingVersion.versionId &&
                  startRestorePrepare({ versionId: viewingVersion.versionId })
                }
              >
                Restore entire version
              </button>
            </div>
            <PlayerDataCompare
              currentData={dataOf(entry)}
              versionData={dataOf(viewingVersion)}
              busyField={busyField}
              disabled={restoreBusy}
              onRestoreField={(field) =>
                viewingVersion.versionId &&
                startRestorePrepare({
                  versionId: viewingVersion.versionId,
                  fields: [field],
                })
              }
            />
          </div>
        )}

        {/* ---- version history ---- */}
        <div className="section-head">Version history · last 30 days</div>
        {versionsError && <p className="error-text">{versionsError}</p>}
        {versions === null && !versionsError && (
          <p className="empty">Loading versions…</p>
        )}
        {versions !== null && versions.length === 0 && (
          <p className="empty">No saved versions in the last 30 days.</p>
        )}
        {versions !== null && versions.length > 0 && (
          <div className="card rise" style={{ padding: "8px 20px" }}>
            {versions.map((version, index) => (
              <div
                key={version.versionId}
                className="rowline"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <span>
                  <span className="timestamp">{formatWhen(version.createTime)}</span>
                  {index === 0 && (
                    <span className="badge badge-blue" style={{ marginLeft: 9 }}>
                      current
                    </span>
                  )}
                  {version.state === "DELETED" && (
                    <span className="badge badge-red" style={{ marginLeft: 9 }}>
                      deleted
                    </span>
                  )}
                </span>
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  onClick={() => openVersion(version.versionId)}
                  disabled={busyVersionId !== null}
                >
                  {busyVersionId === version.versionId
                    ? "Loading…"
                    : "Compare & restore"}
                </button>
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

        {/* ---- restore history ---- */}
        <div className="section-head">Restore history</div>
        {restores === null && <p className="empty">Loading…</p>}
        {restores !== null && restores.length === 0 && (
          <p className="empty">No restores yet for this player.</p>
        )}
        {restores !== null && restores.length > 0 && (
          <div className="card rise" style={{ padding: "8px 20px" }}>
            {restores.map((operation) => {
              const detail = opDetail[operation.id];
              const open = expandedOp === operation.id;
              return (
                <div key={operation.id} className="rowline">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => toggleOpDetail(operation.id)}
                      style={{
                        background: "none",
                        border: 0,
                        color: "inherit",
                        cursor: "pointer",
                        textAlign: "left",
                        padding: 0,
                        fontFamily: "inherit",
                        fontSize: "inherit",
                        flex: 1,
                      }}
                    >
                      <span style={{ color: "var(--accent-2)", marginRight: 8 }}>
                        {open ? "▾" : "▸"}
                      </span>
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
                        {formatWhen(operation.createdAt)}
                      </span>
                      {operation.undoOfOperationId && (
                        <span className="hint"> · undo</span>
                      )}
                    </button>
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
                  {operation.warning && (
                    <div style={{ color: "var(--warn)", fontSize: 13, marginTop: 4 }}>
                      ⚠ {operation.warning}
                    </div>
                  )}
                  {operation.failureReason && (
                    <div className="error-text" style={{ marginTop: 4 }}>
                      {operation.failureReason}
                    </div>
                  )}
                  {open && (
                    <div
                      style={{
                        marginTop: 12,
                        paddingTop: 12,
                        borderTop: "1px solid var(--line-soft)",
                      }}
                    >
                      {!detail && opDetailLoading && (
                        <p className="empty">Loading…</p>
                      )}
                      {detail && (
                        <>
                          <p className="hint" style={{ marginTop: 0 }}>
                            {detail.fields && detail.fields.length > 0 ? (
                              <>
                                Restored:{" "}
                                <strong>
                                  {detail.fields.map(humanizeKey).join(", ")}
                                </strong>
                                .{" "}
                              </>
                            ) : detail.sourceType === "backup" ? (
                              <>Undo of an earlier restore. </>
                            ) : (
                              <>Restored the whole save. </>
                            )}
                            Below is what the player had{" "}
                            <strong>right before this restore</strong>:
                          </p>
                          <PlayerDataView data={detail.beforeData} />
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
