import { describe, expect, it } from "vitest";
import { DEFAULT_SECTIONS, depositDueDate, lateInterest, panHolder, partyPan, quarterOf, quarterRange, rateFor, workOut } from "@/lib/accounting/tds-rules";

const section = (old: string, name?: string) => DEFAULT_SECTIONS.find((s) => s.oldSection === old && (!name || s.name.startsWith(name)))!;
const work = (old: string, base: string, prior = "0", priorTaxable = "0", pan: string | null = "AABCA1234F", name?: string) => {
  const s = section(old, name);
  const rate = rateFor(s, pan);
  const w = workOut(s, { base, rate, standardRate: rate, hasPan: Boolean(pan), priorBase: prior, priorTaxable });
  return { taxable: w.taxable.toFixed(2), amount: w.amount.toFixed(2), note: w.note };
};

describe("TDS and TCS rules", () => {
  it("finds the PAN on the ledger or inside the GSTIN, and who holds it", () => {
    expect(partyPan("ABCPK1234L", null)).toBe("ABCPK1234L");
    expect(partyPan(null, "29AAACB5678K1Z6")).toBe("AAACB5678K");
    expect(partyPan("bad", "not-a-gstin")).toBeNull();
    expect(panHolder("ABCPK1234L")).toBe("individual");
    expect(panHolder("ABCHK1234L")).toBe("individual");
    expect(panHolder("AABCA1234F")).toBe("other");
    expect(panHolder(null)).toBe("none");
    const contractors = section("194C");
    expect([rateFor(contractors, "ABCPK1234L"), rateFor(contractors, "AABCA1234F"), rateFor(contractors, null)]).toEqual(["1", "2", "20"]);
  });

  it("deducts contractor TDS on a bill over ₹30,000, or once the year passes ₹1 lakh, catching up earlier bills", () => {
    expect(work("194C", "25000")).toEqual({ taxable: "0.00", amount: "0.00", note: "BELOW_THRESHOLD" });
    expect(work("194C", "40000")).toEqual({ taxable: "40000.00", amount: "800.00", note: null });
    // Three bills of ₹25,000 and one of ₹30,000 were under both limits; the next one tips the year over ₹1 lakh.
    expect(work("194C", "25000", "105000", "0")).toEqual({ taxable: "130000.00", amount: "2600.00", note: null });
    expect(work("194C", "10000", "130000", "130000")).toEqual({ taxable: "10000.00", amount: "200.00", note: null });
    expect(work("194C", "10000", "0", "0", null).note).toBe("BELOW_THRESHOLD");
    expect(work("194C", "40000", "0", "0", null)).toEqual({ taxable: "40000.00", amount: "8000.00", note: "NO_PAN" });
  });

  it("taxes only the purchases above ₹50 lakh, and rounds to the rupee", () => {
    expect(work("194Q", "200000", "4900000")).toEqual({ taxable: "100000.00", amount: "100.00", note: null });
    expect(work("194Q", "200000", "1000000").amount).toBe("0.00");
    expect(work("194J", "60000", "0", "0", "AABCA1234F", "Professional")).toEqual({ taxable: "60000.00", amount: "6000.00", note: null });
    expect(work("206C(1)", "33333", "0", "0", "AABCA1234F", "Scrap")).toEqual({ taxable: "33333.00", amount: "667.00", note: null });
    expect(work("206C(1F)", "900000", "0", "0", "AABCA1234F", "Motor").amount).toBe("0.00");
    expect(work("206C(1F)", "1200000", "0", "0", "AABCA1234F", "Motor").amount).toBe("12000.00");
  });

  it("marks a lower certificate rate", () => {
    const s = section("194C");
    expect(workOut(s, { base: "50000", rate: "0.5", standardRate: "2", hasPan: true, priorBase: "0", priorTaxable: "0" }).note).toBe("LOWER");
  });

  it("knows when deposits are due and the interest for paying late", () => {
    expect(depositDueDate("TDS", "2026-11-15")).toBe("2026-12-07");
    expect(depositDueDate("TDS", "2026-12-05")).toBe("2027-01-07");
    expect(depositDueDate("TDS", "2027-03-10")).toBe("2027-04-30");
    expect(depositDueDate("TCS", "2027-03-10")).toBe("2027-04-07");
    expect(lateInterest("TDS", "10000", "2026-10-20", "2026-11-07").toFixed(2)).toBe("0.00");
    expect(lateInterest("TDS", "10000", "2026-10-20", "2026-11-08").toFixed(2)).toBe("300.00");
    expect(lateInterest("TDS", "10000", "2026-10-31", "2027-01-02").toFixed(2)).toBe("600.00");
    expect(lateInterest("TCS", "10000", "2026-10-20", "2026-11-08").toFixed(2)).toBe("200.00");
  });

  it("splits the tax year into quarters with their return dates", () => {
    expect(quarterOf("2026-04-01")).toBe("2026-Q1");
    expect(quarterOf("2026-12-21")).toBe("2026-Q3");
    expect(quarterOf("2027-02-01")).toBe("2026-Q4");
    expect(quarterRange("2026-Q3")).toMatchObject({ from: "2026-10-01", to: "2026-12-31", returnDue: { TDS: "2027-01-31", TCS: "2027-01-15" } });
    expect(quarterRange("2026-Q4")).toMatchObject({ from: "2027-01-01", to: "2027-03-31", returnDue: { TDS: "2027-05-31", TCS: "2027-05-15" } });
    expect(quarterRange("2026-Q1").label).toBe("Q1 Apr–Jun 2026-27");
  });
});
