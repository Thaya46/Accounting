/**
 * TDS and TCS rules under the Income-tax Act, 2025 (in force from 1 April 2026).
 * Pure functions, safe in the browser: the billing form previews with them and the server decides with them.
 */
import { dec, Decimal, type DecimalLike } from "@/lib/money";
import { financialYearOf } from "./invoice-math";
import { validGstin } from "./gst-india";

export type TdsKind = "TDS" | "TCS";
export type EntryKind = TdsKind | "TDS_BY_CUSTOMER";

export type SectionRule = {
  kind: TdsKind;
  name: string;
  section: string;
  oldSection: string | null;
  rateIndividual: string;
  rateOther: string;
  rateNoPan: string;
  thresholdSingle: string | null;
  thresholdYear: string | null;
  onExcess: boolean;
};

/**
 * The usual sections, at the rates and limits for tax year 2026-27. Each workspace gets its own copy to change.
 * TDS is in section 393 and TCS in section 394; most people still say the old 1961 number, so both are kept.
 */
export const DEFAULT_SECTIONS: SectionRule[] = [
  { kind: "TDS", name: "Contractors and sub-contractors", section: "393(1)", oldSection: "194C", rateIndividual: "1", rateOther: "2", rateNoPan: "20", thresholdSingle: "30000", thresholdYear: "100000", onExcess: false },
  { kind: "TDS", name: "Professional fees", section: "393(1)", oldSection: "194J", rateIndividual: "10", rateOther: "10", rateNoPan: "20", thresholdSingle: null, thresholdYear: "50000", onExcess: false },
  { kind: "TDS", name: "Technical services and royalty", section: "393(1)", oldSection: "194J", rateIndividual: "2", rateOther: "2", rateNoPan: "20", thresholdSingle: null, thresholdYear: "50000", onExcess: false },
  { kind: "TDS", name: "Rent of land, building or furniture", section: "393(1)", oldSection: "194I", rateIndividual: "10", rateOther: "10", rateNoPan: "20", thresholdSingle: "50000", thresholdYear: null, onExcess: false },
  { kind: "TDS", name: "Rent of plant and machinery", section: "393(1)", oldSection: "194I", rateIndividual: "2", rateOther: "2", rateNoPan: "20", thresholdSingle: "50000", thresholdYear: null, onExcess: false },
  { kind: "TDS", name: "Commission and brokerage", section: "393(1)", oldSection: "194H", rateIndividual: "2", rateOther: "2", rateNoPan: "20", thresholdSingle: null, thresholdYear: "20000", onExcess: false },
  { kind: "TDS", name: "Interest (other than on securities)", section: "393(1)", oldSection: "194A", rateIndividual: "10", rateOther: "10", rateNoPan: "20", thresholdSingle: null, thresholdYear: "10000", onExcess: false },
  { kind: "TDS", name: "Purchase of goods", section: "393(1)", oldSection: "194Q", rateIndividual: "0.1", rateOther: "0.1", rateNoPan: "5", thresholdSingle: null, thresholdYear: "5000000", onExcess: true },
  { kind: "TDS", name: "Payments to partners", section: "393(1)", oldSection: "194T", rateIndividual: "10", rateOther: "10", rateNoPan: "20", thresholdSingle: null, thresholdYear: "20000", onExcess: false },
  { kind: "TCS", name: "Scrap", section: "394(1)", oldSection: "206C(1)", rateIndividual: "2", rateOther: "2", rateNoPan: "5", thresholdSingle: null, thresholdYear: null, onExcess: false },
  { kind: "TCS", name: "Coal, lignite and iron ore", section: "394(1)", oldSection: "206C(1)", rateIndividual: "2", rateOther: "2", rateNoPan: "5", thresholdSingle: null, thresholdYear: null, onExcess: false },
  { kind: "TCS", name: "Alcoholic liquor", section: "394(1)", oldSection: "206C(1)", rateIndividual: "2", rateOther: "2", rateNoPan: "5", thresholdSingle: null, thresholdYear: null, onExcess: false },
  { kind: "TCS", name: "Tendu leaves", section: "394(1)", oldSection: "206C(1)", rateIndividual: "2", rateOther: "2", rateNoPan: "5", thresholdSingle: null, thresholdYear: null, onExcess: false },
  { kind: "TCS", name: "Timber and forest produce", section: "394(1)", oldSection: "206C(1)", rateIndividual: "2", rateOther: "2", rateNoPan: "5", thresholdSingle: null, thresholdYear: null, onExcess: false },
  { kind: "TCS", name: "Motor vehicle over ₹10 lakh", section: "394(1)", oldSection: "206C(1F)", rateIndividual: "1", rateOther: "1", rateNoPan: "5", thresholdSingle: "1000000", thresholdYear: null, onExcess: false },
  { kind: "TCS", name: "Luxury goods over ₹10 lakh", section: "394(1)", oldSection: "206C(1F)", rateIndividual: "1", rateOther: "1", rateNoPan: "5", thresholdSingle: "1000000", thresholdYear: null, onExcess: false },
];

const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
export const validPan = (pan: string) => PAN_RE.test(pan);

/** The party's PAN: the one on the ledger, or the one inside their GSTIN. */
export function partyPan(pan: string | null | undefined, gstin: string | null | undefined): string | null {
  if (pan && validPan(pan)) return pan;
  if (gstin && validGstin(gstin)) return gstin.slice(2, 12);
  return null;
}

/** Individuals and HUFs pay the lower contractor rate. The 4th letter of a PAN says who holds it. */
export function panHolder(pan: string | null): "individual" | "other" | "none" {
  if (!pan) return "none";
  return pan[3] === "P" || pan[3] === "H" ? "individual" : "other";
}

export function rateFor(rule: Pick<SectionRule, "rateIndividual" | "rateOther" | "rateNoPan">, pan: string | null): string {
  const holder = panHolder(pan);
  return holder === "none" ? rule.rateNoPan : holder === "individual" ? rule.rateIndividual : rule.rateOther;
}

/** The tax year runs April to March whatever the books' financial year is. */
export const taxYearOf = (isoDay: string) => financialYearOf(isoDay, 4);

export type TdsWork = { taxable: Decimal; amount: Decimal; note: "BELOW_THRESHOLD" | "NO_PAN" | "LOWER" | null };

/**
 * How much to deduct on one document.
 * `priorBase` and `priorTaxable` are this party's earlier documents under the same section this tax year.
 * Once the year's total crosses the limit, earlier documents that weren't taxed are caught up on this one.
 */
export function workOut(
  rule: Pick<SectionRule, "thresholdSingle" | "thresholdYear" | "onExcess">,
  input: { base: DecimalLike; rate: DecimalLike; standardRate: DecimalLike; hasPan: boolean; priorBase: DecimalLike; priorTaxable: DecimalLike },
): TdsWork {
  const base = dec(input.base);
  const prior = dec(input.priorBase);
  const year = rule.thresholdYear ? dec(rule.thresholdYear) : null;
  const single = rule.thresholdSingle ? dec(rule.thresholdSingle) : null;
  let taxable: Decimal;
  if (rule.onExcess && year) {
    // Only the part of the year's purchases above the limit.
    const over = Decimal.max(0, prior.plus(base).minus(year));
    taxable = Decimal.min(base, over);
  } else if (year && prior.plus(base).gt(year)) {
    taxable = base.plus(Decimal.max(0, prior.minus(dec(input.priorTaxable))));
  } else if (single && base.gt(single)) {
    taxable = base;
  } else if (!year && !single) {
    taxable = base;
  } else {
    taxable = dec(0);
  }
  const amount = taxable.times(dec(input.rate)).div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const note = taxable.isZero() ? "BELOW_THRESHOLD" : !input.hasPan ? "NO_PAN" : dec(input.rate).lt(dec(input.standardRate)) ? "LOWER" : null;
  return { taxable, amount, note };
}

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** TDS is due by the 7th of the next month; March's TDS by 30 April. TCS is always due by the 7th. */
export function depositDueDate(kind: TdsKind, isoDay: string): string {
  const [y, m] = isoDay.split("-").map(Number);
  if (m === 3 && kind === "TDS") return iso(y, 4, 30);
  return m === 12 ? iso(y + 1, 1, 7) : iso(y, m + 1, 7);
}

/**
 * Interest for depositing late: 1.5% a month for TDS and 1% for TCS, from the deduction date, counting each
 * calendar month or part of one. Nothing if paid by the due date.
 */
export function lateInterest(kind: TdsKind, amount: DecimalLike, isoDeducted: string, isoPaid: string): Decimal {
  if (isoPaid <= depositDueDate(kind, isoDeducted)) return dec(0);
  const [y1, m1] = isoDeducted.split("-").map(Number);
  const [y2, m2] = isoPaid.split("-").map(Number);
  const months = (y2 * 12 + m2) - (y1 * 12 + m1) + 1;
  return dec(amount).times(kind === "TDS" ? "1.5" : "1").times(months).div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
}

/** Quarters of a tax year: "2026-Q3" is October to December 2026. */
export function quarterOf(isoDay: string): string {
  const year = taxYearOf(isoDay);
  const m = Number(isoDay.slice(5, 7));
  const q = m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4;
  return `${year}-Q${q}`;
}

export function quarterRange(quarter: string): { from: string; to: string; label: string; returnDue: Record<TdsKind, string> } {
  const [y, q] = [Number(quarter.slice(0, 4)), Number(quarter.slice(6))];
  const startMonth = q === 4 ? 1 : 4 + (q - 1) * 3;
  const startYear = q === 4 ? y + 1 : y;
  const end = new Date(Date.UTC(startYear, startMonth - 1 + 3, 0)).toISOString().slice(0, 10);
  const months = ["Apr–Jun", "Jul–Sep", "Oct–Dec", "Jan–Mar"][q - 1];
  const due: Record<number, [string, string]> = { 1: [iso(y, 7, 31), iso(y, 7, 15)], 2: [iso(y, 10, 31), iso(y, 10, 15)], 3: [iso(y + 1, 1, 31), iso(y + 1, 1, 15)], 4: [iso(y + 1, 5, 31), iso(y + 1, 5, 15)] };
  return { from: iso(startYear, startMonth, 1), to: end, label: `Q${q} ${months} ${y}-${String(y + 1).slice(2)}`, returnDue: { TDS: due[q][0], TCS: due[q][1] } };
}

export const isQuarter = (v: string) => /^\d{4}-Q[1-4]$/.test(v);

/** The return each kind is filed in (the old form number in brackets). */
export const RETURN_FORM: Record<TdsKind, string> = { TDS: "Form 140 (was 26Q)", TCS: "Form 143 (was 27EQ)" };

export const NOTE_LABEL: Record<string, string> = { BELOW_THRESHOLD: "Below the limit", NO_PAN: "No PAN: higher rate", LOWER: "Lower rate (certificate)" };

/** Codes the return uses for why less, or more, was deducted. */
export const NOTE_CODE: Record<string, string> = { BELOW_THRESHOLD: "Y", NO_PAN: "C", LOWER: "A" };

