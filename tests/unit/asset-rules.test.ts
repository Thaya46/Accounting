import { describe, expect, it } from "vitest";
import { assetClass, basisFor, carriedBasis, chargedBy, defaultResidual, fyOf, guessClass, plan, revisedBasis, taxBlocks, taxValueBy, usedUnderHalf, yearCharge, yearsUsedBefore, type AssetTerms, type TaxAsset } from "@/lib/accounting/asset-rules";
import { dec } from "@/lib/money";

const fy = (y: number) => ({ from: `${y}-04-01`, to: `${y + 1}-03-31` });
const terms = (over: Partial<AssetTerms> = {}): AssetTerms => {
  const t = { cost: "100000", residual: "5000", method: "SLM" as const, lifeYears: "5", putToUse: "2025-04-01", shifts: 1, ...over };
  return { ...t, ...basisFor(t.method, t.cost, t.residual, t.lifeYears), ...over };
};
const sum = (rows: { amount: string }[]) => rows.reduce((s, r) => s.plus(r.amount), dec(0)).toFixed(2);

describe("straight line", () => {
  it("spreads cost less residual value over the life, and ends at the residual value", () => {
    const rows = plan(terms(), fy(2025), "100000", 4);
    expect(rows.map((r) => r.amount)).toEqual(["19000.00", "19000.00", "19000.00", "19000.00", "19000.00"]);
    expect(rows.at(-1)!.closing).toBe("5000.00");
  });
  it("counts the first year by the days in use, and takes the rest in the last year", () => {
    const t = terms({ putToUse: "2025-10-01" });
    const rows = plan(t, fy(2025), "100000", 4);
    // 1 October to 31 March is 182 days of 365.
    expect(rows[0].amount).toBe(dec(19000).times(182).div(365).toFixed(0) + ".00");
    expect(rows).toHaveLength(6);
    expect(sum(rows)).toBe("95000.00");
  });
  it("charges only up to the day it is sold", () => {
    const c = yearCharge(terms(), fy(2026), "81000", 4, "2026-06-30");
    expect(c).toEqual({ amount: dec(19000).times(91).div(365).toFixed(0) + ".00", days: 91, note: null });
  });
  it("adds half for two shifts and doubles for three, never past the residual value", () => {
    expect(yearCharge(terms({ shifts: 2 }), fy(2025), "100000", 4).amount).toBe("28500.00");
    expect(yearCharge(terms({ shifts: 3 }), fy(2025), "100000", 4).amount).toBe("38000.00");
    expect(sum(plan(terms({ shifts: 3 }), fy(2025), "100000", 4))).toBe("95000.00");
  });
  it("charges nothing before use, after the residual value is reached, or on land", () => {
    expect(yearCharge(terms({ putToUse: "2026-05-01" }), fy(2025), "100000", 4).amount).toBe("0.00");
    expect(yearCharge(terms(), fy(2027), "5000", 4).amount).toBe("0.00");
    expect(yearCharge(terms({ method: "NONE", lifeYears: null }), fy(2025), "100000", 4).amount).toBe("0.00");
  });
  it("takes everything left once the life is over", () => {
    expect(yearCharge(terms({ putToUse: "2015-04-01" }), fy(2025), "30000", 4)).toMatchObject({ amount: "25000.00", note: "OVER" });
  });
});

describe("written-down value", () => {
  it("uses the rate that reaches 5% over the life", () => {
    // The rates published for Schedule II lives: 15 years 18.10%, 10 years 25.89%, 8 years 31.23%, 5 years 45.07%, 3 years 63.16%.
    for (const [life, rate] of [["15", "18.10"], ["10", "25.89"], ["8", "31.23"], ["5", "45.07"], ["3", "63.16"], ["30", "9.50"], ["60", "4.87"], ["6", "39.30"]]) {
      expect(basisFor("WDV", "100000", "5000", life).wdvRate).toBe(rate);
    }
  });
  it("applies the rate to what is left and closes on the residual value", () => {
    const rows = plan(terms({ method: "WDV" }), fy(2025), "100000", 4);
    expect(rows[0].amount).toBe("45070.00");
    expect(rows[1].amount).toBe(dec(54930).times("0.4507").toFixed(0) + ".00");
    expect(rows).toHaveLength(5);
    expect(rows.at(-1)!.closing).toBe("5000.00");
  });
});

describe("assets that come in part-way", () => {
  const setup = { cost: "100000", residual: "5000", method: "SLM" as const, lifeYears: "5", putToUse: "2023-04-01" };
  it("works out the depreciation so far", () => {
    expect(chargedBy(setup, "2025-03-31", 4)).toBe("38000.00");
    expect(chargedBy(setup, "2023-03-31", 4)).toBe("0.00");
  });
  it("carries on as before when the books agree, and spreads the book value when they don't", () => {
    expect(carriedBasis(setup, "2025-03-31", "38000", 4).slmYearly).toBe("19000.00");
    // 50,000 left, less 5,000, over 3 years.
    expect(carriedBasis(setup, "2025-03-31", "50000", 4).slmYearly).toBe("15000.00");
  });
  it("a new life works forwards only", () => {
    // 62,000 on 1 April 2025; life now 8 years, so 6 are left.
    expect(revisedBasis({ ...setup, lifeYears: "8" }, fy(2025), "62000", 4).slmYearly).toBe("9500.00");
  });
  it("counts years used by the day", () => {
    expect(yearsUsedBefore("2023-04-01", fy(2025), 4).toString()).toBe("2");
    expect(yearsUsedBefore("2023-10-01", fy(2025), 4).toFixed(4)).toBe(dec(183).div(366).plus(1).toFixed(4));
    expect(yearsUsedBefore("2025-04-01", fy(2025), 4).toString()).toBe("0");
  });
  it("follows a January to December year", () => {
    expect(fyOf("2025-02-10", 1)).toMatchObject({ from: "2025-01-01", to: "2025-12-31" });
    expect(chargedBy({ ...setup, putToUse: "2023-01-01" }, "2024-12-31", 1)).toBe("38000.00");
  });
});

describe("income tax blocks", () => {
  const asset = (over: Partial<TaxAsset>): TaxAsset => ({ rate: "15", year: 2025, amount: "100000", opening: false, half: false, leftYear: null, proceeds: "0", ...over });
  it("gives half the rate to assets used for under 180 days, then the full rate", () => {
    const list = [asset({ half: true }), asset({ amount: "200000", opening: true })];
    expect(taxBlocks(list, 2025)).toEqual([expect.objectContaining({ rate: "15", assets: 2, opening: "200000.00", additionsHalf: "100000.00", depreciation: "37500.00", closing: "262500.00" })]);
    expect(taxBlocks(list, 2026)[0]).toMatchObject({ opening: "262500.00", depreciation: "39375.00" });
  });
  it("takes sales off the block, and shows a gain or loss when it is emptied", () => {
    const sold = (proceeds: string) => taxBlocks([asset({ year: 2024, opening: true, leftYear: 2025, proceeds })], 2025)[0];
    expect(sold("120000")).toMatchObject({ assets: 0, depreciation: "0.00", closing: "0.00", gain: "35000.00", loss: "0.00" });
    expect(sold("50000")).toMatchObject({ gain: "0.00", loss: "35000.00", closing: "0.00" });
  });
  it("keeps rates apart and leaves out blocks that are gone", () => {
    const list = [asset({}), asset({ rate: "40", year: 2023, leftYear: 2024, proceeds: "0" })];
    expect(taxBlocks(list, 2025).map((b) => b.rate)).toEqual(["15"]);
    expect(taxBlocks(list, 2024).map((b) => b.rate)).toEqual(["40"]);
  });
  it("knows the half-rate rule and one asset's value", () => {
    // From 3 October there are 180 days to 31 March (2025-26).
    expect(usedUnderHalf("2025-10-03", "2025-10-03", 4)).toBe(false);
    expect(usedUnderHalf("2025-10-04", "2025-10-04", 4)).toBe(true);
    // Bought in an earlier year: the full rate, however late it is first used.
    expect(usedUnderHalf("2025-03-01", "2026-01-01", 4)).toBe(false);
    expect(taxValueBy("100000", "15", "2023-04-01", "2023-04-01", "2025-03-31", 4)).toBe("72250.00");
    expect(taxValueBy("100000", null, "2023-04-01", "2023-04-01", "2025-03-31", 4)).toBe("100000.00");
  });
});

describe("kinds of asset", () => {
  it("guesses from the name", () => {
    expect(["Dell laptop", "Office furniture", "Maruti car", "Lathe machine", "Land at Hosur", "Factory building", "Honda scooter", "Air conditioner", "Something"].map(guessClass)).toEqual(["COMPUTER", "FURNITURE", "VEHICLE", "PLANT", "LAND", "FACTORY", "TWO_WHEELER", "OFFICE", "OTHER"]);
  });
  it("starts at 5% residual value, none for intangibles", () => {
    expect(defaultResidual("PLANT", "12345.60")).toBe("617.28");
    expect(defaultResidual("INTANGIBLE", "1000")).toBe("0.00");
    expect(assetClass("nonsense").key).toBe("OTHER");
  });
});
