import type {
  GameConfig,
  LibraryType,
  Prisma,
  RestoreOperation,
} from "@prisma/client";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { RobloxApiError } from "@/lib/roblox/errors";
import { createClientForGame } from "@/lib/roblox/factory";
import type { RobloxOpenCloudClient } from "@/lib/roblox/client";
import {
  detectSessionLock,
  type SessionLockResult,
} from "@/lib/roblox/sessionLock";
import type { EntryRecord, ResolvedUser } from "@/lib/roblox/types";
import {
  CONFIRM_TOKEN_TTL_MS,
  createConfirmationToken,
  verifyConfirmationToken,
} from "@/lib/security/confirm";
import { HttpError } from "@/lib/security/errors";
import {
  hasRecentAuth,
  type AuthContext,
  type SessionInfo,
} from "@/lib/security/session";
import { diffJson } from "@/lib/services/diff";
import { buildEntryKey } from "@/lib/services/entry-key";
import { mapRobloxError } from "@/lib/services/games";
import {
  buildVersionDiff,
  getAccessibleGame,
  requireConfig,
  type GameWithConfig,
  type VersionDiffView,
} from "@/lib/services/players";

const MISMATCH_PATH_LIMIT = 20;

type Requester = AuthContext["user"];

export type RestoreSourceInput = {
  versionId?: string;
  undoOperationId?: string;
  /**
   * Per-field restore: when set, only these top-level Data keys are taken
   * from the source; every other field keeps its current value. Empty/absent
   * means a full restore of the whole Data field.
   */
  fields?: string[];
};

function normalizeFields(fields: string[] | undefined): string[] | undefined {
  if (fields === undefined) {
    return undefined;
  }
  if (!Array.isArray(fields) || fields.some((f) => typeof f !== "string")) {
    throw new HttpError(400, "fields must be an array of strings");
  }
  const cleaned = [...new Set(fields.map((f) => f.trim()).filter(Boolean))];
  if (cleaned.length === 0) {
    return undefined;
  }
  if (cleaned.length > 100 || cleaned.some((f) => f.length > 200)) {
    throw new HttpError(400, "Too many or too long field names");
  }
  return cleaned;
}

/** Restore selected keys into a base object; a key absent in source is removed. */
function applyFields(
  base: Record<string, unknown>,
  source: Record<string, unknown>,
  fields: string[]
): Record<string, unknown> {
  const out = { ...base };
  for (const field of fields) {
    if (field in source) {
      out[field] = source[field];
    } else {
      delete out[field];
    }
  }
  return out;
}

type ResolvedSource = {
  type: "version" | "backup";
  id: string;
  value: unknown;
  fromVersionId: string;
  /** Set when this restore is an undo of a previous operation. */
  originalOperationId?: string;
};

export type RestorePrepareView = {
  confirmToken: string;
  confirmExpiresAt: string;
  source: { type: "version" | "backup"; id: string };
  target: { userId: string; username: string | null; displayName: string | null };
  entryKey: string;
  sessionLock: SessionLockResult;
  currentVersionId: string | null;
  diff: VersionDiffView;
  /** Null for a full restore; otherwise the specific fields being restored. */
  fields: string[] | null;
  reauthActive: boolean;
};

export type RestoreResultView = {
  operationId: string;
  status: "PENDING" | "VERIFIED" | "FAILED" | "UNDONE";
  backupId: string;
  fromVersionId: string;
  toVersionId: string | null;
  warning: string | null;
  failureReason: string | null;
  replayed: boolean;
};

export const SESSION_ACTIVE_MESSAGE =
  "A live game session owns this profile. Restoring now would corrupt or lose data. Wait for the player to leave and try again.";
export const SESSION_UNKNOWN_MESSAGE =
  "Session safety cannot be determined for this entry, so automatic restore is blocked. (UNKNOWN is treated as unsafe.)";
export const SESSION_BECAME_ACTIVE_WARNING =
  "A player session became ACTIVE while the restore was running. The game server may overwrite this restore with its cached data. Re-run the restore after the player leaves.";

/**
 * Builds the value to write. For ProfileStore/ProfileService the SELECTED
 * source's Data field is spliced into the CURRENT envelope so all live
 * library metadata (session, GlobalUpdates, UserIds, ...) is preserved. An
 * old envelope is never written wholesale.
 */
export function buildRestorePayload(
  currentValue: unknown,
  sourceValue: unknown,
  libraryType: LibraryType,
  fields?: string[]
): Record<string, unknown> | unknown {
  if (libraryType === "PLAIN") {
    if (!fields || fields.length === 0) {
      return sourceValue;
    }
    const current = currentValue as Record<string, unknown> | null;
    const source = sourceValue as Record<string, unknown> | null;
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current) ||
      typeof source !== "object" ||
      source === null ||
      Array.isArray(source)
    ) {
      throw new HttpError(
        422,
        "Per-field restore needs object-shaped data on both sides.",
        "PARTIAL_IMPOSSIBLE"
      );
    }
    return applyFields(current, source, fields);
  }
  const current = currentValue as Record<string, unknown> | null;
  const source = sourceValue as Record<string, unknown> | null;
  const currentIsEnvelope =
    typeof current === "object" &&
    current !== null &&
    !Array.isArray(current) &&
    typeof current.Data === "object" &&
    current.Data !== null;
  const sourceHasData =
    typeof source === "object" &&
    source !== null &&
    !Array.isArray(source) &&
    typeof source.Data === "object" &&
    source.Data !== null;
  if (!currentIsEnvelope || !sourceHasData) {
    throw new HttpError(
      422,
      "Cannot splice: the current entry or the selected version does not have the expected envelope shape with a Data field.",
      "SPLICE_IMPOSSIBLE"
    );
  }
  const currentData = current!.Data as Record<string, unknown>;
  const sourceData = source!.Data as Record<string, unknown>;
  const newData =
    fields && fields.length > 0
      ? applyFields(currentData, sourceData, fields)
      : sourceData;
  return { ...(current as Record<string, unknown>), Data: newData };
}

/** Keeps only the diff rows touching the selected top-level Data fields. */
function filterDiffToFields(
  diff: VersionDiffView,
  fields: string[]
): VersionDiffView {
  if (diff.dataField === null) {
    return diff;
  }
  const prefixes = fields.map((f) => `${diff.dataField}.${f}`);
  const dataDiff = diff.dataDiff.filter((entry) =>
    prefixes.some(
      (p) =>
        entry.path === p ||
        entry.path.startsWith(`${p}.`) ||
        entry.path.startsWith(`${p}[`)
    )
  );
  return { ...diff, dataDiff, envelopeDiff: [] };
}

function lockGate(lock: SessionLockResult): void {
  if (lock.status === "ACTIVE") {
    throw new HttpError(409, SESSION_ACTIVE_MESSAGE, "SESSION_ACTIVE");
  }
  if (lock.status === "UNKNOWN") {
    throw new HttpError(409, SESSION_UNKNOWN_MESSAGE, "SESSION_UNKNOWN");
  }
}

async function fetchCurrentEntry(
  client: RobloxOpenCloudClient,
  config: GameConfig,
  entryKey: string
): Promise<EntryRecord> {
  try {
    return await client.getEntry(config.dataStoreName, entryKey, {
      scope: config.scope,
    });
  } catch (error) {
    if (error instanceof RobloxApiError && error.status === 404) {
      throw new HttpError(
        409,
        "There is no current entry for this player, so there is no envelope to splice into. Restore is not possible.",
        "NO_CURRENT_ENTRY"
      );
    }
    mapRobloxError(error);
  }
}

async function resolveSource(
  client: RobloxOpenCloudClient,
  game: GameWithConfig,
  config: GameConfig,
  userId: string,
  entryKey: string,
  input: RestoreSourceInput
): Promise<ResolvedSource> {
  if (input.versionId) {
    let entry: EntryRecord;
    try {
      entry = await client.getEntryVersion(
        config.dataStoreName,
        entryKey,
        input.versionId,
        { scope: config.scope }
      );
    } catch (error) {
      if (error instanceof RobloxApiError && error.status === 404) {
        throw new HttpError(
          404,
          "That version no longer exists; it may have expired.",
          "VERSION_NOT_FOUND"
        );
      }
      mapRobloxError(error);
    }
    return {
      type: "version",
      id: input.versionId,
      value: entry.value,
      fromVersionId: input.versionId,
    };
  }

  if (input.undoOperationId) {
    const operation = await prisma.restoreOperation.findUnique({
      where: { id: input.undoOperationId },
    });
    if (
      !operation ||
      operation.gameId !== game.id ||
      String(operation.robloxUserId) !== userId
    ) {
      throw new HttpError(404, "Restore operation not found");
    }
    if (operation.status !== "VERIFIED") {
      throw new HttpError(
        409,
        `Only VERIFIED operations can be undone (this one is ${operation.status}).`,
        "UNDO_NOT_ALLOWED"
      );
    }
    const backup = await prisma.backup.findUnique({
      where: { id: operation.backupId },
    });
    if (!backup || backup.gameId !== game.id) {
      throw new HttpError(404, "Backup for that operation was not found");
    }
    return {
      type: "backup",
      id: backup.id,
      value: backup.valueJson,
      fromVersionId: backup.preRestoreVersionId ?? `backup:${backup.id}`,
      originalOperationId: operation.id,
    };
  }

  throw new HttpError(400, "Provide versionId or undoOperationId");
}

async function bestEffortUserInfo(
  client: RobloxOpenCloudClient,
  userId: string
): Promise<ResolvedUser | null> {
  try {
    return await client.getUserInfo(userId);
  } catch {
    return null;
  }
}

function fieldsToken(fields: string[] | undefined): string | null {
  return fields && fields.length > 0 ? [...fields].sort().join(",") : null;
}

function tokenPayload(
  gameId: string,
  userId: string,
  source: { type: string; id: string },
  currentVersionId: string | null,
  fields: string[] | undefined
): Record<string, unknown> {
  // cv binds the confirmation to the exact data state the diff displayed
  // (SECURITY-REVIEW F2); f binds the exact fields being restored so a
  // per-field confirmation cannot be replayed as a full restore.
  return {
    g: gameId,
    u: userId,
    st: source.type,
    sid: source.id,
    cv: currentVersionId,
    f: fieldsToken(fields),
  };
}

function summarize(
  operation: RestoreOperation,
  replayed: boolean
): RestoreResultView {
  const details = (operation.detailsJson ?? {}) as Record<string, unknown>;
  return {
    operationId: operation.id,
    status: operation.status,
    backupId: operation.backupId,
    fromVersionId: operation.fromVersionId,
    toVersionId: typeof details.toVersionId === "string" ? details.toVersionId : null,
    warning: typeof details.warning === "string" ? details.warning : null,
    failureReason:
      typeof details.failureReason === "string" ? details.failureReason : null,
    replayed,
  };
}

export async function prepareRestore(
  auth: { user: Requester; session: SessionInfo },
  gameId: string,
  userId: string,
  input: RestoreSourceInput
): Promise<RestorePrepareView> {
  if (!/^\d+$/.test(userId)) {
    throw new HttpError(400, "UserId must be numeric");
  }
  const game = await getAccessibleGame(auth.user, gameId);
  const config = requireConfig(game);
  const entryKey = buildEntryKey(config.keyTemplate, userId);
  const client = createClientForGame(game);

  // CHECK (preview): current entry, session lock, target identity.
  const current = await fetchCurrentEntry(client, config, entryKey);
  const lock = detectSessionLock(current.value, config.libraryType);
  lockGate(lock);
  const source = await resolveSource(client, game, config, userId, entryKey, input);
  const target = await bestEffortUserInfo(client, userId);
  const fields = normalizeFields(input.fields);

  const { token, expiresAt } = createConfirmationToken(
    tokenPayload(game.id, userId, source, current.versionId, fields),
    CONFIRM_TOKEN_TTL_MS
  );

  await recordAuditEvent({
    actorId: auth.user.id,
    gameId: game.id,
    action: "restore.prepared",
    targetUserId: BigInt(userId),
    details: {
      sourceType: source.type,
      sourceId: source.id,
      currentVersionId: current.versionId,
      lockStatus: lock.status,
      ...(fields ? { fields } : {}),
    },
  });

  const fullDiff = buildVersionDiff(
    source.value,
    current.value,
    config.libraryType
  );

  return {
    confirmToken: token,
    confirmExpiresAt: expiresAt.toISOString(),
    source: { type: source.type, id: source.id },
    target: {
      userId,
      username: target?.username ?? null,
      displayName: target?.displayName ?? null,
    },
    entryKey,
    sessionLock: lock,
    currentVersionId: current.versionId,
    diff: fields ? filterDiffToFields(fullDiff, fields) : fullDiff,
    fields: fields ?? null,
    reauthActive: hasRecentAuth(auth.session.lastAuthenticatedAt),
  };
}

export async function executeRestore(
  auth: { user: Requester; session: SessionInfo },
  gameId: string,
  userId: string,
  input: RestoreSourceInput & { confirmToken: string; idempotencyKey: string }
): Promise<RestoreResultView> {
  if (!/^\d+$/.test(userId)) {
    throw new HttpError(400, "UserId must be numeric");
  }
  if (
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.length < 8 ||
    input.idempotencyKey.length > 128
  ) {
    throw new HttpError(400, "idempotencyKey must be 8-128 characters");
  }

  // Workspace access is validated BEFORE the replay lookup so an
  // idempotency key can never disclose another workspace's operation
  // (SECURITY-REVIEW F1).
  const game = await getAccessibleGame(auth.user, gameId);
  const config = requireConfig(game);

  // Idempotent replay: same operation id never runs the pipeline again,
  // and must belong to this exact game + player.
  const existing = await prisma.restoreOperation.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    if (
      existing.gameId !== game.id ||
      String(existing.robloxUserId) !== userId
    ) {
      throw new HttpError(
        409,
        "This idempotency key was already used for a different restore.",
        "IDEMPOTENCY_KEY_REUSED"
      );
    }
    return summarize(existing, true);
  }
  const entryKey = buildEntryKey(config.keyTemplate, userId);
  const client = createClientForGame(game);
  const targetUserId = BigInt(userId);
  const fields = normalizeFields(input.fields);

  const audit = (
    action:
      | "restore.started"
      | "restore.backup_created"
      | "restore.confirmed"
      | "restore.written"
      | "restore.verified"
      | "restore.failed"
      | "restore.undone",
    details: Record<string, unknown>
  ) =>
    recordAuditEvent({
      actorId: auth.user.id,
      gameId: game.id,
      action,
      targetUserId,
      details,
    });

  // ---- CHECK ----
  let current: EntryRecord;
  let lock: SessionLockResult;
  try {
    current = await fetchCurrentEntry(client, config, entryKey);
    lock = detectSessionLock(current.value, config.libraryType);
    lockGate(lock);
  } catch (error) {
    await audit("restore.failed", {
      step: "CHECK",
      reason: error instanceof HttpError ? error.message : "current entry fetch failed",
    });
    throw error;
  }
  const source = await resolveSource(client, game, config, userId, entryKey, input);
  const target = await bestEffortUserInfo(client, userId);
  await audit("restore.started", {
    sourceType: source.type,
    sourceId: source.id,
    fromVersionId: source.fromVersionId,
    currentVersionId: current.versionId,
    entryKey,
    target: target
      ? { userId: target.userId, username: target.username }
      : { userId, username: null },
  });

  // ---- BACKUP ----
  let backupId: string;
  try {
    const backup = await prisma.backup.create({
      data: {
        gameId: game.id,
        robloxUserId: targetUserId,
        dataStoreName: config.dataStoreName,
        key: entryKey,
        valueJson: current.value as Prisma.InputJsonValue,
        preRestoreVersionId: current.versionId,
        createdById: auth.user.id,
      },
    });
    backupId = backup.id;
  } catch {
    await audit("restore.failed", {
      step: "BACKUP",
      reason: "Backup row could not be written; restore aborted before any write.",
    });
    throw new HttpError(
      500,
      "Could not store a backup of the current data, so the restore was aborted. Nothing was written.",
      "BACKUP_FAILED"
    );
  }
  await audit("restore.backup_created", {
    backupId,
    preRestoreVersionId: current.versionId,
  });

  // Operation row exists from here on; a replay of this idempotencyKey
  // returns this row instead of re-running the pipeline.
  let operation: RestoreOperation;
  try {
    operation = await prisma.restoreOperation.create({
      data: {
        gameId: game.id,
        robloxUserId: targetUserId,
        fromVersionId: source.fromVersionId,
        backupId,
        idempotencyKey: input.idempotencyKey,
        status: "PENDING",
        actorId: auth.user.id,
        detailsJson: {
          sourceType: source.type,
          sourceId: source.id,
          ...(source.originalOperationId
            ? { undoOfOperationId: source.originalOperationId }
            : {}),
        },
      },
    });
  } catch (error) {
    const replay = await prisma.restoreOperation.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (
      replay &&
      replay.gameId === game.id &&
      String(replay.robloxUserId) === userId
    ) {
      return summarize(replay, true);
    }
    throw error;
  }

  const failOperation = async (step: string, reason: string) => {
    const updated = await prisma.restoreOperation.update({
      where: { id: operation.id },
      data: {
        status: "FAILED",
        detailsJson: {
          ...(operation.detailsJson as Record<string, unknown>),
          failureStep: step,
          failureReason: reason,
        },
      },
    });
    await audit("restore.failed", {
      operationId: operation.id,
      step,
      reason,
      backupId,
      fromVersionId: source.fromVersionId,
    });
    return summarize(updated, false);
  };

  // ---- CONFIRM ----
  const payload = verifyConfirmationToken<{
    g: string;
    u: string;
    st: string;
    sid: string;
    cv: string | null;
    f: string | null;
  }>(input.confirmToken);
  if (
    !payload ||
    payload.g !== game.id ||
    payload.u !== userId ||
    payload.st !== source.type ||
    payload.sid !== source.id ||
    (payload.f ?? null) !== fieldsToken(fields)
  ) {
    return failOperation(
      "CONFIRM",
      "Confirmation token is missing, expired, or does not match this restore. Re-open the diff screen and confirm again."
    );
  }
  if ((payload.cv ?? null) !== (current.versionId ?? null)) {
    return failOperation(
      "CONFIRM",
      "The player's data changed after the diff was shown, so that confirmation no longer applies. Re-open the diff screen and confirm against the current data."
    );
  }
  if (!hasRecentAuth(auth.session.lastAuthenticatedAt)) {
    return failOperation(
      "CONFIRM",
      "Password re-authentication expired. Re-enter your password and start again."
    );
  }
  await audit("restore.confirmed", {
    operationId: operation.id,
    sourceType: source.type,
    sourceId: source.id,
    ...(fields ? { fields } : {}),
  });

  // ---- FINAL RE-CHECK (immediately before the write) ----
  // Closes the window between CHECK and WRITE: if the player came back
  // online (or anything else wrote) in the meantime, the entry gains a live
  // session lock and/or its version changes — abort instead of overwriting
  // live data. Open Cloud has no atomic compare-and-swap, so this shrinks
  // the race to a single round trip; VERIFY still catches a session that
  // appears in the final instant after the write.
  let guard: EntryRecord;
  try {
    guard = await client.getEntry(config.dataStoreName, entryKey, {
      scope: config.scope,
    });
  } catch {
    return failOperation(
      "RECHECK",
      "Could not re-verify the entry immediately before writing, so the restore was blocked. Nothing was written."
    );
  }
  const guardLock = detectSessionLock(guard.value, config.libraryType);
  if (guardLock.status !== "INACTIVE") {
    return failOperation(
      "RECHECK",
      guardLock.status === "ACTIVE"
        ? "The player came online just before the write. Restore was blocked to protect their live save — try again once they leave."
        : SESSION_UNKNOWN_MESSAGE
    );
  }
  if ((guard.versionId ?? null) !== (current.versionId ?? null)) {
    return failOperation(
      "RECHECK",
      "The player's data changed a moment ago (they may have just come online). Restore was blocked. Try again once they are offline."
    );
  }

  // ---- WRITE ----
  let writePayload: unknown;
  try {
    writePayload = buildRestorePayload(
      current.value,
      source.value,
      config.libraryType,
      fields
    );
  } catch (error) {
    return failOperation(
      "WRITE",
      error instanceof HttpError ? error.message : "Could not build restore payload"
    );
  }
  let written: EntryRecord;
  try {
    written = await client.updateEntry(
      config.dataStoreName,
      entryKey,
      writePayload,
      {
        idempotencyKey: input.idempotencyKey,
        scope: config.scope,
        users: current.users,
        attributes: current.attributes,
      }
    );
  } catch (error) {
    return failOperation(
      "WRITE",
      error instanceof RobloxApiError
        ? `Roblox rejected the write (${error.status} ${error.code}).`
        : "The write to Roblox failed."
    );
  }
  await audit("restore.written", {
    operationId: operation.id,
    backupId,
    fromVersionId: source.fromVersionId,
    toVersionId: written.versionId,
  });

  // ---- VERIFY ----
  let refetched: EntryRecord;
  try {
    refetched = await client.getEntry(config.dataStoreName, entryKey, {
      scope: config.scope,
    });
  } catch {
    return failOperation(
      "VERIFY",
      "The write completed but the verification fetch failed. Inspect the entry manually before retrying."
    );
  }

  const intended =
    config.libraryType === "PLAIN"
      ? writePayload
      : (writePayload as Record<string, unknown>).Data;
  const actual =
    config.libraryType === "PLAIN"
      ? refetched.value
      : (refetched.value as Record<string, unknown> | null)?.Data;
  const mismatches = diffJson(intended, actual);
  if (mismatches.length > 0) {
    return failOperation(
      "VERIFY",
      `Re-fetched data does not match the intended restore (${mismatches.length} differing paths, e.g. ${mismatches
        .slice(0, MISMATCH_PATH_LIMIT)
        .map((entry) => entry.path)
        .join(", ")}).`
    );
  }

  const postLock = detectSessionLock(refetched.value, config.libraryType);
  const warning =
    postLock.status === "ACTIVE" ? SESSION_BECAME_ACTIVE_WARNING : null;

  const verified = await prisma.restoreOperation.update({
    where: { id: operation.id },
    data: {
      status: "VERIFIED",
      detailsJson: {
        ...(operation.detailsJson as Record<string, unknown>),
        toVersionId: written.versionId,
        ...(warning ? { warning } : {}),
      },
    },
  });
  await audit("restore.verified", {
    operationId: operation.id,
    backupId,
    fromVersionId: source.fromVersionId,
    toVersionId: written.versionId,
    ...(warning ? { warning } : {}),
  });

  if (source.originalOperationId) {
    await prisma.restoreOperation.update({
      where: { id: source.originalOperationId },
      data: { status: "UNDONE" },
    });
    await audit("restore.undone", {
      originalOperationId: source.originalOperationId,
      undoOperationId: operation.id,
    });
  }

  return summarize(verified, false);
}

export async function listRestoreOperations(
  user: Requester,
  gameId: string,
  userId: string
): Promise<
  Array<{
    id: string;
    status: string;
    createdAt: Date;
    fromVersionId: string;
    backupId: string;
    warning: string | null;
    failureReason: string | null;
    undoOfOperationId: string | null;
  }>
> {
  if (!/^\d+$/.test(userId)) {
    throw new HttpError(400, "UserId must be numeric");
  }
  const game = await getAccessibleGame(user, gameId);
  const operations = await prisma.restoreOperation.findMany({
    where: { gameId: game.id, robloxUserId: BigInt(userId) },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return operations.map((operation) => {
    const details = (operation.detailsJson ?? {}) as Record<string, unknown>;
    return {
      id: operation.id,
      status: operation.status,
      createdAt: operation.createdAt,
      fromVersionId: operation.fromVersionId,
      backupId: operation.backupId,
      warning: typeof details.warning === "string" ? details.warning : null,
      failureReason:
        typeof details.failureReason === "string"
          ? details.failureReason
          : null,
      undoOfOperationId:
        typeof details.undoOfOperationId === "string"
          ? details.undoOfOperationId
          : null,
    };
  });
}

/** Player data as it was BEFORE a restore (from the backup taken at the time). */
export async function getRestoreDetail(
  user: Requester,
  gameId: string,
  userId: string,
  operationId: string
): Promise<{
  operationId: string;
  status: string;
  createdAt: Date;
  fields: string[] | null;
  sourceType: string | null;
  beforeData: unknown;
  libraryType: LibraryType;
}> {
  if (!/^\d+$/.test(userId)) {
    throw new HttpError(400, "UserId must be numeric");
  }
  const game = await getAccessibleGame(user, gameId);
  const config = requireConfig(game);
  const operation = await prisma.restoreOperation.findUnique({
    where: { id: operationId },
  });
  if (
    !operation ||
    operation.gameId !== game.id ||
    String(operation.robloxUserId) !== userId
  ) {
    throw new HttpError(404, "Restore operation not found");
  }
  const backup = await prisma.backup.findUnique({
    where: { id: operation.backupId },
  });
  if (!backup || backup.gameId !== game.id) {
    throw new HttpError(404, "Backup for that restore was not found");
  }
  const value = backup.valueJson;
  const beforeData =
    config.libraryType !== "PLAIN" &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "Data" in value
      ? (value as Record<string, unknown>).Data
      : value;
  const details = (operation.detailsJson ?? {}) as Record<string, unknown>;

  await recordAuditEvent({
    actorId: user.id,
    gameId: game.id,
    action: "restore.detail_viewed",
    targetUserId: BigInt(userId),
    details: { operationId, backupId: backup.id },
  });

  return {
    operationId: operation.id,
    status: operation.status,
    createdAt: operation.createdAt,
    fields: Array.isArray(details.fields)
      ? (details.fields as string[])
      : null,
    sourceType:
      typeof details.sourceType === "string" ? details.sourceType : null,
    beforeData,
    libraryType: config.libraryType,
  };
}
