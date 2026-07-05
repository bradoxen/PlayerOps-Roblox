import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireRole } from "@/lib/security/rbac";
import { listGameDataStores } from "@/lib/services/games";

export async function GET(
  request: Request,
  context: { params: Promise<{ gameId: string }> }
) {
  try {
    const { user } = await requireRole(request, "OWNER");
    const { gameId } = await context.params;
    const pageToken =
      new URL(request.url).searchParams.get("pageToken") ?? undefined;
    const result = await listGameDataStores(user.id, gameId, pageToken);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
