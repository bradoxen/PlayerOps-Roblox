import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import { requireAuth } from "@/lib/security/rbac";
import { enforceRateLimit } from "@/lib/security/rateLimit";
import { markReauthenticated } from "@/lib/security/session";
import { confirmPassword } from "@/lib/services/auth";

const REAUTH_LIMIT = 10;
const REAUTH_WINDOW_MS = 5 * 60 * 1000;

export async function POST(request: Request) {
  try {
    const { user, session } = await requireAuth(request);
    enforceRateLimit(`reauth:${user.id}`, REAUTH_LIMIT, REAUTH_WINDOW_MS);
    const body = await request.json().catch(() => null);
    if (!body || typeof body.password !== "string") {
      throw new HttpError(400, "password is required");
    }
    await confirmPassword(user.id, body.password);
    await markReauthenticated(session.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
