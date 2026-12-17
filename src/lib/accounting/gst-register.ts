import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { parseISODate } from "@/lib/dates";
import type { Tx } from "@/lib/db";
import type { B2bRow, HsnRow } from "./gst-india";

export type Registration={id:string;gstin:string;legalName:string;constitution:string};
export function registrations(ws:string) {
  return prisma.$queryRaw<Registration[]>`SELECT id,gstin,"legalName",constitution FROM gst_registrations WHERE "workspaceId"=${ws} ORDER BY "legalName",gstin`;
}
export function periodRange(month:string) {
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error("Choose a valid return month.");
  const start=parseISODate(month+"-01"),end=new Date(start);
  end.setUTCMonth(end.getUTCMonth()+1);
  return {start,end};
}
/**
 * Taxed amounts of one invoice per GST rate, from its item lines, or from the
 * invoice itself for invoices saved before item lines existed.
 */
const RATE_ROWS = Prisma.sql`LATERAL (
    SELECT l."gstRate"::text AS rate,sum(l."taxableValue")::text AS taxable,sum(l."cgstAmount")::text AS cgst,sum(l."sgstAmount")::text AS sgst,sum(l."igstAmount")::text AS igst
      FROM invoice_lines l WHERE l."transactionId"=t.id AND l."gstRate">0 GROUP BY l."gstRate"
    UNION ALL
    SELECT t."gstRate"::text,t."taxableAmount"::text,t."cgstAmount"::text,t."sgstAmount"::text,t."igstAmount"::text
      WHERE NOT EXISTS (SELECT 1 FROM invoice_lines x WHERE x."transactionId"=t.id)
  ) g`;
const EXEMPT = Prisma.sql`coalesce((SELECT sum(z."taxableValue") FROM invoice_lines z WHERE z."transactionId"=t.id AND z."gstRate"=0),0)::text`;

export function exportRows(ws:string,id:string,month:string) {
  const {start,end}=periodRange(month);
  return prisma.$queryRaw<B2bRow[]>(Prisma.sql`SELECT r.gstin AS supplier,i."recipientGstin" AS recipient,i."recipientName" AS name,
    i."invoiceNumber" AS number,t."invoiceDate" AS date,i."placeOfSupply" AS place,t.amount::text AS gross,
    g.taxable,g.rate,g.cgst,g.sgst,g.igst,${EXEMPT} AS exempt FROM gst_b2b_invoices i
    JOIN gst_registrations r ON r.id=i."registrationId" JOIN transactions t ON t.id=i."transactionId" CROSS JOIN ${RATE_ROWS}
    WHERE i."workspaceId"=${ws} AND r."workspaceId"=${ws} AND r.id=${id} AND t.status='POSTED' AND t."invoiceDate">=${start} AND t."invoiceDate"<${end}
    ORDER BY t."invoiceDate",i."invoiceNumber",g.rate::numeric`);
}

/** The per-rate amounts of one invoice, for reviewing it before it joins the B2B file. */
export function invoiceRateRows(db:Tx,transactionId:string) {
  return db.$queryRaw<{rate:string;taxable:string;cgst:string;sgst:string;igst:string;exempt:string}[]>(Prisma.sql`SELECT g.rate,g.taxable,g.cgst,g.sgst,g.igst,${EXEMPT} AS exempt
    FROM transactions t CROSS JOIN ${RATE_ROWS} WHERE t.id=${transactionId} ORDER BY g.rate::numeric`);
}

/** GSTR-1 table 12: posted sales item lines in the month, by HSN, unit and rate. */
export function hsnRows(ws:string,month:string,registration?:string|null) {
  const {start,end}=periodRange(month);
  return prisma.$queryRaw<HsnRow[]>(Prisma.sql`SELECT coalesce(l."hsnCode",'') AS hsn,min(l.description) AS description,l.unit,l."gstRate"::text AS rate,
    sum(l.quantity)::text AS qty,sum(l."taxableValue")::text AS taxable,sum(l."igstAmount")::text AS igst,sum(l."cgstAmount")::text AS cgst,sum(l."sgstAmount")::text AS sgst
    FROM invoice_lines l JOIN transactions t ON t.id=l."transactionId"
    WHERE l."workspaceId"=${ws} AND t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType"='SALES' AND t."invoiceDate">=${start} AND t."invoiceDate"<${end}
    ${registration ? Prisma.sql`AND t."gstRegistrationId"=${registration}` : Prisma.empty}
    GROUP BY 1,3,l."gstRate" ORDER BY 1,l."gstRate"`);
}
