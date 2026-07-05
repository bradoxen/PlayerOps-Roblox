import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { listPlayerVersions } from "@/lib/services/players";

export async function GET(
  request: Request,
  context: { params: Promise<{ gameId: string; userId: string }> }
) {
  try {
    const { user } = await requireAuth(request);
    const { gameId, userId } = await context.params;
    const pageToken =
      new URL(request.url).searchParams.get("pageToken") ?? undefined;
    const result = await listPlayerVersions(user, gameId, userId, pageToken);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
