import { randomBytes } from "node:crypto";
import type { Invite } from "@prisma/client";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type InviteView = {
  id: string;
  token: string;
  registerPath: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
};

function toInviteView(invite: Invite): InviteView {
  return {
    id: invite.id,
    token: invite.token,
    registerPath: `/register?invite=${invite.token}`,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    usedAt: invite.usedAt,
  };
}

export async function createInvite(ownerId: string): Promise<InviteView> {
  const invite = await prisma.invite.create({
    data: {
      token: randomBytes(24).toString("base64url"),
      createdById: ownerId,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    },
  });
  // Details deliberately exclude the invite token.
  await recordAuditEvent({
    actorId: ownerId,
    action: "invite.created",
    details: { inviteId: invite.id, expiresAt: invite.expiresAt.toISOString() },
  });
  return toInviteView(invite);
}

export async function listInvites(ownerId: string): Promise<InviteView[]> {
  const invites = await prisma.invite.findMany({
    where: { createdById: ownerId },
    orderBy: { createdAt: "desc" },
  });
  return invites.map(toInviteView);
}
