import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  startSession,
} from "@/lib/security/session";
import { clientIpOf, enforceRateLimit } from "@/lib/security/rateLimit";
import { loginUser } from "@/lib/services/auth";

const LOGIN_LIMIT = 10;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;

export async function POST(request: Request) {
  try {
    enforceRateLimit(
      `login:${clientIpOf(request)}`,
      LOGIN_LIMIT,
      LOGIN_WINDOW_MS
    );
    const body = await request.json().catch(() => null);
    if (
      !body ||
      typeof body.email !== "string" ||
      typeof body.password !== "string"
    ) {
      throw new HttpError(400, "email and password are required");
    }
    const user = await loginUser({
      email: body.email,
      password: body.password,
    });
    const { cookieValue, expiresAt } = await startSession(user.id);
    const response = NextResponse.json({ user });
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
