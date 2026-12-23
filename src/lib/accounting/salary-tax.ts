/**
 * Income tax on salary for a tax year under the Income-tax Act, 2025 (sections 202 and 392): the new
 * regime by default and the old one for employees who opt out, the yearly
 * working that Form 16 Part B shows, and what it means for the TDS still to deduct.
 * Pure functions, safe in the browser.
 */
import { dec, Decimal, money2, type DecimalLike } from "@/lib/money";

export type Regime = "NEW" | "OLD";
export const isRegime = (v: string): v is Regime => v === "NEW" || v === "OLD";

type Slab = { upTo: string | null; rate: string };
type RegimeRules = {
  standardDeduction: string;
  slabs: (age: number) => Slab[];
  /** Total income up to this gets the rebate (with marginal relief just above it, new regime only). */
  rebateUpTo: string;
  rebateMax: string;
  marginalRebate: boolean;
  surcharge: { above: string; rate: string }[];
};

const NEW_SLABS: Slab[] = [
  { upTo: "400000", rate: "0" }, { upTo: "800000", rate: "5" }, { upTo: "1200000", rate: "10" }, { upTo: "1600000", rate: "15" },
  { upTo: "2000000", rate: "20" }, { upTo: "2400000", rate: "25" }, { upTo: null, rate: "30" },
];
/** Old regime: the nil band is ₹2.5 lakh, ₹3 lakh from 60 and ₹5 lakh from 80. */
const oldSlabs = (age: number): Slab[] => {
  const nil = age >= 80 ? "500000" : age >= 60 ? "300000" : "250000";
  return [{ upTo: nil, rate: "0" }, ...(age >= 80 ? [] : [{ upTo: "500000", rate: "5" }]), { upTo: "1000000", rate: "20" }, { upTo: null, rate: "30" }];
};

export const REGIMES: Record<Regime, RegimeRules> = {
  NEW: {
    standardDeduction: "75000", slabs: () => NEW_SLABS, rebateUpTo: "1200000", rebateMax: "60000", marginalRebate: true,
    surcharge: [{ above: "5000000", rate: "10" }, { above: "10000000", rate: "15" }, { above: "20000000", rate: "25" }],
  },
  OLD: {
    standardDeduction: "50000", slabs: oldSlabs, rebateUpTo: "500000", rebateMax: "12500", marginalRebate: false,
    surcharge: [{ above: "5000000", rate: "10" }, { above: "10000000", rate: "15" }, { above: "20000000", rate: "25" }, { above: "50000000", rate: "37" }],
  },
};
export const CESS = "4";

/** Old-regime limits on what salary TDS may allow for. */
export const LIMITS = {
  investments: "150000", npsOwn: "50000", homeLoanInterest: "200000",
  /** Health insurance: ₹25,000 (₹50,000 for seniors) for the family, the same again for parents. */
  health: "100000",
  /** Rent above this in a year needs the landlord's PAN. */
  rentNeedsPan: "100000",
};

const rupee = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
const pos = (v: DecimalLike) => Decimal.max(dec(v), 0);
const min = (...v: DecimalLike[]) => Decimal.min(...v.map(dec));

function slabTax(income: Decimal, slabs: Slab[]) {
  let tax = dec(0);
  let floor = dec(0);
  for (const s of slabs) {
    const top = s.upTo ? Decimal.min(income, dec(s.upTo)) : income;
    if (top.gt(floor)) tax = tax.plus(top.minus(floor).times(s.rate).div(100));
    if (s.upTo) floor = dec(s.upTo);
  }
  return tax;
}

export type TaxBreakdown = { onIncome: string; rebate: string; surcharge: string; cess: string; total: string };

/** Tax on a total income: slabs, rebate, surcharge (with marginal relief at each step) and cess. */
export function incomeTax(totalIncome: DecimalLike, regime: Regime, age = 30): TaxBreakdown {
  const r = REGIMES[regime];
  const income = pos(totalIncome);
  const slabs = r.slabs(age);
  const onIncome = slabTax(income, slabs);
  let rebate = dec(0);
  if (income.lte(r.rebateUpTo)) rebate = Decimal.min(onIncome, r.rebateMax);
  else if (r.marginalRebate) rebate = pos(onIncome.minus(income.minus(r.rebateUpTo))); // tax may not exceed the income above the limit
  const afterRebate = onIncome.minus(rebate);
  // Surcharge, with marginal relief: crossing a threshold may not cost more in tax than the income above it.
  let surcharge = dec(0);
  const step = [...r.surcharge].reverse().find((s) => income.gt(s.above));
  if (step) {
    surcharge = afterRebate.times(step.rate).div(100);
    const at = dec(step.above);
    const below = [...r.surcharge].reverse().find((s) => at.gt(s.above));
    const taxAt = slabTax(at, slabs);
    const capped = taxAt.plus(below ? taxAt.times(below.rate).div(100) : 0).plus(income.minus(at));
    if (afterRebate.plus(surcharge).gt(capped)) surcharge = pos(capped.minus(afterRebate));
  }
  // Each line to the rupee, so the lines add up to the total.
  const [taxR, rebateR, surchargeR] = [rupee(onIncome), rupee(rebate), rupee(surcharge)];
  const beforeCess = taxR.minus(rebateR).plus(surchargeR);
  const cess = rupee(beforeCess.times(CESS).div(100));
  return { onIncome: money2(taxR), rebate: money2(rebateR), surcharge: money2(surchargeR), cess: money2(cess), total: money2(beforeCess.plus(cess)) };
}

/** What an employee declared for the year (see EmployeeTaxYear). */
export type Declaration = {
  regime: Regime;
  rentPaid: DecimalLike; metro: boolean; homeLoanInterest: DecimalLike;
  investments: DecimalLike; npsOwn: DecimalLike; health: DecimalLike; otherDeductions: DecimalLike;
  otherIncome: DecimalLike; previousSalary: DecimalLike; previousTds: DecimalLike;
};
export const NO_DECLARATION: Declaration = { regime: "NEW", rentPaid: 0, metro: false, homeLoanInterest: 0, investments: 0, npsOwn: 0, health: 0, otherDeductions: 0, otherIncome: 0, previousSalary: 0, previousTds: 0 };

/**
 * The year's pay from this employer: gross, the HRA in it, basic and DA (the "salary" HRA is measured against), employee PF and
 * professional tax; and `exempt`, the part of gross free of tax in either regime (gratuity, leave encashment on retirement).
 */
export type YearPay = { gross: DecimalLike; exempt?: DecimalLike; hra: DecimalLike; wages: DecimalLike; pf: DecimalLike; pt: DecimalLike };

/** HRA exempt under the old regime: the least of HRA received, rent less 10% of salary, and 50% (metro) or 40% of salary. */
export function hraExemption(hra: DecimalLike, wages: DecimalLike, rentPaid: DecimalLike, metro: boolean) {
  const salary = pos(wages);
  return pos(min(pos(hra), pos(dec(rentPaid).minus(salary.times(10).div(100))), salary.times(metro ? 50 : 40).div(100)));
}

export type SalaryWorking = {
  regime: Regime;
  /** Rows of Form 16 Part B. */
  salary: string; previousSalary: string; grossSalary: string;
  hraExempt: string; otherExempt: string; netSalary: string;
  standardDeduction: string; professionalTax: string; incomeFromSalary: string;
  houseProperty: string; otherIncome: string; grossTotalIncome: string;
  investments: string; npsOwn: string; health: string; otherDeductions: string; deductions: string;
  totalIncome: string;
  tax: TaxBreakdown;
  previousTds: string;
};

/** The year's tax working on salary, as Form 16 Part B sets it out. */
export function salaryWorking(pay: YearPay, d: Declaration, age = 30): SalaryWorking {
  const old = d.regime === "OLD";
  const r = REGIMES[d.regime];
  const salary = pos(pay.gross);
  const previous = pos(d.previousSalary);
  const gross = salary.plus(previous);
  const hraExempt = old ? hraExemption(pay.hra, pay.wages, d.rentPaid, d.metro) : dec(0);
  const otherExempt = min(pos(pay.exempt ?? 0), salary);
  const net = gross.minus(hraExempt).minus(otherExempt);
  const standard = min(r.standardDeduction, net);
  const pt = old ? min(pos(pay.pt), "2500", net.minus(standard)) : dec(0);
  const fromSalary = net.minus(standard).minus(pt);
  const houseProperty = old ? min(pos(d.homeLoanInterest), LIMITS.homeLoanInterest).neg() : dec(0);
  const other = pos(d.otherIncome);
  const grossTotal = pos(fromSalary.plus(houseProperty).plus(other));
  // Deductions can't take income below nil: each line gets what is left of the gross total income.
  let room = grossTotal;
  const take = (v: Decimal) => {
    const t = Decimal.min(v, room);
    room = room.minus(t);
    return t;
  };
  const investments = take(old ? min(pos(d.investments).plus(pos(pay.pf)), LIMITS.investments) : dec(0));
  const nps = take(old ? min(pos(d.npsOwn), LIMITS.npsOwn) : dec(0));
  const health = take(old ? min(pos(d.health), LIMITS.health) : dec(0));
  const others = take(old ? pos(d.otherDeductions) : dec(0));
  const deductions = investments.plus(nps).plus(health).plus(others);
  // Total income is rounded to the nearest ten rupees.
  const total = grossTotal.minus(deductions).div(10).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(10);
  return {
    regime: d.regime,
    salary: money2(salary), previousSalary: money2(previous), grossSalary: money2(gross),
    hraExempt: money2(hraExempt), otherExempt: money2(otherExempt), netSalary: money2(net),
    standardDeduction: money2(standard), professionalTax: money2(pt), incomeFromSalary: money2(fromSalary),
    houseProperty: money2(houseProperty), otherIncome: money2(other), grossTotalIncome: money2(grossTotal),
    investments: money2(investments), npsOwn: money2(nps), health: money2(health), otherDeductions: money2(others), deductions: money2(deductions),
    totalIncome: money2(total),
    tax: incomeTax(total, d.regime, age),
    previousTds: money2(pos(d.previousTds)),
  };
}

/** Age on the last day of the tax year (31 March), from the date of birth. */
export function ageAtYearEnd(dateOfBirth: string | null, taxYear: number) {
  if (!dateOfBirth) return 30;
  const [y, m, day] = dateOfBirth.split("-").map(Number);
  const end = { y: taxYear + 1, m: 3, d: 31 };
  return end.y - y - (m > end.m || (m === end.m && day > end.d) ? 1 : 0);
}

/** Which regime costs less on the same pay and declaration. */
export function cheaperRegime(pay: YearPay, d: Declaration, age = 30): { regime: Regime; saving: string } {
  const n = dec(salaryWorking(pay, { ...d, regime: "NEW" }, age).tax.total);
  const o = dec(salaryWorking(pay, { ...d, regime: "OLD" }, age).tax.total);
  return o.lt(n) ? { regime: "OLD", saving: money2(n.minus(o)) } : { regime: "NEW", saving: money2(o.minus(n)) };
}

/** Where up to 50% of basic and DA can be exempt as HRA (40% elsewhere); Bengaluru, Hyderabad, Pune and Ahmedabad joined from tax year 2026-27. */
export const METRO_CITIES = "Delhi, Mumbai, Kolkata, Chennai, Bengaluru, Hyderabad, Pune or Ahmedabad";
