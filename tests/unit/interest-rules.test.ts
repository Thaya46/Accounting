import { describe, expect, it } from "vitest";
import { addDays, billInterest, partyInterest } from "@/lib/accounting/interest-rules";

const bill = (over: Partial<Parameters<typeof billInterest>[0]> = {}) => ({ refNo: "INV-1", billDate: "2025-12-02", dueDate: "2026-01-01", amount: "100000.00", paid: [], ...over });

describe("interest on overdue bills", () => {
  it("charges simple interest from the day after the due date", () => {
    // 2 Jan to 31 Jan: 30 days at 18% on 1,00,000.
    const r = billInterest(bill(), "2026-01-01", "2026-01-31", "18", 0);
    expect(r.interestFrom).toBe("2026-01-02");
    expect(r.days).toBe(30);
    expect(r.interest).toBe("1479.45");
  });

  it("charges on the reduced balance from the day of a part payment", () => {
    const r = billInterest(bill({ paid: [{ date: "2026-01-16", amount: "40000" }] }), "2026-01-01", "2026-01-31", "18", 0);
    expect(r.segments).toEqual([
      { from: "2026-01-02", to: "2026-01-15", days: 14, balance: "100000.00", interest: "690.41" },
      { from: "2026-01-16", to: "2026-01-31", days: 16, balance: "60000.00", interest: "473.42" },
    ]);
    expect(r.interest).toBe("1163.84");
  });

  it("waits for the grace days and stops once paid in full", () => {
    const r = billInterest(bill({ paid: [{ date: "2026-01-16", amount: "40000" }, { date: "2026-01-26", amount: "60000" }] }), "2026-01-01", "2026-01-31", "18", 15);
    // Grace ends 16 Jan: 17 Jan to 25 Jan on 60,000, nothing after the last payment.
    expect(r.segments).toEqual([{ from: "2026-01-17", to: "2026-01-25", days: 9, balance: "60000.00", interest: "266.30" }]);
  });

  it("charges nothing before the due date, for bills paid on time, or at a zero rate", () => {
    expect(billInterest(bill(), "2025-12-01", "2026-01-01", "18", 0).interest).toBe("0.00");
    expect(billInterest(bill({ paid: [{ date: "2025-12-30", amount: "100000" }] }), "2026-01-01", "2026-03-31", "18", 0).interest).toBe("0.00");
    expect(billInterest(bill(), "2026-01-01", "2026-01-31", "0", 0).interest).toBe("0.00");
  });

  it("uses the bill date when there is no due date, and only the period asked for", () => {
    const r = billInterest(bill({ dueDate: null }), "2026-01-01", "2026-01-10", "12", 0);
    expect(r.interestFrom).toBe("2026-01-01");
    expect(r.days).toBe(10);
    expect(r.interest).toBe("328.77");
  });

  it("totals a customer's bills and leaves out those without interest", () => {
    const r = partyInterest([bill(), bill({ refNo: "INV-2", dueDate: "2026-02-15" })], "2026-01-01", "2026-01-31", "18", 0);
    expect(r.bills.map((b) => b.refNo)).toEqual(["INV-1"]);
    expect(r.total).toBe("1479.45");
  });

  it("adds days across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });
});
