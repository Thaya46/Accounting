import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { headFor } from "@/lib/accounting/ratios";
import { bucketFor, remainingReceipts } from "@/lib/accounting/stock-reports";
import type { Movement, MovementKind } from "@/lib/accounting/stock-valuation";

describe("where a ledger counts in ratio analysis", () => {
  const groups = new Map([
    ["ca", { name: "Current Assets", parentGroupId: null }],
    ["debtors", { name: "Sundry Debtors", parentGroupId: "ca" }],
    ["export", { name: "Export Debtors", parentGroupId: "debtors" }],
    ["loans", { name: "Loans (Liability)", parentGroupId: null }],
    ["od", { name: "Bank OD A/c", parentGroupId: "loans" }],
    ["fa", { name: "Fixed Assets", parentGroupId: null }],
    ["loop", { name: "Loop", parentGroupId: "loop" }],
  ]);
  it("walks up to the first group that decides", () => {
    expect(headFor({ type: "ASSET", subtype: null, groupId: "export" }, groups)).toBe("debtors");
    expect(headFor({ type: "ASSET", subtype: "PREPAID", groupId: "ca" }, groups)).toBe("otherCurrentAssets");
    expect(headFor({ type: "LIABILITY", subtype: "LOAN", groupId: "od" }, groups)).toBe("bankOd");
    expect(headFor({ type: "ASSET", subtype: "BANK", groupId: "fa" }, groups)).toBe("other");
    expect(headFor({ type: "ASSET", subtype: null, groupId: "loop" }, groups)).toBe("other");
  });
  it("falls back to the ledger's kind when it has no group", () => {
    expect(headFor({ type: "ASSET", subtype: "WALLET", groupId: null }, groups)).toBe("cash");
    expect(headFor({ type: "ASSET", subtype: "FIXED_ASSET", groupId: null }, groups)).toBe("other");
    expect(headFor({ type: "LIABILITY", subtype: "PAYABLE", groupId: null }, groups)).toBe("creditors");
    expect(headFor({ type: "LIABILITY", subtype: "CREDIT_CARD", groupId: null }, groups)).toBe("otherCurrentLiabilities");
  });
});

describe("stock ageing", () => {
  let order = 0;
  const mv = (date: string, qty: number, kind: MovementKind = qty > 0 ? "PURCHASE" : "SALE"): Movement => ({
    itemId: "i", godownId: "g", date, qty: new Decimal(qty), cost: qty > 0 ? new Decimal(qty * 10) : null, kind, order: order++,
  });
  const left = (ms: Movement[], asOf: string) => remainingReceipts(ms, asOf).map((l) => [l.date, l.qty.toNumber()]);

  it("uses up the oldest stock first", () => {
    const ms = [mv("2026-01-01", 10, "OPENING"), mv("2026-02-01", 5), mv("2026-03-01", -12), mv("2026-04-01", 4)];
    expect(left(ms, "2026-12-31")).toEqual([["2026-02-01", 3], ["2026-04-01", 4]]);
    expect(left(ms, "2026-02-15")).toEqual([["2026-01-01", 10], ["2026-02-01", 5]]);
  });

  it("ignores transfers, and makes up stock that went out before it came in", () => {
    const ms = [mv("2026-01-01", -4), mv("2026-01-05", 6), mv("2026-01-06", -2, "TRANSFER"), mv("2026-01-06", 2, "TRANSFER")];
    expect(left(ms, "2026-12-31")).toEqual([["2026-01-05", 2]]);
  });

  it("puts stock into age buckets", () => {
    expect(bucketFor("2026-12-21", "2026-12-21")).toBe(0);
    expect(bucketFor("2026-11-21", "2026-12-21")).toBe(0);
    expect(bucketFor("2026-11-20", "2026-12-21")).toBe(1);
    expect(bucketFor("2026-09-22", "2026-12-21")).toBe(2);
    expect(bucketFor("2026-06-24", "2026-12-21")).toBe(3);
    expect(bucketFor("2025-01-01", "2026-12-21")).toBe(4);
  });
});
