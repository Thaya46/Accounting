/**
 * Employees who sign in: which employee a signed-in person is, and giving or taking away a login. A login
 * opens only their own payslips, leave and expense claims; anything more comes from their role as before.
 */
import { cache } from "react";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isoDate, todayInTimeZone } from "@/lib/dates";
import { env } from "@/lib/env";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { sendEmail } from "@/lib/email/send";
import { staffEmail } from "@/lib/email/templates";
import type { PermissionKey } from "@/lib/permissions";
import { SYSTEM_ROLES } from "@/lib/permissions";
import type { AdminCtx } from "@/lib/workspace-admin/common";
import { inviteMember, updateMember } from "@/lib/workspace-admin/members";
import { requirePayroll } from "./payroll";
import type { ServiceCtx } from "./transactions";

export const EMPLOYEE_ROLE = "Employee";

/** The employee a person signs in as here, or null. Once per page, however many parts of it ask. */
export const employeeOf = cache((workspaceId: string, userId: string) => prisma.employee.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } }));
export type StaffMember = NonNullable<Awaited<ReturnType<typeof employeeOf>>>;

export async function requireEmployee(ctx: ServiceCtx): Promise<StaffMember> {
  const me = await employeeOf(ctx.workspace.id, ctx.user.id);
  if (!me) throw forbidden("Your login isn't linked to an employee record. Ask whoever runs payroll to link it.");
  return me;
}

/** Someone who has left keeps their payslips, but can't ask for leave. */
export const stillHere = (e: { isActive: boolean; leaveDate: Date | null }, today: string) => e.isActive && (!e.leaveDate || isoDate(e.leaveDate) >= today);

// ───────────────────────── Giving and taking away logins ─────────────────────────

export type LoginState = { state: "ACTIVE" | "INVITED" | "CLOSED"; name: string; email: string; role: string | null; membershipId: string | null };

/** How each employee with a login stands: working, invited but not signed in yet, or closed on the Users page. */
export async function employeeLogins(workspaceId: string): Promise<Map<string, LoginState>> {
  const people = await prisma.employee.findMany({
    where: { workspaceId, userId: { not: null } },
    select: { id: true, user: { select: { name: true, email: true, status: true, memberships: { where: { workspaceId }, select: { id: true, status: true, role: { select: { name: true } } } } } } },
  });
  return new Map(people.flatMap((e) => {
    if (!e.user) return [];
    const m = e.user.memberships[0];
    const state = !m || m.status === "DISABLED" || e.user.status === "DISABLED" ? "CLOSED" as const : m.status === "INVITED" ? "INVITED" as const : "ACTIVE" as const;
    return [[e.id, { state, name: e.user.name, email: e.user.email, role: m?.role.name ?? null, membershipId: m?.id ?? null }] as const];
  }));
}

/** The role without any permissions of its own, made the first time an older workspace needs it. */
async function employeeRole(tx: Tx, workspaceId: string) {
  const found = await tx.role.findFirst({ where: { workspaceId, isSystem: true, name: { startsWith: EMPLOYEE_ROLE }, permissions: { none: {} }, isAdmin: false } });
  if (found) return found;
  let name = EMPLOYEE_ROLE;
  for (let n = 2; await tx.role.findFirst({ where: { workspaceId, name: { equals: name, mode: "insensitive" } }, select: { id: true } }); n++) name = `${EMPLOYEE_ROLE} login${n > 2 ? ` ${n - 1}` : ""}`;
  return tx.role.create({ data: { workspaceId, name, description: SYSTEM_ROLES.find((r) => r.name === EMPLOYEE_ROLE)!.description, isAdmin: false, isSystem: true } });
}

const loginInput = z.object({ email: z.string().trim().toLowerCase().max(160).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "email") });

/**
 * Gives an employee a login. Someone who already signs in here with that email is linked as they are;
 * anyone else is invited with the Employee role, which shows them nothing but their own pages.
 */
export async function giveLogin(ctx: AdminCtx, employeeId: string, raw: z.input<typeof loginInput>) {
  requirePayroll(ctx);
  const { email } = loginInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const employee = await prisma.employee.findFirst({ where: { id: employeeId, workspaceId }, include: { user: { select: { name: true, email: true } } } });
  if (!employee) throw notFound("That employee isn't in this workspace.");
  if (employee.user) throw conflict(`${employee.name} already signs in as ${employee.user.email}.`);
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, name: true, platformRole: true, status: true, passwordHash: true, memberships: { where: { workspaceId }, select: { id: true, status: true, role: { select: { name: true } } } } } });
  if (user?.platformRole === "SUPER_ADMIN") throw badRequest("That email belongs to the site's own administrator and can't be an employee's login.");
  const other = user && (await prisma.employee.findUnique({ where: { workspaceId_userId: { workspaceId, userId: user.id } }, select: { name: true } }));
  if (other) throw conflict(`${email} is already ${other.name}'s login.`);
  const member = user?.memberships[0];

  let how: "LINKED" | "INVITED" | "REOPENED" = "LINKED";
  let delivery: { status: string; error?: string } | null = null;
  if (!member || member.status === "DISABLED") {
    if (!ctx.permissions.has("USERS_MANAGE")) throw forbidden(member ? `${email} was closed on the Users page. Someone who manages users must open it again first.` : "Inviting someone needs the Manage users permission. Ask a Workspace Admin, or use the email of someone who already signs in here.");
    // An access someone closed on purpose is opened again there, with whatever role it had. Only an employee-only login is simple enough to open here.
    const role = await prisma.$transaction((tx) => employeeRole(tx, workspaceId));
    if (member && member.role.name !== role.name) throw conflict(`${user!.name}'s access as ${member.role.name} was closed on the Users page. Open it again there first.`);
    if (user?.status === "DISABLED") throw badRequest(`${email} is closed on the whole site. Contact the site's administrator.`);
    if (member && user!.status === "ACTIVE" && user!.passwordHash) {
      await updateMember(ctx, member.id, { action: "reactivate", reason: `Login for ${employee.name}` });
      how = "REOPENED";
    } else {
      // Not here before, or they never accepted: a fresh invitation.
      ({ delivery } = (await inviteMember(ctx, { name: employee.name, email, employeeId: employee.code, department: employee.department, roleId: role.id, permissionKeys: [] }))!);
      how = "INVITED";
    }
  }
  const person = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true, name: true } });
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.employee.updateMany({ where: { id: employeeId, workspaceId, userId: null }, data: { userId: person.id, ...(employee.email ? {} : { email }) } });
    if (!count) throw conflict(`${employee.name} was just given a login. Reload the page.`);
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: employeeId, action: "LOGIN_GIVEN", after: { employee: employee.name, login: email, how: how.toLowerCase() }, ip: ctx.meta.ip, userAgent: ctx.meta.userAgent });
  });
  return { name: employee.name, email, how, delivery, waiting: how === "LINKED" && member?.status === "INVITED" };
}

/** Takes the login off an employee. One that was only for being an employee is closed as well. */
export async function removeLogin(ctx: AdminCtx, employeeId: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const employee = await prisma.employee.findFirst({ where: { id: employeeId, workspaceId }, include: { user: { select: { id: true, email: true, memberships: { where: { workspaceId }, select: { id: true, status: true, role: { select: { isAdmin: true, _count: { select: { permissions: true } } } }, _count: { select: { permissions: true } } } } } } } });
  if (!employee?.user) throw notFound("That employee has no login. Reload the page.");
  await prisma.$transaction(async (tx) => {
    await tx.employee.update({ where: { id: employeeId }, data: { userId: null } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: employeeId, action: "LOGIN_REMOVED", before: { employee: employee.name, login: employee.user!.email }, ip: ctx.meta.ip, userAgent: ctx.meta.userAgent });
  });
  const m = employee.user.memberships[0];
  const onlyEmployee = m && !m.role.isAdmin && !m.role._count.permissions && !m._count.permissions;
  let closed = false;
  if (onlyEmployee && m.status !== "DISABLED" && ctx.permissions.has("USERS_MANAGE") && employee.user.id !== ctx.user.id) {
    await updateMember(ctx, m.id, { action: "disable", reason: `Login taken off ${employee.name}` });
    closed = true;
  }
  return { name: employee.name, email: employee.user.email, closed };
}

// ───────────────────────── Emails between employees and the office ─────────────────────────

/** Active members who hold all of these permissions, by role or on their own. Workspace Admins hold every one. */
export async function peopleWho(workspaceId: string, permissions: PermissionKey[], not?: string | null, max = 10) {
  const members = await prisma.workspaceMembership.findMany({
    where: {
      workspaceId, status: "ACTIVE", user: { status: "ACTIVE", ...(not ? { id: { not } } : {}) },
      OR: [{ role: { isAdmin: true } }, { AND: permissions.map((key) => ({ OR: [{ role: { permissions: { some: { permission: { key } } } } }, { permissions: { some: { permission: { key } } } }] })) }],
    },
    select: { user: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: "asc" }, take: max,
  });
  return members.map((m) => m.user);
}

export type StaffMessage = { subject: string; lines: string[]; button: string; /** Under /w/<workspace>. */ path: string };

/** The same short message to several people. Never fails: the screen shows the same news. */
export async function tell(ws: { id: string; companyName: string }, people: { id: string; name: string; email: string }[], m: StaffMessage) {
  const company = ws.companyName.slice(0, 120);
  await Promise.all(people.map((p) => {
    const mail = staffEmail({ company, name: p.name, subject: m.subject, lines: m.lines, button: m.button, url: `${env.appUrl}/w/${ws.id}${m.path}` });
    return sendEmail({ to: p.email, toName: p.name, ...mail, template: "STAFF_UPDATE", workspaceId: ws.id, userId: p.id, senderName: company.slice(0, 70) }).catch(() => null);
  }));
}

/** Tells an employee something, if they have a working login here. */
export async function tellEmployee(ws: { id: string; companyName: string }, employeeId: string, m: StaffMessage) {
  const e = await prisma.employee.findFirst({ where: { id: employeeId, workspaceId: ws.id, user: { status: "ACTIVE", memberships: { some: { workspaceId: ws.id, status: "ACTIVE" } } } }, select: { name: true, user: { select: { id: true, email: true } } } });
  if (e?.user) await tell(ws, [{ id: e.user.id, name: e.name, email: e.user.email }], m);
}

export const todayFor = (ctx: ServiceCtx) => todayInTimeZone(ctx.workspace.timeZone);
