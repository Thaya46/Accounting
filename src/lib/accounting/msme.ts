/**
 * Paying micro and small suppliers on time (MSMED Act 2006, sections 15 and 16).
 *
 * - Due date: the day agreed in writing, never more than 45 days after acceptance; with no written agreement, 15 days.
 * - Paid late: compound interest with monthly rests at three times the RBI bank rate, from the day after the due date.
 *   That interest isn't deductible for income tax (s.23 of the MSMED Act).
 * - Income tax, s.43B(h) of the 1961 Act, now s.37(2)(g) of the Income-tax Act 2025: an amount owed to a micro or
 *   small enterprise is deducted in the year it is paid, unless paid within the time in s.15.
 * - MSME Form 1: companies report, half-yearly, what they owe micro and small suppliers for more than 45 days.
 *
 * Chapter V covers micro and small enterprises in manufacturing or services. Medium enterprises, and traders
 * (whose Udyam registration counts only for priority-sector lending), are shown for reference without interest.
 */
import { prisma } from "@/lib/db";
import { isoDate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import { addDays, daysBetween } from "./gst-setoff";

export const MSME_MAX_DAYS = 45;
export const MSME_DEFAULT_DAYS = 15;
/** RBI bank rate, % a year. Editable on the report; this is the rate from 4 December 2026. */
export const RBI_BANK_RATE = "6.25";
export const MSME_TYPE_LABEL: Record<string, string> = { MICRO: "Micro", SMALL: "Small", MEDIUM: "Medium" };
export const MSME_ACTIVITY_LABEL: Record<string, string> = { MANUFACTURING: "Manufacturing", SERVICES: "Services", TRADING: "Trading" };

/** Sections 15 and 16 (and 43B(h)) apply to micro and small enterprises that make goods or render services. */
export const msmeCovered = (type: string | null, activity: string | null) => (type === "MICRO" || type === "SMALL") && activity !== "TRADING";

/** The day payment falls due: the agreed days (at most 45), or 15 days with no written agreement. */
export function msmeDueDate(acceptedOn: string, agreedDays: number | null | undefined): string {
  const days = agreedDays && agreedDays > 0 ? Math.min(agreedDays, MSME_MAX_DAYS) : MSME_DEFAULT_DAYS;
  return addDays(acceptedOn, days);
}

/** Adds calendar months, keeping the day where the month allows (31 Jan + 1 month = 28 or 29 Feb). */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12), month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/**
 * Section 16 interest on `amount` due on `due` and paid on `paidOn`: compounded at each completed month at a
 * twelfth of three times the bank rate, then simple interest for the days left. Whole rupees.
 */
export function msmeInterest(amount: Decimal | string, due: string, paidOn: string, bankRate: Decimal | string): Decimal {
  const principal = dec(amount);
  if (paidOn <= due || !principal.gt(0)) return dec(0);
  const annual = dec(bankRate).times(3).div(100);
  let months = 0;
  while (addMonths(due, months + 1) <= paidOn) months++;
  const cursor = addMonths(due, months);
  const grown = principal.times(annual.div(12).plus(1).pow(months));
  const total = grown.times(annual.times(daysBetween(cursor, paidOn)).div(365).plus(1));
  return total.minus(principal).toDecimalPlaces(0);
}

/** "2026-H1" = April to September 2026 (Form 1 due 31 October); "2026-H2" = October 2026 to March 2027 (due 30 April). */
export const HALF_RE = /^(\d{4})-H([12])$/;
export function halfYear(half: string) {
  const m = HALF_RE.exec(half);
  if (!m) throw new Error("Bad half-year");
  const y = Number(m[1]);
  return m[2] === "1"
    ? { from: `${y}-04-01`, last: `${y}-09-30`, due: `${y}-10-31`, label: `April to September ${y}` }
    : { from: `${y}-10-01`, last: `${y + 1}-03-31`, due: `${y + 1}-04-30`, label: `October ${y} to March ${y + 1}` };
}
/** The half-year a day falls in. */
export function halfOf(iso: string): string {
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  return m >= 4 && m <= 9 ? `${y}-H1` : m >= 10 ? `${y}-H2` : `${y - 1}-H2`;
}

export type MsmePayment = { date: string; amount: string; kind: "PAYMENT" | "NOTE"; daysLate: number; interest: string };
export type MsmeBill = {
  /** Null for an opening bill. */
  transactionId: string | null; supplierId: string; supplier: string; type: string; activity: string | null; udyam: string | null; covered: boolean; agreedDays: number | null;
  number: string; date: string; due: string; amount: string; claimedTax: string;
  paid: string; paidLate: string; unpaid: string; overdueDays: number; interest: string; payments: MsmePayment[];
};

type BillRow = {
  /** Null for a bill that makes up the supplier's opening balance: its GST isn't known. */
  id: string | null; accountId: string; refNo: string; amount: string; date: Date; number: string | null; claimedTax: string;
  supplier: string; type: string; activity: string | null; udyam: string | null; days: number | null;
};
type PayRow = { accountId: string; refNo: string; amount: string; date: Date; kind: string };

/**
 * Bills of MSME suppliers dated up to `asOf`, with what was paid against each (by `asOf`), how late, the interest
 * under section 16 to `asOf`, and what is still owed. A debit note against a bill reduces what is owed, without interest.
 */
export async function msmeBills(workspaceId: string, asOf: string, bankRate: Decimal | string = RBI_BANK_RATE, opts: { from?: string } = {}): Promise<MsmeBill[]> {
  const to = new Date(asOf + "T00:00:00Z");
  const from = opts.from ? new Date(opts.from + "T00:00:00Z") : new Date("1900-01-01T00:00:00Z");
  const bills = await prisma.$queryRaw<BillRow[]>`
    SELECT t.id, b."accountId", b."refNo", b.amount::text AS amount, coalesce(t."invoiceDate", t.date, b."billDate") AS date, coalesce(t."invoiceNumber", t.reference, b."refNo") AS number,
      CASE WHEN t."itcUse" IN ('BLOCKED','EXEMPT','PERSONAL') OR t."reverseCharge" THEN 0 ELSE coalesce(t."igstAmount",0)+coalesce(t."cgstAmount",0)+coalesce(t."sgstAmount",0) END::text AS "claimedTax",
      a.name AS supplier, a."msmeType" AS type, a."msmeActivity" AS activity, a."udyamNumber" AS udyam, a."msmeAgreedDays" AS days
    FROM bill_allocations b LEFT JOIN transactions t ON t.id = b."transactionId" JOIN accounts a ON a.id = b."accountId"
    WHERE b."workspaceId" = ${workspaceId} AND b.type = 'NEW_REF' AND a."msmeType" IS NOT NULL AND a.type = 'LIABILITY'
      AND (b."transactionId" IS NULL OR t.status = 'POSTED' OR (t.status = 'REVERSED' AND EXISTS (SELECT 1 FROM journal_entries r WHERE r.id = t."reversalEntryId" AND r.date > ${to})))
      AND coalesce(t."invoiceDate", t.date, b."billDate") <= ${to} AND coalesce(t."invoiceDate", t.date, b."billDate") >= ${from}
    ORDER BY coalesce(t."invoiceDate", t.date, b."billDate"), t.number`;
  if (!bills.length) return [];
  const accounts = [...new Set(bills.map((b) => b.accountId))];
  const pays = await prisma.$queryRaw<PayRow[]>`
    SELECT b."accountId", b."refNo", b.amount::text AS amount, t.date, t."voucherType"::text AS kind
    FROM bill_allocations b JOIN transactions t ON t.id = b."transactionId"
    WHERE b."workspaceId" = ${workspaceId} AND b.type = 'AGST_REF' AND b."accountId" = ANY(${accounts}) AND t.date <= ${to}
      AND (t.status = 'POSTED' OR (t.status = 'REVERSED' AND EXISTS (SELECT 1 FROM journal_entries r WHERE r.id = t."reversalEntryId" AND r.date > ${to})))
    ORDER BY t.date, t.number`;
  // Bills sharing a number are paid off oldest first, so each payment is used up once.
  const left = new Map(pays.map((p) => [p, dec(p.amount)]));
  return bills.map((b) => {
    const date = isoDate(b.date);
    const covered = msmeCovered(b.type, b.activity);
    const due = msmeDueDate(date, b.days);
    let owed = dec(b.amount);
    let paid = dec(0), paidLate = dec(0), interest = dec(0);
    const payments: MsmePayment[] = [];
    for (const p of pays.filter((x) => x.accountId === b.accountId && x.refNo === b.refNo)) {
      const amount = Decimal.min(left.get(p)!, owed);
      if (!amount.gt(0)) continue;
      left.set(p, left.get(p)!.minus(amount));
      const on = isoDate(p.date);
      const note = p.kind === "DEBIT_NOTE";
      const late = note ? 0 : Math.max(0, daysBetween(due, on));
      const due16 = covered && late > 0 ? msmeInterest(amount, due, on, bankRate) : dec(0);
      owed = owed.minus(amount);
      if (!note) paid = paid.plus(amount);
      if (late > 0) paidLate = paidLate.plus(amount);
      interest = interest.plus(due16);
      payments.push({ date: on, amount: money2(amount), kind: note ? "NOTE" : "PAYMENT", daysLate: late, interest: money2(due16) });
    }
    const overdueDays = owed.gt(0) ? Math.max(0, daysBetween(due, asOf)) : 0;
    if (covered && overdueDays > 0) interest = interest.plus(msmeInterest(owed, due, asOf, bankRate));
    return {
      transactionId: b.id, supplierId: b.accountId, supplier: b.supplier, type: b.type, activity: b.activity, udyam: b.udyam, covered, agreedDays: b.days,
      number: b.number ?? b.refNo, date, due, amount: money2(b.amount), claimedTax: money2(b.claimedTax),
      paid: money2(paid), paidLate: money2(paidLate), unpaid: money2(owed), overdueDays, interest: money2(interest), payments,
    };
  });
}

export type MsmeYearRow = MsmeBill & { unpaidAtYearEnd: string; paidInTime: string; disallowed: string; pending: string };

/**
 * Section 43B(h) for the tax year starting 1 April `fy`: of each bill dated in the year (covered suppliers only), what
 * was still owed on 31 March and not paid within its due date is not deductible this year. The expense part only:
 * GST taken as input credit is not an expense. Bills not yet due (today) and unpaid are shown as pending.
 */
export async function msmeYearEnd(workspaceId: string, fy: number, today: string) {
  const yearEnd = `${fy + 1}-03-31`;
  const asOf = today > yearEnd ? today : yearEnd;
  const all = (await msmeBills(workspaceId, asOf, RBI_BANK_RATE, { from: `${fy}-04-01` })).filter((b) => b.covered && b.date <= yearEnd);
  const rows: MsmeYearRow[] = [];
  for (const b of all) {
    const atYearEnd = dec(b.amount).minus(b.payments.filter((p) => p.date <= yearEnd).reduce((s, p) => s.plus(p.amount), dec(0)));
    if (!atYearEnd.gt(0)) continue;
    // Paid (or settled by a note) after the year end but within the due date: deductible this year after all.
    const inTime = Decimal.min(atYearEnd, b.payments.filter((p) => p.date > yearEnd && p.date <= b.due).reduce((s, p) => s.plus(p.amount), dec(0)));
    const left = atYearEnd.minus(inTime);
    const share = dec(b.amount).gt(0) ? dec(b.amount).minus(b.claimedTax).div(b.amount) : dec(1);
    const stillTime = b.due >= today && left.gt(0);
    rows.push({ ...b, unpaidAtYearEnd: money2(atYearEnd), paidInTime: money2(inTime), disallowed: stillTime ? "0.00" : money2(left.times(share)), pending: stillTime ? money2(left.times(share)) : "0.00" });
  }
  const sum = (k: "unpaidAtYearEnd" | "paidInTime" | "disallowed" | "pending") => money2(rows.reduce((s, r) => s.plus(r[k]), dec(0)));
  // The year isn't over: what is past due now is disallowed only if still owed on 31 March.
  return { fy, yearEnd, running: today <= yearEnd, rows, totals: { unpaidAtYearEnd: sum("unpaidAtYearEnd"), paidInTime: sum("paidInTime"), disallowed: sum("disallowed"), pending: sum("pending") } };
}

/** MSME Form 1: amounts owed to micro and small suppliers on the last day of the half-year for more than 45 days after acceptance. */
export async function msmeForm1(workspaceId: string, half: string) {
  const h = halfYear(half);
  const bills = await msmeBills(workspaceId, h.last);
  const rows = bills.filter((b) => (b.type === "MICRO" || b.type === "SMALL") && dec(b.unpaid).gt(0) && daysBetween(b.date, h.last) > MSME_MAX_DAYS);
  return { half, ...h, rows, total: money2(rows.reduce((s, r) => s.plus(r.unpaid), dec(0))) };
}

const cell = (v: string | number | null) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
export function msmeForm1Csv(f: Awaited<ReturnType<typeof msmeForm1>>) {
  const lines: (string | number | null)[][] = [
    ["MSME Form 1", f.label, `Due ${f.due}`],
    [],
    ["Supplier", "Udyam registration number", "Type", "Bill number", "Date of acceptance", "Amount due", "Due from (date)", "Days outstanding", "Reason for delay"],
    ...f.rows.map((r) => [r.supplier, r.udyam, MSME_TYPE_LABEL[r.type] ?? r.type, r.number, r.date, r.unpaid, addDays(r.due, 1), daysBetween(r.date, f.last), ""]),
    [],
    ["Total", "", "", "", "", f.total],
  ];
  return lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}
