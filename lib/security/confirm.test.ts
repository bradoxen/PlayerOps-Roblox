import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { createConfirmationToken, verifyConfirmationToken } from "./confirm";

describe("confirmation tokens", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = randomBytes(32).toString("base64");
  });

  afterAll(() => {
    delete process.env.SESSION_SECRET;
  });

  it("round-trips a payload", () => {
    const { token, expiresAt } = createConfirmationToken({
      g: "game_1",
      u: "261",
      st: "version",
      sid: "rev-1",
    });
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    const payload = verifyConfirmationToken<{ g: string; sid: string }>(token);
    expect(payload?.g).toBe("game_1");
    expect(payload?.sid).toBe("rev-1");
  });

  it("rejects an expired token", () => {
    const { token } = createConfirmationToken({ g: "game_1" }, -1000);
    expect(verifyConfirmationToken(token)).toBeNull();
  });

  it("rejects a tampered payload", () => {
    const { token } = createConfirmationToken({ g: "game_1" });
    const [encoded, signature] = [
      token.slice(0, token.lastIndexOf(".")),
      token.slice(token.lastIndexOf(".") + 1),
    ];
    const forged = Buffer.from(
      Buffer.from(encoded, "base64url")
        .toString("utf8")
        .replace("game_1", "game_2")
    ).toString("base64url");
    expect(verifyConfirmationToken(`${forged}.${signature}`)).toBeNull();
  });

  it("rejects garbage", () => {
    expect(verifyConfirmationToken("garbage")).toBeNull();
    expect(verifyConfirmationToken("a.b")).toBeNull();
    expect(verifyConfirmationToken("")).toBeNull();
  });
});
