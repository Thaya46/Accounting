/**
 * Advances received from customers before the invoice. For services the GST in an
 * advance is paid when it comes in (GSTR-1 table 11A) and taken back when an invoice
 * uses it up (table 11B). Advances for goods carry no GST (notification 66/2017).
 */
import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { dec, Decimal, money2 } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import { ensureLedger } from "./system-ledgers";

/** The journal text on the GST lines of an advance, so the adjusting invoice can find the ledger it went to. */
export const ADVANCE_GST_TEXT = "GST on advance received";

export function advanceLedger(tx: Tx, ctx: ServiceCtx) {
  return ensureLedger(tx, ctx, "GST-ADVANCE", {
    name: "GST Paid on Advances", type: "ASSET", subtype: "CURRENT_ASSET", groups: ["Loans & Advances (Asset)", "Current Assets"],
    description: "GST paid on customer advances before the invoice. It comes off the GST payable when an invoice uses the advance.",
  });
}

/** The value and GST inside an amount that includes GST at a rate: CGST + SGST, or IGST. */
export function advanceSplit(gross: Decimal, rate: Decimal, interstate: boolean) {
  const taxable = dec(money2(gross.times(100).div(dec(100).plus(rate))));
  const tax = gross.minus(taxable);
  const cgst = interstate ? dec(0) : dec(money2(tax.div(2)));
  const sgst = interstate ? dec(0) : tax.minus(cgst);
  const igst = interstate ? tax : dec(0);
  return { taxable, tax, cgst, sgst, igst };
}

/** Invoices that use an advance count until they are reversed or rejected. */
const LIVE_INVOICE: Prisma.TransactionWhereInput = { status: { notIn: ["REVERSED", "REJECTED"] } };

/** What is left of an advance, in amount and (for advances with GST) per tax head. Null if it isn't a posted advance. */
export async function advanceLeft(db: Tx, workspaceId: string, id: string) {
  const advance = await db.transaction.findFirst({
    where: { id, workspaceId, voucherType: "RECEIPT", status: "POSTED", billAllocations: { some: { type: "ADVANCE" } } },
    include: { billAllocations: { where: { type: "ADVANCE" } }, journalEntry: { include: { lines: true } } },
  });
  if (!advance) return null;
  const used = await db.advanceAdjustment.findMany({ where: { advanceId: id, invoice: LIVE_INVOICE } });
  const sum = (k: "amount" | "taxable" | "cgst" | "sgst" | "igst") => used.reduce((s, u) => s.plus(u[k]), dec(0));
  const received = dec(advance.billAllocations[0].amount);
  const cgst = dec(advance.cgstAmount ?? 0).minus(sum("cgst"));
  const sgst = dec(advance.sgstAmount ?? 0).minus(sum("sgst"));
  const igst = dec(advance.igstAmount ?? 0).minus(sum("igst"));
  const amount = received.minus(sum("amount"));
  // The GST payable ledger the advance credited: an adjustment debits the same one.
  const taxLedgerId = advance.journalEntry?.lines.find((l) => l.description === ADVANCE_GST_TEXT && dec(l.credit).gt(0))?.accountId ?? null;
  return {
    advance, refNo: advance.billAllocations[0].refNo, amount, taxLedgerId,
    /** Everything still left, for an adjustment that uses the advance up. */
    rest: { taxable: advance.gstAdvance ? dec(advance.taxableAmount ?? 0).minus(sum("taxable")) : amount, tax: cgst.plus(sgst).plus(igst), cgst, sgst, igst },
  };
}

export type OpenAdvance = { id: string; accountId: string; refNo: string; date: string; received: string; left: string; gst: boolean; rate: string | null };

/** Customers' advances not yet used up by invoices, for the invoice form. */
export async function openAdvances(workspaceId: string): Promise<OpenAdvance[]> {
  return prisma.$queryRaw<OpenAdvance[]>(Prisma.sql`
    SELECT t.id,b."accountId",b."refNo",to_char(t.date,'YYYY-MM-DD') AS date,b.amount::text AS received,
      (b.amount-coalesce(u.used,0))::text AS left,t."gstAdvance" AS gst,t."gstRate"::text AS rate
    FROM bill_allocations b JOIN transactions t ON t.id=b."transactionId"
    LEFT JOIN LATERAL (SELECT sum(a.amount) AS used FROM advance_adjustments a JOIN transactions i ON i.id=a."invoiceId"
      WHERE a."advanceId"=t.id AND i.status NOT IN ('REVERSED','REJECTED')) u ON true
    WHERE b."workspaceId"=${workspaceId} AND b.type='ADVANCE' AND t.status='POSTED' AND b.amount-coalesce(u.used,0)>0
    ORDER BY t.date,b."refNo"`);
}

/** GSTR-1 table 11 rows: advances by place of supply and rate. ad_amt is the value before tax. */
export type AdvanceRow = { place: string; rate: string; taxable: string; cgst: string; sgst: string; igst: string };

/**
 * Table 11A: GST advances received in the month under a registration, less what invoices
 * in the same month used (those are reported on the invoices). Table 11B: advances from
 * earlier months used by this month's invoices.
 */
export async function advanceRows(ws: string, reg: string, start: Date, end: Date) {
  const received = await prisma.$queryRaw<AdvanceRow[]>(Prisma.sql`
    SELECT t."placeOfSupply" AS place,t."gstRate"::text AS rate,
      (sum(t."taxableAmount")-coalesce(sum(u.taxable),0))::text AS taxable,
      (sum(t."cgstAmount")-coalesce(sum(u.cgst),0))::text AS cgst,
      (sum(t."sgstAmount")-coalesce(sum(u.sgst),0))::text AS sgst,
      (sum(t."igstAmount")-coalesce(sum(u.igst),0))::text AS igst
    FROM transactions t
    LEFT JOIN LATERAL (SELECT sum(a.taxable) AS taxable,sum(a.cgst) AS cgst,sum(a.sgst) AS sgst,sum(a.igst) AS igst
      FROM advance_adjustments a JOIN transactions i ON i.id=a."invoiceId"
      WHERE a."advanceId"=t.id AND i.status='POSTED' AND coalesce(i."invoiceDate",i.date)>=${start} AND coalesce(i."invoiceDate",i.date)<${end}) u ON true
    WHERE t."workspaceId"=${ws} AND t."gstAdvance" AND t.status='POSTED' AND t."gstRegistrationId"=${reg} AND t.date>=${start} AND t.date<${end}
    GROUP BY 1,2 ORDER BY 1,2::numeric`);
  const adjusted = await prisma.$queryRaw<AdvanceRow[]>(Prisma.sql`
    SELECT a.place,a.rate::text AS rate,sum(a.taxable)::text AS taxable,sum(a.cgst)::text AS cgst,sum(a.sgst)::text AS sgst,sum(a.igst)::text AS igst
    FROM advance_adjustments a JOIN transactions i ON i.id=a."invoiceId" JOIN transactions t ON t.id=a."advanceId"
    WHERE a."workspaceId"=${ws} AND t."gstAdvance" AND t."gstRegistrationId"=${reg} AND i.status='POSTED' AND t.date<${start}
      AND coalesce(i."invoiceDate",i.date)>=${start} AND coalesce(i."invoiceDate",i.date)<${end}
    GROUP BY 1,2 ORDER BY 1,2::numeric`);
  const tidy = (rows: AdvanceRow[]) =>
    rows
      .map((r) => ({ place: r.place, rate: dec(r.rate).toFixed(2), taxable: money2(r.taxable), cgst: money2(r.cgst), sgst: money2(r.sgst), igst: money2(r.igst) }))
      .filter((r) => !dec(r.taxable).isZero());
  return { at: tidy(received), atadj: tidy(adjusted) };
}
