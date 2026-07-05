import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { logger } from "./logger";

const FAKE_API_KEY =
  "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOp";

describe("logger", () => {
  let logSpy: MockInstance;
  let errorSpy: MockInstance;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function lastOutput(spy: MockInstance): string {
    expect(spy).toHaveBeenCalled();
    return String(spy.mock.calls[spy.mock.calls.length - 1][0]);
  }

  it("redacts fields named apiKey", () => {
    logger.info("connected game", { apiKey: FAKE_API_KEY, universeId: 123 });
    const output = lastOutput(logSpy);
    expect(output).toContain("[REDACTED]");
    expect(output).not.toContain(FAKE_API_KEY);
    expect(output).toContain("123");
  });

  it("redacts x-api-key and authorization fields regardless of value", () => {
    logger.info("outbound request", {
      headers: { "x-api-key": "short", authorization: "Bearer abc" },
    });
    const output = lastOutput(logSpy);
    expect(output).not.toContain("short");
    expect(output).not.toContain("Bearer abc");
  });

  it("redacts API-key-shaped strings inside messages", () => {
    logger.info(`request failed with key ${FAKE_API_KEY}`);
    const output = lastOutput(logSpy);
    expect(output).toContain("[REDACTED]");
    expect(output).not.toContain(FAKE_API_KEY);
  });

  it("redacts API-key-shaped strings nested in context values", () => {
    logger.error("upstream error", {
      response: { detail: `denied for ${FAKE_API_KEY}` },
    });
    const output = lastOutput(errorSpy);
    expect(output).toContain("[REDACTED]");
    expect(output).not.toContain(FAKE_API_KEY);
  });

  it("redacts API-key-shaped strings in Error messages and stacks", () => {
    logger.error("caught", new Error(`bad key ${FAKE_API_KEY}`));
    const output = lastOutput(errorSpy);
    expect(output).toContain("[REDACTED]");
    expect(output).not.toContain(FAKE_API_KEY);
  });

  it("leaves ordinary values untouched", () => {
    logger.info("player lookup", { robloxUserId: 261, name: "builderman" });
    const output = lastOutput(logSpy);
    expect(output).toContain("261");
    expect(output).toContain("builderman");
    expect(output).not.toContain("[REDACTED]");
  });

  it("handles circular references", () => {
    const context: Record<string, unknown> = { apiKey: FAKE_API_KEY };
    context.self = context;
    logger.info("circular", context);
    const output = lastOutput(logSpy);
    expect(output).toContain("[CIRCULAR]");
    expect(output).not.toContain(FAKE_API_KEY);
  });
});
