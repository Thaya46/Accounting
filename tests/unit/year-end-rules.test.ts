import { describe, expect, it } from "vitest";
import { assetBases, daysInUse, depreciationAt, splitByShares, suggestRate } from "@/lib/accounting/year-end-rules";

describe("year-end rules", () => {
  it("suggests the Income-tax WDV rate from the ledger name", () => {
    expect(suggestRate("Computers & Laptops")).toBe("40");
    expect(suggestRate("Furniture and Fixtures")).toBe("10");
    expect(suggestRate("Motor Car")).toBe("15");
    expect(suggestRate("Plant & Machinery")).toBe("15");
    expect(suggestRate("Trademark")).toBe("25");
    expect(suggestRate("Land")).toBe("0");
    expect(suggestRate("Land and Building")).toBe("10");
    expect(suggestRate("Goodwill")).toBe("0");
  });

  it("counts days in use including both ends", () => {
    expect(daysInUse("2026-03-31", "2026-03-31")).toBe(1);
    expect(daysInUse("2025-10-03", "2026-03-31")).toBe(180);
    expect(daysInUse("2025-10-04", "2026-03-31")).toBe(179);
  });

  it("splits a year's movements into opening, full- and half-rate additions and sales", () => {
    const b = assetBases(
      [
        { date: "2024-06-01", debit: "100000", credit: "0", opening: false }, // bought last year
        { date: "2025-03-31", debit: "0", credit: "15000", opening: false }, // last year's depreciation
        { date: "2025-04-01", debit: "20000", credit: "0", opening: true }, // opening balance entered in the year
        { date: "2025-07-15", debit: "50000", credit: "0", opening: false }, // full year rate
        { date: "2025-12-01", debit: "30000", credit: "0", opening: false }, // under 180 days: half rate
        { date: "2026-01-10", debit: "0", credit: "5000", opening: false }, // sold
        { date: "2026-04-02", debit: "99999", credit: "0", opening: false }, // next year
      ],
      "2025-04-01",
      "2026-03-31",
    );
    expect(b).toEqual({ opening: "105000.00", additionsFull: "50000.00", additionsHalf: "30000.00", disposals: "5000.00", bookValue: "180000.00" });
    // (105000 + 50000 − 5000) × 15% + 30000 × 7.5% = 22500 + 2250
    expect(depreciationAt(b, "15")).toBe("24750.00");
    expect(depreciationAt(b, "0")).toBe("0.00");
    // Never more than the book value.
    expect(depreciationAt({ opening: "100", additionsFull: "0", additionsHalf: "0", disposals: "0", bookValue: "100" }, "100")).toBe("100.00");
    // Sales bigger than the full-rate part come off the half-rate part.
    expect(depreciationAt({ opening: "1000", additionsFull: "0", additionsHalf: "10000", disposals: "3000", bookValue: "8000" }, "40")).toBe("1600.00");
  });

  it("splits the profit by shares, with the last share taking the rounding", () => {
    expect(splitByShares("100000", ["50", "30", "20"])).toEqual(["50000.00", "30000.00", "20000.00"]);
    expect(splitByShares("100.01", ["33.33", "33.33", "33.34"])).toEqual(["33.33", "33.33", "33.35"]);
    expect(() => splitByShares("100", ["50", "40"])).toThrow(/100%/);
  });
});
