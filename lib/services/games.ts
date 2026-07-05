import type { Game, GameConfig, LibraryType } from "@prisma/client";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { createClientForGame } from "@/lib/roblox/factory";
import { RobloxApiError } from "@/lib/roblox/errors";
import { encryptSecret } from "@/lib/security/crypto";
import { HttpError } from "@/lib/security/errors";
import {
  buildEntryKey,
  USER_ID_PLACEHOLDER,
  validateTemplate,
} from "@/lib/services/entry-key";

const LIBRARY_TYPES: LibraryType[] = ["PROFILESTORE", "PROFILESERVICE", "PLAIN"];
const KEY_SEARCH_MAX_PAGES = 3;
const KEY_SEARCH_MAX_MATCHES = 20;

export type GameView = {
  id: string;
  name: string;
  universeId: string;
  keyLastFour: string;
  hasConfig: boolean;
};

export type ConfigView = {
  gameId: string;
  dataStoreName: string;
  scope: string;
  keyTemplate: string;
  libraryType: LibraryType;
};

function toGameView(game: Game, hasConfig: boolean): GameView {
  return {
    id: game.id,
    name: game.name,
    universeId: String(game.universeId),
    keyLastFour: game.keyLastFour,
    hasConfig,
  };
}

function toConfigView(config: GameConfig): ConfigView {
  return {
    gameId: config.gameId,
    dataStoreName: config.dataStoreName,
    scope: config.scope,
    keyTemplate: config.keyTemplate,
    libraryType: config.libraryType,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

/**
 * Maps Roblox client failures to user-facing errors. Messages are static
 * strings so key material can never leak through them.
 */
export function mapRobloxError(error: unknown): never {
  if (error instanceof RobloxApiError) {
    if (error.status === 401) {
      throw new HttpError(
        400,
        "Roblox rejected the API key. The key is invalid, expired, or revoked.",
        "ROBLOX_KEY_INVALID"
      );
    }
    if (error.status === 403) {
      throw new HttpError(
        400,
        "Roblox refused access. The key is missing DataStore read/list permission for this universe, or this server's IP is not on the key's allowlist.",
        "ROBLOX_KEY_FORBIDDEN"
      );
    }
    if (error.status === 404) {
      throw new HttpError(404, "Roblox reports no such resource.", "ROBLOX_NOT_FOUND");
    }
    if (error.status === 429) {
      throw new HttpError(
        429,
        "Roblox rate limit reached. Try again in a moment.",
        "ROBLOX_RATE_LIMITED"
      );
    }
    throw new HttpError(502, `Roblox API error (${error.code}).`, "ROBLOX_ERROR");
  }
  throw error;
}

async function getOwnedGame(ownerId: string, gameId: string): Promise<Game> {
  const game = await prisma.game.findUnique({ where: { id: gameId } });
  if (!game || game.ownerId !== ownerId) {
    throw new HttpError(404, "Game not found");
  }
  return game;
}

export async function connectGame(
  ownerId: string,
  input: { name: string; universeId: string; apiKey: string }
): Promise<GameView> {
  const name = input.name.trim();
  if (!name || name.length > 100) {
    throw new HttpError(400, "Game name is required (max 100 characters)");
  }
  if (!/^\d+$/.test(input.universeId)) {
    throw new HttpError(400, "Universe ID must be numeric");
  }
  if (!input.apiKey || input.apiKey.trim().length < 16) {
    throw new HttpError(400, "API key is missing or too short");
  }
  const apiKey = input.apiKey.trim();
  const universeId = BigInt(input.universeId);

  // Encrypt immediately; every Roblox call from here on decrypts inside
  // lib/roblox at call time.
  const encryptedApiKey = await encryptSecret(apiKey);
  const keyLastFour = apiKey.slice(-4);

  const client = createClientForGame({ universeId, encryptedApiKey });
  try {
    await client.listDataStores({ maxPageSize: 1 });
  } catch (error) {
    mapRobloxError(error);
  }

  try {
    const game = await prisma.game.create({
      data: { name, universeId, encryptedApiKey, keyLastFour, ownerId },
    });
    await recordAuditEvent({
      actorId: ownerId,
      gameId: game.id,
      action: "game.connected",
      details: { name, universeId: input.universeId, keyLastFour },
    });
    return toGameView(game, false);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HttpError(409, "This universe is already connected");
    }
    throw error;
  }
}

export async function listGames(ownerId: string): Promise<GameView[]> {
  const games = await prisma.game.findMany({
    where: { ownerId },
    include: { config: true },
    orderBy: { createdAt: "desc" },
  });
  return games.map((game) => toGameView(game, game.config !== null));
}

export async function listGameDataStores(
  ownerId: string,
  gameId: string,
  pageToken?: string
): Promise<{ dataStores: { name: string }[]; nextPageToken: string | null }> {
  const game = await getOwnedGame(ownerId, gameId);
  const client = createClientForGame(game);
  try {
    return await client.listDataStores({ pageToken });
  } catch (error) {
    mapRobloxError(error);
  }
}

export async function saveConfigWithVerification(
  ownerId: string,
  gameId: string,
  input: {
    dataStoreName: string;
    scope?: string;
    keyTemplate: string;
    libraryType: string;
    testUserId: string;
  }
): Promise<{
  config: ConfigView;
  verification: {
    entryKey: string;
    value: unknown;
    versionId: string | null;
    versionCreateTime: string | null;
  };
}> {
  const game = await getOwnedGame(ownerId, gameId);
  const dataStoreName = input.dataStoreName?.trim();
  if (!dataStoreName) {
    throw new HttpError(400, "Data store name is required");
  }
  const scope = (input.scope ?? "global").trim() || "global";
  const keyTemplate = validateTemplate(input.keyTemplate);
  if (!LIBRARY_TYPES.includes(input.libraryType as LibraryType)) {
    throw new HttpError(400, "Library type must be PROFILESTORE, PROFILESERVICE, or PLAIN");
  }
  if (!/^\d+$/.test(input.testUserId)) {
    throw new HttpError(400, "Test UserId must be numeric");
  }

  const entryKey = buildEntryKey(keyTemplate, input.testUserId);
  const client = createClientForGame(game);
  let entry;
  try {
    entry = await client.getEntry(dataStoreName, entryKey, { scope });
  } catch (error) {
    if (error instanceof RobloxApiError && error.status === 404) {
      throw new HttpError(
        404,
        `No entry found at key "${entryKey}" in data store "${dataStoreName}". Nothing was saved.`,
        "ENTRY_NOT_FOUND"
      );
    }
    mapRobloxError(error);
  }

  // Reached only after a successful verification fetch.
  const config = await prisma.gameConfig.upsert({
    where: { gameId: game.id },
    update: {
      dataStoreName,
      scope,
      keyTemplate,
      libraryType: input.libraryType as LibraryType,
    },
    create: {
      gameId: game.id,
      dataStoreName,
      scope,
      keyTemplate,
      libraryType: input.libraryType as LibraryType,
    },
  });
  await recordAuditEvent({
    actorId: ownerId,
    gameId: game.id,
    action: "config.updated",
    details: {
      dataStoreName,
      scope,
      keyTemplate,
      libraryType: input.libraryType,
      testUserId: input.testUserId,
      verifiedEntryKey: entryKey,
    },
  });
  return {
    config: toConfigView(config),
    verification: {
      entryKey,
      value: entry.value,
      versionId: entry.versionId,
      versionCreateTime: entry.versionCreateTime,
    },
  };
}

export async function searchKeysForUser(
  ownerId: string,
  gameId: string,
  input: { dataStoreName: string; scope?: string; testUserId: string }
): Promise<{ matches: { key: string; suggestedTemplate: string }[] }> {
  const game = await getOwnedGame(ownerId, gameId);
  const dataStoreName = input.dataStoreName?.trim();
  if (!dataStoreName) {
    throw new HttpError(400, "Data store name is required");
  }
  if (!/^\d+$/.test(input.testUserId)) {
    throw new HttpError(400, "Test UserId must be numeric");
  }
  const scope = (input.scope ?? "global").trim() || "global";
  const userId = input.testUserId;
  const client = createClientForGame(game);
  const found = new Set<string>();

  try {
    const prefixPage = await client.listEntries(dataStoreName, {
      prefix: userId,
      scope,
      maxPageSize: 100,
    });
    for (const entry of prefixPage.entries) {
      found.add(entry.key);
    }

    let pageToken: string | undefined;
    for (let page = 0; page < KEY_SEARCH_MAX_PAGES; page++) {
      const result = await client.listEntries(dataStoreName, {
        scope,
        pageToken,
        maxPageSize: 100,
      });
      for (const entry of result.entries) {
        if (entry.key.includes(userId)) {
          found.add(entry.key);
        }
      }
      if (!result.nextPageToken) {
        break;
      }
      pageToken = result.nextPageToken;
    }
  } catch (error) {
    mapRobloxError(error);
  }

  const matches = [...found]
    .slice(0, KEY_SEARCH_MAX_MATCHES)
    .map((key) => ({
      key,
      suggestedTemplate: key.split(userId).join(USER_ID_PLACEHOLDER),
    }));
  await recordAuditEvent({
    actorId: ownerId,
    gameId: game.id,
    action: "config.keys_searched",
    targetUserId: BigInt(userId),
    details: { dataStoreName, scope, matchCount: matches.length },
  });
  return { matches };
}
