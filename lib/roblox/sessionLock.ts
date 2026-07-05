import type { LibraryType } from "@prisma/client";

/**
 * Session lock detection for ProfileStore/ProfileService envelopes.
 *
 * Field names and thresholds are taken from the actual module sources
 * (fetched 2026-07-04), not guessed:
 *
 * ProfileStore (github.com/MadStudioRoblox/ProfileStore, ProfileStore.luau):
 *   MetaData.ActiveSession = {place_id, game_job_id, unique_session_id} / nil
 *   MetaData.LastUpdate = 0 -- os.time()
 *   local ASSUME_DEAD = 630 -- seconds; lock is stealable after this
 *
 * ProfileService (github.com/MadStudioRoblox/ProfileService, ProfileService.lua):
 *   MetaData.ActiveSession = {place_id, game_job_id} / nil
 *   MetaData.LastUpdate = 0 -- os.time()
 *   AssumeDeadSessionLock = 30 * 60 -- seconds
 *
 * Lua positional tables serialize to JSON arrays, and Lua nil fields are
 * absent from JSON (not null), so a released session means the
 * ActiveSession key is missing.
 *
 * Callers MUST treat UNKNOWN as "not safe to restore automatically".
 */

export const PROFILESTORE_ASSUME_DEAD_SECONDS = 630;
export const PROFILESERVICE_ASSUME_DEAD_SECONDS = 30 * 60;

export type SessionLockStatus = "ACTIVE" | "INACTIVE" | "UNKNOWN";

export type SessionLockDetails = {
  reason: string;
  placeId: number | null;
  jobId: string | null;
  sessionId: string | null;
  lastUpdate: string | null;
  secondsSinceUpdate: number | null;
  staleLock: boolean;
  assumeDeadSeconds: number | null;
};

export type SessionLockResult = {
  status: SessionLockStatus;
  details: SessionLockDetails;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function details(
  overrides: Partial<SessionLockDetails> & { reason: string }
): SessionLockDetails {
  return {
    placeId: null,
    jobId: null,
    sessionId: null,
    lastUpdate: null,
    secondsSinceUpdate: null,
    staleLock: false,
    assumeDeadSeconds: null,
    ...overrides,
  };
}

function unknown(reason: string, extra: Partial<SessionLockDetails> = {}): SessionLockResult {
  return { status: "UNKNOWN", details: details({ reason, ...extra }) };
}

export function detectSessionLock(
  value: unknown,
  libraryType: LibraryType,
  now: Date = new Date()
): SessionLockResult {
  if (libraryType === "PLAIN") {
    return unknown(
      "Plain DataStore saves carry no session lock information."
    );
  }
  if (!isPlainObject(value)) {
    return unknown("Stored value is not an object; envelope not recognized.");
  }
  const metaData = value.MetaData;
  if (!isPlainObject(metaData)) {
    return unknown("MetaData is missing or malformed; envelope not recognized.");
  }

  const activeSession = metaData.ActiveSession;
  if (activeSession === undefined || activeSession === null) {
    return {
      status: "INACTIVE",
      details: details({
        reason: "Session released: MetaData.ActiveSession is absent.",
      }),
    };
  }

  if (!Array.isArray(activeSession)) {
    return unknown(
      "MetaData.ActiveSession is present but not the expected [placeId, jobId] array."
    );
  }
  const placeId =
    typeof activeSession[0] === "number" ? activeSession[0] : null;
  const jobId = typeof activeSession[1] === "string" ? activeSession[1] : null;
  const sessionId =
    typeof activeSession[2] === "string" ? activeSession[2] : null;
  if (placeId === null || jobId === null) {
    return unknown(
      "MetaData.ActiveSession is present but its placeId/jobId are unparseable.",
      { placeId, jobId, sessionId }
    );
  }

  const lastUpdate = metaData.LastUpdate;
  if (typeof lastUpdate !== "number" || !Number.isFinite(lastUpdate)) {
    return unknown(
      "A session lock is present but MetaData.LastUpdate is missing or invalid; freshness cannot be judged.",
      { placeId, jobId, sessionId }
    );
  }

  const assumeDeadSeconds =
    libraryType === "PROFILESTORE"
      ? PROFILESTORE_ASSUME_DEAD_SECONDS
      : PROFILESERVICE_ASSUME_DEAD_SECONDS;
  const secondsSinceUpdate = Math.floor(now.getTime() / 1000 - lastUpdate);
  const lastUpdateIso = new Date(lastUpdate * 1000).toISOString();

  if (secondsSinceUpdate <= assumeDeadSeconds) {
    return {
      status: "ACTIVE",
      details: details({
        reason: `Live session lock: last updated ${Math.max(secondsSinceUpdate, 0)}s ago (within the ${assumeDeadSeconds}s dead-lock threshold).`,
        placeId,
        jobId,
        sessionId,
        lastUpdate: lastUpdateIso,
        secondsSinceUpdate,
        assumeDeadSeconds,
      }),
    };
  }

  return {
    status: "INACTIVE",
    details: details({
      reason: `Stale session lock: last updated ${secondsSinceUpdate}s ago, past the ${assumeDeadSeconds}s dead-lock threshold (server likely crashed).`,
      placeId,
      jobId,
      sessionId,
      lastUpdate: lastUpdateIso,
      secondsSinceUpdate,
      staleLock: true,
      assumeDeadSeconds,
    }),
  };
}
