import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Mock, MockInstance } from "vitest";
import { randomBytes } from "node:crypto";
import { RobloxApiError } from "@/lib/roblox/errors";

const dbMock = vi.hoisted(() => ({
  prisma: {
    session: { findUnique: vi.fn(), delete: vi.fn() },
    game: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    gameConfig: { upsert: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));

const factoryMock = vi.hoisted(() => ({
  createClientForGame: vi.fn(),
}));

vi.mock("@/lib/db", () => dbMock);
vi.mock("@/lib/roblox/factory", () => factoryMock);

import { GET as listGamesRoute, POST as connectRoute } from "@/app/api/games/route";
import { GET as datastoresRoute } from "@/app/api/games/[gameId]/datastores/route";
import { POST as configRoute } from "@/app/api/games/[gameId]/config/route";
import { POST as searchKeysRoute } from "@/app/api/games/[gameId]/config/search-keys/route";
import {
  createSessionCookieValue,
  SESSION_COOKIE_NAME,
} from "@/lib/security/session";

const PLAINTEXT_API_KEY =
  "RobloxOpenCloudSecretKeyAbCdEf0123456789AbCdEf0123456789xyz9";
const GAME_ID = "game_1";
const OWNER_ID = "user_1";

const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
let consoleSpies: MockInstance[];

function sessionRow(role: "OWNER" | "SUPPORT") {
  const now = Date.now();
  return {
    id: "sess_1",
    tokenHash: "hash",
    userId: OWNER_ID,
    expiresAt: new Date(now + 60_000),
    lastAuthenticatedAt: new Date(now),
    createdAt: new Date(now),
    user: {
      id: OWNER_ID,
      email: "owner@example.com",
      passwordHash: "irrelevant",
      role,
      workspaceOwnerId: null,
      createdAt: new Date(now),
    },
  };
}

function gameRow() {
  return {
    id: GAME_ID,
    name: "My Game",
    universeId: 987654321n,
    encryptedApiKey: "encrypted-blob",
    keyLastFour: "yz9",
    ownerId: OWNER_ID,
    createdAt: new Date(),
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

function ctx(gameId = GAME_ID) {
  return { params: Promise.resolve({ gameId }) };
}

function stubClient(overrides: Partial<Record<string, Mock>> = {}) {
  const client = {
    listDataStores: vi.fn(),
    listEntries: vi.fn(),
    getEntry: vi.fn(),
    ...overrides,
  };
  factoryMock.createClientForGame.mockReturnValue(client);
  return client;
}

function allMockCallsAsString(): string {
  const calls = [
    ...dbMock.prisma.game.create.mock.calls,
    ...dbMock.prisma.gameConfig.upsert.mock.calls,
    ...dbMock.prisma.auditLog.create.mock.calls,
    ...factoryMock.createClientForGame.mock.calls,
  ];
  return JSON.stringify(calls, (_key, value) =>
    typeof value === "bigint" ? String(value) : value
  );
}

beforeAll(() => {
  process.env.SESSION_SECRET = randomBytes(32).toString("base64");
  process.env.MASTER_KEY = randomBytes(32).toString("base64");
});

beforeEach(() => {
  vi.clearAllMocks();
  consoleSpies = consoleMethods.map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {})
  );
});

afterEach(() => {
  for (const spy of consoleSpies) {
    for (const call of spy.mock.calls) {
      expect(String(call.map(String).join(" "))).not.toContain(
        PLAINTEXT_API_KEY
      );
    }
  }
  vi.restoreAllMocks();
});

describe("RBAC on game routes", () => {
  it("returns 403 for SUPPORT on every game route", async () => {
    const attempts: Array<() => Promise<Response>> = [
      () =>
        connectRoute(
          authedRequest("/api/games", {
            method: "POST",
            body: {
              name: "G",
              universeId: "987654321",
              apiKey: PLAINTEXT_API_KEY,
            },
          })
        ),
      () => listGamesRoute(authedRequest("/api/games")),
      () =>
        datastoresRoute(
          authedRequest(`/api/games/${GAME_ID}/datastores`),
          ctx()
        ),
      () =>
        configRoute(
          authedRequest(`/api/games/${GAME_ID}/config`, {
            method: "POST",
            body: {
              dataStoreName: "PlayerData",
              keyTemplate: "{userId}",
              libraryType: "PROFILESTORE",
              testUserId: "261",
            },
          }),
          ctx()
        ),
      () =>
        searchKeysRoute(
          authedRequest(`/api/games/${GAME_ID}/config/search-keys`, {
            method: "POST",
            body: { dataStoreName: "PlayerData", testUserId: "261" },
          }),
          ctx()
        ),
    ];

    for (const attempt of attempts) {
      dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("SUPPORT"));
      const response = await attempt();
      expect(response.status).toBe(403);
    }
    expect(factoryMock.createClientForGame).not.toHaveBeenCalled();
    expect(dbMock.prisma.game.create).not.toHaveBeenCalled();
    expect(dbMock.prisma.gameConfig.upsert).not.toHaveBeenCalled();
    expect(dbMock.prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("connect game (step 1)", () => {
  beforeEach(() => {
    dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("OWNER"));
  });

  it("validates the key, stores it encrypted, audits, and never echoes it", async () => {
    const client = stubClient();
    client.listDataStores.mockResolvedValue({
      dataStores: [],
      nextPageToken: null,
    });
    dbMock.prisma.game.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...gameRow(),
        ...data,
      })
    );
    dbMock.prisma.auditLog.create.mockResolvedValue({});

    const response = await connectRoute(
      authedRequest("/api/games", {
        method: "POST",
        body: {
          name: "My Game",
          universeId: "987654321",
          apiKey: PLAINTEXT_API_KEY,
        },
      })
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.game.universeId).toBe("987654321");
    expect(body.game.keyLastFour).toBe(PLAINTEXT_API_KEY.slice(-4));
    expect(JSON.stringify(body)).not.toContain(PLAINTEXT_API_KEY);

    expect(client.listDataStores).toHaveBeenCalledTimes(1);
    const createData = dbMock.prisma.game.create.mock.calls[0][0].data;
    expect(createData.encryptedApiKey).toBeTruthy();
    expect(createData.encryptedApiKey).not.toContain(PLAINTEXT_API_KEY);

    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("game.connected");
    expect(JSON.stringify(auditData)).not.toContain(PLAINTEXT_API_KEY);

    expect(allMockCallsAsString()).not.toContain(PLAINTEXT_API_KEY);
  });

  it("maps 401 from Roblox to a bad-key error and stores nothing", async () => {
    const client = stubClient();
    client.listDataStores.mockRejectedValue(
      new RobloxApiError({
        status: 401,
        code: "UNAUTHENTICATED",
        message: "API key not valid",
        retryable: false,
      })
    );

    const response = await connectRoute(
      authedRequest("/api/games", {
        method: "POST",
        body: {
          name: "My Game",
          universeId: "987654321",
          apiKey: PLAINTEXT_API_KEY,
        },
      })
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("ROBLOX_KEY_INVALID");
    expect(dbMock.prisma.game.create).not.toHaveBeenCalled();
    expect(dbMock.prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("maps 403 from Roblox to a distinct missing-scope error", async () => {
    const client = stubClient();
    client.listDataStores.mockRejectedValue(
      new RobloxApiError({
        status: 403,
        code: "PERMISSION_DENIED",
        message: "insufficient scope",
        retryable: false,
      })
    );

    const response = await connectRoute(
      authedRequest("/api/games", {
        method: "POST",
        body: {
          name: "My Game",
          universeId: "987654321",
          apiKey: PLAINTEXT_API_KEY,
        },
      })
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("ROBLOX_KEY_FORBIDDEN");
    expect(body.error).toContain("permission");
    expect(dbMock.prisma.game.create).not.toHaveBeenCalled();
  });

  it("rejects a non-numeric universe ID without calling Roblox", async () => {
    const response = await connectRoute(
      authedRequest("/api/games", {
        method: "POST",
        body: {
          name: "My Game",
          universeId: "not-a-number",
          apiKey: PLAINTEXT_API_KEY,
        },
      })
    );
    expect(response.status).toBe(400);
    expect(factoryMock.createClientForGame).not.toHaveBeenCalled();
  });
});

describe("config verification (step 3)", () => {
  beforeEach(() => {
    dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("OWNER"));
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRow());
  });

  it("does NOT save config when the verification fetch fails", async () => {
    const client = stubClient();
    client.getEntry.mockRejectedValue(
      new RobloxApiError({
        status: 404,
        code: "NOT_FOUND",
        message: "entry not found",
        retryable: false,
      })
    );

    const response = await configRoute(
      authedRequest(`/api/games/${GAME_ID}/config`, {
        method: "POST",
        body: {
          dataStoreName: "PlayerData",
          keyTemplate: "Player_{userId}",
          libraryType: "PROFILESTORE",
          testUserId: "261",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.code).toBe("ENTRY_NOT_FOUND");
    expect(client.getEntry).toHaveBeenCalledWith("PlayerData", "Player_261", {
      scope: "global",
    });
    expect(dbMock.prisma.gameConfig.upsert).not.toHaveBeenCalled();
    expect(dbMock.prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("saves config and audits after one successful verification fetch", async () => {
    const client = stubClient();
    client.getEntry.mockResolvedValue({
      key: "Player_261",
      value: { Data: { coins: 350 } },
      versionId: "rev-9",
      versionCreateTime: "2026-07-03T10:00:00Z",
      createTime: null,
      state: "ACTIVE",
      etag: null,
      users: [],
      attributes: null,
    });
    dbMock.prisma.gameConfig.upsert.mockImplementation(
      async ({ create }: { create: Record<string, unknown> }) => ({
        id: "cfg_1",
        ...create,
      })
    );
    dbMock.prisma.auditLog.create.mockResolvedValue({});

    const response = await configRoute(
      authedRequest(`/api/games/${GAME_ID}/config`, {
        method: "POST",
        body: {
          dataStoreName: "PlayerData",
          keyTemplate: "Player_{userId}",
          libraryType: "PROFILESTORE",
          testUserId: "261",
        },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.config.dataStoreName).toBe("PlayerData");
    expect(body.verification.entryKey).toBe("Player_261");
    expect(body.verification.value).toEqual({ Data: { coins: 350 } });

    expect(dbMock.prisma.gameConfig.upsert).toHaveBeenCalledTimes(1);
    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("config.updated");
    expect(JSON.stringify(auditData)).not.toContain(PLAINTEXT_API_KEY);
    expect(allMockCallsAsString()).not.toContain(PLAINTEXT_API_KEY);
  });

  it("rejects a template without {userId} before any Roblox call", async () => {
    stubClient();
    const response = await configRoute(
      authedRequest(`/api/games/${GAME_ID}/config`, {
        method: "POST",
        body: {
          dataStoreName: "PlayerData",
          keyTemplate: "Player_261",
          libraryType: "PROFILESTORE",
          testUserId: "261",
        },
      }),
      ctx()
    );
    expect(response.status).toBe(400);
    expect(dbMock.prisma.gameConfig.upsert).not.toHaveBeenCalled();
  });
});

describe("key search assist (step 4)", () => {
  beforeEach(() => {
    dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("OWNER"));
    dbMock.prisma.game.findUnique.mockResolvedValue(gameRow());
  });

  it("suggests matching keys with inferred templates and writes nothing", async () => {
    const client = stubClient();
    client.listEntries
      .mockResolvedValueOnce({
        entries: [{ key: "261000" }],
        nextPageToken: null,
      })
      .mockResolvedValueOnce({
        entries: [
          { key: "Player_261000" },
          { key: "Player_999" },
          { key: "User_261000" },
        ],
        nextPageToken: null,
      });

    const response = await searchKeysRoute(
      authedRequest(`/api/games/${GAME_ID}/config/search-keys`, {
        method: "POST",
        body: { dataStoreName: "PlayerData", testUserId: "261000" },
      }),
      ctx()
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    const templates = body.matches.map(
      (match: { suggestedTemplate: string }) => match.suggestedTemplate
    );
    expect(templates).toContain("{userId}");
    expect(templates).toContain("Player_{userId}");
    expect(templates).toContain("User_{userId}");
    expect(
      body.matches.some((match: { key: string }) => match.key === "Player_999")
    ).toBe(false);

    expect(dbMock.prisma.gameConfig.upsert).not.toHaveBeenCalled();
    expect(dbMock.prisma.game.create).not.toHaveBeenCalled();

    // The search itself is audited (SECURITY-REVIEW F4) but writes nothing.
    expect(dbMock.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("config.keys_searched");
    expect(auditData.targetUserId).toBe(261000n);
    expect(auditData.detailsJson.matchCount).toBe(3);
  });
});
