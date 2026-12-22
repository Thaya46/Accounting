/**
 * Price lists, shared by the invoice and order forms, the POS counter and the
 * server: which price an item gets at a price level on a date for a quantity.
 * No database access, so forms can use it.
 */
import { dec, money2 } from "@/lib/money";

export type PriceLevelOption = { id: string; name: string; includesTax: boolean };
/** One price list line: from a date, for quantities from minQty up. */
export type PriceEntry = { levelId: string; itemId: string; from: string; minQty: string; rate: string; discount: string };

const num = (v: string | null | undefined) => (v && /^\d+(\.\d+)?$/.test(v.trim()) ? dec(v.trim()) : dec(0));

/**
 * The price list line for an item: the latest list at that level dated on or
 * before the day, and in it the largest quantity break the quantity reaches.
 */
export function pickPrice(entries: PriceEntry[], levelId: string, itemId: string, date: string, qty: string): PriceEntry | null {
  const mine = entries.filter((e) => e.levelId === levelId && e.itemId === itemId && e.from <= date);
  if (!mine.length) return null;
  const latest = mine.reduce((a, e) => (e.from > a ? e.from : a), "");
  const q = num(qty);
  const slabs = mine.filter((e) => e.from === latest && num(e.minQty).lte(q));
  if (!slabs.length) return null;
  return slabs.reduce((a, e) => (num(e.minQty).gt(num(a.minQty)) ? e : a));
}

/** A price that includes GST, as the price before tax that an invoice line carries. */
export function priceBeforeTax(rate: string, gstRate: string) {
  return money2(num(rate).times(100).div(dec(100).plus(num(gstRate))));
}

/**
 * What to charge for an item: from the price level's list when it has one,
 * else the item's own selling price. Prices are always before GST.
 */
export function quotePrice(
  levels: PriceLevelOption[],
  entries: PriceEntry[],
  levelId: string,
  item: { id: string; gstRate: string; salesRate: string | null },
  date: string,
  qty: string,
): { price: string; discount: string; level: PriceLevelOption | null } | null {
  const level = levels.find((l) => l.id === levelId) ?? null;
  const hit = level ? pickPrice(entries, level.id, item.id, date, qty) : null;
  if (level && hit) {
    return { price: level.includesTax ? priceBeforeTax(hit.rate, item.gstRate) : money2(hit.rate), discount: num(hit.discount).isZero() ? "" : num(hit.discount).toString(), level };
  }
  return item.salesRate ? { price: money2(item.salesRate), discount: "", level: null } : null;
}

/** "1,250.00" style trimming for form inputs: 1250 not 1250.00, 12.5 not 12.50. */
export const plain = (v: string) => String(Number(v));
