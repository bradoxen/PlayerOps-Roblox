import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const dbMock = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
    session: { findUnique: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => dbMock);

import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as executeRoute } from "@/app/api/games/[gameId]/players/[userId]/restore/execute/route";
import { resetRateLimits } from "@/lib/security/rateLimit";
import {
  createSessionCookieValue,
  SESSION_COOKIE_NAME,
} from "@/lib/security/session";

function loginRequest(ip: string): Request {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify({ email: "a@b.c", password: "wrong-password" }),
  });
}

beforeAll(() => {
  process.env.SESSION_SECRET = randomBytes(32).toString("base64");
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  dbMock.prisma.user.findUnique.mockResolvedValue(null); // login always fails
});

describe("rate limiting on auth and restore endpoints", () => {
  it("blocks the 11th login attempt from one IP with Retry-After", async () => {
    for (let i = 0; i < 10; i++) {
      const response = await loginRoute(loginRequest("203.0.113.9"));
      expect(response.status).toBe(401);
    }
    const blocked = await loginRoute(loginRequest("203.0.113.9"));
    expect(blocked.status).toBe(429);
    const body = await blocked.json();
    expect(body.code).toBe("RATE_LIMITED");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

    // A different IP is unaffected.
    const other = await loginRoute(loginRequest("198.51.100.7"));
    expect(other.status).toBe(401);
  });

  it("blocks the 6th restore execution per user within a minute", async () => {
    const now = Date.now();
    dbMock.prisma.session.findUnique.mockResolvedValue({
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
        workspaceOwnerId: "user_1",
        createdAt: new Date(now),
      },
    });

    const attempt = () =>
      executeRoute(
        new Request(
          "http://localhost/api/games/game_1/players/261/restore/execute",
          {
            method: "POST",
            headers: {
              cookie: `${SESSION_COOKIE_NAME}=${createSessionCookieValue("token")}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({}), // invalid body: fails after the limiter
          }
        ),
        { params: Promise.resolve({ gameId: "game_1", userId: "261" }) }
      );

    for (let i = 0; i < 5; i++) {
      const response = await attempt();
      expect(response.status).toBe(400);
    }
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    const body = await blocked.json();
    expect(body.code).toBe("RATE_LIMITED");
  });
});
