/**
 * Counting the stock in a godown. A count lists what the books say is there; people enter what they
 * find; booking it posts one stock journal that brings the books to the count. Items nobody counted
 * are left as they are. If that journal is cancelled, the count opens again.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { financialYearFor, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { nextDocumentNumber } from "./billing";
import { MAX_SERIALS, parseSerials, SERIAL_RE, serialPlaces } from "./serial-rules";
import { loadMovements, saveStockJournalIn, stockSummary } from "./stock";
import type { Movement } from "./stock-valuation";
import type { ServiceCtx } from "./transactions";

export const MAX_COUNT_LINES = 2000;
const q3 = (v: Decimal) => v.toDecimalPlaces(3).toFixed(3);
const keyOf = (itemId: string, batchId: string | null) => `${itemId}|${batchId ?? ""}`;

function requireCount(ctx: ServiceCtx) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Counting stock needs permission to create transactions.");
}
/** A count whose journal was cancelled is open again. */
const statusOf = (c: { status: string; journal: { status: string } | null }) => (c.status === "BOOKED" && c.journal?.status === "CANCELLED" ? "OPEN" : c.status) as "OPEN" | "BOOKED" | "CANCELLED";

/** What the books say is in a godown at the end of a day: by item and batch, and which serial numbers. */
function bookStock(movements: Movement[], godownId: string) {
  const qty = new Map<string, Decimal>();
  for (const m of movements) {
    if (m.godownId !== godownId) continue;
    const key = keyOf(m.itemId, m.stockBatchId ?? null);
    qty.set(key, dec(qty.get(key)).plus(m.qty));
  }
  const serials = new Map<string, string[]>();
  const byItem = new Map<string, Movement[]>();
  for (const m of movements) if (m.serials?.length) byItem.set(m.itemId, [...(byItem.get(m.itemId) ?? []), m]);
  for (const [itemId, own] of byItem) serials.set(itemId, [...serialPlaces(own)].filter(([, p]) => p.godownId === godownId).map(([s]) => s).sort());
  return { qty: (itemId: string, batchId: string | null) => dec(qty.get(keyOf(itemId, batchId))), batches: qty, serials: (itemId: string) => serials.get(itemId) ?? [] };
}

export const countInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), godown: z.string().min(1), group: z.string().optional(),
  /** Also items with none in the books, in case some turn up. */
  everything: z.boolean().optional(), note: z.string().trim().max(400).optional(),
});

export async function startCount(ctx: ServiceCtx, raw: z.input<typeof countInput>) {
  requireCount(ctx);
  const v = countInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const date = isoDate(parseISODate(v.date));
  if (date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The count's date is in the future.");
  return prisma.$transaction(async (tx) => {
    const [settings] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    if (settings?.closedThrough && date <= isoDate(settings.closedThrough)) throw badRequest(`The accounting period is closed through ${formatDate(isoDate(settings.closedThrough))}. Use a later date.`);
    const godown = await tx.godown.findFirst({ where: { id: v.godown, workspaceId, isActive: true, jobWorkerId: null } });
    if (!godown) throw badRequest("Choose the godown to count.");
    if (v.group && !(await tx.stockGroup.findFirst({ where: { id: v.group, workspaceId }, select: { id: true } }))) throw badRequest("Choose a stock group, or all of them.");
    const items = await tx.stockItem.findMany({ where: { workspaceId, isActive: true, ...(v.group ? { groupId: v.group } : {}) }, include: { group: { select: { name: true } }, batches: { select: { id: true, number: true, expiryDate: true } } } });
    if (!items.length) throw badRequest("There are no stock items to count.");
    const book = bookStock(await loadMovements(tx, workspaceId, { to: date }), godown.id);
    // "Item 2" before "Item 10", as on a shelf.
    items.sort((a, b) => (a.group?.name ?? "~").localeCompare(b.group?.name ?? "~") || a.name.localeCompare(b.name, "en", { numeric: true }));
    const lines: { itemId: string; batchId: string | null }[] = [];
    for (const i of items) {
      if (i.batchWise) {
        const batches = [...i.batches].sort((a, b) => (a.expiryDate?.getTime() ?? Infinity) - (b.expiryDate?.getTime() ?? Infinity) || a.number.localeCompare(b.number));
        for (const b of batches) if (!book.qty(i.id, b.id).isZero()) lines.push({ itemId: i.id, batchId: b.id });
        if (!book.qty(i.id, null).isZero()) lines.push({ itemId: i.id, batchId: null });
      } else if (v.everything || !book.qty(i.id, null).isZero()) lines.push({ itemId: i.id, batchId: null });
    }
    if (!lines.length) throw badRequest(`The books show nothing in ${godown.name} on ${formatDate(date)}. Tick "List every item" to count anyway.`);
    if (lines.length > MAX_COUNT_LINES) throw badRequest(`That is ${lines.length} lines. Count one stock group at a time (up to ${MAX_COUNT_LINES} lines).`);
    const number = await nextDocumentNumber(tx, workspaceId, "STOCK_COUNT", date, ctx.workspace.fyStartMonth, "SC", async (n) => Boolean(await tx.stockCount.findFirst({ where: { workspaceId, number: n }, select: { id: true } })));
    const count = await tx.stockCount.create({
      data: {
        workspaceId, number, date: parseISODate(date), godownId: godown.id, note: v.note || null, createdById: ctx.actor.id!, createdByName: ctx.actor.name,
        lines: { createMany: { data: lines.map((l, i) => ({ workspaceId, lineNo: i + 1, ...l })) } },
      },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_COUNT", entityId: count.id, action: "CREATED", after: { number, date, godown: godown.name, lines: lines.length }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return count;
  }, { maxWait: 10_000, timeout: 30_000 });
}

export async function listCounts(workspaceId: string) {
  const rows = await prisma.stockCount.findMany({
    where: { workspaceId }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 100,
    include: { godown: { select: { name: true } }, journal: { select: { id: true, number: true, status: true } }, _count: { select: { lines: true } } },
  });
  const done = await prisma.stockCountLine.groupBy({ by: ["countId"], where: { workspaceId, countId: { in: rows.map((r) => r.id) }, counted: { not: null } }, _count: true });
  const counted = new Map(done.map((d) => [d.countId, d._count]));
  return rows.map((r) => ({ id: r.id, number: r.number, date: isoDate(r.date), godown: r.godown.name, status: statusOf(r), note: r.note, lines: r._count.lines, counted: counted.get(r.id) ?? 0, by: r.createdByName, journal: r.journal }));
}

export type CountLine = {
  id: string; itemId: string; name: string; code: string | null; barcode: string | null; group: string | null; unit: string; altUnit: string | null; altFactor: string | null;
  batch: { number: string; expiry: string | null } | null;
  /** Kept in batches, but this stock is in none. */ loose: boolean;
  serial: boolean; book: string; bookSerials: string[]; counted: string | null; serials: string[]; note: string | null; rate: string;
};

const LINE_INCLUDE = { item: { include: { group: { select: { name: true } } } }, batch: true } satisfies Prisma.StockCountLineInclude;

export async function getCount(workspaceId: string, id: string, fyStartMonth: number) {
  const count = await prisma.stockCount.findFirst({ where: { id, workspaceId }, include: { godown: true, journal: { select: { id: true, number: true, status: true } }, lines: { include: LINE_INCLUDE, orderBy: { lineNo: "asc" } } } });
  if (!count) return null;
  const date = isoDate(count.date);
  const status = statusOf(count);
  const [movements, summary] = await Promise.all([status === "OPEN" ? loadMovements(prisma, workspaceId, { to: date }) : [], stockSummary(workspaceId, financialYearFor(date, fyStartMonth).from, date)]);
  const book = bookStock(movements, count.godownId);
  const rates = new Map(summary.rows.map((r) => [r.id, r.closing.rate]));
  const lines: CountLine[] = count.lines.map((l) => {
    const rate = dec(rates.get(l.itemId));
    return {
      id: l.id, itemId: l.itemId, name: l.item.name, code: l.item.sku, barcode: l.item.barcode, group: l.item.group?.name ?? null, unit: l.item.unit, altUnit: l.item.altUnit, altFactor: l.item.altFactor?.toString() ?? null,
      batch: l.batch ? { number: l.batch.number, expiry: l.batch.expiryDate ? isoDate(l.batch.expiryDate) : null } : null, loose: l.item.batchWise && !l.batchId, serial: l.item.serialNumbers,
      // A booked count keeps what the books said then.
      book: status === "OPEN" ? q3(book.qty(l.itemId, l.batchId)) : q3(dec(l.bookQty ?? 0)), bookSerials: status === "OPEN" && l.item.serialNumbers ? book.serials(l.itemId) : [],
      counted: l.counted === null ? null : q3(dec(l.counted)), serials: l.serials, note: l.note, rate: rate.gt(0) ? money2(rate) : money2(l.item.purchaseRate ?? 0),
    };
  });
  return {
    id: count.id, number: count.number, date, godown: { id: count.godownId, name: count.godown.name }, status, note: count.note, by: count.createdByName, bookedBy: count.bookedByName, bookedAt: count.bookedAt,
    journal: count.journal, reopened: count.status === "BOOKED" && status === "OPEN", lines,
  };
}
export type CountView = NonNullable<Awaited<ReturnType<typeof getCount>>>;

async function lockOpen(tx: Tx, workspaceId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM stock_counts WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const count = await tx.stockCount.findFirst({ where: { id, workspaceId }, include: { journal: { select: { status: true } }, godown: { select: { name: true } } } });
  if (!count) throw notFound("Stock count not found.");
  const status = statusOf(count);
  if (status !== "OPEN") throw conflict(status === "BOOKED" ? "This count is booked. Cancel its stock journal to change it." : "This count was cancelled.");
  return count;
}

export const foundInput = z.object({
  lines: z.array(z.object({
    id: z.string().min(1), counted: z.union([z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/), z.null()]),
    serials: z.string().max(25_000).optional(), note: z.string().trim().max(120).optional(),
  })).max(MAX_COUNT_LINES),
});

/** Keeps what has been counted so far. Only the lines sent change, so several people can count at once. */
export async function saveFound(ctx: ServiceCtx, id: string, raw: z.input<typeof foundInput>) {
  requireCount(ctx);
  const v = foundInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    await lockOpen(tx, workspaceId, id);
    await writeFound(tx, id, v.lines);
    return v.lines.length;
  }, { maxWait: 10_000, timeout: 30_000 });
}

async function writeFound(tx: Tx, countId: string, lines: z.output<typeof foundInput>["lines"]) {
  if (!lines.length) return;
  const own = new Map((await tx.stockCountLine.findMany({ where: { countId, id: { in: lines.map((l) => l.id) } }, include: { item: { select: { name: true, serialNumbers: true } } } })).map((l) => [l.id, l]));
  const seen = new Map<string, string>();
  for (const l of lines) {
    const line = own.get(l.id);
    if (!line) throw conflict("This count has changed. Reload the page.");
    let serials: string[] = [];
    let counted = l.counted;
    if (line.item.serialNumbers && counted !== null) {
      serials = parseSerials(l.serials);
      const bad = serials.find((s) => !SERIAL_RE.test(s));
      if (bad) throw badRequest(`${line.item.name}: "${bad.slice(0, 40)}" isn't a serial number. Use letters, digits and - / . _`);
      const twice = serials.find((s) => seen.has(`${line.itemId}|${s}`) || serials.indexOf(s) !== serials.lastIndexOf(s));
      if (twice) throw badRequest(`${line.item.name}: serial number ${twice} is listed twice.`);
      if (serials.length > MAX_SERIALS) throw badRequest(`${line.item.name}: list up to ${MAX_SERIALS} serial numbers.`);
      serials.forEach((s) => seen.set(`${line.itemId}|${s}`, l.id));
      counted = String(serials.length);
    }
    await tx.stockCountLine.update({ where: { id: l.id }, data: { counted, serials, note: l.note || null } });
  }
}

export const extraInput = z.object({
  item: z.string().min(1), batch: z.string().trim().max(30).optional(), expiry: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional(),
});

/** Adds an item, or a batch of one, that turned up but isn't on the sheet. */
export async function addToCount(ctx: ServiceCtx, id: string, raw: z.input<typeof extraInput>) {
  requireCount(ctx);
  const v = extraInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    await lockOpen(tx, workspaceId, id);
    const item = await tx.stockItem.findFirst({ where: { id: v.item, workspaceId, isActive: true } });
    if (!item) throw badRequest("Choose an active stock item.");
    let batchId: string | null = null;
    if (item.batchWise) {
      if (!v.batch) throw badRequest(`Enter the batch number on the ${item.name} you found.`);
      const known = await tx.stockBatch.findFirst({ where: { itemId: item.id, number: { equals: v.batch, mode: "insensitive" } } });
      if (!known && item.expiryDates && !v.expiry) throw badRequest(`Batch ${v.batch} of ${item.name} is new here. Enter its expiry date too.`);
      batchId = (known ?? (await tx.stockBatch.create({ data: { workspaceId, itemId: item.id, number: v.batch, expiryDate: v.expiry ? parseISODate(v.expiry) : null } }))).id;
    }
    if (await tx.stockCountLine.findFirst({ where: { countId: id, itemId: item.id, batchId }, select: { id: true } })) throw conflict(`${item.name}${v.batch && item.batchWise ? `, batch ${v.batch},` : ""} is already on the sheet.`);
    const last = await tx.stockCountLine.aggregate({ where: { countId: id }, _max: { lineNo: true }, _count: true });
    if (last._count >= MAX_COUNT_LINES) throw conflict(`A count can have up to ${MAX_COUNT_LINES} lines.`);
    await tx.stockCountLine.create({ data: { workspaceId, countId: id, lineNo: (last._max.lineNo ?? 0) + 1, itemId: item.id, batchId } });
    return item.name;
  });
}

/**
 * Posts one stock journal with the difference between what was found and what the books say on the
 * count's date, then closes the count. `lines`: the latest entries from the screen, saved first.
 */
export async function bookCount(ctx: ServiceCtx, id: string, raw: z.input<typeof foundInput> = { lines: [] }) {
  requireCount(ctx);
  const v = foundInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    // The same lock stock journals take, so nothing moves between comparing and booking.
    await tx.$queryRaw`SELECT "workspaceId" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const count = await lockOpen(tx, workspaceId, id);
    await writeFound(tx, id, v.lines);
    const date = isoDate(count.date);
    const lines = await tx.stockCountLine.findMany({ where: { countId: id, counted: { not: null } }, include: LINE_INCLUDE, orderBy: { lineNo: "asc" } });
    if (!lines.length) throw badRequest("Nothing is counted yet. Enter what was found first.");
    const book = bookStock(await loadMovements(tx, workspaceId, { to: date }), count.godownId);
    const changes: { item: string; qty: string; from: string; direction: "in" | "out"; batch?: string; expiry?: string; serials?: string }[] = [];
    for (const l of lines) {
      const said = book.qty(l.itemId, l.batchId);
      await tx.stockCountLine.update({ where: { id: l.id }, data: { bookQty: q3(said) } });
      const base = { item: l.itemId, from: count.godownId, ...(l.batch ? { batch: l.batch.number, expiry: l.batch.expiryDate ? isoDate(l.batch.expiryDate) : "" } : {}) };
      if (l.item.serialNumbers) {
        const here = book.serials(l.itemId);
        // Units the books hold without a number can't be told apart, so they can't be written off by a list.
        if (!said.eq(here.length)) throw conflict(`${l.item.name}: the books have ${q3(said)} in ${count.godown.name}, but ${here.length} serial ${here.length === 1 ? "number" : "numbers"}. Give every unit its number first, under Serial numbers.`);
        const lost = here.filter((s) => !l.serials.includes(s)), extra = l.serials.filter((s) => !here.includes(s));
        if (lost.length) changes.push({ ...base, qty: String(lost.length), direction: "out", serials: lost.join(" ") });
        if (extra.length) changes.push({ ...base, qty: String(extra.length), direction: "in", serials: extra.join(" ") });
        continue;
      }
      const diff = dec(l.counted).minus(said);
      if (diff.isZero()) continue;
      if (l.item.batchWise && !l.batch) throw conflict(`${l.item.name}: this stock isn't in any batch, so its difference can't be booked. Put its opening stock into batches first, on the item's page.`);
      changes.push({ ...base, qty: q3(diff.abs()), direction: diff.gt(0) ? "in" : "out" });
    }
    const journal = changes.length
      ? await saveStockJournalIn(tx, ctx, { kind: "ADJUSTMENT", date, narration: `Stock count ${count.number}, ${count.godown.name}`, lines: changes, requestId: randomUUID() })
      : null;
    await tx.stockCount.update({ where: { id }, data: { status: "BOOKED", journalId: journal?.id ?? null, bookedAt: new Date(), bookedByName: ctx.actor.name } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_COUNT", entityId: id, action: "BOOKED", after: { number: count.number, counted: lines.length, differences: changes.length, journal: journal?.number ?? null }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { journal, counted: lines.length, differences: changes.length };
  }, { maxWait: 10_000, timeout: 60_000 });
}

export async function cancelCount(ctx: ServiceCtx, id: string) {
  requireCount(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const count = await lockOpen(tx, workspaceId, id);
    await tx.stockCount.update({ where: { id }, data: { status: "CANCELLED" } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_COUNT", entityId: id, action: "CANCELLED", before: { status: "OPEN" }, after: { status: "CANCELLED" }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return count;
  });
}
