/**
 * GSTR-1 amendments (tables 9A, 9C and 10), worked out by comparing what was reported in
 * filed GSTR-1s with the books now. Pure functions: the queries live in gst-register.ts.
 *
 * When a GSTR-1 is marked as filed, a snapshot of what it reported is kept. In the next
 * month's GSTR-1:
 * - an invoice or note of a filed month that has changed since is reported as an amendment
 *   (B2BA, B2CLA, EXPA, CDNRA, CDNURA), with the values it has now;
 * - B2C (small) totals of a filed month that have changed are reported again (B2CSA);
 * - an invoice or note dated in a filed month that wasn't reported is reported in the
 *   month's own tables with its original date;
 * - a document reported earlier that has since been cancelled, or moved to another table,
 *   is listed to be dealt with by hand: the portal can't reliably amend an invoice to zero,
 *   so a credit note is the safe way.
 * Corrections are allowed until 30 November after the financial year (section 37(3)): the
 * October GSTR-1, due on 11 November, is the last one that can carry them.
 */
import { dec, money2, type Decimal } from "@/lib/money";
import { buildGstr1, type B2csRow, type Gstr1, type Gstr1Doc } from "./gstr1";
import { isSez } from "./gst-india";

type Taxed = { rate: string; taxable: string; cgst: string; sgst: string; igst: string };
type DocSection = "b2b" | "b2cl" | "exp" | "cdnr" | "cdnur";

/** One document as reported. */
export type SnapDoc = {
  key: string;
  /** The month the document's date falls in: the GSTR-1 it belongs to. */
  month: string;
  section: DocSection;
  number: string;
  date: string;
  value: string;
  place: string;
  recipient?: string;
  name?: string;
  supplyType?: string | null;
  urType?: string;
  expType?: string;
  port?: string;
  shippingBill?: string;
  shippingDate?: string | null;
  rows: Taxed[];
  /** Listed to be dealt with by hand when it was cancelled or moved: not raised again. */
  dropped?: boolean;
};

/** What a filed GSTR-1 reported. */
export type Gstr1Snapshot = {
  version: 1;
  month: string;
  docs: SnapDoc[];
  /** Table 7 by month: the month's own, and revised totals of earlier months (B2CSA). */
  b2cs: Record<string, B2csRow[]>;
  /** Earlier months' documents as amended in this return, and those dealt with by hand. */
  amended: SnapDoc[];
  /** What it added to GSTR-3B table 3.1. */
  out: { taxable: string; nil: string; zeroRated: { taxable: string; igst: string }; output: { igst: string; cgst: string; sgst: string } };
};

type Original = { originalNumber: string; originalDate: Date };
export type B2baRow = Taxed & Original & { recipient: string; name: string; number: string; date: Date; place: string; gross: string; supplyType?: string | null };
export type B2claRow = Taxed & Original & { originalPlace: string; number: string; date: Date; value: string; place: string };
export type B2csaRow = Taxed & { month: string; place: string };
export type CdnraRow = Taxed & Original & { recipient: string; name: string; number: string; date: Date; value: string; place: string; supplyType?: string | null };
export type CdnuraRow = Taxed & Original & { urType: string; number: string; date: Date; value: string; place: string };
export type ExpaRow = Taxed & Original & { type: "WPAY" | "WOPAY"; number: string; date: Date; value: string; port: string; shippingBill: string; shippingDate: Date | null };

export type Gstr1Attention = { key: string; section: DocSection; month: string; number: string; message: string };
export type Gstr1Amendments = {
  b2ba: B2baRow[]; b2cla: B2claRow[]; b2csa: B2csaRow[]; cdnra: CdnraRow[]; cdnura: CdnuraRow[]; expa: ExpaRow[];
  /** The full table 7 of each month with a B2CSA row, as it is now. */
  b2csNow: Record<string, B2csRow[]>;
  /** Documents of filed months reported for the first time in this return. */
  late: { month: string; number: string }[];
  /** Filed documents cancelled and issued again under a new number: reported as an amendment of the original. */
  replaced: { key: string; section: DocSection; month: string; number: string; by: string }[];
  attention: Gstr1Attention[];
  /** What the amendments change in GSTR-3B 3.1(a) and (b), by head; late documents are in the month's own figures. */
  delta: { taxable: string; zeroRated: string; /** The part of igst that is on zero-rated supplies. */ zeroIgst: string; igst: string; cgst: string; sgst: string };
};

export const emptyAmendments = (): Gstr1Amendments => ({ b2ba: [], b2cla: [], b2csa: [], cdnra: [], cdnura: [], expa: [], b2csNow: {}, late: [], replaced: [], attention: [], delta: { taxable: "0.00", zeroRated: "0.00", zeroIgst: "0.00", igst: "0.00", cgst: "0.00", sgst: "0.00" } });

const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthOf = (d: Date | string) => (typeof d === "string" ? d : iso(d)).slice(0, 7);
const taxed = (r: Taxed): Taxed => ({ rate: dec(r.rate).toFixed(2), taxable: money2(r.taxable), cgst: money2(r.cgst), sgst: money2(r.sgst), igst: money2(r.igst) });
const keyOf = (kind: "SALES" | "CREDIT_NOTE", number: string) => kind + "|" + number;

/** The documents in a month's GSTR-1 tables 4, 5, 6A and 9B, one entry per document. */
export function snapDocs(g: Pick<Gstr1, "b2b" | "b2cl" | "exp" | "cdnr" | "cdnur">): SnapDoc[] {
  const out = new Map<string, SnapDoc>();
  const add = (section: DocSection, kind: "SALES" | "CREDIT_NOTE", r: Taxed & { number: string; date: Date }, base: Omit<SnapDoc, "key" | "month" | "section" | "number" | "date" | "rows">) => {
    const key = keyOf(kind, r.number);
    const d = out.get(key) ?? { key, month: monthOf(r.date), section, number: r.number, date: iso(r.date), ...base, rows: [] };
    d.rows.push(taxed(r));
    out.set(key, d);
  };
  for (const r of g.b2b) add("b2b", "SALES", r, { value: money2(r.gross), place: r.place, recipient: r.recipient, name: r.name, supplyType: r.supplyType ?? null });
  for (const r of g.b2cl) add("b2cl", "SALES", r, { value: money2(r.value), place: r.place });
  for (const r of g.exp) add("exp", "SALES", r, { value: money2(r.value), place: "96", expType: r.type, port: r.port, shippingBill: r.shippingBill, shippingDate: r.shippingDate ? iso(r.shippingDate) : null });
  for (const r of g.cdnr) add("cdnr", "CREDIT_NOTE", r, { value: money2(r.value), place: r.place, recipient: r.recipient, name: r.name, supplyType: r.supplyType ?? null });
  for (const r of g.cdnur) add("cdnur", "CREDIT_NOTE", r, { value: money2(r.value), place: r.place, urType: r.urType });
  for (const d of out.values()) d.rows.sort((a, b) => dec(a.rate).cmp(dec(b.rate)));
  return [...out.values()];
}

/** A filed month as last reported: its documents and B2C totals, with later amendments laid over them. */
export function reportedMonth(filings: Gstr1Snapshot[], month: string) {
  const docs = new Map<string, SnapDoc>();
  let b2cs: B2csRow[] = [];
  for (const f of [...filings].sort((a, b) => a.month.localeCompare(b.month))) {
    for (const d of [...f.docs, ...f.amended]) if (d.month === month) docs.set(d.key, d);
    if (f.b2cs[month]) b2cs = f.b2cs[month];
  }
  return { docs, b2cs };
}

const comparable = (d: SnapDoc) => JSON.stringify([d.section, d.value, d.place, d.recipient ?? "", d.name ?? "", d.date, d.supplyType ?? "", d.urType ?? "", d.expType ?? "", d.port ?? "", d.shippingBill ?? "", d.shippingDate ?? "", d.rows]);
const sumRows = (rows: Taxed[]) => rows.reduce((s, r) => ({ taxable: s.taxable.plus(r.taxable), igst: s.igst.plus(r.igst), cgst: s.cgst.plus(r.cgst), sgst: s.sgst.plus(r.sgst) }), { taxable: dec(0), igst: dec(0), cgst: dec(0), sgst: dec(0) });

/** The last GSTR-1 month that can still carry corrections to a month: October after its financial year. */
export function lastAmendingMonth(month: string) {
  const [y, m] = month.split("-").map(Number);
  return `${m >= 4 ? y + 1 : y}-10`;
}

/**
 * Amendments to report in `month`'s GSTR-1, comparing each filed earlier month with the books now.
 * `current` holds each filed month's documents as they are now; `filings` every filed snapshot.
 * Returns the amendments and the earlier months' documents to add to this month's tables.
 */
export function amendments(month: string, supplier: string, filings: Gstr1Snapshot[], current: Map<string, Gstr1Doc[]>): { amend: Gstr1Amendments; late: Gstr1Doc[] } {
  const amend = emptyAmendments();
  const late: Gstr1Doc[] = [];
  const delta = { taxable: dec(0), zeroRated: dec(0), zeroIgst: dec(0), igst: dec(0), cgst: dec(0), sgst: dec(0) };
  const addDelta = (rows: Taxed[], sign: number, zeroRated: boolean) => {
    const s = sumRows(rows);
    (zeroRated ? ["zeroRated", "zeroIgst", "igst"] as const : ["taxable", "igst", "cgst", "sgst"] as const).forEach((k) => {
      const v = k === "zeroRated" ? s.taxable : k === "zeroIgst" ? s.igst : s[k];
      delta[k] = delta[k].plus(v.times(sign));
    });
  };
  const filedMonths = [...new Set(filings.map((f) => f.month))].filter((m) => m < month && month <= lastAmendingMonth(m)).sort();

  for (const m of filedMonths) {
    const docs = current.get(m) ?? [];
    const g = buildGstr1(docs, supplier);
    const now = new Map(snapDocs(g).map((d) => [d.key, d]));
    const before = reportedMonth(filings, m);

    // Reported documents since cancelled, and documents not reported before. A cancelled one and a new one that can only be
    // its replacement (same table, same customer or place, and the only such pair) become an amendment with a new number.
    const gone = [...before.docs.values()].filter((b) => !now.has(b.key) && !b.dropped && !docs.some((x) => keyOf(x.kind, x.number) === b.key && x.status === "POSTED"));
    const fresh = [...now.values()].filter((d) => !before.docs.has(d.key));
    const pairs = new Map<string, SnapDoc>();
    for (const b of gone) {
      const like = (x: SnapDoc, y: SnapDoc) => x.section === y.section && x.recipient === y.recipient && x.place === y.place && x.expType === y.expType && x.urType === y.urType;
      const options = fresh.filter((d) => like(b, d));
      if (options.length === 1 && gone.filter((g) => like(g, options[0])).length === 1) pairs.set(options[0].key, b);
    }

    for (const [key, d] of now) {
      const paired = pairs.get(key);
      const b = paired ?? before.docs.get(key);
      const signOf = d.section === "cdnr" || d.section === "cdnur" ? -1 : 1;
      const zero = d.section === "exp" || (d.section === "cdnur" && d.urType !== "B2CL") || isSez(d.supplyType);
      // Dealt with by hand once already: left alone.
      if (b?.dropped) continue;
      if (!b) {
        // Not reported before: it goes in this month's own tables, with its own date.
        const doc = docs.find((x) => keyOf(x.kind, x.number) === key);
        if (doc) {
          late.push(doc);
          amend.late.push({ month: m, number: d.number });
        }
        continue;
      }
      if (paired) amend.replaced.push({ key: paired.key, section: paired.section, month: m, number: paired.number, by: d.number });
      else if (comparable(b) === comparable(d)) continue;
      if (b.section !== d.section) {
        amend.attention.push({ key, section: b.section, month: m, number: d.number, message: `was reported in ${TABLE[b.section]} and now belongs in ${TABLE[d.section]}. The portal has no amendment for that: issue a credit note against it and a fresh invoice, or ask your tax advisor.` });
        continue;
      }
      if ((d.section === "b2cl" && b.place !== d.place) || (d.section === "exp" && b.expType !== d.expType) || (d.section === "cdnur" && b.urType !== d.urType)) {
        amend.attention.push({ key, section: b.section, month: m, number: d.number, message: `changed its ${d.section === "b2cl" ? "place of supply" : "export type"}, which an amendment can't change. Issue a credit note against it and a fresh invoice.` });
        continue;
      }
      const original = { originalNumber: b.number, originalDate: new Date(b.date + "T00:00:00Z") };
      const date = new Date(d.date + "T00:00:00Z");
      for (const r of d.rows) {
        if (d.section === "b2b") amend.b2ba.push({ ...r, ...original, recipient: d.recipient!, name: d.name ?? "", number: d.number, date, place: d.place, gross: d.value, supplyType: d.supplyType ?? null });
        if (d.section === "b2cl") amend.b2cla.push({ ...r, ...original, originalPlace: b.place, number: d.number, date, value: d.value, place: d.place });
        if (d.section === "exp") amend.expa.push({ ...r, ...original, type: (d.expType ?? "WOPAY") as "WPAY" | "WOPAY", number: d.number, date, value: d.value, port: d.port ?? "", shippingBill: d.shippingBill ?? "", shippingDate: d.shippingDate ? new Date(d.shippingDate + "T00:00:00Z") : null });
        if (d.section === "cdnr") amend.cdnra.push({ ...r, ...original, recipient: d.recipient!, name: d.name ?? "", number: d.number, date, value: d.value, place: d.place, supplyType: d.supplyType ?? null });
        if (d.section === "cdnur") amend.cdnura.push({ ...r, ...original, urType: d.urType ?? "B2CL", number: d.number, date, value: d.value, place: d.place });
      }
      addDelta(d.rows, signOf, zero);
      addDelta(b.rows, -signOf, zero);
    }
    const replaced = new Set([...pairs.values()].map((b) => b.key));
    for (const [key, b] of before.docs) {
      if (now.has(key) || b.dropped || replaced.has(key)) continue;
      const moved = docs.some((x) => keyOf(x.kind, x.number) === key && x.status === "POSTED");
      amend.attention.push({
        key, section: b.section, month: m, number: b.number,
        message: moved
          ? `was reported in ${TABLE[b.section]} but no longer belongs there (its customer, place of supply or date changed). Issue a credit note against it and a fresh invoice, or ask your tax advisor.`
          : `was reported in ${TABLE[b.section]} and has since been cancelled. The portal doesn't reliably accept amending an invoice to zero: issue a credit note instead. (If you issued it again under a new number, BIZACC reports that as an amendment when it can tell which one it is: one new document to the same customer in the same month.)`,
      });
    }

    // Table 7: the month's totals by place and rate, reported again where they changed.
    const was = new Map(before.b2cs.map((r) => [r.place + "|" + dec(r.rate).toFixed(2), r]));
    const is = new Map(g.b2cs.map((r) => [r.place + "|" + dec(r.rate).toFixed(2), r]));
    for (const k of [...new Set([...was.keys(), ...is.keys()])].sort()) {
      const a = was.get(k), b = is.get(k);
      const [place, rate] = k.split("|");
      const zeroRow = { place, rate, taxable: "0.00", cgst: "0.00", sgst: "0.00", igst: "0.00" };
      const nowRow = taxed(b ?? zeroRow), thenRow = taxed(a ?? zeroRow);
      if (JSON.stringify(nowRow) === JSON.stringify(thenRow)) continue;
      amend.b2csa.push({ month: m, place, ...nowRow });
      amend.b2csNow[m] = g.b2cs;
      addDelta([nowRow], 1, false);
      addDelta([thenRow], -1, false);
    }
  }
  amend.delta = { taxable: money2(delta.taxable), zeroRated: money2(delta.zeroRated), zeroIgst: money2(delta.zeroIgst), igst: money2(delta.igst), cgst: money2(delta.cgst), sgst: money2(delta.sgst) };
  return { amend, late };
}

const TABLE: Record<DocSection, string> = { b2b: "B2B (4A)", b2cl: "B2C large (5)", exp: "exports (6A)", cdnr: "credit notes, registered (9B)", cdnur: "credit notes, unregistered (9B)" };

/** The snapshot kept when a month's GSTR-1 is marked as filed. */
export function snapshotOf(month: string, report: Gstr1 & { amend?: Gstr1Amendments }, out: Gstr1Snapshot["out"]): Gstr1Snapshot {
  const a = report.amend;
  const amended: SnapDoc[] = [];
  if (a) {
    const revised = snapDocs({
      b2b: a.b2ba.map((r) => ({ ...r, supplier: "", exempt: "0" })),
      b2cl: a.b2cla, exp: a.expa, cdnr: a.cdnra, cdnur: a.cdnura,
    });
    // Amended documents keep their original month.
    for (const d of revised) amended.push(d);
    for (const x of [...a.attention, ...a.replaced]) amended.push({ key: x.key, month: x.month, section: x.section, number: x.number, date: "", value: "0.00", place: "", rows: [], dropped: true });
  }
  // Months whose B2C totals were amended are kept whole, as they are now.
  const b2cs: Record<string, B2csRow[]> = { ...(a?.b2csNow ?? {}), [month]: report.b2cs };
  return { version: 1, month, docs: snapDocs(report), b2cs, amended, out };
}

export type { Decimal };
