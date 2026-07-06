import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import { requireAuth } from "@/lib/security/rbac";
import { enforceRateLimit } from "@/lib/security/rateLimit";
import { requireRecentAuth } from "@/lib/security/session";
import { executeRestore } from "@/lib/services/restore";

const EXECUTE_LIMIT = 5;
const EXECUTE_WINDOW_MS = 60 * 1000;

export async function POST(
  request: Request,
  context: { params: Promise<{ gameId: string; userId: string }> }
) {
  try {
    const auth = await requireAuth(request);
    enforceRateLimit(
      `restore-execute:${auth.user.id}`,
      EXECUTE_LIMIT,
      EXECUTE_WINDOW_MS
    );
    // Fail fast before any side effects; the pipeline re-checks in CONFIRM.
    requireRecentAuth(auth.session);
    const { gameId, userId } = await context.params;
    const body = await request.json().catch(() => null);
    if (
      !body ||
      typeof body.confirmToken !== "string" ||
      typeof body.idempotencyKey !== "string" ||
      (body.versionId === undefined && body.undoOperationId === undefined) ||
      (body.versionId !== undefined && typeof body.versionId !== "string") ||
      (body.undoOperationId !== undefined &&
        typeof body.undoOperationId !== "string") ||
      (body.fields !== undefined && !Array.isArray(body.fields))
    ) {
      throw new HttpError(
        400,
        "confirmToken, idempotencyKey, and versionId or undoOperationId are required"
      );
    }
    const result = await executeRestore(auth, gameId, userId, {
      versionId: body.versionId,
      undoOperationId: body.undoOperationId,
      fields: body.fields,
      confirmToken: body.confirmToken,
      idempotencyKey: body.idempotencyKey,
    });
    return NextResponse.json({ result });
  } catch (error) {
    return handleApiError(error);
  }
}
