/**
 * Paying GST: periods and due dates, the set-off of output tax against input
 * credit (sections 49, 49A, 49B and rule 88A), interest and late fees, and the
 * arithmetic of credit reversals under rules 42 and 37. Pure functions: the
 * queries and postings live in gst-payments.ts.
 */
import { dec, money2, type Decimal } from "@/lib/money";

export const HEADS = ["igst", "cgst", "sgst", "cess"] as const;
export type Head = (typeof HEADS)[number];
export type Heads<T = Decimal> = Record<Head, T>;
export const HEAD_LABEL: Record<Head, string> = { igst: "IGST", cgst: "CGST", sgst: "SGST/UTGST", cess: "Cess" };
export const MINORS = ["tax", "interest", "penalty", "fee", "other"] as const;
export type Minor = (typeof MINORS)[number];
export const MINOR_LABEL: Record<Minor, string> = { tax: "Tax", interest: "Interest", penalty: "Penalty", fee: "Fee", other: "Others" };

export const zeroHeads = (): Heads => ({ igst: dec(0), cgst: dec(0), sgst: dec(0), cess: dec(0) });
export const headsOf = (v: Partial<Record<Head, string | number | Decimal | null | undefined>> | null | undefined): Heads => ({
  igst: dec(v?.igst ?? 0), cgst: dec(v?.cgst ?? 0), sgst: dec(v?.sgst ?? 0), cess: dec(v?.cess ?? 0),
});
export const addHeads = (...all: Heads[]): Heads => all.reduce((s, h) => ({ igst: s.igst.plus(h.igst), cgst: s.cgst.plus(h.cgst), sgst: s.sgst.plus(h.sgst), cess: s.cess.plus(h.cess) }), zeroHeads());
export const subHeads = (a: Heads, b: Heads): Heads => ({ igst: a.igst.minus(b.igst), cgst: a.cgst.minus(b.cgst), sgst: a.sgst.minus(b.sgst), cess: a.cess.minus(b.cess) });
export const scaleHeads = (a: Heads, f: Decimal): Heads => ({ igst: round2(a.igst.times(f)), cgst: round2(a.cgst.times(f)), sgst: round2(a.sgst.times(f)), cess: round2(a.cess.times(f)) });
export const sumHeads = (h: Heads) => h.igst.plus(h.cgst).plus(h.sgst).plus(h.cess);
export const textHeads = (h: Heads): Heads<string> => ({ igst: money2(h.igst), cgst: money2(h.cgst), sgst: money2(h.sgst), cess: money2(h.cess) });
const round2 = (d: Decimal) => dec(money2(d));

// ───────────────────────────── What a bill's GST can be claimed as ─────────────────────────────

export const ITC_USES = ["ELIGIBLE", "COMMON", "BLOCKED", "EXEMPT", "PERSONAL"] as const;
export type ItcUse = (typeof ITC_USES)[number];
export const isItcUse = (v: unknown): v is ItcUse => typeof v === "string" && (ITC_USES as readonly string[]).includes(v);
/** GST on these isn't credit: it is part of what the purchase cost (sections 16 and 17). */
export const ITC_INTO_COST: ReadonlySet<string> = new Set(["BLOCKED", "EXEMPT", "PERSONAL"]);
export const ITC_LABEL: Record<ItcUse, string> = {
  ELIGIBLE: "Claim the credit",
  COMMON: "Common: used for taxable and exempt sales",
  BLOCKED: "Blocked credit, section 17(5)",
  EXEMPT: "Used only for exempt sales",
  PERSONAL: "Personal or non-business use",
};
export const ITC_HINT: Record<ItcUse, string> = {
  ELIGIBLE: "The GST goes to your input credit.",
  COMMON: "The GST goes to input credit; the exempt share is taken back each month under rule 42.",
  BLOCKED: "No credit (e.g. cars, food, club fees, works contracts for buildings): the GST is part of the cost.",
  EXEMPT: "No credit (section 17(2)): the GST is part of the cost.",
  PERSONAL: "No credit (section 17(1)): the GST is part of the cost.",
};
const max0 = (d: Decimal) => (d.lt(0) ? dec(0) : d);
const min = (a: Decimal, b: Decimal) => (a.lt(b) ? a : b);

// ───────────────────────────── Periods and due dates ─────────────────────────────

/** "2026-11" (a month) or "2026-Q3" (a quarter of the financial year starting April: Q3 is October to December 2026). */
export const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const QUARTER_RE = /^(\d{4})-Q([1-4])$/;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The months a return period covers, as "YYYY-MM". A quarter's year is the year its first month falls in. */
export function periodMonths(period: string): string[] {
  const m = MONTH_RE.exec(period);
  if (m) return [period];
  const q = QUARTER_RE.exec(period);
  if (!q) throw new Error("Choose a month or a quarter.");
  const year = Number(q[1]);
  const first = 4 + (Number(q[2]) - 1) * 3; // Q1 starts in April
  return [0, 1, 2].map((i) => {
    const n = first + i;
    const y = n > 12 ? year + 1 : year;
    return `${y}-${String(((n - 1) % 12) + 1).padStart(2, "0")}`;
  });
}

/** The quarter a month falls in, e.g. "2027-01" → "2026-Q4". */
export function quarterOfMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const q = m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4;
  return `${m >= 4 ? y : y - 1}-Q${q}`;
}

export function periodLabel(period: string): string {
  const months = periodMonths(period);
  const label = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
  return months.length === 1 ? label(months[0]) : `${label(months[0]).split(" ")[0]}–${label(months[2])}`;
}

/** First day of the period and the day after its last, as ISO dates. */
export function periodBounds(period: string): { from: string; to: string; last: string } {
  const months = periodMonths(period);
  const from = months[0] + "-01";
  const [y, m] = months[months.length - 1].split("-").map(Number);
  const to = `${m === 12 ? y + 1 : y}-${String((m % 12) + 1).padStart(2, "0")}-01`;
  return { from, to, last: addDays(to, -1) };
}

/** The period before, of the same length. */
export function previousPeriod(period: string): string {
  const q = QUARTER_RE.exec(period);
  if (q) return Number(q[2]) === 1 ? `${Number(q[1]) - 1}-Q4` : `${q[1]}-Q${Number(q[2]) - 1}`;
  const [y, m] = period.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/**
 * States and union territories whose quarterly (QRMP) GSTR-3B is due on the 22nd; the rest file by the 24th.
 * Notification 76/2020 (as amended): Chhattisgarh, Madhya Pradesh, Gujarat, Maharashtra, Karnataka, Goa, Kerala,
 * Tamil Nadu, Telangana and Andhra Pradesh, and Daman and Diu, Dadra and Nagar Haveli, Puducherry, Andaman and
 * Nicobar Islands and Lakshadweep.
 */
export const QRMP_22ND_STATES = new Set(["22", "23", "24", "25", "26", "27", "29", "30", "31", "32", "33", "34", "35", "36", "37"]);

/** The day GSTR-3B (and its tax) is due: the 20th after a month; the 22nd or 24th after a quarter, by state. */
export function returnDueDate(period: string, gstin: string): string {
  const { to } = periodBounds(period);
  const day = QUARTER_RE.test(period) ? (QRMP_22ND_STATES.has(gstin.slice(0, 2)) ? 22 : 24) : 20;
  return to.slice(0, 8) + String(day).padStart(2, "0");
}

/** QRMP: tax for the first two months of a quarter is paid with PMT-06 by the 25th of the next month. */
export function pmt06DueDate(month: string): string {
  return periodBounds(month).to.slice(0, 8) + "25";
}

/** Challan numbers: the CPIN the portal gives (14 digits) and the CIN the bank gives once paid (the CPIN and a bank code). */
export const CPIN_RE = /^\d{14}$/;
export const CIN_RE = /^\d{14}[A-Z0-9]{3,4}$/;
/** Bill of entry: a number of up to 7 digits (the portal accepts 4 to 7), and a 6-character port code such as INMAA1. */
export const BOE_NUMBER_RE = /^\d{4,7}$/;
export const PORT_CODE_RE = /^[A-Z]{2}[A-Z0-9]{4}$/;

export function addDays(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);

// ───────────────────────────── Set-off ─────────────────────────────

/** Credit of one head (row) used against tax of each head (columns). */
export type Utilisation = Record<Head, Heads>;
export type SetOff = { used: Utilisation; creditUsed: Heads; cash: Heads; closing: Heads };

/**
 * Pays the period's tax from input credit, then cash, keeping the cash as low as the law allows:
 * - IGST credit goes first to IGST, then to CGST and SGST in any proportion, and must be used up
 *   before CGST or SGST credit is used (sections 49(5)(a), 49A, rule 88A). It goes first where a head's
 *   own credit falls short, so no cash is paid while credit could have covered it.
 * - CGST credit pays CGST, then IGST; SGST credit pays SGST, then IGST, but only once CGST credit is
 *   used up (section 49(5)(b) to (d)). CGST credit never pays SGST, nor SGST credit CGST.
 * - Cess credit pays only cess.
 * - Tax on reverse charge is paid in cash only (section 49(4) with 2(82): credit can't pay it).
 */
export function setOff(liability: Heads, reverseCharge: Heads, credit: Heads): SetOff {
  const due = { ...liability };
  const left = { ...credit };
  const used: Utilisation = { igst: zeroHeads(), cgst: zeroHeads(), sgst: zeroHeads(), cess: zeroHeads() };
  const use = (from: Head, to: Head, amount: Decimal) => {
    const a = max0(min(amount, min(left[from], due[to])));
    if (!a.gt(0)) return;
    left[from] = left[from].minus(a);
    due[to] = due[to].minus(a);
    used[from][to] = used[from][to].plus(a);
  };
  // IGST credit: IGST first, then where CGST or SGST credit can't cover the tax, then the rest of CGST and SGST.
  use("igst", "igst", left.igst);
  use("igst", "cgst", max0(due.cgst.minus(left.cgst)));
  use("igst", "sgst", max0(due.sgst.minus(left.sgst)));
  use("igst", "cgst", left.igst);
  use("igst", "sgst", left.igst);
  // Own-head credit, then IGST from CGST credit, and only then from SGST credit.
  use("cgst", "cgst", left.cgst);
  use("sgst", "sgst", left.sgst);
  use("cgst", "igst", left.cgst);
  use("sgst", "igst", left.sgst);
  use("cess", "cess", left.cess);
  const creditUsed = { igst: sumHeads(used.igst), cgst: sumHeads(used.cgst), sgst: sumHeads(used.sgst), cess: sumHeads(used.cess) };
  return { used, creditUsed, cash: addHeads(due, reverseCharge), closing: left };
}

// ───────────────────────────── Interest and late fees ─────────────────────────────

/** Section 50(1): interest a year on tax paid late, charged on the part paid in cash (the proviso added in 2021). */
export const LATE_PAYMENT_INTEREST = 18;

/** Interest for paying `cash` of one head on `paidOn` when it was due on `due`, in whole rupees (section 170). */
export function lateInterest(cash: Decimal, due: string, paidOn: string, rate = LATE_PAYMENT_INTEREST): Decimal {
  const days = daysBetween(due, paidOn);
  if (days <= 0 || !cash.gt(0)) return dec(0);
  return cash.times(rate).div(100).times(days).div(365).toDecimalPlaces(0);
}

/**
 * GSTR-3B late fee a day, under each of CGST and SGST (section 47, notification 19/2021): ₹25, or ₹10 when no
 * CGST is payable for the period, capped by the previous year's aggregate turnover (₹250 when nil; ₹1,000 up to
 * ₹1.5 crore; ₹2,500 up to ₹5 crore; ₹5,000 above). Returns the fee under each act; none is charged on IGST.
 */
export function lateFee(dueOn: string, filedOn: string, nilReturn: boolean, turnover: Decimal | null): Decimal {
  const days = daysBetween(dueOn, filedOn);
  if (days <= 0) return dec(0);
  const perDay = nilReturn ? 10 : 25;
  const cap = nilReturn ? 250 : turnover === null || turnover.gt(50000000) ? 5000 : turnover.gt(15000000) ? 2500 : 1000;
  return dec(Math.min(days * perDay, cap));
}

// ───────────────────────────── Credit reversals ─────────────────────────────

/**
 * Rule 42: the exempt share of common credit. C2 is credit on inputs and services used for both taxable and
 * exempt supplies; D1 = (E ÷ F) × C2 is reversed, where E is the exempt turnover and F the total turnover in the
 * State for the period. When part of the common credit is also used for non-business purposes, D2 = 5% of C2 is
 * reversed too.
 */
export function rule42(common: Heads, exemptTurnover: Decimal, totalTurnover: Decimal, nonBusiness = false) {
  const share = totalTurnover.gt(0) ? max0(exemptTurnover).div(totalTurnover) : dec(0);
  const ratio = share.gt(1) ? dec(1) : share;
  const d1 = scaleHeads(common, ratio);
  const d2 = nonBusiness ? scaleHeads(common, dec("0.05")) : zeroHeads();
  return { ratio, d1, d2, reverse: addHeads(d1, d2) };
}

/**
 * Rule 37: credit on a bill not paid (value and tax) within 180 days of its date is reversed, in proportion to what is
 * unpaid, in the return for the tax period right after those 180 days: the one the 181st day falls in. Reverse-charge
 * bills are left out. The credit comes back, with no time limit, once the supplier is paid.
 */
export const RULE37_DAYS = 180;
/** The first day a bill dated `invoiceDate` is late under rule 37. */
export const rule37Day = (invoiceDate: string) => addDays(invoiceDate, RULE37_DAYS + 1);
export function rule37Share(itc: Heads, unpaid: Decimal, total: Decimal): Heads {
  if (!total.gt(0) || !unpaid.gt(0)) return zeroHeads();
  return scaleHeads(itc, unpaid.gte(total) ? dec(1) : unpaid.div(total));
}

/** Credit reversed under rule 37 that comes back once the supplier is paid: the share of the then-unpaid amount paid since, less what came back already. */
export function rule37Back(reversed: Heads, unpaidThen: Decimal, unpaidNow: Decimal, alreadyBack: Heads): Heads {
  if (!unpaidThen.gt(0)) return zeroHeads();
  const paid = max0(unpaidThen.minus(max0(unpaidNow)));
  const share = paid.gte(unpaidThen) ? dec(1) : paid.div(unpaidThen);
  const due = subHeads(scaleHeads(reversed, share), alreadyBack);
  return { igst: max0(due.igst), cgst: max0(due.cgst), sgst: max0(due.sgst), cess: max0(due.cess) };
}

// ───────────────────────────── Imports ─────────────────────────────

/** Social Welfare Surcharge: 10% of the basic customs duty, unless the tariff line is exempt. */
export const SWS_RATE = 10;

/**
 * IGST on imported goods (section 3(7) of the Customs Tariff Act) is charged on the assessable value plus basic
 * customs duty, the surcharge and any other customs levy (not IGST or cess). Customs rounds each duty to the rupee.
 */
export function importIgst(v: { assessable: Decimal; basicDuty: Decimal; welfareSurcharge: Decimal; otherDuty: Decimal; igstRate: Decimal }) {
  const value = v.assessable.plus(v.basicDuty).plus(v.welfareSurcharge).plus(v.otherDuty);
  return { value, igst: value.times(v.igstRate).div(100).toDecimalPlaces(0) };
}
