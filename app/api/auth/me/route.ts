import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { hasRecentAuth } from "@/lib/security/session";

export async function GET(request: Request) {
  try {
    const { user, session } = await requireAuth(request);
    return NextResponse.json({
      user,
      reauthActive: hasRecentAuth(session.lastAuthenticatedAt),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
