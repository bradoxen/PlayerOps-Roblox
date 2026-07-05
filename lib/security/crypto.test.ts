import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret } from "./crypto";

const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");

describe("crypto", () => {
  beforeEach(() => {
    process.env.MASTER_KEY = KEY_A;
  });

  afterEach(() => {
    delete process.env.MASTER_KEY;
  });

  it("round-trips a secret", async () => {
    const secret = "roblox-open-cloud-api-key-value";
    const encrypted = await encryptSecret(secret);
    expect(encrypted).not.toContain(secret);
    await expect(decryptSecret(encrypted)).resolves.toBe(secret);
  });

  it("produces different ciphertexts for the same plaintext", async () => {
    const secret = "same-input";
    const first = await encryptSecret(secret);
    const second = await encryptSecret(secret);
    expect(first).not.toBe(second);
  });

  it("detects tampering", async () => {
    const encrypted = await encryptSecret("tamper-me");
    const bytes = Buffer.from(encrypted, "base64");
    bytes[bytes.length - 1] ^= 0xff;
    const tampered = bytes.toString("base64");
    await expect(decryptSecret(tampered)).rejects.toThrow(
      "wrong key or tampered payload"
    );
  });

  it("fails with the wrong key", async () => {
    const encrypted = await encryptSecret("secret-under-key-a");
    process.env.MASTER_KEY = KEY_B;
    await expect(decryptSecret(encrypted)).rejects.toThrow(
      "wrong key or tampered payload"
    );
  });

  it("throws when MASTER_KEY is missing", async () => {
    delete process.env.MASTER_KEY;
    await expect(encryptSecret("anything")).rejects.toThrow(
      "MASTER_KEY environment variable is not set"
    );
  });

  it("throws when MASTER_KEY is not 32 bytes", async () => {
    process.env.MASTER_KEY = randomBytes(16).toString("base64");
    await expect(encryptSecret("anything")).rejects.toThrow(
      "32 bytes"
    );
  });

  it("rejects malformed payloads", async () => {
    await expect(decryptSecret("dG9vLXNob3J0")).rejects.toThrow(
      "malformed"
    );
  });
});
