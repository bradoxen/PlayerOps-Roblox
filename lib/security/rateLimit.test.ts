import { beforeEach, describe, expect, it } from "vitest";
import {
  checkRateLimit,
  clientIpOf,
  RateLimitError,
  enforceRateLimit,
  resetRateLimits,
} from "./rateLimit";

describe("rate limiter", () => {
  beforeEach(() => {
    resetRateLimits();
  });

  it("allows requests up to the limit and blocks the next", () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) {
      expect(checkRateLimit("k", 5, 60_000, now + i).allowed).toBe(true);
    }
    const blocked = checkRateLimit("k", 5, 60_000, now + 10);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("resets after the window elapses", () => {
    const now = 1_000_000;
    for (let i = 0; i < 3; i++) {
      checkRateLimit("k", 3, 60_000, now);
    }
    expect(checkRateLimit("k", 3, 60_000, now).allowed).toBe(false);
    expect(checkRateLimit("k", 3, 60_000, now + 60_001).allowed).toBe(true);
  });

  it("isolates keys", () => {
    const now = 1_000_000;
    for (let i = 0; i < 3; i++) {
      checkRateLimit("a", 3, 60_000, now);
    }
    expect(checkRateLimit("a", 3, 60_000, now).allowed).toBe(false);
    expect(checkRateLimit("b", 3, 60_000, now).allowed).toBe(true);
  });

  it("enforceRateLimit throws a 429 RateLimitError with retry info", () => {
    enforceRateLimit("x", 1, 60_000);
    try {
      enforceRateLimit("x", 1, 60_000);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(RateLimitError);
      expect((error as RateLimitError).status).toBe(429);
      expect((error as RateLimitError).code).toBe("RATE_LIMITED");
      expect((error as RateLimitError).retryAfterSeconds).toBeGreaterThan(0);
    }
  });

  it("extracts the first x-forwarded-for hop", () => {
    const request = new Request("http://localhost/", {
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
    });
    expect(clientIpOf(request)).toBe("203.0.113.9");
    expect(clientIpOf(new Request("http://localhost/"))).toBe("unknown");
  });
});
