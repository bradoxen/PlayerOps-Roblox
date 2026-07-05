import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireRole } from "@/lib/security/rbac";
import { createInvite, listInvites } from "@/lib/services/invites";

export async function GET(request: Request) {
  try {
    const { user } = await requireRole(request, "OWNER");
    const invites = await listInvites(user.id);
    return NextResponse.json({ invites });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { user } = await requireRole(request, "OWNER");
    const invite = await createInvite(user.id);
    return NextResponse.json({ invite }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
