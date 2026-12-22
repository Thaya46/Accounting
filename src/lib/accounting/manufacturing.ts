/**
 * Manufacturing: bills of materials (what goes into making an item, per batch)
 * and manufacturing journals (making a batch: components go out of stock, the
 * item made comes in, with any by-products). Like other stock journals they
 * make no ledger entry. What was made is valued at report time from what its
 * components cost when used, plus the batch's other costs such as labour
 * (costProduction in stock-valuation.ts), as Tally does.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate, parseISODate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import { nextDocumentNumber } from "./billing";
import { godownQuantities, summarise } from "./stock-valuation";
import { loadCostedMovements, loadMovements, settingsOf } from "./stock";
import { assignBatches } from "./batches";
import { batchFields } from "./batch-input";

const quantity = z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/, "quantity").refine((x) => dec(x).gt(0), "quantity");
const amount = z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "amount");
const share = z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, "cost share");
const costLine = z.object({ description: z.string().trim().min(1).max(120), amount });

const fmtQty = (v: Decimal) => v.toDecimalPlaces(3).toString();
const ZERO = new Decimal(0);

/** By-products' shares must leave something for the item made. */
function checkShares(shares: string[]) {
  const total = shares.reduce((s, x) => s.plus(dec(x)), ZERO);
  if (total.gte(100)) throw badRequest(`By-products carry ${total.toString()}% of the cost between them. Keep it under 100%, so the item made carries the rest.`);
}

// ───────────────────────────── Bills of materials ─────────────────────────────

export const bomInput = z.object({
  id: z.string().optional(),
  item: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  quantity,
  notes: z.string().trim().max(400).optional(),
  active: z.boolean().optional(),
  components: z.array(z.object({ item: z.string().min(1), qty: quantity })).min(1).max(100),
  byproducts: z.array(z.object({ item: z.string().min(1), qty: quantity, share })).max(20),
  costs: z.array(costLine).max(20),
});

export async function saveBom(ctx: ServiceCtx, raw: z.input<typeof bomInput>) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Bills of materials need permission to manage accounts.");
  const v = bomInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const before = v.id ? await tx.billOfMaterials.findFirst({ where: { id: v.id, workspaceId }, include: { lines: { orderBy: { lineNo: "asc" } } } }) : null;
    if (v.id && !before) throw notFound("Bill of materials not found.");
    const ids = [...new Set([v.item, ...v.components.map((c) => c.item), ...v.byproducts.map((b) => b.item)])];
    const items = new Map((await tx.stockItem.findMany({ where: { workspaceId, id: { in: ids } } })).map((i) => [i.id, i]));
    const made = items.get(v.item);
    if (!made) throw badRequest("Choose the item this makes.");

    const listed = new Set<string>([made.id]);
    const check = (id: string, n: number, what: string) => {
      const item = items.get(id);
      if (!item) throw badRequest(`${what} ${n + 1}: choose an item from the list.`);
      if (item.id === made.id) throw badRequest(`${what} ${n + 1}: ${made.name} can't go into making itself.`);
      if (listed.has(item.id)) throw badRequest(`${item.name} is listed twice. Put it on one line.`);
      listed.add(item.id);
    };
    v.components.forEach((c, n) => check(c.item, n, "Component"));
    v.byproducts.forEach((b, n) => check(b.item, n, "By-product"));
    checkShares(v.byproducts.map((b) => b.share));

    const clash = await tx.billOfMaterials.findFirst({ where: { itemId: made.id, name: { equals: v.name, mode: "insensitive" }, ...(before ? { NOT: { id: before.id } } : {}) } });
    if (clash) throw conflict(`${made.name} already has a bill of materials called ${clash.name}.`);

    const lines = [
      ...v.components.map((c) => ({ kind: "COMPONENT", itemId: c.item, quantity: dec(c.qty).toFixed(3), description: null, amount: null, costShare: null })),
      ...v.byproducts.map((b) => ({ kind: "BYPRODUCT", itemId: b.item, quantity: dec(b.qty).toFixed(3), description: null, amount: null, costShare: dec(b.share).toFixed(2) })),
      ...v.costs.map((c) => ({ kind: "COST", itemId: null, quantity: null, description: c.description, amount: money2(c.amount), costShare: null })),
    ].map((l, i) => ({ ...l, workspaceId, lineNo: i + 1 }));
    const data = { itemId: made.id, name: v.name, quantity: dec(v.quantity).toFixed(3), notes: v.notes || null, isActive: v.active ?? true };
    let bom;
    if (before) {
      await tx.bomLine.deleteMany({ where: { bomId: before.id } });
      bom = await tx.billOfMaterials.update({ where: { id: before.id }, data: { ...data, lines: { create: lines } }, include: { lines: true } });
    } else {
      bom = await tx.billOfMaterials.create({ data: { ...data, workspaceId, lines: { create: lines } }, include: { lines: true } });
    }
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "BILL_OF_MATERIALS", entityId: bom.id, action: before ? "UPDATED" : "CREATED", before: before ?? undefined, after: bom, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return bom;
  });
}

/** A bill of materials, for the forms. */
export type BomView = {
  id: string; name: string; itemId: string; itemName: string; unit: string; quantity: string; notes: string | null; isActive: boolean;
  components: { item: string; qty: string }[];
  byproducts: { item: string; qty: string; share: string }[];
  costs: { description: string; amount: string }[];
};

export async function listBoms(workspaceId: string, opts: { activeOnly?: boolean } = {}): Promise<BomView[]> {
  const boms = await prisma.billOfMaterials.findMany({
    where: { workspaceId, ...(opts.activeOnly ? { isActive: true, item: { isActive: true } } : {}) },
    include: { item: { select: { name: true, unit: true } }, lines: { orderBy: { lineNo: "asc" } } },
    orderBy: [{ item: { name: "asc" } }, { name: "asc" }],
  });
  return boms.map((b) => ({
    id: b.id, name: b.name, itemId: b.itemId, itemName: b.item.name, unit: b.item.unit, quantity: fmtQty(dec(b.quantity)), notes: b.notes, isActive: b.isActive,
    components: b.lines.filter((l) => l.kind === "COMPONENT" && l.itemId).map((l) => ({ item: l.itemId!, qty: fmtQty(dec(l.quantity)) })),
    byproducts: b.lines.filter((l) => l.kind === "BYPRODUCT" && l.itemId).map((l) => ({ item: l.itemId!, qty: fmtQty(dec(l.quantity)), share: dec(l.costShare).toString() })),
    costs: b.lines.filter((l) => l.kind === "COST").map((l) => ({ description: l.description ?? "", amount: money2(dec(l.amount)) })),
  }));
}

// ───────────────────────────── Manufacturing journal ─────────────────────────────

const placed = z.object({ item: z.string().min(1), qty: quantity, godown: z.string().min(1) });
export const manufactureInput = z.object({
  date: z.string(),
  narration: z.string().trim().max(400).optional(),
  bom: z.string().optional(),
  /** The item made, how many, and the godown it goes into. */
  item: z.string().min(1),
  qty: quantity,
  godown: z.string().min(1),
  /** Items kept in batches: the batch made (and its dates). */
  ...batchFields,
  components: z.array(placed.extend(batchFields)).min(1).max(100),
  byproducts: z.array(placed.extend({ share, ...batchFields })).max(20),
  costs: z.array(costLine).max(20),
  requestId: z.string().uuid(),
});

/** Makes a batch: components leave their godowns and the item made (and any by-products) come in. */
export async function saveManufacture(ctx: ServiceCtx, raw: z.input<typeof manufactureInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Manufacturing journals need permission to create transactions.");
  const v = manufactureInput.parse(raw);
  const date = isoDate(parseISODate(v.date));
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const done = await tx.stockJournal.findUnique({ where: { requestId: v.requestId } });
    if (done) {
      if (done.workspaceId !== workspaceId) throw conflict("This form was already used. Reload the page.");
      return done;
    }
    // One stock journal at a time per workspace, so two can't both use the last units.
    const [settings] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const closed = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
    if (closed && date <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}. Use a later date.`);

    const ids = [...new Set([v.item, ...v.components.map((c) => c.item), ...v.byproducts.map((b) => b.item)])];
    const [items, godowns, bom] = await Promise.all([
      tx.stockItem.findMany({ where: { workspaceId, id: { in: ids } } }),
      tx.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null } }),
      v.bom ? tx.billOfMaterials.findFirst({ where: { id: v.bom, workspaceId } }) : null,
    ]);
    if (v.bom && !bom) throw badRequest("Choose a bill of materials from the list.");
    const itemById = new Map(items.map((i) => [i.id, i]));
    const godownById = new Map(godowns.map((g) => [g.id, g]));
    const active = (id: string, where: string) => {
      const item = itemById.get(id);
      if (!item || !item.isActive) throw badRequest(`${where}: choose an active stock item.`);
      if (item.serialNumbers) throw badRequest(`${where}: ${item.name} is kept by serial number, which manufacturing doesn't track yet. Use a stock journal to bring the units in or take them out.`);
      return item;
    };
    const godown = (id: string, where: string) => {
      if (!godownById.has(id)) throw badRequest(`${where}: choose an active godown.`);
      return id;
    };
    const made = active(v.item, "Item to make");
    godown(v.godown, "Item to make");
    if (bom && bom.itemId !== made.id) throw badRequest("That bill of materials makes a different item.");

    const outputs = new Set([made.id]);
    v.byproducts.forEach((b, n) => {
      const item = active(b.item, `By-product ${n + 1}`);
      godown(b.godown, `By-product ${n + 1}`);
      if (outputs.has(item.id)) throw badRequest(`${item.name} is already being made. Put it on one line.`);
      outputs.add(item.id);
    });
    v.components.forEach((c, n) => {
      const item = active(c.item, `Component ${n + 1}`);
      godown(c.godown, `Component ${n + 1}`);
      if (outputs.has(item.id)) throw badRequest(`${item.name} can't be both used and made in the same batch.`);
    });
    checkShares(v.byproducts.map((b) => b.share));

    // Components can't leave a godown that doesn't have them on that date.
    const need = new Map<string, Decimal>();
    for (const c of v.components) need.set(`${c.item}|${c.godown}`, dec(need.get(`${c.item}|${c.godown}`)).plus(dec(c.qty)));
    const held = godownQuantities(await loadMovements(tx, workspaceId, { to: date }), date);
    for (const [key, qty] of need) {
      const [itemId, godownId] = key.split("|");
      const have = dec(held.get(itemId)?.get(godownId));
      if (qty.gt(have)) {
        const item = itemById.get(itemId)!;
        throw conflict(`Only ${fmtQty(Decimal.max(have, 0))} ${item.unit} of ${item.name} ${have.eq(1) ? "was" : "were"} in ${godownById.get(godownId)!.name} on ${formatDate(date)}. ${fmtQty(qty)} ${item.unit} are needed.`);
      }
    }

    const costs = v.costs.map((c) => ({ description: c.description, amount: money2(c.amount) })).filter((c) => dec(c.amount).gt(0));
    const additional = costs.reduce((s, c) => s.plus(dec(c.amount)), ZERO);
    const lines = [
      ...v.components.map((c) => ({ itemId: c.item, godownId: c.godown, quantity: dec(c.qty).neg().toFixed(3), role: "CONSUME", costShare: null as string | null })),
      { itemId: made.id, godownId: v.godown, quantity: dec(v.qty).toFixed(3), role: "PRODUCE", costShare: null },
      ...v.byproducts.map((b) => ({ itemId: b.item, godownId: b.godown, quantity: dec(b.qty).toFixed(3), role: "BYPRODUCT", costShare: dec(b.share).toFixed(2) })),
    ];

    // Items kept in batches: components come out of batches (first to expire, unless named); what is made goes into one.
    const inputs = [...v.components, { batch: v.batch, expiry: v.expiry, mfg: v.mfg }, ...v.byproducts];
    const batchIds = await assignBatches(tx, workspaceId, date, lines.map((l, i) => ({
      itemId: l.itemId, godownId: l.godownId, qty: dec(l.quantity).abs(), inward: l.role !== "CONSUME",
      input: { batch: inputs[i].batch, expiry: inputs[i].expiry, mfg: inputs[i].mfg || (l.role === "CONSUME" ? undefined : date) },
    })), { selling: false, label: (i) => i < v.components.length ? `Component ${i + 1}` : i === v.components.length ? "Item to make" : `By-product ${i - v.components.length}` });

    const taken = async (n: string) => Boolean(await tx.stockJournal.findFirst({ where: { workspaceId, number: n }, select: { id: true } }));
    const number = await nextDocumentNumber(tx, workspaceId, "MANUFACTURE", date, ctx.workspace.fyStartMonth, "MJ", taken);
    const journal = await tx.stockJournal.create({
      data: {
        workspaceId, number, date: parseISODate(date), kind: "MANUFACTURE", narration: v.narration || null, requestId: v.requestId,
        bomId: bom?.id ?? null, costs: costs.length ? costs : undefined, additionalCost: additional.gt(0) ? money2(additional) : null,
        createdById: ctx.actor.id!, createdByName: ctx.actor.name,
        lines: { create: lines.map((l, i) => ({ ...l, workspaceId, lineNo: i + 1, batchId: batchIds[i] })) },
      },
    });
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "STOCK_JOURNAL", entityId: journal.id, action: "POSTED",
      after: { number, date, kind: "MANUFACTURE", bom: bom?.name ?? null, made: { item: made.name, qty: v.qty }, lines, costs }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return journal;
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** What a manufacturing journal's components cost and what each item made carries, as valued now. Null when it's cancelled. */
export async function manufactureCosting(workspaceId: string, journalId: string, date: Date) {
  const { batches } = await loadCostedMovements(prisma, workspaceId, { to: isoDate(date) });
  return batches.get(journalId) ?? null;
}

/** What one unit of each item costs on a date: its stock value per unit, or its purchase price when none is held. */
export async function unitCosts(workspaceId: string, asOf: string) {
  const items = await prisma.stockItem.findMany({ where: { workspaceId }, select: { id: true, valuation: true, purchaseRate: true } });
  const summary = summarise(await loadMovements(prisma, workspaceId, { to: asOf }), settingsOf(items), null, asOf);
  return new Map(items.map((i) => {
    const c = summary.get(i.id)!.closing;
    return [i.id, c.qty.gt(0) && c.value.gt(0) ? c.value.div(c.qty) : dec(i.purchaseRate)];
  }));
}
