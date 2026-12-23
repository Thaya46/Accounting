/**
 * Values stock the way Tally does: from the movements themselves, at report
 * time, so a backdated bill or a cancelled stock journal is always reflected.
 * Pure functions, no database access.
 *
 * - AVERAGE: weighted average cost, recomputed as each receipt comes in.
 * - FIFO: the oldest stock goes out first.
 *
 * Goods sold before they were bought (negative stock) go out at the last
 * known cost; when stock arrives the shortfall is re-costed at the real price
 * and the difference added to the cost of goods sold.
 *
 * Manufacturing: what a batch's components cost when they were used, plus its
 * other costs (labour, power), is what the items it made cost (costProduction).
 */
import { Decimal, dec } from "@/lib/money";

export type Valuation = "AVERAGE" | "FIFO";
export const VALUATIONS: Record<Valuation, string> = { AVERAGE: "Weighted average cost", FIFO: "First in, first out (FIFO)" };

export type MovementKind = "OPENING" | "PURCHASE" | "SALE" | "SALES_RETURN" | "PURCHASE_RETURN" | "TRANSFER" | "ADJUST_IN" | "ADJUST_OUT" | "CONSUME" | "PRODUCE";

/** A manufacturing journal's part in a movement: a component used up, the item made, or a by-product. */
export type BatchRole = "CONSUME" | "PRODUCE" | "BYPRODUCT";
export type Batch = {
  id: string;
  role: BatchRole;
  /** The journal line, to report each line's value. */
  line: number;
  /** By-products: the percentage of the batch cost they carry. */
  share: Decimal | null;
  /** Other costs of the batch (labour, power), added to what its components cost. */
  extra: Decimal;
};

export type Movement = {
  itemId: string;
  godownId: string;
  /** yyyy-mm-dd */
  date: string;
  /** Signed: positive comes in, negative goes out. */
  qty: Decimal;
  /** What stock coming in cost (opening, purchases, stock found at a stated rate). Null: at the current cost. */
  cost: Decimal | null;
  kind: MovementKind;
  /** True for the stock side of a reversed invoice, bill or note, on the day it was reversed. */
  reversal?: boolean;
  /** Breaks ties within a day, smaller first. */
  order: number;
  /** The voucher behind the movement, for the item ledger. */
  ref?: { id: string; number: string; label: string; party?: string | null; href?: string };
  /** The invoice, bill or note line (or delivery or receipt note line) that moved it. */
  lineId?: string;
  /** Set on manufacturing journal lines. */
  batch?: Batch;
  /** Items kept in batches: the stock batch (lot) that moved. Null: stock with no batch. */
  stockBatchId?: string | null;
  /** Serial-numbered items: the numbers of the units that moved. */
  serials?: string[];
};

export type ItemSetting = { valuation: Valuation; fallbackRate: Decimal };
export type QtyValue = { qty: Decimal; value: Decimal };
export type ItemPeriod = { opening: QtyValue; inward: QtyValue; outward: QtyValue; closing: QtyValue };

const ZERO = new Decimal(0);
const zero = (): QtyValue => ({ qty: ZERO, value: ZERO });
const add = (a: QtyValue, qty: Decimal, value: Decimal): QtyValue => ({ qty: a.qty.plus(qty), value: a.value.plus(value) });

/** Within a day: priced receipts, then other receipts and transfers, then issues. */
const phase = (m: Movement) => (m.kind === "TRANSFER" ? 1 : m.qty.gt(0) ? (m.cost ? 0 : 1) : 2);
export const byTime = (a: Movement, b: Movement) => a.date.localeCompare(b.date) || phase(a) - phase(b) || a.order - b.order;

/** The running stock of one item. */
class ItemState {
  private poolQty = ZERO; // AVERAGE: units on hand
  private poolValue = ZERO;
  private layers: { qty: Decimal; rate: Decimal }[] = []; // FIFO: oldest first
  private short = ZERO; // units issued that weren't in stock
  private shortValue = ZERO; // what they were costed at
  private lastRate: Decimal;

  constructor(private readonly setting: ItemSetting) {
    this.lastRate = setting.fallbackRate;
  }

  private get onHand() {
    return this.setting.valuation === "FIFO" ? this.layers.reduce((s, l) => s.plus(l.qty), ZERO) : this.poolQty;
  }
  private get onHandValue() {
    return this.setting.valuation === "FIFO" ? this.layers.reduce((s, l) => s.plus(l.qty.times(l.rate)), ZERO) : this.poolValue;
  }

  get qty() {
    return this.onHand.minus(this.short);
  }
  get value() {
    return this.onHandValue.minus(this.shortValue);
  }
  /** What one unit costs now: the average of what is on hand, or the last known cost. */
  get rate() {
    const q = this.onHand;
    return q.gt(0) ? this.onHandValue.div(q) : this.lastRate;
  }

  /** Stock comes in. Returns what it adds to the cost of goods going out (re-costing a shortfall). */
  receive(qty: Decimal, cost: Decimal | null): { inValue: Decimal; outAdjust: Decimal } {
    const rate = cost ? cost.div(qty) : this.rate;
    const inValue = cost ?? qty.times(rate);
    if (cost) this.lastRate = rate;
    let rest = qty;
    let outAdjust = ZERO;
    if (this.short.gt(0)) {
      const fill = Decimal.min(this.short, rest);
      const booked = this.shortValue.times(fill).div(this.short);
      outAdjust = fill.times(rate).minus(booked);
      this.short = this.short.minus(fill);
      this.shortValue = this.short.isZero() ? ZERO : this.shortValue.minus(booked);
      rest = rest.minus(fill);
    }
    if (rest.gt(0)) {
      if (this.setting.valuation === "FIFO") this.layers.push({ qty: rest, rate });
      else {
        this.poolQty = this.poolQty.plus(rest);
        this.poolValue = this.poolValue.plus(rest.times(rate));
      }
    }
    return { inValue, outAdjust };
  }

  /** Stock goes out. Returns what it cost. */
  issue(qty: Decimal): Decimal {
    let need = qty;
    let cost = ZERO;
    if (this.setting.valuation === "FIFO") {
      while (need.gt(0) && this.layers.length) {
        const layer = this.layers[0];
        const take = Decimal.min(need, layer.qty);
        cost = cost.plus(take.times(layer.rate));
        this.lastRate = layer.rate;
        layer.qty = layer.qty.minus(take);
        need = need.minus(take);
        if (layer.qty.isZero()) this.layers.shift();
      }
    } else if (this.poolQty.gt(0)) {
      const take = Decimal.min(need, this.poolQty);
      const part = take.eq(this.poolQty) ? this.poolValue : this.poolValue.div(this.poolQty).times(take);
      this.lastRate = this.poolValue.div(this.poolQty);
      cost = cost.plus(part);
      this.poolQty = this.poolQty.minus(take);
      this.poolValue = this.poolQty.isZero() ? ZERO : this.poolValue.minus(part);
      need = need.minus(take);
    }
    if (need.gt(0)) {
      const guess = need.times(this.lastRate);
      this.short = this.short.plus(need);
      this.shortValue = this.shortValue.plus(guess);
      cost = cost.plus(guess);
    }
    return cost;
  }
}

/** What one movement did to its item's stock. */
export type MovementEffect = { movement: Movement; inValue: Decimal; outValue: Decimal; balance: QtyValue };

/**
 * Plays an item's movements in time order. Transfers between godowns don't
 * change the item's quantity or value, so they pass through untouched.
 */
export function playItem(movements: Movement[], setting: ItemSetting, to?: string): MovementEffect[] {
  const state = new ItemState(setting);
  const out: MovementEffect[] = [];
  for (const m of [...movements].sort(byTime)) {
    if (to && m.date > to) break;
    let inValue = ZERO;
    let outValue = ZERO;
    if (m.kind !== "TRANSFER") {
      if (m.qty.gt(0)) {
        const r = state.receive(m.qty, m.cost && m.cost.gte(0) ? m.cost : null);
        inValue = r.inValue;
        outValue = r.outAdjust;
      } else if (m.qty.lt(0)) {
        outValue = state.issue(m.qty.neg());
      }
    }
    out.push({ movement: m, inValue, outValue, balance: { qty: state.qty, value: state.value } });
  }
  return out;
}

/** Opening, in, out and closing for each item over a period (from = null: since the beginning). */
export function summarise(movements: Movement[], settings: Map<string, ItemSetting>, from: string | null, to: string): Map<string, ItemPeriod> {
  const byItem = new Map<string, Movement[]>();
  for (const m of movements) {
    if (m.date > to) continue;
    const list = byItem.get(m.itemId);
    if (list) list.push(m);
    else byItem.set(m.itemId, [m]);
  }
  const result = new Map<string, ItemPeriod>();
  for (const [itemId, setting] of settings) {
    const p: ItemPeriod = { opening: zero(), inward: zero(), outward: zero(), closing: zero() };
    for (const e of playItem(byItem.get(itemId) ?? [], setting, to)) {
      if (from && e.movement.date < from) {
        p.opening = e.balance;
        continue;
      }
      if (e.movement.kind === "TRANSFER") continue;
      if (e.movement.qty.gt(0)) {
        p.inward = add(p.inward, e.movement.qty, e.inValue);
        if (!e.outValue.isZero()) p.outward = add(p.outward, ZERO, e.outValue);
      } else {
        p.outward = add(p.outward, e.movement.qty.neg(), e.outValue);
      }
    }
    p.closing = { qty: p.opening.qty.plus(p.inward.qty).minus(p.outward.qty), value: p.opening.value.plus(p.inward.value).minus(p.outward.value) };
    result.set(itemId, p);
  }
  return result;
}

/** Total stock value on each date. */
export function totalValues(movements: Movement[], settings: Map<string, ItemSetting>, dates: string[]): Map<string, Decimal> {
  const result = new Map<string, Decimal>();
  for (const date of dates) {
    let total = ZERO;
    for (const p of summarise(movements, settings, null, date).values()) total = total.plus(p.closing.value);
    result.set(date, total);
  }
  return result;
}

/** Quantity on hand per item and godown, on a date. */
export function godownQuantities(movements: Movement[], to: string): Map<string, Map<string, Decimal>> {
  const result = new Map<string, Map<string, Decimal>>();
  for (const m of movements) {
    if (m.date > to) continue;
    const item = result.get(m.itemId) ?? new Map<string, Decimal>();
    item.set(m.godownId, dec(item.get(m.godownId)).plus(m.qty));
    result.set(m.itemId, item);
  }
  return result;
}

/** What a manufacturing batch cost: each component line used, its other costs, and each line made. */
export type BatchCost = { inputs: Map<number, Decimal>; extra: Decimal; total: Decimal; outputs: Map<number, Decimal>; complete: boolean };

/**
 * Costs what manufacturing journals made, and sets it as the cost of each
 * PRODUCE and BYPRODUCT movement. Components are valued before the items made
 * from them, so an item made from things that were themselves made gets their
 * real cost. By-products carry their stated share; the item made carries the
 * rest. If items are made from each other in a loop, the batch that closes the
 * loop is valued at the current cost instead.
 */
export function costProduction(movements: Movement[], settings: Map<string, ItemSetting>): Map<string, BatchCost> {
  const batches = new Map<string, { inputs: Movement[]; outputs: Movement[]; extra: Decimal }>();
  for (const m of movements) {
    if (!m.batch) continue;
    const b = batches.get(m.batch.id) ?? { inputs: [], outputs: [], extra: m.batch.extra };
    (m.batch.role === "CONSUME" ? b.inputs : b.outputs).push(m);
    batches.set(m.batch.id, b);
  }
  const result = new Map<string, BatchCost>();
  if (!batches.size) return result;

  const byItem = new Map<string, Movement[]>();
  for (const m of movements) {
    const list = byItem.get(m.itemId);
    if (list) list.push(m);
    else byItem.set(m.itemId, [m]);
  }
  // Each item made needs its components valued first.
  const needs = new Map<string, Set<string>>();
  for (const b of batches.values()) {
    for (const o of b.outputs) {
      const set = needs.get(o.itemId) ?? new Set<string>();
      for (const i of b.inputs) set.add(i.itemId);
      needs.set(o.itemId, set);
    }
  }
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const d of needs.get(id) ?? []) visit(d);
    order.push(id);
  };
  for (const id of needs.keys()) visit(id);

  const used = new Map<Movement, Decimal>();
  const costed = new Set<string>();
  const price = (id: string) => {
    const b = batches.get(id)!;
    if (costed.has(id) || !b.inputs.every((m) => used.has(m))) return;
    costed.add(id);
    const inputs = b.inputs.reduce((s, m) => s.plus(used.get(m)!), ZERO);
    const total = new Decimal(inputs.plus(b.extra).toFixed(2));
    let rest = total;
    const main: Movement[] = [];
    for (const o of b.outputs) {
      if (o.batch!.role === "BYPRODUCT") {
        o.cost = new Decimal(total.times(o.batch!.share ?? ZERO).div(100).toFixed(2));
        rest = rest.minus(o.cost);
      } else main.push(o);
    }
    // Normally one item made; if several, they share what's left by quantity.
    const qty = main.reduce((s, o) => s.plus(o.qty), ZERO);
    main.forEach((o, n) => {
      const last = n === main.length - 1;
      o.cost = last ? rest : new Decimal(rest.times(o.qty).div(qty).toFixed(2));
      if (!last) rest = rest.minus(o.cost);
    });
  };
  for (const id of order) {
    for (const m of byItem.get(id) ?? []) if (m.batch && m.batch.role !== "CONSUME") price(m.batch.id);
    const setting = settings.get(id);
    if (!setting) continue;
    for (const e of playItem(byItem.get(id) ?? [], setting)) if (e.movement.batch?.role === "CONSUME") used.set(e.movement, e.outValue);
  }

  for (const [id, b] of batches) {
    const inputs = new Map(b.inputs.map((m) => [m.batch!.line, used.get(m) ?? ZERO]));
    const sum = [...inputs.values()].reduce((s, v) => s.plus(v), ZERO);
    result.set(id, {
      inputs, extra: b.extra, total: new Decimal(sum.plus(b.extra).toFixed(2)),
      outputs: new Map(b.outputs.map((m) => [m.batch!.line, m.cost ?? ZERO])),
      complete: costed.has(id),
    });
  }
  return result;
}
