import type { Game, GameConfig, LibraryType } from "@prisma/client";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { RobloxApiError } from "@/lib/roblox/errors";
import { createClientForGame } from "@/lib/roblox/factory";
import {
  detectSessionLock,
  type SessionLockResult,
} from "@/lib/roblox/sessionLock";
import type { EntryVersionSummary, ResolvedUser } from "@/lib/roblox/types";
import { HttpError } from "@/lib/security/errors";
import {
  diffJson,
  partitionDiffByField,
  type DiffEntry,
} from "@/lib/services/diff";
import { buildEntryKey } from "@/lib/services/entry-key";
import {
  detectEnvelope,
  emptyEnvelope,
  type EnvelopeInfo,
} from "@/lib/services/envelope";
import { mapRobloxError } from "@/lib/services/games";

const VERSION_WINDOW_DAYS = 30;
const VERSIONS_PAGE_SIZE = 50;

/** Both roles may use this service; access is scoped to the workspace. */
type Requester = { id: string; workspaceOwnerId: string | null };

export type GameWithConfig = Game & { config: GameConfig | null };

export type PlayerEntryView = {
  found: boolean;
  deleted: boolean;
  entryKey: string;
  dataStoreName: string;
  libraryType: LibraryType;
  value: unknown;
  versionId: string | null;
  versionCreateTime: string | null;
  envelope: EnvelopeInfo;
  /** Present on current-entry views; UNKNOWN means not safe to restore. */
  sessionLock?: SessionLockResult;
  message?: string;
};

/** Diff of a selected old version (before) against the current entry (after). */
export type VersionDiffView = {
  available: boolean;
  dataField: string | null;
  dataDiff: DiffEntry[];
  envelopeDiff: DiffEntry[];
  note?: string;
};

function workspaceOwnerIdOf(user: Requester): string {
  return user.workspaceOwnerId ?? user.id;
}

export async function getAccessibleGame(
  user: Requester,
  gameId: string
): Promise<GameWithConfig> {
  const game = await prisma.game.findUnique({
    where: { id: gameId },
    include: { config: true },
  });
  if (!game || game.ownerId !== workspaceOwnerIdOf(user)) {
    throw new HttpError(404, "Game not found");
  }
  return game;
}

export function requireConfig(game: GameWithConfig): GameConfig {
  if (!game.config) {
    throw new HttpError(
      409,
      "This game has no data store configuration yet. A workspace owner must finish the connect wizard first.",
      "GAME_NOT_CONFIGURED"
    );
  }
  return game.config;
}

function requireNumericUserId(userId: string): void {
  if (!/^\d+$/.test(userId)) {
    throw new HttpError(400, "UserId must be numeric");
  }
}

export async function listAccessibleGames(
  user: Requester
): Promise<
  Array<{ id: string; name: string; universeId: string; hasConfig: boolean }>
> {
  const games = await prisma.game.findMany({
    where: { ownerId: workspaceOwnerIdOf(user) },
    include: { config: true },
    orderBy: { createdAt: "desc" },
  });
  return games.map((game) => ({
    id: game.id,
    name: game.name,
    universeId: String(game.universeId),
    hasConfig: game.config !== null,
  }));
}

export async function resolvePlayer(
  user: Requester,
  gameId: string,
  username: string
): Promise<ResolvedUser> {
  const game = await getAccessibleGame(user, gameId);
  const trimmed = username.trim();
  if (!trimmed || trimmed.length > 50) {
    throw new HttpError(400, "Username is required (max 50 characters)");
  }
  const client = createClientForGame(game);
  let resolved: ResolvedUser | null;
  try {
    resolved = await client.resolveUsername(trimmed);
  } catch (error) {
    mapRobloxError(error);
  }
  if (!resolved) {
    throw new HttpError(
      404,
      `No Roblox account found with the username "${trimmed}".`,
      "USER_NOT_FOUND"
    );
  }
  await recordAuditEvent({
    actorId: user.id,
    gameId: game.id,
    action: "player.lookup",
    targetUserId: BigInt(resolved.userId),
    details: { username: trimmed, resolvedUserId: resolved.userId },
  });
  return resolved;
}

export async function getPlayerEntry(
  user: Requester,
  gameId: string,
  userId: string
): Promise<PlayerEntryView> {
  requireNumericUserId(userId);
  const game = await getAccessibleGame(user, gameId);
  const config = requireConfig(game);
  const entryKey = buildEntryKey(config.keyTemplate, userId);
  const client = createClientForGame(game);

  let entry = null;
  try {
    entry = await client.getEntry(config.dataStoreName, entryKey, {
      scope: config.scope,
    });
  } catch (error) {
    if (!(error instanceof RobloxApiError) || error.status !== 404) {
      mapRobloxError(error);
    }
  }

  await recordAuditEvent({
    actorId: user.id,
    gameId: game.id,
    action: "player.viewed",
    targetUserId: BigInt(userId),
    details: {
      entryKey,
      dataStoreName: config.dataStoreName,
      found: entry !== null,
    },
  });

  if (entry === null) {
    return {
      found: false,
      deleted: false,
      entryKey,
      dataStoreName: config.dataStoreName,
      libraryType: config.libraryType,
      value: null,
      versionId: null,
      versionCreateTime: null,
      envelope: emptyEnvelope(),
      message: `No save data found for this player (key "${entryKey}").`,
    };
  }

  return {
    found: true,
    deleted: entry.state === "DELETED",
    entryKey,
    dataStoreName: config.dataStoreName,
    libraryType: config.libraryType,
    value: entry.value,
    versionId: entry.versionId,
    versionCreateTime: entry.versionCreateTime,
    envelope: detectEnvelope(entry.value, config.libraryType),
    sessionLock: detectSessionLock(entry.value, config.libraryType),
  };
}

export async function listPlayerVersions(
  user: Requester,
  gameId: string,
  userId: string,
  pageToken?: string
): Promise<{
  versions: EntryVersionSummary[];
  nextPageToken: string | null;
  entryKey: string;
}> {
  requireNumericUserId(userId);
  const game = await getAccessibleGame(user, gameId);
  const config = requireConfig(game);
  const entryKey = buildEntryKey(config.keyTemplate, userId);
  const client = createClientForGame(game);
  // The live API rejects every tested time-filter format on :listRevisions
  // (see lib/roblox/client.ts), so the 30-day window is applied app-side.
  const cutoff = new Date(
    Date.now() - VERSION_WINDOW_DAYS * 24 * 60 * 60 * 1000
  );

  try {
    const result = await client.listEntryVersions(
      config.dataStoreName,
      entryKey,
      {
        pageToken,
        scope: config.scope,
        maxPageSize: VERSIONS_PAGE_SIZE,
      }
    );
    // Sorted newest-first within the page; cross-page ordering depends on
    // the API's own ordering (see VERIFY.md).
    const versions = result.versions
      .filter(
        (version) =>
          version.createTime === null || new Date(version.createTime) >= cutoff
      )
      .sort((a, b) => (b.createTime ?? "").localeCompare(a.createTime ?? ""));
    return { versions, nextPageToken: result.nextPageToken, entryKey };
  } catch (error) {
    if (error instanceof RobloxApiError && error.status === 404) {
      return { versions: [], nextPageToken: null, entryKey };
    }
    mapRobloxError(error);
  }
}

export function buildVersionDiff(
  versionValue: unknown,
  currentValue: unknown,
  libraryType: LibraryType
): VersionDiffView {
  const entries = diffJson(versionValue, currentValue);
  const currentEnvelope = detectEnvelope(currentValue, libraryType);
  const versionEnvelope = detectEnvelope(versionValue, libraryType);
  const dataField = currentEnvelope.detected
    ? currentEnvelope.dataField
    : versionEnvelope.detected
      ? versionEnvelope.dataField
      : null;
  if (dataField === null) {
    return {
      available: true,
      dataField: null,
      dataDiff: entries,
      envelopeDiff: [],
    };
  }
  const { inField, outside } = partitionDiffByField(entries, dataField);
  return {
    available: true,
    dataField,
    dataDiff: inField,
    envelopeDiff: outside,
  };
}

export async function getPlayerEntryVersion(
  user: Requester,
  gameId: string,
  userId: string,
  versionId: string,
  options: { withDiff?: boolean } = {}
): Promise<PlayerEntryView & { diff?: VersionDiffView }> {
  requireNumericUserId(userId);
  if (!versionId || versionId.length > 200) {
    throw new HttpError(400, "Version id is required");
  }
  const game = await getAccessibleGame(user, gameId);
  const config = requireConfig(game);
  const entryKey = buildEntryKey(config.keyTemplate, userId);
  const client = createClientForGame(game);

  let entry;
  try {
    entry = await client.getEntryVersion(
      config.dataStoreName,
      entryKey,
      versionId,
      { scope: config.scope }
    );
  } catch (error) {
    if (error instanceof RobloxApiError && error.status === 404) {
      throw new HttpError(
        404,
        "That version no longer exists. Versions expire about 30 days after being superseded.",
        "VERSION_NOT_FOUND"
      );
    }
    mapRobloxError(error);
  }

  let diff: VersionDiffView | undefined;
  if (options.withDiff) {
    let current = null;
    try {
      current = await client.getEntry(config.dataStoreName, entryKey, {
        scope: config.scope,
      });
    } catch (error) {
      if (!(error instanceof RobloxApiError) || error.status !== 404) {
        mapRobloxError(error);
      }
    }
    diff =
      current === null
        ? {
            available: false,
            dataField: null,
            dataDiff: [],
            envelopeDiff: [],
            note: "There is no current entry to compare against.",
          }
        : buildVersionDiff(entry.value, current.value, config.libraryType);
  }

  await recordAuditEvent({
    actorId: user.id,
    gameId: game.id,
    action: "player.version_viewed",
    targetUserId: BigInt(userId),
    details: { entryKey, versionId },
  });

  return {
    found: true,
    deleted: entry.state === "DELETED",
    entryKey,
    dataStoreName: config.dataStoreName,
    libraryType: config.libraryType,
    value: entry.value,
    versionId: entry.versionId ?? versionId,
    versionCreateTime: entry.versionCreateTime,
    envelope: detectEnvelope(entry.value, config.libraryType),
    ...(diff !== undefined ? { diff } : {}),
  };
}
