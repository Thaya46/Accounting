/**
 * TDS on salaries for a tax year: what each employee declared, the year's working, Form 16
 * (salary certificate) and the quarterly salary TDS return, all from posted pay runs.
 */
import { csvSafeCell } from "@/lib/export/formats";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, notFound } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { isoDate, todayInTimeZone } from "@/lib/dates";
import type { ServiceCtx } from "./transactions";
import { BSR_RE, declarationOf, payrollSettings, requirePayroll, SERIAL_RE } from "./payroll";
import type { PayLine } from "./payroll-rules";
import { validPan, quarterRange } from "./tds-rules";
import { ageAtYearEnd, cheaperRegime, LIMITS, NO_DECLARATION, salaryWorking, type Declaration, type YearPay } from "./salary-tax";

/** Form and section names under the Income-tax Act, 2025, with the 1961 names most people still use. */
export const SALARY_TDS = {
  section: "392", oldSection: "192",
  /** Annexure I section code for employees of a non-government employer. */
  sectionCode: "1002",
  /** Both downloaded from TRACES only; BIZACC gives the working behind them. */
  certificate: "Form 130", oldCertificate: "Form 16",
  nonSalaryCertificate: "Form 131", oldNonSalaryCertificate: "Form 16A",
  return: "Form 138", oldReturn: "Form 24Q",
  declaration: "Form 124", oldDeclaration: "Form 12BB",
};

const DEAD = ["REVERSED", "REJECTED"] as const;
const yearStart = (taxYear: number) => new Date(Date.UTC(taxYear, 3, 1));
const yearEnd = (taxYear: number) => new Date(Date.UTC(taxYear + 1, 3, 1));
export const taxYearLabel = (taxYear: number) => `${taxYear}-${String((taxYear + 1) % 100).padStart(2, "0")}`;
/** The tax year a day falls in: 2026 for 1 April 2026 to 31 March 2027. */
export const taxYearOfDay = (iso: string) => Number(iso.slice(0, 4)) - (Number(iso.slice(5, 7)) < 4 ? 1 : 0);
const monthKey = (d: Date) => isoDate(d).slice(0, 7);

export type ChallanSlice = { paymentId: string; amount: string; date: string; bsr: string | null; serial: string | null };

/**
 * Shares one month's TDS deposits out among the employees it was deducted from, in employee-code
 * order; an employee whose TDS spans two deposits gets a slice of each. What no deposit covers is left over.
 */
export function allocateChallans(lines: { employeeId: string; tds: Decimal | string }[], payments: { id: string; amount: Decimal | string; date: string; bsr: string | null; serial: string | null }[]) {
  const left = payments.map((p) => ({ ...p, left: dec(p.amount) }));
  const out = new Map<string, { slices: ChallanSlice[]; undeposited: Decimal }>();
  for (const l of lines) {
    let need = dec(l.tds);
    const slices: ChallanSlice[] = [];
    for (const p of left) {
      if (!need.gt(0)) break;
      if (!p.left.gt(0)) continue;
      const take = Decimal.min(need, p.left);
      slices.push({ paymentId: p.id, amount: money2(take), date: p.date, bsr: p.bsr, serial: p.serial });
      p.left = p.left.minus(take);
      need = need.minus(take);
    }
    out.set(l.employeeId, { slices, undeposited: need });
  }
  return out;
}

/** Posted pay runs of a tax year (or part of it), with their TDS deposits. */
async function postedRuns(workspaceId: string, from: Date, to: Date) {
  return prisma.payRun.findMany({
    where: { workspaceId, status: "POSTED", month: { gte: from, lt: to }, transaction: { status: "POSTED" } },
    include: {
      transaction: { select: { date: true } },
      lines: { orderBy: { code: "asc" } },
      payments: { where: { head: "TDS", transaction: { status: { notIn: [...DEAD] } } }, include: { transaction: { select: { date: true, number: true } } }, orderBy: [{ transaction: { date: "asc" } }, { createdAt: "asc" }] },
    },
    orderBy: { month: "asc" },
  });
}
type Run = Awaited<ReturnType<typeof postedRuns>>[number];

export type MonthRow = { month: string; paidOn: string; gross: string; tds: string; challans: ChallanSlice[]; undeposited: string };

/** Each employee's months in the runs: pay, TDS and the deposits that cover it, plus the year's pay as the tax working needs it. */
async function perEmployee(workspaceId: string, runs: Run[]) {
  const components = await prisma.payComponent.findMany({ where: { workspaceId }, select: { id: true, isWage: true, taxHead: true } });
  const hra = new Set(components.filter((c) => c.taxHead === "HRA").map((c) => c.id));
  const wage = new Set(components.filter((c) => c.isWage).map((c) => c.id));
  const by = new Map<string, { months: MonthRow[]; pay: { gross: Decimal; exempt: Decimal; hra: Decimal; wages: Decimal; pf: Decimal; pt: Decimal }; tds: Decimal; deposited: Decimal }>();
  for (const run of runs) {
    const shares = allocateChallans(
      run.lines.filter((l) => dec(l.tds).gt(0)),
      run.payments.map((p) => ({ id: p.id, amount: p.amount, date: isoDate(p.transaction.date), bsr: p.bsrCode, serial: p.challanSerial })),
    );
    for (const l of run.lines) {
      const e = by.get(l.employeeId) ?? { months: [], pay: { gross: dec(0), exempt: dec(0), hra: dec(0), wages: dec(0), pf: dec(0), pt: dec(0) }, tds: dec(0), deposited: dec(0) };
      const earned = l.earnings as unknown as PayLine[];
      const part = (ids: Set<string>) => earned.filter((x) => ids.has(x.componentId)).reduce((s, x) => s.plus(x.amount), dec(0));
      const share = shares.get(l.employeeId) ?? { slices: [], undeposited: dec(0) };
      e.months.push({ month: monthKey(run.month), paidOn: isoDate(run.transaction!.date), gross: money2(l.gross), tds: money2(l.tds), challans: share.slices, undeposited: money2(share.undeposited) });
      e.pay = { gross: e.pay.gross.plus(l.gross), exempt: e.pay.exempt.plus(l.exempt), hra: e.pay.hra.plus(part(hra)), wages: e.pay.wages.plus(part(wage)), pf: e.pay.pf.plus(l.pfEmployee), pt: e.pay.pt.plus(l.pt) };
      e.tds = e.tds.plus(l.tds);
      e.deposited = e.deposited.plus(dec(l.tds).minus(share.undeposited));
      by.set(l.employeeId, e);
    }
  }
  return { by, hra, wage };
}

const payOf = (p: { gross: Decimal; exempt: Decimal; hra: Decimal; wages: Decimal; pf: Decimal; pt: Decimal }): YearPay => ({ gross: money2(p.gross), exempt: money2(p.exempt), hra: money2(p.hra), wages: money2(p.wages), pf: money2(p.pf), pt: money2(p.pt) });

// ───────────────────────── The year, per employee ─────────────────────────

/** Every employee paid in the tax year (or on the rolls now): declaration, pay so far, the year's projected working and TDS still to deduct. */
export async function taxYearOverview(ctx: ServiceCtx, taxYear: number) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const [runs, employees, declared] = await Promise.all([
    postedRuns(workspaceId, yearStart(taxYear), yearEnd(taxYear)),
    prisma.employee.findMany({ where: { workspaceId }, include: { salary: true }, orderBy: { code: "asc" } }),
    prisma.employeeTaxYear.findMany({ where: { workspaceId, taxYear } }),
  ]);
  const { by, hra, wage } = await perEmployee(workspaceId, runs);
  const declarations = new Map(declared.map((d) => [d.employeeId, d]));
  const components = await prisma.payComponent.findMany({ where: { workspaceId, kind: "EARNING", variable: false }, select: { id: true } });
  const fixedEarning = new Set(components.map((c) => c.id));
  const lastRun = runs.length ? monthKey(runs[runs.length - 1].month) : null;
  const yearLastMonth = `${taxYear + 1}-03`;
  const startOfYear = `${taxYear}-04`;
  // The first month still to be paid: this month, or the one after the last pay run.
  const resume = maxMonth(todayInTimeZone(ctx.workspace.timeZone).slice(0, 7), lastRun ? nextMonthKey(lastRun) : startOfYear);
  const rows = employees
    .filter((e) => by.has(e.id) || (e.isActive && isoDate(e.joinDate) < isoDate(yearEnd(taxYear)) && (!e.leaveDate || isoDate(e.leaveDate) >= isoDate(yearStart(taxYear)))))
    .map((e) => {
      const actual = by.get(e.id);
      const d = declarations.get(e.id);
      const declaration: Declaration = d ? declarationOf(d) : NO_DECLARATION;
      const age = ageAtYearEnd(e.dateOfBirth ? isoDate(e.dateOfBirth) : null, taxYear);
      // As in a pay run: months since joining with no pay run here, before now, were paid outside BIZACC;
      // months from now are still to be paid. Both are taken at today's fixed salary.
      const leave = e.leaveDate ? isoDate(e.leaveDate).slice(0, 7) : null;
      const runMonths = new Set(actual?.months.map((m) => m.month) ?? []);
      let outside = 0;
      let remaining = 0;
      for (let k = maxMonth(startOfYear, isoDate(e.joinDate).slice(0, 7)); k <= yearLastMonth && (!leave || k <= leave); k = nextMonthKey(k)) {
        if (runMonths.has(k)) continue;
        if (k < resume) outside++;
        else if (e.isActive) remaining++;
      }
      const toCome = outside + remaining;
      const fixed = (ids: Set<string>) => e.salary.filter((s) => ids.has(s.componentId)).reduce((t, s) => t.plus(s.amount), dec(0));
      const months = actual?.months.length ?? 0;
      const avg = (v: Decimal) => (months ? v.div(months) : dec(0));
      const paid = actual?.pay ?? { gross: dec(0), exempt: dec(0), hra: dec(0), wages: dec(0), pf: dec(0), pt: dec(0) };
      const projected = {
        gross: paid.gross.plus(fixed(fixedEarning).times(toCome)), exempt: paid.exempt, hra: paid.hra.plus(fixed(hra).times(toCome)), wages: paid.wages.plus(fixed(wage).times(toCome)),
        pf: paid.pf.plus(avg(paid.pf).times(toCome)), pt: paid.pt.plus(avg(paid.pt).times(toCome)),
      };
      const working = salaryWorking(payOf(projected), declaration, age);
      const deducted = actual?.tds ?? dec(0);
      // TDS on the months paid outside BIZACC is taken as their share of the year's tax.
      const outsideTds = outside ? dec(working.tax.total).times(outside).div(months + toCome).toDecimalPlaces(0) : dec(0);
      const left = dec(working.tax.total).minus(deducted).minus(dec(declaration.previousTds)).minus(outsideTds);
      return {
        id: e.id, code: e.code, name: e.name, pan: e.pan, designation: e.designation, isActive: e.isActive,
        declared: Boolean(d), regime: declaration.regime, months, remaining, outside, outsideTds: money2(outsideTds),
        paid: money2(paid.gross), projected: money2(projected.gross), totalIncome: working.totalIncome, tax: working.tax.total,
        deducted: money2(deducted), deposited: money2(actual?.deposited ?? 0), left: money2(left),
        better: cheaperRegime(payOf(projected), declaration, age),
      };
    });
  return { taxYear, label: taxYearLabel(taxYear), rows, lastRun };
}
const nextMonthKey = (k: string) => {
  const [y, m] = k.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
const maxMonth = (a: string, b: string) => (a > b ? a : b);

// ───────────────────────── Declarations ─────────────────────────

const money = z.string().trim().transform((v) => v.replace(/,/g, "")).pipe(z.string().regex(/^\d{0,10}(\.\d{1,2})?$/)).transform((v) => v || "0");
const optionalPan = z.string().trim().toUpperCase().transform((v) => v || null).refine((v) => v === null || validPan(v), "Check the PAN.");
export const declarationInput = z.object({
  employeeId: z.string().min(1),
  taxYear: z.number().int().min(2026).max(2100),
  regime: z.enum(["NEW", "OLD"]),
  rentPaid: money, metro: z.boolean(), landlordPan: optionalPan,
  homeLoanInterest: money, lender: z.string().trim().max(120).transform((v) => v || null),
  investments: money, npsOwn: money, health: money, otherDeductions: money,
  otherIncome: money, previousSalary: money, previousTds: money,
});

/** Saves what an employee declared for a tax year (their regime, rent, investments and the like). */
export async function saveDeclaration(ctx: ServiceCtx, raw: z.input<typeof declarationInput>) {
  requirePayroll(ctx);
  const v = declarationInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const employee = await prisma.employee.findFirst({ where: { id: v.employeeId, workspaceId } });
  if (!employee) throw notFound("That employee isn't in this workspace.");
  if (v.regime === "OLD" && dec(v.rentPaid).gt(LIMITS.rentNeedsPan) && !v.landlordPan) throw badRequest("Rent over ₹1 lakh a year needs the landlord's PAN.");
  if (dec(v.previousTds).gt(0) && !dec(v.previousSalary).gt(0)) throw badRequest("Enter the salary from the earlier employer too.");
  const old = v.regime === "OLD";
  // Old-regime items are kept as entered but only count under the old regime.
  const data = {
    regime: v.regime, rentPaid: v.rentPaid, metro: v.metro, landlordPan: v.landlordPan, homeLoanInterest: v.homeLoanInterest, lender: v.lender,
    investments: v.investments, npsOwn: v.npsOwn, health: v.health, otherDeductions: v.otherDeductions,
    otherIncome: v.otherIncome, previousSalary: v.previousSalary, previousTds: v.previousTds,
  };
  return prisma.$transaction(async (tx) => {
    const before = await tx.employeeTaxYear.findUnique({ where: { employeeId_taxYear: { employeeId: v.employeeId, taxYear: v.taxYear } } });
    const after = await tx.employeeTaxYear.upsert({
      where: { employeeId_taxYear: { employeeId: v.employeeId, taxYear: v.taxYear } },
      create: { workspaceId, employeeId: v.employeeId, taxYear: v.taxYear, ...data },
      update: data,
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: v.employeeId, action: "TAX_DECLARATION_SAVED", before, after: { ...after, regimeNote: old ? "old regime" : "new regime" }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return after;
  });
}

export async function declarationFor(ctx: ServiceCtx, employeeId: string, taxYear: number) {
  requirePayroll(ctx);
  const employee = await prisma.employee.findFirst({ where: { id: employeeId, workspaceId: ctx.workspace.id }, select: { id: true, code: true, name: true } });
  if (!employee) return null;
  const d = await prisma.employeeTaxYear.findUnique({ where: { employeeId_taxYear: { employeeId, taxYear } } });
  return { employee, values: d ? { ...declarationOf(d), landlordPan: d.landlordPan, lender: d.lender } : null };
}

// ───────────────────────── Salary and TDS statement (the working behind Form 130) ─────────────────────────

/** What every statement of a tax year needs, loaded once. */
async function yearContext(ctx: ServiceCtx, taxYear: number) {
  const workspaceId = ctx.workspace.id;
  const [runs, declared, settings, profile] = await Promise.all([
    postedRuns(workspaceId, yearStart(taxYear), yearEnd(taxYear)),
    prisma.employeeTaxYear.findMany({ where: { workspaceId, taxYear } }),
    payrollSettings(prisma, workspaceId),
    prisma.invoiceProfile.findUnique({ where: { workspaceId } }),
  ]);
  const { by } = await perEmployee(workspaceId, runs);
  return { taxYear, by, declarations: new Map(declared.map((d) => [d.employeeId, d])), settings, profile };
}
type YearContext = Awaited<ReturnType<typeof yearContext>>;
type EmployeeRow = Prisma.EmployeeGetPayload<object>;

function statementFor(ctx: ServiceCtx, y: YearContext, employee: EmployeeRow) {
  const { taxYear, settings, profile } = y;
  const mine = y.by.get(employee.id);
  const d = y.declarations.get(employee.id) ?? null;
  const declaration = d ? declarationOf(d) : NO_DECLARATION;
  const pay = mine?.pay ?? { gross: dec(0), exempt: dec(0), hra: dec(0), wages: dec(0), pf: dec(0), pt: dec(0) };
  const age = ageAtYearEnd(employee.dateOfBirth ? isoDate(employee.dateOfBirth) : null, taxYear);
  const working = salaryWorking(payOf(pay), declaration, age);
  const months = mine?.months ?? [];
  const quarters = [1, 2, 3, 4].map((q) => {
    const range = quarterRange(`${taxYear}-Q${q}`);
    const inQ = months.filter((m) => `${m.month}-01` >= range.from && `${m.month}-01` <= range.to);
    return {
      quarter: `Q${q}`, label: range.label,
      paid: money2(inQ.reduce((s, m) => s.plus(m.gross), dec(0))),
      deducted: money2(inQ.reduce((s, m) => s.plus(m.tds), dec(0))),
      deposited: money2(inQ.reduce((s, m) => s.plus(m.tds).minus(m.undeposited), dec(0))),
    };
  });
  const from = maxDate(isoDate(employee.joinDate), isoDate(yearStart(taxYear)));
  const lastDay = new Date(yearEnd(taxYear).getTime() - 86400000);
  const to = employee.leaveDate && isoDate(employee.leaveDate) < isoDate(lastDay) ? isoDate(employee.leaveDate) : isoDate(lastDay);
  const deducted = months.reduce((s, m) => s.plus(m.tds), dec(0));
  const payable = dec(working.tax.total);
  // Months of employment this year, up to the last pay run, with no pay run here.
  const ran = new Set(months.map((m) => m.month));
  const missing: string[] = [];
  const lastRan = months.length ? months[months.length - 1].month : null;
  for (let k = from.slice(0, 7); lastRan && k < lastRan; k = nextMonthKey(k)) if (!ran.has(k)) missing.push(k);
  const credited = deducted.plus(working.previousTds);
  return {
    taxYear, label: taxYearLabel(taxYear),
    yearOver: isoDate(lastDay) < todayInTimeZone(ctx.workspace.timeZone),
    employer: { name: ctx.workspace.companyName, address: profile?.address ?? null, pan: profile?.pan ?? null, tan: profile?.tan ?? null, citTds: settings.citTds },
    employee: { code: employee.code, name: employee.name, pan: employee.pan, designation: employee.designation, from, to, category: age >= 80 ? "Super senior citizen" : age >= 60 ? "Senior citizen" : "Other" },
    signatory: { name: settings.tdsSignatory, father: settings.tdsSignatoryFather, role: settings.tdsSignatoryRole },
    quarters, months, working,
    declaration: d ? { landlordPan: d.landlordPan, lender: d.lender, rentPaid: money2(d.rentPaid), homeLoanInterest: money2(d.homeLoanInterest) } : null,
    totals: { deducted: money2(deducted), previousTds: working.previousTds, credited: money2(credited), payable: money2(payable), balance: money2(payable.minus(credited)) },
    problems: [
      ...(missing.length
        ? [`${missing.length <= 2 ? missing.map(monthName).join(" and ") : `${missing.length} months from ${monthName(missing[0])} to ${monthName(missing[missing.length - 1])}`} ${missing.length === 1 ? "has" : "have"} no pay run in BIZACC, so that salary and TDS are left out here. Add them in the return yourself.`]
        : []),
      ...(!profile?.tan ? ["Add your TAN in Settings (next to your PAN)."] : []),
      ...(!employee.pan ? [`${employee.name} has no PAN: TDS should have been at least 20% (section 397(2)).`] : []),
      ...(months.some((m) => dec(m.undeposited).gt(0)) ? ["Some TDS isn't deposited yet."] : []),
      ...(months.some((m) => m.challans.some((c) => !c.bsr)) ? ["Some TDS deposits have no challan details."] : []),
    ],
  };
}

/** One employee's salary and TDS for a tax year, from posted pay runs: what Form 130 shows once downloaded from TRACES. */
export async function form16(ctx: ServiceCtx, employeeId: string, taxYear: number) {
  requirePayroll(ctx);
  const employee = await prisma.employee.findFirst({ where: { id: employeeId, workspaceId: ctx.workspace.id } });
  if (!employee) return null;
  return statementFor(ctx, await yearContext(ctx, taxYear), employee);
}
const maxDate = (a: string, b: string) => (a > b ? a : b);
const monthName = (k: string) => new Date(`${k}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
export type Form16 = NonNullable<Awaited<ReturnType<typeof form16>>>;

// ───────────────────────── Quarterly return ─────────────────────────

/** One quarter of TDS on salaries: who it was deducted from, the challans, and (in Q4) each employee's salary for the year. */
export async function salaryQuarter(ctx: ServiceCtx, quarter: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const range = quarterRange(quarter);
  const taxYear = Number(quarter.slice(0, 4));
  const to = new Date(Date.UTC(Number(range.to.slice(0, 4)), Number(range.to.slice(5, 7)), 1));
  const runs = await postedRuns(workspaceId, new Date(`${range.from}T00:00:00Z`), to);
  const employees = await prisma.employee.findMany({ where: { workspaceId }, select: { id: true, code: true, name: true, pan: true } });
  const emp = new Map(employees.map((e) => [e.id, e]));
  const { by } = await perEmployee(workspaceId, runs);
  type Row = { employeeId: string; code: string; name: string; pan: string | null; month: string; paidOn: string; gross: string; tds: string; challan: ChallanSlice | null };
  const rows: Row[] = [];
  for (const [employeeId, e] of by) {
    const who = emp.get(employeeId)!;
    for (const m of e.months) {
      if (!dec(m.tds).gt(0)) continue;
      // An employee's month covered by two deposits is two rows in the return.
      const parts: (ChallanSlice | null)[] = [...m.challans, ...(dec(m.undeposited).gt(0) ? [null] : [])];
      for (const c of parts) rows.push({ employeeId, code: who.code, name: who.name, pan: who.pan, month: m.month, paidOn: m.paidOn, gross: m.gross, tds: c ? c.amount : m.undeposited, challan: c });
    }
  }
  rows.sort((a, b) => a.month.localeCompare(b.month) || a.code.localeCompare(b.code));
  // Challans: deposits with the same BSR code, serial and date are one challan.
  const challans = new Map<string, { key: string; bsr: string | null; serial: string | null; date: string; amount: Decimal; payments: { id: string; month: string; amount: string; entry: number }[] }>();
  for (const run of runs) {
    for (const p of run.payments) {
      const date = isoDate(p.transaction.date);
      const key = p.bsrCode && p.challanSerial ? `${p.bsrCode}|${p.challanSerial}|${date}` : p.id;
      const c = challans.get(key) ?? { key, bsr: p.bsrCode, serial: p.challanSerial, date, amount: dec(0), payments: [] };
      c.amount = c.amount.plus(p.amount);
      c.payments.push({ id: p.id, month: monthKey(run.month), amount: money2(p.amount), entry: p.transaction.number });
      challans.set(key, c);
    }
  }
  const deducted = rows.reduce((s, r) => s.plus(r.tds), dec(0));
  const undeposited = rows.filter((r) => !r.challan).reduce((s, r) => s.plus(r.tds), dec(0));
  return {
    quarter, range, taxYear, months: runs.map((r) => monthKey(r.month)),
    rows: rows.map((r) => ({ ...r, gross: money2(r.gross), tds: money2(r.tds) })),
    challans: [...challans.values()].map((c) => ({ ...c, amount: money2(c.amount) })),
    totals: { deducted: money2(deducted), undeposited: money2(undeposited), employees: new Set(rows.map((r) => r.employeeId)).size },
    missingChallan: [...challans.values()].filter((c) => !c.bsr || !c.serial).flatMap((c) => c.payments),
    missingPan: [...new Set(rows.filter((r) => !r.pan).map((r) => r.name))],
  };
}
export type SalaryQuarter = Awaited<ReturnType<typeof salaryQuarter>>;

/** Adds the challan details to a salary TDS deposit recorded without them. */
export async function setSalaryChallan(ctx: ServiceCtx, paymentId: string, bsr: string, serial: string) {
  requirePayroll(ctx);
  if (!BSR_RE.test(bsr.trim())) throw badRequest("Enter the 7-digit BSR code of the bank, from the challan.");
  if (!SERIAL_RE.test(serial.trim())) throw badRequest("Enter the 5-digit challan serial number.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const p = await tx.payRunPayment.findFirst({ where: { id: paymentId, head: "TDS", payRun: { workspaceId } } });
    if (!p) throw notFound("That TDS deposit isn't in this workspace.");
    const after = await tx.payRunPayment.update({ where: { id: p.id }, data: { bsrCode: bsr.trim(), challanSerial: serial.trim() } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAY_RUN", entityId: p.payRunId, transactionId: p.transactionId, action: "TDS_CHALLAN_SET", before: { bsr: p.bsrCode, serial: p.challanSerial }, after: { bsr: after.bsrCode, serial: after.challanSerial }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return after;
  });
}

// ───────────────────────── Files (Form 138, to enter in the return preparation utility) ─────────────────────────

const cell = (v: string | number | null | undefined) => {
  const s = csvSafeCell(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: (string | number | null | undefined)[][]) => rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Part B: the quarter's challans, numbered as Annexure I refers to them. */
export function challanCsv(q: SalaryQuarter) {
  return csv([
    ["Sr no", "Tax (incl. surcharge and cess)", "Interest", "Fee (section 427)", "Penalty or others", "Total", "Mode (B = bank)", "BSR code", "Date deposited", "Challan serial no", "Minor head"],
    ...q.challans.map((c, i) => [i + 1, c.amount, "0.00", "0.00", "0.00", c.amount, "B", c.bsr ?? "", dmy(c.date), c.serial ?? "", "200"]),
  ]);
}

/** Annexure I: one row per employee, month and challan, in the quarter. */
export function deducteeCsv(q: SalaryQuarter) {
  const challanNo = new Map(q.challans.flatMap((c, i) => c.payments.map((p) => [p.id, i + 1] as const)));
  return csv([
    ["Sr no", "Challan sr no (Part B)", "Employee PAN", "Employee name", "Employee reference no", "Section code", "Date of payment or credit", "Date of deduction", "Amount paid or credited", "Tax deducted", "Tax deposited", "Date of deposit", "Reason code", "Certificate no (section 395(1))", "Note"],
    ...q.rows.map((r, i) => [
      i + 1, r.challan ? challanNo.get(r.challan.paymentId) ?? "" : "", r.pan ?? "PANNOTAVBL", r.name, r.code, SALARY_TDS.sectionCode, dmy(r.paidOn), dmy(r.paidOn), r.gross, r.tds,
      r.challan ? r.tds : "0.00", r.challan ? dmy(r.challan.date) : "", r.pan ? "" : "C", "",
      !r.challan ? "Not deposited yet" : !r.challan.bsr ? "Challan details missing" : "",
    ]),
  ]);
}

/** Annexure II (Q4): each employee's salary and tax for the whole year. */
export async function annexureCsv(ctx: ServiceCtx, taxYear: number) {
  requirePayroll(ctx);
  const y = await yearContext(ctx, taxYear);
  const employees = await prisma.employee.findMany({ where: { workspaceId: ctx.workspace.id, id: { in: [...y.by.keys()] } }, orderBy: { code: "asc" } });
  const rows = employees.map((e, i) => {
    const f = statementFor(ctx, y, e);
    const w = f.working;
    return [
      i + 1, f.employee.pan ?? "PANNOTAVBL", f.employee.name, w.regime === "OLD" ? "Y" : "N", f.employee.category, dmy(f.employee.from), dmy(f.employee.to),
      w.salary, "0.00", "0.00", w.previousSalary, "0.00", w.hraExempt, f.declaration?.landlordPan ?? "", w.otherExempt,
      w.professionalTax, w.standardDeduction, w.incomeFromSalary, w.houseProperty, f.declaration?.lender ?? "", w.otherIncome, w.grossTotalIncome,
      w.investments, w.npsOwn, w.health, w.otherDeductions, w.deductions, w.totalIncome,
      w.tax.onIncome, w.tax.rebate, w.tax.surcharge, w.tax.cess, "0.00", w.tax.total,
      f.totals.deducted, f.totals.previousTds, f.totals.credited, f.totals.balance,
    ];
  });
  return csv([
    ["Sr no", "Employee PAN", "Employee name", "Opting out of the new regime (section 202(1))", "Category", "Employed from", "Employed to",
      "Salary (section 16)", "Perquisites (section 17)", "Profits in lieu of salary (section 18)", "Salary from other employers", "Leave travel concession exempt", "HRA exempt", "Landlord PAN", "Other exempt allowances",
      "Tax on employment (professional tax)", "Standard deduction", "Income from salary", "Income or loss from house property", "Lender (name or PAN)", "Income from other sources", "Gross total income",
      "Section 123 (was 80C), incl. employee PF", "Section 124(3) (was 80CCD(1B))", "Section 126 (was 80D)", "Other Chapter VIII deductions", "Total deductions", "Total taxable income",
      "Tax on total income", "Rebate (section 156)", "Surcharge", "Health and education cess", "Relief (section 157)", "Net tax liability",
      "TDS by us", "TDS by other employers", "Total TDS", "Shortfall (+) or excess (-)"],
    ...rows,
  ]);
}
