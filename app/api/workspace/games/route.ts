import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { listAccessibleGames } from "@/lib/services/players";

export async function GET(request: Request) {
  try {
    const { user } = await requireAuth(request);
    const games = await listAccessibleGames(user);
    return NextResponse.json({ games });
  } catch (error) {
    return handleApiError(error);
  }
}
