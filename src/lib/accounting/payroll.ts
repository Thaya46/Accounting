import { csvSafeCell } from "@/lib/export/formats";
import { Prisma, type TransactionStatus } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, formatMoney, money2 } from "@/lib/money";
import { addDays, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { encrypt } from "@/lib/auth/crypto";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { ensureLedger, type LedgerSpec } from "./system-ledgers";
import { ACCOUNT_RE, cleanAccount } from "./bank-file";
import { partyBalance } from "./credit";
import { states } from "./gst-india";
import {
  computePay, daysInMonth, DEFAULT_PT, esiCovered, monthRange, monthsAfterInYear, ncpDays, paidDaysFor, pfEmployerCharges, suggestedTds, type ComponentInput, type PayLine, type PtTable,
} from "./payroll-rules";
import { ageAtYearEnd, NO_DECLARATION, salaryWorking, type Declaration, type YearPay } from "./salary-tax";

type Db = Tx | typeof prisma;
const DEAD: TransactionStatus[] = ["REVERSED", "REJECTED"];

export function requirePayroll(ctx: ServiceCtx) {
  if (!ctx.permissions.has("PAYROLL_MANAGE")) throw forbidden("Payroll needs the Manage payroll permission.");
}

/** "2026-12" → "December 2026" */
export const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
export const isMonth = (v: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export const monthOf = (d: Date) => isoDate(d).slice(0, 7);
export const nextMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

// ───────────────────────── Setup ─────────────────────────

const DEFAULT_COMPONENTS: { name: string; kind: "EARNING" | "DEDUCTION"; isWage?: boolean; prorate?: boolean; variable?: boolean }[] = [
  { name: "Basic", kind: "EARNING", isWage: true },
  { name: "Dearness Allowance", kind: "EARNING", isWage: true },
  { name: "House Rent Allowance", kind: "EARNING" },
  { name: "Conveyance Allowance", kind: "EARNING" },
  { name: "Special Allowance", kind: "EARNING" },
  { name: "Overtime", kind: "EARNING", variable: true, prorate: false },
  { name: "Bonus and incentive", kind: "EARNING", variable: true, prorate: false },
  { name: "Salary advance recovery", kind: "DEDUCTION", variable: true, prorate: false },
];

/** Makes the payroll settings and starting pay components the first time payroll is opened. */
export async function ensurePayroll(db: Db, workspaceId: string) {
  const settings = await db.payrollSettings.findUnique({ where: { workspaceId } });
  if (!settings) {
    const [reg, profile] = await Promise.all([
      db.gstRegistration.findFirst({ where: { workspaceId }, select: { gstin: true }, orderBy: { gstin: "asc" } }),
      db.invoiceProfile.findUnique({ where: { workspaceId }, select: { stateCode: true } }),
    ]);
    const state = reg?.gstin.slice(0, 2) ?? profile?.stateCode ?? null;
    const table = state ? DEFAULT_PT[state]?.table : undefined;
    await db.payrollSettings.upsert({ where: { workspaceId }, create: { workspaceId, ptState: state, ptSlabs: table ?? undefined }, update: {} });
  }
  if (!(await db.payComponent.count({ where: { workspaceId } }))) {
    await db.payComponent.createMany({
      data: DEFAULT_COMPONENTS.map((c, i) => ({ workspaceId, name: c.name, kind: c.kind, isWage: c.isWage ?? false, taxHead: /^house rent/i.test(c.name) ? "HRA" : null, prorate: c.prorate ?? true, variable: c.variable ?? false, sortOrder: i })),
      skipDuplicates: true,
    });
  }
}

export type PayrollSettingsView = {
  ptState: string | null;
  ptTable: PtTable | null;
  pfCeiling: string;
  wageRule50: boolean;
  pfAdminRate: string;
  edliRate: string;
  esiCeiling: string;
  esiEmployeeRate: string;
  esiEmployerRate: string;
  pfCode: string | null;
  esiCode: string | null;
  tdsSignatory: string | null;
  tdsSignatoryFather: string | null;
  tdsSignatoryRole: string | null;
  citTds: string | null;
  weeklyOffs: number[];
  altSaturdays: boolean;
  leaveYearStart: number;
  leaveFrom: string | null;
  leaveDivisor: number;
  bonusEligibility: string;
  bonusCeiling: string;
  bonusMinimumWage: string | null;
  gratuityCeiling: string;
};

function parseTable(v: Prisma.JsonValue | null): PtTable | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const t = v as { period?: unknown; months?: unknown; rows?: unknown };
  if (!Array.isArray(t.rows)) return null;
  return {
    period: t.period === "HALF_YEAR" ? "HALF_YEAR" : "MONTH",
    months: Array.isArray(t.months) ? t.months.map(Number).filter((n) => n >= 1 && n <= 12) : [],
    rows: t.rows.map((r) => r as Record<string, unknown>).map((r) => ({ from: String(r.from ?? "0"), amount: String(r.amount ?? "0"), feb: r.feb ? String(r.feb) : null, women: r.women === true })),
  };
}

export async function payrollSettings(db: Db, workspaceId: string): Promise<PayrollSettingsView> {
  await ensurePayroll(db, workspaceId);
  const s = await db.payrollSettings.findUniqueOrThrow({ where: { workspaceId } });
  return {
    ptState: s.ptState, ptTable: parseTable(s.ptSlabs), pfCeiling: money2(s.pfCeiling), wageRule50: s.wageRule50, pfAdminRate: s.pfAdminRate.toString(), edliRate: s.edliRate.toString(),
    esiCeiling: money2(s.esiCeiling), esiEmployeeRate: s.esiEmployeeRate.toString(), esiEmployerRate: s.esiEmployerRate.toString(), pfCode: s.pfCode, esiCode: s.esiCode,
    tdsSignatory: s.tdsSignatory, tdsSignatoryFather: s.tdsSignatoryFather, tdsSignatoryRole: s.tdsSignatoryRole, citTds: s.citTds,
    weeklyOffs: s.weeklyOffs, altSaturdays: s.altSaturdays, leaveYearStart: s.leaveYearStart, leaveFrom: s.leaveFrom ? isoDate(s.leaveFrom) : null, leaveDivisor: s.leaveDivisor,
    bonusEligibility: money2(s.bonusEligibility), bonusCeiling: money2(s.bonusCeiling), bonusMinimumWage: s.bonusMinimumWage ? money2(s.bonusMinimumWage) : null, gratuityCeiling: money2(s.gratuityCeiling),
  };
}

const amount = z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/);
const percent = z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/);
const text = (max: number) => z.string().trim().max(max).transform((v) => v || null);

export const settingsInput = z.object({
  ptState: z.string().trim().refine((v) => v === "" || v in states).transform((v) => v || null),
  ptPeriod: z.enum(["MONTH", "HALF_YEAR"]),
  ptMonths: z.array(z.number().int().min(1).max(12)).max(12),
  ptRows: z.array(z.object({ from: amount, amount, feb: amount.or(z.literal("")).transform((v) => v || null), women: z.boolean() })).max(20),
  pfCeiling: amount,
  wageRule50: z.boolean(),
  pfAdminRate: percent,
  edliRate: percent,
  esiCeiling: amount,
  esiEmployeeRate: percent,
  esiEmployerRate: percent,
  pfCode: text(30),
  esiCode: text(30),
  tdsSignatory: text(120).optional(),
  tdsSignatoryFather: text(120).optional(),
  tdsSignatoryRole: text(80).optional(),
  citTds: text(200).optional(),
});

export async function saveSettings(ctx: ServiceCtx, raw: z.input<typeof settingsInput>) {
  requirePayroll(ctx);
  const v = settingsInput.parse(raw);
  if (v.ptPeriod === "HALF_YEAR" && !v.ptMonths.length) throw badRequest("Choose the months professional tax is deducted in.");
  const table: PtTable = { period: v.ptPeriod, months: v.ptPeriod === "HALF_YEAR" ? v.ptMonths : [], rows: v.ptRows.filter((r) => r.from !== "" && r.amount !== "") };
  const workspaceId = ctx.workspace.id;
  await ensurePayroll(prisma, workspaceId);
  return prisma.$transaction(async (tx) => {
    const before = await tx.payrollSettings.findUniqueOrThrow({ where: { workspaceId } });
    const data = {
      ptState: v.ptState, ptSlabs: v.ptState ? (table as unknown as Prisma.InputJsonValue) : Prisma.JsonNull, pfCeiling: v.pfCeiling, wageRule50: v.wageRule50, pfAdminRate: v.pfAdminRate, edliRate: v.edliRate,
      esiCeiling: v.esiCeiling, esiEmployeeRate: v.esiEmployeeRate, esiEmployerRate: v.esiEmployerRate, pfCode: v.pfCode, esiCode: v.esiCode,
      tdsSignatory: v.tdsSignatory ?? null, tdsSignatoryFather: v.tdsSignatoryFather ?? null, tdsSignatoryRole: v.tdsSignatoryRole ?? null, citTds: v.citTds ?? null,
    };
    const after = await tx.payrollSettings.update({ where: { workspaceId }, data });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAYROLL", entityId: workspaceId, action: "PAYROLL_SETTINGS_CHANGED", before: { ...before, ptSlabs: undefined }, after: { ...after, ptSlabs: undefined }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return after;
  });
}

export const benefitInput = z.object({
  bonusEligibility: amount,
  bonusCeiling: amount,
  bonusMinimumWage: amount.or(z.literal("")).transform((v) => (v && dec(v).gt(0) ? v : null)),
  gratuityCeiling: amount,
  leaveDivisor: z.number().int().min(20).max(31),
});

/** The limits for the yearly bonus and gratuity, and how a day's leave is valued. */
export async function saveBenefitSettings(ctx: ServiceCtx, raw: z.input<typeof benefitInput>) {
  requirePayroll(ctx);
  const data = benefitInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  await ensurePayroll(prisma, workspaceId);
  return prisma.$transaction(async (tx) => {
    const before = await tx.payrollSettings.findUniqueOrThrow({ where: { workspaceId } });
    const after = await tx.payrollSettings.update({ where: { workspaceId }, data });
    const pick = (s: typeof before) => Object.fromEntries(Object.keys(data).map((k) => [k, s[k as keyof typeof data]?.toString() ?? null]));
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAYROLL", entityId: workspaceId, action: "PAYROLL_SETTINGS_CHANGED", before: pick(before), after: pick(after), ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return after;
  });
}

/** Starting slabs for a state, to fill the form when the state changes. */
export const defaultPt = (state: string | null) => (state ? DEFAULT_PT[state] ?? null : null);

// ───────────────────────── Pay components ─────────────────────────

export async function listComponents(workspaceId: string) {
  await ensurePayroll(prisma, workspaceId);
  return prisma.payComponent.findMany({ where: { workspaceId }, orderBy: [{ kind: "desc" }, { sortOrder: "asc" }, { name: "asc" }], include: { ledger: { select: { id: true, name: true } } } });
}

export const componentInput = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2).max(60),
  kind: z.enum(["EARNING", "DEDUCTION"]),
  isWage: z.boolean(),
  prorate: z.boolean(),
  variable: z.boolean(),
  /** HRA: partly exempt under the old regime. */
  taxHead: z.enum(["", "HRA"]).optional().transform((v) => v || null),
  ledgerId: z.string().trim().transform((v) => v || null),
  isActive: z.boolean(),
});

export async function saveComponent(ctx: ServiceCtx, raw: z.input<typeof componentInput>) {
  requirePayroll(ctx);
  const v = componentInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  if (v.ledgerId) {
    const ledger = await prisma.account.findFirst({ where: { id: v.ledgerId, workspaceId, isActive: true } });
    if (!ledger) throw badRequest("Choose an active ledger.");
    if (v.kind === "EARNING" && ledger.type !== "EXPENSE") throw badRequest("Earnings are booked to an expense ledger.");
  }
  const data = { name: v.name, kind: v.kind, isWage: v.kind === "EARNING" && v.isWage, taxHead: v.kind === "EARNING" ? v.taxHead : null, prorate: v.prorate, variable: v.variable, ledgerId: v.ledgerId, isActive: v.isActive };
  return prisma.$transaction(async (tx) => {
    const clash = await tx.payComponent.findFirst({ where: { workspaceId, name: { equals: v.name, mode: "insensitive" }, ...(v.id ? { NOT: { id: v.id } } : {}) } });
    if (clash) throw conflict(`There is already a pay component called ${clash.name}.`);
    if (v.id) {
      const before = await tx.payComponent.findFirst({ where: { id: v.id, workspaceId } });
      if (!before) throw notFound("That pay component isn't in this workspace.");
      if (before.kind !== v.kind && (await tx.employeeSalary.count({ where: { componentId: v.id } }))) throw conflict("Employees' salaries use this component, so it can't change between earning and deduction.");
      const after = await tx.payComponent.update({ where: { id: v.id }, data });
      await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAY_COMPONENT", entityId: v.id, action: "UPDATED", before, after, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
      return after;
    }
    const count = await tx.payComponent.count({ where: { workspaceId } });
    const created = await tx.payComponent.create({ data: { workspaceId, ...data, sortOrder: count } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAY_COMPONENT", entityId: created.id, action: "CREATED", after: created, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return created;
  });
}

// ───────────────────────── Employees ─────────────────────────

export async function listEmployees(workspaceId: string) {
  await ensurePayroll(prisma, workspaceId);
  const employees = await prisma.employee.findMany({ where: { workspaceId }, orderBy: [{ isActive: "desc" }, { code: "asc" }], include: { salary: { include: { component: true } } } });
  return employees.map((e) => ({
    ...e,
    monthlyGross: money2(e.salary.filter((s) => s.component.kind === "EARNING" && !s.component.variable && s.component.isActive).reduce((t, s) => t.plus(s.amount), dec(0))),
  }));
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const optionalDate = z.string().trim().refine((v) => v === "" || ISO.test(v), "date").transform((v) => v || null);

export const employeeInput = z.object({
  id: z.string().optional(),
  code: z.string().trim().max(20).regex(/^[A-Za-z0-9/_-]*$/),
  name: z.string().trim().min(2).max(120),
  designation: text(80),
  department: text(80),
  gender: z.enum(["", "M", "F", "O"]).transform((v) => v || null),
  dateOfBirth: optionalDate,
  joinDate: z.string().trim().regex(ISO),
  leaveDate: optionalDate,
  pan: z.string().trim().toUpperCase().regex(/^([A-Z]{5}\d{4}[A-Z])?$/).transform((v) => v || null),
  /** For the payslip. */
  email: z.string().trim().toLowerCase().max(160).regex(/^([^\s@]+@[^\s@]+\.[^\s@]+)?$/, "email").optional().default("").transform((v) => v || null),
  uan: z.string().trim().regex(/^(\d{12})?$/).transform((v) => v || null),
  esiNumber: z.string().trim().regex(/^(\d{10}|\d{17})?$/).transform((v) => v || null),
  bankName: text(80),
  ifsc: z.string().trim().toUpperCase().regex(/^([A-Z]{4}0[A-Z0-9]{6})?$/).transform((v) => v || null),
  /** Only the last four characters, when that is all that is known. */
  accountLast4: z.string().trim().regex(/^(\d{4})?$/).transform((v) => v || null).optional(),
  /** The full account number, for the bank file. Empty: keep the one saved. */
  accountNumber: z.string().optional().default("").transform(cleanAccount).refine((v) => v === "" || ACCOUNT_RE.test(v), "accountNumber"),
  removeAccount: z.boolean().optional().default(false),
  fixedTerm: z.boolean().optional().default(false),
  gratuity: z.boolean().optional().default(true),
  pf: z.boolean(),
  pfFullWages: z.boolean(),
  eps: z.boolean(),
  esi: z.boolean(),
  pt: z.boolean(),
  isActive: z.boolean(),
  salary: z.array(z.object({ componentId: z.string().min(1), amount: amount.or(z.literal("")) })).max(60),
});

export async function saveEmployee(ctx: ServiceCtx, raw: z.input<typeof employeeInput>) {
  requirePayroll(ctx);
  const v = employeeInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  if (v.leaveDate && v.leaveDate < v.joinDate) throw badRequest("The leaving date is before the joining date.");
  if (v.dateOfBirth && v.dateOfBirth >= v.joinDate) throw badRequest("Please check the date of birth.");
  const components = await prisma.payComponent.findMany({ where: { workspaceId, id: { in: v.salary.map((s) => s.componentId) } }, select: { id: true, kind: true, variable: true } });
  if (components.length !== new Set(v.salary.map((s) => s.componentId)).size) throw badRequest("One of the pay components isn't in this workspace. Reload the page.");
  const salary = v.salary.filter((s) => s.amount !== "" && dec(s.amount).gt(0)).map((s) => ({ componentId: s.componentId, amount: s.amount }));
  const kinds = new Map(components.map((c) => [c.id, c]));
  const gross = salary.filter((s) => kinds.get(s.componentId)?.kind === "EARNING" && !kinds.get(s.componentId)?.variable).reduce((t, s) => t.plus(s.amount), dec(0));

  return prisma.$transaction(async (tx) => {
    let code = v.code.toUpperCase();
    if (!code) {
      const n = await tx.employee.count({ where: { workspaceId } });
      for (let i = n + 1; ; i++) {
        code = `EMP-${String(i).padStart(3, "0")}`;
        if (!(await tx.employee.findFirst({ where: { workspaceId, code }, select: { id: true } }))) break;
      }
    }
    const clash = await tx.employee.findFirst({ where: { workspaceId, code, ...(v.id ? { NOT: { id: v.id } } : {}) } });
    if (clash) throw conflict(`Employee code ${code} is already used by ${clash.name}.`);
    const data = {
      code, name: v.name, designation: v.designation, department: v.department, gender: v.gender, dateOfBirth: v.dateOfBirth ? parseISODate(v.dateOfBirth) : null, joinDate: parseISODate(v.joinDate),
      leaveDate: v.leaveDate ? parseISODate(v.leaveDate) : null, pan: v.pan, email: v.email, uan: v.uan, esiNumber: v.esiNumber, bankName: v.bankName, ifsc: v.ifsc,
      fixedTerm: v.fixedTerm, gratuity: v.gratuity, pf: v.pf, pfFullWages: v.pf && v.pfFullWages, eps: v.pf && v.eps, esi: v.esi, pt: v.pt, isActive: v.isActive,
    };
    // The full account number is kept encrypted. The audit says it changed and shows the last four characters, never the number.
    const account = v.accountNumber
      ? { accountNumberEnc: encrypt(v.accountNumber), accountLast4: v.accountNumber.slice(-4) }
      : v.removeAccount ? { accountNumberEnc: null, accountLast4: null } : null;
    // The audit keeps the monthly gross, not each salary figure.
    const brief = (e: Omit<typeof data, "gender"> & { gender: string | null; accountLast4: string | null; exitReason?: string | null; gross: string }) => ({ ...e, dateOfBirth: e.dateOfBirth ? isoDate(e.dateOfBirth) : null, joinDate: isoDate(e.joinDate), leaveDate: e.leaveDate ? isoDate(e.leaveDate) : null });
    let employee;
    if (v.id) {
      const before = await tx.employee.findFirst({ where: { id: v.id, workspaceId }, include: { salary: { include: { component: true } } } });
      if (!before) throw notFound("That employee isn't in this workspace.");
      if (v.leaveDate !== (before.leaveDate ? isoDate(before.leaveDate) : null) && (await tx.payExtra.count({ where: { employeeId: v.id, kind: { in: ["GRATUITY", "LEAVE"] }, details: { path: ["settlement"], equals: true } } }))) {
        throw conflict(`${before.name}'s final settlement was worked out to their last day. Undo it on the Gratuity page before changing the leaving date.`);
      }
      const last4 = v.accountLast4 !== undefined && !before.accountNumberEnc ? { accountLast4: v.accountLast4 } : {};
      employee = await tx.employee.update({ where: { id: v.id }, data: { ...data, ...(v.leaveDate ? {} : { exitReason: null }), ...(account ?? last4) } });
      await tx.employeeSalary.deleteMany({ where: { employeeId: v.id } });
      const beforeGross = before.salary.filter((s) => s.component.kind === "EARNING" && !s.component.variable).reduce((t, s) => t.plus(s.amount), dec(0));
      const { salary: _s, id: _i, workspaceId: _w, createdAt: _c, updatedAt: _u, accountNumberEnc: _n, ...rest } = before;
      await audit(tx, { workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: v.id, action: "UPDATED", before: brief({ ...rest, gross: money2(beforeGross) }), after: { ...brief({ ...data, accountLast4: employee.accountLast4, exitReason: employee.exitReason, gross: money2(gross) }), ...(v.accountNumber ? { bankAccount: "new account number saved" } : {}) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    } else {
      employee = await tx.employee.create({ data: { workspaceId, ...data, ...(account ?? { accountLast4: v.accountLast4 ?? null }) } });
      await audit(tx, { workspaceId, actor: ctx.actor, entityType: "EMPLOYEE", entityId: employee.id, action: "CREATED", after: brief({ ...data, accountLast4: employee.accountLast4, gross: money2(gross) }), ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    }
    if (salary.length) await tx.employeeSalary.createMany({ data: salary.map((s) => ({ employeeId: employee.id, ...s })) });
    return employee;
  });
}

// ───────────────────────── Pay runs ─────────────────────────

/** `lop` is days without pay typed in the pay run; left out, the days from attendance count. */
export type RunInputs = { lop?: string; attendance?: string; tds?: string | null; variable?: Record<string, string> };
function readInputs(v: Prisma.JsonValue): RunInputs {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const { lop, ...rest } = v as RunInputs;
  // Pay runs from before attendance was kept store "0" for "nothing entered".
  return lop === undefined || (lop === "0" && rest.attendance === undefined) ? rest : { ...rest, lop };
}
const lopOf = (i: RunInputs) => i.lop ?? i.attendance ?? "0";

/** Days without pay in a month from the attendance sheet: absences and unpaid leave while employed. */
export async function daysWithoutPay(db: Db, workspaceId: string, month: string, employeeIds?: string[]) {
  const { from, to } = monthRange(month);
  const marks = await db.attendanceDay.findMany({
    where: { workspaceId, date: { gte: parseISODate(from), lte: parseISODate(to) }, ...(employeeIds ? { employeeId: { in: employeeIds } } : {}), OR: [{ absent: { gt: 0 } }, { leaveType: { paid: false } }] },
    select: { employeeId: true, date: true, absent: true, leave: true, leaveType: { select: { paid: true } }, employee: { select: { joinDate: true, leaveDate: true } } },
  });
  const days = new Map<string, Decimal>();
  for (const m of marks) {
    if (m.date < m.employee.joinDate || (m.employee.leaveDate && m.date > m.employee.leaveDate)) continue;
    days.set(m.employeeId, (days.get(m.employeeId) ?? dec(0)).plus(m.absent).plus(m.leaveType && !m.leaveType.paid ? m.leave : 0));
  }
  return new Map([...days].map(([id, d]) => [id, d.toString()]));
}

export type ExtraKind = "BONUS" | "LEAVE" | "GRATUITY";
/** One-off lines on a payslip carry this in place of a pay component's id. */
export const EXTRA = "extra:";

/** The one-off amounts due with a month's salaries. A bonus paid ahead by a live entry is taken back in the same month. */
async function extrasFor(db: Db, workspaceId: string, month: string) {
  const rows = await db.payExtra.findMany({
    where: { workspaceId, month: parseISODate(`${month}-01`) }, orderBy: [{ kind: "asc" }, { createdAt: "asc" }],
    include: { bonusRun: { select: { advance: { select: { status: true, date: true } } } } },
  });
  const by = new Map<string, { id: string; kind: ExtraKind; name: string; amount: string; exempt: string; paidOn: string | null }[]>();
  for (const x of rows) {
    const ahead = x.bonusRun?.advance && !DEAD.includes(x.bonusRun.advance.status) ? isoDate(x.bonusRun.advance.date) : null;
    by.set(x.employeeId, [...(by.get(x.employeeId) ?? []), { id: x.id, kind: x.kind as ExtraKind, name: x.label, amount: money2(x.amount), exempt: money2(x.exempt), paidOn: ahead }]);
  }
  return by;
}

type EmployeeWithSalary = Prisma.EmployeeGetPayload<{ include: { salary: true } }>;

/** An employee's declaration for a tax year, in the shape the tax working takes. */
export function declarationOf(d: Prisma.EmployeeTaxYearGetPayload<object>): Declaration {
  return {
    regime: d.regime === "OLD" ? "OLD" : "NEW", rentPaid: d.rentPaid.toString(), metro: d.metro, homeLoanInterest: d.homeLoanInterest.toString(),
    investments: d.investments.toString(), npsOwn: d.npsOwn.toString(), health: d.health.toString(), otherDeductions: d.otherDeductions.toString(),
    otherIncome: d.otherIncome.toString(), previousSalary: d.previousSalary.toString(), previousTds: d.previousTds.toString(),
  };
}
type Component = Prisma.PayComponentGetPayload<object>;

/** What the month's lines are worked out from: settings, components, ESI coverage at the period's start, and the year's pay so far. */
async function runBasis(db: Db, workspaceId: string, month: string, fyStartMonth: number, employeeIds: string[]) {
  const [settings, components, attendance, extras] = await Promise.all([
    payrollSettings(db, workspaceId), db.payComponent.findMany({ where: { workspaceId, isActive: true }, orderBy: [{ sortOrder: "asc" }] }),
    daysWithoutPay(db, workspaceId, month, employeeIds), extrasFor(db, workspaceId, month),
  ]);
  const [y, m] = month.split("-").map(Number);
  const periodStart = m >= 10 ? `${y}-10` : m >= 4 ? `${y}-04` : `${y - 1}-10`;
  const fyStartYear = m >= fyStartMonth ? y : y - 1;
  const fyStart = `${fyStartYear}-${String(fyStartMonth).padStart(2, "0")}-01`;
  const [startLines, yearLines] = await Promise.all([
    periodStart === month ? [] : db.payRunLine.findMany({ where: { employeeId: { in: employeeIds }, payRun: { workspaceId, month: parseISODate(`${periodStart}-01`) } }, select: { employeeId: true, esiWages: true } }),
    db.payRunLine.findMany({
      where: { employeeId: { in: employeeIds }, payRun: { workspaceId, status: "POSTED", month: { gte: parseISODate(fyStart), lt: parseISODate(`${month}-01`) } } },
      select: { employeeId: true, gross: true, exempt: true, tds: true, earnings: true, pfEmployee: true, pt: true, payRun: { select: { month: true } } },
    }),
  ]);
  // Income tax goes by April-March tax years, whatever the books' year.
  const taxYear = m >= 4 ? y : y - 1;
  const declared = await db.employeeTaxYear.findMany({ where: { workspaceId, taxYear, employeeId: { in: employeeIds } } });
  const declarations = new Map(declared.map((d) => [d.employeeId, declarationOf(d)]));
  const hraIds = new Set(components.filter((c) => c.taxHead === "HRA").map((c) => c.id));
  const wageIds = new Set(components.filter((c) => c.isWage).map((c) => c.id));
  const coveredAtStart = new Map(startLines.map((l) => [l.employeeId, dec(l.esiWages).gt(0)]));
  const soFar = new Map<string, { gross: Decimal; exempt: Decimal; tds: Decimal; hra: Decimal; wages: Decimal; pf: Decimal; pt: Decimal; months: Set<string> }>();
  for (const l of yearLines) {
    const t = soFar.get(l.employeeId) ?? { gross: dec(0), exempt: dec(0), tds: dec(0), hra: dec(0), wages: dec(0), pf: dec(0), pt: dec(0), months: new Set<string>() };
    const earned = l.earnings as unknown as PayLine[];
    const part = (ids: Set<string>) => earned.filter((e) => ids.has(e.componentId)).reduce((s, e) => s.plus(e.amount), dec(0));
    soFar.set(l.employeeId, {
      gross: t.gross.plus(l.gross), exempt: t.exempt.plus(l.exempt), tds: t.tds.plus(l.tds), hra: t.hra.plus(part(hraIds)), wages: t.wages.plus(part(wageIds)), pf: t.pf.plus(l.pfEmployee), pt: t.pt.plus(l.pt),
      months: t.months.add(monthOf(l.payRun.month)),
    });
  }
  // The months of the year before this one, for counting months paid outside BIZACC.
  const earlier: string[] = [];
  for (let k = fyStart.slice(0, 7); k < month; k = nextMonth(k)) earlier.push(k);
  return { settings, components, coveredAtStart, soFar, earlier, monthNo: m, monthsAfter: monthsAfterInYear(m, fyStartMonth), taxYear, declarations, hraIds, wageIds, attendance, extras };
}
type Basis = Awaited<ReturnType<typeof runBasis>>;

function lineFor(month: string, e: EmployeeWithSalary, entered: RunInputs, b: Basis) {
  const days = daysInMonth(month);
  const { lop: typed, ...others } = entered;
  const inputs: RunInputs = { ...others, attendance: b.attendance.get(e.id) ?? "0", ...(typed && /^\d{1,2}(\.5)?$/.test(typed) ? { lop: typed } : {}) };
  // Someone made inactive without a leaving date is only here for one-off pay.
  const paidDays = !e.isActive && !e.leaveDate ? dec(0) : paidDaysFor(month, isoDate(e.joinDate), e.leaveDate ? isoDate(e.leaveDate) : null, lopOf(inputs));
  const extras = b.extras.get(e.id) ?? [];
  const oneOff = extras.map((x) => ({ id: `${EXTRA}${x.kind}`, name: x.name, amount: x.amount }));
  const paidAhead = extras.filter((x) => x.paidOn).map((x) => ({ id: `${EXTRA}AHEAD`, name: `${x.name.split(" ")[0]} paid on ${formatDate(x.paidOn!)}`, amount: x.amount }));
  const exempt = extras.reduce((s, x) => s.plus(x.exempt), dec(0));
  const fixed = new Map(e.salary.map((s) => [s.componentId, s.amount.toString()]));
  const components: ComponentInput[] = b.components.map((c: Component) => ({
    id: c.id, name: c.name, kind: c.kind === "DEDUCTION" ? "DEDUCTION" : "EARNING", isWage: c.isWage, prorate: c.prorate,
    amount: c.variable ? (inputs.variable?.[c.id] && /^\d{1,9}(\.\d{1,2})?$/.test(inputs.variable[c.id]) ? inputs.variable[c.id] : fixed.get(c.id) ?? "0") : fixed.get(c.id) ?? "0",
  }));
  const monthlyGross = b.components.filter((c) => c.kind === "EARNING" && !c.variable).reduce((t, c) => t.plus(fixed.get(c.id) ?? 0), dec(0));
  const esi = esiCovered(e.esi, b.monthNo, monthlyGross, b.settings.esiCeiling, b.coveredAtStart.has(e.id) ? b.coveredAtStart.get(e.id)! : null);
  const s = b.settings;
  const base = { days, paidDays, components, oneOff, paidAhead, pf: e.pf, pfFullWages: e.pfFullWages, eps: e.eps, esi, pt: e.pt, gender: e.gender, monthNo: b.monthNo, settings: { pfCeiling: s.pfCeiling, wageRule50: s.wageRule50, esiEmployeeRate: s.esiEmployeeRate, esiEmployerRate: s.esiEmployerRate, ptTable: s.ptState ? s.ptTable : null } };
  const first = computePay({ ...base, tds: 0 });
  const year = b.soFar.get(e.id) ?? { gross: dec(0), exempt: dec(0), tds: dec(0), hra: dec(0), wages: dec(0), pf: dec(0), pt: dec(0), months: new Set<string>() };
  const joined = monthOf(e.joinDate);
  // Someone who leaves is paid no salary after the month they leave in.
  const left = e.leaveDate ? monthOf(e.leaveDate) : e.isActive ? null : month;
  const monthsBefore = b.earlier.filter((k) => k >= joined && (!left || k <= left) && !year.months.has(k)).length;
  let monthsAfter = b.monthsAfter;
  if (left) {
    monthsAfter = 0;
    for (let k = month; k < left && monthsAfter < b.monthsAfter; k = nextMonth(k)) monthsAfter++;
  }
  // The year's pay projected at this month's fixed salary, worked out under the employee's regime and declaration.
  const declaration = b.declarations.get(e.id) ?? NO_DECLARATION;
  const fixedOf = (ids: Set<string>) => [...ids].reduce((s, id) => s.plus(fixed.get(id) ?? 0), dec(0));
  const thisOf = (ids: Set<string>) => first.earnings.filter((x) => ids.has(x.componentId)).reduce((s, x) => s.plus(x.amount), dec(0));
  const rest = monthsBefore + monthsAfter;
  const projected: YearPay = {
    gross: year.gross.plus(first.gross).plus(monthlyGross.times(rest)),
    exempt: year.exempt.plus(exempt),
    hra: year.hra.plus(thisOf(b.hraIds)).plus(fixedOf(b.hraIds).times(rest)),
    wages: year.wages.plus(thisOf(b.wageIds)).plus(fixedOf(b.wageIds).times(rest)),
    pf: year.pf.plus(dec(first.pfEmployee).times(rest + 1)),
    pt: year.pt.plus(dec(first.pt).times(rest + 1)),
  };
  const tax = salaryWorking(projected, declaration, ageAtYearEnd(e.dateOfBirth ? isoDate(e.dateOfBirth) : null, b.taxYear)).tax.total;
  const tdsSuggested = suggestedTds({ paidSoFar: year.gross, thisMonth: first.gross, monthly: monthlyGross, monthsAfter, tdsSoFar: year.tds, monthsBefore, monthsRun: year.months.size, tax, previousTds: declaration.previousTds });
  const tds = inputs.tds != null && /^\d{1,9}(\.\d{1,2})?$/.test(inputs.tds) ? inputs.tds : tdsSuggested;
  const r = computePay({ ...base, tds });
  return {
    employeeId: e.id, code: e.code, name: e.name, designation: e.designation, days, paidDays: paidDays.toString(), inputs: inputs as Prisma.InputJsonValue,
    earnings: r.earnings as unknown as Prisma.InputJsonValue, deductions: r.deductions as unknown as Prisma.InputJsonValue,
    gross: r.gross, exempt: money2(exempt), pfWages: r.pfWages, epsWages: r.epsWages, edliWages: r.edliWages, pfEmployee: r.pfEmployee, epsEmployer: r.epsEmployer, epfEmployer: r.epfEmployer,
    esiWages: r.esiWages, esiEmployee: r.esiEmployee, esiEmployer: r.esiEmployer, pt: r.pt, tds: r.tds, tdsSuggested, otherDeductions: r.otherDeductions, net: r.net,
  };
}

/** Employees on the rolls for some part of the month. */
export const onRolls = (workspaceId: string, month: string) => {
  const { from, to } = monthRange(month);
  return { workspaceId, joinDate: { lte: parseISODate(to) }, OR: [{ leaveDate: null, isActive: true }, { leaveDate: { gte: parseISODate(from) } }] };
};

/** Everyone the month's pay run covers: those on the rolls, and anyone with one-off pay due (a bonus after they left, say). */
async function payees(tx: Tx, workspaceId: string, month: string) {
  const extras = await tx.payExtra.findMany({ where: { workspaceId, month: parseISODate(`${month}-01`) }, select: { employeeId: true } });
  return tx.employee.findMany({ where: { OR: [onRolls(workspaceId, month), { workspaceId, id: { in: extras.map((x) => x.employeeId) } }] }, include: { salary: true }, orderBy: { code: "asc" } });
}

export async function payRunList(ctx: ServiceCtx) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  await ensurePayroll(prisma, workspaceId);
  const [runs, totals, employees] = await Promise.all([
    prisma.payRun.findMany({ where: { workspaceId }, orderBy: { month: "desc" }, take: 36, include: { transaction: { select: { number: true, status: true } } } }),
    prisma.payRunLine.groupBy({ by: ["payRunId"], where: { payRun: { workspaceId } }, _sum: { gross: true, net: true }, _count: true }),
    prisma.employee.count({ where: { workspaceId, isActive: true } }),
  ]);
  const byRun = new Map(totals.map((t) => [t.payRunId, t]));
  const thisMonth = todayInTimeZone(ctx.workspace.timeZone).slice(0, 7);
  const latest = runs[0] ? monthOf(runs[0].month) : null;
  const suggested = latest && latest < thisMonth ? nextMonth(latest) : thisMonth;
  return {
    employees,
    thisMonth,
    suggested: runs.some((r) => monthOf(r.month) === suggested) ? null : suggested,
    runs: runs.map((r) => {
      const t = byRun.get(r.id);
      return { id: r.id, month: monthOf(r.month), status: liveStatus(r), entry: r.transaction, people: t?._count ?? 0, gross: money2(t?._sum.gross ?? 0), net: money2(t?._sum.net ?? 0) };
    }),
  };
}

/** A posted run whose journal was reversed or rejected is open again. */
export type RunStatus = "DRAFT" | "APPROVAL" | "POSTED";
const liveStatus = (r: { status: string; transaction: { status: TransactionStatus } | null }): RunStatus => (r.status === "POSTED" && r.transaction && !DEAD.includes(r.transaction.status) ? (r.transaction.status === "POSTED" ? "POSTED" : "APPROVAL") : "DRAFT");

export async function startPayRun(ctx: ServiceCtx, month: string) {
  requirePayroll(ctx);
  if (!isMonth(month)) throw badRequest("Choose a month.");
  const thisMonth = todayInTimeZone(ctx.workspace.timeZone).slice(0, 7);
  if (month > thisMonth) throw badRequest("Pay runs can be started for this month or earlier.");
  const workspaceId = ctx.workspace.id;
  await ensurePayroll(prisma, workspaceId);
  return prisma.$transaction(async (tx) => {
    if (await tx.payRun.findUnique({ where: { workspaceId_month: { workspaceId, month: parseISODate(`${month}-01`) } } })) throw conflict(`There is already a pay run for ${monthLabel(month)}.`);
    const employees = await payees(tx, workspaceId, month);
    if (!employees.length) throw badRequest(`No employees were on the rolls in ${monthLabel(month)}. Add employees first.`);
    const basis = await runBasis(tx, workspaceId, month, ctx.workspace.fyStartMonth, employees.map((e) => e.id));
    const run = await tx.payRun.create({ data: { workspaceId, month: parseISODate(`${month}-01`), createdById: ctx.actor.id, createdByName: ctx.actor.name } });
    await tx.payRunLine.createMany({ data: employees.map((e) => ({ payRunId: run.id, ...lineFor(month, e, {}, basis) })) });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAY_RUN", entityId: run.id, action: "PAY_RUN_STARTED", after: { month: monthLabel(month), employees: employees.length }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return run;
  }, { timeout: 30000 });
}

async function lockDraft(tx: Tx, ctx: ServiceCtx, runId: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM pay_runs WHERE id = ${runId} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  if (!row) throw notFound("That pay run isn't in this workspace.");
  const run = await tx.payRun.findUniqueOrThrow({ where: { id: runId }, include: { transaction: { select: { status: true } } } });
  if (liveStatus(run) !== "DRAFT") throw conflict("This pay run is posted. Reverse its journal entry to change it.");
  if (run.status === "POSTED") await tx.payRun.update({ where: { id: runId }, data: { status: "DRAFT", transactionId: null, postedAt: null } });
  return run;
}

/** Brings the run up to date with the employees, their salaries, attendance and one-off pay, keeping what was entered for the month. */
export async function recalculateRun(ctx: ServiceCtx, runId: string) {
  requirePayroll(ctx);
  return prisma.$transaction(async (tx) => rework(tx, ctx, await lockDraft(tx, ctx, runId)), { timeout: 30000 });
}

async function rework(tx: Tx, ctx: ServiceCtx, run: { id: string; month: Date }) {
  const workspaceId = ctx.workspace.id;
  const month = monthOf(run.month);
  const employees = await payees(tx, workspaceId, month);
  const lines = await tx.payRunLine.findMany({ where: { payRunId: run.id } });
  const inputs = new Map(lines.map((l) => [l.employeeId, readInputs(l.inputs)]));
  const basis = await runBasis(tx, workspaceId, month, ctx.workspace.fyStartMonth, employees.map((e) => e.id));
  await tx.payRunLine.deleteMany({ where: { payRunId: run.id } });
  if (employees.length) await tx.payRunLine.createMany({ data: employees.map((e) => ({ payRunId: run.id, ...lineFor(month, e, inputs.get(e.id) ?? {}, basis) })) });
  return { added: employees.filter((e) => !inputs.has(e.id)).length, removed: lines.filter((l) => !employees.some((e) => e.id === l.employeeId)).length };
}

/** Whether a month's salaries are posted (or waiting for approval), so nothing that feeds them may change. */
export async function monthPosted(db: Db, workspaceId: string, month: string) {
  const run = await db.payRun.findUnique({ where: { workspaceId_month: { workspaceId, month: parseISODate(`${month}-01`) } }, include: { transaction: { select: { status: true } } } });
  return run !== null && liveStatus(run) !== "DRAFT";
}

export async function requireOpenMonth(db: Db, workspaceId: string, month: string) {
  if (await monthPosted(db, workspaceId, month)) throw conflict(`Salaries for ${monthLabel(month)} are already posted. Choose a later month, or reverse that salary entry first.`);
}

/** Works a month's draft pay run out again after its attendance or one-off pay changed. Does nothing when there is no draft. */
export async function syncDraft(tx: Tx, ctx: ServiceCtx, month: string) {
  const run = await tx.payRun.findUnique({ where: { workspaceId_month: { workspaceId: ctx.workspace.id, month: parseISODate(`${month}-01`) } }, include: { transaction: { select: { status: true } } } });
  if (!run || liveStatus(run) !== "DRAFT") return false;
  await rework(tx, ctx, await lockDraft(tx, ctx, run.id));
  return true;
}

export const lineInput = z.object({
  /** Empty: the days from attendance. */
  lop: z.string().trim().regex(/^(\d{1,2}(\.5)?)?$/, "lop"),
  tds: z.string().trim().regex(/^(\d{1,9}(\.\d{1,2})?)?$/, "tds"),
  variable: z.record(z.string(), z.string().trim().regex(/^(\d{1,9}(\.\d{1,2})?)?$/, "amount")),
});

/** Saves what was entered for one employee for the month (days without pay, TDS, overtime and the like) and works the line out again. */
export async function updateLine(ctx: ServiceCtx, runId: string, lineId: string, raw: z.input<typeof lineInput>) {
  requirePayroll(ctx);
  const v = lineInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const run = await lockDraft(tx, ctx, runId);
    const month = monthOf(run.month);
    const line = await tx.payRunLine.findFirst({ where: { id: lineId, payRunId: runId }, include: { employee: { include: { salary: true } } } });
    if (!line) throw notFound("That employee isn't in this pay run.");
    if (dec(v.lop || 0).gt(daysInMonth(month))) throw badRequest(`${monthLabel(month)} has ${daysInMonth(month)} days.`);
    const basis = await runBasis(tx, workspaceId, month, ctx.workspace.fyStartMonth, [line.employeeId]);
    const variable = Object.fromEntries(Object.entries(v.variable).filter(([, a]) => a !== ""));
    const next = lineFor(month, line.employee, { ...(v.lop ? { lop: v.lop } : {}), tds: v.tds === "" ? null : v.tds, variable }, basis);
    if (dec(next.net).lt(0)) throw badRequest(`${line.name}'s deductions are more than the pay for the month.`);
    const { employeeId: _e, ...data } = next;
    return tx.payRunLine.update({ where: { id: lineId }, data });
  });
}

export async function deleteRun(ctx: ServiceCtx, runId: string) {
  requirePayroll(ctx);
  return prisma.$transaction(async (tx) => {
    const run = await lockDraft(tx, ctx, runId);
    if (await tx.payRunPayment.count({ where: { payRunId: runId } })) throw conflict("Payments are recorded against this pay run, so it can't be deleted.");
    await tx.payRun.delete({ where: { id: runId } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "PAY_RUN", entityId: runId, action: "PAY_RUN_DELETED", before: { month: monthLabel(monthOf(run.month)) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  });
}

// ───────────────────────── Ledgers and posting ─────────────────────────

const LEDGERS = {
  "EXP-SALARY": { name: "Salaries & Wages", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Salaries, wages and allowances." },
  "PF-EMPLOYER": { name: "Employer's contribution to PF", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "The employer's share of PF and pension (EPS)." },
  "PF-CHARGES": { name: "PF admin and EDLI charges", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "EPF administration charges and the EDLI insurance premium." },
  "ESI-EMPLOYER": { name: "Employer's contribution to ESI", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "The employer's share of ESI." },
  "SALARY-PAYABLE": { name: "Salary Payable", type: "LIABILITY", subtype: "CURRENT_LIABILITY", groups: ["Provisions", "Current Liabilities"], description: "Net salaries due to employees." },
  "PF-PAYABLE": { name: "PF Payable", type: "LIABILITY", subtype: "CURRENT_LIABILITY", groups: ["Duties & Taxes", "Current Liabilities"], description: "PF, pension, EDLI and admin charges to deposit with EPFO." },
  "ESI-PAYABLE": { name: "ESI Payable", type: "LIABILITY", subtype: "CURRENT_LIABILITY", groups: ["Duties & Taxes", "Current Liabilities"], description: "ESI to deposit with ESIC." },
  "PT-PAYABLE": { name: "Professional Tax Payable", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "Professional tax deducted from salaries." },
  "TDS-SALARY": { name: "TDS on Salary Payable", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "Income tax deducted from salaries (Form 138, was 24Q)." },
  "EXP-BONUS": { name: "Bonus to employees", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "The yearly statutory bonus." },
  "BONUS-PROVISION": { name: "Provision for Bonus", type: "LIABILITY", subtype: "CURRENT_LIABILITY", groups: ["Provisions", "Current Liabilities"], description: "Bonus for the year, booked before it is paid." },
  "EXP-GRATUITY": { name: "Gratuity", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Gratuity earned by employees." },
  "GRATUITY-PROVISION": { name: "Provision for Gratuity", type: "LIABILITY", subtype: "CURRENT_LIABILITY", groups: ["Provisions", "Current Liabilities"], description: "Gratuity owed for service so far." },
  "EXP-LEAVE": { name: "Leave encashment", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Unused leave paid out to employees." },
  "SALARY-ADVANCE": { name: "Salary Advances", type: "ASSET", subtype: "CURRENT_ASSET", groups: ["Loans & Advances (Asset)", "Current Assets"], description: "Advances to employees, recovered from their salaries." },
} as const satisfies Record<string, LedgerSpec>;
export const ledger = (tx: Tx, ctx: ServiceCtx, code: keyof typeof LEDGERS) => ensureLedger(tx, ctx, code, LEDGERS[code]);

/** What is set aside in a provision ledger now; nothing when it was never used. */
export async function provisionBalance(db: Tx, workspaceId: string, code: "GRATUITY-PROVISION" | "BONUS-PROVISION") {
  const account = await db.account.findFirst({ where: { workspaceId, OR: [{ code }, { name: LEDGERS[code].name }], type: "LIABILITY" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  return account ? (await partyBalance(db, workspaceId, account.id)).neg() : dec(0);
}

export type PayHead = "NET" | "PF" | "ESI" | "PT" | "TDS";
export const HEADS: { head: PayHead; label: string; ledger: keyof typeof LEDGERS }[] = [
  { head: "NET", label: "Salaries", ledger: "SALARY-PAYABLE" },
  { head: "PF", label: "PF", ledger: "PF-PAYABLE" },
  { head: "ESI", label: "ESI", ledger: "ESI-PAYABLE" },
  { head: "PT", label: "Professional tax", ledger: "PT-PAYABLE" },
  { head: "TDS", label: "TDS on salary", ledger: "TDS-SALARY" },
];

export const intentFor = (ctx: ServiceCtx, total: string) => (ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, total) ? "post" : "submit");
type Line = { accountId: string; debit: string; credit: string; description: string };
type Totals = ReturnType<typeof totalsOf>;
const sum = <T>(rows: T[], f: (r: T) => Prisma.Decimal | string) => rows.reduce((s, r) => s.plus(dec(f(r))), dec(0));

function totalsOf(lines: { gross: Prisma.Decimal; pfEmployee: Prisma.Decimal; epsEmployer: Prisma.Decimal; epfEmployer: Prisma.Decimal; esiEmployee: Prisma.Decimal; esiEmployer: Prisma.Decimal; pt: Prisma.Decimal; tds: Prisma.Decimal; otherDeductions: Prisma.Decimal; net: Prisma.Decimal; pfWages: Prisma.Decimal; edliWages: Prisma.Decimal }[], extra: { pfAdmin: Prisma.Decimal | string | number; edli: Prisma.Decimal | string | number }) {
  const pfEmployer = sum(lines, (l) => l.epsEmployer).plus(sum(lines, (l) => l.epfEmployer));
  const pf = sum(lines, (l) => l.pfEmployee).plus(pfEmployer).plus(dec(extra.pfAdmin)).plus(dec(extra.edli));
  return {
    gross: sum(lines, (l) => l.gross), net: sum(lines, (l) => l.net), pfEmployee: sum(lines, (l) => l.pfEmployee), pfEmployer, pfAdmin: dec(extra.pfAdmin), edli: dec(extra.edli), pf,
    esiEmployee: sum(lines, (l) => l.esiEmployee), esiEmployer: sum(lines, (l) => l.esiEmployer), esi: sum(lines, (l) => l.esiEmployee).plus(sum(lines, (l) => l.esiEmployer)),
    pt: sum(lines, (l) => l.pt), tds: sum(lines, (l) => l.tds), other: sum(lines, (l) => l.otherDeductions), pfWages: sum(lines, (l) => l.pfWages), edliWages: sum(lines, (l) => l.edliWages),
    pfMembers: lines.filter((l) => dec(l.pfWages).gt(0)).length,
  };
}
const dueOf = (t: Totals, head: PayHead) => ({ NET: t.net, PF: t.pf, ESI: t.esi, PT: t.pt, TDS: t.tds })[head];

export const postInput = z.object({ date: z.string().trim().regex(ISO) });

/** Books the month's salaries: one journal for the cost, the deductions and what is now owed. */
export async function postRun(ctx: ServiceCtx, runId: string, raw: z.input<typeof postInput>) {
  requirePayroll(ctx);
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Posting payroll also needs permission to create transactions.");
  const { date } = postInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  return prisma.$transaction(async (tx) => {
    const run = await lockDraft(tx, ctx, runId);
    const month = monthOf(run.month);
    if (date < `${month}-01`) throw badRequest(`Post the salaries for ${monthLabel(month)} on or after ${formatDate(`${month}-01`)}.`);
    if (date > today) throw badRequest("The posting date can't be in the future.");
    const lines = await tx.payRunLine.findMany({ where: { payRunId: runId }, orderBy: { code: "asc" } });
    if (!lines.length) throw badRequest("This pay run has no employees.");
    const negative = lines.find((l) => dec(l.net).lt(0));
    if (negative) throw badRequest(`${negative.name}'s deductions are more than the pay for the month.`);
    const settings = await payrollSettings(tx, workspaceId);
    const t0 = totalsOf(lines, { pfAdmin: 0, edli: 0 });
    const charges = pfEmployerCharges(t0.pfWages, t0.edliWages, t0.pfMembers, settings.pfAdminRate, settings.edliRate);
    const t = totalsOf(lines, { pfAdmin: charges.admin, edli: charges.edli });
    if (!t.gross.gt(0)) throw badRequest("There is no pay to post for this month.");

    // A bonus paid ahead whose entry was reversed since changes what is due: the run must be worked out again.
    const extras = await extrasFor(tx, workspaceId, month);
    const oneOffs = (l: { employeeId: string }) => (extras.get(l.employeeId) ?? []).map((x) => `${x.kind} ${x.amount} ${x.paidOn ? "ahead" : ""}`).sort().join();
    const inLine = (l: (typeof lines)[number]) => {
      const ahead = (l.deductions as unknown as PayLine[]).filter((d) => d.componentId === `${EXTRA}AHEAD`).map((d) => d.amount);
      return (l.earnings as unknown as PayLine[]).filter((e) => e.componentId.startsWith(EXTRA)).map((e) => `${e.componentId.slice(EXTRA.length)} ${e.amount} ${ahead.includes(e.amount) ? "ahead" : ""}`).sort().join();
    };
    if (lines.some((l) => oneOffs(l) !== inLine(l)) || [...extras.keys()].some((id) => !lines.some((l) => l.employeeId === id))) throw conflict("A bonus or another one-off amount changed since this pay run was worked out. Choose “Work out again”, check the figures, then post it.");

    const label = monthLabel(month);
    const components = await tx.payComponent.findMany({ where: { workspaceId }, select: { id: true, name: true, kind: true, ledgerId: true } });
    const byId = new Map(components.map((c) => [c.id, c]));
    const salaryLedger = await ledger(tx, ctx, "EXP-SALARY");
    const journal: Line[] = [];
    const debitBy = new Map<string, { amount: Decimal; names: Set<string> }>();
    const creditBy = new Map<string, { amount: Decimal; names: Set<string> }>();
    const add = (map: typeof debitBy, accountId: string, amt: Decimal | string, name: string) => {
      const cur = map.get(accountId) ?? { amount: dec(0), names: new Set<string>() };
      map.set(accountId, { amount: cur.amount.plus(dec(amt)), names: cur.names.add(name) });
    };
    let advance: string | null = null;
    const oneOff = new Map<string, { amount: Decimal; names: Set<string> }>();
    for (const l of lines) {
      for (const e of l.earnings as unknown as PayLine[]) {
        if (e.componentId.startsWith(EXTRA)) add(oneOff, e.componentId.slice(EXTRA.length), e.amount, e.name);
        else add(debitBy, byId.get(e.componentId)?.ledgerId ?? salaryLedger.id, e.amount, e.name);
      }
      for (const d of l.deductions as unknown as PayLine[]) {
        let to = byId.get(d.componentId)?.ledgerId ?? null;
        if (!to) to = advance ??= (await ledger(tx, ctx, "SALARY-ADVANCE")).id;
        add(creditBy, to, d.amount, d.name);
      }
    }
    // Bonus and gratuity use up what was provided for them first; the rest is this month's cost.
    for (const [kind, v] of oneOff) {
      const name = [...v.names].join(" and ");
      let provided = dec(0);
      if (kind === "BONUS") {
        const runs = await tx.bonusRun.findMany({ where: { workspaceId, payMonth: parseISODate(`${month}-01`) }, include: { provision: { select: { status: true } } } });
        provided = runs.filter((r) => r.provision && !DEAD.includes(r.provision.status)).reduce((s, r) => s.plus(r.provided), dec(0));
      } else if (kind === "GRATUITY") {
        provided = await provisionBalance(tx, workspaceId, "GRATUITY-PROVISION");
      }
      const fromProvision = Decimal.max(0, Decimal.min(provided, v.amount));
      if (fromProvision.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, kind === "BONUS" ? "BONUS-PROVISION" : "GRATUITY-PROVISION")).id, debit: money2(fromProvision), credit: "0", description: `${name}, from the provision` });
      const cost = v.amount.minus(fromProvision);
      if (cost.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, kind === "BONUS" ? "EXP-BONUS" : kind === "GRATUITY" ? "EXP-GRATUITY" : "EXP-LEAVE")).id, debit: money2(cost), credit: "0", description: `${name} paid with ${label} salaries` });
    }
    for (const [accountId, v] of debitBy) journal.push({ accountId, debit: money2(v.amount), credit: "0", description: v.names.size > 2 ? `Salaries and allowances for ${label}` : `${[...v.names].join(" and ")} for ${label}` });
    if (t.pfEmployer.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "PF-EMPLOYER")).id, debit: money2(t.pfEmployer), credit: "0", description: `Employer's PF and pension for ${label}` });
    if (t.pfAdmin.plus(t.edli).gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "PF-CHARGES")).id, debit: money2(t.pfAdmin.plus(t.edli)), credit: "0", description: `PF admin charges and EDLI for ${label}` });
    if (t.esiEmployer.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "ESI-EMPLOYER")).id, debit: money2(t.esiEmployer), credit: "0", description: `Employer's ESI for ${label}` });
    if (t.pf.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "PF-PAYABLE")).id, debit: "0", credit: money2(t.pf), description: `PF for ${label}` });
    if (t.esi.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "ESI-PAYABLE")).id, debit: "0", credit: money2(t.esi), description: `ESI for ${label}` });
    if (t.pt.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "PT-PAYABLE")).id, debit: "0", credit: money2(t.pt), description: `Professional tax for ${label}` });
    if (t.tds.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "TDS-SALARY")).id, debit: "0", credit: money2(t.tds), description: `TDS on salaries for ${label}` });
    for (const [accountId, v] of creditBy) journal.push({ accountId, debit: "0", credit: money2(v.amount), description: `${[...v.names].join(", ")} for ${label}` });
    if (t.net.gt(0)) journal.push({ accountId: (await ledger(tx, ctx, "SALARY-PAYABLE")).id, debit: "0", credit: money2(t.net), description: `Net salaries for ${label}` });

    const size = journal.reduce((s, l) => s.plus(dec(l.debit)), dec(0));
    const txn = await createTransaction(ctx, { type: "JOURNAL", date, description: `Salaries for ${label}`, reference: `PAY/${month}`, lines: journal }, { db: tx, source: "MANUAL", intent: intentFor(ctx, money2(size)) });
    await tx.payRun.update({ where: { id: runId }, data: { status: "POSTED", transactionId: txn.id, pfAdmin: charges.admin, edli: charges.edli, postedAt: new Date() } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAY_RUN", entityId: runId, transactionId: txn.id, action: "PAYROLL_POSTED", after: { month: label, employees: lines.length, gross: cash(ctx, t.gross), net: cash(ctx, t.net) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return txn;
  }, { timeout: 30000 });
}

export const cash = (ctx: ServiceCtx, v: Decimal | string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });

export const paymentInput = z.object({
  head: z.enum(["NET", "PF", "ESI", "PT", "TDS"]),
  accountId: z.string().min(1),
  date: z.string().trim().regex(ISO),
  amount,
  reference: z.string().trim().max(60).optional().default(""),
  /** TDS: the challan's BSR code and serial number. */
  bsr: z.string().trim().optional().default(""),
  serial: z.string().trim().optional().default(""),
});
export const BSR_RE = /^\d{7}$/;
export const SERIAL_RE = /^\d{5}$/;

/** Pays the salaries out, or deposits PF, ESI, PT or TDS, from a bank or cash account. */
export async function recordPayment(ctx: ServiceCtx, runId: string, raw: z.input<typeof paymentInput>) {
  requirePayroll(ctx);
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Recording payments also needs permission to create transactions.");
  const v = paymentInput.parse(raw);
  if (v.date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The payment date can't be in the future.");
  const challan = v.head === "TDS" ? { bsrCode: v.bsr, challanSerial: v.serial } : {};
  if (v.head === "TDS" && !BSR_RE.test(v.bsr)) throw badRequest("Enter the 7-digit BSR code of the bank, from the challan.");
  if (v.head === "TDS" && !SERIAL_RE.test(v.serial)) throw badRequest("Enter the 5-digit challan serial number.");
  return prisma.$transaction((tx) => payHead(tx, ctx, runId, { ...v, challan }));
}

/** Records one payment inside a transaction; the bank file for salaries records its total through here too. */
export async function payHead(tx: Tx, ctx: ServiceCtx, runId: string, v: { head: PayHead; accountId: string; date: string; amount: string; reference: string; bsr: string; serial: string; challan: { bsrCode?: string; challanSerial?: string } }) {
  const workspaceId = ctx.workspace.id;
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM pay_runs WHERE id = ${runId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  if (!row) throw notFound("That pay run isn't in this workspace.");
  const run = await tx.payRun.findUniqueOrThrow({ where: { id: runId }, include: { transaction: { select: { status: true, date: true } }, lines: true, payments: { include: { transaction: { select: { status: true } } } } } });
  if (liveStatus(run) !== "POSTED") throw conflict("Post the pay run (and have it approved) before recording payments.");
  if (v.date < isoDate(run.transaction!.date)) throw badRequest("The payment date is before the salaries were posted.");
  const account = await tx.account.findFirst({ where: { id: v.accountId, workspaceId, isActive: true, subtype: { in: ["BANK", "CASH", "WALLET"] } } });
  if (!account) throw badRequest("Choose a bank or cash account.");
  const t = totalsOf(run.lines, run);
  const paid = sum(run.payments.filter((p) => p.head === v.head && !DEAD.includes(p.transaction.status)), (p) => p.amount);
  const left = dueOf(t, v.head).minus(paid);
  const head = HEADS.find((h) => h.head === v.head)!;
  if (!dec(v.amount).gt(0)) throw badRequest("Enter the amount paid.");
  if (dec(v.amount).gt(left)) throw badRequest(`Only ${cash(ctx, left)} of ${head.label.toLowerCase()} is left to pay for this month.`);
  const label = monthLabel(monthOf(run.month));
  const payable = await ledger(tx, ctx, head.ledger);
  const what = v.head === "NET" ? `Salaries paid for ${label}` : `${head.label} for ${label} deposited`;
  const txn = await createTransaction(ctx, {
    type: "JOURNAL", date: v.date, description: what, reference: v.reference || (v.head === "TDS" ? `${v.bsr}/${v.serial}` : `PAY/${monthOf(run.month)}/${v.head}`),
    lines: [{ accountId: payable.id, debit: money2(v.amount), credit: "0", description: what }, { accountId: account.id, debit: "0", credit: money2(v.amount), description: what }],
  }, { db: tx, source: "MANUAL", intent: intentFor(ctx, money2(v.amount)) });
  await tx.payRunPayment.create({ data: { payRunId: runId, head: v.head, transactionId: txn.id, amount: money2(v.amount), ...v.challan } });
  await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PAY_RUN", entityId: runId, transactionId: txn.id, action: "PAYROLL_PAID", after: { month: label, paid: head.label, amount: cash(ctx, v.amount), from: account.name }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  return txn;
}

// ───────────────────────── Views and files ─────────────────────────

/** When each payment falls due: PF and ESI by the 15th of the next month, TDS by the 7th (30 April for March). */
function dueDate(head: PayHead, month: string): string | null {
  const next = nextMonth(month);
  if (head === "PF" || head === "ESI") return `${next}-15`;
  if (head === "TDS") return month.endsWith("-03") ? `${month.slice(0, 4)}-04-30` : `${next}-07`;
  return null;
}

export async function payRunView(ctx: ServiceCtx, runId: string) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const run = await prisma.payRun.findFirst({
    where: { id: runId, workspaceId },
    include: {
      transaction: { select: { id: true, number: true, status: true, date: true } },
      lines: { orderBy: { code: "asc" }, include: { employee: { select: { uan: true, esiNumber: true, pan: true, pf: true, esi: true, leaveDate: true, joinDate: true } } } },
      payments: { orderBy: { createdAt: "asc" }, include: { transaction: { select: { id: true, number: true, status: true, date: true } } } },
    },
  });
  if (!run) return null;
  const month = monthOf(run.month);
  const status = liveStatus(run);
  const settings = await payrollSettings(prisma, workspaceId);
  const draftCharges = (() => {
    const t0 = totalsOf(run.lines, { pfAdmin: 0, edli: 0 });
    return pfEmployerCharges(t0.pfWages, t0.edliWages, t0.pfMembers, settings.pfAdminRate, settings.edliRate);
  })();
  const t = totalsOf(run.lines, status === "DRAFT" ? { pfAdmin: draftCharges.admin, edli: draftCharges.edli } : run);
  const livePayments = run.payments.filter((p) => !DEAD.includes(p.transaction.status));
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const heads = HEADS.map((h) => {
    const due = dueOf(t, h.head);
    const paid = sum(livePayments.filter((p) => p.head === h.head), (p) => p.amount);
    const on = dueDate(h.head, month);
    return { ...h, due: money2(due), paid: money2(paid), left: money2(due.minus(paid)), dueDate: on, late: Boolean(on && on < today && due.minus(paid).gt(0)) };
  }).filter((h) => dec(h.due).gt(0));
  const components = await prisma.payComponent.findMany({ where: { workspaceId, isActive: true, variable: true }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, kind: true } });
  const problems = [
    ...run.lines.filter((l) => dec(l.pfWages).gt(0) && !l.employee.uan).map((l) => `${l.name} has PF but no UAN, so they are left out of the PF file.`),
    ...run.lines.filter((l) => dec(l.esiWages).gt(0) && !l.employee.esiNumber).map((l) => `${l.name} has ESI but no IP number, so they are left out of the ESI file.`),
    ...run.lines.filter((l) => dec(l.tds).gt(0) && !l.employee.pan).map((l) => `${l.name} has TDS but no PAN: without a PAN, TDS on salary is at least 20%.`),
  ];
  const ptSlabs = new Map<string, number>();
  for (const l of run.lines) if (dec(l.pt).gt(0)) ptSlabs.set(money2(l.pt), (ptSlabs.get(money2(l.pt)) ?? 0) + 1);
  return {
    id: run.id, month, label: monthLabel(month), status, entry: run.transaction, createdByName: run.createdByName, postedAt: run.postedAt,
    lines: run.lines.map((l) => ({
      id: l.id, employeeId: l.employeeId, code: l.code, name: l.name, designation: l.designation, days: l.days, paidDays: l.paidDays.toString(), inputs: readInputs(l.inputs),
      earnings: l.earnings as unknown as PayLine[], deductions: l.deductions as unknown as PayLine[],
      gross: money2(l.gross), pfEmployee: money2(l.pfEmployee), esiEmployee: money2(l.esiEmployee), pt: money2(l.pt), tds: money2(l.tds), tdsSuggested: money2(l.tdsSuggested), other: money2(l.otherDeductions), net: money2(l.net),
      employerPf: money2(dec(l.epsEmployer).plus(l.epfEmployer)), employerEsi: money2(l.esiEmployer), pfWages: money2(l.pfWages), esiWages: money2(l.esiWages),
    })),
    totals: Object.fromEntries(Object.entries(t).map(([k, val]) => [k, typeof val === "number" ? val : money2(val)])) as Record<Exclude<keyof Totals, "pfMembers">, string> & { pfMembers: number },
    heads,
    payments: run.payments.map((p) => ({ id: p.id, head: p.head, amount: money2(p.amount), entry: p.transaction, live: !DEAD.includes(p.transaction.status) })),
    components,
    problems,
    pt: { state: settings.ptState ? states[settings.ptState] ?? settings.ptState : null, slabs: [...ptSlabs].map(([amt, count]) => ({ amount: amt, count })) },
    defaultDate: (() => {
      const end = monthRange(month).to;
      return end <= today ? end : today;
    })(),
  };
}
export type PayRunView = NonNullable<Awaited<ReturnType<typeof payRunView>>>;

const csvCell = (v: string | number | null) => {
  const s = csvSafeCell(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: (string | number | null)[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

/** The month's files: the PF return (ECR), the ESI contribution sheet and the salary register. */
export async function payRunFile(ctx: ServiceCtx, runId: string, kind: "ecr" | "esi" | "register") {
  requirePayroll(ctx);
  const run = await prisma.payRun.findFirst({ where: { id: runId, workspaceId: ctx.workspace.id }, include: { lines: { orderBy: { code: "asc" }, include: { employee: true } } } });
  if (!run) return null;
  const month = monthOf(run.month);
  const { ecrFile } = await import("./payroll-rules");
  if (kind === "ecr") {
    const rows = run.lines.filter((l) => dec(l.pfWages).gt(0) && l.employee.uan).map((l) => ({
      uan: l.employee.uan!, name: l.name, gross: l.gross, pfWages: l.pfWages, epsWages: l.epsWages, edliWages: l.edliWages, pfEmployee: l.pfEmployee, epsEmployer: l.epsEmployer, epfEmployer: l.epfEmployer, ncp: ncpDays(l.days, l.paidDays),
    }));
    return { name: `ECR-${month}.txt`, type: "text/plain; charset=utf-8", body: ecrFile(rows) + "\n" };
  }
  if (kind === "esi") {
    const { from, to } = monthRange(month);
    const rows = run.lines.filter((l) => dec(l.esiWages).gt(0) && l.employee.esiNumber).map((l) => {
      const left = l.employee.leaveDate && isoDate(l.employee.leaveDate) >= from && isoDate(l.employee.leaveDate) <= to ? isoDate(l.employee.leaveDate) : null;
      const days = Math.round(Number(l.paidDays));
      return [l.employee.esiNumber, l.name, days, dec(l.esiWages).toDecimalPlaces(0).toString(), left ? 2 : days === 0 ? 1 : 0, left ? formatDate(left).replace(/ /g, "/") : ""];
    });
    return { name: `ESI-${month}.csv`, type: "text/csv; charset=utf-8", body: csv([["IP Number", "IP Name", "No of Days for which wages paid/payable during the month", "Total Monthly Wages", "Reason Code for Zero workings days", "Last Working Day"], ...rows]) };
  }
  // Columns in the order of the pay components: earnings, then deductions.
  const order = await prisma.payComponent.findMany({ where: { workspaceId: ctx.workspace.id }, orderBy: [{ kind: "desc" }, { sortOrder: "asc" }], select: { name: true } });
  const rank = new Map(order.map((c, i) => [c.name, i]));
  const used = new Set(run.lines.flatMap((l) => [...(l.earnings as unknown as PayLine[]), ...(l.deductions as unknown as PayLine[])].map((e) => e.name)));
  const names = [...used].sort((a, b) => (rank.get(a) ?? 999) - (rank.get(b) ?? 999));
  const head = ["Code", "Name", "Designation", "Days", "Paid days", ...names, "Gross", "PF", "ESI", "Professional tax", "TDS", "Net pay", "Employer PF", "Employer ESI"];
  const body = run.lines.map((l) => {
    const all = new Map([...(l.earnings as unknown as PayLine[]), ...(l.deductions as unknown as PayLine[])].map((e) => [e.name, e.amount]));
    return [l.code, l.name, l.designation, l.days, l.paidDays.toString(), ...names.map((n) => all.get(n) ?? ""), money2(l.gross), money2(l.pfEmployee), money2(l.esiEmployee), money2(l.pt), money2(l.tds), money2(l.net), money2(dec(l.epsEmployer).plus(l.epfEmployer)), money2(l.esiEmployer)];
  });
  return { name: `Salary-register-${month}.csv`, type: "text/csv; charset=utf-8", body: csv([head, ...body]) };
}

/** Everything a payslip shows, for one employee or every employee in the run. */
export async function payslips(ctx: ServiceCtx, runId: string, lineId?: string | null) {
  requirePayroll(ctx);
  return loadPayslips(ctx.workspace, runId, lineId);
}

/** "November 2026", from the stored month. */
export const payRunMonth = (month: Date) => monthLabel(monthOf(month));

/** Without a permission check: for the page above, and for an employee who opened their own emailed link. */
export async function loadPayslips(ws: { id: string; companyName: string }, runId: string, lineId?: string | null) {
  const run = await prisma.payRun.findFirst({
    where: { id: runId, workspaceId: ws.id },
    include: { transaction: { select: { status: true } }, lines: { where: lineId ? { id: lineId } : undefined, orderBy: { code: "asc" }, include: { employee: true } } },
  });
  if (!run) return null;
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId: ws.id } });
  const month = monthOf(run.month);
  return {
    month, label: monthLabel(month), status: liveStatus(run), company: ws.companyName, address: profile?.address ?? null, logo: profile?.logo ?? null,
    slips: run.lines.map((l) => ({
      id: l.id, code: l.code, name: l.name, designation: l.designation, department: l.employee.department, pan: l.employee.pan, uan: l.employee.uan, esiNumber: l.employee.esiNumber,
      bank: l.employee.bankName ? `${l.employee.bankName}${l.employee.accountLast4 ? ` · a/c ending ${l.employee.accountLast4}` : ""}` : null, joinDate: isoDate(l.employee.joinDate),
      days: l.days, paidDays: l.paidDays.toString(), lop: lopOf(readInputs(l.inputs)),
      earnings: l.earnings as unknown as PayLine[],
      deductions: [
        ...(dec(l.pfEmployee).gt(0) ? [{ name: "Provident fund", amount: money2(l.pfEmployee) }] : []),
        ...(dec(l.esiEmployee).gt(0) ? [{ name: "ESI", amount: money2(l.esiEmployee) }] : []),
        ...(dec(l.pt).gt(0) ? [{ name: "Professional tax", amount: money2(l.pt) }] : []),
        ...(dec(l.tds).gt(0) ? [{ name: "Income tax (TDS)", amount: money2(l.tds) }] : []),
        ...(l.deductions as unknown as PayLine[]).map((d) => ({ name: d.name, amount: d.amount })),
      ],
      gross: money2(l.gross), totalDeductions: money2(dec(l.gross).minus(l.net)), net: money2(l.net),
      employer: { pf: money2(dec(l.epsEmployer).plus(l.epfEmployer)), esi: money2(l.esiEmployer) },
    })),
  };
}
export type PayslipDoc = NonNullable<Awaited<ReturnType<typeof loadPayslips>>>;

/** The first day after a month, for "posted on" defaults. */
export const monthEnd = (month: string) => addDays(`${nextMonth(month)}-01`, -1);
