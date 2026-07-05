import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import { requireAuth } from "@/lib/security/rbac";
import { resolvePlayer } from "@/lib/services/players";

export async function POST(
  request: Request,
  context: { params: Promise<{ gameId: string }> }
) {
  try {
    const { user } = await requireAuth(request);
    const { gameId } = await context.params;
    const body = await request.json().catch(() => null);
    if (!body || typeof body.username !== "string") {
      throw new HttpError(400, "username is required");
    }
    const resolved = await resolvePlayer(user, gameId, body.username);
    return NextResponse.json({ resolved });
  } catch (error) {
    return handleApiError(error);
  }
}
