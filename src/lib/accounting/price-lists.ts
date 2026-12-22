/**
 * Price levels (Wholesale, Retail, Dealer) and their price lists: each item's
 * price from a date, with quantity breaks and a discount (Tally's price list).
 * Customers can be put on a level, and their invoices and orders then pick
 * prices from it. Changing prices means a new list from a later date, so past
 * prices stay as they were.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { isoDate, parseISODate } from "@/lib/dates";
import { dec } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import type { PriceEntry, PriceLevelOption } from "./price-math";

function requireMasters(ctx: ServiceCtx) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Price lists need permission to manage accounts.");
}

/** Active price levels and every line of their lists, for forms and the POS counter. */
export async function priceData(workspaceId: string): Promise<{ levels: PriceLevelOption[]; entries: PriceEntry[] }> {
  const levels = await prisma.priceLevel.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } });
  if (!levels.length) return { levels: [], entries: [] };
  const entries = await prisma.priceListEntry.findMany({ where: { workspaceId, levelId: { in: levels.map((l) => l.id) } } });
  return {
    levels: levels.map((l) => ({ id: l.id, name: l.name, includesTax: l.includesTax })),
    entries: entries.map((e) => ({ levelId: e.levelId, itemId: e.itemId, from: isoDate(e.fromDate), minQty: dec(e.minQty).toString(), rate: dec(e.rate).toFixed(2), discount: dec(e.discountPct).toString() })),
  };
}

export const levelInput = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1).max(60),
  includesTax: z.boolean(),
  active: z.boolean().optional(),
});

export async function savePriceLevel(ctx: ServiceCtx, raw: z.input<typeof levelInput>) {
  requireMasters(ctx);
  const v = levelInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const before = v.id ? await tx.priceLevel.findFirst({ where: { id: v.id, workspaceId } }) : null;
    if (v.id && !before) throw notFound("Price level not found.");
    const clash = await tx.priceLevel.findFirst({ where: { workspaceId, name: { equals: v.name, mode: "insensitive" }, ...(before ? { NOT: { id: before.id } } : {}) } });
    if (clash) throw conflict(`There is already a price level called ${clash.name}.`);
    const data = { name: v.name, includesTax: v.includesTax, isActive: v.active ?? true };
    const level = before ? await tx.priceLevel.update({ where: { id: before.id }, data }) : await tx.priceLevel.create({ data: { ...data, workspaceId } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "PRICE_LEVEL", entityId: level.id, action: before ? "UPDATED" : "CREATED", before: before ?? undefined, after: level, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return level;
  });
}

const money = z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "rate");
export const priceListInput = z.object({
  levelId: z.string().min(1),
  from: z.string(),
  rows: z.array(z.object({
    item: z.string().min(1),
    minQty: z.union([z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/, "quantity"), z.literal("")]),
    rate: money,
    discount: z.union([z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$|^100(\.0{1,2})?$/, "discount"), z.literal("")]),
  })).max(5000),
});

/** Sets the whole list for a level from a date. Rows left without a price aren't kept. */
export async function savePriceList(ctx: ServiceCtx, raw: z.input<typeof priceListInput>) {
  requireMasters(ctx);
  const v = priceListInput.parse(raw);
  const from = isoDate(parseISODate(v.from));
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const level = await tx.priceLevel.findFirst({ where: { id: v.levelId, workspaceId } });
    if (!level) throw notFound("Price level not found.");
    const items = new Set((await tx.stockItem.findMany({ where: { workspaceId, id: { in: [...new Set(v.rows.map((r) => r.item))] } }, select: { id: true } })).map((i) => i.id));
    const seen = new Set<string>();
    const rows = v.rows.map((r) => {
      if (!items.has(r.item)) throw badRequest("Choose stock items from the list.");
      const minQty = dec(r.minQty || 0).toFixed(3);
      const key = `${r.item}|${minQty}`;
      if (seen.has(key)) throw badRequest("An item has two prices for the same quantity. Give each quantity break its own starting quantity.");
      seen.add(key);
      return { workspaceId, levelId: level.id, itemId: r.item, fromDate: parseISODate(from), minQty, rate: dec(r.rate).toFixed(2), discountPct: dec(r.discount || 0).toFixed(2) };
    });
    const before = await tx.priceListEntry.findMany({ where: { levelId: level.id, fromDate: parseISODate(from) } });
    await tx.priceListEntry.deleteMany({ where: { levelId: level.id, fromDate: parseISODate(from) } });
    if (rows.length) await tx.priceListEntry.createMany({ data: rows });
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "PRICE_LEVEL", entityId: level.id, action: rows.length ? "PRICE_LIST_SET" : "PRICE_LIST_DELETED",
      before: { from, lines: before.length }, after: { from, lines: rows.length, rows: rows.map((r) => ({ item: r.itemId, minQty: r.minQty, rate: r.rate, discount: r.discountPct })) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return { level, from, count: rows.length };
  });
}

/** Puts a customer on a price level, or takes them off (null). */
export async function setPartyPriceLevel(ctx: ServiceCtx, accountId: string, levelId: string | null) {
  requireMasters(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const account = await tx.account.findFirst({ where: { id: accountId, workspaceId } });
    if (!account) throw notFound("Ledger not found.");
    if (levelId && !(account.type === "ASSET" && (account.partyType === "DEBTOR" || account.subtype === "RECEIVABLE"))) throw badRequest("Only customer ledgers take a price level.");
    const level = levelId ? await tx.priceLevel.findFirst({ where: { id: levelId, workspaceId } }) : null;
    if (levelId && !level) throw notFound("Price level not found.");
    const updated = await tx.account.update({ where: { id: account.id }, data: { priceLevelId: level?.id ?? null } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "ACCOUNT", entityId: account.id, action: "UPDATED", before: { priceLevelId: account.priceLevelId }, after: { priceLevelId: updated.priceLevelId, priceLevel: level?.name ?? null }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return updated;
  });
}
