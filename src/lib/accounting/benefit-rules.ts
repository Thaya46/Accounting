/**
 * Yearly bonus, gratuity and leave encashment, free of the database.
 *
 * Bonus: Code on Wages, 2019, chapter IV. Employees whose wages are up to the notified limit (₹21,000 a month) and
 * who worked at least 30 days in the accounting year get between 8.33% and 20% of their wages, counting at most
 * ₹7,000 a month or the minimum wage where that is higher (S.O. 4710(E), 25 August 2026).
 *
 * Gratuity: Code on Social Security, 2020, sections 53 to 56, and rule 33 of the Social Security (Central) Rules, 2026.
 * 15 days' wages (of 26) for each year of service, more than six months counting as a year, after five years
 * (one on a fixed-term contract; none on death or disablement), up to ₹20 lakh.
 *
 * Limits come from the payroll settings, because they change by notification.
 */
import { dec, Decimal, money2, type DecimalLike } from "@/lib/money";
import { addDays } from "@/lib/dates";

const rupee = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

// ───────────────────────── Wages ─────────────────────────

/** Wages under the labour codes: basic and DA, and at least half of the whole pay when that rule is on. */
export const wagesOf = (basicAndDa: DecimalLike, gross: DecimalLike, atLeastHalf: boolean) => (atLeastHalf ? Decimal.max(dec(basicAndDa), rupee(dec(gross).div(2))) : dec(basicAndDa));

// ───────────────────────── Bonus ─────────────────────────

export const BONUS_MIN_RATE = "8.33";
export const BONUS_MAX_RATE = "20";
export const BONUS_MIN_AMOUNT = "100";
export const BONUS_MIN_DAYS = 30;

/**
 * The wages for a full month behind a month's part-paid figures. Each amount was rounded to the rupee for the days
 * paid, so working back can miss by a rupee or two; the nearest round figure within that is taken.
 */
export function fullMonthWages(paid: DecimalLike, paidDays: DecimalLike, days: number, parts: number): Decimal {
  const p = dec(paidDays);
  if (!p.gt(0)) return dec(0);
  if (p.gte(days)) return dec(paid);
  const full = dec(paid).times(days).div(p);
  const slack = dec(days).div(p).times(0.5 * Math.max(1, parts));
  const round = full.div(50).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(50);
  return full.minus(round).abs().lte(slack) ? round : rupee(full);
}

export type BonusMonth = { /** Wages for a full month at that month's salary. */ wages: DecimalLike; days: number; paidDays: DecimalLike };
export type BonusRules = { eligibility: DecimalLike; ceiling: DecimalLike; minimumWage: DecimalLike | null };

/** The wages the bonus is worked out on: each month within the limit, at most the ceiling, for the days paid. */
export function bonusWages(months: BonusMonth[], r: BonusRules) {
  const cap = Decimal.max(dec(r.ceiling), dec(r.minimumWage ?? 0));
  let earned = dec(0);
  let counted = dec(0);
  let within = 0;
  for (const m of months) {
    if (m.days <= 0) continue;
    const share = dec(m.paidDays).div(m.days);
    earned = earned.plus(dec(m.wages).times(share));
    if (dec(m.wages).gt(dec(r.eligibility))) continue;
    within++;
    counted = counted.plus(Decimal.min(dec(m.wages), cap).times(share));
  }
  return { earned: money2(earned), wages: money2(rupee(counted)), monthsWithin: within };
}

/** The year's bonus: the rate on the wages, to the rupee, and at least ₹100. */
export function bonusAmount(wages: DecimalLike, rate: DecimalLike): string {
  const w = dec(wages);
  if (!w.gt(0)) return "0.00";
  return money2(Decimal.max(rupee(w.times(dec(rate)).div(100)), BONUS_MIN_AMOUNT));
}

/** The bonus is due within eight months of the accounting year's end (section 39). */
export function bonusDueBy(yearEnd: string) {
  const [y, m] = addDays(yearEnd, 1).split("-").map(Number);
  const due = new Date(Date.UTC(y, m - 1 + 8, 1));
  return addDays(due.toISOString().slice(0, 10), -1);
}

// ───────────────────────── Gratuity ─────────────────────────

export type ExitReason = "RESIGNED" | "RETIRED" | "TERMINATED" | "DISMISSED" | "CONTRACT" | "DEATH" | "DISABLED";
export const EXIT_REASONS: { key: ExitReason; label: string }[] = [
  { key: "RESIGNED", label: "Resigned" },
  { key: "RETIRED", label: "Retired" },
  { key: "TERMINATED", label: "Terminated or laid off" },
  { key: "CONTRACT", label: "Fixed-term contract ended" },
  { key: "DISMISSED", label: "Dismissed for misconduct" },
  { key: "DEATH", label: "Died in service" },
  { key: "DISABLED", label: "Disabled by accident or illness" },
];

/** Completed years, months and days from joining to the last day worked, both included. */
export function serviceLength(joinDate: string, lastDay: string) {
  const end = addDays(lastDay, 1);
  if (end <= joinDate) return { years: 0, months: 0, days: 0 };
  const [y1, m1, d1] = joinDate.split("-").map(Number);
  const [y2, m2, d2] = end.split("-").map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1);
  // Joined on the 31st: a month is complete on the last day of a shorter month.
  const lastOf = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const anniversary = (n: number) => {
    const t = y1 * 12 + (m1 - 1) + n;
    const y = Math.floor(t / 12);
    const m = (t % 12) + 1;
    return `${y}-${String(m).padStart(2, "0")}-${String(Math.min(d1, lastOf(y, m))).padStart(2, "0")}`;
  };
  if (d2 < Math.min(d1, lastOf(y2, m2))) months--;
  const days = Math.round((Date.parse(end) - Date.parse(anniversary(months))) / 86_400_000);
  return { years: Math.floor(months / 12), months: months % 12, days };
}
export const serviceLabel = (s: { years: number; months: number; days: number }) =>
  [s.years ? `${s.years} ${s.years === 1 ? "year" : "years"}` : "", s.months ? `${s.months} ${s.months === 1 ? "month" : "months"}` : "", !s.years && s.days ? `${s.days} ${s.days === 1 ? "day" : "days"}` : ""].filter(Boolean).join(" ") || "0 days";

/** Years counted for gratuity: more than six months beyond the last full year counts as one more. */
export function gratuityYears(s: { years: number; months: number; days: number }) {
  return s.years + (s.months > 6 || (s.months === 6 && s.days > 0) ? 1 : 0);
}

export type GratuityInput = { joinDate: string; lastDay: string; wages: DecimalLike; fixedTerm: boolean; covered: boolean; reason?: ExitReason | null; ceiling: DecimalLike };
export type GratuityResult = {
  service: { years: number; months: number; days: number };
  years: number;
  /** 15/26 of the monthly wages for each year, before the ceiling. */
  worked: string;
  amount: string;
  capped: boolean;
  /** Enough service (or the reason for leaving) for the law to require it. */
  due: boolean;
  why: string;
};

export function gratuityFor(i: GratuityInput): GratuityResult {
  const service = serviceLength(i.joinDate, i.lastDay);
  const noMinimum = i.reason === "DEATH" || i.reason === "DISABLED";
  const needed = noMinimum ? 0 : i.fixedTerm ? 1 : 5;
  const years = gratuityYears(service);
  const worked = rupee(dec(i.wages).times(15).div(26).times(years));
  const amount = Decimal.min(worked, dec(i.ceiling));
  const enough = service.years >= needed;
  const due = i.covered && enough && years > 0;
  const why = !i.covered
    ? "Gratuity is switched off for this employee."
    : noMinimum
      ? "Due whatever the length of service."
      : enough
        ? i.fixedTerm ? "Due after one year on a fixed-term contract." : "Due after five years of service."
        : i.fixedTerm ? "Not due yet: a fixed-term contract needs one year." : "Not due yet: it needs five years of service.";
  return { service, years, worked: money2(worked), amount: money2(amount), capped: worked.gt(dec(i.ceiling)), due, why };
}

/** Gratuity must be paid within 30 days of becoming payable (section 56). */
export const gratuityDueBy = (lastDay: string) => addDays(lastDay, 30);

// ───────────────────────── Leave encashment ─────────────────────────

/** Leave paid out: the days at the monthly wages divided by the working days of a month. */
export const encashment = (days: DecimalLike, wages: DecimalLike, divisor: number) => money2(rupee(dec(wages).div(divisor).times(dec(days))));

/** The most leave encashment that is free of tax over a lifetime, for employees outside the government. */
export const LEAVE_EXEMPT_LIMIT = "2500000";
/**
 * Leave encashment on retirement that is free of tax: the least of what is paid, ₹25 lakh, ten months' basic and DA, and
 * the pay for the unused leave at no more than 30 days for each completed year. While in service it is all taxable.
 */
export function leaveExemption(i: { amount: DecimalLike; basic: DecimalLike; days: DecimalLike; completedYears: number }) {
  const basic = dec(i.basic);
  return money2(Decimal.max(0, Decimal.min(dec(i.amount), dec(LEAVE_EXEMPT_LIMIT), basic.times(10), rupee(basic.div(30).times(Decimal.min(dec(i.days), 30 * i.completedYears))))));
}
