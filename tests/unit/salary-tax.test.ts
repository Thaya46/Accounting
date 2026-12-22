import { describe, expect, it } from "vitest";
import { ageAtYearEnd, cheaperRegime, hraExemption, incomeTax, NO_DECLARATION, salaryWorking, type Declaration } from "@/lib/accounting/salary-tax";
import { allocateChallans, taxYearLabel, taxYearOfDay } from "@/lib/accounting/salary-tds";
import { suggestedTds } from "@/lib/accounting/payroll-rules";

const old = (over: Partial<Declaration> = {}): Declaration => ({ ...NO_DECLARATION, regime: "OLD", ...over });

describe("income tax, new regime", () => {
  it("is nil up to ₹12 lakh after the rebate", () => {
    expect(incomeTax("1200000", "NEW")).toEqual({ onIncome: "60000.00", rebate: "60000.00", surcharge: "0.00", cess: "0.00", total: "0.00" });
  });
  it("just above ₹12 lakh, the tax is at most the income above it", () => {
    // Slab tax 61,500; relief keeps it to the ₹10,000 above ₹12 lakh, plus cess.
    expect(incomeTax("1210000", "NEW")).toEqual({ onIncome: "61500.00", rebate: "51500.00", surcharge: "0.00", cess: "400.00", total: "10400.00" });
  });
  it("gives no rebate once the slab tax is under the excess", () => {
    expect(incomeTax("1300000", "NEW").total).toBe("78000.00");
  });
  it("works through every slab", () => {
    expect(incomeTax("2400000", "NEW")).toMatchObject({ onIncome: "300000.00", cess: "12000.00", total: "312000.00" });
  });
  it("relieves surcharge just above ₹50 lakh", () => {
    // ₹10,000 above the threshold may cost at most ₹10,000 more than the tax at ₹50 lakh (10,80,000).
    expect(incomeTax("5010000", "NEW")).toMatchObject({ onIncome: "1083000.00", surcharge: "7000.00", cess: "43600.00", total: "1133600.00" });
  });
  it("caps surcharge at 25% even above ₹5 crore", () => {
    const t = incomeTax("60000000", "NEW");
    expect(Number(t.surcharge) / Number(t.onIncome)).toBeCloseTo(0.25, 5);
  });
});

describe("income tax, old regime", () => {
  it("rebates up to ₹5 lakh", () => {
    expect(incomeTax("500000", "OLD").total).toBe("0.00");
    expect(incomeTax("510000", "OLD").total).toBe("15080.00"); // no marginal relief under the old regime
  });
  it("uses the higher nil band for seniors", () => {
    expect(incomeTax("1000000", "OLD").total).toBe("117000.00");
    expect(incomeTax("1000000", "OLD", 60).total).toBe("114400.00");
    expect(incomeTax("1000000", "OLD", 80).total).toBe("104000.00");
  });
  it("charges 37% surcharge above ₹5 crore", () => {
    const t = incomeTax("60000000", "OLD");
    expect(Number(t.surcharge) / Number(t.onIncome)).toBeCloseTo(0.37, 5);
  });
});

describe("salary working", () => {
  const pay = { gross: "1200000", hra: "240000", wages: "600000", pf: "72000", pt: "2400" };

  it("HRA exempt is the least of the three amounts", () => {
    expect(hraExemption("240000", "600000", "300000", true).toFixed(0)).toBe("240000");
    expect(hraExemption("240000", "600000", "200000", true).toFixed(0)).toBe("140000");
    expect(hraExemption("240000", "500000", "400000", false).toFixed(0)).toBe("200000");
    expect(hraExemption("240000", "600000", "0", true).toFixed(0)).toBe("0");
  });

  it("ignores rent, investments and professional tax under the new regime", () => {
    const w = salaryWorking({ ...pay, gross: "1500000" }, { ...NO_DECLARATION, rentPaid: "300000", investments: "150000" });
    expect(w).toMatchObject({ hraExempt: "0.00", professionalTax: "0.00", investments: "0.00", standardDeduction: "75000.00", totalIncome: "1425000.00" });
    expect(w.tax.total).toBe("97500.00");
  });

  it("allows the old-regime deductions, within their limits", () => {
    const w = salaryWorking(pay, old({ rentPaid: "300000", metro: true, investments: "100000", npsOwn: "80000", health: "25000", homeLoanInterest: "250000" }));
    expect(w).toMatchObject({
      hraExempt: "240000.00", netSalary: "960000.00", standardDeduction: "50000.00", professionalTax: "2400.00", incomeFromSalary: "907600.00",
      houseProperty: "-200000.00", grossTotalIncome: "707600.00",
      investments: "150000.00", // 1,00,000 declared + 72,000 PF, capped
      npsOwn: "50000.00", health: "25000.00", deductions: "225000.00", totalIncome: "482600.00",
    });
    expect(w.tax.total).toBe("0.00");
  });

  it("keeps each deduction within the income left", () => {
    const w = salaryWorking({ gross: "100000", hra: 0, wages: "50000", pf: "6000", pt: 0 }, old({ investments: "60000", health: "15000" }));
    expect(w).toMatchObject({ grossTotalIncome: "50000.00", investments: "50000.00", health: "0.00", deductions: "50000.00", totalIncome: "0.00" });
  });

  it("adds salary from an earlier employer and rounds total income to ₹10", () => {
    const w = salaryWorking({ gross: "500005", hra: 0, wages: 0, pf: 0, pt: 0 }, { ...NO_DECLARATION, previousSalary: "500000", previousTds: "12000" });
    expect(w).toMatchObject({ grossSalary: "1000005.00", totalIncome: "925010.00", previousTds: "12000.00" });
  });

  it("finds the cheaper regime", () => {
    const high = { gross: "1800000", hra: "360000", wages: "900000", pf: "108000", pt: "2400" };
    // Old: 9,62,600 taxable, ₹1,09,221; new: 17,25,000 taxable, ₹1,50,800.
    expect(cheaperRegime(high, old({ rentPaid: "600000", metro: true, investments: "100000", npsOwn: "50000", health: "25000", homeLoanInterest: "200000" }))).toEqual({ regime: "OLD", saving: "41579.00" });
    expect(cheaperRegime({ ...pay, hra: 0 }, NO_DECLARATION)).toMatchObject({ regime: "NEW" });
  });

  it("takes age on 31 March", () => {
    expect(ageAtYearEnd("1966-04-01", 2026)).toBe(60);
    expect(ageAtYearEnd("1966-04-02", 2026)).toBe(60);
    expect(ageAtYearEnd("1967-03-31", 2026)).toBe(60);
    expect(ageAtYearEnd("1967-04-01", 2026)).toBe(59);
    expect(ageAtYearEnd(null, 2026)).toBe(30);
  });
});

describe("salary TDS", () => {
  it("spreads the year's tax over the months left, after earlier TDS", () => {
    // 1,20,000 for the year, 40,000 already deducted here and 20,000 by the last employer: 60,000 over 6 months.
    expect(suggestedTds({ paidSoFar: "0", thisMonth: "0", monthly: "0", monthsAfter: 5, tdsSoFar: "40000", tax: "120000", previousTds: "20000" })).toBe("10000.00");
  });

  it("shares a month's deposits out among employees", () => {
    const lines = [{ employeeId: "a", tds: "3000" }, { employeeId: "b", tds: "5000" }, { employeeId: "c", tds: "2000" }];
    const payments = [
      { id: "p1", amount: "6000", date: "2026-05-07", bsr: "0510308", serial: "00011" },
      { id: "p2", amount: "3000", date: "2026-05-09", bsr: "0510308", serial: "00012" },
    ];
    const out = allocateChallans(lines, payments);
    expect(out.get("a")).toMatchObject({ slices: [{ paymentId: "p1", amount: "3000.00" }] });
    expect(out.get("b")?.slices).toMatchObject([{ paymentId: "p1", amount: "3000.00" }, { paymentId: "p2", amount: "2000.00" }]);
    expect(out.get("c")?.slices).toMatchObject([{ paymentId: "p2", amount: "1000.00" }]);
    expect(out.get("c")?.undeposited.toFixed(2)).toBe("1000.00");
  });

  it("names tax years", () => {
    expect(taxYearLabel(2026)).toBe("2026-27");
    expect(taxYearOfDay("2027-03-31")).toBe(2026);
    expect(taxYearOfDay("2027-04-01")).toBe(2027);
  });
});
