import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { parseISODate } from "@/lib/dates";
import type { Tx } from "@/lib/db";
import type { HsnRow } from "./gst-india";
import { advanceRows } from "./advances";
import { buildGstr1, documentSeries, summary3b, type Gstr1Doc, type Gstr1Report, type ItcTotals } from "./gstr1";
import { amendments, lastAmendingMonth, type Gstr1Snapshot } from "./gstr1-amend";
import { dec } from "@/lib/money";
import { ITC_INTO_COST } from "./gst-setoff";

export type Registration={id:string;gstin:string;legalName:string;constitution:string;scheme:string;compositionRate:string|null};
export function registrations(ws:string) {
  return prisma.$queryRaw<Registration[]>`SELECT id,gstin,"legalName",constitution,scheme,"compositionRate"::text AS "compositionRate" FROM gst_registrations WHERE "workspaceId"=${ws} ORDER BY "legalName",gstin`;
}
export function periodRange(month:string) {
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error("Choose a valid return month.");
  const start=parseISODate(month+"-01"),end=new Date(start);
  end.setUTCMonth(end.getUTCMonth()+1);
  return {start,end};
}
/**
 * Taxed amounts of one document per GST rate, from its item lines, or from the
 * document itself for invoices saved before item lines existed.
 */
const RATE_ROWS = Prisma.sql`LATERAL (
    SELECT l."gstRate"::text AS rate,sum(l."taxableValue")::text AS taxable,sum(l."cgstAmount")::text AS cgst,sum(l."sgstAmount")::text AS sgst,sum(l."igstAmount")::text AS igst
      FROM invoice_lines l WHERE l."transactionId"=t.id AND l."gstRate">0 GROUP BY l."gstRate"
    UNION ALL
    SELECT t."gstRate"::text,t."taxableAmount"::text,t."cgstAmount"::text,t."sgstAmount"::text,t."igstAmount"::text
      WHERE NOT EXISTS (SELECT 1 FROM invoice_lines x WHERE x."transactionId"=t.id)
  ) g`;
const EXEMPT = Prisma.sql`coalesce((SELECT sum(z."taxableValue") FROM invoice_lines z WHERE z."transactionId"=t.id AND z."gstRate"=0),0)::text`;
/** A document belongs to the registration it was reviewed under, or else the one chosen on it. */
const IN_REGISTRATION = (reg:string) => Prisma.sql`(i."registrationId"=${reg} OR (i."transactionId" IS NULL AND t."gstRegistrationId"=${reg}))`;

/** The per-rate amounts of one invoice, for reviewing it before it joins the B2B file. */
export function invoiceRateRows(db:Tx,transactionId:string) {
  return db.$queryRaw<{rate:string;taxable:string;cgst:string;sgst:string;igst:string;exempt:string}[]>(Prisma.sql`SELECT g.rate,g.taxable,g.cgst,g.sgst,g.igst,${EXEMPT} AS exempt
    FROM transactions t CROSS JOIN ${RATE_ROWS} WHERE t.id=${transactionId} ORDER BY g.rate::numeric`);
}

/** Posted and cancelled INR sales invoices and credit notes of one registration in the month. */
export function gstr1Documents(ws:string,reg:string,month:string) {
  const {start,end}=periodRange(month);
  return gstr1DocumentsBetween(ws,reg,start,end);
}

/** The same, between two dates (several months, for amendments). */
export function gstr1DocumentsBetween(ws:string,reg:string,start:Date,end:Date) {
  return prisma.$queryRaw<Gstr1Doc[]>(Prisma.sql`SELECT t.id,t."voucherType" AS kind,t.status::text AS status,coalesce(t."invoiceNumber",t.reference,t.number::text) AS number,
    coalesce(t."invoiceDate",t.date) AS date,(t.amount-coalesce((SELECT sum(e.amount) FROM tds_entries e WHERE e."transactionId"=t.id AND e.kind='TCS'),0))::text AS value,coalesce(i."recipientGstin",t."partyGstin") AS recipient,
    coalesce(i."recipientName",t."partyName",'') AS name,coalesce(i."placeOfSupply",t."placeOfSupply") AS place,(i."transactionId" IS NOT NULL) AS reviewed,
    o.amount::text AS "originalValue",coalesce(oi."placeOfSupply",o."placeOfSupply") AS "originalPlace",
    coalesce((SELECT json_agg(json_build_object('rate',g.rate,'taxable',g.taxable,'cgst',g.cgst,'sgst',g.sgst,'igst',g.igst)) FROM ${RATE_ROWS}),'[]'::json) AS rates,
    ${EXEMPT} AS exempt,t."shippingBillNumber" AS "shippingBill",t."shippingBillDate" AS "shippingDate",t."portCode" AS port,coalesce(t."supplyType",o."supplyType") AS "supplyType"
    FROM transactions t LEFT JOIN gst_b2b_invoices i ON i."transactionId"=t.id
    LEFT JOIN transactions o ON o.id=t."originalTransactionId" LEFT JOIN gst_b2b_invoices oi ON oi."transactionId"=o.id
    WHERE t."workspaceId"=${ws} AND t."voucherType" IN ('SALES','CREDIT_NOTE') AND t.status IN ('POSTED','REVERSED') AND t.currency='INR'
    AND ${IN_REGISTRATION(reg)} AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}
    ORDER BY 5,4`);
}

/**
 * GSTR-1 table 12: posted sales items in the month by HSN or SAC code, unit and rate,
 * less credit notes, split into sales to registered (B2B) and unregistered (B2C) buyers.
 * Only returned goods take quantities off.
 */
export function hsnRows(ws:string,month:string,registration?:string|null) {
  const {start,end}=periodRange(month);
  return hsnBetween(ws,start,end,registration);
}

/** Table 12 rows between two dates (a month, or a whole year for GSTR-9 table 17). */
export function hsnBetween(ws:string,start:Date,end:Date,registration?:string|null) {
  return prisma.$queryRaw<(HsnRow & {b2b:boolean})[]>(Prisma.sql`SELECT coalesce(l."hsnCode",'') AS hsn,min(l.description) AS description,l.unit,l."gstRate"::text AS rate,
    sum(CASE WHEN t."voucherType"='SALES' THEN l.quantity WHEN t."noteReason"='RETURN' THEN -l.quantity ELSE 0 END)::text AS qty,
    sum(s.sign*l."taxableValue")::text AS taxable,sum(s.sign*l."igstAmount")::text AS igst,sum(s.sign*l."cgstAmount")::text AS cgst,sum(s.sign*l."sgstAmount")::text AS sgst,
    (coalesce(i."recipientGstin",t."partyGstin") IS NOT NULL) AS b2b
    FROM invoice_lines l JOIN transactions t ON t.id=l."transactionId" LEFT JOIN gst_b2b_invoices i ON i."transactionId"=t.id
    CROSS JOIN LATERAL (SELECT CASE WHEN t."voucherType"='CREDIT_NOTE' THEN -1 ELSE 1 END AS sign) s
    WHERE l."workspaceId"=${ws} AND t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('SALES','CREDIT_NOTE')
    AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}
    ${registration ? Prisma.sql`AND ${IN_REGISTRATION(registration)}` : Prisma.empty}
    GROUP BY coalesce(l."hsnCode",''),l.unit,l."gstRate",(coalesce(i."recipientGstin",t."partyGstin") IS NOT NULL)
    ORDER BY b2b DESC,hsn,l."gstRate"`);
}

/** Input tax on posted supplier bills of the month under one registration, less debit notes. */
export function itcTotals(ws:string,reg:string,month:string):Promise<ItcTotals> {
  const {start,end}=periodRange(month);
  return itcBetween(ws,reg,start,end);
}

type HeadRow={igst:string;cgst:string;sgst:string};
/**
 * Input tax between two dates, sorted the way GSTR-3B table 4 needs it: credit on regular bills (eligible and
 * common), GST that can't be claimed (blocked, exempt-only or personal use: in 4A and taken back in 4B(1)),
 * reverse charge (imports of services, 4A(2), apart from the rest, 4A(3)), and IGST paid on imports of goods (4A(1)).
 */
export async function itcBetween(ws:string,reg:string,start:Date,end:Date):Promise<ItcTotals> {
  const rows=await prisma.$queryRaw<(HeadRow&{rcm:boolean;use:string;abroad:boolean;taxable:string;documents:number})[]>(Prisma.sql`SELECT
    t."reverseCharge" AS rcm,t."itcUse" AS use,(t."foreignCurrency" IS NOT NULL) AS abroad,
    coalesce(sum(s.sign*coalesce(t."taxableAmount",0)),0)::text AS taxable,
    coalesce(sum(s.sign*coalesce(t."igstAmount",0)),0)::text AS igst,
    coalesce(sum(s.sign*coalesce(t."cgstAmount",0)),0)::text AS cgst,
    coalesce(sum(s.sign*coalesce(t."sgstAmount",0)),0)::text AS sgst,
    count(*)::int AS documents
    FROM transactions t CROSS JOIN LATERAL (SELECT CASE WHEN t."voucherType"='DEBIT_NOTE' THEN -1 ELSE 1 END AS sign) s
    WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('PURCHASE','DEBIT_NOTE')
    AND t.currency='INR' AND t."gstRegistrationId"=${reg} AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}
    GROUP BY 1,2,3`);
  const [boe]=await prisma.$queryRaw<{igst:string;cess:string;taxable:string;documents:number}[]>(Prisma.sql`SELECT coalesce(sum(b.igst),0)::text AS igst,coalesce(sum(b.cess),0)::text AS cess,
    coalesce(sum(b."assessableValue"+b."basicDuty"+b."welfareSurcharge"+b."otherDuty"),0)::text AS taxable,count(*)::int AS documents
    FROM bills_of_entry b JOIN transactions t ON t.id=b."transactionId"
    WHERE b."workspaceId"=${ws} AND b."registrationId"=${reg} AND t.status='POSTED' AND b.date>=${start} AND b.date<${end}`);
  const sum=(pick:(r:(typeof rows)[number])=>boolean)=>{
    const m=rows.filter(pick);
    const add=(k:"igst"|"cgst"|"sgst"|"taxable")=>m.reduce((a,r)=>a.plus(dec(r[k])),dec(0)).toFixed(2);
    return {taxable:add("taxable"),igst:add("igst"),cgst:add("cgst"),sgst:add("sgst"),documents:m.reduce((a,r)=>a+r.documents,0)};
  };
  const intoCost=(u:string)=>ITC_INTO_COST.has(u);
  const claimed=sum(r=>!r.rcm&&!intoCost(r.use));
  const heads=(x:{igst:string;cgst:string;sgst:string})=>({igst:x.igst,cgst:x.cgst,sgst:x.sgst});
  return {
    igst:claimed.igst,cgst:claimed.cgst,sgst:claimed.sgst,documents:sum(r=>!r.rcm).documents,
    rcm:sum(r=>r.rcm),
    rcmImport:heads(sum(r=>r.rcm&&r.abroad)),
    ineligible:heads(sum(r=>!r.rcm&&intoCost(r.use))),
    rcmIneligible:heads(sum(r=>r.rcm&&intoCost(r.use))),
    common:heads(sum(r=>r.use==="COMMON")),
    imports:{igst:boe.igst,cess:boe.cess,taxable:boe.taxable,documents:boe.documents},
  };
}

/**
 * GSTR-3B table 5: bills between two dates for goods and services without GST, less debit notes, by whether the
 * supplier is in another state. A supplier with a GSTIN charging none sells exempt goods or is under the composition
 * scheme. One without a GSTIN may simply be unregistered, which table 5 doesn't ask for, so those are apart.
 */
export async function untaxedInward(ws:string,reg:string,home:string,start:Date,end:Date) {
  const rows=await prisma.$queryRaw<{registered:boolean;inter:boolean;value:string}[]>(Prisma.sql`SELECT (t."partyGstin" IS NOT NULL) AS registered,
    (coalesce(left(t."partyGstin",2),t."partyState",${home})<>${home}) AS inter,
    sum(CASE WHEN t."voucherType"='DEBIT_NOTE' THEN -l."taxableValue" ELSE l."taxableValue" END)::text AS value
    FROM transactions t JOIN invoice_lines l ON l."transactionId"=t.id
    WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('PURCHASE','DEBIT_NOTE') AND t.currency='INR'
    AND NOT t."reverseCharge" AND t."foreignCurrency" IS NULL AND l."gstRate"=0
    AND (t."gstRegistrationId"=${reg} OR (t."gstRegistrationId" IS NULL AND (SELECT count(*) FROM gst_registrations r WHERE r."workspaceId"=${ws})=1))
    AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}
    GROUP BY 1,2`);
  const of=(pick:(r:(typeof rows)[number])=>boolean)=>rows.filter(pick).reduce((s,r)=>s.plus(dec(r.value)),dec(0)).toFixed(2);
  return {inter:of(r=>r.registered&&r.inter),intra:of(r=>r.registered&&!r.inter),unknown:of(r=>!r.registered)};
}

/** Everything GSTR-1 and the GSTR-3B summary need for one registration and month. Null if the registration isn't in the workspace. */
export async function gstr1Report(ws:string,reg:string,month:string) {
  const [registration]=await prisma.$queryRaw<Registration[]>`SELECT id,gstin,"legalName",constitution,scheme,"compositionRate"::text AS "compositionRate" FROM gst_registrations WHERE id=${reg} AND "workspaceId"=${ws}`;
  if(!registration) return null;
  const {start,end}=periodRange(month);
  const [docs,hsn,itc,advances,filings]=await Promise.all([gstr1Documents(ws,reg,month),hsnRows(ws,month,reg),itcTotals(ws,reg,month),advanceRows(ws,reg,start,end),gstr1Filings(ws,reg)]);
  const filing=gstr1FilingState(filings,month);
  // The month after the latest filed GSTR-1 carries the corrections to filed months.
  let amend=null as ReturnType<typeof amendments>|null;
  if(filing.next===month) {
    const snaps=filings.map(f=>f.snapshot);
    const months=[...new Set(snaps.map(s=>s.month))].filter(m=>m<month&&month<=lastAmendingMonth(m)).sort();
    if(months.length) {
      const current=new Map<string,Gstr1Doc[]>();
      for(const d of await gstr1DocumentsBetween(ws,reg,periodRange(months[0]).start,start)) {
        const m=new Date(d.date).toISOString().slice(0,7);
        if(months.includes(m)) current.set(m,[...(current.get(m)??[]),d]);
      }
      amend=amendments(month,registration.gstin,snaps,current);
    }
  }
  const all=amend?[...docs,...amend.late]:docs;
  const report:Gstr1Report={...buildGstr1(all,registration.gstin),docs:documentSeries(docs),hsnB2b:hsn.filter(r=>r.b2b),hsnB2c:hsn.filter(r=>!r.b2b),...advances,...(amend?{amend:amend.amend}:{})};
  const gstr3b=summary3b(all,itc,advances);
  if(amend) {
    const d=amend.amend.delta;
    gstr3b.taxable=(dec(gstr3b.taxable).plus(d.taxable)).toFixed(2);
    gstr3b.zeroRated.taxable=(dec(gstr3b.zeroRated.taxable).plus(d.zeroRated)).toFixed(2);
    gstr3b.zeroRated.igst=(dec(gstr3b.zeroRated.igst).plus(d.zeroIgst)).toFixed(2);
    for(const h of gstr3b.heads) {
      h.output=(dec(h.output).plus(d[h.head])).toFixed(2);
      h.net=(dec(h.net).plus(d[h.head])).toFixed(2);
    }
  }
  return {registration,report,gstr3b,filing};
}

export type Gstr1FilingRow={id:string;period:string;filedOn:Date;arn:string|null;createdByName:string;snapshot:Gstr1Snapshot};

/** Filed GSTR-1s of a registration, oldest first. */
export async function gstr1Filings(ws:string,reg:string,db:Tx=prisma):Promise<Gstr1FilingRow[]> {
  const rows=await db.gstr1Filing.findMany({where:{workspaceId:ws,registrationId:reg,status:"FILED"},orderBy:{period:"asc"},select:{id:true,period:true,filedOn:true,arn:true,createdByName:true,snapshot:true}});
  return rows.map(r=>({...r,snapshot:r.snapshot as unknown as Gstr1Snapshot}));
}

const nextMonth=(month:string)=>{const d=parseISODate(month+"-01");d.setUTCMonth(d.getUTCMonth()+1);return d.toISOString().slice(0,7);};

/** Where a month stands: filed or not, the latest filed month, and the month to be filed next (null before the first). */
export function gstr1FilingState(filings:Gstr1FilingRow[],month:string) {
  const filed=filings.find(f=>f.period===month)??null;
  const latest=filings.at(-1)??null;
  return {
    filed:filed?{id:filed.id,filedOn:filed.filedOn.toISOString().slice(0,10),arn:filed.arn,by:filed.createdByName}:null,
    latest:latest?{id:latest.id,period:latest.period}:null,
    next:latest?nextMonth(latest.period):null,
  };
}

/**
 * GSTR-3B table 3.1 figures for a month: what its GSTR-1 reported once filed, or the books (with any
 * amendments due) before that.
 */
export async function gstr1Output(ws:string,reg:string,month:string) {
  const filed=await prisma.gstr1Filing.findFirst({where:{workspaceId:ws,registrationId:reg,period:month,status:"FILED"},select:{snapshot:true}});
  if(filed) {
    const o=(filed.snapshot as unknown as Gstr1Snapshot).out;
    return {taxable:o.taxable,nil:o.nil,zeroRated:o.zeroRated,heads:(["igst","cgst","sgst"] as const).map(head=>({head,output:o.output[head]}))};
  }
  return (await gstr1Report(ws,reg,month))?.gstr3b??null;
}
