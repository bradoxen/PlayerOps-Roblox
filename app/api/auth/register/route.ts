import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  startSession,
} from "@/lib/security/session";
import { clientIpOf, enforceRateLimit } from "@/lib/security/rateLimit";
import { registerUser } from "@/lib/services/auth";

const REGISTER_LIMIT = 5;
const REGISTER_WINDOW_MS = 10 * 60 * 1000;

export async function POST(request: Request) {
  try {
    enforceRateLimit(
      `register:${clientIpOf(request)}`,
      REGISTER_LIMIT,
      REGISTER_WINDOW_MS
    );
    const body = await request.json().catch(() => null);
    if (
      !body ||
      typeof body.email !== "string" ||
      typeof body.password !== "string" ||
      (body.inviteToken !== undefined && typeof body.inviteToken !== "string")
    ) {
      throw new HttpError(400, "email and password are required");
    }
    const user = await registerUser({
      email: body.email,
      password: body.password,
      inviteToken: body.inviteToken,
    });
    const { cookieValue, expiresAt } = await startSession(user.id);
    const response = NextResponse.json({ user }, { status: 201 });
    response.cookies.set(
      SESSION_COOKIE_NAME,
      cookieValue,
      sessionCookieOptions(expiresAt)
    );
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
