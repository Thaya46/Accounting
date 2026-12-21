import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import type { AuthSession, AuthUser } from "@/lib/auth/session";
import { SUPPORT_ROLE, SUPPORT_STATUSES } from "@/lib/auth/workspace";
import { conflict, forbidden, notFound } from "@/lib/errors";

/**
 * Remote support: a Super Admin opens any workspace with full access, no approval
 * needed. Each visit lasts for the sign-in session and is written to the
 * workspace's own audit log, so its admins can see who came in, when and why.
 */
type Caller = { user: AuthUser; session: Pick<AuthSession, "id"> };
type Meta = { ip: string; userAgent: string };

const actorOf = (user: AuthUser) => ({ id: user.id, name: `${user.name} (${SUPPORT_ROLE})`, email: user.email });

function assertSuperAdmin(user: AuthUser) {
  if (user.platformRole !== "SUPER_ADMIN") throw forbidden("Only the Super Admin can open a workspace for support");
}

/** Opens (or reuses) this session's visit. Members of the workspace go in as themselves. */
export async function openSupportVisit(caller: Caller, workspaceId: string, note: string, meta: Meta): Promise<{ member: boolean }> {
  assertSuperAdmin(caller.user);
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true, status: true } });
  if (!workspace) throw notFound("Workspace not found");
  if (!(SUPPORT_STATUSES as readonly string[]).includes(workspace.status)) throw conflict(`${workspace.name} is archived. Activate it to open it for support.`);
  const member = await prisma.workspaceMembership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: caller.user.id } }, select: { status: true } });
  if (member?.status === "ACTIVE") return { member: true };

  const open = await prisma.supportVisit.findFirst({ where: { sessionId: caller.session.id, workspaceId, userId: caller.user.id, endedAt: null } });
  if (open) return { member: false };
  const text = note.trim().slice(0, 300) || null;
  await prisma.$transaction(async (tx) => {
    const visit = await tx.supportVisit.create({ data: { workspaceId, userId: caller.user.id, sessionId: caller.session.id, note: text } });
    await audit(tx, {
      workspaceId,
      actor: actorOf(caller.user),
      entityType: "WORKSPACE",
      entityId: workspaceId,
      action: "SUPPORT_OPENED",
      reason: text,
      after: { visitId: visit.id, access: "Full access", workspaceStatus: workspace.status },
      ...meta,
    });
  });
  return { member: false };
}

/** Ends this session's visit to the workspace, if one is open. */
export async function endSupportVisit(caller: Caller, workspaceId: string, meta: Meta) {
  assertSuperAdmin(caller.user);
  const open = await prisma.supportVisit.findFirst({ where: { sessionId: caller.session.id, workspaceId, userId: caller.user.id, endedAt: null } });
  if (!open) return false;
  const endedAt = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.supportVisit.update({ where: { id: open.id }, data: { endedAt } });
    await audit(tx, {
      workspaceId,
      actor: actorOf(caller.user),
      entityType: "WORKSPACE",
      entityId: workspaceId,
      action: "SUPPORT_ENDED",
      after: { visitId: open.id, minutes: Math.max(1, Math.round((endedAt.getTime() - open.startedAt.getTime()) / 60000)) },
      ...meta,
    });
  });
  return true;
}

export type SupportVisitRow = { id: string; name: string; email: string; note: string | null; startedAt: string; endedAt: string | null; state: "open" | "ended" | "signed-out"; mine: boolean };

/** Recent visits for the Super Admin console; a visit whose session has ended counts as over. */
export async function supportVisits(workspaceId: string, sessionId: string, take = 8): Promise<SupportVisitRow[]> {
  const now = new Date();
  const rows = await prisma.supportVisit.findMany({
    where: { workspaceId },
    orderBy: { startedAt: "desc" },
    take,
    include: { user: { select: { name: true, email: true } }, session: { select: { revokedAt: true, expiresAt: true, lastSeenAt: true } } },
  });
  return rows.map((v) => {
    const sessionOver = !!v.session.revokedAt || v.session.expiresAt <= now;
    const state = v.endedAt ? "ended" : sessionOver ? "signed-out" : "open";
    const ended = v.endedAt ?? (sessionOver ? (v.session.revokedAt ?? v.session.expiresAt) : null);
    return {
      id: v.id,
      name: v.user.name,
      email: v.user.email,
      note: v.note,
      startedAt: v.startedAt.toISOString(),
      endedAt: ended ? ended.toISOString() : null,
      state,
      mine: v.sessionId === sessionId && state === "open",
    };
  });
}
