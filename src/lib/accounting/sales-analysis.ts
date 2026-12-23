/**
 * Sales and gross profit by item, stock group and customer (Tally's Item-wise and Party-wise Profitability).
 * Sales are the invoice lines before GST, less credit notes; a cancelled document takes its lines back on the
 * day it was reversed. Goods cost what the stock valuation says those very units cost. Services have no cost.
 * Sales entered without items (a journal, a counter total from another system) are one row of their own, so
 * the report adds up to everything sold.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { Decimal, dec, money2 } from "@/lib/money";
import { currentEntrySql } from "./entry-filter";
import { loadMovements, settingsOf } from "./stock";
import { playItem, type ItemSetting, type Movement } from "./stock-valuation";
import { isSalesLedger } from "./tally-reports";

export const SALES_VIEWS = { item: "Items", group: "Stock groups", customer: "Customers" } as const;
export type SalesView = keyof typeof SALES_VIEWS;
export const isSalesView = (v: unknown): v is SalesView => typeof v === "string" && Object.hasOwn(SALES_VIEWS, v);

/** One line's sale in the period. Signed: credit notes and reversals are negative. */
export type SaleLine = {
  date: string; transactionId: string | null; number: string; kind: "invoice" | "note" | "entry" | "correction"; reversal: boolean;
  itemKey: string; item: string; groupKey: string; group: string; customerKey: string; customer: string;
  /** Goods only, in the item's own unit. */
  qty: Decimal | null; unit: string | null;
  value: Decimal; /** Null: nothing was costed (a service). */ cost: Decimal | null;
};

/**
 * What each line's goods cost, from the stock movements: what went out less what came back. A line that bills a
 * delivery note takes its share of what that note's goods cost. `corrections` is the difference found when
 * goods sold before they were bought arrive at another price, by item and date.
 */
export function lineCosts(movements: Movement[], settings: Map<string, ItemSetting>, to: string) {
  const byItem = new Map<string, Movement[]>();
  for (const m of movements) {
    const list = byItem.get(m.itemId);
    if (list) list.push(m);
    else byItem.set(m.itemId, [m]);
  }
  /** Key: line id, or line id + "|r" for its reversal. */
  const costs = new Map<string, Decimal>();
  const corrections: { itemId: string; date: string; amount: Decimal }[] = [];
  for (const [itemId, list] of byItem) {
    const setting = settings.get(itemId);
    if (!setting) continue;
    const sold = list.some((m) => m.kind === "SALE");
    for (const e of playItem(list, setting, to)) {
      const m = e.movement;
      if (m.lineId && (m.kind === "SALE" || m.kind === "SALES_RETURN")) costs.set(m.lineId + (m.reversal ? "|r" : ""), e.outValue.minus(e.inValue));
      else if (sold && m.qty.gt(0) && !e.outValue.isZero()) corrections.push({ itemId, date: m.date, amount: e.outValue });
    }
  }
  return { costs, corrections };
}

type Row = {
  id: string; transactionId: string; number: string; voucherType: string; noteReason: string | null; date: string; reversedOn: string | null;
  partyId: string | null; party: string | null; itemId: string | null; description: string; qty: Prisma.Decimal; lineQty: Prisma.Decimal; value: Prisma.Decimal;
  noteLineId: string | null; noteLineQty: Prisma.Decimal | null;
};

const NOBODY = { customerKey: "none", customer: "No customer named" };

export async function saleLines(workspaceId: string, from: string, to: string): Promise<SaleLine[]> {
  const [rows, items, accounts] = await Promise.all([
    prisma.$queryRaw<Row[]>`
      SELECT l.id, t.id AS "transactionId", COALESCE(t."invoiceNumber", t.reference, '#' || t.number::text) AS number, t."voucherType", t."noteReason",
        to_char(t.date, 'YYYY-MM-DD') AS date, to_char(r.date, 'YYYY-MM-DD') AS "reversedOn", t."partyLedgerId" AS "partyId", COALESCE(p.name, t."partyName") AS party,
        l."stockItemId" AS "itemId", l.description, l.quantity * l."unitFactor" AS qty, l.quantity AS "lineQty", l."taxableValue" AS value,
        CASE WHEN sd.kind = 'DELIVERY_NOTE' THEN sl.id END AS "noteLineId", sl.quantity AS "noteLineQty"
      FROM invoice_lines l JOIN transactions t ON t.id = l."transactionId"
        LEFT JOIN journal_entries r ON r.id = t."reversalEntryId"
        LEFT JOIN accounts p ON p.id = t."partyLedgerId"
        LEFT JOIN trade_document_lines sl ON sl.id = l."sourceLineId"
        LEFT JOIN trade_documents sd ON sd.id = sl."documentId"
      WHERE l."workspaceId" = ${workspaceId} AND t."voucherType" IN ('SALES', 'CREDIT_NOTE') AND t.status IN ('POSTED', 'REVERSED')
        AND (t.date BETWEEN ${from}::date AND ${to}::date OR r.date BETWEEN ${from}::date AND ${to}::date)
      ORDER BY t.date, t.number, l."lineNo"`,
    prisma.stockItem.findMany({ where: { workspaceId }, select: { id: true, name: true, unit: true, valuation: true, purchaseRate: true, groupId: true, group: { select: { name: true } } } }),
    prisma.account.findMany({ where: { workspaceId, type: "INCOME" }, select: { id: true, type: true, code: true, group: { select: { name: true } } } }),
  ]);
  const salesLedgers = accounts.filter(isSalesLedger).map((a) => a.id);
  const other = salesLedgers.length
    ? await prisma.$queryRaw<{ entryId: string; transactionId: string | null; number: string; date: string; reversal: boolean; partyId: string | null; party: string | null; value: Prisma.Decimal }[]>`
        SELECT e.id AS "entryId", COALESCE(t.id, r.id) AS "transactionId", COALESCE(t."invoiceNumber", r."invoiceNumber", e.reference, '#' || COALESCE(t.number, r.number)::text, 'JE-' || e.number::text) AS number,
          to_char(e.date, 'YYYY-MM-DD') AS date, (t.id IS NULL AND r.id IS NOT NULL) AS reversal, p.id AS "partyId", p.name AS party, sum(l.credit - l.debit) AS value
        FROM journal_lines l JOIN journal_entries e ON e.id = l."journalEntryId"
          LEFT JOIN transactions t ON t."journalEntryId" = e.id LEFT JOIN transactions r ON r."reversalEntryId" = e.id
          LEFT JOIN accounts p ON p.id = COALESCE(t."partyLedgerId", r."partyLedgerId")
        WHERE l."workspaceId" = ${workspaceId} AND l."accountId" = ANY(${salesLedgers}::text[]) AND e.date BETWEEN ${from}::date AND ${to}::date AND ${currentEntrySql("e")}
          AND NOT EXISTS (SELECT 1 FROM invoice_lines il WHERE il."transactionId" = COALESCE(t.id, r.id))
        GROUP BY e.id, t.id, r.id, p.id, p.name HAVING sum(l.credit - l.debit) <> 0 ORDER BY e.date, e.number`
    : [];

  const byId = new Map(items.map((i) => [i.id, i]));
  const { costs, corrections } = rows.some((r) => r.itemId) ? lineCosts(await loadMovements(prisma, workspaceId, { to }), settingsOf(items), to) : { costs: new Map<string, Decimal>(), corrections: [] };
  const within = (day: string | null): day is string => Boolean(day && day >= from && day <= to);
  const lines: SaleLine[] = [];
  const itemFields = (id: string | null, description: string) => {
    const i = id ? byId.get(id) : undefined;
    if (i) return { itemKey: i.id, item: i.name, groupKey: i.groupId ?? "ungrouped", group: i.group?.name ?? "Items in no group", unit: i.unit };
    // Services and other lines typed in: the same words are the same item.
    const name = description.trim().replace(/\s+/g, " ");
    return { itemKey: `t:${name.toLowerCase()}`, item: name, groupKey: "services", group: "Services and other items", unit: null };
  };
  for (const r of rows) {
    const note = r.voucherType === "CREDIT_NOTE";
    const sign = note ? -1 : 1;
    // Money off a price brings no goods back.
    const moves = Boolean(r.itemId && byId.has(r.itemId)) && (!note || r.noteReason === "RETURN");
    const costOf = (reversal: boolean): Decimal | null => {
      if (!r.itemId || !byId.has(r.itemId)) return null;
      if (!moves) return new Decimal(0);
      if (r.noteLineId) {
        // Billing a delivery note, or cancelling that bill, moves nothing: the goods went out with the note.
        const share = r.noteLineQty && !dec(r.noteLineQty).isZero() ? dec(r.lineQty).div(dec(r.noteLineQty)) : new Decimal(0);
        const cost = (costs.get(r.noteLineId) ?? new Decimal(0)).times(share);
        return reversal ? cost.neg() : cost;
      }
      return costs.get(r.id + (reversal ? "|r" : "")) ?? new Decimal(0);
    };
    const base = { transactionId: r.transactionId, number: r.number, kind: note ? ("note" as const) : ("invoice" as const), ...itemFields(r.itemId, r.description), ...(r.partyId ? { customerKey: r.partyId, customer: r.party ?? "" } : NOBODY) };
    const value = dec(r.value).times(sign);
    const qty = moves ? dec(r.qty).times(sign) : null;
    if (within(r.date)) lines.push({ ...base, date: r.date, reversal: false, qty, value, cost: costOf(false) });
    if (within(r.reversedOn)) lines.push({ ...base, date: r.reversedOn, reversal: true, qty: qty && qty.neg(), value: value.neg(), cost: costOf(true) });
  }
  for (const o of other) {
    lines.push({
      date: o.date, transactionId: o.transactionId, number: o.number, kind: "entry", reversal: o.reversal, itemKey: "none", item: "Sales entered without items", groupKey: "none", group: "Sales entered without items", unit: null,
      ...(o.partyId ? { customerKey: o.partyId, customer: o.party ?? "" } : NOBODY), qty: null, value: dec(o.value), cost: null,
    });
  }
  for (const c of corrections) {
    if (!within(c.date)) continue;
    lines.push({ date: c.date, transactionId: null, number: "", kind: "correction", reversal: false, ...itemFields(c.itemId, ""), customerKey: "corrections", customer: "Goods sold before they were bought, costed again", qty: null, value: new Decimal(0), cost: c.amount });
  }
  return lines;
}

export type SalesRow = { key: string; name: string; qty: string | null; unit: string | null; sales: string; cost: string | null; profit: string; margin: string | null };

/** Adds lines up by item, group or customer, the biggest sales first. */
export function salesBy(lines: SaleLine[], view: SalesView): { rows: SalesRow[]; total: Omit<SalesRow, "key" | "name" | "qty" | "unit"> } {
  const groups = new Map<string, { name: string; qty: Decimal | null; unit: string | null; sales: Decimal; cost: Decimal | null }>();
  for (const l of lines) {
    const [key, name] = view === "item" ? [l.itemKey, l.item] : view === "group" ? [l.groupKey, l.group] : [l.customerKey, l.customer];
    const g = groups.get(key) ?? { name, qty: null, unit: null, sales: new Decimal(0), cost: null };
    g.sales = g.sales.plus(l.value);
    if (l.cost) g.cost = (g.cost ?? new Decimal(0)).plus(l.cost);
    if (view === "item" && l.qty) [g.qty, g.unit] = [(g.qty ?? new Decimal(0)).plus(l.qty), l.unit];
    groups.set(key, g);
  }
  const figures = (sales: Decimal, cost: Decimal | null) => {
    const profit = dec(money2(sales)).minus(dec(money2(cost ?? 0)));
    return { sales: money2(sales), cost: cost && money2(cost), profit: money2(profit), margin: sales.gt(0) ? profit.div(sales).times(100).toFixed(1) : null };
  };
  const rows = [...groups].map(([key, g]) => ({ key, name: g.name, qty: g.qty && g.qty.toDecimalPlaces(3).toString(), unit: g.unit, ...figures(g.sales, g.cost) }));
  rows.sort((a, b) => Number(b.sales) - Number(a.sales) || a.name.localeCompare(b.name));
  // The total is what the rows shown add up to.
  const costed = rows.some((r) => r.cost !== null);
  return { rows, total: figures(rows.reduce((s, r) => s.plus(r.sales), new Decimal(0)), costed ? rows.reduce((s, r) => s.plus(r.cost ?? 0), new Decimal(0)) : null) };
}

export type SaleDocument = { transactionId: string | null; number: string; date: string; label: string; customer: string; sales: string; cost: string | null; profit: string };
/** The documents behind a set of lines, newest first. */
export function saleDocuments(lines: SaleLine[]): SaleDocument[] {
  const docs = new Map<string, { line: SaleLine; sales: Decimal; cost: Decimal | null }>();
  for (const l of lines) {
    if (l.kind === "correction") continue;
    const key = `${l.transactionId ?? l.number}|${l.reversal}`;
    const d = docs.get(key) ?? { line: l, sales: new Decimal(0), cost: null };
    d.sales = d.sales.plus(l.value);
    if (l.cost) d.cost = (d.cost ?? new Decimal(0)).plus(l.cost);
    docs.set(key, d);
  }
  const label = { invoice: "Invoice", note: "Credit note", entry: "Entry", correction: "" };
  return [...docs.values()]
    .map(({ line: l, sales, cost }) => ({ transactionId: l.transactionId, number: l.number, date: l.date, label: label[l.kind] + (l.reversal ? " reversed" : ""), customer: l.customer, sales: money2(sales), cost: cost && money2(cost), profit: money2(sales.minus(cost ?? 0)) }))
    .sort((a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number));
}
