import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { redactForLog } from "@/lib/logger";

export type AuditAction =
  | "game.connected"
  | "config.updated"
  | "config.keys_searched"
  | "invite.created"
  | "staff.joined"
  | "player.lookup"
  | "player.viewed"
  | "player.version_viewed"
  | "restore.prepared"
  | "restore.started"
  | "restore.backup_created"
  | "restore.confirmed"
  | "restore.written"
  | "restore.verified"
  | "restore.failed"
  | "restore.undone"
  | "restore.detail_viewed";

/**
 * Appends an audit log entry. This module exposes create only; AuditLog
 * rows are never updated or deleted anywhere in the codebase.
 */
export async function recordAuditEvent(event: {
  actorId: string;
  action: AuditAction;
  gameId?: string;
  targetUserId?: bigint;
  details?: Record<string, unknown>;
}): Promise<void> {
  await prisma.auditLog.create({
    data: {
      actorId: event.actorId,
      action: event.action,
      gameId: event.gameId,
      targetUserId: event.targetUserId,
      detailsJson: event.details
        ? (redactForLog(event.details) as Prisma.InputJsonValue)
        : undefined,
    },
  });
}
