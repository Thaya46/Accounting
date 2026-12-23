/**
 * Depreciation asset by asset, with no database access.
 *
 * Books: Schedule II to the Companies Act, 2013. Each asset is written down to its residual value
 * (not more than 5% of cost, ordinarily) over its useful life, by the straight-line or the
 * written-down value method, by the day from when it is put to use until it is sold or scrapped.
 * Assets that run two shifts carry half as much again, and three shifts double (Note 6).
 *
 * Income tax: section 33 of the Income-tax Act, 2025. Assets with the same rate form a block; the
 * rate applies to the block's written-down value, and half of it to assets bought in the year and
 * used for under 180 days. What an asset is sold for comes off its block.
 */
import { addDays, financialYearFor, financialYearRange } from "@/lib/dates";
import { dec, Decimal, money2, type DecimalLike } from "@/lib/money";
import { daysInUse, depreciationAt } from "./year-end-rules";

export type Method = "SLM" | "WDV" | "NONE";
export const METHOD_LABEL: Record<Method, string> = { SLM: "Straight line", WDV: "Written-down value", NONE: "Not depreciated" };
export const isMethod = (v: string): v is Method => Object.hasOwn(METHOD_LABEL, v);

export type AssetClass = {
  key: string; label: string; group: string;
  /** Useful life in Schedule II, Part C. Null: the Schedule gives none. */
  life: number | null;
  /** The block's rate for income tax. Null: no depreciation. */
  tax: number | null;
  /** Depreciation goes up when it runs extra shifts (not marked NESD in the Schedule). */
  shift?: boolean;
  /** Residual value to start with, in percent of cost. */
  residual?: number;
};

export const ASSET_CLASSES: AssetClass[] = [
  { key: "LAND", label: "Land (freehold)", group: "Land and buildings", life: null, tax: null, residual: 0 },
  { key: "BUILDING_RCC", label: "Building, RCC frame (not a factory)", group: "Land and buildings", life: 60, tax: 10 },
  { key: "BUILDING", label: "Building, not RCC frame (not a factory)", group: "Land and buildings", life: 30, tax: 10 },
  { key: "FACTORY", label: "Factory building", group: "Land and buildings", life: 30, tax: 10 },
  { key: "FENCE_WELL", label: "Fences, wells, tube wells", group: "Land and buildings", life: 5, tax: 10 },
  { key: "TEMPORARY", label: "Temporary structures", group: "Land and buildings", life: 3, tax: 40 },
  { key: "ROAD_RCC", label: "Roads, carpeted, RCC", group: "Land and buildings", life: 10, tax: 10 },
  { key: "ROAD", label: "Roads, carpeted, not RCC", group: "Land and buildings", life: 5, tax: 10 },
  { key: "ROAD_OTHER", label: "Roads, not carpeted", group: "Land and buildings", life: 3, tax: 10 },
  { key: "PLANT", label: "Plant and machinery, general", group: "Plant and machinery", life: 15, tax: 15, shift: true },
  { key: "PLANT_CONTINUOUS", label: "Continuous process plant (runs 24 hours)", group: "Plant and machinery", life: 25, tax: 15 },
  { key: "CONSTRUCTION", label: "Construction: concreting, crushing, road making", group: "Plant and machinery", life: 12, tax: 15, shift: true },
  { key: "EARTHMOVING", label: "Construction: earth-moving equipment", group: "Plant and machinery", life: 9, tax: 15, shift: true },
  { key: "MEDICAL_ELECTRICAL", label: "Medical: X-ray, scanners, monitors", group: "Plant and machinery", life: 13, tax: 15, shift: true },
  { key: "MEDICAL", label: "Medical: other equipment", group: "Plant and machinery", life: 15, tax: 15, shift: true },
  { key: "ELECTRICAL", label: "Electrical installations and equipment", group: "Plant and machinery", life: 10, tax: 10 },
  { key: "HYDRAULIC", label: "Hydraulic works, pipelines, sluices", group: "Plant and machinery", life: 15, tax: 15 },
  { key: "FURNITURE", label: "Furniture and fittings", group: "Furniture and equipment", life: 10, tax: 10 },
  { key: "FURNITURE_HOTEL", label: "Furniture in hotels, schools, theatres, on hire", group: "Furniture and equipment", life: 8, tax: 10 },
  { key: "OFFICE", label: "Office equipment", group: "Furniture and equipment", life: 5, tax: 15 },
  { key: "COMPUTER", label: "Computers: desktops, laptops, printers", group: "Furniture and equipment", life: 3, tax: 40 },
  { key: "SERVER", label: "Computers: servers and networks", group: "Furniture and equipment", life: 6, tax: 40 },
  { key: "LAB", label: "Laboratory equipment", group: "Furniture and equipment", life: 10, tax: 15 },
  { key: "LAB_SCHOOL", label: "Laboratory equipment in schools and colleges", group: "Furniture and equipment", life: 5, tax: 15 },
  { key: "TWO_WHEELER", label: "Motorcycles and scooters", group: "Vehicles", life: 10, tax: 15 },
  { key: "VEHICLE", label: "Cars, vans, lorries, buses (own use)", group: "Vehicles", life: 8, tax: 15 },
  { key: "VEHICLE_HIRE", label: "Cars, lorries, buses run on hire", group: "Vehicles", life: 6, tax: 30 },
  { key: "TRACTOR", label: "Tractors, harvesters, heavy vehicles", group: "Vehicles", life: 8, tax: 15 },
  { key: "INTANGIBLE", label: "Software, licences, trademarks (intangible)", group: "Other", life: null, tax: 25, residual: 0 },
  { key: "OTHER", label: "Something else", group: "Other", life: null, tax: 15 },
];
const CLASS_BY_KEY = new Map(ASSET_CLASSES.map((c) => [c.key, c]));
export const assetClass = (key: string): AssetClass => CLASS_BY_KEY.get(key) ?? CLASS_BY_KEY.get("OTHER")!;
export const isAssetClass = (key: string) => CLASS_BY_KEY.has(key);
export const MAX_RESIDUAL_PERCENT = 5;
/** The residual value a class starts with: 5% of cost, or nothing for land and intangibles. */
export const defaultResidual = (key: string, cost: DecimalLike) => money2(dec(cost).times(assetClass(key).residual ?? MAX_RESIDUAL_PERCENT).div(100));

/** The class an asset most likely belongs to, from its name or its ledger's. */
export function guessClass(name: string): string {
  const n = name.toLowerCase();
  const rules: [RegExp, string][] = [
    [/\bland\b/, "LAND"],
    [/server|router|network|switch(?!gear)/, "SERVER"],
    [/software|licen[cs]e|trade ?mark|patent|copyright|website|goodwill/, "INTANGIBLE"],
    [/computer|laptop|desktop|printer|scanner|monitor|tablet/, "COMPUTER"],
    [/motor ?cycle|scooter|bike|moped|two.?wheeler/, "TWO_WHEELER"],
    [/tractor|harvester/, "TRACTOR"],
    [/\bcar\b|\bcars\b|vehicle|van\b|lorr|truck|\bbus\b|tempo/, "VEHICLE"],
    [/furniture|chair|table|desk|cupboard|almirah|fixture|fitting/, "FURNITURE"],
    [/factory/, "FACTORY"],
    [/building|office premises|\bshop\b|godown|warehouse/, "BUILDING_RCC"],
    [/electric|transformer|wiring|generator|\bups\b|inverter|solar/, "ELECTRICAL"],
    [/office equip|air.?condition|\bac\b|phone|mobile|cctv|camera|projector|refrigerator|water purifier|\btv\b|television/, "OFFICE"],
    [/laborator|\blab\b/, "LAB"],
    [/plant|machin|equipment|tool|lathe|pump|compressor|press\b/, "PLANT"],
  ];
  return rules.find(([re]) => re.test(n))?.[1] ?? "OTHER";
}

// ───────────────────────────── Years ─────────────────────────────

export type Fy = { from: string; to: string };
export const fyOf = (day: string, startMonth: number) => financialYearFor(day, startMonth);
export const nextFy = (fy: Fy, startMonth: number) => financialYearFor(addDays(fy.to, 1), startMonth);
export const daysIn = daysInUse;

/** Years an asset was used before `fy` began. A part year counts by its days. */
export function yearsUsedBefore(putToUse: string, fy: Fy, startMonth: number): Decimal {
  if (putToUse >= fy.from) return dec(0);
  const first = fyOf(putToUse, startMonth);
  const whole = financialYearFor(fy.from, startMonth).startYear - first.startYear - 1;
  return dec(daysIn(putToUse, first.to)).div(daysIn(first.from, first.to)).plus(whole);
}

// ───────────────────────────── Book depreciation ─────────────────────────────

export type AssetTerms = {
  cost: DecimalLike; residual: DecimalLike; method: Method; lifeYears: DecimalLike | null; putToUse: string; shifts: number;
  /** A full year's straight-line depreciation on one shift, or the yearly written-down value rate. */
  slmYearly: DecimalLike | null; wdvRate: DecimalLike | null;
};
type Basis = Pick<AssetTerms, "slmYearly" | "wdvRate">;

/** The yearly amount or rate that takes `value` to `residual` in `years`. */
export function basisFor(method: Method, value: DecimalLike, residual: DecimalLike, years: DecimalLike | null): { slmYearly: string | null; wdvRate: string | null } {
  const v = dec(value), s = dec(residual), n = dec(years ?? 0);
  if (method === "NONE" || n.lte(0) || v.lte(s)) return { slmYearly: method === "SLM" ? "0.00" : null, wdvRate: method === "WDV" ? "0.00" : null };
  if (method === "SLM") return { slmYearly: money2(v.minus(s).div(n)), wdvRate: null };
  return { slmYearly: null, wdvRate: dec(1).minus(s.div(v).pow(dec(1).div(n))).times(100).toFixed(2) };
}

const SHIFT_FACTOR: Record<number, number> = { 1: 1, 2: 1.5, 3: 2 };
export type YearCharge = { amount: string; days: number; /** LAST: its life ends in the year. OVER: it ended before, so what is left goes now. */ note: "LAST" | "OVER" | null };

/**
 * One year's depreciation on an asset whose book value was `bookValue` when the year began (its cost,
 * if it came in during the year), up to `until`. Rounded to the rupee, except in the last year, which
 * takes exactly what is left above the residual value.
 */
export function yearCharge(t: AssetTerms, fy: Fy, bookValue: DecimalLike, startMonth: number, until: string = fy.to): YearCharge {
  const end = until < fy.to ? until : fy.to;
  const from = t.putToUse > fy.from ? t.putToUse : fy.from;
  const left = dec(bookValue).minus(dec(t.residual));
  if (t.method === "NONE" || from > end || left.lte(0)) return { amount: "0.00", days: from > end ? 0 : daysIn(from, end), note: null };
  const days = daysIn(from, end);
  const part = dec(days).div(daysIn(fy.from, fy.to));
  const remaining = dec(t.lifeYears ?? 0).minus(yearsUsedBefore(t.putToUse, fy, startMonth));
  if (remaining.lte(0)) return { amount: money2(left), days, note: "OVER" };
  if (part.gte(remaining.minus("0.001"))) return { amount: money2(left), days, note: "LAST" };
  const year = t.method === "SLM" ? dec(t.slmYearly ?? 0) : dec(bookValue).times(dec(t.wdvRate ?? 0)).div(100);
  const amount = year.times(part).times(SHIFT_FACTOR[t.shifts] ?? 1).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return { amount: money2(Decimal.min(amount, left)), days, note: null };
}

export type PlanRow = { from: string; to: string; label: string; opening: string; amount: string; closing: string };
/** The years ahead: what each will charge from `bookValue` at the start of `first`, until nothing is left (or `to`). */
export function plan(t: AssetTerms, first: Fy, bookValue: DecimalLike, startMonth: number, opts: { to?: string; max?: number } = {}): PlanRow[] {
  const rows: PlanRow[] = [];
  let fy = financialYearFor(first.from, startMonth);
  let value = dec(bookValue);
  for (let n = 0; n < (opts.max ?? 100); n++) {
    if (opts.to && fy.from > opts.to) break;
    if (t.method === "NONE" || value.lte(dec(t.residual))) break;
    const amount = dec(yearCharge(t, fy, value, startMonth).amount);
    rows.push({ from: fy.from, to: fy.to, label: fy.label, opening: money2(value), amount: money2(amount), closing: money2(value.minus(amount)) });
    value = value.minus(amount);
    fy = financialYearRange(fy.startYear + 1, startMonth);
  }
  return rows;
}

type Setup = { cost: DecimalLike; residual: DecimalLike; method: Method; lifeYears: DecimalLike | null; putToUse: string; shifts?: number };

/** Depreciation an asset would have carried from the day it was put to use up to `day` (a year end), on one shift. */
export function chargedBy(s: Setup, day: string, startMonth: number): string {
  if (day < s.putToUse) return "0.00";
  const terms: AssetTerms = { ...s, shifts: s.shifts ?? 1, ...basisFor(s.method, s.cost, s.residual, s.lifeYears) };
  return money2(plan(terms, fyOf(s.putToUse, startMonth), s.cost, startMonth, { to: day }).reduce((t, r) => t.plus(dec(r.amount)), dec(0)));
}

/**
 * The basis for an asset that comes into the register part-way through its life. When its book value
 * is what the method would have left by then (within half a percent of cost), the ordinary basis
 * carries on; otherwise the book value is spread over the life that remains.
 */
export function carriedBasis(s: Setup, openingDate: string, openingDepreciation: DecimalLike, startMonth: number): Basis & { slmYearly: string | null; wdvRate: string | null } {
  const usual = basisFor(s.method, s.cost, s.residual, s.lifeYears);
  if (s.method === "NONE") return usual;
  const gap = dec(chargedBy(s, openingDate, startMonth)).minus(dec(openingDepreciation)).abs();
  if (gap.lte(dec(s.cost).times("0.005"))) return usual;
  return revisedBasis(s, fyOf(addDays(openingDate, 1), startMonth), dec(s.cost).minus(dec(openingDepreciation)), startMonth);
}

/** The basis from the start of `fy` on: what the asset is worth then, over the life that remains (a change of estimate works forwards only). */
export function revisedBasis(s: Setup, fy: Fy, bookValue: DecimalLike, startMonth: number) {
  return basisFor(s.method, bookValue, s.residual, dec(s.lifeYears ?? 0).minus(yearsUsedBefore(s.putToUse, fy, startMonth)));
}

// ───────────────────────────── Income tax blocks ─────────────────────────────

export type TaxAsset = {
  rate: DecimalLike;
  /** The tax year it joins its block (the year's first calendar year). */
  year: number;
  /** What it brings in: its cost, or its written-down value for an asset held before the register began. */
  amount: DecimalLike;
  opening: boolean;
  /** Bought in the year it joins and used in it for under 180 days. */
  half: boolean;
  leftYear: number | null;
  proceeds: DecimalLike;
};
export type TaxBlock = {
  rate: string; assets: number; opening: string; additionsFull: string; additionsHalf: string; sales: string; value: string; depreciation: string; closing: string;
  /** Sold for more than the block was worth, or the block emptied with value left: a short-term capital gain or loss. */
  gain: string; loss: string;
};

/** Each block's figures for one tax year, carried forward from the first year of the register. */
export function taxBlocks(assets: TaxAsset[], year: number): TaxBlock[] {
  const rates = [...new Set(assets.map((a) => dec(a.rate).toString()))].sort((a, b) => Number(a) - Number(b));
  const out: TaxBlock[] = [];
  for (const rate of rates) {
    const own = assets.filter((a) => dec(a.rate).toString() === rate && a.year <= year);
    if (!own.length) continue;
    let closing = dec(0);
    for (let y = Math.min(...own.map((a) => a.year)); y <= year; y++) {
      const joined = own.filter((a) => a.year === y);
      const sum = (list: TaxAsset[], pick: (a: TaxAsset) => DecimalLike) => list.reduce<Decimal>((s, a) => s.plus(dec(pick(a))), dec(0));
      const opening = closing.plus(sum(joined.filter((a) => a.opening), (a) => a.amount));
      const full = sum(joined.filter((a) => !a.opening && !a.half), (a) => a.amount);
      const half = sum(joined.filter((a) => !a.opening && a.half), (a) => a.amount);
      const sales = sum(own.filter((a) => a.leftYear === y), (a) => a.proceeds);
      const value = opening.plus(full).plus(half).minus(sales);
      const held = own.filter((a) => a.year <= y && (a.leftYear === null || a.leftYear > y)).length;
      const live = held > 0 && value.gt(0);
      const depreciation = live ? dec(depreciationAt({ opening: money2(opening), additionsFull: money2(full), additionsHalf: money2(half), disposals: money2(sales), bookValue: money2(value) }, rate)) : dec(0);
      closing = live ? value.minus(depreciation) : dec(0);
      if (y === year) {
        const idle = opening.isZero() && full.isZero() && half.isZero() && sales.isZero() && !held;
        if (!idle) {
          out.push({
            rate, assets: held, opening: money2(opening), additionsFull: money2(full), additionsHalf: money2(half), sales: money2(sales), value: money2(Decimal.max(value, 0)),
            depreciation: money2(depreciation), closing: money2(closing), gain: money2(Decimal.max(value.neg(), 0)), loss: money2(!held && value.gt(0) ? value : 0),
          });
        }
      }
    }
  }
  return out;
}

/** Income-tax written-down value of one asset at `day` (a year end), had it been alone in its block. */
export function taxValueBy(cost: DecimalLike, rate: DecimalLike | null, purchaseDate: string, putToUse: string, day: string, startMonth: number): string {
  if (rate === null || dec(rate).lte(0) || day < putToUse) return money2(cost);
  const year = fyOf(putToUse, startMonth).startYear;
  const [block] = taxBlocks([{ rate, year, amount: cost, opening: false, half: usedUnderHalf(purchaseDate, putToUse, startMonth), leftYear: null, proceeds: 0 }], fyOf(day, startMonth).startYear);
  return block?.closing ?? "0.00";
}

/** Bought in the year it was first used, and used for under 180 days of it. */
export function usedUnderHalf(purchaseDate: string, putToUse: string, startMonth: number) {
  const fy = fyOf(putToUse, startMonth);
  return purchaseDate >= fy.from && daysIn(putToUse, fy.to) < 180;
}
