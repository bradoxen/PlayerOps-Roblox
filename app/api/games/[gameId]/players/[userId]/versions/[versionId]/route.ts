import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { getPlayerEntryVersion } from "@/lib/services/players";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ gameId: string; userId: string; versionId: string }>;
  }
) {
  try {
    const { user } = await requireAuth(request);
    const { gameId, userId, versionId } = await context.params;
    const withDiff =
      new URL(request.url).searchParams.get("withDiff") === "1";
    const entry = await getPlayerEntryVersion(user, gameId, userId, versionId, {
      withDiff,
    });
    return NextResponse.json({ entry });
  } catch (error) {
    return handleApiError(error);
  }
}
