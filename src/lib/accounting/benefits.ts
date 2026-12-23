/**
 * Yearly bonus, gratuity, leave encashment and final settlement. The money always goes out with a month's
 * salaries (as one-off pay), so TDS, payslips, the tax statement and the books stay in one place; a bonus can be
 * handed over earlier and is then taken back in that month's pay run.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { addDays, financialYearFor, financialYearRange, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { createTransaction, type ServiceCtx } from "./transactions";
import {
  cash, ensurePayroll, EXTRA, intentFor, isMonth, ledger, monthLabel, monthOf, monthPosted, nextMonth, payrollSettings, provisionBalance, requireOpenMonth, requirePayroll, syncDraft, type PayrollSettingsView,
} from "./payroll";
import { monthRange, paidDaysFor, type PayLine } from "./payroll-rules";
import { balancesFor, ensureLeave, leaveTypes, workCalendar } from "./attendance";
import { dayCount, workingDayCounter } from "./leave-rules";
import {
  BONUS_MAX_RATE, BONUS_MIN_DAYS, BONUS_MIN_RATE, bonusAmount, bonusDueBy, bonusWages, encashment, EXIT_REASONS, fullMonthWages, gratuityDueBy, gratuityFor, leaveExemption, wagesOf, type BonusMonth, type ExitReason,
} from "./benefit-rules";

type Db = Tx | typeof prisma;
const DEAD = ["REVERSED", "REJECTED"];
const live = (t: { status: string } | null | undefined) => Boolean(t && !DEAD.includes(t.status));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const amount = z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/);
const meta = (ctx: ServiceCtx) => ({ workspaceId: ctx.workspace.id, actor: ctx.actor, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
const requirePosting = (ctx: ServiceCtx) => {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Booking this also needs permission to create transactions.");
};

type WithSalary = Prisma.EmployeeGetPayload<{ include: { salary: { include: { component: true } } } }>;
const withSalary = { salary: { include: { component: true } } } as const;

const fixedPay = (e: WithSalary) => e.salary.filter((s) => s.component.kind === "EARNING" && !s.component.variable && s.component.isActive);
const basicPay = (e: WithSalary) => fixedPay(e).filter((s) => s.component.isWage).reduce((s, x) => s.plus(x.amount), dec(0));

/** An employee's wages for a full month at today's salary, as the labour codes count them. */
export function monthlyWages(e: WithSalary, settings: Pick<PayrollSettingsView, "wageRule50">) {
  return wagesOf(basicPay(e), fixedPay(e).reduce((s, x) => s.plus(x.amount), dec(0)), settings.wageRule50);
}

// ───────────────────────── Bonus ─────────────────────────

export type BonusInputs = { wages?: string; worked?: string; paidEarlier?: string; excluded?: boolean; note?: string };
const readInputs = (v: Prisma.JsonValue): BonusInputs => (v && typeof v === "object" && !Array.isArray(v) ? (v as BonusInputs) : {});
const yearLabel = (year: number, fyStartMonth: number) => financialYearRange(year, fyStartMonth).label.replace(/^FY /, "");

/** Works each employee's bonus out from the year's posted salaries, keeping what was entered by hand. */
async function workOutBonus(tx: Tx, ctx: ServiceCtx, run: { id: string; year: number; rate: Decimal | Prisma.Decimal | string }) {
  const workspaceId = ctx.workspace.id;
  const fy = financialYearRange(run.year, ctx.workspace.fyStartMonth);
  const settings = await payrollSettings(tx, workspaceId);
  const [components, runs, employees, before, calendar] = await Promise.all([
    tx.payComponent.findMany({ where: { workspaceId }, select: { id: true, isWage: true } }),
    tx.payRun.findMany({ where: { workspaceId, status: "POSTED", month: { gte: parseISODate(fy.from), lte: parseISODate(fy.to) }, transaction: { status: { notIn: ["REVERSED", "REJECTED"] } } }, include: { lines: true } }),
    tx.employee.findMany({ where: { workspaceId, joinDate: { lte: parseISODate(fy.to) }, OR: [{ leaveDate: null }, { leaveDate: { gte: parseISODate(fy.from) } }] }, orderBy: { code: "asc" } }),
    tx.bonusLine.findMany({ where: { bonusRunId: run.id } }),
    workCalendar(tx, workspaceId, settings, fy.from, fy.to),
  ]);
  const wage = new Set(components.filter((c) => c.isWage).map((c) => c.id));
  const working = workingDayCounter(calendar, fy.from, fy.to);
  const entered = new Map(before.map((l) => [l.employeeId, readInputs(l.inputs)]));
  const rows = employees.map((e) => {
    const joined = isoDate(e.joinDate);
    const left = e.leaveDate ? isoDate(e.leaveDate) : null;
    const months: BonusMonth[] = [];
    let worked = 0;
    for (const r of runs) {
      const l = r.lines.find((x) => x.employeeId === e.id);
      if (!l || !dec(l.paidDays).gt(0)) continue;
      const month = monthOf(r.month);
      const { from, to } = monthRange(month);
      const earned = (l.earnings as unknown as PayLine[]).filter((x) => !x.componentId.startsWith(EXTRA));
      const gross = earned.reduce((s, x) => s.plus(x.amount), dec(0));
      const basic = earned.filter((x) => wage.has(x.componentId));
      const wages = wagesOf(basic.reduce((s, x) => s.plus(x.amount), dec(0)), gross, settings.wageRule50);
      months.push({ wages: fullMonthWages(wages, l.paidDays, l.days, Math.max(1, basic.length)), days: l.days, paidDays: l.paidDays });
      // Working days in the month while employed, less the days without pay. Paid leave counts as worked.
      const without = Number(paidDaysFor(month, joined, left)) - Number(l.paidDays);
      worked += Math.max(0, working(joined > from ? joined : from, left && left < to ? left : to) - without);
    }
    const w = bonusWages(months, { eligibility: settings.bonusEligibility, ceiling: settings.bonusCeiling, minimumWage: settings.bonusMinimumWage });
    const inputs = entered.get(e.id) ?? {};
    const wages = inputs.wages ?? w.wages;
    const days = inputs.worked ? Number(inputs.worked) : worked;
    const reason = inputs.excluded
      ? `Left out: ${inputs.note || "no reason given"}`
      : !inputs.wages && !months.length
        ? "No salaries posted here for this year. Enter the wages to include them."
        : !inputs.wages && !w.monthsWithin
          ? `Wages are over ${cash(ctx, settings.bonusEligibility)} a month`
          : (inputs.worked || !inputs.wages) && days < BONUS_MIN_DAYS
            ? `Worked fewer than ${BONUS_MIN_DAYS} days in the year`
            : !dec(wages).gt(0) ? "No wages to work it out on" : null;
    const bonus = reason ? "0.00" : bonusAmount(wages, run.rate.toString());
    const paidEarlier = inputs.paidEarlier ?? "0";
    return {
      bonusRunId: run.id, employeeId: e.id, code: e.code, name: e.name, worked: days, earned: w.earned, wages, reason, inputs: inputs as Prisma.InputJsonValue, bonus, paidEarlier,
      payable: money2(Decimal.max(0, dec(bonus).minus(paidEarlier))),
    };
  });
  await tx.bonusLine.deleteMany({ where: { bonusRunId: run.id } });
  if (rows.length) await tx.bonusLine.createMany({ data: rows });
  return rows;
}

const rateInput = z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/).refine((v) => dec(v).gte(BONUS_MIN_RATE) && dec(v).lte(BONUS_MAX_RATE), "rate");

/** Starts the bonus for an accounting year, or changes its rate. */
export async function setBonus(ctx: ServiceCtx, year: number, rawRate: string) {
  requirePayroll(ctx);
  if (!rateInput.safeParse(rawRate).success) throw badRequest(`The bonus is between ${BONUS_MIN_RATE}% and ${BONUS_MAX_RATE}% of wages.`);
  const rate = rawRate.trim();
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (!Number.isInteger(year) || year < 2000 || financialYearRange(year, ctx.workspace.fyStartMonth).from > today) throw badRequest("Choose an accounting year that has started.");
  await ensurePayroll(prisma, workspaceId);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.bonusRun.findUnique({ where: { workspaceId_year: { workspaceId, year } } });
    if (existing) await openBonus(tx, ctx, existing.id);
    const run = existing
      ? await tx.bonusRun.update({ where: { id: existing.id }, data: { rate } })
      : await tx.bonusRun.create({ data: { workspaceId, year, rate, createdById: ctx.actor.id, createdByName: ctx.actor.name } });
    const rows = await workOutBonus(tx, ctx, run);
    if (!rows.length) throw badRequest("Nobody was employed in that year. Add employees first.");
    await audit(tx, { ...meta(ctx), entityType: "BONUS", entityId: run.id, action: "BONUS_WORKED_OUT", after: { year: yearLabel(year, ctx.workspace.fyStartMonth), rate: `${rate}%`, total: cash(ctx, rows.reduce((s, r) => s.plus(r.payable), dec(0))) } });
    return run;
  }, { timeout: 30000 });
}

/** A bonus that can still change: locked, and not yet on its way to anyone. */
async function openBonus(tx: Tx, ctx: ServiceCtx, id: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM bonus_runs WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  if (!row) throw notFound("That bonus isn't in this workspace.");
  const run = await tx.bonusRun.findUniqueOrThrow({ where: { id }, include: { provision: { select: { status: true, number: true } }, advance: { select: { status: true, number: true } } } });
  if (run.payMonth) throw conflict(`This bonus is being paid with the salaries for ${monthLabel(monthOf(run.payMonth))}. Take it back first to change it.`);
  return run;
}

export const bonusLineInput = z.object({
  wages: amount.or(z.literal("")),
  worked: z.string().trim().regex(/^(\d{1,3}(\.5)?)?$/),
  paidEarlier: amount.or(z.literal("")),
  excluded: z.boolean(),
  note: z.string().trim().max(120),
});

/** What is entered by hand for one employee: wages from before BIZACC, bonus already paid, or leaving them out. */
export async function updateBonusLine(ctx: ServiceCtx, lineId: string, raw: z.input<typeof bonusLineInput>) {
  requirePayroll(ctx);
  const v = bonusLineInput.parse(raw);
  if (v.excluded && !v.note) throw badRequest("Say why they are left out, e.g. dismissed for theft (section 29).");
  return prisma.$transaction(async (tx) => {
    const line = await tx.bonusLine.findFirst({ where: { id: lineId, bonusRun: { workspaceId: ctx.workspace.id } } });
    if (!line) throw notFound("That employee isn't in this bonus. Reload the page.");
    const run = await openBonus(tx, ctx, line.bonusRunId);
    const inputs: BonusInputs = { ...(v.wages ? { wages: v.wages } : {}), ...(v.worked ? { worked: v.worked } : {}), ...(v.paidEarlier && dec(v.paidEarlier).gt(0) ? { paidEarlier: v.paidEarlier } : {}), ...(v.excluded ? { excluded: true } : {}), ...(v.note ? { note: v.note } : {}) };
    await tx.bonusLine.update({ where: { id: lineId }, data: { inputs: inputs as Prisma.InputJsonValue } });
    const rows = await workOutBonus(tx, ctx, run);
    const after = rows.find((r) => r.employeeId === line.employeeId)!;
    await audit(tx, { ...meta(ctx), entityType: "BONUS", entityId: run.id, action: "BONUS_LINE_CHANGED", before: { employee: line.name, ...readInputs(line.inputs), payable: line.payable.toString() }, after: { employee: line.name, ...inputs, payable: after.payable } });
    return { name: line.name, payable: after.payable };
  }, { timeout: 30000 });
}

/** Sets the bonus aside in the books, usually at the year end: it is a cost of the year it was earned in. */
export async function bookBonusProvision(ctx: ServiceCtx, id: string, date: string) {
  requirePayroll(ctx);
  requirePosting(ctx);
  if (!ISO.test(date)) throw badRequest("Choose the date to book it on.");
  if (date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The date can't be in the future.");
  return prisma.$transaction(async (tx) => {
    const run = await openBonus(tx, ctx, id);
    if (live(run.provision)) throw conflict(`This bonus is already booked by entry ${run.provision!.number}. Reverse that entry to book it again.`);
    const fy = financialYearRange(run.year, ctx.workspace.fyStartMonth);
    if (date < fy.from) throw badRequest(`Book it on or after ${formatDate(fy.from)}.`);
    const total = (await tx.bonusLine.findMany({ where: { bonusRunId: id }, select: { payable: true } })).reduce((s, l) => s.plus(l.payable), dec(0));
    if (!total.gt(0)) throw badRequest("There is no bonus to book.");
    const label = yearLabel(run.year, ctx.workspace.fyStartMonth);
    const expense = await ledger(tx, ctx, "EXP-BONUS");
    const provision = await ledger(tx, ctx, "BONUS-PROVISION");
    const what = `Bonus for ${label}`;
    const txn = await createTransaction(ctx, {
      type: "JOURNAL", date, description: `${what} set aside`, reference: `BONUS/${label}`,
      lines: [{ accountId: expense.id, debit: money2(total), credit: "0", description: what }, { accountId: provision.id, debit: "0", credit: money2(total), description: what }],
    }, { db: tx, source: "MANUAL", intent: intentFor(ctx, money2(total)) });
    await tx.bonusRun.update({ where: { id }, data: { provisionTxnId: txn.id, provided: money2(total) } });
    await audit(tx, { ...meta(ctx), entityType: "BONUS", entityId: id, transactionId: txn.id, action: "BONUS_PROVIDED", after: { year: label, amount: cash(ctx, total) } });
    return txn;
  }, { timeout: 30000 });
}

export const payBonusInput = z.discriminatedUnion("how", [
  z.object({ how: z.literal("SALARY"), month: z.string().refine(isMonth) }),
  z.object({ how: z.literal("NOW"), date: z.string().trim().regex(ISO), accountId: z.string().min(1) }),
]);

/**
 * Sends the bonus out: with a month's salaries, or now on its own. Paid on its own it is an advance that the same month's
 * pay run takes back, so the bonus still gets its TDS and shows on the payslip.
 */
export async function payBonus(ctx: ServiceCtx, id: string, raw: z.input<typeof payBonusInput>) {
  requirePayroll(ctx);
  const v = payBonusInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (v.how === "NOW") {
    requirePosting(ctx);
    if (v.date > today) throw badRequest("The payment date can't be in the future.");
  }
  const month = v.how === "NOW" ? v.date.slice(0, 7) : v.month;
  return prisma.$transaction(async (tx) => {
    const run = await openBonus(tx, ctx, id);
    const label = yearLabel(run.year, ctx.workspace.fyStartMonth);
    if (`${month}-01` < financialYearRange(run.year, ctx.workspace.fyStartMonth).from) throw badRequest("That month is before the year this bonus is for.");
    if (month > addDays(today, 200).slice(0, 7)) throw badRequest("Choose a month in the next six months.");
    await requireOpenMonth(tx, workspaceId, month);
    const lines = (await tx.bonusLine.findMany({ where: { bonusRunId: id }, orderBy: { code: "asc" } })).filter((l) => dec(l.payable).gt(0));
    if (!lines.length) throw badRequest("There is no bonus to pay.");
    const total = lines.reduce((s, l) => s.plus(l.payable), dec(0));
    let txn = null;
    if (v.how === "NOW") {
      const account = await tx.account.findFirst({ where: { id: v.accountId, workspaceId, isActive: true, subtype: { in: ["BANK", "CASH", "WALLET"] } } });
      if (!account) throw badRequest("Choose a bank or cash account.");
      const advance = await ledger(tx, ctx, "SALARY-ADVANCE");
      const what = `Bonus for ${label} paid`;
      txn = await createTransaction(ctx, {
        type: "JOURNAL", date: v.date, description: what, reference: `BONUS/${label}/PAID`,
        lines: [{ accountId: advance.id, debit: money2(total), credit: "0", description: `${what}, to adjust in ${monthLabel(month)} salaries` }, { accountId: account.id, debit: "0", credit: money2(total), description: what }],
      }, { db: tx, source: "MANUAL", intent: intentFor(ctx, money2(total)) });
    }
    await tx.payExtra.createMany({ data: lines.map((l) => ({ workspaceId, employeeId: l.employeeId, month: parseISODate(`${month}-01`), kind: "BONUS", label: `Bonus for ${label}`, amount: money2(l.payable), bonusRunId: id, createdByName: ctx.actor.name })) });
    await tx.bonusRun.update({ where: { id }, data: { payMonth: parseISODate(`${month}-01`), advanceTxnId: txn?.id ?? null } });
    const redone = await syncDraft(tx, ctx, month);
    await audit(tx, { ...meta(ctx), entityType: "BONUS", entityId: id, transactionId: txn?.id, action: txn ? "BONUS_PAID_AHEAD" : "BONUS_WITH_SALARY", after: { year: label, month: monthLabel(month), people: lines.length, amount: cash(ctx, total) } });
    return { txn, month, redone, people: lines.length };
  }, { timeout: 30000 });
}

/** Takes a bonus back from a month whose salaries aren't posted yet. */
export async function undoBonusPayment(ctx: ServiceCtx, id: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const run = await tx.bonusRun.findFirst({ where: { id, workspaceId }, include: { advance: { select: { status: true, number: true } } } });
    if (!run?.payMonth) throw notFound("That bonus isn't being paid.");
    const month = monthOf(run.payMonth);
    await requireOpenMonth(tx, workspaceId, month);
    if (live(run.advance)) throw conflict(`This bonus was paid by entry ${run.advance!.number}. Reverse that entry first if the money didn't go out.`);
    await tx.payExtra.deleteMany({ where: { bonusRunId: id } });
    await tx.salaryBankFile.updateMany({ where: { bonusRunId: id, status: "CREATED" }, data: { status: "CANCELLED" } });
    await tx.bonusRun.update({ where: { id }, data: { payMonth: null, advanceTxnId: null } });
    await syncDraft(tx, ctx, month);
    await audit(tx, { ...meta(ctx), entityType: "BONUS", entityId: id, action: "BONUS_TAKEN_BACK", before: { month: monthLabel(month) } });
  }, { timeout: 30000 });
}

export async function deleteBonus(ctx: ServiceCtx, id: string) {
  requirePayroll(ctx);
  return prisma.$transaction(async (tx) => {
    const run = await openBonus(tx, ctx, id);
    if (live(run.provision)) throw conflict(`This bonus is booked by entry ${run.provision!.number}. Reverse that entry before deleting it.`);
    await tx.bonusRun.delete({ where: { id } });
    await audit(tx, { ...meta(ctx), entityType: "BONUS", entityId: id, action: "BONUS_DELETED", before: { year: yearLabel(run.year, ctx.workspace.fyStartMonth) } });
  });
}

/** The bonus page: the years to choose from and the chosen year's working. */
export async function bonusView(ctx: ServiceCtx, wanted?: number | null) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  await ensurePayroll(prisma, workspaceId);
  const fyStart = ctx.workspace.fyStartMonth;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const current = financialYearFor(today, fyStart).startYear;
  const [runs, settings, first] = await Promise.all([
    prisma.bonusRun.findMany({ where: { workspaceId }, select: { year: true }, orderBy: { year: "desc" } }), payrollSettings(prisma, workspaceId),
    prisma.employee.findFirst({ where: { workspaceId }, orderBy: { joinDate: "asc" }, select: { joinDate: true } }),
  ]);
  const oldest = first ? financialYearFor(isoDate(first.joinDate), fyStart).startYear : current;
  const years = [...new Set([...runs.map((r) => r.year), ...[current, current - 1].filter((y) => y >= Math.min(oldest, current))])].sort((a, b) => b - a);
  // The latest bonus on the go; otherwise the year that ended last, which is the one due, if its salaries are here.
  const last = financialYearRange(current - 1, fyStart);
  const paidLast = years.includes(current - 1) && (await prisma.payRun.count({ where: { workspaceId, status: "POSTED", month: { gte: parseISODate(last.from), lte: parseISODate(last.to) } } })) > 0;
  const year = wanted && years.includes(wanted) ? wanted : runs[0]?.year ?? (paidLast ? current - 1 : current);
  const fy = financialYearRange(year, fyStart);
  const run = await prisma.bonusRun.findUnique({
    where: { workspaceId_year: { workspaceId, year } },
    include: { lines: { orderBy: { code: "asc" } }, provision: { select: { id: true, number: true, status: true, date: true } }, advance: { select: { id: true, number: true, status: true, date: true } } },
  });
  // Months of the year with no salaries posted here: their wages have to be entered by hand.
  const posted = new Set((await prisma.payRun.findMany({ where: { workspaceId, status: "POSTED", month: { gte: parseISODate(fy.from), lte: parseISODate(fy.to) } }, select: { month: true } })).map((r) => monthOf(r.month)));
  const missing: string[] = [];
  const upTo = fy.to < today ? fy.to.slice(0, 7) : addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const begin = first && isoDate(first.joinDate) > fy.from ? isoDate(first.joinDate).slice(0, 7) : fy.from.slice(0, 7);
  for (let k = begin; k <= upTo; k = nextMonth(k)) if (!posted.has(k)) missing.push(k);
  const sum = (f: (l: NonNullable<typeof run>["lines"][number]) => Prisma.Decimal) => money2((run?.lines ?? []).reduce((s, l) => s.plus(f(l)), dec(0)));
  const month = run?.payMonth ? monthOf(run.payMonth) : null;
  return {
    years: years.map((y) => ({ year: y, label: yearLabel(y, fyStart), started: runs.some((r) => r.year === y) })),
    year, label: yearLabel(year, fyStart), from: fy.from, to: fy.to, over: fy.to < today, dueBy: bonusDueBy(fy.to), missing,
    limits: { eligibility: settings.bonusEligibility, ceiling: settings.bonusCeiling, minimumWage: settings.bonusMinimumWage },
    run: run && {
      id: run.id, rate: run.rate.toString(), createdByName: run.createdByName,
      lines: run.lines.map((l) => ({ id: l.id, employeeId: l.employeeId, code: l.code, name: l.name, worked: Number(l.worked), earned: money2(l.earned), wages: money2(l.wages), reason: l.reason, inputs: readInputs(l.inputs), bonus: money2(l.bonus), paidEarlier: money2(l.paidEarlier), payable: money2(l.payable) })),
      totals: { wages: money2(run.lines.filter((l) => !l.reason).reduce((s, l) => s.plus(l.wages), dec(0))), bonus: sum((l) => l.bonus), paidEarlier: sum((l) => l.paidEarlier), payable: sum((l) => l.payable), people: run.lines.filter((l) => dec(l.payable).gt(0)).length },
      provision: run.provision ? { ...run.provision, date: isoDate(run.provision.date), live: live(run.provision), amount: money2(run.provided) } : null,
      advance: run.advance ? { ...run.advance, date: isoDate(run.advance.date), live: live(run.advance) } : null,
      month, monthLabel: month ? monthLabel(month) : null, monthPosted: month ? await monthPosted(prisma, workspaceId, month) : false,
    },
  };
}
export type BonusView = Awaited<ReturnType<typeof bonusView>>;

/** The bonus register for a year. */
export async function bonusCsv(ctx: ServiceCtx, id: string) {
  requirePayroll(ctx);
  const run = await prisma.bonusRun.findFirst({ where: { id, workspaceId: ctx.workspace.id }, include: { lines: { orderBy: { code: "asc" }, include: { employee: { select: { designation: true } } } }, advance: { select: { date: true, status: true } } } });
  if (!run) return null;
  const label = yearLabel(run.year, ctx.workspace.fyStartMonth);
  const paid = live(run.advance) ? formatDate(isoDate(run.advance!.date)) : run.payMonth ? `With ${monthLabel(monthOf(run.payMonth))} salaries` : "";
  const q = (v: string | number) => (/[",\n]/.test(String(v)) || /^[=+@-]/.test(String(v)) ? `"${/^[=+@-]/.test(String(v)) ? "'" : ""}${String(v).replace(/"/g, '""')}"` : String(v));
  const rows = [
    ["Sr no", "Code", "Name", "Designation", "Days worked in the year", "Wages earned", "Wages counted for bonus", "Rate %", "Bonus", "Paid earlier", "Payable", "Paid on", "Note"],
    ...run.lines.map((l, i) => [i + 1, l.code, l.name, l.employee.designation ?? "", l.worked.toString(), money2(l.earned), money2(l.wages), run.rate.toString(), money2(l.bonus), money2(l.paidEarlier), money2(l.payable), dec(l.payable).gt(0) ? paid : "", l.reason ?? readInputs(l.inputs).note ?? ""]),
  ];
  return { name: `Bonus-register-${label}.csv`, type: "text/csv; charset=utf-8", body: "\ufeff" + rows.map((r) => r.map(q).join(",")).join("\r\n") + "\r\n" };
}

// ───────────────────────── Gratuity ─────────────────────────

export type GratuityScope = "ALL" | "VESTED";
type GratuityRow = { employeeId: string; code: string; name: string; joined: string; service: { years: number; months: number; days: number }; years: number; wages: string; amount: string; due: boolean; why: string; leaving: boolean };

async function gratuityRows(db: Db, ctx: ServiceCtx, asOf: string, settings: PayrollSettingsView): Promise<GratuityRow[]> {
  const workspaceId = ctx.workspace.id;
  const [employees, extras] = await Promise.all([
    db.employee.findMany({ where: { workspaceId, joinDate: { lte: parseISODate(asOf) }, OR: [{ leaveDate: null, isActive: true }, { leaveDate: { gt: parseISODate(asOf) } }] }, include: withSalary, orderBy: { code: "asc" } }),
    db.payExtra.findMany({ where: { workspaceId, kind: "GRATUITY" }, include: { employee: { select: { code: true, name: true, joinDate: true, leaveDate: true } } } }),
  ]);
  const rows: GratuityRow[] = employees.map((e) => {
    const wages = monthlyWages(e, settings);
    const g = gratuityFor({ joinDate: isoDate(e.joinDate), lastDay: asOf, wages, fixedTerm: e.fixedTerm, covered: e.gratuity, ceiling: settings.gratuityCeiling });
    return { employeeId: e.id, code: e.code, name: e.name, joined: isoDate(e.joinDate), service: g.service, years: g.years, wages: money2(wages), amount: e.gratuity ? g.amount : "0.00", due: g.due, why: g.why, leaving: false };
  });
  // Gratuity settled for people who left, still to go out with a month's salaries.
  for (const x of extras) {
    if (!x.employee.leaveDate || isoDate(x.employee.leaveDate) > asOf || (await monthPosted(db, workspaceId, monthOf(x.month)))) continue;
    const d = (x.details ?? {}) as { years?: number; wages?: string; service?: GratuityRow["service"] };
    rows.push({ employeeId: x.employeeId, code: x.employee.code, name: x.employee.name, joined: isoDate(x.employee.joinDate), service: d.service ?? { years: 0, months: 0, days: 0 }, years: d.years ?? 0, wages: d.wages ?? "0.00", amount: money2(x.amount), due: true, why: `Left; to be paid with ${monthLabel(monthOf(x.month))} salaries`, leaving: true });
  }
  return rows;
}
const inScope = (rows: GratuityRow[], scope: GratuityScope) => rows.filter((r) => scope === "ALL" || r.due);
const totalOf = (rows: GratuityRow[]) => rows.reduce((s, r) => s.plus(r.amount), dec(0));

/** What gratuity is owed for service so far, what is already set aside, and who is leaving. */
export async function gratuityView(ctx: ServiceCtx, asOf?: string | null) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const settings = await payrollSettings(prisma, workspaceId);
  const day = asOf && ISO.test(asOf) && asOf <= today ? asOf : today;
  const [rows, provided, history, leavers] = await Promise.all([
    gratuityRows(prisma, ctx, day, settings), provisionBalance(prisma, workspaceId, "GRATUITY-PROVISION"),
    prisma.gratuityProvision.findMany({ where: { workspaceId }, orderBy: [{ asOf: "desc" }, { createdAt: "desc" }], take: 12, include: { transaction: { select: { id: true, number: true, status: true } } } }),
    prisma.employee.findMany({ where: { workspaceId, exitReason: { not: null } }, orderBy: { leaveDate: "desc" }, take: 20, include: { payExtras: { orderBy: { kind: "asc" } } } }),
  ]);
  const exits = [];
  for (const e of leavers) {
    const mine = e.payExtras.filter((x) => (x.details as { settlement?: boolean } | null)?.settlement);
    const months = [...new Set(mine.map((x) => monthOf(x.month)))];
    const done = (await Promise.all(months.map((k) => monthPosted(prisma, workspaceId, k)))).some(Boolean);
    exits.push({
      id: e.id, code: e.code, name: e.name, lastDay: isoDate(e.leaveDate!), reason: EXIT_REASONS.find((r) => r.key === e.exitReason)?.label ?? e.exitReason!, months: months.map(monthLabel), paid: done,
      dueBy: gratuityDueBy(isoDate(e.leaveDate!)), items: mine.map((x) => ({ id: x.id, label: x.label, amount: money2(x.amount) })),
    });
  }
  return {
    today, asOf: day, rows, ceiling: settings.gratuityCeiling, all: money2(totalOf(inScope(rows, "ALL"))), vested: money2(totalOf(inScope(rows, "VESTED"))), provided: money2(provided),
    history: history.map((h) => ({ id: h.id, asOf: isoDate(h.asOf), scope: h.scope as GratuityScope, liability: money2(h.liability), change: money2(h.change), entry: h.transaction, live: live(h.transaction), by: h.createdByName })),
    exits,
  };
}

/** Brings the provision in the books to what is owed on a day: the difference goes to expense (or back from it). */
export async function bookGratuity(ctx: ServiceCtx, asOf: string, scope: GratuityScope) {
  requirePayroll(ctx);
  requirePosting(ctx);
  if (!ISO.test(asOf) || asOf > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("Choose a date that isn't in the future.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const settings = await payrollSettings(tx, workspaceId);
    const rows = inScope(await gratuityRows(tx, ctx, asOf, settings), scope);
    const liability = totalOf(rows);
    // Serialises two people booking at once.
    await tx.$queryRaw`SELECT "workspaceId" FROM payroll_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    if (await tx.gratuityProvision.findFirst({ where: { workspaceId, transaction: { status: "PENDING_APPROVAL" } }, select: { id: true } })) throw conflict("An earlier gratuity entry is still waiting for approval. Approve or reject it first.");
    const change = liability.minus(await provisionBalance(tx, workspaceId, "GRATUITY-PROVISION"));
    if (change.isZero()) throw badRequest("The provision already matches what is owed. There is nothing to book.");
    const expense = await ledger(tx, ctx, "EXP-GRATUITY");
    const provision = await ledger(tx, ctx, "GRATUITY-PROVISION");
    const size = money2(change.abs());
    const what = `Gratuity for service up to ${formatDate(asOf)}`;
    const [debit, credit] = change.gt(0) ? [expense, provision] : [provision, expense];
    const txn = await createTransaction(ctx, {
      type: "JOURNAL", date: asOf, description: change.gt(0) ? what : `${what}: less than was set aside`, reference: `GRATUITY/${asOf}`,
      lines: [{ accountId: debit.id, debit: size, credit: "0", description: what }, { accountId: credit.id, debit: "0", credit: size, description: what }],
    }, { db: tx, source: "MANUAL", intent: intentFor(ctx, size) });
    await tx.gratuityProvision.create({ data: { workspaceId, asOf: parseISODate(asOf), scope, liability: money2(liability), change: money2(change), transactionId: txn.id, rows: rows.map((r) => ({ code: r.code, name: r.name, years: r.years, wages: r.wages, amount: r.amount })), createdByName: ctx.actor.name } });
    await audit(tx, { ...meta(ctx), entityType: "GRATUITY", entityId: workspaceId, transactionId: txn.id, action: "GRATUITY_PROVIDED", after: { asOf: formatDate(asOf), owed: cash(ctx, liability), change: cash(ctx, change) } });
    return { txn, liability: money2(liability) };
  }, { timeout: 30000 });
}

// ───────────────────────── Leave encashment and final settlement ─────────────────────────

/** This month, or the next one whose salaries aren't posted. */
export async function nextOpenMonth(db: Db, workspaceId: string, from: string) {
  let month = from;
  for (let i = 0; i < 24 && (await monthPosted(db, workspaceId, month)); i++) month = nextMonth(month);
  return month;
}

async function person(db: Db, workspaceId: string, employeeId: string) {
  const e = await db.employee.findFirst({ where: { id: employeeId, workspaceId }, include: withSalary });
  if (!e) throw notFound("That employee isn't in this workspace.");
  return e;
}

export const encashInput = z.object({ employeeId: z.string().min(1), leaveTypeId: z.string().min(1), days: z.string().trim().regex(/^\d{1,3}(\.5)?$/), date: z.string().trim().regex(ISO), month: z.string().refine(isMonth) });

/** Pays out unused leave of someone still employed, with a month's salaries. It is taxed as salary. */
export async function encashLeave(ctx: ServiceCtx, raw: z.input<typeof encashInput>) {
  requirePayroll(ctx);
  const v = encashInput.parse(raw);
  if (!dec(v.days).gt(0)) throw badRequest("Enter the days to pay out.");
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (v.date > today) throw badRequest("The date can't be in the future.");
  if (v.month < v.date.slice(0, 7)) throw badRequest("Pay it with the salaries of the same month or a later one.");
  await ensureLeave(prisma, workspaceId, today);
  const settings = await payrollSettings(prisma, workspaceId);
  if (v.date < settings.leaveFrom!) throw badRequest(`Leave balances are kept from ${formatDate(settings.leaveFrom!)}. Choose a later date.`);
  return prisma.$transaction(async (tx) => {
    // Serialises two encashments of the same balance.
    await tx.$queryRaw`SELECT id FROM employees WHERE id = ${v.employeeId} FOR UPDATE`;
    const e = await person(tx, workspaceId, v.employeeId);
    const types = await leaveTypes(tx, workspaceId);
    const type = types.find((t) => t.id === v.leaveTypeId);
    if (!type?.encashable) throw badRequest("That kind of leave can't be paid out. It can be changed under Attendance, Leave set-up.");
    const have = Math.min(...(await Promise.all([v.date, today].map(async (d) => (await balancesFor(tx, workspaceId, [e], d, settings, types)).get(e.id)!.get(type.id)!.balance))));
    if (Number(v.days) > have) throw badRequest(`${e.name} has ${have} ${have === 1 ? "day" : "days"} of ${type.name.toLowerCase()} on ${formatDate(v.date)}.`);
    await requireOpenMonth(tx, workspaceId, v.month);
    const wages = monthlyWages(e, settings);
    const pay = encashment(v.days, wages, settings.leaveDivisor);
    if (!dec(pay).gt(0)) throw badRequest(`${e.name} has no salary set up, so the leave has no value yet.`);
    const entry = await tx.leaveEntry.create({ data: { workspaceId, employeeId: e.id, leaveTypeId: type.id, kind: "ENCASHED", date: parseISODate(v.date), days: v.days, note: `Paid with ${monthLabel(v.month)} salaries`, createdByName: ctx.actor.name } });
    await tx.payExtra.create({ data: { workspaceId, employeeId: e.id, month: parseISODate(`${v.month}-01`), kind: "LEAVE", label: `Leave encashment (${v.days} ${v.days === "1" ? "day" : "days"})`, amount: pay, details: { days: v.days, wages: money2(wages), divisor: settings.leaveDivisor }, leaveEntryId: entry.id, createdByName: ctx.actor.name } });
    const redone = await syncDraft(tx, ctx, v.month);
    await audit(tx, { ...meta(ctx), entityType: "EMPLOYEE", entityId: e.id, action: "LEAVE_ENCASHED", after: { employee: e.name, leave: type.name, days: v.days, amount: cash(ctx, pay), month: monthLabel(v.month) } });
    return { name: e.name, amount: pay, month: v.month, redone };
  }, { timeout: 30000 });
}

/** Takes back leave encashed, while the month it is paid with isn't posted. */
export async function undoEncashment(ctx: ServiceCtx, extraId: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const x = await tx.payExtra.findFirst({ where: { id: extraId, workspaceId, kind: "LEAVE" }, include: { employee: { select: { name: true } } } });
    if (!x) throw notFound("That encashment isn't there any more.");
    if ((x.details as { settlement?: boolean } | null)?.settlement) throw conflict("This is part of a final settlement. Undo the settlement on the Gratuity page.");
    const month = monthOf(x.month);
    await requireOpenMonth(tx, workspaceId, month);
    // Deleting the balance entry takes the pay with it.
    if (x.leaveEntryId) await tx.leaveEntry.delete({ where: { id: x.leaveEntryId } });
    else await tx.payExtra.delete({ where: { id: x.id } });
    await syncDraft(tx, ctx, month);
    await audit(tx, { ...meta(ctx), entityType: "EMPLOYEE", entityId: x.employeeId, action: "LEAVE_ENCASHMENT_UNDONE", before: { label: x.label, amount: cash(ctx, money2(x.amount)), month: monthLabel(month) } });
    return x.employee.name;
  }, { timeout: 30000 });
}

const isReason = (v: string): v is ExitReason => EXIT_REASONS.some((r) => r.key === v);

async function settlementFor(db: Db, ctx: ServiceCtx, employeeId: string, lastDay: string, reason: ExitReason) {
  const workspaceId = ctx.workspace.id;
  const e = await person(db, workspaceId, employeeId);
  if (lastDay < isoDate(e.joinDate)) throw badRequest(`${e.name} joined on ${formatDate(isoDate(e.joinDate))}.`);
  const settings = await payrollSettings(db, workspaceId);
  const types = await leaveTypes(db, workspaceId);
  const wages = monthlyWages(e, settings);
  const gratuity = gratuityFor({ joinDate: isoDate(e.joinDate), lastDay, wages, fixedTerm: e.fixedTerm || reason === "CONTRACT", covered: e.gratuity, reason, ceiling: settings.gratuityCeiling });
  const balances = (await balancesFor(db, workspaceId, [{ id: e.id, joinDate: e.joinDate, leaveDate: parseISODate(lastDay) }], lastDay, settings, types)).get(e.id)!;
  const leave = types.filter((t) => t.encashable).map((t) => {
    const days = Math.max(0, balances.get(t.id)?.balance ?? 0);
    return { id: t.id, name: t.name, days, amount: encashment(days, wages, settings.leaveDivisor) };
  });
  return { employee: e, settings, wages, gratuity, leave };
}

/** What someone leaving is due, to check before it is saved. */
export async function settlementPreview(ctx: ServiceCtx, employeeId: string, lastDay: string, reason: string) {
  requirePayroll(ctx);
  if (!ISO.test(lastDay) || !isReason(reason)) return null;
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  await ensureLeave(prisma, workspaceId, today);
  const s = await settlementFor(prisma, ctx, employeeId, lastDay, reason);
  const g = s.gratuity;
  // Dismissal can forfeit gratuity (section 53(8)); that is for the employer to decide, so it isn't filled in.
  const suggested = g.due && reason !== "DISMISSED" ? g.amount : "0.00";
  // Only leave paid out on retirement is clearly free of tax; anything else is left for the employer to enter.
  const leaveExempt = reason === "RETIRED"
    ? leaveExemption({ amount: money2(s.leave.reduce((t, l) => t.plus(l.amount), dec(0))), basic: basicPay(s.employee), days: s.leave.reduce((t, l) => t + l.days, 0), completedYears: g.service.years })
    : "0.00";
  return {
    id: s.employee.id, code: s.employee.code, name: s.employee.name, joined: isoDate(s.employee.joinDate), lastDay, reason, wages: money2(s.wages), divisor: s.settings.leaveDivisor, ceiling: s.settings.gratuityCeiling,
    gratuity: { ...g, suggested }, leave: s.leave, leaveExempt, gratuityBy: gratuityDueBy(lastDay), month: await nextOpenMonth(prisma, workspaceId, lastDay.slice(0, 7)), already: s.employee.exitReason !== null,
    future: lastDay > today, serviceDays: dayCount(isoDate(s.employee.joinDate), lastDay),
  };
}
export type SettlementPreview = NonNullable<Awaited<ReturnType<typeof settlementPreview>>>;

export const settlementInput = z.object({
  employeeId: z.string().min(1), lastDay: z.string().trim().regex(ISO), reason: z.string().refine(isReason), month: z.string().refine(isMonth),
  gratuity: amount.or(z.literal("")).transform((v) => v || "0"),
  gratuityExempt: amount.or(z.literal("")).transform((v) => v || "0"),
  leave: z.record(z.string(), z.string().trim().regex(/^(\d{1,3}(\.5)?)?$/)),
  leaveExempt: amount.or(z.literal("")).transform((v) => v || "0"),
});

/** Records that someone is leaving, and puts their gratuity and unused leave into a month's salaries. */
export async function settle(ctx: ServiceCtx, raw: z.input<typeof settlementInput>) {
  requirePayroll(ctx);
  const v = settlementInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (v.month < v.lastDay.slice(0, 7)) throw badRequest("Pay it with the salaries of their last month or a later one.");
  if (v.lastDay > addDays(today, 200)) throw badRequest("That leaving date is more than six months away.");
  await ensureLeave(prisma, workspaceId, today);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM employees WHERE id = ${v.employeeId} FOR UPDATE`;
    const s = await settlementFor(tx, ctx, v.employeeId, v.lastDay, v.reason as ExitReason);
    const e = s.employee;
    if (await tx.payExtra.count({ where: { employeeId: e.id, details: { path: ["settlement"], equals: true } } })) throw conflict(`${e.name} already has a final settlement. Undo it first to work it out again.`);
    // Their salary stops on the last day, so the months from it on must still be open.
    const oldLast = e.leaveDate ? isoDate(e.leaveDate) : null;
    if (oldLast !== v.lastDay) {
      const run = await tx.payRun.findFirst({ where: { workspaceId, month: { gte: parseISODate(`${v.lastDay.slice(0, 7)}-01`) }, lines: { some: { employeeId: e.id, paidDays: { gt: 0 } } } }, orderBy: { month: "asc" } });
      if (run && (await monthPosted(tx, workspaceId, monthOf(run.month)))) throw conflict(`${e.name} is already paid for ${monthLabel(monthOf(run.month))} without a leaving date. Reverse that salary entry first, or give a last day after it.`);
    }
    await requireOpenMonth(tx, workspaceId, v.month);
    const gratuity = dec(v.gratuity);
    if (gratuity.gt(0) && !e.gratuity) throw badRequest(`Gratuity is switched off for ${e.name}. Turn it on under Employees first.`);
    if (dec(v.gratuityExempt).gt(gratuity)) throw badRequest("The tax-free part of the gratuity is more than the gratuity.");
    const monthDate = parseISODate(`${v.month}-01`);
    await tx.employee.update({ where: { id: e.id }, data: { leaveDate: parseISODate(v.lastDay), exitReason: v.reason, isActive: v.lastDay >= today } });
    if (gratuity.gt(0)) {
      await tx.payExtra.create({ data: { workspaceId, employeeId: e.id, month: monthDate, kind: "GRATUITY", label: "Gratuity", amount: money2(gratuity), exempt: money2(v.gratuityExempt), details: { settlement: true, service: s.gratuity.service, years: s.gratuity.years, wages: money2(s.wages), worked: s.gratuity.amount, reason: v.reason }, createdByName: ctx.actor.name } });
    }
    let leaveTotal = dec(0);
    const parts = Object.entries(v.leave).filter(([, d]) => d && dec(d).gt(0));
    const planned = parts.map(([id, d]) => {
      const t = s.leave.find((x) => x.id === id);
      if (!t) throw badRequest("One of the kinds of leave can't be paid out. Reload the page.");
      if (Number(d) > t.days) throw badRequest(`${e.name} has ${t.days} ${t.days === 1 ? "day" : "days"} of ${t.name.toLowerCase()} left.`);
      const pay = encashment(d, s.wages, s.settings.leaveDivisor);
      leaveTotal = leaveTotal.plus(pay);
      return { id, days: d, pay };
    }).filter((p) => dec(p.pay).gt(0));
    let free = dec(v.leaveExempt);
    if (free.gt(leaveTotal)) throw badRequest("The tax-free part of the leave encashment is more than the encashment.");
    for (const p of planned) {
      const entry = await tx.leaveEntry.create({ data: { workspaceId, employeeId: e.id, leaveTypeId: p.id, kind: "ENCASHED", date: parseISODate(v.lastDay), days: p.days, note: "Final settlement", createdByName: ctx.actor.name } });
      const exempt = Decimal.min(free, p.pay);
      free = free.minus(exempt);
      await tx.payExtra.create({ data: { workspaceId, employeeId: e.id, month: monthDate, kind: "LEAVE", label: `Leave encashment (${p.days} ${p.days === "1" ? "day" : "days"})`, amount: p.pay, exempt: money2(exempt), details: { settlement: true, days: p.days, wages: money2(s.wages), divisor: s.settings.leaveDivisor }, leaveEntryId: entry.id, createdByName: ctx.actor.name } });
    }
    // Their last month and the month it is all paid with.
    let redone = false;
    for (const k of new Set([v.lastDay.slice(0, 7), v.month])) redone = (await syncDraft(tx, ctx, k)) || redone;
    await audit(tx, { ...meta(ctx), entityType: "EMPLOYEE", entityId: e.id, action: "SETTLEMENT_SAVED", after: { employee: e.name, lastDay: formatDate(v.lastDay), reason: EXIT_REASONS.find((r) => r.key === v.reason)!.label, gratuity: cash(ctx, gratuity), leave: cash(ctx, leaveTotal), month: monthLabel(v.month) } });
    return { name: e.name, total: money2(gratuity.plus(leaveTotal)), month: v.month, redone };
  }, { timeout: 30000 });
}

/** Undoes a settlement (and the leaving date) while nothing of it is posted. */
export async function undoSettlement(ctx: ServiceCtx, employeeId: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const e = await tx.employee.findFirst({ where: { id: employeeId, workspaceId, exitReason: { not: null } }, include: { payExtras: true } });
    if (!e) throw notFound("That employee has no final settlement.");
    const mine = e.payExtras.filter((x) => (x.details as { settlement?: boolean } | null)?.settlement);
    const months = new Set([...mine.map((x) => monthOf(x.month)), ...(e.leaveDate ? [isoDate(e.leaveDate).slice(0, 7)] : [])]);
    for (const month of months) await requireOpenMonth(tx, workspaceId, month);
    await tx.payExtra.deleteMany({ where: { id: { in: mine.map((x) => x.id) } } });
    await tx.leaveEntry.deleteMany({ where: { id: { in: mine.flatMap((x) => (x.leaveEntryId ? [x.leaveEntryId] : [])) } } });
    await tx.employee.update({ where: { id: e.id }, data: { leaveDate: null, exitReason: null, isActive: true } });
    for (const month of months) await syncDraft(tx, ctx, month);
    await audit(tx, { ...meta(ctx), entityType: "EMPLOYEE", entityId: e.id, action: "SETTLEMENT_UNDONE", before: { employee: e.name, lastDay: e.leaveDate ? formatDate(isoDate(e.leaveDate)) : null, amounts: mine.map((x) => `${x.label} ${cash(ctx, money2(x.amount))}`) } });
    return e.name;
  }, { timeout: 30000 });
}
