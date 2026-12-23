/**
 * Leave arithmetic, free of the database: which days are working days, and what each employee's leave
 * balance is, worked out from the day balances start (`from`) to any day.
 *
 * Earned leave follows section 32 of the Occupational Safety, Health and Working Conditions Code, 2020: a day
 * for every 20 days worked, once 180 days are worked in the year (a quarter of the days left in it for someone
 * who joins during the year), at most 30 days carried into the next year. State rules and your own policy may
 * give more, so every number is a setting on the leave type.
 */
import { addDays } from "@/lib/dates";

export type WorkCalendar = {
  /** Days of the week nobody works, 0 = Sunday. */
  weeklyOffs: number[];
  /** The second and fourth Saturdays are off too. */
  altSaturdays: boolean;
  /** Holidays by date. */
  holidays: Map<string, string>;
};

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** Why nobody works on a day: the weekly off or a holiday. Null: a working day. */
export function offDay(iso: string, c: WorkCalendar): "WEEKLY" | "HOLIDAY" | null {
  if (c.holidays.has(iso)) return "HOLIDAY";
  const d = weekday(iso);
  if (c.weeklyOffs.includes(d)) return "WEEKLY";
  if (c.altSaturdays && d === 6) {
    const nth = Math.ceil(Number(iso.slice(8, 10)) / 7);
    if (nth === 2 || nth === 4) return "WEEKLY";
  }
  return null;
}

/** Every day from one to another, both included. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export const dayCount = (from: string, to: string) => (from > to ? 0 : Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1);

/** Counts working days between any two days quickly, having walked the calendar once. */
export function workingDayCounter(c: WorkCalendar, first: string, last: string) {
  const before = new Map<string, number>();
  let n = 0;
  for (let d = first; d <= last; d = addDays(d, 1)) {
    before.set(d, n);
    if (!offDay(d, c)) n++;
  }
  before.set(addDays(last, 1), n);
  return (from: string, to: string) => {
    const a = from < first ? first : from;
    const b = to > last ? last : to;
    return a > b ? 0 : before.get(addDays(b, 1))! - before.get(a)!;
  };
}

export type Accrual = "WORKED" | "YEARLY" | "MONTHLY" | "NONE";
export type LeaveRule = { id: string; accrual: Accrual; days: number; workedPer: number; minWorked: number; carryLimit: number | null };
export type DayMark = { date: string; leaveTypeId: string | null; leave: number; absent: number; paid: boolean };
export type BalanceEntry = { date: string; kind: "OPENING" | "ADJUST" | "ENCASHED"; days: number };

export type LeaveYear = {
  from: string;
  to: string;
  opening: number;
  credited: number;
  /** Earned but not usable yet: too few days worked in the year so far. */
  pending: number;
  adjusted: number;
  taken: number;
  encashed: number;
  /** Over the carry-forward limit when the year ended. */
  lapsed: number;
  closing: number;
};
export type LeaveBalance = {
  balance: number;
  pending: number;
  /** Over the carry-forward limit: lost at the end of the leave year unless taken or encashed. */
  overLimit: number;
  /** Leave already entered for days after `asOf`. */
  planned: number;
  years: LeaveYear[];
};

const half = (v: number) => Math.floor(v * 2 + 1e-9) / 2;
const nearestHalf = (v: number) => Math.round(v * 2) / 2;
const round1 = (v: number) => Math.round(v * 10) / 10;
const maxDay = (a: string, b: string) => (a > b ? a : b);
const minDay = (a: string, b: string) => (a < b ? a : b);

/** The leave year a day falls in, for years starting on the first of `startMonth`. */
export function leaveYear(iso: string, startMonth: number) {
  const y = Number(iso.slice(0, 4)) - (Number(iso.slice(5, 7)) < startMonth ? 1 : 0);
  const from = `${y}-${String(startMonth).padStart(2, "0")}-01`;
  const next = `${y + 1}-${String(startMonth).padStart(2, "0")}-01`;
  return { from, to: addDays(next, -1) };
}

const monthsOf = (from: string, to: string) => {
  const out: string[] = [];
  for (let k = from.slice(0, 7); k <= to.slice(0, 7); ) {
    out.push(k);
    const [y, m] = k.split("-").map(Number);
    k = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return out;
};
const lastDayOf = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

/**
 * One employee's balance of one leave type at the end of `asOf`.
 *
 * `from` is the day balances start: the opening balance is what the employee had that morning, and nothing
 * before it is counted, except that days before it in the same leave year are taken as worked when checking
 * whether enough days were worked.
 */
export function leaveBalance(input: {
  rule: LeaveRule;
  joinDate: string;
  leaveDate: string | null;
  from: string;
  asOf: string;
  yearStartMonth: number;
  marks: DayMark[];
  entries: BalanceEntry[];
  working: (from: string, to: string) => number;
}): LeaveBalance {
  const { rule, joinDate, leaveDate, asOf, yearStartMonth, working } = input;
  const start = maxDay(input.from, joinDate);
  const end = leaveDate ? minDay(asOf, leaveDate) : asOf;
  const opening = input.entries.filter((e) => e.kind === "OPENING").reduce((s, e) => s + e.days, 0);
  const planned = input.marks.filter((m) => m.leaveTypeId === rule.id && m.date > asOf).reduce((s, m) => s + m.leave, 0);
  if (start > end) {
    // Not joined yet, or left before balances were kept here: only what was entered by hand counts.
    const byHand = input.entries.filter((e) => e.kind !== "OPENING" && e.date <= asOf).reduce((s, e) => s + (e.kind === "ENCASHED" ? -e.days : e.days), 0);
    return { balance: round1(opening + byHand), pending: 0, overLimit: 0, planned, years: [] };
  }

  const sumMarks = (a: string, b: string, f: (m: DayMark) => number) => input.marks.filter((m) => m.date >= a && m.date <= b).reduce((s, m) => s + f(m), 0);
  const years: LeaveYear[] = [];
  let balance = opening;
  // Years stop at the day someone left: nothing is earned or lost after it.
  for (let y = leaveYear(start, yearStartMonth); y.from <= end; y = leaveYear(addDays(y.to, 1), yearStartMonth)) {
    const ended = y.to < end;
    const upTo = ended ? y.to : asOf;
    const a = maxDay(y.from, start);
    const b = minDay(y.to, end);
    let credited = 0;
    let pending = 0;
    if (a <= b) {
      const joinedInYear = joinDate > y.from && joinDate >= input.from;
      if (rule.accrual === "YEARLY") {
        // Balances that start part-way through a year already hold that year's leave.
        if (a === y.from) credited = rule.days;
        else if (joinedInYear) credited = nearestHalf((rule.days * monthsOf(joinDate, y.to).length) / 12);
      } else if (rule.accrual === "MONTHLY") {
        const months = monthsOf(a, b).filter((k) => lastDayOf(k) <= b && (joinDate.slice(0, 7) !== k || Number(joinDate.slice(8)) <= 15));
        credited = half((rule.days * months.length) / 12);
      } else if (rule.accrual === "WORKED") {
        const worked = working(a, b) - sumMarks(a, b, (m) => m.leave + m.absent);
        const earned = Math.max(0, Math.floor(worked / rule.workedPer + 1e-9));
        // Paid leave counts towards the days needed; days without pay don't.
        const from = maxDay(y.from, joinDate);
        const counted = working(from, b) - sumMarks(from, b, (m) => m.absent + (m.paid ? 0 : m.leave));
        const needed = joinDate > y.from ? Math.min(rule.minWorked, Math.ceil(dayCount(joinDate, y.to) / 4)) : rule.minWorked;
        // Someone who has left is due what they earned, however few days they worked.
        const left = leaveDate !== null && leaveDate <= asOf && leaveDate <= y.to;
        if (counted >= needed || left) credited = earned;
        else pending = earned;
      }
    }
    const taken = sumMarks(a, b, (m) => (m.leaveTypeId === rule.id ? m.leave : 0));
    const within = input.entries.filter((e) => e.kind !== "OPENING" && e.date >= y.from && e.date <= upTo);
    const adjusted = within.filter((e) => e.kind === "ADJUST").reduce((s, e) => s + e.days, 0);
    const encashed = within.filter((e) => e.kind === "ENCASHED").reduce((s, e) => s + e.days, 0);
    const yearOpening = balance;
    balance = round1(balance + credited + adjusted - taken - encashed);
    const over = rule.carryLimit === null ? 0 : Math.max(0, round1(balance - rule.carryLimit));
    const lapsed = ended ? over : 0;
    balance = round1(balance - lapsed);
    years.push({ from: a, to: b, opening: yearOpening, credited, pending: ended ? 0 : pending, adjusted, taken: round1(taken), encashed, lapsed, closing: balance });
    if (!ended) return { balance, pending, overLimit: over, planned, years };
  }
  return { balance, pending: 0, overLimit: 0, planned, years };
}

/** What a leave type gives, in words. */
export function describeAccrual(t: { accrual: string; days: number; workedPer: number; minWorked: number; carryLimit: number | null }) {
  const n = (v: number) => `${v} ${v === 1 ? "day" : "days"}`;
  const carry = t.accrual === "NONE" ? "" : t.carryLimit === null ? "; all of it carries forward" : t.carryLimit === 0 ? "; nothing carries forward" : `; up to ${n(t.carryLimit)} carry forward`;
  if (t.accrual === "WORKED") return `1 day for every ${n(t.workedPer)} worked${t.minWorked ? `, after ${n(t.minWorked)} in the year` : ""}${carry}`;
  if (t.accrual === "YEARLY") return `${n(t.days)} at the start of the year${carry}`;
  if (t.accrual === "MONTHLY") return `${n(t.days)} a year, a twelfth each month${carry}`;
  return "No balance is kept";
}
