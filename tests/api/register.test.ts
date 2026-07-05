import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const dbMock = vi.hoisted(() => ({
  prisma: {
    user: { count: vi.fn(), create: vi.fn(), findUnique: vi.fn() },
    session: { create: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => dbMock);

import { POST as registerRoute } from "@/app/api/auth/register/route";
import { resetRateLimits } from "@/lib/security/rateLimit";

const OWNER_ID = "user_1";

function registerRequest(body: unknown): Request {
  return new Request("http://localhost/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeAll(() => {
  process.env.SESSION_SECRET = randomBytes(32).toString("base64");
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  dbMock.prisma.auditLog.create.mockResolvedValue({});
  dbMock.prisma.session.create.mockResolvedValue({ id: "sess_new" });
});

describe("registration", () => {
  it("audits staff.joined when a SUPPORT user registers via invite", async () => {
    dbMock.prisma.user.count.mockResolvedValue(1);
    const createdUser = {
      id: "user_9",
      email: "new@example.com",
      passwordHash: "hash",
      role: "SUPPORT",
      workspaceOwnerId: OWNER_ID,
      createdAt: new Date(),
    };
    const tx = {
      invite: {
        findUnique: vi.fn().mockResolvedValue({
          id: "inv_1",
          token: "tok_1",
          createdById: OWNER_ID,
          usedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      user: { create: vi.fn().mockResolvedValue(createdUser) },
    };
    dbMock.prisma.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) => callback(tx)
    );

    const response = await registerRoute(
      registerRequest({
        email: "new@example.com",
        password: "long-enough-password",
        inviteToken: "tok_1",
      })
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.user.role).toBe("SUPPORT");
    expect(JSON.stringify(body)).not.toContain("passwordHash");

    expect(dbMock.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const auditData = dbMock.prisma.auditLog.create.mock.calls[0][0].data;
    expect(auditData.action).toBe("staff.joined");
    expect(auditData.actorId).toBe("user_9");
    expect(auditData.detailsJson.invitedById).toBe(OWNER_ID);
  });

  it("rejects oversized passwords before any hashing or DB work", async () => {
    const response = await registerRoute(
      registerRequest({
        email: "new@example.com",
        password: "x".repeat(200),
      })
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("at most 128");
    expect(dbMock.prisma.user.count).not.toHaveBeenCalled();
    expect(dbMock.prisma.user.create).not.toHaveBeenCalled();
  });

  it("rejects oversized emails", async () => {
    const response = await registerRoute(
      registerRequest({
        email: `${"a".repeat(300)}@example.com`,
        password: "long-enough-password",
      })
    );
    expect(response.status).toBe(400);
    expect(dbMock.prisma.user.count).not.toHaveBeenCalled();
  });
});
