/**
 * What was read from a photo or PDF of a supplier's bill, and how it becomes the lines of the bill form.
 * The reader only copies what is printed. Everything here is worked out again and checked against the
 * bill's own total, and nothing is posted until someone has looked at it. Pure rules, no database.
 */
import { z } from "zod";
import { parseISODate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import { states, validGstin } from "./gst-india";
import { GST_RATES, invoiceTotals, type GstMode } from "./invoice-math";

const text = z.string();
export const billReadingSchema = z.object({
  kind: z.enum(["BILL", "CREDIT_NOTE", "ORDER_OR_QUOTE", "OTHER"]),
  supplierName: text, supplierGstin: text, supplierPan: text, supplierAddress: text, supplierState: text, supplierPhone: text, supplierEmail: text,
  buyerName: text, buyerGstin: text,
  billNumber: text, billDate: text, dueDate: text, placeOfSupply: text, currency: text,
  reverseCharge: z.enum(["YES", "NO", "NOT_SHOWN"]),
  lines: z.array(z.object({ description: text, hsn: text, quantity: text, unit: text, rate: text, discountPercent: text, taxableValue: text, gstRate: text, lineTotal: text, batch: text, expiry: text })),
  billDiscount: text, taxableTotal: text, cgst: text, sgst: text, igst: text, cess: text, roundOff: text, total: text,
  unclear: z.array(text),
});
export type BillReading = z.infer<typeof billReadingSchema>;

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
/** The same shape for the AI service. Text all through, so a value that isn't printed is simply empty. */
export const billReadingJsonSchema = object({
  kind: { type: "string", enum: ["BILL", "CREDIT_NOTE", "ORDER_OR_QUOTE", "OTHER"] },
  supplierName: str("The business that issued the bill"), supplierGstin: str("15 characters"), supplierPan: str("10 characters"), supplierAddress: str(), supplierState: str("Two-digit GST state code"), supplierPhone: str(), supplierEmail: str(),
  buyerName: str("Who the bill is made out to"), buyerGstin: str("15 characters"),
  billNumber: str("Exactly as printed"), billDate: str("YYYY-MM-DD"), dueDate: str("YYYY-MM-DD"), placeOfSupply: str("Two-digit GST state code"), currency: str("Three-letter code, INR for rupees"),
  reverseCharge: { type: "string", enum: ["YES", "NO", "NOT_SHOWN"] },
  lines: {
    type: "array",
    items: object({
      description: str(), hsn: str("HSN or SAC digits"), quantity: str(), unit: str("As printed, e.g. Nos, Kg, Box"), rate: str("Price of one unit, as printed"), discountPercent: str(),
      taxableValue: str("The line's value before GST, after its discount"), gstRate: str("Whole GST rate in percent: CGST and SGST added together, or IGST"), lineTotal: str("The line's value with GST"), batch: str("Batch or lot number"), expiry: str("YYYY-MM-DD; the last day of the month when only a month is printed"),
    }),
  },
  billDiscount: str("A discount on the whole bill before GST that isn't already in the lines"), taxableTotal: str(), cgst: str(), sgst: str("SGST or UTGST"), igst: str(), cess: str(), roundOff: str("With a minus sign when taken off"), total: str("The final amount of the bill"),
  unclear: { type: "array", items: str() },
});

// ───────────────────────────── Tidying ─────────────────────────────

/** "₹ 1,18,000.50" → "118000.5"; anything that isn't one plain number → "". */
export function readNumber(raw: string): string {
  let s = raw.replace(/(₹|rs\.?|inr)/gi, "").replace(/[,\s]/g, "").replace(/%$/, "").replace(/\/-$/, "");
  const bracketed = /^\((.+)\)$/.exec(s);
  if (bracketed) s = "-" + bracketed[1];
  s = s.replace(/^\(-\)/, "-").replace(/^−/, "-").replace(/^\+/, "");
  return /^-?(\d{1,13}(\.\d{1,8})?|\.\d{1,8})$/.test(s) ? dec(s).toString() : "";
}
export function readDate(raw: string): string {
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  try {
    parseISODate(s);
    return s;
  } catch {
    return "";
  }
}
/** A state from its code or name. */
export function readState(raw: string): string {
  const s = raw.trim();
  const code = /^(\d{1,2})\b/.exec(s)?.[1]?.padStart(2, "0");
  if (code && Object.hasOwn(states, code)) return code;
  const name = s.toLowerCase().replace(/[^a-z]/g, "");
  return (name && Object.entries(states).find(([, n]) => n.toLowerCase().replace(/[^a-z]/g, "") === name)?.[0]) || "";
}
const line1 = (raw: string, max: number) => raw.replace(/\s+/g, " ").trim().slice(0, max);

/** Trims and checks each value: what can't be right is left out rather than passed on. */
export function tidyReading(r: BillReading): BillReading {
  const gstin = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 15);
  const number = (v: string) => readNumber(v);
  return {
    ...r,
    supplierName: line1(r.supplierName, 120), supplierGstin: gstin(r.supplierGstin), supplierPan: /^[A-Z]{5}\d{4}[A-Z]$/.test(r.supplierPan.toUpperCase().trim()) ? r.supplierPan.toUpperCase().trim() : "",
    supplierAddress: r.supplierAddress.trim().slice(0, 400), supplierState: readState(r.supplierState), supplierPhone: /^\+?\d{6,15}$/.test(r.supplierPhone.replace(/[\s()-]/g, "")) ? r.supplierPhone.replace(/[\s()-]/g, "") : "",
    supplierEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.supplierEmail.trim()) ? r.supplierEmail.trim().slice(0, 160) : "",
    buyerName: line1(r.buyerName, 120), buyerGstin: gstin(r.buyerGstin), billNumber: line1(r.billNumber, 100), billDate: readDate(r.billDate), dueDate: readDate(r.dueDate),
    placeOfSupply: readState(r.placeOfSupply), currency: /^[A-Z]{3}$/.test(r.currency.toUpperCase().trim()) ? r.currency.toUpperCase().trim() : "",
    lines: r.lines.slice(0, 500).map((l) => ({
      description: line1(l.description, 120), hsn: /^(\d{4}|\d{6}|\d{8})$/.test(l.hsn.replace(/\D/g, "")) ? l.hsn.replace(/\D/g, "") : "", quantity: number(l.quantity), unit: line1(l.unit, 20), rate: number(l.rate),
      discountPercent: number(l.discountPercent), taxableValue: number(l.taxableValue), gstRate: number(l.gstRate), lineTotal: number(l.lineTotal), batch: line1(l.batch, 30), expiry: readDate(l.expiry),
    })),
    billDiscount: number(r.billDiscount), taxableTotal: number(r.taxableTotal), cgst: number(r.cgst), sgst: number(r.sgst), igst: number(r.igst), cess: number(r.cess), roundOff: number(r.roundOff), total: number(r.total),
    unclear: r.unclear.map((u) => line1(u, 200)).filter(Boolean).slice(0, 6),
  };
}

// ───────────────────────────── Matching ─────────────────────────────

/** Business names compared without punctuation, "M/s" and the ways of writing "Private Limited". */
export const plainName = (s: string) =>
  s.toLowerCase().replace(/&/g, " and ").replace(/\bm\/s\.?|\bmessrs\.?/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\bprivate\b/g, "pvt").replace(/\blimited\b/g, "ltd").replace(/\s+/g, " ").trim();
/** An item's wording on a bill, for remembering which stock item it is. */
export const plainText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ").replace(/\s+/g, " ").trim();
const plainRef = (s: string) => s.toUpperCase().replace(/\d+/g, (n) => n.replace(/^0+/, "")).replace(/[^A-Z0-9]/g, "");
/** "INV-0042" and "inv/42" are the same bill. */
export const sameNumber = (a: string, b: string) => Boolean(plainRef(a)) && plainRef(a) === plainRef(b);

export type SupplierLedger = { id: string; name: string; gstin: string | null; pan: string | null };
const panOf = (gstin: string | null | undefined) => (gstin && gstin.length === 15 ? gstin.slice(2, 12) : "");

/** The supplier's ledger: by GSTIN, then PAN, then name. A name alone isn't enough when the GSTINs belong to different businesses. */
export function matchSupplier(r: Pick<BillReading, "supplierName" | "supplierGstin" | "supplierPan">, ledgers: SupplierLedger[]): { ledger: SupplierLedger; by: "GSTIN" | "PAN" | "NAME" } | null {
  const gstin = validGstin(r.supplierGstin) ? r.supplierGstin : "";
  const exact = gstin && ledgers.find((l) => l.gstin?.toUpperCase() === gstin);
  if (exact) return { ledger: exact, by: "GSTIN" };
  const pan = panOf(gstin) || r.supplierPan;
  const byPan = pan ? ledgers.filter((l) => (l.pan?.toUpperCase() || panOf(l.gstin?.toUpperCase())) === pan) : [];
  // Branches in several states share a PAN: with more than one, the name decides.
  const name = plainName(r.supplierName);
  if (byPan.length) return { ledger: byPan.find((l) => plainName(l.name) === name) ?? byPan[0], by: "PAN" };
  const named = name ? ledgers.find((l) => plainName(l.name) === name) : undefined;
  if (!named) return null;
  const theirs = named.pan?.toUpperCase() || panOf(named.gstin?.toUpperCase());
  return pan && theirs && theirs !== pan ? null : { ledger: named, by: "NAME" };
}

export type ItemMatch = { id: string; name: string; sku: string | null; barcode: string | null };
/** A stock item only when it is certain: what this supplier's wording meant last time, or the same name or code. */
export function matchItem<T extends ItemMatch>(description: string, items: T[], learned: Record<string, string>): T | null {
  const said = plainText(description);
  if (!said) return null;
  const before = learned[said];
  if (before) return items.find((i) => i.id === before) ?? null;
  const same = items.filter((i) => [i.name, i.sku, i.barcode].some((v) => v && plainText(v) === said));
  return same.length === 1 ? same[0] : null;
}

// ───────────────────────────── Lines ─────────────────────────────

export type ReadLine = { text: string; name: string; hsn: string; unit: string; qty: string; price: string; discount: string; gstRate: string; batch: string; expiry: string };
const places = (v: string) => v.split(".")[1]?.length ?? 0;
const close = (a: Decimal, b: Decimal, by = "0.01") => a.minus(b).abs().lte(by);

/** Whether the bill charges GST. */
export function chargesGst(r: BillReading): boolean {
  const printed = [r.cgst, r.sgst, r.igst].filter(Boolean);
  if (printed.length) return printed.some((v) => dec(v).gt(0));
  return validGstin(r.supplierGstin) && r.reverseCharge !== "YES" && r.lines.some((l) => l.gstRate && dec(l.gstRate).gt(0));
}

/** The one rate that explains the bill's tax, when the lines don't show theirs. */
function overallRate(r: BillReading, taxable: Decimal): string {
  const tax = dec(r.cgst || 0).plus(r.sgst || 0).plus(r.igst || 0);
  if (!tax.gt(0) || !taxable.gt(0)) return "";
  const rate = tax.div(taxable).times(100);
  const known = GST_RATES.map((g) => dec(g)).find((g) => g.minus(rate).abs().lte("0.05"));
  return known ? known.toString() : "";
}

/**
 * Quantity, rate and discount that come to the line's printed value. The form's rates have two decimals:
 * a finer one becomes a rate less a small discount for stock (the quantity matters), or one lot otherwise.
 */
function priceLine(l: { quantity: string; rate: string; discountPercent: string }, value: Decimal | null, stock: boolean): { qty: string; price: string; discount: string } | null {
  const qty = l.quantity && dec(l.quantity).gt(0) && places(l.quantity) <= 3 ? dec(l.quantity) : null;
  const less = l.discountPercent && dec(l.discountPercent).gt(0) && dec(l.discountPercent).lt(100) && places(l.discountPercent) <= 2 ? l.discountPercent : "";
  if (l.rate && dec(l.rate).gt(0) && places(l.rate) <= 2) {
    const q = qty ?? dec(1);
    const comes = dec(money2(q.times(l.rate).times(dec(100).minus(less || 0)).div(100)));
    if (!value || close(comes, value)) return { qty: q.toString(), price: l.rate, discount: less };
  }
  if (!value) return l.rate && dec(l.rate).gt(0) ? { qty: (qty ?? dec(1)).toString(), price: money2(l.rate), discount: less } : null;
  if (qty) {
    const each = value.div(qty);
    const price = dec(money2(each));
    if (price.gt(0) && close(dec(money2(price.times(qty))), value)) return { qty: qty.toString(), price: price.toString(), discount: "" };
    if (stock) {
      const up = each.toDecimalPlaces(2, Decimal.ROUND_UP);
      const off = dec(1).minus(each.div(up)).times(100).toDecimalPlaces(2);
      return { qty: qty.toString(), price: up.toString(), discount: off.gt(0) ? off.toString() : "" };
    }
  }
  return { qty: "1", price: money2(value), discount: "" };
}

/** The bill's lines as the form takes them. `stock(i)`: line i is a stock item, so its quantity must stay. */
export function formLines(r: BillReading, stock: (i: number) => boolean = () => false): { lines: (ReadLine & { from: number })[]; notes: string[] } {
  const notes: string[] = [];
  const taxed = chargesGst(r);
  const rcm = r.reverseCharge === "YES";
  const rateOf = (own: string, whole: string) => (taxed || rcm ? own || whole : "0");
  const tax = dec(r.cgst || 0).plus(r.sgst || 0).plus(r.igst || 0);
  const printedTaxable = r.taxableTotal ? dec(r.taxableTotal) : r.total && dec(r.total).gt(0) ? dec(r.total).minus(r.roundOff || 0).minus(tax).minus(r.cess || 0) : null;
  const whole = overallRate(r, printedTaxable ?? dec(0));

  const valued = r.lines.map((l, from) => {
    const gstRate = rateOf(l.gstRate, whole);
    const byRate = l.quantity && l.rate ? dec(money2(dec(l.quantity).times(l.rate).times(dec(100).minus(l.discountPercent || 0)).div(100))) : null;
    const value = l.taxableValue ? dec(money2(l.taxableValue)) : l.lineTotal ? dec(money2(taxed && gstRate ? dec(l.lineTotal).times(100).div(dec(100).plus(gstRate)) : l.lineTotal)) : byRate;
    return { l, from, gstRate, value };
  });
  const free = valued.filter((v) => v.value?.isZero());
  if (free.length) notes.push(`${free.map((v) => v.l.description || `Line ${v.from + 1}`).join(", ")} ${free.length === 1 ? "is" : "are"} free of charge, so left out here. Bring free stock in with a stock journal.`);
  let kept = valued.filter((v) => v.value === null || v.value.gt(0));

  // A discount on the whole bill (or a line that takes money off) is spread over the lines.
  const lineSum = kept.reduce((s, v) => s.plus(v.value ?? 0), dec(0));
  const off = valued.filter((v) => v.value?.lt(0)).reduce((s, v) => s.minus(v.value!), dec(r.billDiscount || 0).abs());
  const already = printedTaxable && close(lineSum, printedTaxable, "1");
  if (off.gt(0) && !already && lineSum.gt(off) && kept.every((v) => v.value)) {
    let left = off;
    kept = kept.map((v, i) => {
      const share = i === kept.length - 1 ? left : dec(money2(off.times(v.value!).div(lineSum)));
      left = left.minus(share);
      return { ...v, value: v.value!.minus(share), l: { ...v.l, discountPercent: "" } };
    });
    notes.push(`The discount of ${money2(off)} on the whole bill is spread over the lines.`);
  }

  let lines = kept.flatMap(({ l, from, gstRate, value }) => {
    const p = priceLine(l, value, stock(from));
    if (!p) {
      notes.push(`Couldn't read the amount of ${l.description || `line ${from + 1}`}. Add it yourself.`);
      return [];
    }
    if (p.discount && !l.discountPercent) notes.push(`The rate of ${l.description || `line ${from + 1}`} has more than two decimals, so it is entered as ${p.price} less ${p.discount}%.`);
    return [{ from, text: l.description, name: l.description || "As per bill", hsn: l.hsn, unit: l.unit, ...p, gstRate, batch: l.batch, expiry: l.expiry }];
  });
  if (!lines.length && printedTaxable?.gt(0)) {
    lines = [{ from: -1, text: "", name: "As per bill", hsn: "", unit: "", qty: "1", price: money2(printedTaxable), discount: "", gstRate: rateOf("", whole), batch: "", expiry: "" }];
    notes.push("The items couldn't be read, so the bill is entered as one line.");
  }
  if (lines.length > 100) {
    // The form takes a hundred lines: a longer bill becomes one line for each GST rate.
    const sums = new Map<string, Decimal>();
    for (const l of lines) sums.set(l.gstRate, dec(sums.get(l.gstRate)).plus(invoiceTotals([l], "none").taxable));
    notes.push(`The bill has ${lines.length} lines, more than the form takes, so they are added up by GST rate.`);
    lines = [...sums].map(([gstRate, sum]) => ({ from: -1, text: "", name: `As per bill${gstRate ? `, GST ${gstRate}%` : ""}`, hsn: "", unit: "", qty: "1", price: money2(sum), discount: "", gstRate, batch: "", expiry: "" }));
  }
  return { lines, notes };
}

/** What the lines come to against the bill's own total. A difference under a rupee is its round-off. */
export function compareTotal(r: BillReading, lines: { qty: string; price: string; discount?: string; gstRate?: string }[], gst: GstMode): { roundOff: string; difference: string } {
  if (!r.total) return { roundOff: "", difference: "" };
  const t = invoiceTotals(lines, gst);
  const comes = r.reverseCharge === "YES" ? t.taxable : t.total;
  const difference = dec(money2(r.total)).minus(comes);
  if (difference.isZero()) return { roundOff: "", difference: "" };
  return difference.abs().lt(1) ? { roundOff: difference.toFixed(2), difference: "" } : { roundOff: "", difference: difference.toFixed(2) };
}
