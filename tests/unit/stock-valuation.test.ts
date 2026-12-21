import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import { godownQuantities, playItem, summarise, totalValues, type ItemSetting, type Movement, type MovementKind } from "@/lib/accounting/stock-valuation";

let order = 0;
const mv = (date: string, kind: MovementKind, qty: number, cost?: number, godownId = "main", itemId = "A"): Movement => ({
  itemId, godownId, date, kind, qty: dec(qty), cost: cost === undefined ? null : dec(cost), order: ++order,
});
const avg: ItemSetting = { valuation: "AVERAGE", fallbackRate: dec(0) };
const fifo: ItemSetting = { valuation: "FIFO", fallbackRate: dec(0) };
const balances = (ms: Movement[], s: ItemSetting) => playItem(ms, s).map((e) => [e.balance.qty.toString(), e.balance.value.toFixed(2)]);
const period = (ms: Movement[], s: ItemSetting, from: string | null, to: string) => {
  const p = summarise(ms, new Map([["A", s]]), from, to).get("A")!;
  const f = (x: { qty: ReturnType<typeof dec>; value: ReturnType<typeof dec> }) => [x.qty.toString(), x.value.toFixed(2)];
  return { opening: f(p.opening), inward: f(p.inward), outward: f(p.outward), closing: f(p.closing) };
};

describe("weighted average cost", () => {
  it("re-averages on each receipt and issues at the average", () => {
    const ms = [mv("2026-04-01", "OPENING", 10, 1000), mv("2026-04-05", "PURCHASE", 10, 1200), mv("2026-04-06", "SALE", -5), mv("2026-04-07", "PURCHASE", 5, 700)];
    expect(balances(ms, avg)).toEqual([["10", "1000.00"], ["20", "2200.00"], ["15", "1650.00"], ["20", "2350.00"]]);
  });

  it("takes returns back at the current cost and lets returns to suppliers go at it too", () => {
    const ms = [mv("2026-04-01", "PURCHASE", 4, 400), mv("2026-04-02", "SALE", -2), mv("2026-04-03", "SALES_RETURN", 1), mv("2026-04-04", "PURCHASE_RETURN", -1)];
    expect(balances(ms, avg)).toEqual([["4", "400.00"], ["2", "200.00"], ["3", "300.00"], ["2", "200.00"]]);
  });

  it("re-costs goods sold before they were bought when the stock arrives", () => {
    const ms = [mv("2026-04-01", "PURCHASE", 1, 100), mv("2026-04-02", "SALE", -3), mv("2026-04-03", "PURCHASE", 5, 600)];
    // Two units short at the last cost (100); the bill shows they cost 120, so 40 more goes to cost of sales.
    expect(balances(ms, avg)).toEqual([["1", "100.00"], ["-2", "-200.00"], ["3", "360.00"]]);
    expect(period(ms, avg, null, "2026-04-30")).toEqual({ opening: ["0", "0.00"], inward: ["6", "700.00"], outward: ["3", "340.00"], closing: ["3", "360.00"] });
  });

  it("ignores transfers between godowns for value but moves the quantity between them", () => {
    const ms = [mv("2026-04-01", "PURCHASE", 10, 500), mv("2026-04-02", "TRANSFER", -4, undefined, "main"), mv("2026-04-02", "TRANSFER", 4, undefined, "shop")];
    expect(period(ms, avg, "2026-04-02", "2026-04-30")).toEqual({ opening: ["10", "500.00"], inward: ["0", "0.00"], outward: ["0", "0.00"], closing: ["10", "500.00"] });
    const q = godownQuantities(ms, "2026-04-30").get("A")!;
    expect([q.get("main")!.toString(), q.get("shop")!.toString()]).toEqual(["6", "4"]);
  });

  it("issues goods with no cost history at the item's standard purchase rate", () => {
    expect(balances([mv("2026-04-01", "SALE", -2)], { valuation: "AVERAGE", fallbackRate: dec(75) })).toEqual([["-2", "-150.00"]]);
  });

  it("counts a same-day purchase before a same-day sale", () => {
    const ms = [mv("2026-04-01", "SALE", -1), mv("2026-04-01", "PURCHASE", 2, 300)];
    expect(balances(ms, avg)).toEqual([["2", "300.00"], ["1", "150.00"]]);
  });
});

describe("first in, first out", () => {
  it("issues the oldest stock first", () => {
    const ms = [mv("2026-04-01", "PURCHASE", 5, 500), mv("2026-04-02", "PURCHASE", 5, 600), mv("2026-04-03", "SALE", -7)];
    expect(balances(ms, fifo)).toEqual([["5", "500.00"], ["10", "1100.00"], ["3", "360.00"]]);
    expect(period(ms, fifo, "2026-04-03", "2026-04-03")).toEqual({ opening: ["10", "1100.00"], inward: ["0", "0.00"], outward: ["7", "740.00"], closing: ["3", "360.00"] });
  });

  it("values the same movements differently from the average method", () => {
    const ms = [mv("2026-04-01", "PURCHASE", 5, 500), mv("2026-04-02", "PURCHASE", 5, 600), mv("2026-04-03", "SALE", -7)];
    expect(balances(ms, avg).at(-1)).toEqual(["3", "330.00"]);
  });
});

describe("period totals", () => {
  it("carries the closing of one period into the opening of the next and adds up", () => {
    const ms = [mv("2026-04-01", "OPENING", 10, 1000), mv("2026-04-20", "PURCHASE", 10, 1300), mv("2026-05-03", "SALE", -12), mv("2026-05-10", "ADJUST_OUT", -1), mv("2026-05-11", "ADJUST_IN", 2, 200)];
    const april = period(ms, avg, "2026-04-01", "2026-04-30");
    const may = period(ms, avg, "2026-05-01", "2026-05-31");
    expect(april.closing).toEqual(may.opening);
    expect(may).toEqual({ opening: ["20", "2300.00"], inward: ["2", "200.00"], outward: ["13", "1495.00"], closing: ["9", "1005.00"] });
    const totals = totalValues(ms, new Map([["A", avg]]), ["2026-03-31", "2026-04-30", "2026-05-31"]);
    expect([...totals.values()].map((v) => v.toFixed(2))).toEqual(["0.00", "2300.00", "1005.00"]);
  });
});
