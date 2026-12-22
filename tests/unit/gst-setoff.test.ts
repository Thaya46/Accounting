import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import {
  headsOf, importIgst, lateFee, lateInterest, periodBounds, periodLabel, periodMonths, pmt06DueDate, previousPeriod, quarterOfMonth,
  returnDueDate, rule37Back, rule37Day, rule37Share, rule42, setOff, sumHeads, textHeads, CIN_RE, CPIN_RE, BOE_NUMBER_RE, PORT_CODE_RE,
} from "@/lib/accounting/gst-setoff";
import { gstr3bTable4, summary3b } from "@/lib/accounting/gstr1";

const h = (igst: number, cgst: number, sgst: number, cess = 0) => headsOf({ igst, cgst, sgst, cess });
const txt = (x: ReturnType<typeof h>) => textHeads(x);

describe("return periods", () => {
  it("knows months and financial-year quarters", () => {
    expect(periodMonths("2026-11")).toEqual(["2026-11"]);
    expect(periodMonths("2026-Q3")).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(periodMonths("2026-Q4")).toEqual(["2027-01", "2027-02", "2027-03"]);
    expect(quarterOfMonth("2027-02")).toBe("2026-Q4");
    expect(quarterOfMonth("2026-04")).toBe("2026-Q1");
    expect(periodBounds("2026-Q4")).toEqual({ from: "2027-01-01", to: "2027-04-01", last: "2027-03-31" });
    expect(previousPeriod("2026-Q1")).toBe("2025-Q4");
    expect(previousPeriod("2027-01")).toBe("2026-12");
    expect(periodLabel("2026-Q3")).toBe("October–December 2026");
    expect(() => periodMonths("2026-13")).toThrow();
  });

  it("gives GSTR-3B and PMT-06 due dates", () => {
    expect(returnDueDate("2026-11", "33AABCA1234F1ZG")).toBe("2026-12-20");
    expect(returnDueDate("2026-12", "33AABCA1234F1ZG")).toBe("2027-01-20");
    // QRMP: Tamil Nadu files by the 22nd, Delhi and Ladakh by the 24th.
    expect(returnDueDate("2026-Q3", "33AABCA1234F1ZG")).toBe("2027-01-22");
    expect(returnDueDate("2026-Q3", "07AABCA1234F1ZG")).toBe("2027-01-24");
    expect(returnDueDate("2026-Q3", "38AABCA1234F1ZG")).toBe("2027-01-24");
    expect(pmt06DueDate("2026-10")).toBe("2026-11-25");
  });

  it("checks challan and import formats", () => {
    expect(CPIN_RE.test("26113300012345")).toBe(true);
    expect(CPIN_RE.test("2611330001234")).toBe(false);
    expect(CIN_RE.test("26113300012345SBI")).toBe(true);
    expect(BOE_NUMBER_RE.test("1234567")).toBe(true);
    expect(BOE_NUMBER_RE.test("12345678")).toBe(false);
    expect(PORT_CODE_RE.test("INMAA1")).toBe(true);
    expect(PORT_CODE_RE.test("inmaa1")).toBe(false);
  });
});

describe("set-off of output tax against credit", () => {
  it("uses IGST credit first, on IGST, then where CGST or SGST credit falls short", () => {
    // IGST credit 1,500 against IGST 1,000: 500 left. CGST has its own credit; SGST does not.
    const r = setOff(h(1000, 600, 600), h(0, 0, 0), h(1500, 600, 0));
    expect(money(r.used.igst)).toEqual({ igst: "1000.00", cgst: "0.00", sgst: "500.00", cess: "0.00" });
    expect(money(r.used.cgst)).toEqual({ igst: "0.00", cgst: "600.00", sgst: "0.00", cess: "0.00" });
    expect(money(r.cash)).toEqual({ igst: "0.00", cgst: "0.00", sgst: "100.00", cess: "0.00" });
    expect(money(r.closing)).toEqual({ igst: "0.00", cgst: "0.00", sgst: "0.00", cess: "0.00" });
  });

  it("uses CGST credit for IGST before SGST credit, and never CGST for SGST", () => {
    const r = setOff(h(1000, 100, 100), h(0, 0, 0), h(0, 700, 700));
    expect(money(r.used.cgst)).toEqual({ igst: "600.00", cgst: "100.00", sgst: "0.00", cess: "0.00" });
    expect(money(r.used.sgst)).toEqual({ igst: "400.00", cgst: "0.00", sgst: "100.00", cess: "0.00" });
    expect(sumHeads(r.cash).toFixed(2)).toBe("0.00");
    expect(money(r.closing)).toEqual({ igst: "0.00", cgst: "0.00", sgst: "200.00", cess: "0.00" });

    const short = setOff(h(0, 0, 500), h(0, 0, 0), h(0, 900, 0));
    expect(money(short.cash)).toEqual({ igst: "0.00", cgst: "0.00", sgst: "500.00", cess: "0.00" });
    expect(short.closing.cgst.toFixed(2)).toBe("900.00");
  });

  it("pays reverse charge in cash and cess only from cess credit", () => {
    const r = setOff(h(0, 0, 0, 50), h(0, 90, 90), h(1000, 0, 0, 20));
    expect(money(r.cash)).toEqual({ igst: "0.00", cgst: "90.00", sgst: "90.00", cess: "30.00" });
    expect(r.closing.igst.toFixed(2)).toBe("1000.00");
  });

  it("carries unused credit forward", () => {
    const r = setOff(h(100, 0, 0), h(0, 0, 0), h(300, 50, 50));
    expect(money(r.closing)).toEqual({ igst: "200.00", cgst: "50.00", sgst: "50.00", cess: "0.00" });
  });
});

describe("interest and late fees", () => {
  it("charges 18% a year on cash paid late, from the day after the due date", () => {
    expect(lateInterest(dec(100000), "2026-12-20", "2026-12-30").toFixed(0)).toBe("493");
    expect(lateInterest(dec(100000), "2026-12-20", "2026-12-20").toFixed(0)).toBe("0");
  });

  it("caps the late fee by turnover, per act", () => {
    expect(lateFee("2026-12-20", "2026-12-30", false, dec(10000000)).toFixed(0)).toBe("250");
    expect(lateFee("2026-12-20", "2027-03-30", false, dec(10000000)).toFixed(0)).toBe("1000");
    expect(lateFee("2026-12-20", "2027-03-30", false, dec(40000000)).toFixed(0)).toBe("2500");
    expect(lateFee("2026-12-20", "2027-12-30", false, null).toFixed(0)).toBe("5000");
    expect(lateFee("2026-12-20", "2026-12-25", true, null).toFixed(0)).toBe("50");
    expect(lateFee("2026-12-20", "2027-03-30", true, null).toFixed(0)).toBe("250");
    expect(lateFee("2026-12-20", "2026-12-18", false, null).toFixed(0)).toBe("0");
  });
});

describe("credit reversals", () => {
  it("rule 42: reverses the exempt share of common credit, and 5% more for non-business use", () => {
    const r = rule42(h(1000, 500, 500), dec(25000), dec(100000));
    expect(money(r.d1)).toEqual({ igst: "250.00", cgst: "125.00", sgst: "125.00", cess: "0.00" });
    const both = rule42(h(1000, 500, 500), dec(25000), dec(100000), true);
    expect(money(both.reverse)).toEqual({ igst: "300.00", cgst: "150.00", sgst: "150.00", cess: "0.00" });
    expect(sumHeads(rule42(h(1000, 0, 0), dec(0), dec(0)).reverse).toFixed(2)).toBe("0.00");
  });

  it("rule 37: reverses the unpaid share, and gives it back as the supplier is paid", () => {
    expect(rule37Day("2026-06-01")).toBe("2026-11-29");
    const itc = h(0, 900, 900);
    const rev = rule37Share(itc, dec(5900), dec(11800));
    expect(money(rev)).toEqual({ igst: "0.00", cgst: "450.00", sgst: "450.00", cess: "0.00" });
    const half = rule37Back(rev, dec(5900), dec(2950), h(0, 0, 0));
    expect(money(half)).toEqual({ igst: "0.00", cgst: "225.00", sgst: "225.00", cess: "0.00" });
    const rest = rule37Back(rev, dec(5900), dec(0), half);
    expect(money(rest)).toEqual({ igst: "0.00", cgst: "225.00", sgst: "225.00", cess: "0.00" });
  });
});

describe("imports", () => {
  it("charges IGST on the value plus customs duty", () => {
    const r = importIgst({ assessable: dec(100000), basicDuty: dec(10000), welfareSurcharge: dec(1000), otherDuty: dec(0), igstRate: dec(18) });
    expect(r.value.toFixed(2)).toBe("111000.00");
    expect(r.igst.toFixed(2)).toBe("19980.00");
  });
});

describe("GSTR-3B table 4", () => {
  const itc = {
    igst: "1000.00", cgst: "300.00", sgst: "300.00", documents: 4,
    rcm: { taxable: "3000.00", igst: "540.00", cgst: "90.00", sgst: "90.00", documents: 2 },
    rcmImport: { igst: "540.00", cgst: "0.00", sgst: "0.00" },
    ineligible: { igst: "0.00", cgst: "50.00", sgst: "50.00" },
    rcmIneligible: { igst: "0.00", cgst: "0.00", sgst: "0.00" },
    common: { igst: "0.00", cgst: "100.00", sgst: "100.00" },
    imports: { igst: "1800.00", cess: "0.00", taxable: "10000.00", documents: 1 },
  };

  it("sorts credit into its rows and nets blocked credit out", () => {
    const t = gstr3bTable4(itc);
    expect(t.a1.igst).toBe("1800.00");
    expect(t.a2.igst).toBe("540.00");
    expect(t.a3).toMatchObject({ igst: "0.00", cgst: "90.00", sgst: "90.00" });
    expect(t.a5).toMatchObject({ igst: "1000.00", cgst: "350.00", sgst: "350.00" });
    expect(t.b1).toMatchObject({ igst: "0.00", cgst: "50.00", sgst: "50.00" });
    expect(t.c).toMatchObject({ igst: "3340.00", cgst: "390.00", sgst: "390.00" });
  });

  it("adds the reversals and reclaims worked out on filing", () => {
    const t = gstr3bTable4(itc, { rule42: { igst: "0.00", cgst: "20.00", sgst: "20.00" }, rule37: { igst: "100.00", cgst: "0.00", sgst: "0.00" }, reclaimed: { igst: "10.00", cgst: "0.00", sgst: "0.00" } });
    expect(t.b1.cgst).toBe("70.00");
    expect(t.b2.igst).toBe("100.00");
    expect(t.a5.igst).toBe("1010.00");
    expect(t.d1.igst).toBe("10.00");
    expect(t.c.igst).toBe("3250.00");
  });

  it("feeds the 3B summary's net credit", () => {
    const s = summary3b([], itc);
    expect(s.heads.find((x) => x.head === "igst")?.credit).toBe("3340.00");
    expect(s.table4.a1.igst).toBe("1800.00");
  });
});

function money(x: ReturnType<typeof h>) {
  return txt(x);
}
