import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  createSessionCookieValue,
  hasRecentAuth,
  REAUTH_WINDOW_MS,
  requireRecentAuth,
  verifySessionCookieValue,
} from "./session";
import { HttpError } from "./errors";

describe("session cookie signing", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = randomBytes(32).toString("base64");
  });

  afterAll(() => {
    delete process.env.SESSION_SECRET;
  });

  it("round-trips a signed cookie value", () => {
    const token = randomBytes(32).toString("base64url");
    const cookieValue = createSessionCookieValue(token);
    expect(verifySessionCookieValue(cookieValue)).toBe(token);
  });

  it("rejects a tampered token", () => {
    const cookieValue = createSessionCookieValue("real-token");
    const tampered = cookieValue.replace("real-token", "fake-token");
    expect(verifySessionCookieValue(tampered)).toBeNull();
  });

  it("rejects a tampered signature", () => {
    const token = "some-token";
    const cookieValue = createSessionCookieValue(token);
    const separator = cookieValue.lastIndexOf(".");
    const tampered = `${token}.${"A".repeat(cookieValue.length - separator - 1)}`;
    expect(verifySessionCookieValue(tampered)).toBeNull();
  });

  it("rejects garbage values", () => {
    expect(verifySessionCookieValue("no-signature")).toBeNull();
    expect(verifySessionCookieValue(".only-sig")).toBeNull();
    expect(verifySessionCookieValue("token.")).toBeNull();
  });

  it("throws when SESSION_SECRET is missing", () => {
    const saved = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    expect(() => createSessionCookieValue("token")).toThrow("SESSION_SECRET");
    process.env.SESSION_SECRET = saved;
  });
});

describe("re-auth window", () => {
  it("accepts a password entry from just now", () => {
    expect(hasRecentAuth(new Date())).toBe(true);
  });

  it("accepts a password entry from 9 minutes ago", () => {
    const now = new Date();
    const nineMinutesAgo = new Date(now.getTime() - 9 * 60 * 1000);
    expect(hasRecentAuth(nineMinutesAgo, now)).toBe(true);
  });

  it("accepts exactly the window boundary", () => {
    const now = new Date();
    const boundary = new Date(now.getTime() - REAUTH_WINDOW_MS);
    expect(hasRecentAuth(boundary, now)).toBe(true);
  });

  it("rejects a password entry from 11 minutes ago", () => {
    const now = new Date();
    const elevenMinutesAgo = new Date(now.getTime() - 11 * 60 * 1000);
    expect(hasRecentAuth(elevenMinutesAgo, now)).toBe(false);
  });

  it("requireRecentAuth throws 403 REAUTH_REQUIRED outside the window", () => {
    const stale = {
      id: "sess",
      expiresAt: new Date(Date.now() + 60_000),
      lastAuthenticatedAt: new Date(Date.now() - REAUTH_WINDOW_MS - 1000),
    };
    try {
      requireRecentAuth(stale);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).status).toBe(403);
      expect((error as HttpError).code).toBe("REAUTH_REQUIRED");
    }
  });

  it("requireRecentAuth passes inside the window", () => {
    const fresh = {
      id: "sess",
      expiresAt: new Date(Date.now() + 60_000),
      lastAuthenticatedAt: new Date(),
    };
    expect(() => requireRecentAuth(fresh)).not.toThrow();
  });
});
