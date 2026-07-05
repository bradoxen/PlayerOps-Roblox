import type { Role } from "@prisma/client";
import { HttpError } from "@/lib/security/errors";
import {
  getSessionFromRequest,
  type AuthContext,
} from "@/lib/security/session";

export type { AuthContext };

export async function requireAuth(request: Request): Promise<AuthContext> {
  const context = await getSessionFromRequest(request);
  if (!context) {
    throw new HttpError(401, "Authentication required");
  }
  return context;
}

export async function requireRole(
  request: Request,
  ...roles: Role[]
): Promise<AuthContext> {
  const context = await requireAuth(request);
  if (!roles.includes(context.user.role)) {
    throw new HttpError(403, "Insufficient permissions");
  }
  return context;
}
