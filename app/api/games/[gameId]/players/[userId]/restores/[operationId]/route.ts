import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { getRestoreDetail } from "@/lib/services/restore";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ gameId: string; userId: string; operationId: string }>;
  }
) {
  try {
    const { user } = await requireAuth(request);
    const { gameId, userId, operationId } = await context.params;
    const detail = await getRestoreDetail(user, gameId, userId, operationId);
    return NextResponse.json({ detail });
  } catch (error) {
    return handleApiError(error);
  }
}
