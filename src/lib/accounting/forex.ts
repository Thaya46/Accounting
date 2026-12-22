/**
 * Invoices and bills in a foreign currency.
 *
 * The document is priced in its currency; the journal, item lines and bill
 * references are kept in the base currency at the document's exchange rate,
 * so every report stays in one currency. The foreign amounts are kept beside
 * them. When the bill is settled at a different rate, the difference between
 * what the money was worth and what the bill was booked at is an exchange
 * gain or loss, booked to its own ledger on the receipt or payment.
 */
import type { Tx } from "@/lib/db";
import { dec, Decimal, money2 } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import { ensureLedger } from "./system-ledgers";

export { EXPORT_PLACE } from "./gst-india";

/** Statuses whose bill allocations count against a bill. */
const LIVE = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] as const;

type Amounts = { taxable: Decimal; cgst: Decimal; sgst: Decimal; igst: Decimal };
type Totals = Amounts & { lines: Amounts[]; tax: Decimal; total: Decimal };

/** Each line's amounts in the base currency, rounded to the paisa, and the totals of those. */
export function convertTotals<T extends Totals>(t: T, rate: Decimal) {
  const conv = (d: Decimal) => dec(money2(d.times(rate)));
  const lines = t.lines.map((l) => ({ ...l, taxable: conv(l.taxable), cgst: conv(l.cgst), sgst: conv(l.sgst), igst: conv(l.igst) }));
  const sum = (k: keyof Amounts) => lines.reduce((s, l) => s.plus(l[k]), dec(0));
  const taxable = sum("taxable");
  const cgst = sum("cgst");
  const sgst = sum("sgst");
  const igst = sum("igst");
  const tax = cgst.plus(sgst).plus(igst);
  return { ...t, lines, taxable, cgst, sgst, igst, tax, total: taxable.plus(tax) };
}

/** A foreign-currency bill and what has been settled against it so far, in both currencies. */
export async function foreignBill(tx: Tx, workspaceId: string, accountId: string, refNo: string) {
  const bill = await tx.billAllocation.findFirst({ where: { workspaceId, accountId, refNo, type: "NEW_REF", currency: { not: null } } });
  if (!bill || bill.foreignAmount === null) return null;
  const settled = await tx.billAllocation.aggregate({
    where: { workspaceId, accountId, refNo, type: "AGST_REF", transaction: { status: { in: [...LIVE] } } },
    _sum: { amount: true, foreignAmount: true },
  });
  return {
    currency: bill.currency!,
    base: dec(bill.amount),
    foreign: dec(bill.foreignAmount),
    settledBase: dec(settled._sum.amount),
    settledForeign: dec(settled._sum.foreignAmount),
  };
}

/**
 * What settling `foreign` of a bill takes off it in the base currency: its share at the
 * rate the bill was booked at, or all that is left when it settles the bill in full.
 */
export function carryingValue(bill: NonNullable<Awaited<ReturnType<typeof foreignBill>>>, foreign: Decimal) {
  const left = bill.foreign.minus(bill.settledForeign);
  if (foreign.gte(left)) return Decimal.max(bill.base.minus(bill.settledBase), 0);
  return dec(money2(foreign.times(bill.base).div(bill.foreign)));
}

/** The ledger exchange differences go to. Under Indirect Expenses, as Tally keeps it: a gain is a credit there. */
export function exchangeLedger(tx: Tx, ctx: ServiceCtx) {
  return ensureLedger(tx, ctx, "FX-GAIN-LOSS", {
    name: "Exchange Gain or Loss",
    type: "EXPENSE",
    subtype: null,
    groups: ["Indirect Expenses"],
    description: "Differences in exchange rate between a foreign-currency invoice or bill and its receipt or payment. A credit balance is a gain.",
  });
}

export type OpenForeignBill = { accountId: string; refNo: string; currency: string; total: string; open: string; rate: string };

/** Posted foreign-currency invoices and bills with something still open, in their currency, with the rate each was booked at. */
export async function openForeignBills(db: Tx, workspaceId: string): Promise<OpenForeignBill[]> {
  const bills = await db.billAllocation.findMany({
    where: { workspaceId, type: "NEW_REF", currency: { not: null }, foreignAmount: { not: null }, transaction: { status: "POSTED" } },
    select: { accountId: true, refNo: true, currency: true, amount: true, foreignAmount: true },
  });
  if (!bills.length) return [];
  const settled = await db.billAllocation.groupBy({
    by: ["accountId", "refNo"],
    where: { workspaceId, type: "AGST_REF", refNo: { in: [...new Set(bills.map((b) => b.refNo))] }, transaction: { status: { in: [...LIVE] } } },
    _sum: { foreignAmount: true },
  });
  const paid = new Map(settled.map((s) => [`${s.accountId}|${s.refNo}`, dec(s._sum.foreignAmount)]));
  return bills
    .map((b) => {
      const foreign = dec(b.foreignAmount);
      const open = foreign.minus(paid.get(`${b.accountId}|${b.refNo}`) ?? 0);
      return { accountId: b.accountId, refNo: b.refNo, currency: b.currency!, total: money2(foreign), open: money2(open), rate: dec(b.amount).div(foreign).toDecimalPlaces(6).toString() };
    })
    .filter((b) => dec(b.open).gt(0));
}
