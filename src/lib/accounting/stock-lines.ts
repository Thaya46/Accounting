/**
 * The stock side of an invoice, bill or note line: which item it is and which
 * godown it leaves or enters. Lines without an item (services, freight,
 * anything not kept in stock) stay as they are.
 */
import type { Tx } from "@/lib/db";
import { badRequest } from "@/lib/errors";

export type StockRef = { stockItem?: string; godown?: string; unit?: string };
/** factor: how many of the item's own units one of the line's units holds (12 for a box of 12). */
export type StockLine = { stockItemId: string; godownId: string; unit: string; factor: string; name: string } | null;

/** The godown stock goes to when none is chosen: the oldest active one, created if there is none. */
export async function defaultGodown(tx: Tx, workspaceId: string) {
  const found = await tx.godown.findFirst({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" } });
  if (found) return found;
  const any = await tx.godown.findFirst({ where: { workspaceId, name: "Main Location" } });
  if (any) return tx.godown.update({ where: { id: any.id }, data: { isActive: true } });
  return tx.godown.create({ data: { workspaceId, name: "Main Location" } });
}

/**
 * Checks each line's item and godown. The unit is the item's own, or its
 * alternate unit when it has one and the line asks for it; stock always moves
 * in the item's own units, so quantities add up.
 */
export async function resolveStockLines(tx: Tx, workspaceId: string, lines: StockRef[]): Promise<StockLine[]> {
  const itemIds = [...new Set(lines.map((l) => l.stockItem).filter(Boolean))] as string[];
  if (!itemIds.length) return lines.map(() => null);
  const [items, godowns] = await Promise.all([
    tx.stockItem.findMany({ where: { workspaceId, id: { in: itemIds } } }),
    tx.godown.findMany({ where: { workspaceId, isActive: true } }),
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const godownIds = new Set(godowns.map((g) => g.id));
  const withWorker = new Set(godowns.filter((g) => g.jobWorkerId).map((g) => g.id));
  const fallback = lines.some((l) => l.stockItem && !l.godown) ? await defaultGodown(tx, workspaceId) : null;
  return lines.map((l, n) => {
    if (!l.stockItem) return null;
    const item = itemById.get(l.stockItem);
    if (!item) throw badRequest(`Line ${n + 1}: choose a stock item from the list.`);
    if (!item.isActive) throw badRequest(`Line ${n + 1}: ${item.name} is inactive. Reactivate it under Inventory first.`);
    if (l.godown && !godownIds.has(l.godown)) throw badRequest(`Line ${n + 1}: choose an active godown.`);
    if (l.godown && withWorker.has(l.godown)) throw badRequest(`Line ${n + 1}: that godown is stock with a job worker. It moves only under Inventory → Job work.`);
    const alt = item.altUnit && item.altFactor && l.unit === item.altUnit;
    return { stockItemId: item.id, godownId: l.godown || fallback!.id, unit: alt ? item.altUnit! : item.unit, factor: alt ? item.altFactor!.toString() : "1", name: item.name };
  });
}
