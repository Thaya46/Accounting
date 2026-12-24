/**
 * Attendance and leave: the month's attendance sheet, leave recorded over a range of days, each employee's
 * leave balances, holidays and the kinds of leave. Only days someone was not at work are stored. Days without
 * pay go into the month's pay run by themselves.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { dec } from "@/lib/money";
import { addDays, formatDate, isoDate, parseISODate, startOfMonth, todayInTimeZone } from "@/lib/dates";
import type { ServiceCtx } from "./transactions";
import { daysWithoutPay, ensurePayroll, isMonth, monthLabel, monthPosted, nextMonth, onRolls, payrollSettings, requirePayroll, syncDraft, type PayrollSettingsView } from "./payroll";
import { monthRange } from "./payroll-rules";
import { daysBetween, leaveBalance, leaveYear, offDay, workingDayCounter, type Accrual, type DayMark, type LeaveBalance, type WorkCalendar } from "./leave-rules";

type Db = Tx | typeof prisma;

// ───────────────────────── Kinds of leave ─────────────────────────

/** Starting points: earned leave as section 32 of the OSH Code has it; the others are common policies to change. */
const DEFAULT_TYPES = [
  { code: "EL", name: "Earned leave", paid: true, accrual: "WORKED", days: 0, workedPer: 20, minWorked: 180, carryLimit: 30, encashable: true, countOffs: false },
  { code: "CL", name: "Casual leave", paid: true, accrual: "YEARLY", days: 12, workedPer: 20, minWorked: 0, carryLimit: 0, encashable: false, countOffs: false },
  { code: "SL", name: "Sick leave", paid: true, accrual: "YEARLY", days: 12, workedPer: 20, minWorked: 0, carryLimit: 0, encashable: false, countOffs: false },
  { code: "ML", name: "Maternity leave", paid: true, accrual: "NONE", days: 0, workedPer: 20, minWorked: 0, carryLimit: 0, encashable: false, countOffs: true },
  { code: "LWP", name: "Leave without pay", paid: false, accrual: "NONE", days: 0, workedPer: 20, minWorked: 0, carryLimit: 0, encashable: false, countOffs: false },
] as const;

/** Makes the kinds of leave, and starts keeping balances from this month, the first time leave is opened. */
export async function ensureLeave(db: Db, workspaceId: string, today: string) {
  await ensurePayroll(db, workspaceId);
  if (!(await db.leaveType.count({ where: { workspaceId } }))) {
    await db.leaveType.createMany({ data: DEFAULT_TYPES.map((t, i) => ({ workspaceId, ...t, sortOrder: i })), skipDuplicates: true });
  }
  await db.payrollSettings.updateMany({ where: { workspaceId, leaveFrom: null }, data: { leaveFrom: parseISODate(startOfMonth(today)) } });
}

const typeView = (t: Prisma.LeaveTypeGetPayload<object>) => ({
  id: t.id, code: t.code, name: t.name, paid: t.paid, accrual: t.accrual as Accrual, days: Number(t.days), workedPer: t.workedPer, minWorked: t.minWorked,
  carryLimit: t.carryLimit === null ? null : Number(t.carryLimit), encashable: t.encashable, countOffs: t.countOffs, isActive: t.isActive,
});
export type LeaveTypeView = ReturnType<typeof typeView>;

export async function leaveTypes(db: Db, workspaceId: string) {
  return (await db.leaveType.findMany({ where: { workspaceId }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] })).map(typeView);
}

const days = z.string().trim().regex(/^\d{1,3}(\.5)?$/).transform(Number);
export const leaveTypeInput = z.object({
  id: z.string().optional(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{1,6}$/),
  name: z.string().trim().min(2).max(60),
  paid: z.boolean(),
  accrual: z.enum(["WORKED", "YEARLY", "MONTHLY", "NONE"]),
  days: days.or(z.literal("")).transform((v) => v || 0),
  workedPer: z.number().int().min(1).max(366),
  minWorked: z.number().int().min(0).max(366),
  /** Empty: everything carries forward. */
  carryLimit: days.or(z.literal("")).transform((v) => (v === "" ? null : v)),
  encashable: z.boolean(),
  countOffs: z.boolean(),
  isActive: z.boolean(),
});

export async function saveLeaveType(ctx: ServiceCtx, raw: z.input<typeof leaveTypeInput>) {
  requirePayroll(ctx);
  const { id, ...v } = leaveTypeInput.parse(raw);
  if (["P", "A", "H", "W"].includes(v.code)) throw badRequest("P, A, H and W are used on the attendance sheet. Choose another code.");
  if ((v.accrual === "YEARLY" || v.accrual === "MONTHLY") && !v.days) throw badRequest("Enter how many days a year it gives.");
  const workspaceId = ctx.workspace.id;
  const data = { ...v, encashable: v.paid && v.accrual !== "NONE" && v.encashable };
  return prisma.$transaction(async (tx) => {
    const clash = await tx.leaveType.findFirst({ where: { workspaceId, code: v.code, ...(id ? { NOT: { id } } : {}) } });
    if (clash) throw conflict(`${v.code} is already ${clash.name}.`);
    const who = { workspaceId, actor: ctx.actor, entityType: "LEAVE_TYPE", ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent };
    if (!id) {
      const created = await tx.leaveType.create({ data: { workspaceId, ...data, sortOrder: await tx.leaveType.count({ where: { workspaceId } }) } });
      await audit(tx, { ...who, entityId: created.id, action: "CREATED", after: created });
      return typeView(created);
    }
    const before = await tx.leaveType.findFirst({ where: { id, workspaceId } });
    if (!before) throw notFound("That kind of leave isn't in this workspace.");
    if (before.paid !== v.paid && (await tx.attendanceDay.count({ where: { leaveTypeId: id } }))) throw conflict(`Days are already marked as ${before.name}, so it can't change between paid and unpaid. Add another kind of leave instead.`);
    const after = await tx.leaveType.update({ where: { id }, data });
    await audit(tx, { ...who, entityId: id, action: "UPDATED", before, after });
    return typeView(after);
  });
}

// ───────────────────────── Weekly offs and holidays ─────────────────────────

export async function workCalendar(db: Db, workspaceId: string, settings: Pick<PayrollSettingsView, "weeklyOffs" | "altSaturdays">, from: string, to: string): Promise<WorkCalendar> {
  const holidays = await db.holiday.findMany({ where: { workspaceId, date: { gte: parseISODate(from), lte: parseISODate(to) } } });
  return { weeklyOffs: settings.weeklyOffs, altSaturdays: settings.altSaturdays, holidays: new Map(holidays.map((h) => [isoDate(h.date), h.name])) };
}

export const calendarInput = z.object({
  weeklyOffs: z.array(z.number().int().min(0).max(6)).max(6),
  altSaturdays: z.boolean(),
  leaveYearStart: z.number().int().min(1).max(12),
  leaveFrom: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export async function saveCalendar(ctx: ServiceCtx, raw: z.input<typeof calendarInput>) {
  requirePayroll(ctx);
  const v = calendarInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const leaveFrom = parseISODate(v.leaveFrom);
  if (v.leaveFrom > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("Leave balances can't start in the future.");
  await ensurePayroll(prisma, workspaceId);
  return prisma.$transaction(async (tx) => {
    const before = await tx.payrollSettings.findUniqueOrThrow({ where: { workspaceId } });
    const after = await tx.payrollSettings.update({ where: { workspaceId }, data: { weeklyOffs: [...new Set(v.weeklyOffs)].sort(), altSaturdays: v.altSaturdays && !v.weeklyOffs.includes(6), leaveYearStart: v.leaveYearStart, leaveFrom } });
    const pick = (s: typeof before) => ({ weeklyOffs: s.weeklyOffs, altSaturdays: s.altSaturdays, leaveYearStart: s.leaveYearStart, leaveFrom: s.leaveFrom ? isoDate(s.leaveFrom) : null });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAYROLL", entityId: workspaceId, action: "PAYROLL_SETTINGS_CHANGED", before: pick(before), after: pick(after), ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return after;
  });
}

export async function holidayList(workspaceId: string, year: number) {
  const rows = await prisma.holiday.findMany({ where: { workspaceId, date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } }, orderBy: { date: "asc" } });
  return rows.map((h) => ({ id: h.id, date: isoDate(h.date), name: h.name }));
}

/** Holidays pasted or typed one to a line: a date, then the name. */
export function parseHolidays(text: string): { date: string; name: string }[] {
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})[\s,:–-]+(.+)$/.exec(line);
    const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})[\s,:–-]+(.+)$/.exec(line);
    const word = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3})[a-z]*[\s,-]+(\d{4})[\s,:–-]+(.+)$/.exec(line);
    const [y, m, d, name] = iso ? [iso[1], iso[2], iso[3], iso[4]] : dmy ? [dmy[3], dmy[2], dmy[1], dmy[4]] : word ? [word[3], String(months.indexOf(word[2].toLowerCase()) + 1), word[1], word[4]] : ["", "", "", ""];
    const date = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    try {
      parseISODate(date);
    } catch {
      throw badRequest(`“${line.slice(0, 60)}”: write the date first, then the name, e.g. 26/01/2027 Republic Day.`);
    }
    return { date, name: name.trim().slice(0, 80) };
  });
}

export async function addHolidays(ctx: ServiceCtx, text: string) {
  requirePayroll(ctx);
  const rows = parseHolidays(text);
  if (!rows.length) throw badRequest("Enter at least one holiday: the date, then its name.");
  if (rows.length > 60) throw badRequest("Add up to 60 holidays at a time.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    for (const r of rows) await tx.holiday.upsert({ where: { workspaceId_date: { workspaceId, date: parseISODate(r.date) } }, create: { workspaceId, date: parseISODate(r.date), name: r.name }, update: { name: r.name } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAYROLL", entityId: workspaceId, action: "HOLIDAYS_ADDED", after: { holidays: rows.map((r) => `${formatDate(r.date)} ${r.name}`) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return rows.length;
  });
}

export async function removeHoliday(ctx: ServiceCtx, id: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const h = await tx.holiday.findFirst({ where: { id, workspaceId } });
    if (!h) throw notFound("That holiday isn't in this workspace.");
    await tx.holiday.delete({ where: { id } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAYROLL", entityId: workspaceId, action: "HOLIDAY_REMOVED", before: { holiday: `${formatDate(isoDate(h.date))} ${h.name}` }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return h;
  });
}

// ───────────────────────── The month's sheet ─────────────────────────

export type Mark = { leaveTypeId: string | null; leave: number; absent: number; note: string | null };

/** The attendance sheet: every employee on the rolls in the month, every day of it. */
export async function attendanceMonth(ctx: ServiceCtx, month: string) {
  requirePayroll(ctx);
  if (!isMonth(month)) throw badRequest("Choose a month.");
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  await ensureLeave(prisma, workspaceId, today);
  const { from, to } = monthRange(month);
  const settings = await payrollSettings(prisma, workspaceId);
  const [types, calendar, employees, marks, posted] = await Promise.all([
    leaveTypes(prisma, workspaceId), workCalendar(prisma, workspaceId, settings, from, to),
    prisma.employee.findMany({ where: onRolls(workspaceId, month), orderBy: { code: "asc" }, select: { id: true, code: true, name: true, joinDate: true, leaveDate: true } }),
    prisma.attendanceDay.findMany({ where: { workspaceId, date: { gte: parseISODate(from), lte: parseISODate(to) } } }),
    monthPosted(prisma, workspaceId, month),
  ]);
  const paid = new Map(types.map((t) => [t.id, t.paid]));
  const by = new Map<string, Record<string, Mark>>();
  for (const m of marks) {
    const mine = by.get(m.employeeId) ?? {};
    mine[isoDate(m.date)] = { leaveTypeId: m.leaveTypeId, leave: Number(m.leave), absent: Number(m.absent), note: m.note };
    by.set(m.employeeId, mine);
  }
  const all = daysBetween(from, to);
  return {
    month, label: monthLabel(month), posted, today, types,
    days: all.map((d) => ({ date: d, off: offDay(d, calendar), holiday: calendar.holidays.get(d) ?? null })),
    rows: employees.map((e) => {
      const joined = isoDate(e.joinDate);
      const left = e.leaveDate ? isoDate(e.leaveDate) : null;
      const mine = by.get(e.id) ?? {};
      const here = all.filter((d) => d >= joined && (!left || d <= left));
      const sum = (f: (m: Mark) => number) => here.reduce((s, d) => s + (mine[d] ? f(mine[d]) : 0), 0);
      const working = here.filter((d) => !offDay(d, calendar)).length;
      const leave = sum((m) => (m.leaveTypeId && paid.get(m.leaveTypeId) ? m.leave : 0));
      const without = sum((m) => m.absent + (m.leaveTypeId && !paid.get(m.leaveTypeId) ? m.leave : 0));
      // Marks on a weekly off or holiday (unpaid leave that runs across one) don't take from the days worked.
      const missed = here.filter((d) => !offDay(d, calendar)).reduce((s, d) => s + (mine[d] ? mine[d].leave + mine[d].absent : 0), 0);
      return { id: e.id, code: e.code, name: e.name, joined, left, marks: mine, working, worked: working - missed, leave, without };
    }),
  };
}
export type AttendanceMonth = Awaited<ReturnType<typeof attendanceMonth>>;

const part = z.enum(["0", "0.5", "1"]).transform(Number);
export const marksInput = z.array(z.object({ employeeId: z.string().min(1), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), leaveTypeId: z.string().nullable(), leave: part, absent: part })).min(1).max(4000);
type Change = z.output<typeof marksInput>[number];

/**
 * Writes marks (none of either clears the day), then brings any draft pay run for those months up to date. Months whose
 * salaries are posted can still have paid leave recorded late, but not anything that changes the days without pay.
 */
export async function writeMarks(tx: Tx, ctx: ServiceCtx, changes: (Change & { note?: string | null })[]) {
  const workspaceId = ctx.workspace.id;
  const ids = [...new Set(changes.map((c) => c.employeeId))];
  const [employees, types] = await Promise.all([tx.employee.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true, name: true, joinDate: true, leaveDate: true } }), leaveTypes(tx, workspaceId)]);
  const people = new Map(employees.map((e) => [e.id, e]));
  const kinds = new Map(types.map((t) => [t.id, t]));
  for (const c of changes) {
    const e = people.get(c.employeeId);
    if (!e) throw notFound("One of the employees isn't in this workspace. Reload the page.");
    if (c.leave > 0 && !(c.leaveTypeId && kinds.has(c.leaveTypeId))) throw badRequest("Choose the kind of leave.");
    if (c.leave + c.absent > 1) throw badRequest("A day can't be more than one whole day of leave and absence.");
    if ((c.leave || c.absent) && (c.date < isoDate(e.joinDate) || (e.leaveDate && c.date > isoDate(e.leaveDate)))) throw badRequest(`${e.name} wasn't employed on ${formatDate(c.date)}.`);
  }
  const months = [...new Set(changes.map((c) => c.date.slice(0, 7)))].sort();
  const posted: { month: string; before: Map<string, string> }[] = [];
  for (const month of months) if (await monthPosted(tx, workspaceId, month)) posted.push({ month, before: await daysWithoutPay(tx, workspaceId, month, ids) });

  const cleared = changes.filter((c) => !c.leave && !c.absent);
  const set = changes.filter((c) => c.leave || c.absent);
  // Replacing rather than updating keeps a whole month's sheet to a few statements.
  for (let i = 0; i < changes.length; i += 500) {
    await tx.attendanceDay.deleteMany({ where: { workspaceId, OR: changes.slice(i, i + 500).map((c) => ({ employeeId: c.employeeId, date: parseISODate(c.date) })) } });
  }
  if (set.length) await tx.attendanceDay.createMany({ data: set.map((c) => ({ workspaceId, employeeId: c.employeeId, date: parseISODate(c.date), leaveTypeId: c.leave ? c.leaveTypeId : null, leave: c.leave, absent: c.absent, note: c.note ?? null, markedByName: ctx.actor.name })) });

  for (const p of posted) {
    const after = await daysWithoutPay(tx, workspaceId, p.month, ids);
    const changed = ids.find((id) => (p.before.get(id) ?? "0") !== (after.get(id) ?? "0"));
    if (changed) throw conflict(`Salaries for ${monthLabel(p.month)} are posted, so ${people.get(changed)!.name}'s days without pay can't change. Paid leave can still be recorded; for anything else, reverse that salary entry first, or make the correction in a later pay run.`);
  }
  let redone = 0;
  for (const month of months) if (await syncDraft(tx, ctx, month)) redone++;
  return { set: set.length, cleared: cleared.length, redone, people, kinds };
}

/** Saves the days changed on the attendance sheet. */
export async function saveMarks(ctx: ServiceCtx, raw: z.input<typeof marksInput>) {
  requirePayroll(ctx);
  const changes = marksInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const r = await writeMarks(tx, ctx, changes);
    const byPerson = new Map<string, string[]>();
    for (const c of changes) {
      const what = [c.leave ? `${c.leave === 0.5 ? "half " : ""}${r.kinds.get(c.leaveTypeId!)!.code}` : "", c.absent ? `${c.absent === 0.5 ? "half " : ""}absent` : ""].filter(Boolean).join(" + ") || "at work";
      byPerson.set(r.people.get(c.employeeId)!.name, [...(byPerson.get(r.people.get(c.employeeId)!.name) ?? []), `${formatDate(c.date)}: ${what}`]);
    }
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "ATTENDANCE", entityId: workspaceId, action: "ATTENDANCE_SAVED", after: Object.fromEntries([...byPerson].slice(0, 200)), ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { changed: changes.length, redone: r.redone };
  }, { timeout: 60000 });
}

export const leaveInput = z.object({
  employeeId: z.string().min(1),
  /** ABSENT, PRESENT (clears the days) or a leave type's id. */
  what: z.string().min(1),
  from: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/),
  half: z.boolean(),
  countOffs: z.boolean(),
  note: z.string().trim().max(200).optional().default(""),
});

/** Records leave (or absence) over a range of days, skipping weekly offs and holidays unless they count too. */
export async function recordLeave(ctx: ServiceCtx, raw: z.input<typeof leaveInput>) {
  requirePayroll(ctx);
  const v = leaveInput.parse(raw);
  const to = v.to || v.from;
  if (to < v.from) throw badRequest("The last day is before the first.");
  const span = daysBetween(v.from, to);
  if (span.length > 400) throw badRequest("Record at most a year at a time.");
  if (v.half && span.length > 1) throw badRequest("Half a day is for one day: give the same first and last day.");
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (to > addDays(today, 366)) throw badRequest("That is more than a year ahead.");
  await ensureLeave(prisma, workspaceId, today);
  const settings = await payrollSettings(prisma, workspaceId);
  const done = await prisma.$transaction(async (tx) => {
    const [employee, types, calendar] = await Promise.all([tx.employee.findFirst({ where: { id: v.employeeId, workspaceId } }), leaveTypes(tx, workspaceId), workCalendar(tx, workspaceId, settings, v.from, to)]);
    if (!employee) throw notFound("That employee isn't in this workspace.");
    const type = types.find((t) => t.id === v.what);
    if (!type && v.what !== "ABSENT" && v.what !== "PRESENT") throw badRequest("Choose the kind of leave.");
    const clearing = v.what === "PRESENT";
    const size = v.half ? 0.5 : 1;
    const wanted = clearing || v.countOffs ? span : span.filter((d) => !offDay(d, calendar));
    if (!wanted.length) throw badRequest("Those days are all weekly offs or holidays.");
    await writeMarks(tx, ctx, wanted.map((date) => ({ employeeId: employee.id, date, leaveTypeId: type?.id ?? null, leave: type ? size : 0, absent: v.what === "ABSENT" ? size : 0, note: v.note || null })));
    const count = clearing ? 0 : wanted.length * size;
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: employee.id, action: clearing ? "LEAVE_CLEARED" : "LEAVE_RECORDED",
      after: { employee: employee.name, what: type?.name ?? (clearing ? "At work" : "Absent"), from: formatDate(v.from), to: formatDate(to), ...(clearing ? {} : { days: count }), ...(v.note ? { note: v.note } : {}) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return { name: employee.name, what: type?.name.toLowerCase() ?? null, clearing, days: count, tracked: type && type.accrual !== "NONE" ? { employee, type, types } : null };
  }, { timeout: 60000 });
  // More leave than they have is allowed (it may be advanced), but said.
  const { tracked, ...rest } = done;
  const balance = tracked ? (await balancesFor(prisma, workspaceId, [tracked.employee], to > today ? to : today, settings, tracked.types)).get(tracked.employee.id)!.get(tracked.type.id)!.balance : null;
  return { ...rest, short: balance !== null && balance < 0 ? balance : null };
}

/** The month's sheet as a spreadsheet-friendly file. */
export async function attendanceCsv(ctx: ServiceCtx, month: string) {
  const a = await attendanceMonth(ctx, month);
  const code = new Map(a.types.map((t) => [t.id, t.code]));
  const cell = (r: AttendanceMonth["rows"][number], d: AttendanceMonth["days"][number]) => {
    if (d.date < r.joined || (r.left && d.date > r.left)) return "";
    const m = r.marks[d.date];
    if (!m) return d.off === "HOLIDAY" ? "H" : d.off ? "W" : "P";
    return [m.leave ? `${m.leave === 0.5 ? "½" : ""}${code.get(m.leaveTypeId!)}` : "", m.absent ? `${m.absent === 0.5 ? "½" : ""}A` : ""].filter(Boolean).join("+");
  };
  const q = (v: string | number) => (/[",\n]/.test(String(v)) || /^[=+@-]/.test(String(v)) ? `"${/^[=+@-]/.test(String(v)) ? "'" : ""}${String(v).replace(/"/g, '""')}"` : String(v));
  const rows = [["Code", "Name", ...a.days.map((d) => Number(d.date.slice(8))), "Working days", "Days worked", "Paid leave", "Without pay"], ...a.rows.map((r) => [r.code, r.name, ...a.days.map((d) => cell(r, d)), r.working, r.worked, r.leave, r.without])];
  return { name: `Attendance-${month}.csv`, type: "text/csv; charset=utf-8", body: "\ufeff" + rows.map((r) => r.map(q).join(",")).join("\r\n") + "\r\n" };
}

// ───────────────────────── Balances ─────────────────────────

type Person = { id: string; joinDate: Date; leaveDate: Date | null };

/** Every tracked leave type's balance for these employees at the end of a day. */
export async function balancesFor(db: Db, workspaceId: string, people: Person[], asOf: string, settings: PayrollSettingsView, types: LeaveTypeView[]) {
  const out = new Map<string, Map<string, LeaveBalance>>();
  if (!people.length) return out;
  const from = settings.leaveFrom ?? asOf;
  const tracked = types.filter((t) => t.accrual !== "NONE");
  const ids = people.map((p) => p.id);
  // Qualifying days look back to the start of the leave year balances began in.
  const first = leaveYear(from < asOf ? from : asOf, settings.leaveYearStart).from;
  const [marks, entries, calendar] = await Promise.all([
    db.attendanceDay.findMany({ where: { workspaceId, employeeId: { in: ids }, date: { gte: parseISODate(first) } }, include: { leaveType: { select: { paid: true } } } }),
    db.leaveEntry.findMany({ where: { workspaceId, employeeId: { in: ids } } }),
    workCalendar(db, workspaceId, settings, first, asOf),
  ]);
  const working = workingDayCounter(calendar, first, asOf);
  for (const p of people) {
    const mine: DayMark[] = marks.filter((m) => m.employeeId === p.id).map((m) => ({ date: isoDate(m.date), leaveTypeId: m.leaveTypeId, leave: Number(m.leave), absent: Number(m.absent), paid: m.leaveType?.paid ?? false }));
    const theirs = entries.filter((e) => e.employeeId === p.id);
    out.set(p.id, new Map(tracked.map((t) => [t.id, leaveBalance({
      rule: t, joinDate: isoDate(p.joinDate), leaveDate: p.leaveDate ? isoDate(p.leaveDate) : null, from, asOf, yearStartMonth: settings.leaveYearStart, marks: mine,
      entries: theirs.filter((e) => e.leaveTypeId === t.id).map((e) => ({ date: isoDate(e.date), kind: e.kind as "OPENING" | "ADJUST" | "ENCASHED", days: Number(e.days) })), working,
    })])));
  }
  return out;
}

/** Employees with an opening leave balance entered. */
const openedLeave = async (db: Db, workspaceId: string, ids?: string[]) =>
  new Set((await db.leaveEntry.findMany({ where: { workspaceId, kind: "OPENING", ...(ids ? { employeeId: { in: ids } } : {}) }, select: { employeeId: true }, distinct: ["employeeId"] })).map((e) => e.employeeId));

/**
 * Says for whom a balance is the whole story. Someone who was here before balances started needs an opening
 * figure first, except for leave that starts afresh each year when balances started with that year.
 */
export async function balanceKnown(db: Db, workspaceId: string, people: Pick<Person, "id" | "joinDate">[], settings: PayrollSettingsView) {
  const opened = await openedLeave(db, workspaceId, people.map((p) => p.id)), from = settings.leaveFrom;
  const withYear = Boolean(from && leaveYear(from, settings.leaveYearStart).from === from);
  return (p: Pick<Person, "id" | "joinDate">, t: Pick<LeaveTypeView, "accrual" | "carryLimit">) => !from || isoDate(p.joinDate) >= from || opened.has(p.id) || (withYear && t.accrual === "YEARLY" && !Number(t.carryLimit));
}

/** Everyone's leave balances today, and one employee's year in detail. */
export async function leaveOverview(ctx: ServiceCtx, employeeId?: string | null) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  await ensureLeave(prisma, workspaceId, today);
  const settings = await payrollSettings(prisma, workspaceId);
  const types = await leaveTypes(prisma, workspaceId);
  const employees = await prisma.employee.findMany({
    where: { workspaceId, OR: [{ isActive: true }, ...(employeeId ? [{ id: employeeId }] : [])] }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, joinDate: true, leaveDate: true, isActive: true },
  });
  const balances = await balancesFor(prisma, workspaceId, employees, today, settings, types);
  const used = new Set((await prisma.leaveEntry.findMany({ where: { workspaceId }, select: { leaveTypeId: true }, distinct: ["leaveTypeId"] })).map((e) => e.leaveTypeId));
  // People who were here before balances started need an opening figure, or theirs start from nothing.
  const opened = await openedLeave(prisma, workspaceId);
  const shown = types.filter((t) => t.accrual !== "NONE" && (t.isActive || used.has(t.id)));
  const year = leaveYear(today, settings.leaveYearStart);
  const picked = employeeId ? employees.find((e) => e.id === employeeId) : null;
  let detail = null;
  if (picked) {
    const [taken, entries] = await Promise.all([
      prisma.attendanceDay.findMany({ where: { workspaceId, employeeId: picked.id, date: { gte: parseISODate(year.from) } }, include: { leaveType: { select: { name: true, code: true } } }, orderBy: { date: "asc" } }),
      prisma.leaveEntry.findMany({ where: { workspaceId, employeeId: picked.id }, include: { leaveType: { select: { name: true, code: true } }, payExtra: { select: { id: true, month: true, amount: true, details: true } } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }] }),
    ]);
    // Days in a row of the same leave read as one line.
    const runs: { from: string; to: string; what: string; days: number; note: string | null }[] = [];
    for (const m of taken) {
      const what = [Number(m.leave) ? m.leaveType!.name : "", Number(m.absent) ? "Absent" : ""].filter(Boolean).join(" and ");
      const d = isoDate(m.date);
      const size = Number(m.leave) + Number(m.absent);
      const last = runs[runs.length - 1];
      if (last && last.what === what && last.note === m.note && size === 1 && Date.parse(d) - Date.parse(last.to) <= 3 * 86_400_000 && Number.isInteger(last.days)) {
        last.to = d;
        last.days += size;
      } else runs.push({ from: d, to: d, what, days: size, note: m.note });
    }
    detail = {
      id: picked.id, code: picked.code, name: picked.name, joined: isoDate(picked.joinDate), left: picked.leaveDate ? isoDate(picked.leaveDate) : null,
      balances: shown.map((t) => ({ type: t, balance: balances.get(picked.id)!.get(t.id)! })),
      openings: Object.fromEntries(entries.filter((e) => e.kind === "OPENING").map((e) => [e.leaveTypeId, Number(e.days)])),
      runs: runs.reverse(),
      entries: entries.filter((e) => e.kind !== "OPENING").map((e) => ({ id: e.id, kind: e.kind, date: isoDate(e.date), days: Number(e.days), note: e.note, type: e.leaveType.name, by: e.createdByName, extra: e.payExtra ? { id: e.payExtra.id, settlement: Boolean((e.payExtra.details as { settlement?: boolean } | null)?.settlement), month: isoDate(e.payExtra.month).slice(0, 7), amount: e.payExtra.amount.toString() } : null })),
    };
  }
  return {
    today, year, from: settings.leaveFrom!, types: shown, unopened: employees.filter((e) => e.isActive && isoDate(e.joinDate) < settings.leaveFrom! && !opened.has(e.id)).map((e) => ({ id: e.id, name: e.name })),
    rows: employees.filter((e) => e.isActive).map((e) => ({ id: e.id, code: e.code, name: e.name, left: e.leaveDate ? isoDate(e.leaveDate) : null, balances: shown.map((t) => balances.get(e.id)!.get(t.id)!) })),
    detail,
  };
}

const signedDays = z.string().trim().regex(/^-?\d{1,3}(\.5)?$/);

/** The balances an employee had when leave started being kept here. An empty one is removed. */
export async function saveOpenings(ctx: ServiceCtx, employeeId: string, raw: Record<string, string>) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const values = Object.entries(raw).map(([id, v]) => {
    const t = v.trim();
    if (t !== "" && !signedDays.safeParse(t).success) throw badRequest("Opening balances are whole or half days, e.g. 12 or 7.5.");
    return [id, t] as const;
  });
  return prisma.$transaction(async (tx) => {
    const [employee, types, settings] = await Promise.all([tx.employee.findFirst({ where: { id: employeeId, workspaceId } }), leaveTypes(tx, workspaceId), tx.payrollSettings.findUniqueOrThrow({ where: { workspaceId } })]);
    if (!employee) throw notFound("That employee isn't in this workspace.");
    const known = new Map(types.map((t) => [t.id, t]));
    if (values.some(([id]) => !known.has(id))) throw badRequest("One of the kinds of leave isn't in this workspace. Reload the page.");
    const before = await tx.leaveEntry.findMany({ where: { employeeId, kind: "OPENING" } });
    await tx.leaveEntry.deleteMany({ where: { workspaceId, employeeId, kind: "OPENING", leaveTypeId: { in: values.map(([id]) => id) } } });
    // A nought is kept: it says that nothing was left, unlike an empty box.
    const rows = values.filter(([, v]) => v !== "");
    const date = settings.leaveFrom && settings.leaveFrom > employee.joinDate ? settings.leaveFrom : employee.joinDate;
    if (rows.length) await tx.leaveEntry.createMany({ data: rows.map(([leaveTypeId, v]) => ({ workspaceId, employeeId, leaveTypeId, kind: "OPENING", date, days: v, createdByName: ctx.actor.name })) });
    const words = (list: { id: string; days: string }[]) => Object.fromEntries(list.map((x) => [known.get(x.id)?.name ?? x.id, x.days]));
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: employeeId, action: "LEAVE_OPENING_SET", before: words(before.map((b) => ({ id: b.leaveTypeId, days: b.days.toString() }))),
      after: words(rows.map(([id, d]) => ({ id, days: d }))), ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return employee.name;
  });
}

export const adjustInput = z.object({ leaveTypeId: z.string().min(1), days: signedDays, date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().trim().min(3).max(200) });

/** Adds to or takes from a balance by hand: compensatory days, a correction, leave refused and carried over. */
export async function adjustLeave(ctx: ServiceCtx, employeeId: string, raw: z.input<typeof adjustInput>) {
  requirePayroll(ctx);
  const v = adjustInput.parse(raw);
  if (dec(v.days).isZero()) throw badRequest("Enter the days to add, or to take off with a minus sign.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const [employee, type, settings] = await Promise.all([tx.employee.findFirst({ where: { id: employeeId, workspaceId } }), tx.leaveType.findFirst({ where: { id: v.leaveTypeId, workspaceId } }), tx.payrollSettings.findUniqueOrThrow({ where: { workspaceId } })]);
    if (!employee) throw notFound("That employee isn't in this workspace.");
    if (!type || type.accrual === "NONE") throw badRequest("Choose a kind of leave that keeps a balance.");
    if (settings.leaveFrom && v.date < isoDate(settings.leaveFrom)) throw badRequest(`Balances are kept from ${formatDate(isoDate(settings.leaveFrom))}. Change the opening balance instead.`);
    if (v.date < isoDate(employee.joinDate)) throw badRequest(`${employee.name} hadn't joined yet.`);
    await tx.leaveEntry.create({ data: { workspaceId, employeeId, leaveTypeId: type.id, kind: "ADJUST", date: parseISODate(v.date), days: v.days, note: v.note, createdByName: ctx.actor.name } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: employeeId, action: "LEAVE_ADJUSTED", after: { leave: type.name, days: v.days, date: formatDate(v.date), note: v.note }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { name: employee.name, type: type.name };
  });
}

/** Takes back an adjustment made by hand. */
export async function removeAdjustment(ctx: ServiceCtx, entryId: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const e = await tx.leaveEntry.findFirst({ where: { id: entryId, workspaceId, kind: "ADJUST" }, include: { leaveType: true } });
    if (!e) throw notFound("That adjustment isn't there any more.");
    await tx.leaveEntry.delete({ where: { id: e.id } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: e.employeeId, action: "LEAVE_ADJUSTMENT_REMOVED", before: { leave: e.leaveType.name, days: e.days.toString(), date: formatDate(isoDate(e.date)), note: e.note }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return e;
  });
}

/** The months next to one, for paging. */
export const monthBefore = (month: string) => addDays(`${month}-01`, -1).slice(0, 7);
export const monthAfter = nextMonth;
