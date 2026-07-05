import { NextResponse } from "next/server";
import { HttpError } from "@/lib/security/errors";
import { RateLimitError } from "@/lib/security/rateLimit";
import { logger } from "@/lib/logger";

export function handleApiError(error: unknown): NextResponse {
  if (error instanceof HttpError) {
    return NextResponse.json(
      { error: error.message, ...(error.code ? { code: error.code } : {}) },
      {
        status: error.status,
        ...(error instanceof RateLimitError
          ? { headers: { "retry-after": String(error.retryAfterSeconds) } }
          : {}),
      }
    );
  }
  logger.error("Unhandled API error", error);
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}
