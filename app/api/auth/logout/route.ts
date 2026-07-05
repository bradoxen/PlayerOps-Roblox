import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import {
  endSession,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/lib/security/session";

export async function POST(request: Request) {
  try {
    await endSession(request);
    const response = NextResponse.json({ ok: true });
    response.cookies.set(
      SESSION_COOKIE_NAME,
      "",
      sessionCookieOptions(new Date(0))
    );
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
