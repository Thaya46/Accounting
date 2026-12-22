/**
 * Reading a GSTR-2B JSON file from the GST portal and matching its invoices to the bills in the books.
 * Pure functions: the service loads the data, these decide.
 */
import { dec, money2, type Decimal } from "@/lib/money";

/** IMPG: goods imported from abroad; IMPGSZ (IMPGSEZ on the portal): goods from a unit in an SEZ. Both come from bills of entry. */
export type Gstr2bSection = "B2B" | "B2BA" | "CDNR" | "CDNRA" | "IMPG" | "IMPGSZ";
export const isImportSection = (s: string) => s === "IMPG" || s === "IMPGSZ";
export type Parsed2bRow = {
  section: Gstr2bSection; supplierGstin: string; supplierName: string; number: string; date: string; noteType: string | null;
  value: string; taxable: string; igst: string; cgst: string; sgst: string; cess: string;
  placeOfSupply: string | null; reverseCharge: boolean; itcAvailable: boolean; reason: string | null; supplierPeriod: string | null;
};
export type Parsed2b = { gstin: string | null; period: string | null; generatedOn: string | null; rows: Parsed2bRow[] };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const amount = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
};
/** "24-11-2026" → "2026-11-24" */
export function portalDate(v: unknown): string | null {
  const m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(str(v));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
/** "112026" → "2026-11" */
export function portalPeriod(v: unknown): string | null {
  const m = /^(0[1-9]|1[0-2])(\d{4})$/.exec(str(v));
  return m ? `${m[2]}-${m[1]}` : null;
}

/** Finds the object holding `docdata`, however deeply the download wraps it. */
function findStatement(v: unknown, depth = 0): Obj | null {
  if (!isObj(v) || depth > 6) return null;
  if (isObj(v.docdata)) return v;
  for (const child of Object.values(v)) {
    const found = findStatement(child, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Totals from the document itself, or from its rate-wise items when the file only has those. */
function totals(doc: Obj) {
  const items = Array.isArray(doc.items) ? doc.items.filter(isObj) : Array.isArray(doc.itms) ? doc.itms.filter(isObj).map((i) => (isObj(i.itm_det) ? i.itm_det : i)) : [];
  const pick = (key: string) => (doc[key] !== undefined ? amount(doc[key]) : items.reduce((s, i) => s + amount(i[key]), 0));
  return { taxable: pick("txval"), igst: pick("igst"), cgst: pick("cgst"), sgst: pick("sgst"), cess: pick("cess") };
}

export class Gstr2bFileError extends Error {}

export function parseGstr2b(json: unknown): Parsed2b {
  const statement = findStatement(json);
  if (!statement) throw new Gstr2bFileError("This doesn't look like a GSTR-2B JSON file. Download it from the GST portal: Returns → GSTR-2B → Download JSON.");
  const docdata = statement.docdata as Obj;
  const rows: Parsed2bRow[] = [];
  const sections: [Gstr2bSection, string, string, string][] = [["B2B", "b2b", "inv", "inum"], ["B2BA", "b2ba", "inv", "inum"], ["CDNR", "cdnr", "nt", "ntnum"], ["CDNRA", "cdnra", "nt", "ntnum"]];
  for (const [section, key, list, numberKey] of sections) {
    const suppliers = Array.isArray(docdata[key]) ? (docdata[key] as unknown[]).filter(isObj) : [];
    for (const supplier of suppliers) {
      const gstin = str(supplier.ctin).toUpperCase();
      const docs = Array.isArray(supplier[list]) ? (supplier[list] as unknown[]).filter(isObj) : [];
      for (const doc of docs) {
        const date = portalDate(doc.dt ?? doc.idt ?? doc.ntdt);
        const number = str(doc[numberKey] ?? doc.inum);
        if (!gstin || !number || !date) continue;
        const t = totals(doc);
        const value = doc.val !== undefined ? amount(doc.val) : t.taxable + t.igst + t.cgst + t.sgst + t.cess;
        rows.push({
          section, supplierGstin: gstin.slice(0, 15), supplierName: str(supplier.trdnm).slice(0, 160) || gstin, number: number.slice(0, 20), date,
          noteType: section.startsWith("CDN") ? str(doc.typ).slice(0, 1).toUpperCase() || null : null,
          value: money2(value), taxable: money2(t.taxable), igst: money2(t.igst), cgst: money2(t.cgst), sgst: money2(t.sgst), cess: money2(t.cess),
          placeOfSupply: /^\d{2}$/.test(str(doc.pos)) ? str(doc.pos) : null,
          reverseCharge: str(doc.rev).toUpperCase() === "Y",
          itcAvailable: str(doc.itcavl ?? doc.itc_avl ?? "Y").toUpperCase() !== "N",
          reason: str(doc.rsn).slice(0, 40) || null,
          supplierPeriod: /^\d{6}$/.test(str(supplier.supprd)) ? str(supplier.supprd) : null,
        });
      }
    }
  }
  // Imports of goods: bills of entry, listed flat (IMPG) or under the SEZ unit that supplied them (IMPGSEZ). The port code goes in `reason`.
  const boe = (section: Gstr2bSection, doc: Obj, gstin: string, name: string) => {
    const number = str(doc.boenum).replace(/\D/g, "");
    const date = portalDate(doc.boedt);
    if (!number || !date) return;
    const port = str(doc.portcode).toUpperCase().slice(0, 6);
    const t = { taxable: amount(doc.txval), igst: amount(doc.igst), cess: amount(doc.cess) };
    rows.push({
      section, supplierGstin: gstin.slice(0, 15), supplierName: (name || `Imports${port ? " · port " + port : ""}`).slice(0, 160), number: number.slice(0, 20), date, noteType: null,
      value: money2(t.taxable + t.igst + t.cess), taxable: money2(t.taxable), igst: money2(t.igst), cgst: "0.00", sgst: "0.00", cess: money2(t.cess),
      placeOfSupply: null, reverseCharge: false, itcAvailable: true, reason: port || null, supplierPeriod: null,
    });
  };
  for (const doc of (Array.isArray(docdata.impg) ? docdata.impg : []).filter(isObj)) boe("IMPG", doc, "", "");
  for (const unit of (Array.isArray(docdata.impgsez) ? docdata.impgsez : []).filter(isObj)) {
    const gstin = str(unit.ctin).toUpperCase();
    for (const doc of (Array.isArray(unit.boe) ? unit.boe : []).filter(isObj)) boe("IMPGSZ", doc, gstin, str(unit.trdnm));
  }
  return { gstin: str(statement.gstin).toUpperCase() || null, period: portalPeriod(statement.rtnprd), generatedOn: portalDate(statement.gendt), rows };
}

/** "INV/0042", "inv-42" and "INV 42" are the same bill: compare letters and numbers, ignoring separators and leading zeros. */
export function docKey(number: string): string {
  return (number.toUpperCase().match(/[A-Z]+|\d+/g) ?? []).map((t) => (/^\d+$/.test(t) ? String(Number(t)) : t)).join("");
}

export type BookDoc = { id: string; kind: "PURCHASE" | "DEBIT_NOTE" | "BILL_OF_ENTRY"; supplierGstin: string; supplierName: string; number: string; date: string; taxable: string; tax: string };
export type RowForMatch = Parsed2bRow & { id: string; linkedTransactionId: string | null };
export type MatchState = "matched" | "differs" | "probable" | "missing";
export type MatchResult = { row: RowForMatch; state: MatchState; book: BookDoc | null; taxableDiff: string; taxDiff: string; dateDiffers: boolean };

const TOLERANCE = dec(1);
const taxOf = (r: { igst: string; cgst: string; sgst: string; cess: string }) => dec(r.igst).plus(r.cgst).plus(r.sgst).plus(r.cess);
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

/**
 * Matches each 2B row to a bill: by a hand-made link first, then by supplier GSTIN and bill number.
 * A supplier's credit note is matched to our debit note by amount. Anything else with the same supplier,
 * the same taxable value and a date within a few days is offered as a probable match.
 */
export function matchRows(rows: RowForMatch[], books: BookDoc[]): MatchResult[] {
  const byId = new Map(books.map((b) => [b.id, b]));
  const byKey = new Map<string, BookDoc>();
  for (const b of books) if (b.kind !== "DEBIT_NOTE") byKey.set(`${b.kind}|${b.supplierGstin}|${docKey(b.number)}`, b);
  const kindOf = (row: RowForMatch) => (isImportSection(row.section) ? "BILL_OF_ENTRY" : "PURCHASE");
  const used = new Set<string>();
  const results: MatchResult[] = rows.map((row) => {
    const note = row.section.startsWith("CDN");
    let book = row.linkedTransactionId ? byId.get(row.linkedTransactionId) ?? null : null;
    if (!book && !note) {
      const found = byKey.get(`${kindOf(row)}|${row.supplierGstin}|${docKey(row.number)}`);
      if (found && !used.has(found.id)) book = found;
    }
    if (book) used.add(book.id);
    return { row, state: "missing" as MatchState, book, taxableDiff: "0.00", taxDiff: "0.00", dateDiffers: false };
  });
  // Credit notes and leftovers: same supplier and taxable value.
  for (const r of results) {
    if (r.book) continue;
    const note = r.row.section.startsWith("CDN");
    const candidate = books.find((b) => !used.has(b.id) && b.supplierGstin === r.row.supplierGstin && (note ? b.kind === "DEBIT_NOTE" && r.row.noteType === "C" : b.kind === kindOf(r.row))
      && dec(b.taxable).minus(r.row.taxable).abs().lte(TOLERANCE) && (note || days(b.date, r.row.date) <= 3));
    if (candidate) {
      used.add(candidate.id);
      r.book = candidate;
      r.state = note ? "matched" : "probable";
    }
  }
  for (const r of results) {
    if (!r.book) continue;
    const taxableDiff = dec(r.row.taxable).minus(r.book.taxable);
    const taxDiff = taxOf(r.row).minus(r.book.tax);
    r.taxableDiff = money2(taxableDiff);
    r.taxDiff = money2(taxDiff);
    r.dateDiffers = r.row.date !== r.book.date;
    if (r.state !== "probable") r.state = taxableDiff.abs().lte(TOLERANCE) && taxDiff.abs().lte(TOLERANCE) ? "matched" : "differs";
  }
  return results;
}

export function rowTax(r: { igst: string; cgst: string; sgst: string; cess: string }): Decimal {
  return taxOf(r);
}
