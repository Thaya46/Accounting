import { describe, expect, it } from "vitest";
import {
  annualTax, computePay, DEFAULT_PT, ecrFile, esiCovered, monthsAfterInYear, ncpDays, paidDaysFor, pfEmployerCharges, ptFor, suggestedTds, type ComponentInput, type PayInput,
} from "@/lib/accounting/payroll-rules";

const settings = { pfCeiling: "25000", wageRule50: true, esiEmployeeRate: "0.75", esiEmployerRate: "3.25", ptTable: DEFAULT_PT["29"].table };
const comp = (id: string, kind: "EARNING" | "DEDUCTION", amount: string, isWage = false, prorate = true): ComponentInput => ({ id, name: id, kind, isWage, prorate, amount });
const base = (over: Partial<PayInput> = {}): PayInput => ({
  days: 30, paidDays: "30", pf: true, pfFullWages: false, eps: true, esi: false, pt: true, gender: "M", monthNo: 11, tds: "0", settings,
  components: [comp("Basic", "EARNING", "12000", true), comp("HRA", "EARNING", "6000"), comp("Special", "EARNING", "6000")],
  ...over,
});

describe("payroll rules", () => {
  it("counts the days paid, for joiners, leavers and days without pay", () => {
    expect(paidDaysFor("2026-11", "2024-01-01", null).toString()).toBe("30");
    expect(paidDaysFor("2026-11", "2026-11-16", null).toString()).toBe("15");
    expect(paidDaysFor("2026-11", "2026-01-01", "2026-11-10", "2").toString()).toBe("8");
    expect(paidDaysFor("2026-11", "2026-12-01", null).toString()).toBe("0");
    expect(paidDaysFor("2026-02", "2020-01-01", null, "0.5").toString()).toBe("27.5");
  });

  it("works out PF on wages of at least half the pay, capped at the ceiling", () => {
    const r = computePay(base());
    // Basic 12,000 is under half of 24,000, so PF wages are 12,000.
    expect([r.gross, r.wages, r.pfWages, r.pfEmployee, r.epsEmployer, r.epfEmployer, r.edliWages]).toEqual(["24000.00", "12000.00", "12000.00", "1440.00", "1000.00", "440.00", "12000.00"]);
    // Karnataka: nothing below ₹25,000 a month.
    expect(r.pt).toBe("0.00");
    expect(r.net).toBe("22560.00");

    const low = computePay(base({ components: [comp("Basic", "EARNING", "8000", true), comp("HRA", "EARNING", "12000"), comp("Special", "EARNING", "20000")] }));
    // Allowances are 32,000 of 40,000: half the pay (20,000) counts as wages; PF stops at the 25,000 ceiling.
    expect([low.wages, low.pfWages, low.pfEmployee, low.epsEmployer, low.epfEmployer, low.pt]).toEqual(["20000.00", "20000.00", "2400.00", "1666.00", "734.00", "200.00"]);
    const big = computePay(base({ components: [comp("Basic", "EARNING", "40000", true), comp("HRA", "EARNING", "20000")], pfFullWages: true }));
    expect([big.pfWages, big.epsWages, big.pfEmployee, big.epsEmployer, big.epfEmployer]).toEqual(["40000.00", "25000.00", "4800.00", "2083.00", "2717.00"]);
    const noRule = computePay(base({ settings: { ...settings, wageRule50: false }, components: [comp("Basic", "EARNING", "8000", true), comp("Special", "EARNING", "32000")] }));
    expect(noRule.pfWages).toBe("8000.00");
  });

  it("pays for the days worked and takes deductions", () => {
    const r = computePay(base({ paidDays: "27", tds: "500", components: [comp("Basic", "EARNING", "12000", true), comp("HRA", "EARNING", "6000"), comp("OT", "EARNING", "1500", false, false), comp("Advance", "DEDUCTION", "2000", false, false)] }));
    expect(r.earnings).toEqual([{ componentId: "Basic", name: "Basic", amount: "10800.00" }, { componentId: "HRA", name: "HRA", amount: "5400.00" }, { componentId: "OT", name: "OT", amount: "1500.00" }]);
    expect([r.gross, r.otherDeductions, r.tds]).toEqual(["17700.00", "2000.00", "500.00"]);
    expect(r.net).toBe(String(17700 - 1296 - 0 - 500 - 2000) + ".00");
  });

  it("charges ESI up to the next rupee, without the employee share on low daily wages", () => {
    const r = computePay(base({ esi: true, components: [comp("Basic", "EARNING", "10000", true), comp("HRA", "EARNING", "5333")] }));
    expect([r.esiWages, r.esiEmployee, r.esiEmployer]).toEqual(["15333.00", "115.00", "499.00"]);
    const low = computePay(base({ esi: true, components: [comp("Basic", "EARNING", "5000", true)] }));
    expect([low.esiEmployee, low.esiEmployer]).toEqual(["0.00", "163.00"]);
    expect(esiCovered(true, 4, "22000", "21000", true)).toBe(false);
    expect(esiCovered(true, 7, "22000", "21000", true)).toBe(true); // stays covered till the period ends
    expect(esiCovered(true, 7, "22000", "21000", null)).toBe(false);
    expect(esiCovered(false, 4, "10000", "21000", null)).toBe(false);
  });

  it("finds the professional tax slab, for February, for women and half-yearly states", () => {
    expect(ptFor(DEFAULT_PT["27"].table, 11, "15000", "M").toString()).toBe("200");
    expect(ptFor(DEFAULT_PT["27"].table, 2, "15000", "M").toString()).toBe("300");
    expect(ptFor(DEFAULT_PT["27"].table, 11, "9000", "M").toString()).toBe("175");
    expect(ptFor(DEFAULT_PT["27"].table, 11, "15000", "F").toString()).toBe("0");
    expect(ptFor(DEFAULT_PT["27"].table, 11, "30000", "F").toString()).toBe("200");
    // Tamil Nadu: half-yearly, in September and March, on six months' pay.
    expect(ptFor(DEFAULT_PT["33"].table, 11, "20000", "M").toString()).toBe("0");
    expect(ptFor(DEFAULT_PT["33"].table, 9, "20000", "M").toString()).toBe("1250");
    expect(ptFor(DEFAULT_PT["33"].table, 3, "6000", "M").toString()).toBe("425");
    expect(ptFor(null, 3, "60000", "M").toString()).toBe("0");
  });

  it("works out the PF admin charges and EDLI", () => {
    expect(pfEmployerCharges("60000", "60000", 3, "0.5", "0.5")).toEqual({ admin: "500.00", edli: "300.00" });
    expect(pfEmployerCharges("250000", "200000", 10, "0.5", "0.5")).toEqual({ admin: "1250.00", edli: "1000.00" });
    expect(pfEmployerCharges("0", "0", 0, "0.5", "0.5")).toEqual({ admin: "0.00", edli: "0.00" });
  });

  it("suggests TDS from the new regime's yearly tax", () => {
    expect(annualTax("1200000").toString()).toBe("0");
    expect(annualTax("1210000").toString()).toBe("10400"); // marginal relief: 10,000 + cess
    expect(annualTax("1500000").toString()).toBe("109200");
    expect(annualTax("2500000").toString()).toBe(String(Math.round((20000 + 40000 + 60000 + 80000 + 100000 + 30000) * 1.04)));
    expect(monthsAfterInYear(4)).toBe(11);
    expect(monthsAfterInYear(12)).toBe(3);
    expect(monthsAfterInYear(3)).toBe(0);
    // ₹1,00,000 a month from April: 12 lakh − 75,000 = 11.25 lakh, below the rebate limit.
    expect(suggestedTds({ paidSoFar: "0", thisMonth: "100000", monthly: "100000", monthsAfter: 11, tdsSoFar: "0" })).toBe("0.00");
    // ₹1,50,000 a month: 18 lakh − 75,000 = 17.25 lakh → tax 1,45,000 + cess = 1,50,800 a year.
    expect(suggestedTds({ paidSoFar: "0", thisMonth: "150000", monthly: "150000", monthsAfter: 11, tdsSoFar: "0" })).toBe("12567.00");
    // In December, after eight months at ₹12,567: the rest spread over four months.
    expect(suggestedTds({ paidSoFar: "1200000", thisMonth: "150000", monthly: "150000", monthsAfter: 3, tdsSoFar: "100536" })).toBe("12566.00");
    // Payroll moved here in November: April to October are taken as paid at the same salary, with TDS deducted evenly.
    expect(suggestedTds({ paidSoFar: "0", thisMonth: "150000", monthly: "150000", monthsAfter: 4, tdsSoFar: "0", monthsBefore: 7, monthsRun: 0 })).toBe("12567.00");
  });

  it("writes the PF return file", () => {
    expect(ncpDays(30, "27.5")).toBe(3);
    expect(ecrFile([{ uan: "100200300400", name: "Ravi K. (Jr)", gross: "24000", pfWages: "12000", epsWages: "12000", edliWages: "12000", pfEmployee: "1440", epsEmployer: "1000", epfEmployer: "440", ncp: 0 }])).toBe(
      "100200300400#~#RAVI K. JR#~#24000#~#12000#~#12000#~#12000#~#1440#~#1000#~#440#~#0#~#0",
    );
  });
});
