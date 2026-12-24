/**
 * Leave asked for by employees who sign in. A request changes nothing until whoever runs payroll approves it;
 * approving marks the days on the attendance sheet, and taking it back clears them again.
 */
import type { LeaveRequest } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/auth/rate-limit";
import { addDays, formatDate, isoDate, parseISODate } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { later } from "@/lib/later";
import { balanceKnown, balancesFor, ensureLeave, leaveTypes, workCalendar, writeMarks, type LeaveTypeView } from "./attendance";
import { daysBetween, leaveYear, offDay } from "./leave-rules";
import { payrollSettings, requirePayroll } from "./payroll";
import { peopleWho, requireEmployee, stillHere, tell, tellEmployee, todayFor, type StaffMember } from "./staff";
import type { ServiceCtx } from "./transactions";

export type RequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
const OPEN = ["PENDING", "APPROVED"];
/** How far back leave can be asked for, such as sick days. Older ones are payroll's to record. */
const BACK_DAYS = 90;

const n = (v: number) => String(Math.round(v * 10) / 10);
export const dayWord = (v: number) => `${v === 0.5 ? "half a day" : `${n(v)} ${v === 1 ? "day" : "days"}`}`;
export const spanText = (from: string, to: string) => (from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`);

const view = (r: LeaveRequest & { leaveType: { name: string; code: string } }, today: string) => ({
  id: r.id, type: r.leaveType.name, typeCode: r.leaveType.code, leaveTypeId: r.leaveTypeId, from: isoDate(r.fromDate), to: isoDate(r.toDate), half: r.half, days: Number(r.days), note: r.note,
  status: r.status as RequestStatus, by: r.requestedByName, at: r.createdAt.toISOString(), decidedBy: r.decidedByName, decidedAt: r.decidedAt?.toISOString() ?? null, reason: r.decisionNote,
  /** Theirs to cancel: still waiting, or approved and not begun. */
  open: r.status === "PENDING" || (r.status === "APPROVED" && isoDate(r.fromDate) > today),
});
export type LeaveRequestView = ReturnType<typeof view>;

// ───────────────────────── The employee's side ─────────────────────────

/** Balances, requests and coming holidays, for the employee's own page. */
export async function myLeave(ctx: ServiceCtx, me: StaffMember) {
  const workspaceId = ctx.workspace.id;
  const today = todayFor(ctx);
  await ensureLeave(prisma, workspaceId, today);
  const settings = await payrollSettings(prisma, workspaceId);
  const [types, requests, holidays] = await Promise.all([
    leaveTypes(prisma, workspaceId),
    prisma.leaveRequest.findMany({ where: { workspaceId, employeeId: me.id }, include: { leaveType: { select: { name: true, code: true } } }, orderBy: [{ fromDate: "desc" }, { createdAt: "desc" }], take: 60 }),
    prisma.holiday.findMany({ where: { workspaceId, date: { gte: parseISODate(today), lte: parseISODate(addDays(today, 366)) } }, orderBy: { date: "asc" }, take: 40 }),
  ]);
  const [balances, known] = await Promise.all([balancesFor(prisma, workspaceId, [me], today, settings, types).then((b) => b.get(me.id)), balanceKnown(prisma, workspaceId, [me], settings)]);
  const waiting = (typeId: string) => requests.filter((r) => r.status === "PENDING" && r.leaveTypeId === typeId).reduce((s, r) => s + Number(r.days), 0);
  return {
    today, here: stillHere(me, today), year: leaveYear(today, settings.leaveYearStart),
    calendar: { weeklyOffs: settings.weeklyOffs, altSaturdays: settings.altSaturdays, holidays: holidays.map((h) => ({ date: isoDate(h.date), name: h.name })) },
    types: types.filter((t) => t.isActive).map((t) => {
      const b = balances?.get(t.id);
      return { id: t.id, code: t.code, name: t.name, paid: t.paid, tracked: t.accrual !== "NONE" && known(me, t), countOffs: t.countOffs, balance: b?.balance ?? 0, planned: b?.planned ?? 0, waiting: waiting(t.id), taken: b?.years[b.years.length - 1]?.taken ?? 0 };
    }),
    requests: requests.map((r) => view(r, today)),
    earliest: [isoDate(me.joinDate), addDays(today, -BACK_DAYS)].sort()[1], latest: me.leaveDate && isoDate(me.leaveDate) < addDays(today, 366) ? isoDate(me.leaveDate) : addDays(today, 366),
  };
}
export type MyLeave = Awaited<ReturnType<typeof myLeave>>;

export const leaveRequestInput = z.object({
  leaveTypeId: z.string().min(1).max(40),
  from: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/),
  half: z.boolean(),
  note: z.string().trim().max(200).optional().default(""),
});

/** The days of leave in a span: weekly offs and holidays don't count unless this kind of leave runs across them. */
async function leaveDays(db: Tx | typeof prisma, workspaceId: string, type: LeaveTypeView, from: string, to: string) {
  const calendar = await workCalendar(db, workspaceId, await payrollSettings(prisma, workspaceId), from, to);
  return daysBetween(from, to).filter((d) => type.countOffs || !offDay(d, calendar));
}

export async function requestLeave(ctx: ServiceCtx, raw: z.input<typeof leaveRequestInput>) {
  const me = await requireEmployee(ctx);
  const v = leaveRequestInput.parse(raw);
  const to = v.to || v.from;
  const workspaceId = ctx.workspace.id;
  const today = todayFor(ctx);
  if (!stillHere(me, today)) throw forbidden("Leave can only be asked for while you work here.");
  if (to < v.from) throw badRequest("The last day is before the first.");
  if (v.half && to !== v.from) throw badRequest("Half a day is for one day: give the same first and last day.");
  if (v.from < addDays(today, -BACK_DAYS)) throw badRequest(`Leave more than ${BACK_DAYS} days back is recorded by whoever runs payroll. Ask them.`);
  if (to > addDays(today, 366)) throw badRequest("That is more than a year ahead.");
  if (v.from < isoDate(me.joinDate)) throw badRequest(`You joined on ${formatDate(isoDate(me.joinDate))}.`);
  if (me.leaveDate && to > isoDate(me.leaveDate)) throw badRequest(`Your last day here is ${formatDate(isoDate(me.leaveDate))}.`);
  const limit = await rateLimit(`leave-request:${me.id}`, 30, 3600);
  if (!limit.allowed) throw conflict("That's a lot of requests in an hour. Please try again later.");
  await ensureLeave(prisma, workspaceId, today);
  const types = await leaveTypes(prisma, workspaceId);
  const type = types.find((t) => t.id === v.leaveTypeId && t.isActive);
  if (!type) throw badRequest("Choose the kind of leave.");

  const made = await prisma.$transaction(async (tx) => {
    // One at a time for each employee, so two requests sent together can't both take the same days.
    await tx.$queryRaw`SELECT id FROM employees WHERE id = ${me.id} FOR UPDATE`;
    const range = { lte: parseISODate(to) };
    const clash = await tx.leaveRequest.findFirst({ where: { employeeId: me.id, status: { in: OPEN }, fromDate: range, toDate: { gte: parseISODate(v.from) } } });
    if (clash) throw conflict(`You already asked for leave for ${spanText(isoDate(clash.fromDate), isoDate(clash.toDate))}. Cancel that request first if this one replaces it.`);
    const days = await leaveDays(tx, workspaceId, type, v.from, to);
    if (!days.length) throw badRequest("Those days are all weekly offs or holidays, so no leave is needed.");
    const marked = await tx.attendanceDay.findFirst({ where: { employeeId: me.id, leave: { gt: 0 }, date: { in: days.map(parseISODate) } }, orderBy: { date: "asc" } });
    if (marked) throw conflict(`You are already on leave on ${formatDate(isoDate(marked.date))}.`);
    const count = days.length * (v.half ? 0.5 : 1);
    const row = await tx.leaveRequest.create({
      data: { workspaceId, employeeId: me.id, leaveTypeId: type.id, fromDate: parseISODate(v.from), toDate: parseISODate(to), half: v.half, days: count, note: v.note || null, requestedById: ctx.user.id, requestedByName: ctx.actor.name },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "LEAVE_REQUEST", entityId: row.id, action: "LEAVE_REQUESTED", after: { employee: me.name, leave: type.name, from: formatDate(v.from), to: formatDate(to), days: count, ...(v.note ? { note: v.note } : {}) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { id: row.id, days: count };
  });

  const span = spanText(v.from, to);
  later(async () => tell(ctx.workspace, await peopleWho(workspaceId, ["PAYROLL_MANAGE"], ctx.user.id), {
    subject: `${me.name} asks for leave: ${span}`, button: "Approve or refuse", path: "/payroll/attendance/requests",
    lines: [`${me.name} asks for ${type.name.toLowerCase()} for ${span} (${dayWord(made.days)}).`, ...(v.note ? [`Their note: ${v.note}`] : [])],
  }));
  return { ...made, type: type.name, from: v.from, to };
}

/** Clears the days a request marked: only leave of its own kind, never what payroll recorded beside it. */
async function clearMarks(tx: Tx, ctx: ServiceCtx, r: LeaveRequest) {
  const marks = await tx.attendanceDay.findMany({ where: { employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, date: { gte: r.fromDate, lte: r.toDate } } });
  if (marks.length) await writeMarks(tx, ctx, marks.map((m) => ({ employeeId: r.employeeId, date: isoDate(m.date), leaveTypeId: null, leave: 0, absent: Number(m.absent), note: Number(m.absent) ? m.note : null })));
}

async function lockRequest(tx: Tx, workspaceId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM leave_requests WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const r = await tx.leaveRequest.findFirst({ where: { id, workspaceId }, include: { leaveType: { select: { name: true } }, employee: { select: { name: true, userId: true } } } });
  if (!r) throw notFound("That request isn't here any more. Reload the page.");
  return r;
}

/** The employee takes a request back: one that waits, or approved leave that hasn't begun. */
export async function cancelRequest(ctx: ServiceCtx, id: string) {
  const me = await requireEmployee(ctx);
  const workspaceId = ctx.workspace.id;
  const today = todayFor(ctx);
  const done = await prisma.$transaction(async (tx) => {
    const r = await lockRequest(tx, workspaceId, id);
    if (r.employeeId !== me.id) throw notFound("That request isn't here any more. Reload the page.");
    const from = isoDate(r.fromDate);
    if (r.status !== "PENDING" && !(r.status === "APPROVED" && from > today)) throw conflict(r.status === "APPROVED" ? "This leave has already begun. Ask whoever runs payroll to change it." : "That request is already closed.");
    if (r.status === "APPROVED") await clearMarks(tx, ctx, r);
    await tx.leaveRequest.update({ where: { id }, data: { status: "CANCELLED" } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "LEAVE_REQUEST", entityId: id, action: "LEAVE_REQUEST_CANCELLED", before: { status: r.status }, after: { employee: me.name, leave: r.leaveType.name, from: formatDate(from), to: formatDate(isoDate(r.toDate)) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { approved: r.status === "APPROVED", type: r.leaveType.name, span: spanText(from, isoDate(r.toDate)) };
  }, { timeout: 60000 });
  if (done.approved) {
    later(async () => tell(ctx.workspace, await peopleWho(workspaceId, ["PAYROLL_MANAGE"], ctx.user.id), {
      subject: `${me.name} took back their leave: ${done.span}`, button: "See leave requests", path: "/payroll/attendance/requests", lines: [`${me.name} no longer needs the ${done.type.toLowerCase()} approved for ${done.span}. Those days are cleared on the attendance sheet.`],
    }));
  }
  return done;
}

// ───────────────────────── Payroll's side ─────────────────────────

export const leaveRequestsWaiting = (workspaceId: string) => prisma.leaveRequest.count({ where: { workspaceId, status: "PENDING" } });

/** What waits, with what they have left and who else is away then; and what was decided lately. */
export async function leaveRequests(ctx: ServiceCtx) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const today = todayFor(ctx);
  const include = { leaveType: { select: { name: true, code: true } }, employee: { select: { id: true, code: true, name: true, department: true, joinDate: true, leaveDate: true, userId: true } } };
  const [pending, decided] = await Promise.all([
    prisma.leaveRequest.findMany({ where: { workspaceId, status: "PENDING" }, include, orderBy: [{ fromDate: "asc" }, { createdAt: "asc" }], take: 200 }),
    prisma.leaveRequest.findMany({ where: { workspaceId, status: { not: "PENDING" } }, include, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  const settings = await payrollSettings(prisma, workspaceId);
  const types = await leaveTypes(prisma, workspaceId);
  const first = pending.reduce<Date | null>((d, r) => (!d || r.fromDate < d ? r.fromDate : d), null);
  const last = pending.reduce<Date | null>((d, r) => (!d || r.toDate > d ? r.toDate : d), null);
  const away = first && last ? await prisma.attendanceDay.findMany({ where: { workspaceId, leave: { gt: 0 }, date: { gte: first, lte: last } }, select: { employeeId: true, date: true, employee: { select: { name: true, department: true } } } }) : [];
  // Balances as they will stand on the last day asked for; the same day is worked out once for everyone who needs it.
  const days = [...new Set(pending.map((r) => [isoDate(r.toDate), today].sort()[1]))];
  const people = [...new Map(pending.map((r) => [r.employeeId, r.employee])).values()];
  const known = await balanceKnown(prisma, workspaceId, people, settings);
  const asOf = new Map(await Promise.all(days.map(async (d) => [d, await balancesFor(prisma, workspaceId, people, d, settings, types)] as const)));
  return {
    today,
    pending: pending.map((r) => {
      const from = isoDate(r.fromDate), to = isoDate(r.toDate);
      const others = new Map(away.filter((a) => a.employeeId !== r.employeeId && isoDate(a.date) >= from && isoDate(a.date) <= to).map((a) => [a.employeeId, a.employee]));
      const type = types.find((t) => t.id === r.leaveTypeId)!, unopened = type.accrual !== "NONE" && !known(r.employee, type);
      const balance = unopened ? null : (asOf.get([to, today].sort()[1])?.get(r.employeeId)?.get(r.leaveTypeId)?.balance ?? null);
      return {
        ...view(r, today), employee: { id: r.employee.id, name: r.employee.name, code: r.employee.code, department: r.employee.department },
        balance, unopened, left: balance === null ? null : balance - Number(r.days),
        away: [...others.values()].sort((a, b) => Number(b.department === r.employee.department) - Number(a.department === r.employee.department) || a.name.localeCompare(b.name)).map((e) => e.name),
        own: r.employee.userId === ctx.user.id && !ctx.membership.isAdmin,
      };
    }),
    decided: decided.map((r) => ({ ...view(r, today), employee: { id: r.employee.id, name: r.employee.name, code: r.employee.code, department: r.employee.department } })),
  };
}

const notOwn = (ctx: ServiceCtx, userId: string | null) => {
  if (userId === ctx.user.id && !ctx.membership.isAdmin) throw forbidden("You can't decide on your own leave. Someone else who runs payroll must.");
};

export async function decideLeave(ctx: ServiceCtx, id: string, approve: boolean, reason: string) {
  requirePayroll(ctx);
  const why = reason.trim().slice(0, 200);
  if (!approve && why.length < 3) throw badRequest("Give a reason, so they know why.");
  const workspaceId = ctx.workspace.id;
  const done = await prisma.$transaction(async (tx) => {
    const r = await lockRequest(tx, workspaceId, id);
    if (r.status !== "PENDING") throw conflict("Someone already decided on this request. Reload the page.");
    notOwn(ctx, r.employee.userId);
    const from = isoDate(r.fromDate), to = isoDate(r.toDate);
    const size = r.half ? 0.5 : 1;
    let days = Number(r.days);
    if (approve) {
      const type = (await leaveTypes(tx, workspaceId)).find((t) => t.id === r.leaveTypeId)!;
      // Counted again: holidays may have been added since they asked.
      const wanted = await leaveDays(tx, workspaceId, type, from, to);
      if (!wanted.length) throw badRequest("Those days are all weekly offs or holidays now, so no leave is needed. Refuse the request with that reason.");
      const marks = new Map((await tx.attendanceDay.findMany({ where: { employeeId: r.employeeId, date: { gte: r.fromDate, lte: r.toDate } } })).map((m) => [isoDate(m.date), m]));
      const other = wanted.find((d) => { const m = marks.get(d); return m && Number(m.leave) > 0 && m.leaveTypeId !== r.leaveTypeId; });
      if (other) throw conflict(`${r.employee.name} already has other leave marked on ${formatDate(other)}. Clear it on the attendance sheet first, or refuse this request.`);
      await writeMarks(tx, ctx, wanted.map((date) => {
        const m = marks.get(date);
        const leave = Math.max(size, m ? Number(m.leave) : 0);
        // Leave takes the place of an absence marked for the same part of the day.
        return { employeeId: r.employeeId, date, leaveTypeId: r.leaveTypeId, leave, absent: Math.min(m ? Number(m.absent) : 0, 1 - leave), note: r.note };
      }));
      days = wanted.length * size;
    }
    await tx.leaveRequest.update({ where: { id }, data: { status: approve ? "APPROVED" : "REJECTED", days, decidedById: ctx.actor.id, decidedByName: ctx.actor.name, decidedAt: new Date(), decisionNote: why || null } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "LEAVE_REQUEST", entityId: id, action: approve ? "LEAVE_APPROVED" : "LEAVE_REFUSED", reason: why || null, after: { employee: r.employee.name, leave: r.leaveType.name, from: formatDate(from), to: formatDate(to), days }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { employeeId: r.employeeId, name: r.employee.name, type: r.leaveType.name, span: spanText(from, to), days };
  }, { timeout: 60000 });
  later(() => tellEmployee(ctx.workspace, done.employeeId, {
    subject: approve ? `Your leave is approved: ${done.span}` : `Your leave was not approved: ${done.span}`, button: "See your leave", path: "/me/leave",
    lines: [approve ? `${ctx.actor.name} approved your ${done.type.toLowerCase()} for ${done.span} (${dayWord(done.days)}).` : `${ctx.actor.name} could not approve your ${done.type.toLowerCase()} for ${done.span}.`, ...(why ? [`${approve ? "Note" : "Reason"}: ${why}`] : [])],
  }));
  return done;
}

/** Payroll takes approved leave back, before or after it was taken: the days are cleared on the attendance sheet. */
export async function undoLeave(ctx: ServiceCtx, id: string, reason: string) {
  requirePayroll(ctx);
  const why = reason.trim().slice(0, 200);
  if (why.length < 3) throw badRequest("Give a reason, so they know why.");
  const workspaceId = ctx.workspace.id;
  const done = await prisma.$transaction(async (tx) => {
    const r = await lockRequest(tx, workspaceId, id);
    if (r.status !== "APPROVED") throw conflict("Only approved leave can be taken back. Reload the page.");
    notOwn(ctx, r.employee.userId);
    await clearMarks(tx, ctx, r);
    await tx.leaveRequest.update({ where: { id }, data: { status: "CANCELLED", decidedById: ctx.actor.id, decidedByName: ctx.actor.name, decidedAt: new Date(), decisionNote: why } });
    const span = spanText(isoDate(r.fromDate), isoDate(r.toDate));
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "LEAVE_REQUEST", entityId: id, action: "LEAVE_TAKEN_BACK", reason: why, after: { employee: r.employee.name, leave: r.leaveType.name, days: span }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { employeeId: r.employeeId, name: r.employee.name, type: r.leaveType.name, span };
  }, { timeout: 60000 });
  later(() => tellEmployee(ctx.workspace, done.employeeId, {
    subject: `Your leave was taken back: ${done.span}`, button: "See your leave", path: "/me/leave", lines: [`${ctx.actor.name} took back the ${done.type.toLowerCase()} approved for ${done.span}.`, `Reason: ${why}`],
  }));
  return done;
}
