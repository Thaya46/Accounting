/**
 * Simple interest on overdue bills: for each day in the period after the due date and any grace
 * days, the yearly rate on what was still unpaid at the end of that day, over 365 days.
 */
import { dec, money2, type Decimal } from "@/lib/money";

export type BillForInterest = {
  refNo: string;
  billDate: string;
  /** Falls back to the bill date. */
  dueDate: string | null;
  amount: string;
  /** Live settlements (receipts, credit notes) with their dates. */
  paid: { date: string; amount: string }[];
};
export type InterestSegment = { from: string; to: string; days: number; balance: string; interest: string };
export type BillInterest = { refNo: string; dueDate: string; interestFrom: string | null; days: number; interest: string; segments: InterestSegment[] };

const DAY = 86_400_000;
const t = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => iso(t(d) + n * DAY);

/** Interest on one bill for the days `from`..`to` (both included). */
export function billInterest(bill: BillForInterest, from: string, to: string, ratePercent: string, graceDays: number): BillInterest {
  const due = bill.dueDate ?? bill.billDate;
  const start = [from, addDays(due, graceDays + 1)].sort()[1];
  const out: BillInterest = { refNo: bill.refNo, dueDate: due, interestFrom: null, days: 0, interest: "0.00", segments: [] };
  if (start > to || dec(ratePercent).lte(0)) return out;
  // The balance changes on each payment day; a payment on a day stops interest for that day.
  const payments = [...bill.paid].sort((a, b) => a.date.localeCompare(b.date));
  const balanceOn = (day: string) => payments.filter((p) => p.date <= day).reduce((b, p) => b.minus(dec(p.amount)), dec(bill.amount));
  const cuts = [...new Set(payments.map((p) => p.date).filter((d) => d > start && d <= to))].sort();
  const bounds = [start, ...cuts];
  let total: Decimal = dec(0);
  bounds.forEach((segStart, i) => {
    const segEnd = i + 1 < bounds.length ? addDays(bounds[i + 1], -1) : to;
    const balance = balanceOn(segStart);
    const days = Math.round((t(segEnd) - t(segStart)) / DAY) + 1;
    if (balance.lte(0) || days <= 0) return;
    const interest = balance.times(dec(ratePercent)).div(100).times(days).div(365);
    total = total.plus(interest);
    out.segments.push({ from: segStart, to: segEnd, days, balance: money2(balance), interest: money2(interest) });
    out.days += days;
  });
  out.interestFrom = out.segments[0]?.from ?? null;
  out.interest = money2(total);
  return out;
}

export function partyInterest(bills: BillForInterest[], from: string, to: string, ratePercent: string, graceDays: number) {
  const rows = bills.map((b) => billInterest(b, from, to, ratePercent, graceDays)).filter((r) => dec(r.interest).gt(0));
  return { bills: rows, total: money2(rows.reduce((s, r) => s.plus(dec(r.interest)), dec(0))) };
}
