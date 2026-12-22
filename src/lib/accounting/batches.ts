/**
 * Batches (lots) of items kept in batches, with manufacturing and expiry dates.
 *
 * Every line that moves a batch-wise item names its batch. Stock coming in
 * finds the batch by number or creates it; stock going out must come from a
 * batch that has it in that godown, on that date and every day after. A line
 * going out with no batch takes the batch that expires first and has enough
 * (first expiry, first out). Expired batches can't be sold, only returned or
 * written off.
 */
import { Prisma, type StockBatch } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { badRequest, conflict } from "@/lib/errors";
import { formatDate, isoDate, parseISODate } from "@/lib/dates";
import { dec, Decimal } from "@/lib/money";
import { loadMovements } from "./stock";
import type { Movement } from "./stock-valuation";

export { batchFields, type BatchInput } from "./batch-input";
import type { BatchInput } from "./batch-input";

export type BatchNeed = {
  itemId: string;
  godownId: string;
  /** In the item's own units, positive. */
  qty: Decimal;
  inward: boolean;
  input: BatchInput;
  /** Transfers: the line coming in uses the batch the line going out (at this index) took. */
  sameAs?: number;
};

const fmtQty = (v: Decimal) => v.toDecimalPlaces(3).toString();
const keyOf = (godownId: string, batchId: string) => `${godownId}|${batchId}`;

/**
 * The least a batch holds in a godown on `date` or any later day, from its movements.
 * Taking that much out on `date` never leaves it short later on.
 */
export function availableFrom(movements: Pick<Movement, "date" | "qty">[], date: string) {
  const byDay = new Map<string, Decimal>();
  for (const m of movements) byDay.set(m.date, dec(byDay.get(m.date)).plus(m.qty));
  let balance = dec(0);
  let least: Decimal | null = null;
  for (const d of [...byDay.keys()].sort()) {
    balance = balance.plus(byDay.get(d)!);
    if (d >= date) least = least === null ? balance : Decimal.min(least, balance);
  }
  // Balance on `date` itself counts even with no movement that day.
  const onDate = [...byDay.entries()].filter(([d]) => d <= date).reduce((s, [, q]) => s.plus(q), dec(0));
  return least === null ? onDate : Decimal.min(least, onDate);
}

/**
 * The batch of each line (null for lines with no batch-wise item).
 * `selling`: invoices and delivery notes to customers, which can't take expired batches.
 * `label(i)` names line i in messages ("Line 2").
 */
export async function assignBatches(
  tx: Tx,
  workspaceId: string,
  date: string,
  needs: (BatchNeed | null)[],
  opts: { selling: boolean; label?: (i: number) => string },
): Promise<(string | null)[]> {
  const label = opts.label ?? ((i: number) => `Line ${i + 1}`);
  const itemIds = [...new Set(needs.filter(Boolean).map((n) => n!.itemId))];
  if (!itemIds.length) return needs.map(() => null);
  // One document at a time per item, so two can't both take a batch's last units.
  const items = await tx.$queryRaw<{ id: string; name: string; unit: string; batchWise: boolean; expiryDates: boolean }[]>`
    SELECT id, name, unit, "batchWise", "expiryDates" FROM stock_items WHERE "workspaceId" = ${workspaceId} AND id IN (${Prisma.join(itemIds)}) ORDER BY id FOR UPDATE`;
  const itemById = new Map(items.filter((i) => i.batchWise).map((i) => [i.id, i]));
  if (!itemById.size) return needs.map(() => null);
  const batches = await tx.stockBatch.findMany({ where: { workspaceId, itemId: { in: [...itemById.keys()] } }, orderBy: [{ expiryDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }] });
  const godowns = new Map((await tx.godown.findMany({ where: { workspaceId }, select: { id: true, name: true } })).map((g) => [g.id, g.name]));

  const movementsOf = new Map<string, Movement[]>();
  const movements = async (itemId: string) => {
    if (!movementsOf.has(itemId)) movementsOf.set(itemId, await loadMovements(tx, workspaceId, { to: "9999-12-31", itemId }));
    return movementsOf.get(itemId)!;
  };
  /** What earlier lines of this document already took from a batch in a godown. */
  const taken = new Map<string, Decimal>();
  const available = async (itemId: string, godownId: string, batchId: string) => {
    const own = (await movements(itemId)).filter((m) => m.godownId === godownId && m.stockBatchId === batchId);
    return availableFrom(own, date).minus(dec(taken.get(keyOf(godownId, batchId))));
  };
  const expired = (b: StockBatch) => Boolean(b.expiryDate && isoDate(b.expiryDate) < date);

  const result: (string | null)[] = [];
  for (const [i, need] of needs.entries()) {
    const item = need ? itemById.get(need.itemId) : undefined;
    if (!need || !item) {
      result.push(null);
      continue;
    }
    if (need.sameAs !== undefined) {
      result.push(result[need.sameAs] ?? null);
      continue;
    }
    const number = need.input.batch?.trim() || "";
    const expiry = need.input.expiry || "";
    const mfg = need.input.mfg || "";
    const found = number ? batches.find((b) => b.itemId === item.id && b.number.toLowerCase() === number.toLowerCase()) : undefined;

    if (need.inward) {
      if (!number) throw badRequest(`${label(i)}: enter the batch number of ${item.name}.`);
      if (mfg && expiry && mfg > expiry) throw badRequest(`${label(i)}: batch ${number} can't expire before it was made.`);
      if (found) {
        const has = found.expiryDate ? isoDate(found.expiryDate) : "";
        if (expiry && has && has !== expiry) throw conflict(`${label(i)}: batch ${found.number} of ${item.name} already expires on ${formatDate(has)}. Leave the expiry as it is, or use a new batch number.`);
        if ((expiry && !has) || (mfg && !found.mfgDate)) {
          const filled = await tx.stockBatch.update({ where: { id: found.id }, data: { ...(expiry && !has ? { expiryDate: parseISODate(expiry) } : {}), ...(mfg && !found.mfgDate ? { mfgDate: parseISODate(mfg) } : {}) } });
          batches.splice(batches.indexOf(found), 1, filled);
        }
        result.push(found.id);
      } else {
        if (item.expiryDates && !expiry) throw badRequest(`${label(i)}: enter the expiry date of batch ${number} of ${item.name}.`);
        const created = await tx.stockBatch.create({
          data: { workspaceId, itemId: item.id, number, expiryDate: expiry ? parseISODate(expiry) : null, mfgDate: mfg ? parseISODate(mfg) : null },
        });
        batches.push(created);
        result.push(created.id);
      }
      continue;
    }

    // Going out: the named batch, or the first to expire that has enough.
    const godown = godowns.get(need.godownId) ?? "the godown";
    let batch = found;
    if (number && !batch) throw badRequest(`${label(i)}: ${item.name} has no batch ${number}.`);
    if (!batch) {
      for (const b of batches.filter((x) => x.itemId === item.id)) {
        if (opts.selling && expired(b)) continue;
        if ((await available(item.id, need.godownId, b.id)).gte(need.qty)) {
          batch = b;
          break;
        }
      }
      if (!batch) {
        throw conflict(`${label(i)}: no single ${opts.selling ? "unexpired " : ""}batch of ${item.name} has ${fmtQty(need.qty)} ${item.unit} in ${godown}. Choose the batches, splitting the quantity over more lines.`);
      }
    }
    if (opts.selling && expired(batch)) {
      throw conflict(`${label(i)}: batch ${batch.number} of ${item.name} expired on ${formatDate(batch.expiryDate!)}. Sell another batch; return this one with a debit note or write it off with a stock journal.`);
    }
    const have = await available(item.id, need.godownId, batch.id);
    if (need.qty.gt(have)) {
      throw conflict(`${label(i)}: batch ${batch.number} of ${item.name} has only ${fmtQty(Decimal.max(have, 0))} ${item.unit} in ${godown} from ${formatDate(date)} on.`);
    }
    taken.set(keyOf(need.godownId, batch.id), dec(taken.get(keyOf(need.godownId, batch.id))).plus(need.qty));
    result.push(batch.id);
  }
  return result;
}

export type BatchStockRow = {
  batchId: string; itemId: string; itemName: string; unit: string; number: string;
  mfgDate: string | null; expiryDate: string | null; godownId: string; godownName: string; qty: string;
};

/**
 * What each batch holds per godown on a date. With `withEmpty`, batches with no stock are listed too
 * (once, with no godown), so forms can offer their numbers.
 */
export async function batchStock(workspaceId: string, opts: { asOf: string; itemIds?: string[]; withEmpty?: boolean }): Promise<BatchStockRow[]> {
  const items = await prisma.stockItem.findMany({
    where: { workspaceId, batchWise: true, ...(opts.itemIds ? { id: { in: opts.itemIds } } : {}) },
    select: { id: true, name: true, unit: true },
  });
  if (!items.length) return [];
  const itemById = new Map(items.map((i) => [i.id, i]));
  const [batches, godowns] = await Promise.all([
    prisma.stockBatch.findMany({ where: { workspaceId, itemId: { in: [...itemById.keys()] } } }),
    prisma.godown.findMany({ where: { workspaceId }, select: { id: true, name: true } }),
  ]);
  const godownName = new Map(godowns.map((g) => [g.id, g.name]));
  const movements = items.length === 1
    ? await loadMovements(prisma, workspaceId, { to: opts.asOf, itemId: items[0].id })
    : await loadMovements(prisma, workspaceId, { to: opts.asOf });
  const held = new Map<string, Decimal>();
  for (const m of movements) {
    if (!itemById.has(m.itemId) || m.date > opts.asOf) continue;
    const key = `${m.itemId}|${m.stockBatchId ?? ""}|${m.godownId}`;
    held.set(key, dec(held.get(key)).plus(m.qty));
  }
  const rows: BatchStockRow[] = [];
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const listed = new Set<string>();
  for (const [key, qty] of held) {
    if (qty.isZero()) continue;
    const [itemId, batchId, godownId] = key.split("|");
    const item = itemById.get(itemId)!;
    const b = batchId ? batchById.get(batchId) : undefined;
    if (batchId) listed.add(batchId);
    rows.push({
      batchId, itemId, itemName: item.name, unit: item.unit, number: b?.number ?? "",
      mfgDate: b?.mfgDate ? isoDate(b.mfgDate) : null, expiryDate: b?.expiryDate ? isoDate(b.expiryDate) : null,
      godownId, godownName: godownName.get(godownId) ?? "", qty: qty.toDecimalPlaces(3).toString(),
    });
  }
  // Batches with nothing left, so forms can still offer their numbers.
  if (opts.withEmpty) {
    for (const b of batches) {
      if (listed.has(b.id)) continue;
      const item = itemById.get(b.itemId)!;
      rows.push({ batchId: b.id, itemId: b.itemId, itemName: item.name, unit: item.unit, number: b.number, mfgDate: b.mfgDate ? isoDate(b.mfgDate) : null, expiryDate: b.expiryDate ? isoDate(b.expiryDate) : null, godownId: "", godownName: "", qty: "0" });
    }
  }
  return rows.sort((a, b) => a.itemName.localeCompare(b.itemName) || (a.expiryDate ?? "9999").localeCompare(b.expiryDate ?? "9999") || a.number.localeCompare(b.number) || a.godownName.localeCompare(b.godownName));
}
