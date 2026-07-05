import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/http";
import { requireAuth } from "@/lib/security/rbac";
import { listAuditLog } from "@/lib/services/audit-log";

export async function GET(request: Request) {
  try {
    const { user } = await requireAuth(request);
    const params = new URL(request.url).searchParams;
    const result = await listAuditLog(user, {
      actorId: params.get("actorId") ?? undefined,
      targetUserId: params.get("targetUserId") ?? undefined,
      action: params.get("action") ?? undefined,
      from: params.get("from") ?? undefined,
      to: params.get("to") ?? undefined,
      before: params.get("before") ?? undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
