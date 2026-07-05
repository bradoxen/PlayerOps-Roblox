import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import { requireRole } from "@/lib/security/rbac";
import { saveConfigWithVerification } from "@/lib/services/games";

export async function POST(
  request: Request,
  context: { params: Promise<{ gameId: string }> }
) {
  try {
    const { user } = await requireRole(request, "OWNER");
    const { gameId } = await context.params;
    const body = await request.json().catch(() => null);
    if (
      !body ||
      typeof body.dataStoreName !== "string" ||
      typeof body.keyTemplate !== "string" ||
      typeof body.libraryType !== "string" ||
      typeof body.testUserId !== "string" ||
      (body.scope !== undefined && typeof body.scope !== "string")
    ) {
      throw new HttpError(
        400,
        "dataStoreName, keyTemplate, libraryType, and testUserId are required"
      );
    }
    const result = await saveConfigWithVerification(user.id, gameId, {
      dataStoreName: body.dataStoreName,
      scope: body.scope,
      keyTemplate: body.keyTemplate,
      libraryType: body.libraryType,
      testUserId: body.testUserId,
    });
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
