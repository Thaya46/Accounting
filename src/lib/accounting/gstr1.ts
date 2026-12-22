/**
 * GSTR-1 sections and the GSTR-3B summary, worked out from the month's sales
 * invoices and credit notes. Pure functions: the queries live in gst-register.ts.
 *
 * CSV layouts follow the GST Returns Offline Tool's import templates, one file per
 * section. Check them in the tool before filing.
 */
import { dec, money2, type Decimal } from "@/lib/money";
import type { AdvanceRow } from "./advances";
import { b2bCsv, b2bInvoiceType, EXPORT_PLACE, gstDate, hsnCsv, isSez, states, type B2bRow, type HsnRow } from "./gst-india";
import { isService } from "./invoice-math";
import type { Gstr1Amendments } from "./gstr1-amend";

/** Inter-state sales to unregistered buyers above this invoice value go in table 5 (B2C large). */
export const B2CL_LIMIT = 100000;

export type Gstr1Rate = { rate: string | null; taxable: string | null; cgst: string | null; sgst: string | null; igst: string | null };
export type Gstr1Doc = {
  id: string; kind: "SALES" | "CREDIT_NOTE"; status: string; number: string; date: Date; value: string;
  recipient: string | null; name: string; place: string | null; reviewed: boolean;
  originalValue: string | null; originalPlace: string | null;
  rates: Gstr1Rate[]; exempt: string;
  /** Exports: the shipping bill and port, when entered. */
  shippingBill?: string | null; shippingDate?: Date | null; port?: string | null;
  /** SEZ supplies (SEZWP, SEZWOP) and deemed exports (DEXP); notes carry their invoice's. */
  supplyType?: string | null;
};
type HeadAmounts = { igst: string; cgst: string; sgst: string };
export type ItcTotals = {
  /** Credit on regular bills: eligible and common (rule 42 takes back the exempt share when the return is filed). */
  igst: string; cgst: string; sgst: string; documents: number;
  /** Bills under reverse charge: tax we owe on them (3.1(d)), which also comes back as credit (4A(2) for imports of services, else 4A(3)). */
  rcm?: { taxable: string; igst: string; cgst: string; sgst: string; documents: number };
  rcmImport?: HeadAmounts;
  /** GST that can't be claimed (blocked, exempt-only or personal use): reported in 4A and taken back in 4B(1). */
  ineligible?: HeadAmounts;
  rcmIneligible?: HeadAmounts;
  /** Credit on bills used for both taxable and exempt sales (rule 42). */
  common?: HeadAmounts;
  /** IGST and cess paid on imports of goods under bills of entry (4A(1)). */
  imports?: { igst: string; cess: string; taxable: string; documents: number };
};

/** GSTR-3B table 4 rows, per head. */
export type Table4 = Record<"a1" | "a2" | "a3" | "a5" | "b1" | "b2" | "c" | "d1", { igst: string; cgst: string; sgst: string; cess: string }>;

type Taxed = { rate: string; taxable: string; cgst: string; sgst: string; igst: string };
export type B2clRow = Taxed & { number: string; date: Date; value: string; place: string };
export type B2csRow = Taxed & { place: string };
export type CdnrRow = Taxed & { recipient: string; name: string; number: string; date: Date; value: string; place: string; supplyType?: string | null };
/** urType: B2CL, or EXPWP / EXPWOP for notes on exports. */
export type CdnurRow = Taxed & { urType: string; number: string; date: Date; value: string; place: string };
/** Table 6A: exports with IGST paid (WPAY) or under a LUT or bond (WOPAY). */
export type ExpRow = Taxed & { type: "WPAY" | "WOPAY"; number: string; date: Date; value: string; port: string; shippingBill: string; shippingDate: Date | null };
export type DocSeriesRow = { nature: string; from: string; to: string; total: number; cancelled: number };
export type NilRow = { description: string; amount: string };

const NIL = [
  ["interReg", "Inter-State supplies to registered persons"],
  ["intraReg", "Intra-State supplies to registered persons"],
  ["interUnreg", "Inter-State supplies to unregistered persons"],
  ["intraUnreg", "Intra-State supplies to unregistered persons"],
] as const;
const NATURE = { SALES: "Invoices for outward supply", CREDIT_NOTE: "Credit Note" } as const;

/** An export's values per rate, its untaxed part (under a LUT) at rate 0. */
const exportRates = (d: Gstr1Doc): Taxed[] => [
  ...taxedRates(d),
  ...(dec(d.exempt).gt(0) ? [{ rate: "0.00", taxable: money2(d.exempt), cgst: "0.00", sgst: "0.00", igst: "0.00" }] : []),
];

const taxedRates = (d: Gstr1Doc): Taxed[] =>
  d.rates
    .filter((r) => r.rate && dec(r.rate).gt(0) && dec(r.taxable ?? 0).gt(0))
    .map((r) => ({ rate: dec(r.rate!).toFixed(2), taxable: money2(r.taxable ?? 0), cgst: money2(r.cgst ?? 0), sgst: money2(r.sgst ?? 0), igst: money2(r.igst ?? 0) }));

/** "INV/26-27/0012" → series "INV/26-27/", number 12. */
const seriesOf = (n: string) => {
  const m = /^(.*?)(\d+)$/.exec(n);
  return m ? { key: m[1], seq: Number(m[2]) } : { key: n, seq: 0 };
};

/** GSTR-1 table 13: per document series, the first and last number, how many, and how many were cancelled. */
export function documentSeries(docs: Pick<Gstr1Doc, "kind" | "number" | "status">[]): DocSeriesRow[] {
  const groups = new Map<string, { nature: string; docs: { number: string; seq: number; cancelled: boolean }[] }>();
  for (const d of docs) {
    const { key, seq } = seriesOf(d.number);
    const id = d.kind + "|" + key;
    const g = groups.get(id) ?? { nature: NATURE[d.kind], docs: [] };
    g.docs.push({ number: d.number, seq, cancelled: d.status === "REVERSED" });
    groups.set(id, g);
  }
  return [...groups.values()]
    .map((g) => {
      const sorted = [...g.docs].sort((a, b) => a.seq - b.seq || a.number.localeCompare(b.number));
      return { nature: g.nature, from: sorted[0].number, to: sorted.at(-1)!.number, total: sorted.length, cancelled: sorted.filter((x) => x.cancelled).length };
    })
    .sort((a, b) => a.nature.localeCompare(b.nature) || a.from.localeCompare(b.from));
}

/** Sorts the month's documents into GSTR-1 tables for one registration. */
export function buildGstr1(docs: Gstr1Doc[], supplier: string) {
  const home = supplier.slice(0, 2);
  const b2b: B2bRow[] = [];
  const b2cl: B2clRow[] = [];
  const cdnr: CdnrRow[] = [];
  const cdnur: CdnurRow[] = [];
  const exp: ExpRow[] = [];
  const b2cs = new Map<string, { place: string; rate: string; taxable: Decimal; cgst: Decimal; sgst: Decimal; igst: Decimal }>();
  const nil: Record<(typeof NIL)[number][0], Decimal> = { interReg: dec(0), intraReg: dec(0), interUnreg: dec(0), intraUnreg: dec(0) };
  /** Registered customers' invoices that haven't been reviewed into B2B yet. */
  const unreviewed: Gstr1Doc[] = [];

  const addB2cs = (place: string, r: Taxed, sign: 1 | -1) => {
    const key = place + "|" + r.rate;
    const row = b2cs.get(key) ?? { place, rate: r.rate, taxable: dec(0), cgst: dec(0), sgst: dec(0), igst: dec(0) };
    b2cs.set(key, { ...row, taxable: row.taxable.plus(dec(r.taxable).times(sign)), cgst: row.cgst.plus(dec(r.cgst).times(sign)), sgst: row.sgst.plus(dec(r.sgst).times(sign)), igst: row.igst.plus(dec(r.igst).times(sign)) });
  };

  for (const d of docs) {
    if (d.status !== "POSTED") continue;
    // Exports (place 96) go to table 6A, and notes on them to 9B unregistered, whatever their rate.
    if (d.place === EXPORT_PLACE) {
      const rows = exportRates(d);
      const type = rows.some((r) => dec(r.igst).gt(0)) ? "WPAY" : "WOPAY";
      for (const r of rows) {
        if (d.kind === "SALES") exp.push({ type, number: d.number, date: d.date, value: d.value, port: d.port ?? "", shippingBill: d.shippingBill ?? "", shippingDate: d.shippingDate ?? null, ...r });
        else cdnur.push({ urType: type === "WPAY" ? "EXPWP" : "EXPWOP", number: d.number, date: d.date, value: d.value, place: "", ...r });
      }
      continue;
    }
    const place = d.place && Object.hasOwn(states, d.place) ? d.place : home;
    const inter = place !== home;
    const registered = Boolean(d.recipient);
    const note = d.kind === "CREDIT_NOTE";
    nil[`${inter ? "inter" : "intra"}${registered ? "Reg" : "Unreg"}`] = nil[`${inter ? "inter" : "intra"}${registered ? "Reg" : "Unreg"}`].plus(dec(d.exempt).times(note ? -1 : 1));
    const rates = taxedRates(d);
    if (!rates.length) continue;

    if (!note) {
      if (registered) {
        if (!d.reviewed) {
          unreviewed.push(d);
          continue;
        }
        for (const r of rates) b2b.push({ supplier, recipient: d.recipient!, name: d.name, number: d.number, date: d.date, place, gross: d.value, exempt: d.exempt, supplyType: d.supplyType ?? null, ...r });
      } else if (inter && dec(d.value).gt(B2CL_LIMIT)) {
        for (const r of rates) b2cl.push({ number: d.number, date: d.date, value: d.value, place, ...r });
      } else {
        for (const r of rates) addB2cs(place, r, 1);
      }
    } else if (registered) {
      for (const r of rates) cdnr.push({ recipient: d.recipient!, name: d.name, number: d.number, date: d.date, value: d.value, place, supplyType: d.supplyType ?? null, ...r });
    } else if (d.originalPlace && d.originalPlace !== home && dec(d.originalValue ?? 0).gt(B2CL_LIMIT)) {
      for (const r of rates) cdnur.push({ urType: "B2CL", number: d.number, date: d.date, value: d.value, place, ...r });
    } else {
      for (const r of rates) addB2cs(place, r, -1);
    }
  }

  return {
    b2b,
    b2cl,
    b2cs: [...b2cs.values()]
      .filter((r) => !r.taxable.isZero())
      .sort((a, b) => a.place.localeCompare(b.place) || dec(a.rate).cmp(dec(b.rate)))
      .map((r) => ({ place: r.place, rate: r.rate, taxable: money2(r.taxable), cgst: money2(r.cgst), sgst: money2(r.sgst), igst: money2(r.igst) })),
    cdnr,
    cdnur,
    exp,
    nil: NIL.map(([key, description]) => ({ description, amount: money2(nil[key]) })),
    docs: documentSeries(docs),
    unreviewed,
  };
}
export type Gstr1 = ReturnType<typeof buildGstr1>;

/** GSTR-3B tables 3.1 and 4, estimated from the books: output tax less input tax credit. */
export function summary3b(docs: Gstr1Doc[], itc: ItcTotals, advances?: { at: AdvanceRow[]; atadj: AdvanceRow[] }) {
  const out = { taxable: dec(0), igst: dec(0), cgst: dec(0), sgst: dec(0) };
  // Advances with GST (11A) add to the month's tax; earlier advances used by this month's invoices (11B) come off it.
  for (const [rows, sign] of [[advances?.at ?? [], 1], [advances?.atadj ?? [], -1]] as const) {
    for (const r of rows) {
      out.taxable = out.taxable.plus(dec(r.taxable).times(sign));
      out.igst = out.igst.plus(dec(r.igst).times(sign));
      out.cgst = out.cgst.plus(dec(r.cgst).times(sign));
      out.sgst = out.sgst.plus(dec(r.sgst).times(sign));
    }
  }
  const zero = { taxable: dec(0), igst: dec(0) };
  let nil = dec(0);
  for (const d of docs) {
    if (d.status !== "POSTED") continue;
    const sign = d.kind === "CREDIT_NOTE" ? -1 : 1;
    // Exports and supplies to an SEZ are zero-rated (3.1(b)); IGST paid on them is still output tax.
    if (d.place === EXPORT_PLACE || isSez(d.supplyType)) {
      for (const r of exportRates(d)) {
        zero.taxable = zero.taxable.plus(dec(r.taxable).times(sign));
        zero.igst = zero.igst.plus(dec(r.igst).times(sign));
        out.igst = out.igst.plus(dec(r.igst).times(sign));
      }
      continue;
    }
    nil = nil.plus(dec(d.exempt).times(sign));
    for (const r of taxedRates(d)) {
      out.taxable = out.taxable.plus(dec(r.taxable).times(sign));
      out.igst = out.igst.plus(dec(r.igst).times(sign));
      out.cgst = out.cgst.plus(dec(r.cgst).times(sign));
      out.sgst = out.sgst.plus(dec(r.sgst).times(sign));
    }
  }
  // Reverse charge adds to what we owe and, the same amount, to the credit; the portal wants that tax paid in cash.
  const table4 = gstr3bTable4(itc);
  const heads = (["igst", "cgst", "sgst"] as const).map((k) => {
    const rcm = dec(itc.rcm?.[k] ?? 0);
    const credit = dec(table4.c[k]);
    return { head: k, output: money2(out[k]), rcm: money2(rcm), credit: money2(credit), net: money2(out[k].plus(rcm).minus(credit)) };
  });
  const rcmCash = heads.reduce((s, h) => s.plus(h.rcm), dec(0));
  return {
    taxable: money2(out.taxable), nil: money2(nil), zeroRated: { taxable: money2(zero.taxable), igst: money2(zero.igst) }, heads, purchaseDocuments: itc.documents,
    reverseCharge: { taxable: money2(dec(itc.rcm?.taxable ?? 0)), cash: money2(rcmCash), documents: itc.rcm?.documents ?? 0 },
    table4, imports: itc.imports ?? null,
  };
}

/**
 * GSTR-3B table 4 from the period's documents, before the reversals worked out when the return is filed
 * (rules 42 and 37 add to 4B; credit claimed back after paying a supplier adds to 4A(5) and 4D(1)).
 * Following Circular 170/02/2022, GST that can't be claimed is shown in 4A and taken back in 4B(1).
 */
export function gstr3bTable4(itc: ItcTotals, extra: { rule42?: HeadAmounts & { cess?: string }; rule37?: HeadAmounts & { cess?: string }; reclaimed?: HeadAmounts & { cess?: string }; otherCredit?: HeadAmounts & { cess?: string } } = {}): Table4 {
  const z = { igst: "0", cgst: "0", sgst: "0" };
  const row = (...parts: ({ igst: string; cgst: string; sgst: string; cess?: string } | undefined)[]) => {
    const s = { igst: dec(0), cgst: dec(0), sgst: dec(0), cess: dec(0) };
    for (const p of parts) if (p) { s.igst = s.igst.plus(dec(p.igst)); s.cgst = s.cgst.plus(dec(p.cgst)); s.sgst = s.sgst.plus(dec(p.sgst)); s.cess = s.cess.plus(dec(p.cess ?? 0)); }
    return s;
  };
  const neg = (h: HeadAmounts) => ({ igst: dec(h.igst).neg().toFixed(2), cgst: dec(h.cgst).neg().toFixed(2), sgst: dec(h.sgst).neg().toFixed(2) });
  const txt = (s: ReturnType<typeof row>) => ({ igst: money2(s.igst), cgst: money2(s.cgst), sgst: money2(s.sgst), cess: money2(s.cess) });
  const rcmAll = itc.rcm ?? z;
  const a1 = row({ igst: itc.imports?.igst ?? "0", cgst: "0", sgst: "0", cess: itc.imports?.cess ?? "0" });
  const a2 = row(itc.rcmImport);
  const a3 = row(rcmAll, itc.rcmImport ? neg(itc.rcmImport) : undefined);
  // 4A(5) also takes credit claimed back at the rule 42 year-end (4D(1) is only for 4B(2) reversals).
  const a5 = row(itc, itc.ineligible, extra.reclaimed, extra.otherCredit);
  const b1 = row(itc.ineligible, itc.rcmIneligible, extra.rule42);
  const b2 = row(extra.rule37);
  const a = row(txt(a1), txt(a2), txt(a3), txt(a5));
  const c = { igst: a.igst.minus(b1.igst).minus(b2.igst), cgst: a.cgst.minus(b1.cgst).minus(b2.cgst), sgst: a.sgst.minus(b1.sgst).minus(b2.sgst), cess: a.cess.minus(b1.cess).minus(b2.cess) };
  return { a1: txt(a1), a2: txt(a2), a3: txt(a3), a5: txt(a5), b1: txt(b1), b2: txt(b2), c: txt(c), d1: txt(row(extra.reclaimed)) };
}

// ───────────────────────── Offline Tool CSV files ─────────────────────────

const cell = (v: string) => '"' + v.replaceAll('"', '""') + '"';
const csv = (header: string, rows: string[][]) => [header, ...rows.map((r) => r.map(cell).join(",")), ""].join("\r\n");
const pos = (code: string) => code + "-" + states[code];
const safeName = (name: string) => {
  if (!name.trim() || /^[=+@\-\s]*[=+@\-]/.test(name.trim()) || /[\r\n\t]/.test(name)) throw Error("Check the registered recipient name.");
  return name;
};

export function b2clCsv(rows: B2clRow[]) {
  return csv(
    "Invoice Number,Invoice date,Invoice Value,Place Of Supply,Applicable % of Tax Rate,Rate,Taxable Value,Cess Amount,E-Commerce GSTIN",
    rows.map((r) => [r.number, gstDate(r.date), money2(r.value), pos(r.place), "", r.rate, money2(r.taxable), "0.00", ""]),
  );
}

export function b2csCsv(rows: B2csRow[]) {
  return csv("Type,Place Of Supply,Applicable % of Tax Rate,Rate,Taxable Value,Cess Amount,E-Commerce GSTIN", rows.map((r) => ["OE", pos(r.place), "", r.rate, money2(r.taxable), "0.00", ""]));
}

export function cdnrCsv(rows: CdnrRow[]) {
  return csv(
    "GSTIN/UIN of Recipient,Receiver Name,Note Number,Note Date,Note Type,Place Of Supply,Reverse Charge,Note Supply Type,Note Value,Applicable % of Tax Rate,Rate,Taxable Value,Cess Amount",
    rows.map((r) => [r.recipient, safeName(r.name), r.number, gstDate(r.date), "C", pos(r.place), "N", b2bInvoiceType(r.supplyType), money2(r.value), "", r.rate, money2(r.taxable), "0.00"]),
  );
}

export function cdnurCsv(rows: CdnurRow[]) {
  return csv(
    "UR Type,Note Number,Note Date,Note Type,Place Of Supply,Note Value,Applicable % of Tax Rate,Rate,Taxable Value,Cess Amount",
    rows.map((r) => [r.urType, r.number, gstDate(r.date), "C", r.place ? pos(r.place) : "", money2(r.value), "", r.rate, money2(r.taxable), "0.00"]),
  );
}

/** Table 6A. Port code and shipping bill can be left blank and added on the portal later. */
export function expCsv(rows: ExpRow[]) {
  return csv(
    "Export Type,Invoice Number,Invoice date,Invoice Value,Port Code,Shipping Bill Number,Shipping Bill Date,Rate,Taxable Value,Cess Amount",
    rows.map((r) => [r.type, r.number, gstDate(r.date), money2(r.value), r.port, r.shippingBill, r.shippingDate ? gstDate(r.shippingDate) : "", r.rate, money2(r.taxable), "0.00"]),
  );
}

/** Table 8. The books can't tell nil-rated from exempt, so zero-rated sales are listed as nil-rated. */
/** Tables 11A and 11B: the value of advances before tax, by place of supply and rate. */
export function atCsv(rows: AdvanceRow[], adjusted = false) {
  return csv(
    `Place Of Supply,Applicable % of Tax Rate,Rate,Gross Advance ${adjusted ? "Adjusted" : "Received"},Cess Amount`,
    rows.map((r) => [pos(r.place), "", r.rate, money2(r.taxable), "0.00"]),
  );
}

export function exempCsv(rows: NilRow[]) {
  return csv("Description,Nil Rated Supplies,Exempted(other than nil rated/non GST supply),Non-GST Supplies", rows.map((r) => [r.description, r.amount, "0.00", "0.00"]));
}

export function docsCsv(rows: DocSeriesRow[]) {
  return csv("Nature of Document,Sr. No. From,Sr. No. To,Total Number,Cancelled", rows.map((r) => [r.nature, r.from, r.to, String(r.total), String(r.cancelled)]));
}

export const GSTR1_SECTIONS = {
  b2b: { table: "4A", title: "B2B invoices", detail: "Sales to registered customers" },
  b2cl: { table: "5", title: "B2C large", detail: "Inter-state sales to unregistered buyers over ₹1 lakh" },
  b2cs: { table: "7", title: "B2C others", detail: "Other sales to unregistered buyers, by state and rate" },
  cdnr: { table: "9B", title: "Credit notes, registered", detail: "Credit notes to registered customers" },
  exp: { table: "6A", title: "Exports", detail: "Export invoices, with IGST paid or under a LUT" },
  cdnur: { table: "9B", title: "Credit notes, unregistered", detail: "Credit notes against B2C large invoices and exports" },
  exemp: { table: "8", title: "Nil-rated and exempt", detail: "Zero-rated sales, listed as nil-rated" },
  at: { table: "11A", title: "Advances received", detail: "GST paid on advances not invoiced in the same month" },
  atadj: { table: "11B", title: "Advances adjusted", detail: "Earlier months' advances used by this month's invoices" },
  "hsn-b2b": { table: "12", title: "HSN summary, B2B", detail: "Items sold to registered customers" },
  "hsn-b2c": { table: "12", title: "HSN summary, B2C", detail: "Items sold to unregistered buyers" },
  docs: { table: "13", title: "Documents issued", detail: "Invoice and credit note number ranges" },
  b2ba: { table: "9A", title: "Amended B2B invoices", detail: "Invoices of filed months changed since" },
  b2cla: { table: "9A", title: "Amended B2C large invoices", detail: "Invoices of filed months changed since" },
  expa: { table: "9A", title: "Amended exports", detail: "Export invoices of filed months changed since, such as a shipping bill added" },
  cdnra: { table: "9C", title: "Amended credit notes, registered", detail: "Credit notes of filed months changed since" },
  cdnura: { table: "9C", title: "Amended credit notes, unregistered", detail: "Credit notes of filed months changed since" },
  b2csa: { table: "10", title: "Amended B2C others", detail: "Filed months' B2C totals, reported again with their new values" },
} as const;

/** Amendment tables: listed only in a month that has some. */
export const AMENDMENT_SECTIONS = ["b2ba", "b2cla", "expa", "cdnra", "cdnura", "b2csa"] as const;
export const isAmendmentSection = (s: string) => (AMENDMENT_SECTIONS as readonly string[]).includes(s);
export type Gstr1Section = keyof typeof GSTR1_SECTIONS;
export const isGstr1Section = (s: string): s is Gstr1Section => Object.hasOwn(GSTR1_SECTIONS, s);

export type Gstr1Report = Gstr1 & { hsnB2b: HsnRow[]; hsnB2c: HsnRow[]; at?: AdvanceRow[]; atadj?: AdvanceRow[]; amend?: Gstr1Amendments };

/** How many rows a section has, its taxable value and tax, for the overview. */
export function sectionTotals(report: Gstr1Report, section: Gstr1Section) {
  const sum = (rows: { taxable: string; igst?: string; cgst?: string; sgst?: string }[]) => ({
    taxable: money2(rows.reduce((s, r) => s.plus(r.taxable), dec(0))),
    tax: money2(rows.reduce((s, r) => s.plus(r.igst ?? 0).plus(r.cgst ?? 0).plus(r.sgst ?? 0), dec(0))),
  });
  switch (section) {
    case "b2b": return { count: new Set(report.b2b.map((r) => r.number)).size, ...sum(report.b2b) };
    case "b2cl": return { count: new Set(report.b2cl.map((r) => r.number)).size, ...sum(report.b2cl) };
    case "b2cs": return { count: report.b2cs.length, ...sum(report.b2cs) };
    case "cdnr": return { count: new Set(report.cdnr.map((r) => r.number)).size, ...sum(report.cdnr) };
    case "cdnur": return { count: new Set(report.cdnur.map((r) => r.number)).size, ...sum(report.cdnur) };
    case "exp": return { count: new Set(report.exp.map((r) => r.number)).size, ...sum(report.exp) };
    case "exemp": return { count: report.nil.filter((r) => !dec(r.amount).isZero()).length, taxable: money2(report.nil.reduce((s, r) => s.plus(r.amount), dec(0))), tax: "0.00" };
    case "at": return { count: (report.at ?? []).length, ...sum(report.at ?? []) };
    case "atadj": return { count: (report.atadj ?? []).length, ...sum(report.atadj ?? []) };
    case "hsn-b2b": return { count: report.hsnB2b.length, ...sum(report.hsnB2b) };
    case "hsn-b2c": return { count: report.hsnB2c.length, ...sum(report.hsnB2c) };
    case "docs": return { count: report.docs.reduce((s, r) => s + r.total, 0), taxable: null, tax: null };
    case "b2csa": return { count: report.amend?.b2csa.length ?? 0, ...sum(report.amend?.b2csa ?? []) };
    case "b2ba": case "b2cla": case "expa": case "cdnra": case "cdnura": {
      const rows: (Taxed & { number: string })[] = report.amend?.[section] ?? [];
      return { count: new Set(rows.map((r) => r.number)).size, ...sum(rows) };
    }
  }
}

/** The Offline Tool file for one section. Throws with a readable message if something needs fixing first. */
export function sectionCsv(report: Gstr1Report, section: Gstr1Section): string {
  switch (section) {
    case "b2b": return b2bCsv(report.b2b);
    case "b2cl": return b2clCsv(report.b2cl);
    case "b2cs": {
      const negative = report.b2cs.find((r) => dec(r.taxable).lt(0));
      if (negative) throw Error(`Credit notes for ${states[negative.place]} at ${Number(negative.rate)}% are more than this month's sales there. Adjust them in the month of the original sales.`);
      return b2csCsv(report.b2cs);
    }
    case "cdnr": return cdnrCsv(report.cdnr);
    case "cdnur": return cdnurCsv(report.cdnur);
    case "exp": return expCsv(report.exp);
    case "exemp": return exempCsv(report.nil);
    case "at": {
      const negative = (report.at ?? []).find((r) => dec(r.taxable).lt(0));
      if (negative) throw Error(`Invoices this month used more of the ${states[negative.place]} advances at ${Number(negative.rate)}% than came in. Check the adjustments.`);
      return atCsv(report.at ?? []);
    }
    case "atadj": return atCsv(report.atadj ?? [], true);
    case "hsn-b2b": return hsnCsv(report.hsnB2b);
    case "hsn-b2c": return hsnCsv(report.hsnB2c);
    case "docs": return docsCsv(report.docs);
    case "b2ba": return b2baCsv(report.amend?.b2ba ?? []);
    case "b2cla": return b2claCsv(report.amend?.b2cla ?? []);
    case "b2csa": return b2csaCsv(report.amend?.b2csa ?? []);
    case "cdnra": return cdnraCsv(report.amend?.cdnra ?? []);
    case "cdnura": return cdnuraCsv(report.amend?.cdnura ?? []);
    case "expa": return expaCsv(report.amend?.expa ?? []);
  }
}

// ───────────────────────── Amendments (tables 9A, 9C and 10) ─────────────────────────

type Amend = Gstr1Amendments;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2025-26" for a month in that financial year (April to March). */
export const gstFinancialYear = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
};

export function b2baCsv(rows: Amend["b2ba"]) {
  return csv(
    "GSTIN/UIN of Recipient,Receiver Name,Original Invoice Number,Original Invoice date,Revised Invoice Number,Revised Invoice date,Invoice Value,Place Of Supply,Reverse Charge,Applicable % of Tax Rate,Invoice Type,E-Commerce GSTIN,Rate,Taxable Value,Cess Amount",
    rows.map((r) => [r.recipient, safeName(r.name), r.originalNumber, gstDate(r.originalDate), r.number, gstDate(r.date), money2(r.gross), pos(r.place), "N", "", b2bInvoiceType(r.supplyType), "", r.rate, money2(r.taxable), "0.00"]),
  );
}

export function b2claCsv(rows: Amend["b2cla"]) {
  return csv(
    "Original Invoice Number,Original Invoice date,Original Place Of Supply,Revised Invoice Number,Revised Invoice date,Invoice Value,Applicable % of Tax Rate,Rate,Taxable Value,Cess Amount,E-Commerce GSTIN",
    rows.map((r) => [r.originalNumber, gstDate(r.originalDate), pos(r.originalPlace), r.number, gstDate(r.date), money2(r.value), "", r.rate, money2(r.taxable), "0.00", ""]),
  );
}

export function b2csaCsv(rows: Amend["b2csa"]) {
  return csv(
    "Financial Year,Original Month,Place Of Supply,Type,Rate,Applicable % of Tax Rate,Taxable Value,Cess Amount,E-Commerce GSTIN",
    rows.map((r) => [gstFinancialYear(r.month), MONTHS[Number(r.month.slice(5)) - 1], pos(r.place), "OE", r.rate, "", money2(r.taxable), "0.00", ""]),
  );
}

export function cdnraCsv(rows: Amend["cdnra"]) {
  return csv(
    "GSTIN/UIN of Recipient,Receiver Name,Original Note Number,Original Note Date,Revised Note Number,Revised Note Date,Note Type,Place Of Supply,Reverse Charge,Note Supply Type,Note Value,Applicable % of Tax Rate,Rate,Taxable Value,Cess Amount",
    rows.map((r) => [r.recipient, safeName(r.name), r.originalNumber, gstDate(r.originalDate), r.number, gstDate(r.date), "C", pos(r.place), "N", b2bInvoiceType(r.supplyType), money2(r.value), "", r.rate, money2(r.taxable), "0.00"]),
  );
}

export function cdnuraCsv(rows: Amend["cdnura"]) {
  return csv(
    "UR Type,Original Note Number,Original Note Date,Revised Note Number,Revised Note Date,Note Type,Place Of Supply,Note Value,Applicable % of Tax Rate,Rate,Taxable Value,Cess Amount",
    rows.map((r) => [r.urType, r.originalNumber, gstDate(r.originalDate), r.number, gstDate(r.date), "C", r.place && r.place !== EXPORT_PLACE ? pos(r.place) : "", money2(r.value), "", r.rate, money2(r.taxable), "0.00"]),
  );
}

export function expaCsv(rows: Amend["expa"]) {
  return csv(
    "Export Type,Original Invoice Number,Original Invoice date,Revised Invoice Number,Revised Invoice date,Invoice Value,Port Code,Shipping Bill Number,Shipping Bill Date,Rate,Taxable Value,Cess Amount",
    rows.map((r) => [r.type, r.originalNumber, gstDate(r.originalDate), r.number, gstDate(r.date), money2(r.value), r.port, r.shippingBill, r.shippingDate ? gstDate(r.shippingDate) : "", r.rate, money2(r.taxable), "0.00"]),
  );
}

// ───────────────────────── Portal JSON (Prepare Offline › Upload) ─────────────────────────

/** inv_typ in the portal JSON, from the supply type. */
const INV_TYP: Record<string, string> = { SEZWP: "SEWP", SEZWOP: "SEWOP", DEXP: "DE" };
const NIL_TYPE: Record<string, string> = {
  "Inter-State supplies to registered persons": "INTRB2B",
  "Intra-State supplies to registered persons": "INTRAB2B",
  "Inter-State supplies to unregistered persons": "INTRB2C",
  "Intra-State supplies to unregistered persons": "INTRAB2C",
};
const n = (v: string | Decimal) => Number(money2(v));
const jsonDate = (d: Date) => d.toISOString().slice(0, 10).split("-").reverse().join("-");
/** Tax heads of one rate: IGST across states, CGST + SGST within. */
const heads = (r: Taxed, inter: boolean) => (inter ? { iamt: n(r.igst) } : { camt: n(r.cgst), samt: n(r.sgst) });
const itemDetail = (r: Taxed, inter: boolean) => ({ rt: Number(dec(r.rate).toFixed(2)), txval: n(r.taxable), ...heads(r, inter), csamt: 0 });
const groupBy = <T, K extends string>(rows: T[], key: (r: T) => K) => {
  const m = new Map<K, T[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return m;
};

/**
 * GSTR-1 as the JSON the GST portal accepts under Returns › GSTR-1 › Prepare Offline › Upload.
 * Built from the same tables as the CSV files, so it is refused for the same problems.
 * Empty tables are left out. Numbers are rupees to two decimals; dates are dd-mm-yyyy.
 */
export function gstr1Json(report: Gstr1Report, supplier: string, month: string) {
  // Run every table's own checks first: a problem anywhere stops the file.
  for (const section of Object.keys(GSTR1_SECTIONS) as Gstr1Section[]) {
    if (sectionTotals(report, section).count) {
      try {
        sectionCsv(report, section);
      } catch (e) {
        throw Error(`${GSTR1_SECTIONS[section].title}: ${e instanceof Error ? e.message : "check its documents."}`);
      }
    }
  }
  const home = supplier.slice(0, 2);
  const interOf = (place: string, supplyType?: string | null) => place !== home || isSez(supplyType);
  const out: Record<string, unknown> = { gstin: supplier, fp: month.slice(5, 7) + month.slice(0, 4), version: "GST3.2.4", hash: "hash" };

  const invoices = <T extends Taxed & { number: string }>(rows: T[]) => [...groupBy(rows, (r) => r.number).values()];
  if (report.b2b.length) {
    out.b2b = [...groupBy(report.b2b, (r) => r.recipient).entries()].map(([ctin, rows]) => ({
      ctin,
      inv: invoices(rows).map((inv) => {
        const f = inv[0];
        const inter = interOf(f.place, f.supplyType);
        return { inum: f.number, idt: jsonDate(f.date), val: n(f.gross), pos: f.place, rchrg: "N", inv_typ: INV_TYP[f.supplyType ?? ""] ?? "R", itms: inv.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, inter) })) };
      }),
    }));
  }
  if (report.b2cl.length) {
    out.b2cl = [...groupBy(report.b2cl, (r) => r.place).entries()].map(([pos, rows]) => ({
      pos,
      inv: invoices(rows).map((inv) => ({ inum: inv[0].number, idt: jsonDate(inv[0].date), val: n(inv[0].value), itms: inv.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, true) })) })),
    }));
  }
  if (report.b2cs.length) {
    out.b2cs = report.b2cs.map((r) => ({ sply_ty: r.place === home ? "INTRA" : "INTER", typ: "OE", pos: r.place, ...itemDetail(r, r.place !== home) }));
  }
  if (report.cdnr.length) {
    out.cdnr = [...groupBy(report.cdnr, (r) => r.recipient).entries()].map(([ctin, rows]) => ({
      ctin,
      nt: invoices(rows).map((nt) => {
        const f = nt[0];
        const inter = interOf(f.place, f.supplyType);
        return { ntty: "C", nt_num: f.number, nt_dt: jsonDate(f.date), val: n(f.value), pos: f.place, rchrg: "N", inv_typ: INV_TYP[f.supplyType ?? ""] ?? "R", itms: nt.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, inter) })) };
      }),
    }));
  }
  if (report.cdnur.length) {
    out.cdnur = invoices(report.cdnur).map((nt) => {
      const f = nt[0];
      return { typ: f.urType, ntty: "C", nt_num: f.number, nt_dt: jsonDate(f.date), val: n(f.value), ...(f.urType === "B2CL" ? { pos: f.place } : {}), itms: nt.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, true) })) };
    });
  }
  if (report.exp.length) {
    out.exp = [...groupBy(report.exp, (r) => r.type).entries()].map(([exp_typ, rows]) => ({
      exp_typ,
      inv: invoices(rows).map((inv) => {
        const f = inv[0];
        return {
          inum: f.number, idt: jsonDate(f.date), val: n(f.value),
          ...(f.port ? { sbpcode: f.port } : {}), ...(f.shippingBill ? { sbnum: f.shippingBill } : {}), ...(f.shippingDate ? { sbdt: jsonDate(f.shippingDate) } : {}),
          itms: inv.map((r) => ({ rt: Number(dec(r.rate).toFixed(2)), txval: n(r.taxable), iamt: n(r.igst), csamt: 0 })),
        };
      }),
    }));
  }
  const advances = (rows: AdvanceRow[]) =>
    [...groupBy(rows, (r) => r.place).entries()].map(([pos, items]) => ({
      pos, sply_ty: pos === home ? "INTRA" : "INTER",
      itms: items.map((r) => ({ rt: Number(dec(r.rate).toFixed(2)), ad_amt: n(r.taxable), ...(pos === home ? { iamt: 0, camt: n(r.cgst), samt: n(r.sgst) } : { iamt: n(r.igst), camt: 0, samt: 0 }), csamt: 0 })),
    }));
  if (report.at?.length) out.at = advances(report.at);
  if (report.atadj?.length) out.txpd = advances(report.atadj);
  const nil = report.nil.filter((r) => !dec(r.amount).isZero());
  if (nil.length) out.nil = { inv: nil.map((r) => ({ sply_ty: NIL_TYPE[r.description], nil_amt: n(r.amount), expt_amt: 0, ngsup_amt: 0 })) };
  const hsn = (rows: HsnRow[]) =>
    rows.map((r, i) => {
      const service = isService(r.hsn);
      return { num: i + 1, hsn_sc: r.hsn, desc: r.description.slice(0, 30), uqc: service ? "NA" : r.unit, qty: service ? 0 : Number(dec(r.qty).toFixed(2)), rt: Number(dec(r.rate).toFixed(2)), txval: n(r.taxable), iamt: n(r.igst), camt: n(r.cgst), samt: n(r.sgst), csamt: 0 };
    });
  if (report.hsnB2b.length || report.hsnB2c.length) out.hsn = { hsn_b2b: hsn(report.hsnB2b), hsn_b2c: hsn(report.hsnB2c) };
  const a = report.amend;
  if (a?.b2ba.length) {
    out.b2ba = [...groupBy(a.b2ba, (r) => r.recipient).entries()].map(([ctin, rows]) => ({
      ctin,
      inv: invoices(rows).map((inv) => {
        const f = inv[0];
        return { oinum: f.originalNumber, oidt: jsonDate(f.originalDate), inum: f.number, idt: jsonDate(f.date), val: n(f.gross), pos: f.place, rchrg: "N", inv_typ: INV_TYP[f.supplyType ?? ""] ?? "R", itms: inv.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, interOf(f.place, f.supplyType)) })) };
      }),
    }));
  }
  if (a?.b2cla.length) {
    out.b2cla = [...groupBy(a.b2cla, (r) => r.originalPlace).entries()].map(([pos, rows]) => ({
      pos,
      inv: invoices(rows).map((inv) => ({ oinum: inv[0].originalNumber, oidt: jsonDate(inv[0].originalDate), inum: inv[0].number, idt: jsonDate(inv[0].date), val: n(inv[0].value), itms: inv.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, true) })) })),
    }));
  }
  if (a?.b2csa.length) {
    out.b2csa = [...groupBy(a.b2csa, (r) => r.month + "|" + r.place).values()].map((rows) => ({
      omon: rows[0].month.slice(5, 7) + rows[0].month.slice(0, 4), sply_ty: rows[0].place === home ? "INTRA" : "INTER", typ: "OE", pos: rows[0].place,
      itms: rows.map((r) => itemDetail(r, r.place !== home)),
    }));
  }
  if (a?.cdnra.length) {
    out.cdnra = [...groupBy(a.cdnra, (r) => r.recipient).entries()].map(([ctin, rows]) => ({
      ctin,
      nt: invoices(rows).map((nt) => {
        const f = nt[0];
        return { ntty: "C", ont_num: f.originalNumber, ont_dt: jsonDate(f.originalDate), nt_num: f.number, nt_dt: jsonDate(f.date), val: n(f.value), pos: f.place, rchrg: "N", inv_typ: INV_TYP[f.supplyType ?? ""] ?? "R", itms: nt.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, interOf(f.place, f.supplyType)) })) };
      }),
    }));
  }
  if (a?.cdnura.length) {
    out.cdnura = invoices(a.cdnura).map((nt) => {
      const f = nt[0];
      return { typ: f.urType, ntty: "C", ont_num: f.originalNumber, ont_dt: jsonDate(f.originalDate), nt_num: f.number, nt_dt: jsonDate(f.date), val: n(f.value), ...(f.urType === "B2CL" ? { pos: f.place } : {}), itms: nt.map((r, i) => ({ num: i + 1, itm_det: itemDetail(r, true) })) };
    });
  }
  if (a?.expa.length) {
    out.expa = [...groupBy(a.expa, (r) => r.type).entries()].map(([exp_typ, rows]) => ({
      exp_typ,
      inv: invoices(rows).map((inv) => {
        const f = inv[0];
        return {
          oinum: f.originalNumber, oidt: jsonDate(f.originalDate), inum: f.number, idt: jsonDate(f.date), val: n(f.value),
          ...(f.port ? { sbpcode: f.port } : {}), ...(f.shippingBill ? { sbnum: f.shippingBill } : {}), ...(f.shippingDate ? { sbdt: jsonDate(f.shippingDate) } : {}),
          itms: inv.map((r) => ({ rt: Number(dec(r.rate).toFixed(2)), txval: n(r.taxable), iamt: n(r.igst), csamt: 0 })),
        };
      }),
    }));
  }
  if (report.docs.length) {
    out.doc_issue = {
      doc_det: [...groupBy(report.docs, (r) => r.nature).entries()].map(([nature, rows]) => ({
        doc_num: nature === NATURE.CREDIT_NOTE ? 5 : 1,
        docs: rows.map((r, i) => ({ num: i + 1, from: r.from, to: r.to, totnum: r.total, cancel: r.cancelled, net_issue: r.total - r.cancelled })),
      })),
    };
  }
  return out;
}
