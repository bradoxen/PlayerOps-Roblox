import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/security/errors";
import { hashPassword, verifyPassword } from "@/lib/security/password";
import { toSafeUser, type SafeUser } from "@/lib/security/session";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
// Caps prevent argon2 CPU exhaustion via oversized inputs (SECURITY-REVIEW F5).
const MAX_PASSWORD_LENGTH = 128;
const MAX_EMAIL_LENGTH = 254;

function validateCredentials(email: string, password: string): void {
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
    throw new HttpError(400, "Invalid email address");
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new HttpError(
      400,
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters`
    );
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new HttpError(
      400,
      `Password must be at most ${MAX_PASSWORD_LENGTH} characters`
    );
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

export async function registerUser(input: {
  email: string;
  password: string;
  inviteToken?: string;
}): Promise<SafeUser> {
  const email = input.email.trim().toLowerCase();
  validateCredentials(email, input.password);
  const passwordHash = await hashPassword(input.password);
  const userCount = await prisma.user.count();

  try {
    if (userCount === 0) {
      const user = await prisma.user.create({
        data: { email, passwordHash, role: "OWNER" },
      });
      return toSafeUser(user);
    }

    if (!input.inviteToken) {
      throw new HttpError(400, "An invite is required to register");
    }
    const inviteToken = input.inviteToken;

    const user = await prisma.$transaction(async (tx) => {
      const invite = await tx.invite.findUnique({
        where: { token: inviteToken },
      });
      if (!invite || invite.usedAt || invite.expiresAt.getTime() <= Date.now()) {
        throw new HttpError(400, "Invite is invalid, already used, or expired");
      }
      const created = await tx.user.create({
        data: {
          email,
          passwordHash,
          role: "SUPPORT",
          workspaceOwnerId: invite.createdById,
        },
      });
      await tx.invite.update({
        where: { id: invite.id },
        data: { usedAt: new Date(), usedById: created.id },
      });
      return created;
    });
    await recordAuditEvent({
      actorId: user.id,
      action: "staff.joined",
      details: { invitedById: user.workspaceOwnerId },
    });
    return toSafeUser(user);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HttpError(409, "An account with this email already exists");
    }
    throw error;
  }
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<SafeUser> {
  if (input.password.length > MAX_PASSWORD_LENGTH) {
    throw new HttpError(401, "Invalid email or password");
  }
  const email = input.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !(await verifyPassword(user.passwordHash, input.password))) {
    throw new HttpError(401, "Invalid email or password");
  }
  return toSafeUser(user);
}

export async function confirmPassword(
  userId: string,
  password: string
): Promise<void> {
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new HttpError(401, "Invalid password");
  }
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !(await verifyPassword(user.passwordHash, password))) {
    throw new HttpError(401, "Invalid password");
  }
}
