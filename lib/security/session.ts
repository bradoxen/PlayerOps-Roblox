import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { Role, User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/security/errors";

export const SESSION_COOKIE_NAME = "playerops_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REAUTH_WINDOW_MS = 10 * 60 * 1000;

export type SafeUser = {
  id: string;
  email: string;
  role: Role;
  workspaceOwnerId: string | null;
};

export type SessionInfo = {
  id: string;
  expiresAt: Date;
  lastAuthenticatedAt: Date;
};

export type AuthContext = {
  user: SafeUser;
  session: SessionInfo;
};

export function toSafeUser(user: User): SafeUser {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    workspaceOwnerId: user.workspaceOwnerId,
  };
}

function getSessionSecret(): Buffer {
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

function sign(token: string): string {
  return createHmac("sha256", getSessionSecret())
    .update(token)
    .digest("base64url");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createSessionCookieValue(token: string): string {
  return `${token}.${sign(token)}`;
}

export function verifySessionCookieValue(value: string): string | null {
  const separator = value.lastIndexOf(".");
  if (separator <= 0 || separator === value.length - 1) {
    return null;
  }
  const token = value.slice(0, separator);
  const signature = Buffer.from(value.slice(separator + 1));
  const expected = Buffer.from(sign(token));
  if (signature.length !== expected.length) {
    return null;
  }
  return timingSafeEqual(signature, expected) ? token : null;
}

export function sessionCookieOptions(expires: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires,
  };
}

function getCookieValue(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) {
    return null;
  }
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) {
      continue;
    }
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

export async function startSession(
  userId: string
): Promise<{ cookieValue: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await prisma.session.create({
    data: {
      tokenHash: hashToken(token),
      userId,
      expiresAt,
      lastAuthenticatedAt: now,
    },
  });
  return { cookieValue: createSessionCookieValue(token), expiresAt };
}

export async function getSessionFromRequest(
  request: Request
): Promise<AuthContext | null> {
  const cookieValue = getCookieValue(request, SESSION_COOKIE_NAME);
  if (!cookieValue) {
    return null;
  }
  const token = verifySessionCookieValue(cookieValue);
  if (!token) {
    return null;
  }
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });
  if (!session) {
    return null;
  }
  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => {});
    return null;
  }
  return {
    user: toSafeUser(session.user),
    session: {
      id: session.id,
      expiresAt: session.expiresAt,
      lastAuthenticatedAt: session.lastAuthenticatedAt,
    },
  };
}

export async function endSession(request: Request): Promise<void> {
  const cookieValue = getCookieValue(request, SESSION_COOKIE_NAME);
  if (!cookieValue) {
    return;
  }
  const token = verifySessionCookieValue(cookieValue);
  if (!token) {
    return;
  }
  await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
}

export async function markReauthenticated(sessionId: string): Promise<void> {
  await prisma.session.update({
    where: { id: sessionId },
    data: { lastAuthenticatedAt: new Date() },
  });
}

export function hasRecentAuth(
  lastAuthenticatedAt: Date,
  now: Date = new Date()
): boolean {
  return now.getTime() - lastAuthenticatedAt.getTime() <= REAUTH_WINDOW_MS;
}

/**
 * Gate for sensitive actions: the user must have entered their password
 * within the last REAUTH_WINDOW_MS. Not wired to any action yet.
 */
export function requireRecentAuth(session: SessionInfo): void {
  if (!hasRecentAuth(session.lastAuthenticatedAt)) {
    throw new HttpError(403, "Password re-entry required", "REAUTH_REQUIRED");
  }
}
