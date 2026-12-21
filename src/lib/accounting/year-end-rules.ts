/**
 * Year-end arithmetic, free of the database: depreciation on the written-down value
 * (Income-tax style, half the rate for assets used under 180 days in the year) and
 * splitting the year's profit between capital accounts.
 */
import { dec, money2, Decimal, type DecimalLike } from "@/lib/money";

/** A starting rate from the ledger's name, using the Income-tax written-down value rates. Land and goodwill aren't depreciated. */
export function suggestRate(name: string): string {
  const n = name.toLowerCase();
  if (/goodwill/.test(n)) return "0";
  if (/\bland\b/.test(n) && !/building/.test(n)) return "0";
  if (/computer|laptop|desktop|server|printer|software|\bit\b/.test(n)) return "40";
  if (/patent|trade ?mark|copyright|licen[cs]e|know.?how|franchise/.test(n)) return "25";
  if (/furniture|fixture|fitting/.test(n)) return "10";
  if (/building|premises|godown|warehouse|factory shed/.test(n)) return "10";
  return "15";
}

export const RATE_NOTE = "Starting rates are the Income-tax written-down value rates: computers 40%, intangibles 25%, plant, machinery and vehicles 15%, furniture and buildings 10%. Change them if you follow the Companies Act useful lives.";

/** Days from `from` to `to`, counting both. */
export function daysInUse(from: string, to: string) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
}

export type AssetLine = { date: string; debit: DecimalLike; credit: DecimalLike; opening: boolean };
export type AssetBases = { opening: string; additionsFull: string; additionsHalf: string; disposals: string; bookValue: string };

/**
 * What a fixed asset ledger held at the start of the year and what moved in it during the year.
 * Opening balance entries dated in the year count as opening. Additions used for under 180 days
 * by the year end get half the rate. `lines` should leave out the year's own depreciation.
 */
export function assetBases(lines: AssetLine[], from: string, to: string): AssetBases {
  let opening = dec(0), full = dec(0), half = dec(0), disposals = dec(0);
  for (const l of lines) {
    if (l.date > to) continue;
    const net = dec(l.debit).minus(dec(l.credit));
    if (l.date < from || l.opening) {
      opening = opening.plus(net);
      continue;
    }
    if (dec(l.debit).gt(0)) (daysInUse(l.date, to) < 180 ? (half = half.plus(dec(l.debit))) : (full = full.plus(dec(l.debit))));
    if (dec(l.credit).gt(0)) disposals = disposals.plus(dec(l.credit));
  }
  const bookValue = opening.plus(full).plus(half).minus(disposals);
  return { opening: money2(opening), additionsFull: money2(full), additionsHalf: money2(half), disposals: money2(disposals), bookValue: money2(bookValue) };
}

/** A year's depreciation at `rate`% on the written-down value, rounded to the rupee and never more than the book value. */
export function depreciationAt(b: AssetBases, rate: DecimalLike): string {
  const r = dec(rate).div(100);
  if (r.lte(0)) return "0.00";
  // Sales come off the full-rate part first, as they do in a tax block.
  const fullBase = dec(b.opening).plus(dec(b.additionsFull)).minus(dec(b.disposals));
  const halfBase = Decimal.max(0, dec(b.additionsHalf).plus(Decimal.min(0, fullBase)));
  const amount = Decimal.max(0, fullBase).times(r).plus(halfBase.times(r).div(2)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return money2(Decimal.max(0, Decimal.min(amount, dec(b.bookValue))));
}

/**
 * Splits `total` by percentage shares. Each share is rounded to the paisa and the last one takes
 * what rounding leaves, so the parts always add back to the total. Shares must add up to 100.
 */
export function splitByShares(total: DecimalLike, shares: DecimalLike[]): string[] {
  const sum = shares.reduce<Decimal>((s, p) => s.plus(dec(p)), dec(0));
  if (!shares.length || !sum.eq(100)) throw new Error("Shares must add up to 100%.");
  const t = dec(total);
  let given = dec(0);
  return shares.map((p, i) => {
    if (i === shares.length - 1) return money2(t.minus(given));
    const part = dec(money2(t.times(dec(p)).div(100)));
    given = given.plus(part);
    return money2(part);
  });
}
