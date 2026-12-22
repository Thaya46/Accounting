/**
 * Stock ageing (how long what's on hand has been sitting) and reorder status
 * (what's at or below its reorder level, counting what's already on order).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { parseISODate } from "@/lib/dates";
import { Decimal, dec, money2 } from "@/lib/money";
import { loadMovements, settingsOf } from "./stock";
import { byTime, summarise, type Movement } from "./stock-valuation";
import { takenQuantities } from "./trade-links";

const ZERO = new Decimal(0);
const q3 = (v: Decimal) => v.toDecimalPlaces(3).toFixed(3);

/** Age buckets in days: up to 30, 31–60, 61–90, 91–180, over 180. */
export const AGE_BUCKETS = [30, 60, 90, 180] as const;
export const AGE_LABELS = ["0–30 days", "31–60 days", "61–90 days", "91–180 days", "Over 180 days"];

/**
 * What's left of each receipt of one item on a date, oldest first. Stock goes
 * out first-in first-out, whatever the item's valuation, so what remains is the
 * latest stock in. Transfers between godowns don't change an item's age.
 * Receipts first make up any stock that went out without being there.
 */
export function remainingReceipts(movements: Movement[], asOf: string): { date: string; qty: Decimal }[] {
  const layers: { date: string; qty: Decimal }[] = [];
  let short = ZERO;
  for (const m of [...movements].filter((m) => m.kind !== "TRANSFER" && m.date <= asOf).sort(byTime)) {
    if (m.qty.gt(0)) {
      const fill = Decimal.min(short, m.qty);
      short = short.minus(fill);
      const rest = m.qty.minus(fill);
      if (rest.gt(0)) layers.push({ date: m.date, qty: rest });
    } else if (m.qty.lt(0)) {
      let need = m.qty.neg();
      while (need.gt(0) && layers.length) {
        const take = Decimal.min(need, layers[0].qty);
        layers[0].qty = layers[0].qty.minus(take);
        need = need.minus(take);
        if (layers[0].qty.isZero()) layers.shift();
      }
      short = short.plus(need);
    }
  }
  return layers;
}

/** Which bucket stock received on `date` falls in on `asOf`. */
export function bucketFor(date: string, asOf: string) {
  const age = Math.round((parseISODate(asOf).getTime() - parseISODate(date).getTime()) / 86_400_000);
  const i = AGE_BUCKETS.findIndex((limit) => age <= limit);
  return i === -1 ? AGE_BUCKETS.length : i;
}

export type AgeingRow = {
  id: string; name: string; unit: string; group: string | null;
  qty: string; value: string; oldest: string | null;
  buckets: { qty: string; value: string }[];
};

/** The stock on hand on a date, split by how long ago it came in, valued at each item's closing rate. */
export async function stockAgeing(workspaceId: string, asOf: string) {
  const [items, movements] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId }, include: { group: { select: { name: true } } }, orderBy: { name: "asc" } }),
    loadMovements(prisma, workspaceId, { to: asOf }),
  ]);
  const closing = summarise(movements, settingsOf(items), asOf, asOf);
  const byItem = new Map<string, Movement[]>();
  for (const m of movements) byItem.set(m.itemId, [...(byItem.get(m.itemId) ?? []), m]);

  const totals = AGE_LABELS.map(() => ZERO);
  let total = ZERO;
  const rows: AgeingRow[] = [];
  for (const item of items) {
    const c = closing.get(item.id)?.closing;
    if (!c || c.qty.lte(0)) continue;
    const layers = remainingReceipts(byItem.get(item.id) ?? [], asOf);
    const qty = AGE_LABELS.map(() => ZERO);
    for (const l of layers) qty[bucketFor(l.date, asOf)] = qty[bucketFor(l.date, asOf)].plus(l.qty);
    // Value each bucket at the closing rate; the oldest bucket with stock takes the rounding, so they add up.
    const value = c.value.toDecimalPlaces(2);
    const values = qty.map((q) => q.times(value).div(c.qty).toDecimalPlaces(2));
    const oldest = qty.findLastIndex((q) => q.gt(0));
    if (oldest >= 0) values[oldest] = values[oldest].plus(value.minus(values.reduce((s, v) => s.plus(v), ZERO)));
    values.forEach((v, i) => (totals[i] = totals[i].plus(v)));
    total = total.plus(value);
    rows.push({
      id: item.id, name: item.name, unit: item.unit, group: item.group?.name ?? null,
      qty: q3(c.qty), value: money2(value), oldest: layers[0]?.date ?? null,
      buckets: qty.map((q, i) => ({ qty: q3(q), value: money2(values[i]) })),
    });
  }
  return { asOf, labels: AGE_LABELS, rows, totals: totals.map(money2), total: money2(total) };
}

export type ReorderRow = {
  id: string; name: string; unit: string; group: string | null;
  closing: string; onOrder: string; reserved: string; available: string; reorderLevel: string;
  /** How far available stock is below the reorder level (zero when it isn't). */
  shortfall: string;
  status: "order" | "at-level" | "ok";
};

/** Pending quantities on open orders, per item: what's still to come in, and what's still to go out. */
async function pendingOrders(workspaceId: string) {
  const lines = await prisma.$queryRaw<{ id: string; itemId: string; kind: string; quantity: Prisma.Decimal; factor: Prisma.Decimal }[]>`
    SELECT l.id, l."stockItemId" AS "itemId", d.kind, l.quantity, l."unitFactor" AS factor
    FROM trade_document_lines l JOIN trade_documents d ON d.id = l."documentId"
    WHERE l."workspaceId" = ${workspaceId} AND d."workspaceId" = ${workspaceId} AND d.status = 'OPEN'
      AND d.kind IN ('PURCHASE_ORDER', 'SALES_ORDER') AND l."stockItemId" IS NOT NULL`;
  const taken = await takenQuantities(prisma, lines.map((l) => l.id));
  const onOrder = new Map<string, Decimal>();
  const reserved = new Map<string, Decimal>();
  for (const l of lines) {
    // Taken and left are in the order line's unit; stock counts the item's own.
    const left = Decimal.max(ZERO, dec(l.quantity).minus(taken.get(l.id) ?? ZERO)).times(dec(l.factor));
    const into = l.kind === "PURCHASE_ORDER" ? onOrder : reserved;
    into.set(l.itemId, (into.get(l.itemId) ?? ZERO).plus(left));
  }
  return { onOrder, reserved };
}

/**
 * Items with a reorder level, today: closing stock, plus what's on order from
 * suppliers, less what customers have ordered and not yet received. Below the
 * reorder level is time to order; on it, worth a look.
 */
export async function reorderStatus(workspaceId: string, today: string) {
  const [items, movements, pending] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, include: { group: { select: { name: true } } }, orderBy: { name: "asc" } }),
    loadMovements(prisma, workspaceId, { to: today }),
    pendingOrders(workspaceId),
  ]);
  const closing = summarise(movements, settingsOf(items), today, today);
  const rows: ReorderRow[] = [];
  let unset = 0;
  for (const item of items) {
    if (item.reorderLevel === null) {
      unset++;
      continue;
    }
    const level = dec(item.reorderLevel);
    const qty = closing.get(item.id)?.closing.qty ?? ZERO;
    const onOrder = pending.onOrder.get(item.id) ?? ZERO;
    const reserved = pending.reserved.get(item.id) ?? ZERO;
    const available = qty.plus(onOrder).minus(reserved);
    rows.push({
      id: item.id, name: item.name, unit: item.unit, group: item.group?.name ?? null,
      closing: q3(qty), onOrder: q3(onOrder), reserved: q3(reserved), available: q3(available), reorderLevel: q3(level),
      shortfall: q3(Decimal.max(ZERO, level.minus(available))),
      status: available.lt(level) ? "order" : available.eq(level) ? "at-level" : "ok",
    });
  }
  const rank = { order: 0, "at-level": 1, ok: 2 } as const;
  rows.sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
  return { today, rows, unset, toOrder: rows.filter((r) => r.status === "order").length };
}
