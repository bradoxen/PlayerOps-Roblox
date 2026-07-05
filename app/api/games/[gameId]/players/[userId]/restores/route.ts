import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { listRestoreOperations } from "@/lib/services/restore";

export async function GET(
  request: Request,
  context: { params: Promise<{ gameId: string; userId: string }> }
) {
  try {
    const { user } = await requireAuth(request);
    const { gameId, userId } = await context.params;
    const operations = await listRestoreOperations(user, gameId, userId);
    return NextResponse.json({ operations });
  } catch (error) {
    return handleApiError(error);
  }
}
