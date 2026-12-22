import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import { costProduction, summarise, type BatchRole, type ItemSetting, type Movement, type MovementKind } from "@/lib/accounting/stock-valuation";
import { pickPrice, priceBeforeTax, quotePrice, type PriceEntry, type PriceLevelOption } from "@/lib/accounting/price-math";
import { posGstMode, roundOffFor } from "@/lib/accounting/pos-math";

let order = 0;
const mv = (itemId: string, date: string, kind: MovementKind, qty: number, cost?: number): Movement => ({
  itemId, godownId: "main", date, kind, qty: dec(qty), cost: cost === undefined ? null : dec(cost), order: ++order,
});
// Every line of a batch carries the batch's other costs, as the loader sets them.
const made = (batch: string, role: BatchRole, line: number, itemId: string, date: string, qty: number, extra = 0, share?: number): Movement => ({
  ...mv(itemId, date, role === "CONSUME" ? "CONSUME" : "PRODUCE", qty),
  batch: { id: batch, role, line, share: share === undefined ? null : dec(share), extra: dec(extra) },
});
const avg: ItemSetting = { valuation: "AVERAGE", fallbackRate: dec(0) };
const settings = (...ids: string[]) => new Map(ids.map((id) => [id, avg]));
const closing = (ms: Movement[], ids: string[], id: string) => summarise(ms, settings(...ids), null, "2026-12-31").get(id)!.closing;

describe("manufacturing cost", () => {
  it("costs what's made at what its components cost plus other costs", () => {
    const ms = [
      mv("flour", "2026-04-01", "PURCHASE", 10, 400), // 40 a kg
      mv("sugar", "2026-04-01", "PURCHASE", 5, 250), // 50 a kg
      made("b1", "CONSUME", 1, "flour", "2026-04-02", -2, 70),
      made("b1", "CONSUME", 2, "sugar", "2026-04-02", -1, 70),
      made("b1", "PRODUCE", 3, "cake", "2026-04-02", 4, 70),
    ];
    const cost = costProduction(ms, settings("flour", "sugar", "cake")).get("b1")!;
    expect(cost.complete).toBe(true);
    expect(cost.inputs.get(1)!.toFixed(2)).toBe("80.00");
    expect(cost.inputs.get(2)!.toFixed(2)).toBe("50.00");
    expect(cost.total.toFixed(2)).toBe("200.00");
    expect(cost.outputs.get(3)!.toFixed(2)).toBe("200.00");
    const cake = closing(ms, ["flour", "sugar", "cake"], "cake");
    expect([cake.qty.toString(), cake.value.toFixed(2)]).toEqual(["4", "200.00"]);
    expect(closing(ms, ["flour", "sugar", "cake"], "flour").value.toFixed(2)).toBe("320.00");
  });

  it("gives a by-product its share and the item made the rest", () => {
    const ms = [
      mv("milk", "2026-04-01", "PURCHASE", 100, 5000),
      made("b", "CONSUME", 1, "milk", "2026-04-03", -100),
      made("b", "PRODUCE", 2, "paneer", "2026-04-03", 20),
      made("b", "BYPRODUCT", 3, "whey", "2026-04-03", 70, 0, 10),
    ];
    const cost = costProduction(ms, settings("milk", "paneer", "whey")).get("b")!;
    expect(cost.outputs.get(3)!.toFixed(2)).toBe("500.00");
    expect(cost.outputs.get(2)!.toFixed(2)).toBe("4500.00");
  });

  it("values components that were themselves made at their real cost", () => {
    const ms = [
      mv("steel", "2026-04-01", "PURCHASE", 10, 1000),
      made("frame", "CONSUME", 1, "steel", "2026-04-02", -4, 100),
      made("frame", "PRODUCE", 2, "frame", "2026-04-02", 2, 100), // 400 + 100 = 500, 250 each
      made("bike", "CONSUME", 1, "frame", "2026-04-05", -1, 50),
      made("bike", "CONSUME", 2, "steel", "2026-04-05", -1, 50),
      made("bike", "PRODUCE", 3, "bike", "2026-04-05", 1, 50), // 250 + 100 + 50
    ];
    const costs = costProduction(ms, settings("steel", "frame", "bike"));
    expect(costs.get("frame")!.total.toFixed(2)).toBe("500.00");
    expect(costs.get("bike")!.inputs.get(1)!.toFixed(2)).toBe("250.00");
    expect(costs.get("bike")!.total.toFixed(2)).toBe("400.00");
  });

  it("leaves a batch in a loop uncosted rather than failing", () => {
    const ms = [
      mv("a", "2026-04-01", "PURCHASE", 5, 500),
      mv("b", "2026-04-01", "PURCHASE", 5, 500),
      made("x", "CONSUME", 1, "a", "2026-04-02", -1),
      made("x", "PRODUCE", 2, "b", "2026-04-02", 1),
      made("y", "CONSUME", 1, "b", "2026-04-03", -1),
      made("y", "PRODUCE", 2, "a", "2026-04-03", 1),
    ];
    const costs = costProduction(ms, settings("a", "b"));
    expect(costs.size).toBe(2);
    expect([...costs.values()].some((c) => !c.complete)).toBe(true);
  });
});

describe("price lists", () => {
  const levels: PriceLevelOption[] = [
    { id: "w", name: "Wholesale", includesTax: false },
    { id: "m", name: "MRP", includesTax: true },
  ];
  const entries: PriceEntry[] = [
    { levelId: "w", itemId: "pen", from: "2026-04-01", minQty: "0", rate: "10", discount: "0" },
    { levelId: "w", itemId: "pen", from: "2026-04-01", minQty: "100", rate: "9", discount: "0" },
    { levelId: "w", itemId: "pen", from: "2026-10-01", minQty: "0", rate: "11", discount: "2" },
    { levelId: "m", itemId: "pen", from: "2026-04-01", minQty: "0", rate: "118", discount: "0" },
  ];
  it("takes the latest list on or before the day, then the biggest quantity break that applies", () => {
    expect(pickPrice(entries, "w", "pen", "2026-05-01", "1")?.rate).toBe("10");
    expect(pickPrice(entries, "w", "pen", "2026-05-01", "150")?.rate).toBe("9");
    // The October list has no break, so 150 pens are at its one price.
    expect(pickPrice(entries, "w", "pen", "2026-11-01", "150")?.rate).toBe("11");
    expect(pickPrice(entries, "w", "pen", "2026-03-01", "1")).toBeNull();
  });
  it("turns prices that include GST into prices before GST", () => {
    expect(priceBeforeTax("118", "18")).toBe("100.00");
    const q = quotePrice(levels, entries, "m", { id: "pen", gstRate: "18", salesRate: "90" }, "2026-05-01", "1");
    expect(q?.price).toBe("100.00");
  });
  it("falls back to the item's own selling price", () => {
    const q = quotePrice(levels, entries, "w", { id: "book", gstRate: "0", salesRate: "250" }, "2026-05-01", "1");
    expect(q?.price).toBe("250.00");
  });
});

describe("point of sale", () => {
  it("rounds the bill to the nearest rupee", () => {
    expect(roundOffFor(dec("105.49")).toFixed(2)).toBe("-0.49");
    expect(roundOffFor(dec("105.50")).toFixed(2)).toBe("0.50");
    expect(roundOffFor(dec("105.00")).toFixed(2)).toBe("0.00");
  });
  it("charges no GST without a registration, and IGST to another state", () => {
    expect(posGstMode(null, null).mode).toBe("none");
    expect(posGstMode("33AABCA1234F1ZG", null)).toEqual({ mode: "local", place: "33" });
    expect(posGstMode("33AABCA1234F1ZG", { gstin: "29AAACB1234C1Z5", state: null })).toEqual({ mode: "interstate", place: "29" });
    expect(posGstMode("33AABCA1234F1ZG", { gstin: null, state: "33" }).mode).toBe("local");
  });
});
