/**
 * Payroll arithmetic, free of the database: pay for the days paid, PF (EPF, EPS, EDLI), ESI,
 * professional tax and a suggested TDS on salary under the new tax regime.
 *
 * Rates and limits that change by notification (PF and ESI ceilings, professional tax slabs) come
 * from the workspace's payroll settings; the defaults below are starting points to check.
 */
import { dec, money2, Decimal, type DecimalLike } from "@/lib/money";

/** Rounds to the nearest rupee, halves up. */
const rupee = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
/** ESI contributions go up to the next rupee. */
const rupeeUp = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_CEIL);

export const PF_RATE = "12";
export const EPS_RATE = "8.33";
export const PF_ADMIN_MINIMUM = "500";
/** Under the ESI rules an employee whose average daily wage is up to this pays no employee share; the employer still pays. */
export const ESI_LOW_WAGE_PER_DAY = "176";
/** ESI contribution periods start in April and October; coverage is decided by the wages at their start. */
export const ESI_PERIOD_STARTS = [4, 10];

export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** "2026-12" → { from: "2026-12-01", to: "2026-12-31" } */
export function monthRange(month: string) {
  return { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, "0")}` };
}

/** Days the employee is on the rolls in the month (joining or leaving part-way), less days without pay. */
export function paidDaysFor(month: string, joinDate: string, leaveDate: string | null, lopDays: DecimalLike = 0): Decimal {
  const { from, to } = monthRange(month);
  const start = joinDate > from ? joinDate : from;
  const end = leaveDate && leaveDate < to ? leaveDate : to;
  if (start > end) return dec(0);
  const onRolls = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
  const paid = dec(onRolls).minus(dec(lopDays));
  return paid.lt(0) ? dec(0) : paid;
}

// ───────────────────────── Professional tax ─────────────────────────

export type PtRow = { from: string; amount: string; feb?: string | null; women?: boolean };
/** MONTH: on each month's gross. HALF_YEAR: on six months' gross, deducted in the listed months. */
export type PtTable = { period: "MONTH" | "HALF_YEAR"; months?: number[]; rows: PtRow[] };

/**
 * Starting slabs for a few states, keyed by GST state code. They come from payroll guides, not the
 * states' own notifications, and some guides disagree: check them against your state's rates.
 */
export const DEFAULT_PT: Record<string, { state: string; table: PtTable; note: string }> = {
  "33": {
    state: "Tamil Nadu",
    note: "Half-yearly, on the half-year's salary (revised from October 2024). Local bodies collect it; check the middle slabs with yours.",
    table: { period: "HALF_YEAR", months: [9, 3], rows: [{ from: "0", amount: "0" }, { from: "21001", amount: "180" }, { from: "30001", amount: "425" }, { from: "45001", amount: "930" }, { from: "60001", amount: "1025" }, { from: "75001", amount: "1250" }] },
  },
  "27": {
    state: "Maharashtra",
    note: "Monthly; ₹300 in February. Women earning up to ₹25,000 a month pay nothing.",
    table: { period: "MONTH", rows: [{ from: "0", amount: "0" }, { from: "7501", amount: "175" }, { from: "10001", amount: "200", feb: "300" }, { from: "0", amount: "0", women: true }, { from: "25001", amount: "200", feb: "300", women: true }] },
  },
  "29": {
    state: "Karnataka",
    note: "Monthly from ₹25,000; ₹300 in February to make ₹2,500 a year. Guides disagree on February: check.",
    table: { period: "MONTH", rows: [{ from: "0", amount: "0" }, { from: "25000", amount: "200", feb: "300" }] },
  },
  "36": { state: "Telangana", note: "Monthly.", table: { period: "MONTH", rows: [{ from: "0", amount: "0" }, { from: "15001", amount: "150" }, { from: "20001", amount: "200" }] } },
  "37": { state: "Andhra Pradesh", note: "Monthly.", table: { period: "MONTH", rows: [{ from: "0", amount: "0" }, { from: "15001", amount: "150" }, { from: "20001", amount: "200" }] } },
  "24": { state: "Gujarat", note: "Monthly from ₹12,000.", table: { period: "MONTH", rows: [{ from: "0", amount: "0" }, { from: "12000", amount: "200" }] } },
};

/** Professional tax for the month. `monthNo` is 1–12; `gross` is the month's gross pay. */
export function ptFor(table: PtTable | null | undefined, monthNo: number, gross: DecimalLike, gender: string | null): Decimal {
  if (!table?.rows.length) return dec(0);
  let base = dec(gross);
  if (table.period === "HALF_YEAR") {
    if (!(table.months ?? []).includes(monthNo)) return dec(0);
    base = base.times(6);
  }
  const forWomen = table.rows.filter((r) => r.women);
  const rows = gender === "F" && forWomen.length ? forWomen : table.rows.filter((r) => !r.women);
  const slab = [...rows].sort((a, b) => dec(b.from).cmp(dec(a.from))).find((r) => base.gte(dec(r.from)));
  if (!slab) return dec(0);
  return dec(monthNo === 2 && slab.feb ? slab.feb : slab.amount);
}

// ───────────────────────── One employee's month ─────────────────────────

export type ComponentInput = { id: string; name: string; kind: "EARNING" | "DEDUCTION"; isWage: boolean; prorate: boolean; amount: DecimalLike };
export type PayInput = {
  days: number;
  paidDays: DecimalLike;
  components: ComponentInput[];
  pf: boolean;
  pfFullWages: boolean;
  eps: boolean;
  /** Whether ESI applies this month (see esiCovered). */
  esi: boolean;
  pt: boolean;
  gender: string | null;
  monthNo: number;
  tds: DecimalLike;
  /** One-off pay on top of the month's salary (the year's bonus, leave encashed, gratuity): left out of PF, ESI and professional tax. */
  oneOff?: { id: string; name: string; amount: DecimalLike }[];
  /** One-off pay already handed over before the salaries, taken back here. */
  paidAhead?: { id: string; name: string; amount: DecimalLike }[];
  settings: { pfCeiling: DecimalLike; wageRule50: boolean; esiEmployeeRate: DecimalLike; esiEmployerRate: DecimalLike; ptTable: PtTable | null };
};
export type PayLine = { componentId: string; name: string; amount: string };
export type PayResult = {
  earnings: PayLine[];
  deductions: PayLine[];
  gross: string;
  wages: string;
  pfWages: string;
  epsWages: string;
  edliWages: string;
  pfEmployee: string;
  epsEmployer: string;
  epfEmployer: string;
  esiWages: string;
  esiEmployee: string;
  esiEmployer: string;
  pt: string;
  tds: string;
  otherDeductions: string;
  net: string;
};

export function computePay(i: PayInput): PayResult {
  const paid = dec(i.paidDays);
  const share = i.days > 0 ? Decimal.min(paid.div(i.days), 1) : dec(0);
  const amountOf = (c: ComponentInput) => (c.prorate ? rupee(dec(c.amount).times(share)) : dec(c.amount));
  const earnings = i.components.filter((c) => c.kind === "EARNING").map((c) => ({ c, amount: amountOf(c) })).filter((e) => !e.amount.isZero());
  const deductions = i.components.filter((c) => c.kind === "DEDUCTION").map((c) => ({ c, amount: amountOf(c) })).filter((e) => !e.amount.isZero());
  // PF, ESI and professional tax go by the month's regular pay.
  const regular = earnings.reduce((s, e) => s.plus(e.amount), dec(0));
  const oneOff = i.oneOff ?? [];
  const gross = oneOff.reduce((s, e) => s.plus(dec(e.amount)), regular);

  // Code on Wages: basic, DA and retaining allowance are wages; if everything else is more than half the pay, the excess counts too.
  let wages = earnings.filter((e) => e.c.isWage).reduce((s, e) => s.plus(e.amount), dec(0));
  if (i.settings.wageRule50) wages = Decimal.max(wages, rupee(regular.div(2)));

  const ceiling = dec(i.settings.pfCeiling);
  const capped = Decimal.min(wages, ceiling);
  const pfWages = i.pf ? (i.pfFullWages ? wages : capped) : dec(0);
  const epsWages = i.pf && i.eps ? capped : dec(0);
  const edliWages = i.pf ? capped : dec(0);
  const pfEmployee = rupee(pfWages.times(PF_RATE).div(100));
  const epsEmployer = rupee(epsWages.times(EPS_RATE).div(100));
  const epfEmployer = rupee(pfWages.times(PF_RATE).div(100)).minus(epsEmployer);

  const esiWages = i.esi && paid.gt(0) ? regular : dec(0);
  const lowWage = paid.gt(0) && regular.div(paid).lte(ESI_LOW_WAGE_PER_DAY);
  const esiEmployee = esiWages.isZero() || lowWage ? dec(0) : rupeeUp(esiWages.times(dec(i.settings.esiEmployeeRate)).div(100));
  const esiEmployer = esiWages.isZero() ? dec(0) : rupeeUp(esiWages.times(dec(i.settings.esiEmployerRate)).div(100));

  const pt = i.pt && regular.gt(0) ? ptFor(i.settings.ptTable, i.monthNo, regular, i.gender) : dec(0);
  const tds = dec(i.tds);
  const ahead = i.paidAhead ?? [];
  const otherDeductions = ahead.reduce((s, d) => s.plus(dec(d.amount)), deductions.reduce((s, d) => s.plus(d.amount), dec(0)));
  const net = gross.minus(pfEmployee).minus(esiEmployee).minus(pt).minus(tds).minus(otherDeductions);
  const line = (e: { c: ComponentInput; amount: Decimal }) => ({ componentId: e.c.id, name: e.c.name, amount: money2(e.amount) });
  const extra = (e: { id: string; name: string; amount: DecimalLike }) => ({ componentId: e.id, name: e.name, amount: money2(e.amount) });
  return {
    earnings: [...earnings.map(line), ...oneOff.map(extra)],
    deductions: [...deductions.map(line), ...ahead.map(extra)],
    gross: money2(gross),
    wages: money2(wages),
    pfWages: money2(pfWages),
    epsWages: money2(epsWages),
    edliWages: money2(edliWages),
    pfEmployee: money2(pfEmployee),
    epsEmployer: money2(epsEmployer),
    epfEmployer: money2(epfEmployer),
    esiWages: money2(esiWages),
    esiEmployee: money2(esiEmployee),
    esiEmployer: money2(esiEmployer),
    pt: money2(pt),
    tds: money2(tds),
    otherDeductions: money2(otherDeductions),
    net: money2(net),
  };
}

/**
 * Whether ESI applies in a month. Coverage is fixed at the start of each contribution period
 * (April, October): earning up to the ceiling then keeps the employee covered for the six months.
 * `coveredAtStart` is null when the employee wasn't paid in the period's first month (joined since).
 */
export function esiCovered(flag: boolean, monthNo: number, monthlyGross: DecimalLike, ceiling: DecimalLike, coveredAtStart: boolean | null): boolean {
  if (!flag) return false;
  if (ESI_PERIOD_STARTS.includes(monthNo) || coveredAtStart === null) return dec(monthlyGross).lte(dec(ceiling));
  return coveredAtStart;
}

/** The employer's PF administration charges and EDLI premium for the month, on the totals of all employees. */
export function pfEmployerCharges(totalPfWages: DecimalLike, totalEdliWages: DecimalLike, members: number, adminRate: DecimalLike, edliRate: DecimalLike) {
  if (!members) return { admin: "0.00", edli: "0.00" };
  const admin = Decimal.max(rupee(dec(totalPfWages).times(dec(adminRate)).div(100)), dec(adminRate).isZero() ? 0 : PF_ADMIN_MINIMUM);
  return { admin: money2(admin), edli: money2(rupee(dec(totalEdliWages).times(dec(edliRate)).div(100))) };
}

// ───────────────────────── TDS on salary ─────────────────────────

/** New tax regime, tax year 2026-27 (unchanged by Budget 2026). */
export const NEW_REGIME = {
  standardDeduction: "75000",
  slabs: [
    { upTo: "400000", rate: "0" },
    { upTo: "800000", rate: "5" },
    { upTo: "1200000", rate: "10" },
    { upTo: "1600000", rate: "15" },
    { upTo: "2000000", rate: "20" },
    { upTo: "2400000", rate: "25" },
    { upTo: null, rate: "30" },
  ],
  rebateUpTo: "1200000",
  cess: "4",
};

/** Yearly tax on taxable income under the new regime: slabs, the rebate up to ₹12 lakh (with marginal relief), surcharge and cess. */
export function annualTax(taxable: DecimalLike): Decimal {
  const income = Decimal.max(dec(taxable), 0);
  let tax = dec(0);
  let floor = dec(0);
  for (const s of NEW_REGIME.slabs) {
    const top = s.upTo ? Decimal.min(income, dec(s.upTo)) : income;
    if (top.gt(floor)) tax = tax.plus(top.minus(floor).times(s.rate).div(100));
    if (s.upTo) floor = dec(s.upTo);
  }
  const limit = dec(NEW_REGIME.rebateUpTo);
  if (income.lte(limit)) return dec(0);
  tax = Decimal.min(tax, income.minus(limit)); // marginal relief just above the rebate limit
  const surcharge = income.gt(20_000_000) ? 25 : income.gt(10_000_000) ? 15 : income.gt(5_000_000) ? 10 : 0;
  tax = tax.times(100 + surcharge).div(100);
  return rupee(tax.times(dec(100).plus(NEW_REGIME.cess)).div(100));
}

/**
 * Suggested TDS for this month: the year's tax on the projected salary (paid so far, this month,
 * and the current monthly salary for the months left), less TDS already deducted, spread over the
 * months left including this one. `tax` replaces the new-regime tax on the projected salary when the
 * year's working is done elsewhere (old regime, declarations); `previousTds` is TDS by an earlier employer this year.
 *
 * Months earlier in the year that BIZACC has no pay run for (`monthsBefore`, e.g. before payroll
 * moved here) are taken as paid at the monthly salary, with TDS deducted evenly across the year.
 */
export function suggestedTds(input: { paidSoFar: DecimalLike; thisMonth: DecimalLike; monthly: DecimalLike; monthsAfter: number; tdsSoFar: DecimalLike; monthsBefore?: number; monthsRun?: number; tax?: DecimalLike; previousTds?: DecimalLike }): string {
  const before = input.monthsBefore ?? 0;
  const projected = dec(input.paidSoFar).plus(dec(input.monthly).times(before)).plus(dec(input.thisMonth)).plus(dec(input.monthly).times(input.monthsAfter));
  const tax = input.tax != null ? dec(input.tax) : annualTax(projected.minus(NEW_REGIME.standardDeduction));
  const months = before + (input.monthsRun ?? 0) + 1 + input.monthsAfter;
  const deductedElsewhere = before ? tax.times(before).div(months) : dec(0);
  const due = tax.minus(dec(input.tdsSoFar)).minus(dec(input.previousTds ?? 0)).minus(deductedElsewhere);
  return money2(due.gt(0) ? rupee(due.div(input.monthsAfter + 1)) : 0);
}

/** Months left in the financial year after this one (April–March years). */
export function monthsAfterInYear(monthNo: number, fyStartMonth = 4): number {
  return (fyStartMonth + 11 - monthNo + 12) % 12;
}

// ───────────────────────── Files ─────────────────────────

/** NCP (non-contributing) days for the PF return: whole days only. */
export const ncpDays = (days: number, paidDays: DecimalLike) => Math.max(0, Math.min(days, Math.round(days - Number(dec(paidDays)))));

const whole = (v: DecimalLike) => dec(v).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toString();

/** EPFO ECR 2.0 text file: one line per member, 11 fields separated by #~#. */
export function ecrFile(rows: { uan: string; name: string; gross: DecimalLike; pfWages: DecimalLike; epsWages: DecimalLike; edliWages: DecimalLike; pfEmployee: DecimalLike; epsEmployer: DecimalLike; epfEmployer: DecimalLike; ncp: number }[]) {
  return rows
    .map((r) => [r.uan, r.name.replace(/[^A-Za-z .]/g, " ").replace(/\s+/g, " ").trim().toUpperCase(), whole(r.gross), whole(r.pfWages), whole(r.epsWages), whole(r.edliWages), whole(r.pfEmployee), whole(r.epsEmployer), whole(r.epfEmployer), String(r.ncp), "0"].join("#~#"))
    .join("\n");
}
