import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const dbMock = vi.hoisted(() => ({
  prisma: {
    session: {
      findUnique: vi.fn(),
      delete: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    invite: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  },
}));

vi.mock("@/lib/db", () => dbMock);

import { GET, POST } from "@/app/api/invites/route";
import {
  createSessionCookieValue,
  SESSION_COOKIE_NAME,
} from "@/lib/security/session";

function requestWithSession(token: string, method: "GET" | "POST") {
  return new Request("http://localhost/api/invites", {
    method,
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${createSessionCookieValue(token)}`,
    },
  });
}

function sessionRow(
  role: "OWNER" | "SUPPORT",
  overrides: Record<string, unknown> = {}
) {
  const now = Date.now();
  return {
    id: "sess_1",
    tokenHash: "hash",
    userId: "user_1",
    expiresAt: new Date(now + 60_000),
    lastAuthenticatedAt: new Date(now),
    createdAt: new Date(now),
    user: {
      id: "user_1",
      email: "user@example.com",
      passwordHash: "irrelevant",
      role,
      workspaceOwnerId: role === "SUPPORT" ? "owner_1" : null,
      createdAt: new Date(now),
    },
    ...overrides,
  };
}

describe("owner-only invite endpoints", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = randomBytes(32).toString("base64");
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 403 for SUPPORT on POST /api/invites", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("SUPPORT"));
    const response = await POST(requestWithSession("support-token", "POST"));
    expect(response.status).toBe(403);
    expect(dbMock.prisma.invite.create).not.toHaveBeenCalled();
  });

  it("returns 403 for SUPPORT on GET /api/invites", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("SUPPORT"));
    const response = await GET(requestWithSession("support-token", "GET"));
    expect(response.status).toBe(403);
    expect(dbMock.prisma.invite.findMany).not.toHaveBeenCalled();
  });

  it("returns 401 without a session cookie", async () => {
    const response = await POST(
      new Request("http://localhost/api/invites", { method: "POST" })
    );
    expect(response.status).toBe(401);
    expect(dbMock.prisma.session.findUnique).not.toHaveBeenCalled();
  });

  it("returns 401 for a tampered cookie without touching the database", async () => {
    const forged = `forged-token.${"A".repeat(43)}`;
    const response = await POST(
      new Request("http://localhost/api/invites", {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_NAME}=${forged}` },
      })
    );
    expect(response.status).toBe(401);
    expect(dbMock.prisma.session.findUnique).not.toHaveBeenCalled();
  });

  it("returns 401 for an expired session and deletes it", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(
      sessionRow("OWNER", { expiresAt: new Date(Date.now() - 1000) })
    );
    dbMock.prisma.session.delete.mockResolvedValue({});
    const response = await POST(requestWithSession("owner-token", "POST"));
    expect(response.status).toBe(401);
    expect(dbMock.prisma.session.delete).toHaveBeenCalledWith({
      where: { id: "sess_1" },
    });
    expect(dbMock.prisma.invite.create).not.toHaveBeenCalled();
  });

  it("lets OWNER create an invite", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("OWNER"));
    dbMock.prisma.invite.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: "inv_1",
        ...data,
        usedAt: null,
        usedById: null,
        createdAt: new Date(),
      })
    );
    const response = await POST(requestWithSession("owner-token", "POST"));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.invite.registerPath).toMatch(/^\/register\?invite=/);
    expect(body.invite.usedAt).toBeNull();

    // Invite creation is audited, but the token never reaches the audit row.
    expect(dbMock.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("invite.created");
    const createdToken =
      dbMock.prisma.invite.create.mock.calls[0][0].data.token;
    expect(JSON.stringify(auditData)).not.toContain(createdToken);
  });

  it("lets OWNER list invites", async () => {
    dbMock.prisma.session.findUnique.mockResolvedValue(sessionRow("OWNER"));
    dbMock.prisma.invite.findMany.mockResolvedValue([
      {
        id: "inv_1",
        token: "tok_1",
        createdById: "user_1",
        expiresAt: new Date(Date.now() + 1000),
        usedAt: null,
        usedById: null,
        createdAt: new Date(),
      },
    ]);
    const response = await GET(requestWithSession("owner-token", "GET"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.invites).toHaveLength(1);
    expect(dbMock.prisma.invite.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { createdById: "user_1" } })
    );
  });
});
