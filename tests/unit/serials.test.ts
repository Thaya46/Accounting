import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import { SERIAL_RE, parseSerials, serialConflict, serialPlaces } from "@/lib/accounting/serial-rules";
import type { Movement } from "@/lib/accounting/stock-valuation";

const move = (date: string, godownId: string, qty: number, serials: string[], order: number, kind: Movement["kind"] = qty > 0 ? "PURCHASE" : "SALE"): Movement => ({
  itemId: "phone", godownId, date, qty: dec(qty), cost: kind === "PURCHASE" ? dec(1000 * Math.abs(qty)) : null, kind, order, serials,
});

describe("parseSerials", () => {
  it("splits on commas, spaces and new lines, and upper-cases", () => {
    expect(parseSerials("a1, b2\nC3;d4  e5")).toEqual(["A1", "B2", "C3", "D4", "E5"]);
    expect(parseSerials("")).toEqual([]);
    expect(parseSerials(undefined)).toEqual([]);
    expect(parseSerials(["x1", "x2 x3"])).toEqual(["X1", "X2", "X3"]);
  });
  it("accepts IMEI, chassis and product serial shapes", () => {
    for (const s of ["356938035643809", "MA3EWDE1S00123456", "SN-2026/001", "AB.12_X"]) expect(SERIAL_RE.test(s)).toBe(true);
    for (const s of ["-A1", "A B", "A#1", "X".repeat(41)]) expect(SERIAL_RE.test(s)).toBe(false);
  });
});

describe("serialPlaces", () => {
  it("follows each unit through receipts, transfers and sales", () => {
    const places = serialPlaces([
      move("2026-04-01", "main", 3, ["A", "B", "C"], 0, "OPENING"),
      move("2026-04-05", "main", -1, ["B"], 10, "TRANSFER"),
      move("2026-04-05", "shop", 1, ["B"], 11, "TRANSFER"),
      move("2026-04-09", "shop", -1, ["B"], 20),
      move("2026-04-10", "main", -1, ["A"], 30),
    ]);
    expect(places.get("A")).toEqual({ godownId: null, date: "2026-04-10" });
    expect(places.get("B")).toEqual({ godownId: null, date: "2026-04-09" });
    expect(places.get("C")).toEqual({ godownId: "main", date: "2026-04-01" });
  });
  it("plays a day in the order entries were made, so a same-day sale and return lands back in stock", () => {
    // Costing puts receipts before issues on a day; units must follow the entry order.
    const places = serialPlaces([
      move("2026-04-01", "main", 1, ["A"], 0, "OPENING"),
      move("2026-04-10", "main", 1, ["A"], 50, "SALES_RETURN"),
      move("2026-04-10", "main", -1, ["A"], 40),
    ]);
    expect(places.get("A")?.godownId).toBe("main");
  });
});

describe("serialConflict", () => {
  it("is null when every unit was in place", () => {
    expect(serialConflict([move("2026-04-01", "main", 2, ["A", "B"], 0, "OPENING"), move("2026-04-02", "main", -1, ["A"], 5)])).toBeNull();
  });
  it("flags a unit coming in while already in stock", () => {
    const c = serialConflict([move("2026-04-01", "main", 1, ["A"], 0, "OPENING"), move("2026-04-03", "main", 1, ["A"], 5)]);
    expect(c?.serial).toBe("A");
    expect(c?.problem).toBe("IN_STOCK");
    expect(c?.movement.date).toBe("2026-04-03");
  });
  it("flags a unit going out of a godown that doesn't hold it", () => {
    const c = serialConflict([move("2026-04-01", "main", 1, ["A"], 0, "OPENING"), move("2026-04-03", "shop", -1, ["A"], 5)]);
    expect(c?.problem).toBe("NOT_HERE");
    expect(serialConflict([move("2026-04-03", "main", -1, ["Z"], 5)])?.problem).toBe("NOT_HERE");
  });
  it("ignores movements without numbers", () => {
    expect(serialConflict([move("2026-04-01", "main", 5, [], 0, "OPENING"), move("2026-04-02", "main", -5, [], 1)])).toBeNull();
  });
});
