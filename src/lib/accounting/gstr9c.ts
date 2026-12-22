/**
 * GSTR-9C, the reconciliation statement (self-certified, for aggregate turnover over ₹5 crore),
 * for FY 2025-26 onwards as GSTN's offline tool lays it out. It sets the books against the
 * annual return:
 * - table 5: turnover in the audited accounts, adjusted to the turnover in GSTR-9;
 * - table 7: that turnover less exempt, zero-rated and reverse-charge supplies, against the taxable turnover;
 * - table 9: tax by rate from the books, against the tax declared in the GSTR-3Bs (or GSTR-9);
 * - table 12: credit in the accounts, against the credit claimed.
 * The books give the starting figures; adjustments and reasons come from the person filing and are
 * kept per year. Table 14 (credit by expense head) is optional from 2025-26 and isn't prepared here.
 */
import { dec, money2, type Decimal } from "@/lib/money";
import { prisma } from "@/lib/db";
import { fyLabel, gstr9Report, type Gstr9Report } from "./gstr9";
import type { Registration } from "./gst-register";

/** Table 5 adjustments: + adds to turnover, − takes off, ± either way (enter a negative amount to take off). */
export const T5_ADJUSTMENTS = [
  ["5B", "Unbilled revenue at the beginning of the financial year", "+"],
  ["5C", "Unadjusted advances at the end of the financial year", "+"],
  ["5D", "Deemed supply under Schedule I", "+"],
  ["5E", "Credit notes issued after the end of the financial year but reflected in the annual return", "+"],
  ["5F", "Trade discounts in the audited accounts that aren't allowed under GST", "+"],
  ["5H", "Unbilled revenue at the end of the financial year", "−"],
  ["5I", "Unadjusted advances at the beginning of the financial year", "−"],
  ["5J", "Credit notes in the audited accounts that aren't allowed under GST", "−"],
  ["5K", "Supplies of goods by SEZ units to DTA units", "−"],
  ["5L", "Turnover for the period under the composition scheme", "−"],
  ["5M", "Adjustments under section 15 and its rules", "±"],
  ["5N", "Foreign exchange differences", "±"],
  ["5O", "Other adjustments", "±"],
] as const;

export const GSTR9C_AMOUNT_KEYS = ["5A", ...T5_ADJUSTMENTS.map(([k]) => k), "5Q", "7D1", "12A", "12B", "12C", "12E"] as const;
export const GSTR9C_REASON_KEYS = ["r6", "r8", "r10", "r13"] as const;
export type Gstr9cEntries = Partial<Record<(typeof GSTR9C_AMOUNT_KEYS)[number] | (typeof GSTR9C_REASON_KEYS)[number], string>>;

/** Table 9 rows by rate, as the tool letters them. */
const RATE_ROW: Record<string, string> = { "5.00": "9A", "6.00": "9B1", "12.00": "9C", "18.00": "9E", "28.00": "9G", "40.00": "9H1", "3.00": "9I", "0.25": "9J", "0.10": "9K" };

type Heads = { igst: string; cgst: string; sgst: string };
/** What the year's filed GSTR-3Bs declared: output tax (with reverse charge) and net credit. */
export type FiledYear = { returns: number; /** Months of the year the filed returns cover. */ months: number; output: Heads; credit: Heads };

export type Line = { row: string; description: string; value: string; total?: boolean; source?: string; key?: string; sign?: string };
export type TaxLine = { row: string; description: string; taxable: string | null; igst: string; cgst: string; sgst: string; total?: boolean; source?: string };

const amount = (v: string | undefined) => (v && /^-?\d+(\.\d{1,2})?$/.test(v.trim()) ? dec(v.trim()) : null);
const heads = (h: Heads) => dec(h.igst).plus(h.cgst).plus(h.sgst);

export function buildGstr9c(r9: Pick<Gstr9Report, "turnover" | "rates" | "reverseCharge" | "untaxed" | "netCredit" | "table9">, filed: FiledYear | null, entries: Gstr9cEntries) {
  // Table 5
  const a5 = amount(entries["5A"]) ?? dec(r9.turnover);
  let p5 = a5;
  const t5: Line[] = [{ row: "5A", description: "Turnover (including exports) in the audited accounts for this State", value: money2(a5), key: "5A", source: entries["5A"] ? "Entered" : "Books: GSTR-9 turnover; enter the audited figure" }];
  for (const [key, description, sign] of T5_ADJUSTMENTS) {
    const v = amount(entries[key]) ?? dec(0);
    p5 = p5.plus(sign === "−" ? v.abs().neg() : sign === "+" ? v.abs() : v);
    t5.push({ row: key, description, value: money2(v), key, sign });
  }
  const q5 = amount(entries["5Q"]) ?? dec(r9.turnover);
  t5.push(
    { row: "5P", description: "Annual turnover after adjustments", value: money2(p5), total: true },
    { row: "5Q", description: "Turnover declared in the annual return (GSTR-9)", value: money2(q5), key: "5Q", source: entries["5Q"] ? "Entered" : "GSTR-9 from the books" },
    { row: "5R", description: "Unreconciled turnover (Q − P)", value: money2(q5.minus(p5)), total: true },
  );

  // Table 7
  const b7 = dec(r9.untaxed.exempt), c7 = dec(r9.untaxed.zeroRated), d7 = dec(0), d17 = amount(entries["7D1"]) ?? dec(0);
  const e7 = p5.minus(b7).minus(c7).minus(d7).minus(d17);
  const f7 = r9.rates.reduce((s, r) => s.plus(r.taxable), dec(0));
  const t7: Line[] = [
    { row: "7A", description: "Annual turnover after adjustments (5P)", value: money2(p5) },
    { row: "7B", description: "Exempted, nil-rated, non-GST and no-supply turnover", value: money2(b7), source: "Books" },
    { row: "7C", description: "Zero-rated supplies without payment of tax", value: money2(c7), source: "Books" },
    { row: "7D", description: "Supplies on which the recipient pays tax on reverse charge", value: money2(d7), source: "None in the books" },
    { row: "7D1", description: "Supplies on which an e-commerce operator pays tax (section 9(5))", value: money2(d17), key: "7D1" },
    { row: "7E", description: "Taxable turnover after adjustments (A − B − C − D − D1)", value: money2(e7), total: true },
    { row: "7F", description: "Taxable turnover by the liability declared in GSTR-9", value: money2(f7), source: "Books, by rate" },
    { row: "7G", description: "Unreconciled taxable turnover (F − E)", value: money2(f7.minus(e7)), total: true },
  ];

  // Table 9
  const p9 = { taxable: dec(0), igst: dec(0), cgst: dec(0), sgst: dec(0) };
  const t9: TaxLine[] = [];
  const addTax = (row: string, description: string, x: { taxable: string; igst: string; cgst: string; sgst: string }) => {
    t9.push({ row, description, taxable: money2(x.taxable), igst: money2(x.igst), cgst: money2(x.cgst), sgst: money2(x.sgst) });
    p9.taxable = p9.taxable.plus(x.taxable); p9.igst = p9.igst.plus(x.igst); p9.cgst = p9.cgst.plus(x.cgst); p9.sgst = p9.sgst.plus(x.sgst);
  };
  for (const r of r9.rates) addTax(RATE_ROW[r.rate] ?? "9K1", `${Number(r.rate)}%`, r);
  if (heads(r9.reverseCharge).gt(0)) addTax("RC", "Reverse charge (the tool splits it by rate: 9B, 9D, 9F, 9H, 9H2)", r9.reverseCharge);
  // The filed returns stand in for GSTR-9 only when every month of the year was filed in BIZACC.
  const whole = filed && filed.months >= 12 ? filed : null;
  const fromBooks = filed?.returns && !whole ? `GSTR-9 from the books (${filed.months} of 12 months' GSTR-3B filed in BIZACC)` : "GSTR-9 from the books";
  const q9: Heads = whole ? whole.output : Object.fromEntries(r9.table9.map((t) => [t.head, t.payable])) as Heads;
  t9.push(
    { row: "9P", description: "Total tax by rate, from the books", taxable: money2(p9.taxable), igst: money2(p9.igst), cgst: money2(p9.cgst), sgst: money2(p9.sgst), total: true },
    { row: "9Q", description: "Tax payable declared", taxable: null, ...q9, source: whole ? `${whole.returns} GSTR-3B${whole.returns === 1 ? "" : "s"} filed in BIZACC` : fromBooks },
    { row: "9R", description: "Unreconciled tax (Q − P)", taxable: null, igst: money2(dec(q9.igst).minus(p9.igst)), cgst: money2(dec(q9.cgst).minus(p9.cgst)), sgst: money2(dec(q9.sgst).minus(p9.sgst)), total: true },
  );

  // Table 12
  const books = heads(r9.netCredit);
  const a12 = amount(entries["12A"]) ?? books;
  const b12 = (amount(entries["12B"]) ?? dec(0)).abs(), c12 = (amount(entries["12C"]) ?? dec(0)).abs();
  const d12 = a12.plus(b12).minus(c12);
  const e12 = amount(entries["12E"]) ?? (whole ? heads(whole.credit) : books);
  const t12: Line[] = [
    { row: "12A", description: "Credit availed in the audited accounts for this State", value: money2(a12), key: "12A", source: entries["12A"] ? "Entered" : "Books: net credit (GSTR-9 7J)" },
    { row: "12B", description: "Credit booked in earlier years, claimed this year (+)", value: money2(b12), key: "12B" },
    { row: "12C", description: "Credit booked this year, to be claimed in later years (−)", value: money2(c12), key: "12C" },
    { row: "12D", description: "Credit availed by the accounts (A + B − C)", value: money2(d12), total: true },
    { row: "12E", description: "Credit claimed in the annual return (GSTR-9)", value: money2(e12), key: "12E", source: entries["12E"] ? "Entered" : whole ? "GSTR-3Bs filed in BIZACC" : "Books" },
    { row: "12F", description: "Unreconciled credit (E − D)", value: money2(e12.minus(d12)), total: true },
  ];

  const unreconciled = {
    turnover: q5.minus(p5), taxable: f7.minus(e7), credit: e12.minus(d12),
    tax: { igst: dec(q9.igst).minus(p9.igst), cgst: dec(q9.cgst).minus(p9.cgst), sgst: dec(q9.sgst).minus(p9.sgst) },
  };
  const short = (["igst", "cgst", "sgst"] as const).filter((h) => unreconciled.tax[h].lt(0));
  return {
    t5, t7, t9, t12,
    reasons: { r6: entries.r6 ?? "", r8: entries.r8 ?? "", r10: entries.r10 ?? "", r13: entries.r13 ?? "" },
    /** Tax the books show as due but not declared: to pay with DRC-03 (Part V). */
    toPay: Object.fromEntries(short.map((h) => [h, money2(unreconciled.tax[h].neg())])) as Partial<Heads>,
    reconciled: unreconciled.turnover.isZero() && unreconciled.taxable.isZero() && unreconciled.credit.isZero() && !short.length && (["igst", "cgst", "sgst"] as const).every((h) => unreconciled.tax[h].isZero()),
  };
}
export type Gstr9c = ReturnType<typeof buildGstr9c>;

/** Reads and checks the figures entered on the form. */
export function readGstr9cEntries(get: (key: string) => string): Gstr9cEntries {
  const out: Gstr9cEntries = {};
  for (const k of GSTR9C_AMOUNT_KEYS) {
    const v = get(k).replace(/,/g, "").trim();
    if (!v) continue;
    if (!/^-?\d{1,13}(\.\d{1,2})?$/.test(v)) throw Error(`${k}: enter an amount in rupees, like 125000.50.`);
    out[k] = v;
  }
  for (const k of GSTR9C_REASON_KEYS) {
    const v = get(k).trim();
    if (v.length > 500) throw Error("Keep each reason under 500 characters.");
    if (v) out[k] = v;
  }
  return out;
}

const cell = (v: string) => '"' + v.replaceAll('"', '""') + '"';
/** The statement as one CSV, to copy into GSTN's GSTR-9C offline tool. */
export function gstr9cCsv(c: Gstr9c, gstin: string, fy: string) {
  const lines = [["GSTIN", gstin, "Financial year", fy].map(cell).join(","), "", ["Table", "Row", "Description", "Value", "IGST", "CGST", "SGST"].map(cell).join(",")];
  for (const [table, rows] of [["5", c.t5], ["7", c.t7], ["12", c.t12]] as const) for (const r of rows) lines.push([table, r.row, r.description, r.value, "", "", ""].map(cell).join(","));
  for (const r of c.t9) lines.push(["9", r.row, r.description, r.taxable ?? "", r.igst, r.cgst, r.sgst].map(cell).join(","));
  for (const [k, label] of [["r6", "6"], ["r8", "8"], ["r10", "10"], ["r13", "13"]] as const) if (c.reasons[k]) lines.push([label, "Reason", c.reasons[k], "", "", "", ""].map(cell).join(","));
  return lines.join("\r\n") + "\r\n";
}

export type { Decimal };

// ───────────────────────────── From the database ─────────────────────────────


/** "2025-26" for the financial year starting in 2025: the key the year's entries are kept under. */
export const gstr9cPeriod = (fy: number) => fyLabel(fy);

/** What the year's filed GSTR-3Bs declared. */
export async function filedYear(ws: string, reg: string, fy: number): Promise<FiledYear> {
  const months = new Set(Array.from({ length: 12 }, (_, i) => { const m = ((i + 3) % 12) + 1; return `${m >= 4 ? fy : fy + 1}-${String(m).padStart(2, "0")}`; }));
  const quarters = new Set([1, 2, 3, 4].map((q) => `${fy}-Q${q}`));
  const returns = await prisma.gstReturn.findMany({ where: { workspaceId: ws, registrationId: reg, status: "FILED" }, select: { period: true, figures: true } });
  const sum = { output: { igst: dec(0), cgst: dec(0), sgst: dec(0) }, credit: { igst: dec(0), cgst: dec(0), sgst: dec(0) } };
  let count = 0;
  const covered = new Set<string>();
  for (const r of returns) {
    if (!months.has(r.period) && !quarters.has(r.period)) continue;
    count++;
    if (months.has(r.period)) covered.add(r.period);
    else {
      const q = Number(r.period.slice(-1));
      for (let i = 0; i < 3; i++) { const m = ((q - 1) * 3 + 3 + i) % 12 + 1; covered.add(`${m >= 4 ? fy : fy + 1}-${String(m).padStart(2, "0")}`); }
    }
    const f = r.figures as { output?: Partial<Heads>; reverseCharge?: Partial<Heads>; table4?: { c?: Partial<Heads> } };
    for (const h of ["igst", "cgst", "sgst"] as const) {
      sum.output[h] = sum.output[h].plus(dec(f.output?.[h] ?? 0)).plus(dec(f.reverseCharge?.[h] ?? 0));
      sum.credit[h] = sum.credit[h].plus(dec(f.table4?.c?.[h] ?? 0));
    }
  }
  const text = (x: { igst: Decimal; cgst: Decimal; sgst: Decimal }) => ({ igst: money2(x.igst), cgst: money2(x.cgst), sgst: money2(x.sgst) });
  return { returns: count, months: covered.size, output: text(sum.output), credit: text(sum.credit) };
}

/** GSTR-9C for a registration and year, with what was entered for it. */
export async function gstr9cReport(ws: string, registration: Registration, fy: number) {
  const [r9, filed, saved] = await Promise.all([
    gstr9Report(ws, registration, fy),
    filedYear(ws, registration.id, fy),
    prisma.gstStatementInput.findUnique({ where: { workspaceId_registrationId_form_period: { workspaceId: ws, registrationId: registration.id, form: "GSTR9C", period: gstr9cPeriod(fy) } } }),
  ]);
  if (!r9) return null;
  const entries = (saved?.entries ?? {}) as Gstr9cEntries;
  return { r9, entries, saved: saved ? { by: saved.updatedByName, at: saved.updatedAt } : null, statement: buildGstr9c(r9, filed, entries), required: dec(r9.turnover).gt(GSTR9C_REQUIRED_OVER) };
}

/** GSTR-9C is filed by those with aggregate turnover over ₹5 crore (rule 80(3)). */
export const GSTR9C_REQUIRED_OVER = 50000000;
