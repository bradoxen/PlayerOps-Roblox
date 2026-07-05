import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { HttpError } from "@/lib/security/errors";
import { requireRole } from "@/lib/security/rbac";
import { connectGame, listGames } from "@/lib/services/games";

export async function GET(request: Request) {
  try {
    const { user } = await requireRole(request, "OWNER");
    const games = await listGames(user.id);
    return NextResponse.json({ games });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { user } = await requireRole(request, "OWNER");
    const body = await request.json().catch(() => null);
    if (
      !body ||
      typeof body.name !== "string" ||
      typeof body.universeId !== "string" ||
      typeof body.apiKey !== "string"
    ) {
      throw new HttpError(400, "name, universeId, and apiKey are required");
    }
    const game = await connectGame(user.id, {
      name: body.name,
      universeId: body.universeId,
      apiKey: body.apiKey,
    });
    return NextResponse.json({ game }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
