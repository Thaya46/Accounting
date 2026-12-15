import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { parseISODate } from "@/lib/dates";
import type { B2bRow } from "./gst-india";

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
export function exportRows(ws:string,id:string,month:string) {
  const {start,end}=periodRange(month);
  return prisma.$queryRaw<B2bRow[]>(Prisma.sql`SELECT r.gstin AS supplier,i."recipientGstin" AS recipient,i."recipientName" AS name,
    i."invoiceNumber" AS number,t."invoiceDate" AS date,i."placeOfSupply" AS place,t.amount::text AS gross,
    t."taxableAmount"::text AS taxable,t."gstRate"::text AS rate,t."cgstAmount"::text AS cgst,
    t."sgstAmount"::text AS sgst,t."igstAmount"::text AS igst FROM gst_b2b_invoices i
    JOIN gst_registrations r ON r.id=i."registrationId" JOIN transactions t ON t.id=i."transactionId"
    WHERE i."workspaceId"=${ws} AND r."workspaceId"=${ws} AND r.id=${id} AND t.status='POSTED' AND t."invoiceDate">=${start} AND t."invoiceDate"<${end}
    ORDER BY t."invoiceDate",i."invoiceNumber"`);
}
