import { describe, expect, it, vi } from "vitest";
import { dec } from "@/lib/money";

vi.mock("@/lib/db", () => ({ prisma: {} }));
const { shareTax } = await import("@/lib/import/tally/vouchers");
const { dueDate, openingBillsOf } = await import("@/lib/import/tally/masters");

const heads = (cgst: string, sgst: string, igst: string) => ({ cgst: dec(cgst), sgst: dec(sgst), igst: dec(igst) });
const item = (value: string, rate: string | null) => ({ value: dec(value), rate, extra: false });
const extra = (value: string) => ({ value: dec(value), rate: null, extra: true });

describe("sharing an invoice's GST among its lines", () => {
  it("uses the items' own rates when they give the tax in the books", () => {
    const r = shareTax([item("1000", "18"), item("500", "5")], heads("102.50", "102.50", "0"));
    expect(r.exact).toBe(true);
    expect(r.lines).toEqual([{ rate: "18", cgst: "90.00", sgst: "90.00", igst: "0.00" }, { rate: "5", cgst: "12.50", sgst: "12.50", igst: "0.00" }]);
  });

  it("tells freight that is taxed from freight that isn't", () => {
    expect(shareTax([item("1000", "18"), extra("100")], heads("0", "0", "180")).lines[1]).toMatchObject({ rate: "0", igst: "0.00" });
    expect(shareTax([item("1000", "18"), extra("100")], heads("0", "0", "198")).lines[1]).toMatchObject({ rate: "18", igst: "18.00" });
  });

  it("finds one rate when the items don't say", () => {
    expect(shareTax([item("1000", null), item("234.56", null)], heads("61.73", "61.73", "0"))).toMatchObject({ exact: false });
    expect(shareTax([item("1000", null), item("234.56", null)], heads("111.11", "111.11", "0"))).toMatchObject({ exact: true, lines: [{ rate: "18" }, { rate: "18" }] });
  });

  it("always adds up to the tax in the books, and says when the rates don't", () => {
    const r = shareTax([item("333.33", "18"), item("333.33", "18"), item("333.34", "18")], heads("77.77", "77.77", "0"));
    expect(r.exact).toBe(false);
    expect(r.lines.reduce((s, l) => s.plus(l.cgst), dec(0)).toFixed(2)).toBe("77.77");
  });

  it("leaves lines untaxed when there is no GST", () => {
    expect(shareTax([item("1000", "18")], heads("0", "0", "0"))).toEqual({ exact: true, lines: [{ rate: "0", cgst: "0.00", sgst: "0.00", igst: "0.00" }] });
  });
});

describe("opening bills from Tally", () => {
  it("works out due dates from days, months or a date", () => {
    expect(dueDate("30 Days", "2026-01-15")).toBe("2026-02-14");
    expect(dueDate("2 Months", "2026-01-01")).toBe("2026-03-02");
    expect(dueDate("20260301", "2026-01-15")).toBe("2026-03-01");
    expect(dueDate("", "2026-01-15", 10)).toBe("2026-01-25");
    expect(dueDate(undefined, "2026-01-15")).toBe("2026-01-15");
  });

  it("keeps what is owed, adds up a number used twice and leaves advances on account", () => {
    const bills = [{ ref: "A", date: "2026-01-01", credit: "", amount: "100.00" }, { ref: "A", date: "2026-01-05", credit: "", amount: "50.00" }, { ref: "ADV", date: "2026-02-01", credit: "", amount: "-30.00" }, { ref: "B", date: "2026-05-01", credit: "", amount: "10.00" }];
    expect(openingBillsOf(bills, true, "2026-04-01")).toEqual([{ ref: "A", date: "2026-01-01", due: "2026-01-01", amount: "150.00" }, { ref: "B", date: "2026-04-01", due: "2026-04-01", amount: "10.00" }]);
    expect(openingBillsOf(bills, false, "2026-04-01")).toEqual([{ ref: "ADV", date: "2026-02-01", due: "2026-02-01", amount: "30.00" }]);
  });
});
