import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const dbMock = vi.hoisted(() => ({
  prisma: {
    session: { findUnique: vi.fn(), delete: vi.fn() },
    game: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    auditLog: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => dbMock);

import { GET as auditRoute } from "@/app/api/audit/route";
import {
  createSessionCookieValue,
  SESSION_COOKIE_NAME,
} from "@/lib/security/session";

const GAME_ID = "game_1";
const OWNER_ID = "user_1";

function supportSession() {
  const now = Date.now();
  return {
    id: "sess_1",
    tokenHash: "hash",
    userId: "user_2",
    expiresAt: new Date(now + 60_000),
    lastAuthenticatedAt: new Date(now),
    createdAt: new Date(now),
    user: {
      id: "user_2",
      email: "support@example.com",
      passwordHash: "irrelevant",
      role: "SUPPORT",
      workspaceOwnerId: OWNER_ID,
      createdAt: new Date(now),
    },
  };
}

function authedRequest(path: string): Request {
  return new Request(`http://localhost${path}`, {
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${createSessionCookieValue("token")}`,
    },
  });
}

beforeAll(() => {
  process.env.SESSION_SECRET = randomBytes(32).toString("base64");
});

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.prisma.session.findUnique.mockResolvedValue(supportSession());
  dbMock.prisma.game.findMany.mockResolvedValue([
    { id: GAME_ID, name: "My Game" },
  ]);
  dbMock.prisma.user.findMany.mockResolvedValue([
    { id: OWNER_ID, email: "owner@example.com" },
    { id: "user_2", email: "support@example.com" },
  ]);
});

describe("audit log API", () => {
  it("returns workspace-scoped entries with actor emails and string userIds", async () => {
    dbMock.prisma.auditLog.findMany.mockResolvedValue([
      {
        id: "log_1",
        actorId: "user_2",
        gameId: GAME_ID,
        action: "restore.verified",
        targetUserId: 261000n,
        detailsJson: {
          operationId: "op_1",
          backupId: "bak_1",
          fromVersionId: "rev-old",
          toVersionId: "new-9",
        },
        createdAt: new Date("2026-07-04T10:00:00Z"),
      },
    ]);

    const response = await auditRoute(authedRequest("/api/audit"));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0].targetUserId).toBe("261000");
    expect(body.entries[0].actorEmail).toBe("support@example.com");
    expect(body.entries[0].gameName).toBe("My Game");
    expect(body.entries[0].details.operationId).toBe("op_1");
    expect(body.actors).toHaveLength(2);

    // The query is workspace-scoped: rows must belong to workspace games
    // or be game-less rows by workspace members.
    const where = dbMock.prisma.auditLog.findMany.mock.calls[0][0].where;
    expect(where.AND[0].OR[0].gameId.in).toEqual([GAME_ID]);
    expect(where.AND[0].OR[1].actorId.in).toEqual([OWNER_ID, "user_2"]);

    // Member lookup is anchored to the workspace owner, not client input.
    const memberWhere = dbMock.prisma.user.findMany.mock.calls[0][0].where;
    expect(memberWhere.OR).toEqual([
      { id: OWNER_ID },
      { workspaceOwnerId: OWNER_ID },
    ]);
  });

  it("applies actor, action, player, and date filters inside the workspace scope", async () => {
    dbMock.prisma.auditLog.findMany.mockResolvedValue([]);

    const response = await auditRoute(
      authedRequest(
        "/api/audit?actorId=user_2&action=player.viewed&targetUserId=261&from=2026-07-01T00:00:00Z&to=2026-07-04T00:00:00Z"
      )
    );

    expect(response.status).toBe(200);
    const where = dbMock.prisma.auditLog.findMany.mock.calls[0][0].where;
    const clauses = where.AND;
    expect(clauses[0].OR).toBeTruthy(); // workspace scope always present
    expect(clauses).toContainEqual({ actorId: "user_2" });
    expect(clauses).toContainEqual({ action: "player.viewed" });
    expect(clauses).toContainEqual({ targetUserId: 261n });
  });

  it("rejects a non-numeric player filter", async () => {
    const response = await auditRoute(
      authedRequest("/api/audit?targetUserId=bob")
    );
    expect(response.status).toBe(400);
    expect(dbMock.prisma.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("requires authentication", async () => {
    const response = await auditRoute(
      new Request("http://localhost/api/audit")
    );
    expect(response.status).toBe(401);
  });
});
