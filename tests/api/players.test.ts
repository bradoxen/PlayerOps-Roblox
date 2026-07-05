import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { randomBytes } from "node:crypto";
import { RobloxApiError } from "@/lib/roblox/errors";

const dbMock = vi.hoisted(() => ({
  prisma: {
    session: { findUnique: vi.fn(), delete: vi.fn() },
    game: { findUnique: vi.fn(), findMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

const factoryMock = vi.hoisted(() => ({
  createClientForGame: vi.fn(),
}));

vi.mock("@/lib/db", () => dbMock);
vi.mock("@/lib/roblox/factory", () => factoryMock);

import { POST as resolveRoute } from "@/app/api/games/[gameId]/players/resolve/route";
import { GET as entryRoute } from "@/app/api/games/[gameId]/players/[userId]/entry/route";
import { GET as versionsRoute } from "@/app/api/games/[gameId]/players/[userId]/versions/route";
import { GET as versionRoute } from "@/app/api/games/[gameId]/players/[userId]/versions/[versionId]/route";
import {
  createSessionCookieValue,
  SESSION_COOKIE_NAME,
} from "@/lib/security/session";

const GAME_ID = "game_1";
const OWNER_ID = "user_1";

function sessionRow(options: {
  userId: string;
  role: "OWNER" | "SUPPORT";
  workspaceOwnerId: string | null;
}) {
  const now = Date.now();
  return {
    id: "sess_1",
    tokenHash: "hash",
    userId: options.userId,
    expiresAt: new Date(now + 60_000),
    lastAuthenticatedAt: new Date(now),
    createdAt: new Date(now),
    user: {
      id: options.userId,
      email: "someone@example.com",
      passwordHash: "irrelevant",
      role: options.role,
      workspaceOwnerId: options.workspaceOwnerId,
      createdAt: new Date(now),
    },
  };
}

const SUPPORT_SESSION = sessionRow({
  userId: "user_2",
  role: "SUPPORT",
  workspaceOwnerId: OWNER_ID,
});

const FOREIGN_SUPPORT_SESSION = sessionRow({
  userId: "user_9",
  role: "SUPPORT",
  workspaceOwnerId: "other_owner",
});

function gameRowWithConfig(config: Record<string, unknown> | null = undefined as never) {
  return {
    id: GAME_ID,
    name: "My Game",
    universeId: 987654321n,
    encryptedApiKey: "encrypted-blob",
    keyLastFour: "yz9",
    ownerId: OWNER_ID,
    createdAt: new Date(),
    config:
      config === null
        ? null
        : {
            id: "cfg_1",
            gameId: GAME_ID,
            dataStoreName: "PlayerData",
            scope: "global",
            keyTemplate: "Player_{userId}",
            libraryType: "PROFILESTORE",
            ...config,
          },
  };
}

function authedRequest(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Request {
  return new Request(`http://localhost${path}`, {
    method: options.method ?? "GET",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${createSessionCookieValue("token")}`,
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

function stubClient(overrides: Partial<Record<string, Mock>> = {}) {
  const client = {
    resolveUsername: vi.fn(),
    getEntry: vi.fn(),
    getEntryVersion: vi.fn(),
    listEntryVersions: vi.fn(),
    ...overrides,
  };
  factoryMock.createClientForGame.mockReturnValue(client);
  return client;
}

function entryRecord(overrides: Record<string, unknown> = {}) {
  return {
    key: "Player_261",
    value: {
      Data: { coins: 350 },
      MetaData: { SessionLoadCount: 3 },
      GlobalUpdates: [0, []],
    },
    versionId: "rev-9",
    versionCreateTime: "2026-07-03T10:00:00Z",
    createTime: "2026-07-01T00:00:00Z",
    state: "ACTIVE",
    etag: "e",
    users: [],
    attributes: null,
    ...overrides,
  };
}

beforeAll(() => {
  process.env.SESSION_SECRET = randomBytes(32).toString("base64");
  process.env.MASTER_KEY = randomBytes(32).toString("base64");
});

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.prisma.auditLog.create.mockResolvedValue({});
});

describe("player entry viewing", () => {
  it("lets SUPPORT view a player and writes a player.viewed audit row", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.getEntry.mockResolvedValue(entryRecord());

    const response = await entryRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/entry`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entry.found).toBe(true);
    expect(body.entry.entryKey).toBe("Player_261");
    expect(body.entry.envelope.detected).toBe(true);
    expect(body.entry.envelope.dataField).toBe("Data");

    expect(dbMock.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("player.viewed");
    expect(auditData.actorId).toBe("user_2");
    expect(auditData.targetUserId).toBe(261n);
    expect(auditData.gameId).toBe(GAME_ID);
  });

  it("returns a friendly empty state when the player has no save, still audited", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.getEntry.mockRejectedValue(
      new RobloxApiError({
        status: 404,
        code: "NOT_FOUND",
        message: "not found",
        retryable: false,
      })
    );

    const response = await entryRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/entry`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entry.found).toBe(false);
    expect(body.entry.message).toContain("No save data");

    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("player.viewed");
    expect(auditData.detailsJson.found).toBe(false);
  });

  it("returns 409 GAME_NOT_CONFIGURED without calling Roblox", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig(null));
    stubClient();

    const response = await entryRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/entry`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("GAME_NOT_CONFIGURED");
    expect(factoryMock.createClientForGame).not.toHaveBeenCalled();
    expect(dbMock.prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("reports an ACTIVE session lock on the current entry", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.getEntry.mockResolvedValue(
      entryRecord({
        value: {
          Data: { coins: 350 },
          MetaData: {
            SessionLoadCount: 3,
            ActiveSession: [123456789, "job-guid", "session-guid"],
            LastUpdate: Math.floor(Date.now() / 1000) - 30,
          },
          GlobalUpdates: [0, []],
        },
      })
    );

    const response = await entryRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/entry`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    const body = await response.json();
    expect(body.entry.sessionLock.status).toBe("ACTIVE");
    expect(body.entry.sessionLock.details.placeId).toBe(123456789);
  });

  it("reports UNKNOWN session lock for PLAIN library types", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(
      gameRowWithConfig({ libraryType: "PLAIN", keyTemplate: "{userId}" })
    );
    const client = stubClient();
    client.getEntry.mockResolvedValue(
      entryRecord({ value: { coins: 5 }, key: "261" })
    );

    const response = await entryRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/entry`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    const body = await response.json();
    expect(body.entry.sessionLock.status).toBe("UNKNOWN");
  });

  it("hides games from other workspaces (404, no audit)", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(FOREIGN_SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    stubClient();

    const response = await entryRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/entry`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    expect(response.status).toBe(404);
    expect(factoryMock.createClientForGame).not.toHaveBeenCalled();
    expect(dbMock.prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("username resolution", () => {
  it("resolves and writes a player.lookup audit row with the resolved id", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.resolveUsername.mockResolvedValue({
      userId: "156",
      username: "builderman",
      displayName: "builderman",
    });

    const response = await resolveRoute(
      authedRequest(`/api/games/${GAME_ID}/players/resolve`, {
        method: "POST",
        body: { username: "builderman" },
      }),
      { params: Promise.resolve({ gameId: GAME_ID }) }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.resolved.userId).toBe("156");

    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("player.lookup");
    expect(auditData.targetUserId).toBe(156n);
    expect(auditData.detailsJson.username).toBe("builderman");
  });

  it("returns 404 USER_NOT_FOUND for unknown usernames without auditing", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.resolveUsername.mockResolvedValue(null);

    const response = await resolveRoute(
      authedRequest(`/api/games/${GAME_ID}/players/resolve`, {
        method: "POST",
        body: { username: "no_such_user" },
      }),
      { params: Promise.resolve({ gameId: GAME_ID }) }
    );

    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.code).toBe("USER_NOT_FOUND");
    expect(dbMock.prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("version timeline", () => {
  it("lists versions newest first, windows to 30 days app-side, returns the cursor", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const daysAgo = (days: number) =>
      new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const client = stubClient();
    client.listEntryVersions.mockResolvedValue({
      versions: [
        { versionId: "rev-1", createTime: daysAgo(3), state: "ACTIVE" },
        { versionId: "rev-old", createTime: daysAgo(45), state: "ACTIVE" },
        { versionId: "rev-3", createTime: daysAgo(1), state: "ACTIVE" },
        { versionId: "rev-2", createTime: daysAgo(2), state: "ACTIVE" },
      ],
      nextPageToken: "page-2",
    });

    const response = await versionsRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/versions`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(
      body.versions.map((version: { versionId: string }) => version.versionId)
    ).toEqual(["rev-3", "rev-2", "rev-1"]);
    expect(body.nextPageToken).toBe("page-2");

    // No server-side time filter (live API rejects them all); the
    // 45-day-old version above was dropped by app-side windowing.
    const callOptions = client.listEntryVersions.mock.calls[0][2];
    expect(callOptions.minTime).toBeUndefined();
    expect(dbMock.prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("returns an empty timeline when the entry has no versions", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.listEntryVersions.mockRejectedValue(
      new RobloxApiError({
        status: 404,
        code: "NOT_FOUND",
        message: "no entry",
        retryable: false,
      })
    );

    const response = await versionsRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/versions`),
      { params: Promise.resolve({ gameId: GAME_ID, userId: "261" }) }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.versions).toEqual([]);
    expect(body.nextPageToken).toBeNull();
  });

  it("viewing a version writes a player.version_viewed audit row", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.getEntryVersion.mockResolvedValue(
      entryRecord({ versionId: "rev-1", value: { Data: { coins: 200 }, MetaData: {} } })
    );

    const response = await versionRoute(
      authedRequest(`/api/games/${GAME_ID}/players/261/versions/rev-1`),
      {
        params: Promise.resolve({
          gameId: GAME_ID,
          userId: "261",
          versionId: "rev-1",
        }),
      }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entry.versionId).toBe("rev-1");
    expect(body.entry.envelope.detected).toBe(true);

    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("player.version_viewed");
    expect(auditData.targetUserId).toBe(261n);
    expect(auditData.detailsJson.versionId).toBe("rev-1");
  });

  it("withDiff=1 returns a partitioned diff of selected version vs current", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.getEntryVersion.mockResolvedValue(
      entryRecord({
        versionId: "rev-1",
        value: {
          Data: { coins: 5000, inventory: ["sword"] },
          MetaData: { SessionLoadCount: 2 },
        },
      })
    );
    client.getEntry.mockResolvedValue(
      entryRecord({
        value: {
          Data: { coins: 0, inventory: [] },
          MetaData: { SessionLoadCount: 3 },
        },
      })
    );

    const response = await versionRoute(
      authedRequest(
        `/api/games/${GAME_ID}/players/261/versions/rev-1?withDiff=1`
      ),
      {
        params: Promise.resolve({
          gameId: GAME_ID,
          userId: "261",
          versionId: "rev-1",
        }),
      }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entry.diff.available).toBe(true);
    expect(body.entry.diff.dataField).toBe("Data");
    expect(body.entry.diff.dataDiff).toEqual([
      { path: "Data.coins", kind: "changed", before: 5000, after: 0 },
      { path: "Data.inventory[0]", kind: "removed", before: "sword" },
    ]);
    expect(body.entry.diff.envelopeDiff).toEqual([
      {
        path: "MetaData.SessionLoadCount",
        kind: "changed",
        before: 2,
        after: 3,
      },
    ]);
    expect(client.getEntry).toHaveBeenCalledTimes(1);
  });

  it("withDiff=1 marks the diff unavailable when there is no current entry", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(SUPPORT_SESSION);
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRowWithConfig());
    const client = stubClient();
    client.getEntryVersion.mockResolvedValue(entryRecord({ versionId: "rev-1" }));
    client.getEntry.mockRejectedValue(
      new RobloxApiError({
        status: 404,
        code: "NOT_FOUND",
        message: "gone",
        retryable: false,
      })
    );

    const response = await versionRoute(
      authedRequest(
        `/api/games/${GAME_ID}/players/261/versions/rev-1?withDiff=1`
      ),
      {
        params: Promise.resolve({
          gameId: GAME_ID,
          userId: "261",
          versionId: "rev-1",
        }),
      }
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entry.diff.available).toBe(false);
    expect(body.entry.diff.note).toBeTruthy();
  });
});
