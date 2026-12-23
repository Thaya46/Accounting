/**
 * Inventory: stock items, godowns, opening stock and stock journals, and the
 * stock movements that invoices, bills and notes make. Stock is valued at
 * report time (stock-valuation.ts), as Tally does. Only opening stock touches
 * the ledger: it sits in the Stock-in-hand ledger against Opening Balance
 * Equity, so the books balance from day one.
 */
import { Prisma, type StockItem } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { addDays, formatDate, isoDate, parseISODate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import { HSN_RE, UQC_CODES } from "./invoice-math";
import { nextDocumentNumber } from "./billing";
import { writeOpeningBalance } from "./opening";
import { defaultGodown } from "./stock-lines";
import { assignBatches, availableFrom, type BatchNeed } from "./batches";
import { batchFields } from "./batch-input";
import { checkSerials, serialConflict, type SerialNeed } from "./serials";
import { assertChallanCancellable } from "./job-work";
import { costProduction, godownQuantities, playItem, summarise, totalValues, type BatchCost, type BatchRole, type ItemSetting, type Movement, type MovementKind, type Valuation } from "./stock-valuation";

// ───────────────────────────── Movements ─────────────────────────────

const VOUCHER: Record<string, { kind: MovementKind; sign: 1 | -1; label: string }> = {
  PURCHASE: { kind: "PURCHASE", sign: 1, label: "Supplier bill" },
  SALES: { kind: "SALE", sign: -1, label: "Sales invoice" },
  CREDIT_NOTE: { kind: "SALES_RETURN", sign: 1, label: "Credit note" },
  DEBIT_NOTE: { kind: "PURCHASE_RETURN", sign: -1, label: "Debit note" },
};

type LineRow = {
  lineId: string; itemId: string; godownId: string | null; batchId: string | null; serials: string[] | null; quantity: Prisma.Decimal; taxableValue: Prisma.Decimal; lineNo: number; id: string; voucherType: string;
  status: string; date: string; reversedOn: string | null; number: string; partyName: string | null; createdAt: Date;
};
type NoteRow = { lineId: string; itemId: string; godownId: string | null; batchId: string | null; serials: string[] | null; quantity: Prisma.Decimal; taxableValue: Prisma.Decimal; lineNo: number; id: string; kind: string; date: string; number: string; partyName: string; createdAt: Date };
type JournalRow = {
  itemId: string; godownId: string; batchId: string | null; serials: string[] | null; quantity: Prisma.Decimal; value: Prisma.Decimal | null; lineNo: number; id: string; number: string; kind: string; sourceId: string | null; date: string; createdAt: Date; narration: string | null;
  role: string | null; costShare: Prisma.Decimal | null; additionalCost: Prisma.Decimal | null;
};

const JOURNAL_LABEL: Record<string, string> = { TRANSFER: "Stock transfer", ADJUSTMENT: "Stock adjustment", MANUFACTURE: "Manufacturing journal", JOB_OUT: "Sent for job work", JOB_IN: "Back from job work" };

/**
 * Every stock movement up to a date (and for one item, if given). Drafts, rejected and cancelled vouchers don't move stock.
 * What manufacturing made is costed from its components, so those movements come with their cost set.
 */
export async function loadMovements(db: Tx, workspaceId: string, f: { to: string; itemId?: string }): Promise<Movement[]> {
  return (await loadCostedMovements(db, workspaceId, f)).movements;
}

/** Movements, with what each manufacturing batch cost. */
export async function loadCostedMovements(db: Tx, workspaceId: string, f: { to: string; itemId?: string }): Promise<{ movements: Movement[]; batches: Map<string, BatchCost> }> {
  // A made item's cost depends on other items' movements, so value everything and keep its own.
  if (f.itemId && (await db.stockJournalLine.findFirst({ where: { workspaceId, itemId: f.itemId, role: { in: ["PRODUCE", "BYPRODUCT"] }, journal: { status: "POSTED" } }, select: { id: true } }))) {
    const all = await loadCostedMovements(db, workspaceId, { to: f.to });
    return { movements: all.movements.filter((m) => m.itemId === f.itemId), batches: all.batches };
  }
  const to = isoDate(parseISODate(f.to));
  const movements: Movement[] = [];

  const settings = await db.workspaceSettings.findUnique({ where: { workspaceId }, select: { stockOpeningDate: true } });
  const openDate = settings?.stockOpeningDate ? isoDate(settings.stockOpeningDate) : null;
  if (openDate && openDate <= to) {
    const scope = { workspaceId, ...(f.itemId ? { itemId: f.itemId } : {}) };
    const [openings, splits] = await Promise.all([db.stockOpening.findMany({ where: scope }), db.stockOpeningBatch.findMany({ where: scope })]);
    for (const o of openings) {
      if (dec(o.quantity).isZero()) continue;
      const ref = { id: "", number: "", label: "Opening stock" };
      // Opening stock split into batches: each batch carries its share of the value; the rest has no batch.
      let qty = dec(o.quantity);
      let value = dec(o.value);
      for (const b of splits.filter((x) => x.itemId === o.itemId && x.godownId === o.godownId)) {
        const q = Decimal.min(dec(b.quantity), qty);
        if (!q.gt(0)) continue;
        const cost = q.eq(qty) ? value : dec(money2(value.times(q).div(qty)));
        movements.push({ itemId: o.itemId, godownId: o.godownId, date: openDate, qty: q, cost, kind: "OPENING", order: 0, ref, stockBatchId: b.batchId });
        qty = qty.minus(q);
        value = value.minus(cost);
      }
      if (qty.gt(0)) movements.push({ itemId: o.itemId, godownId: o.godownId, date: openDate, qty, cost: value, kind: "OPENING", order: 0, ref, ...(o.serials?.length ? { serials: o.serials } : {}) });
    }
  }

  const itemLines = f.itemId ? Prisma.sql`AND l."stockItemId" = ${f.itemId}` : Prisma.empty;
  const lines = await db.$queryRaw<LineRow[]>`
    SELECT l.id AS "lineId", l."stockItemId" AS "itemId", l."godownId", l."batchId", l.serials, l.quantity * l."unitFactor" AS quantity, l."taxableValue", l."lineNo", t.id, t."voucherType", t.status,
      to_char(t.date, 'YYYY-MM-DD') AS date, to_char(r.date, 'YYYY-MM-DD') AS "reversedOn",
      COALESCE(t."invoiceNumber", t.reference, 'TXN-' || lpad(t.number::text, 4, '0')) AS number, t."partyName", t."createdAt"
    FROM invoice_lines l
    JOIN transactions t ON t.id = l."transactionId"
    LEFT JOIN journal_entries r ON r.id = t."reversalEntryId"
    LEFT JOIN trade_document_lines sl ON sl.id = l."sourceLineId"
    LEFT JOIN trade_documents sd ON sd.id = sl."documentId"
    WHERE l."workspaceId" = ${workspaceId} AND l."stockItemId" IS NOT NULL ${itemLines}
      AND t.status IN ('POSTED', 'REVERSED') AND t.date <= ${to}::date
      AND (t."voucherType" IN ('SALES', 'PURCHASE') OR (t."voucherType" IN ('CREDIT_NOTE', 'DEBIT_NOTE') AND t."noteReason" = 'RETURN'))
      -- Billing a delivery or receipt note doesn't move the stock a second time.
      AND (sd.kind IS NULL OR sd.kind NOT IN ('DELIVERY_NOTE', 'RECEIPT_NOTE'))`;
  // Customs duty on a bill of entry linked to an import bill is part of what its goods cost, shared by value.
  const imported = [...new Set(lines.filter((l) => l.voucherType === "PURCHASE").map((l) => l.id))];
  const duties = imported.length
    ? await db.$queryRaw<{ purchaseId: string; duty: string }[]>`SELECT b."purchaseId", sum(b."basicDuty" + b."welfareSurcharge" + b."otherDuty")::text AS duty
        FROM bills_of_entry b JOIN transactions t ON t.id = b."transactionId"
        WHERE b."workspaceId" = ${workspaceId} AND b."purchaseId" = ANY(${imported}) AND t.status = 'POSTED' GROUP BY 1`
    : [];
  const dutyShare = new Map<string, Decimal>();
  for (const d of duties) {
    const own = lines.filter((l) => l.id === d.purchaseId && l.voucherType === "PURCHASE");
    const total = own.reduce((s, l) => s.plus(dec(l.taxableValue)), dec(0));
    let left = dec(d.duty);
    own.forEach((l, i) => {
      const share = i === own.length - 1 || !total.gt(0) ? left : dec(money2(dec(d.duty).times(dec(l.taxableValue)).div(total)));
      dutyShare.set(`${l.id}:${l.lineNo}`, share);
      left = left.minus(share);
    });
  }
  for (const l of lines) {
    const v = VOUCHER[l.voucherType];
    const qty = dec(l.quantity).times(v.sign);
    const order = l.createdAt.getTime() * 1000 + l.lineNo;
    const ref = { id: l.id, number: l.number, label: v.label, party: l.partyName, href: `/transactions/${l.id}` };
    const godownId = l.godownId ?? "";
    const serials = l.serials?.length ? { serials: l.serials } : {};
    const cost = v.kind === "PURCHASE" ? dec(l.taxableValue).plus(l.voucherType === "PURCHASE" ? (dutyShare.get(`${l.id}:${l.lineNo}`) ?? 0) : 0) : null;
    movements.push({ itemId: l.itemId, godownId, date: l.date, qty, cost, kind: v.kind, order, ref, lineId: l.lineId, stockBatchId: l.batchId, ...serials });
    // A reversed voucher takes its stock back on the day it was reversed.
    if (l.status === "REVERSED" && l.reversedOn && l.reversedOn <= to) {
      movements.push({ itemId: l.itemId, godownId, date: l.reversedOn, qty: qty.neg(), cost: null, kind: v.kind, reversal: true, order, ref: { ...ref, label: `${v.label} reversed` }, lineId: l.lineId, stockBatchId: l.batchId, ...serials });
    }
  }

  // Delivery notes send stock out and receipt notes bring it in, valued at the note's rate.
  const noteLines = f.itemId ? Prisma.sql`AND l."stockItemId" = ${f.itemId}` : Prisma.empty;
  const notes = await db.$queryRaw<NoteRow[]>`
    SELECT l.id AS "lineId", l."stockItemId" AS "itemId", l."godownId", l."batchId", l.serials, l.quantity * l."unitFactor" AS quantity, l."taxableValue", l."lineNo", d.id, d.kind, to_char(d.date, 'YYYY-MM-DD') AS date, d.number, d."partyName", d."createdAt"
    FROM trade_document_lines l JOIN trade_documents d ON d.id = l."documentId"
    WHERE l."workspaceId" = ${workspaceId} AND l."stockItemId" IS NOT NULL ${noteLines}
      AND d.kind IN ('DELIVERY_NOTE', 'RECEIPT_NOTE') AND d.status <> 'CANCELLED' AND d.date <= ${to}::date`;
  for (const l of notes) {
    const inward = l.kind === "RECEIPT_NOTE";
    movements.push({
      itemId: l.itemId, godownId: l.godownId ?? "", date: l.date, qty: dec(l.quantity).times(inward ? 1 : -1), cost: inward ? dec(l.taxableValue) : null,
      kind: inward ? "PURCHASE" : "SALE", order: l.createdAt.getTime() * 1000 + l.lineNo, lineId: l.lineId, stockBatchId: l.batchId, ...(l.serials?.length ? { serials: l.serials } : {}),
      ref: { id: l.id, number: l.number, label: inward ? "Receipt note" : "Delivery note", party: l.partyName, href: `/orders/${l.id}` },
    });
  }

  const journalLines = f.itemId ? Prisma.sql`AND jl."itemId" = ${f.itemId}` : Prisma.empty;
  const journals = await db.$queryRaw<JournalRow[]>`
    SELECT jl."itemId", jl."godownId", jl."batchId", jl.serials, jl.quantity, jl.value, jl."lineNo", jl.role, jl."costShare", j.id, j.number, j.kind, j."sourceId", to_char(j.date, 'YYYY-MM-DD') AS date, j."createdAt", j.narration, j."additionalCost"
    FROM stock_journal_lines jl JOIN stock_journals j ON j.id = jl."journalId"
    WHERE jl."workspaceId" = ${workspaceId} AND j.status = 'POSTED' AND j.date <= ${to}::date ${journalLines}`;
  for (const j of journals) {
    const qty = dec(j.quantity);
    // Manufacturing, and processed goods back from a job worker, are costed from what went into them.
    const made = (j.kind === "MANUFACTURE" || j.kind === "JOB_IN") && j.role && j.role !== "RETURN" ? (j.role as BatchRole) : null;
    // Goods sent to a job worker, or back as they were, only change godown. Their value is the challan's, not a cost.
    const moved = j.kind === "TRANSFER" || j.kind === "JOB_OUT" || j.kind === "JOB_IN";
    const kind: MovementKind = made ? (made === "CONSUME" ? "CONSUME" : "PRODUCE") : moved ? "TRANSFER" : qty.gt(0) ? "ADJUST_IN" : "ADJUST_OUT";
    const label = j.kind === "JOB_IN" && made ? (made === "CONSUME" ? "Used in job work" : "Received from job work") : made === "CONSUME" ? "Used in manufacturing" : made ? "Manufactured" : (JOURNAL_LABEL[j.kind] ?? "Stock journal");
    movements.push({
      itemId: j.itemId, godownId: j.godownId, date: j.date, qty, cost: made || moved || j.value === null ? null : dec(j.value), kind,
      order: j.createdAt.getTime() * 1000 + j.lineNo, stockBatchId: j.batchId, ...(j.serials?.length ? { serials: j.serials } : {}),
      ref: { id: j.id, number: j.number, label, party: j.narration, href: j.kind === "JOB_OUT" || j.kind === "JOB_IN" ? `/inventory/job-work/${j.kind === "JOB_IN" ? j.sourceId : j.id}` : `/inventory/journal/${j.id}` },
      ...(made ? { batch: { id: j.id, role: made, line: j.lineNo, share: j.costShare === null ? null : dec(j.costShare), extra: dec(j.additionalCost) } } : {}),
    });
  }
  if (!movements.some((m) => m.batch)) return { movements, batches: new Map() };
  const items = await db.stockItem.findMany({ where: { workspaceId }, select: { id: true, valuation: true, purchaseRate: true } });
  return { movements, batches: costProduction(movements, settingsOf(items)) };
}

type ItemRow = Pick<StockItem, "id" | "valuation" | "purchaseRate">;
export const settingsOf = (items: ItemRow[]) =>
  new Map<string, ItemSetting>(items.map((i) => [i.id, { valuation: (i.valuation === "FIFO" ? "FIFO" : "AVERAGE") as Valuation, fallbackRate: dec(i.purchaseRate) }]));

// ───────────────────────────── Reports ─────────────────────────────

/** Total stock value on each date, or null when the workspace keeps no stock items. */
export async function stockValuesOn(workspaceId: string, dates: string[]): Promise<Map<string, Decimal> | null> {
  const items = await prisma.stockItem.findMany({ where: { workspaceId }, select: { id: true, valuation: true, purchaseRate: true } });
  if (!items.length || !dates.length) return null;
  const last = dates.reduce((a, b) => (a > b ? a : b));
  const movements = await loadMovements(prisma, workspaceId, { to: last });
  return totalValues(movements, settingsOf(items), dates);
}

/**
 * The stock adjustment the P&L and balance sheet make. Purchases are expensed
 * as in Tally; closing stock comes back as an asset. `ledger` is what the
 * Stock-in-hand ledger holds (opening stock), which the valuation replaces.
 */
export async function stockForStatements(workspaceId: string, from: string | null, to: string) {
  const dates = from ? [addDays(from, -1), to] : [to];
  const values = await stockValuesOn(workspaceId, dates);
  if (!values) return null;
  // Rounded to paise, so the statements add up to what they show.
  return { opening: from ? dec(money2(values.get(addDays(from, -1))!)) : new Decimal(0), closing: dec(money2(values.get(to)!)) };
}

export type StockSummaryRow = {
  id: string; name: string; sku: string | null; unit: string; group: string | null; valuation: string; isActive: boolean;
  opening: { qty: string; value: string }; inward: { qty: string; value: string }; outward: { qty: string; value: string };
  closing: { qty: string; value: string; rate: string }; reorderLevel: string | null; low: boolean; negative: boolean;
  godowns: Record<string, string>;
};

const q3 = (v: Decimal) => v.toDecimalPlaces(3).toFixed(3);

/** Tally's stock summary: opening, in, out and closing for each item, with quantities by godown. */
export async function stockSummary(workspaceId: string, from: string, to: string) {
  const [items, godowns, movements] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId }, include: { group: true }, orderBy: { name: "asc" } }),
    prisma.godown.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } }),
    loadMovements(prisma, workspaceId, { to }),
  ]);
  const summary = summarise(movements, settingsOf(items), from, to);
  const byGodown = godownQuantities(movements, to);
  const rows: StockSummaryRow[] = items.map((i) => {
    const p = summary.get(i.id)!;
    const rate = p.closing.qty.gt(0) ? p.closing.value.div(p.closing.qty) : dec(0);
    const g = byGodown.get(i.id) ?? new Map<string, Decimal>();
    return {
      id: i.id, name: i.name, sku: i.sku, unit: i.unit, group: i.group?.name ?? null, valuation: i.valuation, isActive: i.isActive,
      opening: { qty: q3(p.opening.qty), value: money2(p.opening.value) },
      inward: { qty: q3(p.inward.qty), value: money2(p.inward.value) },
      outward: { qty: q3(p.outward.qty), value: money2(p.outward.value) },
      closing: { qty: q3(p.closing.qty), value: money2(p.closing.value), rate: money2(rate) },
      reorderLevel: i.reorderLevel ? q3(dec(i.reorderLevel)) : null,
      low: Boolean(i.reorderLevel) && p.closing.qty.lte(dec(i.reorderLevel)),
      negative: p.closing.qty.lt(0) || [...g.values()].some((v) => v.lt(0)),
      godowns: Object.fromEntries([...g.entries()].map(([k, v]) => [k, q3(v)])),
    };
  });
  const total = (pick: (r: StockSummaryRow) => string) => money2(rows.reduce((s, r) => s.plus(dec(pick(r))), new Decimal(0)));
  return {
    from, to, rows,
    godowns: godowns.map((g) => ({ id: g.id, name: g.name, isActive: g.isActive })),
    totals: { opening: total((r) => r.opening.value), inward: total((r) => r.inward.value), outward: total((r) => r.outward.value), closing: total((r) => r.closing.value) },
  };
}

/** One item's movements with the running quantity and value (Tally's stock item vouchers). */
export async function itemLedger(workspaceId: string, itemId: string, from: string, to: string) {
  const item = await prisma.stockItem.findFirst({ where: { id: itemId, workspaceId }, include: { group: true } });
  if (!item) return null;
  const [godowns, movements] = await Promise.all([prisma.godown.findMany({ where: { workspaceId } }), loadMovements(prisma, workspaceId, { to, itemId })]);
  const names = new Map(godowns.map((g) => [g.id, g.name]));
  const effects = playItem(movements, settingsOf([item]).get(item.id)!, to);
  let opening = { qty: new Decimal(0), value: new Decimal(0) };
  const rows = [];
  for (const e of effects) {
    if (e.movement.date < from) {
      opening = e.balance;
      continue;
    }
    const m = e.movement;
    rows.push({
      date: m.date, kind: m.kind, reversal: Boolean(m.reversal), godown: names.get(m.godownId) ?? "—", ref: m.ref ?? null,
      inQty: m.qty.gt(0) ? q3(m.qty) : null, outQty: m.qty.lt(0) ? q3(m.qty.neg()) : null,
      inValue: m.kind === "TRANSFER" || !m.qty.gt(0) ? null : money2(e.inValue), outValue: m.kind === "TRANSFER" || (m.qty.gt(0) && e.outValue.isZero()) ? null : money2(e.outValue),
      balance: { qty: q3(e.balance.qty), value: money2(e.balance.value) },
    });
  }
  const closing = effects.at(-1)?.balance ?? opening;
  const g = godownQuantities(movements, to).get(item.id) ?? new Map<string, Decimal>();
  return {
    item, from, to, rows,
    opening: { qty: q3(opening.qty), value: money2(opening.value) },
    closing: { qty: q3(closing.qty), value: money2(closing.value) },
    godowns: godowns.filter((x) => g.has(x.id) || x.isActive).map((x) => ({ id: x.id, name: x.name, isActive: x.isActive, qty: q3(g.get(x.id) ?? new Decimal(0)) })),
  };
}

/** What is in stock on a date, per item and godown, for forms. */
export async function stockOnHand(workspaceId: string, asOf: string) {
  const movements = await loadMovements(prisma, workspaceId, { to: asOf });
  const byGodown = godownQuantities(movements, asOf);
  return new Map([...byGodown.entries()].map(([itemId, g]) => [itemId, { total: [...g.values()].reduce((s, v) => s.plus(v), new Decimal(0)), byGodown: g }]));
}

// ───────────────────────────── Masters ─────────────────────────────

const quantity = z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/, "quantity");
const amount = z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "amount");
const blankable = <T extends z.ZodTypeAny>(s: T) => z.union([s, z.literal("")]).optional();

function requireMasters(ctx: ServiceCtx) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Managing stock items and godowns needs permission to manage accounts.");
}

export const itemInput = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1).max(120),
  sku: z.string().trim().max(40).optional(),
  barcode: z.string().trim().max(40).regex(/^[\x21-\x7E]*$/, "barcode").optional(),
  group: z.string().optional(),
  newGroup: z.string().trim().max(80).optional(),
  unit: z.enum(UQC_CODES as [string, ...string[]]),
  /** A second unit, and how many of the main unit one of it holds (BOX, 12). */
  altUnit: blankable(z.enum(UQC_CODES as [string, ...string[]])),
  altFactor: blankable(z.string().trim().regex(/^\d{1,9}(\.\d{1,6})?$/, "conversion")),
  hsn: blankable(z.string().trim().regex(HSN_RE)),
  gstRate: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/),
  salesRate: blankable(amount),
  purchaseRate: blankable(amount),
  reorderLevel: blankable(quantity),
  valuation: z.enum(["AVERAGE", "FIFO"]),
  /** Kept in batches, and whether those batches have expiry dates. Left out: unchanged. */
  batchWise: z.boolean().optional(),
  /** Kept by serial number. Left out: unchanged. */
  serialNumbers: z.boolean().optional(),
  expiryDates: z.boolean().optional(),
  active: z.boolean().optional(),
});

export async function saveStockItem(ctx: ServiceCtx, raw: z.input<typeof itemInput>) {
  requireMasters(ctx);
  const v = itemInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const before = v.id ? await tx.stockItem.findFirst({ where: { id: v.id, workspaceId } }) : null;
    if (v.id && !before) throw notFound("Stock item not found.");
    const clash = await tx.stockItem.findFirst({ where: { workspaceId, name: { equals: v.name, mode: "insensitive" }, ...(v.id ? { NOT: { id: v.id } } : {}) } });
    if (clash) throw conflict(`There is already a stock item called ${clash.name}.`);
    const sku = v.sku || null;
    if (sku && (await tx.stockItem.findFirst({ where: { workspaceId, sku, ...(v.id ? { NOT: { id: v.id } } : {}) } }))) throw conflict(`Item code ${sku} is already used.`);
    const barcode = v.barcode || null;
    const sameCode = barcode ? await tx.stockItem.findFirst({ where: { workspaceId, barcode, ...(v.id ? { NOT: { id: v.id } } : {}) } }) : null;
    if (sameCode) throw conflict(`Barcode ${barcode} is already on ${sameCode.name}.`);

    let groupId: string | null = null;
    if (v.newGroup) {
      const existing = await tx.stockGroup.findFirst({ where: { workspaceId, name: { equals: v.newGroup, mode: "insensitive" } } });
      groupId = (existing ?? (await tx.stockGroup.create({ data: { workspaceId, name: v.newGroup } }))).id;
    } else if (v.group) {
      const group = await tx.stockGroup.findFirst({ where: { id: v.group, workspaceId } });
      if (!group) throw badRequest("Choose a stock group from the list.");
      groupId = group.id;
    }
    // A unit change would make earlier quantities mean something else.
    if (before && before.unit !== v.unit && (await itemUsed(tx, before.id))) throw conflict(`${before.name} already has stock or vouchers in ${before.unit}, so its unit can't change. Create a new item instead.`);
    const altUnit = v.altUnit || null;
    const altFactor = altUnit ? dec(v.altFactor || "0") : null;
    if (altUnit && altUnit === v.unit) throw badRequest("The second unit must differ from the main unit.");
    if (altUnit && !altFactor!.gt(0)) throw badRequest(`Say how many ${v.unit} make one ${altUnit}.`);
    // Lines already saved in the second unit hold its old conversion, so it stays fixed once used.
    if (before?.altUnit && (before.altUnit !== altUnit || !dec(before.altFactor ?? 0).eq(altFactor ?? 0))) {
      const [inv, trade] = await Promise.all([
        tx.invoiceLine.findFirst({ where: { stockItemId: before.id, unit: before.altUnit }, select: { id: true } }),
        tx.tradeDocumentLine.findFirst({ where: { stockItemId: before.id, unit: before.altUnit }, select: { id: true } }),
      ]);
      if (inv || trade) throw conflict(`Vouchers already use ${before.name} in ${before.altUnit} (1 = ${dec(before.altFactor ?? 0).toString()} ${before.unit}), so that conversion can't change.`);
    }

    // Batches: switched on before the item moves on any voucher (opening stock can be split later); off only while it has none.
    const batchWise = v.batchWise ?? before?.batchWise ?? false;
    if (before && batchWise && !before.batchWise && (await itemMoved(tx, before.id))) {
      throw conflict(`${before.name} is already on vouchers without batches, so it can't switch to batches. Create a new item for the batch-wise stock.`);
    }
    if (before?.batchWise && !batchWise && (await tx.stockBatch.findFirst({ where: { itemId: before.id }, select: { id: true } }))) {
      throw conflict(`${before.name} already has batches, so it must stay batch-wise.`);
    }
    const expiryDates = batchWise && (v.expiryDates ?? before?.expiryDates ?? false);
    // Serial numbers: like batches, switched on before the item moves; off only while no unit has a number.
    const serialNumbers = v.serialNumbers ?? before?.serialNumbers ?? false;
    if (serialNumbers && batchWise) throw badRequest("An item is kept either in batches or by serial number, not both.");
    if (serialNumbers && altUnit) throw badRequest("Items kept by serial number are counted one unit at a time, so they can't have a second unit.");
    if (before && serialNumbers && !before.serialNumbers && (await itemMoved(tx, before.id))) {
      throw conflict(`${before.name} is already on vouchers without serial numbers, so it can't switch to them. Create a new item for the serial-numbered stock.`);
    }
    if (before?.serialNumbers && !serialNumbers && ((await itemMoved(tx, before.id)) || (await tx.stockOpening.findFirst({ where: { itemId: before.id, NOT: { serials: { isEmpty: true } } }, select: { itemId: true } })))) {
      throw conflict(`${before.name} already has units with serial numbers, so it must stay serial-numbered.`);
    }

    const data = {
      name: v.name, sku, barcode: v.barcode === undefined ? before?.barcode ?? null : barcode, groupId, unit: v.unit,
      ...(v.altUnit === undefined ? {} : { altUnit, altFactor: altFactor ? altFactor.toFixed(6) : null }), hsnCode: v.hsn || null, gstRate: v.gstRate,
      salesRate: v.salesRate || null, purchaseRate: v.purchaseRate || null, reorderLevel: v.reorderLevel || null, valuation: v.valuation,
      batchWise, expiryDates, serialNumbers, isActive: v.active ?? true,
    };
    const item = before ? await tx.stockItem.update({ where: { id: before.id }, data }) : await tx.stockItem.create({ data: { ...data, workspaceId } });
    if (!before) await defaultGodown(tx, workspaceId);
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_ITEM", entityId: item.id, action: before ? "UPDATED" : "CREATED", before: before ?? undefined, after: item, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return item;
  });
}

/** Whether the item has moved on any voucher or stock journal (opening stock aside). */
async function itemMoved(tx: Tx, itemId: string) {
  const [line, trade, journal] = await Promise.all([
    tx.invoiceLine.findFirst({ where: { stockItemId: itemId }, select: { id: true } }),
    tx.tradeDocumentLine.findFirst({ where: { stockItemId: itemId, document: { kind: { in: ["DELIVERY_NOTE", "RECEIPT_NOTE"] } } }, select: { id: true } }),
    tx.stockJournalLine.findFirst({ where: { itemId }, select: { id: true } }),
  ]);
  return Boolean(line || trade || journal);
}

async function itemUsed(tx: Tx, itemId: string) {
  const [line, journal, opening, bom, bomLine] = await Promise.all([
    tx.invoiceLine.findFirst({ where: { stockItemId: itemId }, select: { id: true } }),
    tx.stockJournalLine.findFirst({ where: { itemId }, select: { id: true } }),
    tx.stockOpening.findFirst({ where: { itemId }, select: { itemId: true } }),
    tx.billOfMaterials.findFirst({ where: { itemId }, select: { id: true } }),
    tx.bomLine.findFirst({ where: { itemId }, select: { id: true } }),
  ]);
  return Boolean(line || journal || opening || bom || bomLine);
}

export const godownInput = z.object({ id: z.string().optional(), name: z.string().trim().min(1).max(80), address: z.string().trim().max(200).optional(), active: z.boolean().optional() });

export async function saveGodown(ctx: ServiceCtx, raw: z.input<typeof godownInput>) {
  requireMasters(ctx);
  const v = godownInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const before = v.id ? await tx.godown.findFirst({ where: { id: v.id, workspaceId } }) : null;
    if (v.id && !before) throw notFound("Godown not found.");
    const clash = await tx.godown.findFirst({ where: { workspaceId, name: { equals: v.name, mode: "insensitive" }, ...(v.id ? { NOT: { id: v.id } } : {}) } });
    if (clash) throw conflict(`There is already a godown called ${clash.name}.`);
    const active = v.active ?? true;
    if (before?.isActive && !active) {
      if (!(await tx.godown.findFirst({ where: { workspaceId, isActive: true, NOT: { id: before.id } } }))) throw conflict("Keep at least one godown active.");
      // Everything recorded, including future-dated vouchers.
      const all = godownQuantities(await loadMovements(tx, workspaceId, { to: "9999-12-31" }), "9999-12-31");
      const held = [...all.values()].filter((g) => !dec(g.get(before.id)).isZero()).length;
      if (held) throw conflict(`${before.name} still holds ${held === 1 ? "an item" : `${held} items`}. Move the stock out with a stock journal first.`);
    }
    const data = { name: v.name, address: v.address || null, isActive: active };
    const godown = before ? await tx.godown.update({ where: { id: before.id }, data }) : await tx.godown.create({ data: { ...data, workspaceId } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GODOWN", entityId: godown.id, action: before ? "UPDATED" : "CREATED", before: before ?? undefined, after: godown, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return godown;
  });
}

// ───────────────────────────── Opening stock ─────────────────────────────

/** The ledger that holds opening stock, made the first time it's needed. */
export async function stockLedger(tx: Tx, ctx: ServiceCtx) {
  const workspaceId = ctx.workspace.id;
  const found = await tx.account.findFirst({ where: { workspaceId, subtype: "INVENTORY" } });
  if (found) return found;
  let code = "STOCK";
  for (let n = 2; await tx.account.findFirst({ where: { workspaceId, code }, select: { id: true } }); n++) code = `STOCK-${n}`;
  let name = "Stock-in-Hand";
  for (let n = 2; await tx.account.findFirst({ where: { workspaceId, name }, select: { id: true } }); n++) name = `Stock-in-Hand (inventory ${n})`;
  const group = await tx.accountGroup.findFirst({ where: { workspaceId, name: "Stock-in-Hand" } });
  const account = await tx.account.create({
    data: { workspaceId, code, name, type: "ASSET", subtype: "INVENTORY", isSystem: true, groupId: group?.id ?? null, description: "Stock on hand, valued from your stock items. Reports show the closing stock value." },
  });
  await audit(tx, { workspaceId, actor: ctx.actor, entityType: "ACCOUNT", entityId: account.id, action: "CREATED", after: account, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  return account;
}

export const openingInput = z.object({
  itemId: z.string().min(1),
  date: z.string(),
  rows: z.array(z.object({ godownId: z.string().min(1), qty: blankable(quantity), rate: blankable(amount), serials: z.string().max(25000).optional() })).max(200),
});

/** Sets an item's opening stock per godown. All items share one opening date; changing it moves them all. */
export async function saveOpeningStock(ctx: ServiceCtx, raw: z.input<typeof openingInput>) {
  requireMasters(ctx);
  const v = openingInput.parse(raw);
  const date = isoDate(parseISODate(v.date));
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const [settings] = await tx.$queryRaw<{ stockOpeningDate: Date | null; closedThrough: Date | null }[]>`
      SELECT "stockOpeningDate", "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const closed = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
    const previous = settings?.stockOpeningDate ? isoDate(settings.stockOpeningDate) : null;
    if (closed && (date <= closed || (previous && previous <= closed))) {
      throw badRequest(`The accounting period is closed through ${formatDate(closed)}, so opening stock dated ${formatDate(previous && previous <= closed ? previous : date)} can't change.`);
    }
    const item = await tx.stockItem.findFirst({ where: { id: v.itemId, workspaceId } });
    if (!item) throw notFound("Stock item not found.");
    const godowns = new Set((await tx.godown.findMany({ where: { workspaceId, jobWorkerId: null }, select: { id: true } })).map((g) => g.id));
    const before = await tx.stockOpening.findMany({ where: { itemId: item.id } });
    // Serial-numbered items: one number per unit held, each in one godown only.
    const serialRows = item.serialNumbers
      ? await checkSerials(tx, workspaceId, date, v.rows.map((r) => (dec(r.qty || 0).gt(0) ? { itemId: item.id, godownId: r.godownId, qty: dec(r.qty || 0), inward: true, serials: r.serials ?? "" } : null)), { label: (i) => `Row ${i + 1}`, formatOnly: true })
      : v.rows.map(() => []);

    for (const [n, row] of v.rows.entries()) {
      if (!godowns.has(row.godownId)) throw badRequest("Choose a godown from the list.");
      const qty = dec(row.qty || 0);
      const value = dec(money2(qty.times(dec(row.rate || 0))));
      if (qty.isZero()) {
        if (dec(row.rate || 0).gt(0)) throw badRequest("Enter a quantity for each rate, or clear the rate.");
        await tx.stockOpening.deleteMany({ where: { itemId: item.id, godownId: row.godownId } });
        continue;
      }
      await tx.stockOpening.upsert({
        where: { itemId_godownId: { itemId: item.id, godownId: row.godownId } },
        create: { workspaceId, itemId: item.id, godownId: row.godownId, quantity: qty.toFixed(3), value: money2(value), serials: serialRows[n] },
        update: { quantity: qty.toFixed(3), value: money2(value), serials: serialRows[n] },
      });
    }
    // Opening stock already split into batches can't drop below the split.
    for (const split of await tx.stockOpeningBatch.groupBy({ by: ["godownId"], where: { itemId: item.id }, _sum: { quantity: true } })) {
      const left = await tx.stockOpening.findUnique({ where: { itemId_godownId: { itemId: item.id, godownId: split.godownId } } });
      if (dec(split._sum.quantity).gt(dec(left?.quantity))) {
        const name = (await tx.godown.findUnique({ where: { id: split.godownId } }))?.name;
        throw conflict(`Batches of ${item.name} in ${name} add up to ${fmtQty(dec(split._sum.quantity))} ${item.unit}. Change the batch split first.`);
      }
    }
    await tx.workspaceSettings.update({ where: { workspaceId }, data: { stockOpeningDate: parseISODate(date) } });
    if (item.serialNumbers) {
      // Units already sold or moved must still have been there.
      const clash = serialConflict(await loadMovements(tx, workspaceId, { to: "9999-12-31", itemId: item.id }));
      if (clash) {
        throw conflict(clash.problem === "IN_STOCK"
          ? `Serial number ${clash.serial} of ${item.name} came in again on ${formatDate(clash.movement.date)} (${clash.movement.ref?.label ?? "a voucher"} ${clash.movement.ref?.number ?? ""}), so it can't be in the opening stock.`
          : `Serial number ${clash.serial} of ${item.name} went out on ${formatDate(clash.movement.date)} (${clash.movement.ref?.label ?? "a voucher"} ${clash.movement.ref?.number ?? ""}), so the opening stock must still hold it there.`);
      }
    }

    // The Stock-in-hand ledger carries the total, against Opening Balance Equity.
    const total = await tx.stockOpening.aggregate({ where: { workspaceId }, _sum: { value: true } });
    const ledger = await stockLedger(tx, ctx);
    const sum = money2(dec(total._sum.value));
    if (!dec(ledger.openingBalance).eq(sum) || (ledger.openingBalanceDate ? isoDate(ledger.openingBalanceDate) : null) !== date) {
      await writeOpeningBalance(tx, ctx, ledger, sum, date);
    }
    const after = await tx.stockOpening.findMany({ where: { itemId: item.id } });
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "STOCK_ITEM", entityId: item.id, action: "OPENING_STOCK_SET",
      before: { date: previous, rows: before }, after: { date, rows: after, ledgerTotal: sum }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return { total: sum, date, moved: previous !== null && previous !== date };
  }, { maxWait: 10_000, timeout: 30_000 });
}

export const openingBatchInput = z.object({
  itemId: z.string().min(1),
  rows: z.array(z.object({ godownId: z.string().min(1), qty: quantity, ...batchFields })).max(200),
});

/**
 * Splits a batch-wise item's opening stock into batches, per godown. Whatever isn't split has no batch
 * and can't go out on a voucher until it is.
 */
export async function saveOpeningBatches(ctx: ServiceCtx, raw: z.input<typeof openingBatchInput>) {
  requireMasters(ctx);
  const v = openingBatchInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const [settings] = await tx.$queryRaw<{ stockOpeningDate: Date | null; closedThrough: Date | null }[]>`
      SELECT "stockOpeningDate", "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const opened = settings?.stockOpeningDate ? isoDate(settings.stockOpeningDate) : null;
    if (!opened) throw badRequest("Enter the opening stock first.");
    const closed = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
    if (closed && opened <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}, so opening stock dated ${formatDate(opened)} can't change.`);
    const item = await tx.stockItem.findFirst({ where: { id: v.itemId, workspaceId } });
    if (!item) throw notFound("Stock item not found.");
    if (!item.batchWise) throw badRequest(`${item.name} isn't kept in batches. Switch batches on for it first.`);
    const openings = new Map((await tx.stockOpening.findMany({ where: { itemId: item.id } })).map((o) => [o.godownId, dec(o.quantity)]));
    const godowns = new Map((await tx.godown.findMany({ where: { workspaceId }, select: { id: true, name: true } })).map((g) => [g.id, g.name]));
    const rows = v.rows.filter((r) => dec(r.qty).gt(0));
    const perGodown = new Map<string, Decimal>();
    for (const r of rows) {
      if (!godowns.has(r.godownId)) throw badRequest("Choose a godown from the list.");
      perGodown.set(r.godownId, dec(perGodown.get(r.godownId)).plus(dec(r.qty)));
    }
    for (const [godownId, qty] of perGodown) {
      const has = openings.get(godownId) ?? dec(0);
      if (qty.gt(has)) throw badRequest(`The opening stock of ${item.name} in ${godowns.get(godownId)} is ${fmtQty(has)} ${item.unit}; the batches add up to ${fmtQty(qty)}.`);
    }
    const batchIds = await assignBatches(tx, workspaceId, opened, rows.map((r) => ({ itemId: item.id, godownId: r.godownId, qty: dec(r.qty), inward: true, input: r })), { selling: false, label: (i) => `Row ${i + 1}` });
    const merged = new Map<string, { godownId: string; batchId: string; qty: Decimal }>();
    rows.forEach((r, i) => {
      const key = `${r.godownId}|${batchIds[i]}`;
      merged.set(key, { godownId: r.godownId, batchId: batchIds[i]!, qty: dec(merged.get(key)?.qty).plus(dec(r.qty)) });
    });
    const before = await tx.stockOpeningBatch.findMany({ where: { itemId: item.id } });
    await tx.stockOpeningBatch.deleteMany({ where: { itemId: item.id } });
    if (merged.size) await tx.stockOpeningBatch.createMany({ data: [...merged.values()].map((m) => ({ workspaceId, itemId: item.id, godownId: m.godownId, batchId: m.batchId, quantity: m.qty.toFixed(3) })) });

    // A batch already sold or moved can't end up below nothing.
    const movements = await loadMovements(tx, workspaceId, { to: "9999-12-31", itemId: item.id });
    const keys = new Set(movements.filter((m) => m.stockBatchId).map((m) => `${m.godownId}|${m.stockBatchId}`));
    for (const key of keys) {
      const [godownId, batchId] = key.split("|");
      if (availableFrom(movements.filter((m) => m.godownId === godownId && m.stockBatchId === batchId), opened).lt(0)) {
        const batch = await tx.stockBatch.findUnique({ where: { id: batchId } });
        throw conflict(`Batch ${batch?.number} of ${item.name} has already gone out of ${godowns.get(godownId)}, so its opening stock there can't be that low.`);
      }
    }
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_ITEM", entityId: item.id, action: "OPENING_BATCHES_SET", before: { rows: before }, after: { rows: [...merged.values()] }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { batches: merged.size };
  }, { maxWait: 10_000, timeout: 30_000 });
}

// ───────────────────────────── Stock journal ─────────────────────────────

const positiveQty = quantity.refine((x) => dec(x).gt(0), "quantity");
export const stockJournalInput = z.object({
  kind: z.enum(["TRANSFER", "ADJUSTMENT"]),
  date: z.string(),
  narration: z.string().trim().max(400).optional(),
  lines: z.array(z.object({
    item: z.string().min(1), qty: positiveQty, from: z.string().optional(), to: z.string().optional(),
    direction: z.enum(["in", "out"]).optional(), rate: blankable(amount), ...batchFields,
  })).min(1).max(100),
  requestId: z.string().uuid(),
});

const fmtQty = (v: Decimal) => v.toDecimalPlaces(3).toString();

/** Moves stock between godowns, or records stock found, lost or written off. No ledger entry: closing stock changes with it. */
export async function saveStockJournal(ctx: ServiceCtx, raw: z.input<typeof stockJournalInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Stock journals need permission to create transactions.");
  const v = stockJournalInput.parse(raw);
  return prisma.$transaction((tx) => saveStockJournalIn(tx, ctx, v), { maxWait: 10_000, timeout: 30_000 });
}

/** The same inside a database transaction the caller holds (a stock count books its differences this way, with more lines). */
export async function saveStockJournalIn(tx: Tx, ctx: ServiceCtx, v: z.output<typeof stockJournalInput>) {
  const date = isoDate(parseISODate(v.date));
  const workspaceId = ctx.workspace.id;
  const done = await tx.stockJournal.findUnique({ where: { requestId: v.requestId } });
  if (done) {
    if (done.workspaceId !== workspaceId) throw conflict("This form was already used. Reload the page.");
    return done;
  }
  // One stock journal at a time per workspace, so two can't both take the last units.
  const [settings] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
  const closed = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
  if (closed && date <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}. Use a later date.`);

  const itemIds = [...new Set(v.lines.map((l) => l.item))];
  const [items, godowns] = await Promise.all([
    tx.stockItem.findMany({ where: { workspaceId, id: { in: itemIds } } }),
    tx.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null } }),
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const godownById = new Map(godowns.map((g) => [g.id, g]));
  const lines: { itemId: string; godownId: string; quantity: Decimal; value: Decimal | null; need: BatchNeed; serialNeed: SerialNeed; line: number }[] = [];
  v.lines.forEach((l, n) => {
    const item = itemById.get(l.item);
    if (!item || !item.isActive) throw badRequest(`Line ${n + 1}: choose an active stock item.`);
    const qty = dec(l.qty);
    if (v.kind === "TRANSFER") {
      if (!l.from || !godownById.has(l.from) || !l.to || !godownById.has(l.to)) throw badRequest(`Line ${n + 1}: choose the godowns to move from and to.`);
      if (l.from === l.to) throw badRequest(`Line ${n + 1}: the two godowns must be different.`);
      const input = { batch: l.batch, expiry: l.expiry, mfg: l.mfg };
      lines.push(
        { itemId: item.id, godownId: l.from, quantity: qty.neg(), value: null, need: { itemId: item.id, godownId: l.from, qty, inward: false, input }, serialNeed: { itemId: item.id, godownId: l.from, qty, inward: false, serials: l.serials ?? "" }, line: n },
        { itemId: item.id, godownId: l.to, quantity: qty, value: null, need: { itemId: item.id, godownId: l.to, qty, inward: true, input, sameAs: lines.length }, serialNeed: { itemId: item.id, godownId: l.to, qty, inward: true, serials: "", sameAs: lines.length }, line: n },
      );
    } else {
      const godown = l.from || l.to;
      if (!godown || !godownById.has(godown)) throw badRequest(`Line ${n + 1}: choose the godown.`);
      if (!l.direction) throw badRequest(`Line ${n + 1}: choose whether stock was found or written off.`);
      const inward = l.direction === "in";
      lines.push({
        itemId: item.id, godownId: godown, quantity: inward ? qty : qty.neg(), value: inward && l.rate ? dec(money2(qty.times(dec(l.rate)))) : null,
        need: { itemId: item.id, godownId: godown, qty, inward, input: { batch: l.batch, expiry: l.expiry, mfg: l.mfg } }, serialNeed: { itemId: item.id, godownId: godown, qty, inward, serials: l.serials ?? "" }, line: n,
      });
    }
  });

  // Stock can't leave a godown that doesn't have it on that date.
  const need = new Map<string, Decimal>();
  for (const l of lines) if (l.quantity.lt(0)) need.set(`${l.itemId}|${l.godownId}`, dec(need.get(`${l.itemId}|${l.godownId}`)).plus(l.quantity.neg()));
  if (need.size) {
    const held = godownQuantities(await loadMovements(tx, workspaceId, { to: date }), date);
    for (const [key, qty] of need) {
      const [itemId, godownId] = key.split("|");
      const have = dec(held.get(itemId)?.get(godownId));
      if (qty.gt(have)) {
        const item = itemById.get(itemId)!;
        throw conflict(`Only ${fmtQty(Decimal.max(have, 0))} ${item.unit} of ${item.name} ${have.eq(1) ? "was" : "were"} in ${godownById.get(godownId)!.name} on ${formatDate(date)}.`);
      }
    }
  }

  // Batch-wise items: which batch each line moves (a transfer keeps its batch).
  const batchIds = await assignBatches(tx, workspaceId, date, lines.map((l) => l.need), { selling: false, label: (i) => `Line ${lines[i].line + 1}` });
  const serialSets = await checkSerials(tx, workspaceId, date, lines.map((l) => l.serialNeed), { label: (i) => `Line ${lines[i].line + 1}` });

  const taken = async (n: string) => Boolean(await tx.stockJournal.findFirst({ where: { workspaceId, number: n }, select: { id: true } }));
  const number = await nextDocumentNumber(tx, workspaceId, "STOCK_JOURNAL", date, ctx.workspace.fyStartMonth, "SJ", taken);
  const journal = await tx.stockJournal.create({
    data: {
      workspaceId, number, date: parseISODate(date), kind: v.kind, narration: v.narration || null, requestId: v.requestId,
      createdById: ctx.actor.id!, createdByName: ctx.actor.name,
      lines: { create: lines.map((l, i) => ({ workspaceId, lineNo: i + 1, itemId: l.itemId, godownId: l.godownId, batchId: batchIds[i], serials: serialSets[i], quantity: l.quantity.toFixed(3), value: l.value === null ? null : money2(l.value) })) },
    },
  });
  await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_JOURNAL", entityId: journal.id, action: "POSTED", after: { number, date, kind: v.kind, lines: lines.map(({ need: _need, serialNeed: _s, ...l }, i) => ({ ...l, batchId: batchIds[i], serials: serialSets[i] })) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  return journal;
}

export async function cancelStockJournal(ctx: ServiceCtx, id: string, reason: string) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Cancelling a stock journal needs permission to reverse transactions.");
  const why = reason.trim();
  if (why.length < 3) throw badRequest("Give a reason for cancelling it.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const [settings] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${workspaceId} FOR UPDATE`;
    const journal = await tx.stockJournal.findFirst({ where: { id, workspaceId } });
    if (!journal) throw notFound("Stock journal not found.");
    if (journal.status !== "POSTED") throw conflict("This stock journal is already cancelled.");
    const closed = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
    if (closed && isoDate(journal.date) <= closed) throw badRequest(`The accounting period is closed through ${formatDate(closed)}, so this stock journal can't be cancelled.`);
    await assertChallanCancellable(tx, journal);
    const updated = await tx.stockJournal.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: ctx.actor.name, cancelReason: why.slice(0, 400) } });
    // Units by serial number must still add up without it.
    for (const l of await tx.stockJournalLine.findMany({ where: { journalId: id, NOT: { serials: { isEmpty: true } } }, distinct: ["itemId"], include: { item: { select: { name: true } } } })) {
      const clash = serialConflict(await loadMovements(tx, workspaceId, { to: "9999-12-31", itemId: l.itemId }));
      if (clash) throw conflict(`Serial number ${clash.serial} of ${l.item.name} moved again on ${formatDate(clash.movement.date)} (${clash.movement.ref?.label ?? "a voucher"} ${clash.movement.ref?.number ?? ""}), so this journal can't be cancelled.`);
    }
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "STOCK_JOURNAL", entityId: id, action: "CANCELLED", reason: why, before: { status: "POSTED" }, after: { status: "CANCELLED" }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return updated;
  }, { maxWait: 10_000, timeout: 30_000 });
}
