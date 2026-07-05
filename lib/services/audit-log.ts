import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/security/errors";

const PAGE_SIZE = 50;
const KNOWN_ACTION_PATTERN = /^[a-z_.]{1,64}$/;

type Requester = { id: string; workspaceOwnerId: string | null };

export type AuditEntryView = {
  id: string;
  action: string;
  createdAt: Date;
  actorId: string;
  actorEmail: string | null;
  gameId: string | null;
  gameName: string | null;
  targetUserId: string | null;
  details: unknown;
};

export type AuditFilters = {
  actorId?: string;
  targetUserId?: string;
  action?: string;
  from?: string;
  to?: string;
  before?: string;
};

function parseDate(value: string | undefined, label: string): Date | undefined {
  if (value === undefined) {
    return undefined;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, `${label} is not a valid date`);
  }
  return date;
}

/**
 * Workspace-scoped audit view for both roles: rows for the workspace's
 * games, plus game-less rows (staff lifecycle) by workspace members.
 */
export async function listAuditLog(
  user: Requester,
  filters: AuditFilters
): Promise<{
  entries: AuditEntryView[];
  actors: Array<{ id: string; email: string }>;
  nextBefore: string | null;
}> {
  const workspaceOwnerId = user.workspaceOwnerId ?? user.id;
  if (filters.targetUserId !== undefined && !/^\d+$/.test(filters.targetUserId)) {
    throw new HttpError(400, "Player filter must be a numeric UserId");
  }
  if (filters.action !== undefined && !KNOWN_ACTION_PATTERN.test(filters.action)) {
    throw new HttpError(400, "Invalid action filter");
  }
  const from = parseDate(filters.from, "from");
  const to = parseDate(filters.to, "to");
  const before = parseDate(filters.before, "before");

  const [games, members] = await Promise.all([
    prisma.game.findMany({
      where: { ownerId: workspaceOwnerId },
      select: { id: true, name: true },
    }),
    prisma.user.findMany({
      where: {
        OR: [{ id: workspaceOwnerId }, { workspaceOwnerId }],
      },
      select: { id: true, email: true },
    }),
  ]);
  const gameNames = new Map(games.map((game) => [game.id, game.name]));
  const memberEmails = new Map(members.map((member) => [member.id, member.email]));

  const scope: Prisma.AuditLogWhereInput = {
    OR: [
      { gameId: { in: games.map((game) => game.id) } },
      {
        gameId: null,
        actorId: { in: members.map((member) => member.id) },
      },
    ],
  };
  const where: Prisma.AuditLogWhereInput = {
    AND: [
      scope,
      ...(filters.actorId ? [{ actorId: filters.actorId }] : []),
      ...(filters.targetUserId
        ? [{ targetUserId: BigInt(filters.targetUserId) }]
        : []),
      ...(filters.action ? [{ action: filters.action }] : []),
      ...(from ? [{ createdAt: { gte: from } }] : []),
      ...(to ? [{ createdAt: { lte: to } }] : []),
      ...(before ? [{ createdAt: { lt: before } }] : []),
    ],
  };

  const rows = await prisma.auditLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: PAGE_SIZE,
  });

  const entries = rows.map((row) => ({
    id: row.id,
    action: row.action,
    createdAt: row.createdAt,
    actorId: row.actorId,
    actorEmail: memberEmails.get(row.actorId) ?? null,
    gameId: row.gameId,
    gameName: row.gameId ? (gameNames.get(row.gameId) ?? null) : null,
    targetUserId: row.targetUserId === null ? null : String(row.targetUserId),
    details: row.detailsJson,
  }));

  return {
    entries,
    actors: members,
    nextBefore:
      rows.length === PAGE_SIZE
        ? rows[rows.length - 1].createdAt.toISOString()
        : null,
  };
}
