import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import { requireAuth } from "@/lib/security/rbac";
import { enforceRateLimit } from "@/lib/security/rateLimit";
import { prepareRestore } from "@/lib/services/restore";

const PREPARE_LIMIT = 15;
const PREPARE_WINDOW_MS = 60 * 1000;

export async function POST(
  request: Request,
  context: { params: Promise<{ gameId: string; userId: string }> }
) {
  try {
    const auth = await requireAuth(request);
    enforceRateLimit(
      `restore-prepare:${auth.user.id}`,
      PREPARE_LIMIT,
      PREPARE_WINDOW_MS
    );
    const { gameId, userId } = await context.params;
    const body = await request.json().catch(() => null);
    if (
      !body ||
      (body.versionId === undefined && body.undoOperationId === undefined) ||
      (body.versionId !== undefined && typeof body.versionId !== "string") ||
      (body.undoOperationId !== undefined &&
        typeof body.undoOperationId !== "string") ||
      (body.fields !== undefined && !Array.isArray(body.fields))
    ) {
      throw new HttpError(400, "versionId or undoOperationId is required");
    }
    const prepared = await prepareRestore(auth, gameId, userId, {
      versionId: body.versionId,
      undoOperationId: body.undoOperationId,
      fields: body.fields,
    });
    return NextResponse.json(prepared);
  } catch (error) {
    return handleApiError(error);
  }
}
