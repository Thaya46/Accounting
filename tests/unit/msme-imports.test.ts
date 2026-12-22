import { describe, expect, it } from "vitest";
import { addMonths, halfOf, halfYear, msmeCovered, msmeDueDate, msmeInterest } from "@/lib/accounting/msme";
import { matchRows, parseGstr2b, type BookDoc } from "@/lib/accounting/gstr2b-match";
import { importIgst } from "@/lib/accounting/gst-setoff";
import { dec } from "@/lib/money";

describe("MSME due dates (MSMED s.15)", () => {
  it("uses the agreed days, at most 45, or 15 with no agreement", () => {
    expect(msmeDueDate("2026-09-01", 30)).toBe("2026-10-01");
    expect(msmeDueDate("2026-09-01", 60)).toBe("2026-10-16");
    expect(msmeDueDate("2026-09-01", null)).toBe("2026-09-16");
  });
  it("covers micro and small makers and service providers only", () => {
    expect(msmeCovered("MICRO", "MANUFACTURING")).toBe(true);
    expect(msmeCovered("SMALL", null)).toBe(true);
    expect(msmeCovered("MEDIUM", "SERVICES")).toBe(false);
    expect(msmeCovered("MICRO", "TRADING")).toBe(false);
  });
});

describe("MSME interest (s.16)", () => {
  it("compounds monthly at three times the bank rate, then simple for the days left", () => {
    // 1 month at 18.75%/12, then 14 days: 100000 × 1.015625 × (1 + 0.1875 × 14/365) − 100000
    expect(msmeInterest("100000", "2026-10-01", "2026-11-15", "6.25").toString()).toBe("2293");
    expect(msmeInterest("100000", "2026-10-01", "2026-10-01", "6.25").toString()).toBe("0");
    // Three whole months: 100000 × (1.015625^3 − 1)
    expect(msmeInterest("100000", "2026-01-31", "2026-04-30", "6.25").toString()).toBe("4761");
  });
  it("adds months without running past the month end", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
  });
  it("names half-years for Form 1", () => {
    expect(halfYear("2026-H1")).toMatchObject({ from: "2026-04-01", last: "2026-09-30", due: "2026-10-31" });
    expect(halfYear("2026-H2")).toMatchObject({ from: "2026-10-01", last: "2027-03-31", due: "2027-04-30" });
    expect(halfOf("2027-02-10")).toBe("2026-H2");
    expect(halfOf("2026-04-01")).toBe("2026-H1");
  });
});

describe("Imports", () => {
  it("charges IGST on the assessable value plus customs duty", () => {
    const r = importIgst({ assessable: dec(84000), basicDuty: dec(8400), welfareSurcharge: dec(840), otherDuty: dec(0), igstRate: dec(18) });
    expect(r.value.toString()).toBe("93240");
    expect(r.igst.toString()).toBe("16783");
  });
  it("reads IMPG and IMPGSEZ from GSTR-2B and matches bills of entry by number", () => {
    const parsed = parseGstr2b({
      data: {
        gstin: "33AABCA1234F1ZG", rtnprd: "122026",
        docdata: {
          impg: [{ portcode: "INMAA1", boenum: "7048198", boedt: "21-12-2026", txval: 93240, igst: 16783, cess: 0 }],
          impgsez: [{ ctin: "33AAACS1234A1Z5", trdnm: "SEZ Unit", boe: [{ portcode: "INMAA6", boenum: "1234567", boedt: "02-12-2026", txval: 1000, igst: 180 }] }],
        },
      },
    });
    expect(parsed.rows.map((r) => [r.section, r.supplierGstin, r.number, r.reason])).toEqual([
      ["IMPG", "", "7048198", "INMAA1"],
      ["IMPGSZ", "33AAACS1234A1Z5", "1234567", "INMAA6"],
    ]);
    const books: BookDoc[] = [
      { id: "boe", kind: "BILL_OF_ENTRY", supplierGstin: "", supplierName: "BOE", number: "7048198", date: "2026-12-21", taxable: "93240.00", tax: "16783.00" },
      // A supplier bill with the same number is not a bill of entry.
      { id: "bill", kind: "PURCHASE", supplierGstin: "33AAACS1234A1Z5", supplierName: "SEZ Unit", number: "1234567", date: "2026-12-02", taxable: "1000.00", tax: "180.00" },
    ];
    const m = matchRows(parsed.rows.map((r, i) => ({ ...r, id: String(i), linkedTransactionId: null })), books);
    expect(m.map((x) => [x.state, x.book?.id ?? null])).toEqual([
      ["matched", "boe"],
      ["missing", null],
    ]);
  });
});
