/**
 * Invoice arithmetic shared by the form (live totals), the server (what is posted)
 * and the printed invoice, so all three always agree to the paisa.
 */
import { dec, money2, type Decimal } from "@/lib/money";

export type GstMode = "none" | "local" | "interstate";

export type LineInput = { qty: string; price: string; discount?: string; gstRate?: string };

export type LineAmounts = {
  gross: Decimal; // qty × price, before discount
  taxable: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  total: Decimal;
};

const num = (v: string | undefined) => (v && /^\d+(\.\d+)?$/.test(v.trim()) ? dec(v.trim()) : dec(0));

/** One line: discount first, then tax on the discounted value, each rounded to the paisa. */
export function lineAmounts(line: LineInput, mode: GstMode): LineAmounts {
  const gross = dec(money2(num(line.qty).times(num(line.price))));
  const taxable = dec(money2(num(line.qty).times(num(line.price)).times(dec(100).minus(num(line.discount))).div(100)));
  const tax = mode === "none" ? dec(0) : dec(money2(taxable.times(num(line.gstRate)).div(100)));
  // Half each to the Centre and the State; any odd paisa goes to the State.
  const cgst = mode === "local" ? dec(money2(tax.div(2))) : dec(0);
  const sgst = mode === "local" ? tax.minus(cgst) : dec(0);
  const igst = mode === "interstate" ? tax : dec(0);
  return { gross, taxable, cgst, sgst, igst, total: taxable.plus(tax) };
}

export function invoiceTotals(lines: LineInput[], mode: GstMode) {
  const each = lines.map((l) => lineAmounts(l, mode));
  const sum = (k: keyof LineAmounts) => each.reduce((s, l) => s.plus(l[k]), dec(0));
  const taxable = sum("taxable");
  const cgst = sum("cgst");
  const sgst = sum("sgst");
  const igst = sum("igst");
  return { lines: each, gross: sum("gross"), discount: sum("gross").minus(taxable), taxable, cgst, sgst, igst, tax: cgst.plus(sgst).plus(igst), total: taxable.plus(cgst).plus(sgst).plus(igst) };
}

/** CGST + SGST when supply stays inside the supplier's state, IGST when it crosses a state line. */
export function gstModeFor(supplierState: string | null | undefined, placeOfSupply: string | null | undefined): GstMode | null {
  if (!supplierState || !placeOfSupply) return null;
  return supplierState === placeOfSupply ? "local" : "interstate";
}

// ───────────────────────── Amount in words (Indian system) ─────────────────────────

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n: number) {
  return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
}
function belowThousand(n: number) {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [h ? ONES[h] + " Hundred" : "", rest ? belowHundred(rest) : ""].filter(Boolean).join(" ");
}

/** 1,23,45,678 → "One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight". */
export function indianNumberWords(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new Error("Whole, non-negative numbers only");
  if (n === 0) return "Zero";
  const crore = Math.floor(n / 1_00_00_000);
  const lakh = Math.floor((n % 1_00_00_000) / 1_00_000);
  const thousand = Math.floor((n % 1_00_000) / 1000);
  const rest = n % 1000;
  return [crore ? indianNumberWords(crore) + " Crore" : "", lakh ? belowHundred(lakh) + " Lakh" : "", thousand ? belowHundred(thousand) + " Thousand" : "", rest ? belowThousand(rest) : ""]
    .filter(Boolean)
    .join(" ");
}

const MAJOR: Record<string, [string, string]> = { INR: ["Rupees", "Paise"], USD: ["Dollars", "Cents"], EUR: ["Euros", "Cents"], GBP: ["Pounds", "Pence"], AED: ["Dirhams", "Fils"], SGD: ["Dollars", "Cents"], AUD: ["Dollars", "Cents"], CAD: ["Dollars", "Cents"], ZAR: ["Rand", "Cents"] };

/** "Rupees One Thousand One Hundred Eighty and Fifty Paise Only". */
export function amountInWords(amount: string | Decimal, currency = "INR"): string {
  const [major, minor] = MAJOR[currency] ?? [currency, "Cents"];
  const value = dec(money2(amount));
  const whole = value.floor().toNumber();
  const fraction = value.minus(value.floor()).times(100).toNumber();
  return `${major} ${indianNumberWords(whole)}${fraction ? ` and ${belowHundred(Math.round(fraction))} ${minor}` : ""} Only`;
}

// ───────────────────────── Document numbering ─────────────────────────

/** First calendar year of the financial year containing `isoDay`. */
export function financialYearOf(isoDay: string, fyStartMonth = 4): number {
  const [y, m] = isoDay.split("-").map(Number);
  return m >= fyStartMonth ? y : y - 1;
}

/** "26-27" for April starts, "2026" for calendar years. */
export function financialYearLabel(startYear: number, fyStartMonth = 4): string {
  return fyStartMonth === 1 ? String(startYear) : `${String(startYear % 100).padStart(2, "0")}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

/** INV/26-27/0001 — at most 16 characters, the GST limit for an invoice number. */
export function formatDocumentNumber(prefix: string, startYear: number, n: number, fyStartMonth = 4): string {
  return `${prefix}/${financialYearLabel(startYear, fyStartMonth)}/${String(n).padStart(4, "0")}`;
}

export const PREFIX_RE = /^[A-Z][A-Z0-9-]{0,4}$/;
/** What GST allows in an invoice number: letters, digits, "/" and "-", up to 16 characters. */
export const GST_DOCUMENT_NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9/-]{0,15}$/;

// ───────────────────────── Credit and debit notes ─────────────────────────

/** Why a note was raised. Only returned goods take quantities out of the HSN summary. */
export const NOTE_REASONS = {
  RETURN: "Goods returned",
  DISCOUNT: "Discount after the sale",
  PRICE: "Price correction",
  DEFICIENCY: "Short or faulty supply",
  OTHER: "Other",
} as const;
export type NoteReason = keyof typeof NOTE_REASONS;
export const NOTE_REASON_CODES = Object.keys(NOTE_REASONS) as NoteReason[];

/** A credit note adjusts a sales invoice; a debit note adjusts a supplier's bill. */
export type NoteKind = "CREDIT_NOTE" | "DEBIT_NOTE";
export const noteKindFor = (voucherType: string | null | undefined): NoteKind | null => (voucherType === "SALES" ? "CREDIT_NOTE" : voucherType === "PURCHASE" ? "DEBIT_NOTE" : null);
export const NOTE_LABEL: Record<NoteKind, string> = { CREDIT_NOTE: "Credit note", DEBIT_NOTE: "Debit note" };

// ───────────────────────── Units (GST unit quantity codes) ─────────────────────────

export const UQC: Record<string, string> = {
  NOS: "Numbers", PCS: "Pieces", UNT: "Units", SET: "Sets", PRS: "Pairs", DOZ: "Dozens", BOX: "Box", PAC: "Packs", BAG: "Bags",
  BDL: "Bundles", BTL: "Bottles", CAN: "Cans", CTN: "Cartons", ROL: "Rolls", KGS: "Kilograms", GMS: "Grammes", QTL: "Quintal",
  TON: "Tonnes", LTR: "Litres", MLT: "Millilitre", KLR: "Kilolitre", MTR: "Meters", KME: "Kilometre", SQF: "Square Feet",
  SQM: "Square Meters", OTH: "Others",
};
export const UQC_CODES = Object.keys(UQC);

/** GST rates in use. Others are still accepted when typed. */
export const GST_RATES = ["0", "0.25", "3", "5", "12", "18", "28", "40"];

/** HSN for goods is 4, 6 or 8 digits; SAC for services is 6 digits starting with 99. */
export const HSN_RE = /^(\d{4}|\d{6}|\d{8})$/;
export const isService = (hsn: string | null | undefined) => Boolean(hsn && /^99/.test(hsn));
