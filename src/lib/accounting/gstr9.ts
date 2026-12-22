/**
 * GSTR-9, the annual return, worked out from the books for one registration and
 * financial year. Outward supplies are sorted month by month exactly as GSTR-1 sorts
 * them, so the annual figures agree with what was filed each month.
 *
 * The books can't tell some things apart (exempt vs nil-rated vs non-GST; ITC on inputs
 * vs capital goods; tax paid in cash vs by credit). Those rows say so and are left for
 * the person filing.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { dec, money2, type Decimal } from "@/lib/money";
import type { AdvanceRow } from "./advances";
import { advanceRows } from "./advances";
import { buildGstr1, type Gstr1, type ItcTotals } from "./gstr1";
import { gstr1Documents, hsnBetween, periodRange, type Registration } from "./gst-register";
import { isComposition } from "./composition";
import type { HsnRow } from "./gst-india";

/** GSTR-9 is optional for businesses with aggregate turnover up to ₹2 crore (notification 15/2025). */
export const GSTR9_OPTIONAL_UPTO = 20000000;

type Amounts = { taxable: Decimal; igst: Decimal; cgst: Decimal; sgst: Decimal };
const zero = (): Amounts => ({ taxable: dec(0), igst: dec(0), cgst: dec(0), sgst: dec(0) });
const add = (a: Amounts, b: { taxable: string | Decimal; igst?: string | Decimal; cgst?: string | Decimal; sgst?: string | Decimal }, sign = 1) => {
  a.taxable = a.taxable.plus(dec(b.taxable).times(sign));
  a.igst = a.igst.plus(dec(b.igst ?? 0).times(sign));
  a.cgst = a.cgst.plus(dec(b.cgst ?? 0).times(sign));
  a.sgst = a.sgst.plus(dec(b.sgst ?? 0).times(sign));
};
const sumOf = (...parts: Amounts[]) => parts.reduce((s, p) => { add(s, p); return s; }, zero());
const neg = (a: Amounts) => ({ taxable: a.taxable.neg(), igst: a.igst.neg(), cgst: a.cgst.neg(), sgst: a.sgst.neg() });

export type Gstr9Row = { row: string; description: string; taxable: string; igst: string; cgst: string; sgst: string; total?: boolean; note?: string };
const row = (r: string, description: string, a: Amounts, extra: Partial<Gstr9Row> = {}): Gstr9Row => ({
  row: r, description, taxable: money2(a.taxable), igst: money2(a.igst), cgst: money2(a.cgst), sgst: money2(a.sgst), ...extra,
});

export type YearItc = {
  regular: Amounts; rcmUnregistered: Amounts; rcmRegistered: Amounts;
  /** Reverse charge on bills from abroad (foreign currency), and IGST paid on bills of entry. */
  importServices?: Amounts; importGoods?: Amounts;
  /** Credit reclaimed after paying suppliers (rule 37), from filed returns. */
  reclaimed?: Amounts;
  /** Credit taken back: rule 37 and rule 42 from filed returns, blocked credit (17(5)) and other credit that can't be claimed. */
  reversed?: { rule37: Amounts; rule42: Amounts; blocked: Amounts; other: Amounts };
};

/** Tables 4, 5, 6 and 9 from twelve months of GSTR-1 sorting, the advances and the year's input tax. */
export function buildGstr9(months: { gstr1: Gstr1; at: AdvanceRow[]; atadj: AdvanceRow[] }[], itc: YearItc) {
  const t4 = { b2c: zero(), b2b: zero(), expPay: zero(), sezPay: zero(), deemed: zero(), advances: zero(), notes: zero() };
  const t5 = { expNoPay: zero(), sezNoPay: zero(), nil: zero(), notes: zero() };
  // Tax payable by rate, net of credit notes and advances (GSTR-9C table 9).
  const byRate = new Map<string, Amounts>();
  const rated = (r: { rate: string; taxable: string; igst?: string; cgst?: string; sgst?: string }, sign = 1) => {
    const key = dec(r.rate).toFixed(2);
    const a = byRate.get(key) ?? zero();
    add(a, r, sign);
    byRate.set(key, a);
  };
  for (const { gstr1: g, at, atadj } of months) {
    for (const r of [...g.b2cl, ...g.b2cs, ...g.b2b.filter((x) => x.supplyType !== "SEZWOP"), ...g.exp.filter((x) => x.type === "WPAY")]) rated(r);
    for (const r of [...g.cdnr.filter((x) => x.supplyType !== "SEZWOP"), ...g.cdnur.filter((x) => x.urType !== "EXPWOP")]) rated(r, -1);
    for (const r of at) rated(r);
    for (const r of atadj) rated(r, -1);
    for (const r of g.b2cl) add(t4.b2c, r);
    for (const r of g.b2cs) add(t4.b2c, r);
    for (const r of g.b2b) add(r.supplyType === "SEZWP" ? t4.sezPay : r.supplyType === "SEZWOP" ? t5.sezNoPay : r.supplyType === "DEXP" ? t4.deemed : t4.b2b, r);
    for (const r of g.exp) add(r.type === "WPAY" ? t4.expPay : t5.expNoPay, r);
    // Credit notes: on B2C large invoices they reduce 4A (B2C is reported net); on B2B, SEZ with tax, deemed exports and taxed exports, 4I; on supplies without tax, 5H.
    for (const r of g.cdnr) add(r.supplyType === "SEZWOP" ? t5.notes : t4.notes, r);
    for (const r of g.cdnur) add(r.urType === "B2CL" ? t4.b2c : r.urType === "EXPWOP" ? t5.notes : t4.notes, r, r.urType === "B2CL" ? -1 : 1);
    for (const r of g.nil) add(t5.nil, { taxable: r.amount });
    for (const r of at) add(t4.advances, r);
    for (const r of atadj) add(t4.advances, r, -1);
  }
  const rcm = sumOf(itc.rcmUnregistered, itc.rcmRegistered, itc.importServices ?? zero());
  const h4 = sumOf(t4.b2c, t4.b2b, t4.expPay, t4.sezPay, t4.deemed, t4.advances, rcm);
  const m4 = neg(t4.notes);
  const n4 = sumOf(h4, m4);
  const g5 = sumOf(t5.expNoPay, t5.sezNoPay, t5.nil);
  const l5 = neg(t5.notes);
  const m5 = sumOf(g5, l5);
  const turnover = n4.taxable.plus(m5.taxable).minus(rcm.taxable);

  const table4: Gstr9Row[] = [
    row("4A", "Supplies to unregistered persons (B2C), net of credit notes", t4.b2c),
    row("4B", "Supplies to registered persons (B2B)", t4.b2b),
    row("4C", "Zero-rated exports on payment of tax (except to SEZ)", t4.expPay),
    row("4D", "Supplies to SEZ on payment of tax", t4.sezPay),
    row("4E", "Deemed exports", t4.deemed),
    row("4F", "Advances on which tax was paid but no invoice issued by year end", t4.advances),
    row("4G", "Inward supplies on which tax is paid on reverse charge", rcm),
    row("4H", "Sub-total (A to G)", h4, { total: true }),
    row("4I", "Credit notes for supplies in B to E (−)", t4.notes),
    row("4J", "Debit notes for supplies in B to E (+)", zero(), { note: "Not issued from the books" }),
    row("4K", "Supplies or tax declared through amendments (+)", zero(), { note: "Enter any from the portal" }),
    row("4L", "Supplies or tax reduced through amendments (−)", zero(), { note: "Enter any from the portal" }),
    row("4M", "Sub-total (I to L)", m4, { total: true }),
    row("4N", "Supplies and advances on which tax is payable (H + M)", n4, { total: true }),
  ];
  const t5zero = zero();
  const table5: Gstr9Row[] = [
    row("5A", "Zero-rated exports without payment of tax", t5.expNoPay),
    row("5B", "Supplies to SEZ without payment of tax", t5.sezNoPay),
    row("5C", "Supplies on which the recipient pays tax on reverse charge", t5zero),
    row("5D", "Exempted", t5zero, { note: "0% items are shown under 5E: move exempt values here" }),
    row("5E", "Nil rated", t5.nil),
    row("5F", "Non-GST supply", t5zero),
    row("5G", "Sub-total (A to F)", g5, { total: true }),
    row("5H", "Credit notes for supplies in A to F (−)", t5.notes),
    row("5I", "Debit notes for supplies in A to F (+)", t5zero),
    row("5J", "Supplies declared through amendments (+)", t5zero),
    row("5K", "Supplies reduced through amendments (−)", t5zero),
    row("5L", "Sub-total (H to K)", l5, { total: true }),
    row("5M", "Turnover on which tax is not payable (G + L)", m5, { total: true }),
    row("5N", "Total turnover, including advances (4N + 5M − 4G)", { ...zero(), taxable: turnover }, { total: true }),
  ];
  const credit = sumOf(itc.regular, itc.rcmUnregistered, itc.rcmRegistered, itc.importGoods ?? zero(), itc.importServices ?? zero(), itc.reclaimed ?? zero());
  const table6: Gstr9Row[] = [
    row("6B", "Inward supplies other than imports and reverse charge", itc.regular, { note: "Includes blocked credit, taken back in table 7. Split between inputs, capital goods and input services on the portal" }),
    row("6C", "Inward supplies from unregistered persons on reverse charge", itc.rcmUnregistered),
    row("6D", "Inward supplies from registered persons on reverse charge", itc.rcmRegistered),
    row("6E", "Import of goods", itc.importGoods ?? zero(), { note: "IGST on bills of entry" }),
    row("6F", "Import of services", itc.importServices ?? zero()),
    row("6H", "Credit reclaimed (rule 37: suppliers paid)", itc.reclaimed ?? zero()),
    row("6I", "Sub-total (B to H), from the books", credit, { total: true, note: "Compare with 6A, the credit taken in your GSTR-3Bs" }),
  ];
  // Table 7 is tax only: no taxable value.
  const taxOnly = (x: Amounts): Amounts => ({ ...x, taxable: dec(0) });
  const given = itc.reversed ?? { rule37: zero(), rule42: zero(), blocked: zero(), other: zero() };
  const rev = { rule37: taxOnly(given.rule37), rule42: taxOnly(given.rule42), blocked: taxOnly(given.blocked), other: taxOnly(given.other) };
  const reversedTotal = sumOf(rev.rule37, rev.rule42, rev.blocked, rev.other);
  const table7: Gstr9Row[] = [
    row("7A", "Rule 37: suppliers not paid within 180 days", rev.rule37, { note: "From returns filed in BIZACC" }),
    row("7C", "Rule 42: common credit used for exempt supplies", rev.rule42, { note: "From returns filed in BIZACC, with the year-end recalculation" }),
    row("7E", "Section 17(5): blocked credit", rev.blocked),
    row("7H", "Other reversals: used only for exempt supplies or personal use", rev.other),
    row("7I", "Total credit reversed", reversedTotal, { total: true }),
    row("7J", "Net credit available (6I − 7I)", taxOnly(sumOf(credit, neg(reversedTotal))), { total: true }),
  ];
  const table9 = (["igst", "cgst", "sgst"] as const).map((k) => ({ head: k, payable: money2(n4[k]) }));
  const rates = [...byRate.entries()].filter(([, a]) => !a.taxable.isZero() || !sumOf(a).igst.plus(a.cgst).plus(a.sgst).isZero()).sort(([a], [b]) => dec(a).cmp(dec(b)))
    .map(([rate, a]) => ({ rate, taxable: money2(a.taxable), igst: money2(a.igst), cgst: money2(a.cgst), sgst: money2(a.sgst) }));
  const text = (a: Amounts) => ({ taxable: money2(a.taxable), igst: money2(a.igst), cgst: money2(a.cgst), sgst: money2(a.sgst) });
  return {
    table4, table5, table6, table7, table9, turnover: money2(turnover), optional: turnover.lte(GSTR9_OPTIONAL_UPTO),
    rates, reverseCharge: text(rcm),
    /** For GSTR-9C: exempt and nil (5D to 5F), zero-rated without tax (5A, 5B), credit notes on them, and net credit (7J). */
    untaxed: { exempt: money2(t5.nil.taxable), zeroRated: money2(t5.expNoPay.taxable.plus(t5.sezNoPay.taxable).minus(t5.notes.taxable)) },
    netCredit: text(taxOnly(sumOf(credit, neg(reversedTotal)))),
  };
}
export type Gstr9 = ReturnType<typeof buildGstr9>;

/** Input tax for the year: regular bills, reverse charge (unregistered, registered and from abroad), imports and reversals. */
async function yearItc(ws: string, reg: string, start: Date, end: Date, fy: number): Promise<YearItc> {
  const rows = await prisma.$queryRaw<{ kind: string; use: string; taxable: string; igst: string; cgst: string; sgst: string }[]>(Prisma.sql`
    SELECT CASE WHEN NOT t."reverseCharge" THEN 'regular' WHEN t."foreignCurrency" IS NOT NULL THEN 'import' WHEN t."partyGstin" IS NULL THEN 'unreg' ELSE 'reg' END AS kind,
      t."itcUse" AS use,
      coalesce(sum(s.sign*coalesce(t."taxableAmount",0)),0)::text AS taxable,
      coalesce(sum(s.sign*coalesce(t."igstAmount",0)),0)::text AS igst,
      coalesce(sum(s.sign*coalesce(t."cgstAmount",0)),0)::text AS cgst,
      coalesce(sum(s.sign*coalesce(t."sgstAmount",0)),0)::text AS sgst
    FROM transactions t CROSS JOIN LATERAL (SELECT CASE WHEN t."voucherType"='DEBIT_NOTE' THEN -1 ELSE 1 END AS sign) s
    WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('PURCHASE','DEBIT_NOTE') AND t.currency='INR'
      AND t."gstRegistrationId"=${reg} AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}
    GROUP BY 1,2`);
  const of = (pick: (r: (typeof rows)[number]) => boolean) => {
    const a = zero();
    for (const r of rows.filter(pick)) add(a, r);
    return a;
  };
  const [boe] = await prisma.$queryRaw<{ taxable: string; igst: string }[]>(Prisma.sql`SELECT coalesce(sum(b."assessableValue"+b."basicDuty"+b."welfareSurcharge"+b."otherDuty"),0)::text AS taxable,coalesce(sum(b.igst),0)::text AS igst
    FROM bills_of_entry b JOIN transactions t ON t.id=b."transactionId" WHERE b."workspaceId"=${ws} AND b."registrationId"=${reg} AND t.status='POSTED' AND b.date>=${start} AND b.date<${end}`);
  const importGoods = zero();
  add(importGoods, boe);
  // Reversals and reclaims from the GSTR-3Bs filed in BIZACC for periods in this year.
  const returns = await prisma.gstReturn.findMany({ where: { workspaceId: ws, registrationId: reg, status: "FILED" }, select: { id: true, period: true } });
  const inYear = returns.filter((r) => (r.period.includes("Q") ? Number(r.period.slice(0, 4)) : Number(r.period.slice(0, 4)) - (Number(r.period.slice(5, 7)) < 4 ? 1 : 0)) === fy);
  // The rule 42 year-end recalculation for this year is in a return from April to September after it.
  const afterYear = returns.filter((r) => {
    const y = Number(r.period.slice(0, 4)), q = r.period.includes("Q") ? Number(r.period.slice(6)) : 0, m = q ? q * 3 + 1 : Number(r.period.slice(5, 7));
    return y === fy + 1 && m >= 4 && m <= 9;
  });
  const reversals = [
    ...(inYear.length ? await prisma.gstItcReversal.findMany({ where: { workspaceId: ws, returnId: { in: inYear.map((r) => r.id) } } }) : []),
    ...(afterYear.length ? await prisma.gstItcReversal.findMany({ where: { workspaceId: ws, returnId: { in: afterYear.map((r) => r.id) }, rule: "R42Y" } }) : []),
  ];
  const rule = (k: string) => {
    const a = zero();
    for (const r of reversals.filter((x) => x.rule === k)) add(a, { taxable: "0", igst: r.igst.toString(), cgst: r.cgst.toString(), sgst: r.sgst.toString() });
    return a;
  };
  return {
    regular: of((r) => r.kind === "regular"), rcmUnregistered: of((r) => r.kind === "unreg"), rcmRegistered: of((r) => r.kind === "reg"), importServices: of((r) => r.kind === "import"),
    importGoods, reclaimed: rule("R37_BACK"),
    reversed: { rule37: rule("R37"), rule42: sumOf(rule("R42"), rule("R42Y")), blocked: of((r) => r.use === "BLOCKED"), other: of((r) => r.use === "EXEMPT" || r.use === "PERSONAL") },
  };
}

/** Table 18: what was bought in the year by HSN or SAC code, unit and rate (less debit notes). */
function inwardHsn(ws: string, reg: string, start: Date, end: Date) {
  return prisma.$queryRaw<HsnRow[]>(Prisma.sql`SELECT coalesce(l."hsnCode",'') AS hsn,min(l.description) AS description,l.unit,l."gstRate"::text AS rate,
    sum(CASE WHEN t."voucherType"='PURCHASE' THEN l.quantity WHEN t."noteReason"='RETURN' THEN -l.quantity ELSE 0 END)::text AS qty,
    sum(s.sign*l."taxableValue")::text AS taxable,sum(s.sign*l."igstAmount")::text AS igst,sum(s.sign*l."cgstAmount")::text AS cgst,sum(s.sign*l."sgstAmount")::text AS sgst
    FROM invoice_lines l JOIN transactions t ON t.id=l."transactionId"
    CROSS JOIN LATERAL (SELECT CASE WHEN t."voucherType"='DEBIT_NOTE' THEN -1 ELSE 1 END AS sign) s
    WHERE l."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType" IN ('PURCHASE','DEBIT_NOTE') AND t."gstRegistrationId"=${reg}
      AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end}
    GROUP BY coalesce(l."hsnCode",''),l.unit,l."gstRate" ORDER BY 1,l."gstRate"`);
}

/** "2026" is April 2026 to March 2027. */
export const fyMonths = (fy: number) => Array.from({ length: 12 }, (_, i) => {
  const m = 3 + i;
  return `${fy + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`;
});
export const fyLabel = (fy: number) => `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;

/** Everything GSTR-9 needs for one registration and financial year. Null for a registration not in the workspace. */
export async function gstr9Report(ws: string, registration: Registration, fy: number) {
  if (isComposition(registration)) return null;
  const months = fyMonths(fy);
  const start = periodRange(months[0]).start;
  const end = periodRange(months[11]).end;
  const perMonth = await Promise.all(
    months.map(async (month) => {
      const { start: s, end: e } = periodRange(month);
      const [docs, adv] = await Promise.all([gstr1Documents(ws, registration.id, month), advanceRows(ws, registration.id, s, e)]);
      return { gstr1: buildGstr1(docs, registration.gstin), ...adv };
    }),
  );
  const [itc, outward, inward] = await Promise.all([yearItc(ws, registration.id, start, end, fy), hsnBetween(ws, start, end, registration.id), inwardHsn(ws, registration.id, start, end)]);
  // Table 17 doesn't split buyers: one row per code, unit and rate.
  const merged = new Map<string, HsnRow>();
  for (const r of outward) {
    const key = `${r.hsn}|${r.unit}|${dec(r.rate).toFixed(2)}`;
    const m = merged.get(key);
    merged.set(key, m ? { ...m, qty: dec(m.qty).plus(r.qty).toString(), taxable: dec(m.taxable).plus(r.taxable).toString(), igst: dec(m.igst).plus(r.igst).toString(), cgst: dec(m.cgst).plus(r.cgst).toString(), sgst: dec(m.sgst).plus(r.sgst).toString() } : { ...r });
  }
  const unreviewed = perMonth.flatMap((m) => m.gstr1.unreviewed.map((d) => d.number));
  return {
    fy, label: fyLabel(fy),
    ...buildGstr9(perMonth, itc),
    hsnOut: [...merged.values()].filter((r) => !dec(r.taxable).isZero()),
    hsnIn: inward.filter((r) => !dec(r.taxable).isZero()),
    unreviewed,
  };
}
export type Gstr9Report = NonNullable<Awaited<ReturnType<typeof gstr9Report>>>;

const cell = (v: string) => '"' + v.replaceAll('"', '""') + '"';
/** The year's tables as one CSV, to copy into the portal\x27s GSTR-9 form or the offline tool. */
export function gstr9Csv(r: Gstr9Report, gstin: string) {
  const lines: string[][] = [["GSTR-9", gstin, `FY ${r.label}`], [], ["Table", "Row", "Description", "Taxable value", "IGST", "CGST", "SGST/UTGST", "Cess", "Note"]];
  for (const [table, rows] of [["4", r.table4], ["5", r.table5], ["6", r.table6], ["7", r.table7]] as const) {
    for (const x of rows) lines.push([table, x.row, x.description, x.taxable, x.igst, x.cgst, x.sgst, "0.00", x.note ?? ""]);
  }
  lines.push([], ["Table 9", "Tax payable"], ...r.table9.map((t) => ["9", t.head.toUpperCase(), "Tax payable", "", t.head === "igst" ? t.payable : "", t.head === "cgst" ? t.payable : "", t.head === "sgst" ? t.payable : "", "0.00", "Paid through cash and credit: from your GSTR-3Bs"]));
  for (const [table, rows] of [["17", r.hsnOut], ["18", r.hsnIn]] as const) {
    lines.push([], [`Table ${table}`, table === "17" ? "HSN summary of outward supplies" : "HSN summary of inward supplies"], ["HSN", "Description", "UQC", "Total quantity", "Taxable value", "Rate", "Central tax", "State/UT tax", "Integrated tax", "Cess"]);
    for (const x of rows) lines.push([x.hsn, x.description, x.unit, dec(x.qty).toString(), money2(x.taxable), dec(x.rate).toFixed(2), money2(x.cgst), money2(x.sgst), money2(x.igst), "0.00"]);
  }
  return lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}
