/**
 * The GST composition scheme: a small business pays a flat rate on its turnover each
 * quarter (CMP-08) instead of charging GST. It issues bills of supply, sells only within
 * its state and gets no credit for the GST it pays on purchases.
 */
import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { dec, money2, type Decimal } from "@/lib/money";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { isoDate } from "@/lib/dates";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { ensureLedger } from "./system-ledgers";

export const COMPOSITION_SCHEMES = {
  CMP_MAKER: { label: "Manufacturer", rate: "1", taxableOnly: false, detail: "1% of turnover in the state" },
  CMP_TRADER: { label: "Trader", rate: "1", taxableOnly: true, detail: "1% of taxable sales; exempt goods are left out" },
  CMP_FOOD: { label: "Restaurant (no alcohol)", rate: "5", taxableOnly: false, detail: "5% of turnover in the state" },
  CMP_SERVICE: { label: "Services and others, section 10(2A)", rate: "6", taxableOnly: false, detail: "6% of turnover in the state" },
} as const;
export type CompositionScheme = keyof typeof COMPOSITION_SCHEMES;
export const isCompositionScheme = (s: string): s is CompositionScheme => Object.hasOwn(COMPOSITION_SCHEMES, s);
export const isComposition = (r: { scheme: string } | null | undefined) => Boolean(r && isCompositionScheme(r.scheme));

/** What a composition dealer must print on every bill of supply. */
export const COMPOSITION_DECLARATION = "Composition taxable person, not eligible to collect tax on supplies";

/** "2026-Q3" for October to December 2026 (Indian financial quarters: Q1 is April to June). */
export const QUARTER_RE = /^(\d{4})-Q([1-4])$/;
export function quarterRange(quarter: string) {
  const m = QUARTER_RE.exec(quarter);
  if (!m) throw Error("Choose a quarter.");
  const fy = Number(m[1]);
  const q = Number(m[2]);
  // Q1 starts in April of the financial year, Q4 in January of the next calendar year.
  const startMonth = 3 + (q - 1) * 3; // 0-based: 3 = April
  const start = new Date(Date.UTC(fy, startMonth, 1));
  const end = new Date(Date.UTC(fy, startMonth + 3, 1));
  return { start, end };
}
export function quarterOf(isoDay: string) {
  const [y, mo] = isoDay.split("-").map(Number);
  const fy = mo >= 4 ? y : y - 1;
  const q = mo >= 4 ? Math.floor((mo - 4) / 3) + 1 : 4;
  return `${fy}-Q${q}`;
}
export function quarterLabel(quarter: string) {
  const { start, end } = quarterRange(quarter);
  const last = new Date(end.getTime() - 86400000);
  const f = (d: Date) => d.toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
  return `${f(start)} to ${f(last)}`;
}
/** CMP-08 is due by the 18th of the month after the quarter. */
export function cmp08Due(quarter: string) {
  const { end } = quarterRange(quarter);
  return new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 18));
}

export type Cmp08 = {
  quarter: string;
  scheme: CompositionScheme;
  rate: string;
  /** Sales less credit notes in the quarter, split by whether the items are taxable. */
  turnover: string; exempt: string; taxableTurnover: string;
  /** The base the rate applies to, and the tax: half central, half state. */
  base: string; tax: string; cgst: string; sgst: string;
  /** Tax on purchases under reverse charge, paid in cash with the statement. */
  rcm: { taxable: string; igst: string; cgst: string; sgst: string };
  /** Purchases under the registration: none of their GST is credit. */
  purchases: { taxable: string; tax: string; documents: number };
  documents: number;
  /** A journal already booked for this quarter. */
  booked: { id: string; number: number } | null;
};

export const cmp08Ref = (registrationId: string, quarter: string) => `CMP08:${registrationId}:${quarter}`;

/** Turnover (sales less credit notes) under one registration between two dates, split into taxable and exempt items. */
export async function compositionTurnover(db: Tx, ws: string, reg: string, start: Date, end: Date) {
  const [row] = await db.$queryRaw<{ total: string; exempt: string; documents: number }[]>(Prisma.sql`
    SELECT coalesce(sum(s.sign*l."taxableValue"),0)::text AS total,
      coalesce(sum(s.sign*l."taxableValue") FILTER (WHERE l."gstRate"=0),0)::text AS exempt,
      count(DISTINCT t.id)::int AS documents
    FROM transactions t CROSS JOIN LATERAL (SELECT CASE WHEN t."voucherType"='CREDIT_NOTE' THEN -1 ELSE 1 END AS sign) s
    JOIN invoice_lines l ON l."transactionId"=t.id
    WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('SALES','CREDIT_NOTE') AND t."gstRegistrationId"=${reg}
      AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}`);
  return { total: dec(row.total), exempt: dec(row.exempt), documents: row.documents };
}

export async function compositionPurchases(db: Tx, ws: string, reg: string, start: Date, end: Date) {
  const [row] = await db.$queryRaw<{ taxable: string; tax: string; documents: number; rcmTaxable: string; rcmIgst: string; rcmCgst: string; rcmSgst: string }[]>(Prisma.sql`
    SELECT coalesce(sum(s.sign*coalesce(t."taxableAmount",t.amount)) FILTER (WHERE NOT t."reverseCharge"),0)::text AS taxable,
      coalesce(sum(s.sign*(coalesce(t."igstAmount",0)+coalesce(t."cgstAmount",0)+coalesce(t."sgstAmount",0))) FILTER (WHERE NOT t."reverseCharge"),0)::text AS tax,
      count(*)::int AS documents,
      coalesce(sum(s.sign*coalesce(t."taxableAmount",0)) FILTER (WHERE t."reverseCharge"),0)::text AS "rcmTaxable",
      coalesce(sum(s.sign*coalesce(t."igstAmount",0)) FILTER (WHERE t."reverseCharge"),0)::text AS "rcmIgst",
      coalesce(sum(s.sign*coalesce(t."cgstAmount",0)) FILTER (WHERE t."reverseCharge"),0)::text AS "rcmCgst",
      coalesce(sum(s.sign*coalesce(t."sgstAmount",0)) FILTER (WHERE t."reverseCharge"),0)::text AS "rcmSgst"
    FROM transactions t CROSS JOIN LATERAL (SELECT CASE WHEN t."voucherType"='DEBIT_NOTE' THEN -1 ELSE 1 END AS sign) s
    WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('PURCHASE','DEBIT_NOTE') AND t."gstRegistrationId"=${reg}
      AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}`);
  return row;
}

/** The tax on a turnover at a composition rate, split in half between the Centre and the State. */
export function compositionTax(base: Decimal, rate: Decimal) {
  const tax = dec(money2(base.times(rate).div(100)));
  const cgst = dec(money2(tax.div(2)));
  return { tax, cgst, sgst: tax.minus(cgst) };
}

/** Form CMP-08 for one composition registration and quarter, worked out from the books. */
export async function cmp08(ws: string, registration: { id: string; scheme: string; compositionRate: Decimal | { toString(): string } | string | null }, quarter: string): Promise<Cmp08 | null> {
  if (!isCompositionScheme(registration.scheme)) return null;
  const scheme = COMPOSITION_SCHEMES[registration.scheme];
  const rate = dec(registration.compositionRate?.toString() ?? scheme.rate);
  const { start, end } = quarterRange(quarter);
  const [sales, buys, booked] = await Promise.all([
    compositionTurnover(prisma, ws, registration.id, start, end),
    compositionPurchases(prisma, ws, registration.id, start, end),
    prisma.transaction.findFirst({ where: { workspaceId: ws, externalRef: cmp08Ref(registration.id, quarter), status: { in: ["POSTED", "PENDING_APPROVAL", "APPROVED", "DRAFT"] } }, select: { id: true, number: true } }),
  ]);
  const taxableTurnover = sales.total.minus(sales.exempt);
  const base = scheme.taxableOnly ? taxableTurnover : sales.total;
  const t = compositionTax(Decimal_max0(base), rate);
  return {
    quarter, scheme: registration.scheme, rate: rate.toFixed(2),
    turnover: money2(sales.total), exempt: money2(sales.exempt), taxableTurnover: money2(taxableTurnover),
    base: money2(base), tax: money2(t.tax), cgst: money2(t.cgst), sgst: money2(t.sgst),
    rcm: { taxable: buys.rcmTaxable, igst: buys.rcmIgst, cgst: buys.rcmCgst, sgst: buys.rcmSgst },
    purchases: { taxable: buys.taxable, tax: buys.tax, documents: buys.documents },
    documents: sales.documents,
    booked: booked ? { id: booked.id, number: booked.number } : null,
  };
}

/**
 * Books a quarter's composition tax: Dr Composition Tax, Cr Composition Tax Payable
 * (central and state halves), dated the last day of the quarter. Once per quarter.
 */
export async function bookCmp08(ctx: ServiceCtx, registrationId: string, quarter: string, today: string) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Booking the composition tax needs permission to create transactions.");
  const ws = ctx.workspace.id;
  if (!QUARTER_RE.test(quarter)) throw badRequest("Choose a quarter.");
  const { end } = quarterRange(quarter);
  const lastDay = isoDate(new Date(end.getTime() - 86400000));
  if (lastDay >= today) throw badRequest("Book the composition tax once the quarter is over: sales can still come in until then.");
  const registration = await prisma.gstRegistration.findFirst({ where: { id: registrationId, workspaceId: ws } });
  if (!registration || !isComposition(registration)) throw badRequest("Choose a registration under the composition scheme.");
  const data = await cmp08(ws, registration, quarter);
  if (!data) throw badRequest("Choose a registration under the composition scheme.");
  if (data.booked) throw conflict(`The composition tax for ${quarterLabel(quarter)} is already booked (entry #${data.booked.number}). Reverse it first to book it again.`);
  if (!dec(data.tax).gt(0)) throw badRequest("There is no composition tax to book for this quarter.");
  return prisma.$transaction(async (tx) => {
    const expense = await ensureLedger(tx, ctx, "CMP-TAX", { name: "Composition Tax", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "GST paid on turnover under the composition scheme. A cost: it isn't collected from customers." });
    const payable = await ensureLedger(tx, ctx, "CMP-PAYABLE", { name: "Composition Tax Payable", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "Composition tax owed for a quarter, paid with Form CMP-08." });
    const label = quarterLabel(quarter);
    const lines = [
      { accountId: expense.id, debit: data.tax, credit: "0", description: `Composition tax at ${Number(data.rate)}% on ${data.base}` },
      { accountId: payable.id, debit: "0", credit: data.cgst, description: "CGST under composition" },
      { accountId: payable.id, debit: "0", credit: data.sgst, description: "SGST under composition" },
    ];
    return createTransaction(
      ctx,
      { type: "JOURNAL", date: lastDay, description: `CMP-08 ${label} · ${registration.gstin}`, reference: `CMP-08 ${quarter}`, lines },
      {
        db: tx, source: "MANUAL",
        intent: ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, data.tax) ? "post" : "submit",
        extra: { externalRef: cmp08Ref(registration.id, quarter), gstRegistrationId: registration.id },
      },
    );
  });
}

const Decimal_max0 = (d: Decimal) => (d.lt(0) ? dec(0) : d);
