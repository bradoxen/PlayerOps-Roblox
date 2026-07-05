import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const CONFIRM_TOKEN_TTL_MS = 10 * 60 * 1000;

function getSecret(): Buffer {
  const raw = process.env.SESSION_SECRET;
  if (!raw) {
    throw new Error("SESSION_SECRET environment variable is not set");
  }
  const secret = Buffer.from(raw, "base64");
  if (secret.length < 32) {
    throw new Error("SESSION_SECRET must decode to at least 32 bytes of base64");
  }
  return secret;
}

function sign(encoded: string): string {
  return createHmac("sha256", getSecret()).update(encoded).digest("base64url");
}

/**
 * Creates a short-lived signed token binding a confirmation to exactly what
 * the user saw on the diff screen. Payload is not encrypted (no secrets in
 * it), only tamper-proofed.
 */
export function createConfirmationToken(
  payload: Record<string, unknown>,
  ttlMs: number = CONFIRM_TOKEN_TTL_MS
): { token: string; expiresAt: Date } {
  const body = {
    ...payload,
    exp: Date.now() + ttlMs,
    nonce: randomBytes(8).toString("base64url"),
  };
  const encoded = Buffer.from(JSON.stringify(body)).toString("base64url");
  return {
    token: `${encoded}.${sign(encoded)}`,
    expiresAt: new Date(body.exp),
  };
}

export function verifyConfirmationToken<T extends Record<string, unknown>>(
  token: string
): (T & { exp: number }) | null {
  const separator = token.lastIndexOf(".");
  if (separator <= 0 || separator === token.length - 1) {
    return null;
  }
  const encoded = token.slice(0, separator);
  const signature = Buffer.from(token.slice(separator + 1));
  const expected = Buffer.from(sign(encoded));
  if (
    signature.length !== expected.length ||
    !timingSafeEqual(signature, expected)
  ) {
    return null;
  }
  let payload: T & { exp: number };
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof payload.exp !== "number" || payload.exp <= Date.now()) {
    return null;
  }
  return payload;
}
