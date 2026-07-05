import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { getPlayerEntry } from "@/lib/services/players";

export async function GET(
  request: Request,
  context: { params: Promise<{ gameId: string; userId: string }> }
) {
  try {
    const { user } = await requireAuth(request);
    const { gameId, userId } = await context.params;
    const entry = await getPlayerEntry(user, gameId, userId);
    return NextResponse.json({ entry });
  } catch (error) {
    return handleApiError(error);
  }
}
