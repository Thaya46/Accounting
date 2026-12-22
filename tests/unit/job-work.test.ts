import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import { dueBack, itc04BackCsv, itc04Period, itc04SentCsv } from "@/lib/accounting/job-work";

describe("dueBack", () => {
  it("gives inputs a year and capital goods three", () => {
    expect(dueBack("2026-12-22", "INPUTS")).toBe("2027-12-21");
    expect(dueBack("2026-12-22", "CAPITAL")).toBe("2029-12-21");
  });
  it("handles 29 February", () => {
    expect(dueBack("2028-02-29", "INPUTS")).toBe("2029-02-28");
  });
});

describe("itc04Period", () => {
  it("knows the half-years and the year, with their due dates", () => {
    expect(itc04Period("2026-H1")).toMatchObject({ from: "2026-04-01", to: "2026-09-30", due: "2026-10-25" });
    expect(itc04Period("2026-H2")).toMatchObject({ from: "2026-10-01", to: "2027-03-31", due: "2027-04-25" });
    expect(itc04Period("2026")).toMatchObject({ from: "2026-04-01", to: "2027-03-31", due: "2027-04-25", label: "Financial year 2026-27" });
    expect(itc04Period("2026-Q1")).toBeNull();
    expect(itc04Period("")).toBeNull();
  });
});

describe("ITC-04 rows", () => {
  it("lays out table 4 in the offline tool's order, dates as dd-mm-yyyy", () => {
    const [head, row] = itc04SentCsv([{ journalId: "j", gstin: "", state: "29-Karnataka", challan: "JW/26-27/0001", date: "2026-12-22", goodsType: "INPUTS", description: "Steel rod", uqc: "KGS", qty: dec("100.5"), value: dec("45000"), igst: "18", cgst: "0", sgst: "0", cess: "0" }]);
    expect(head.slice(0, 4)).toEqual(["GSTIN of Job Worker (JW)", "State (in case of unregistered JW)", "Job Worker's Type", "Challan Number"]);
    expect(row).toEqual(["", "29-Karnataka", "Non SEZ", "JW/26-27/0001", "22-12-2026", "Inputs", "Steel rod", "KGS", "100.5", "45000.00", "18", "0", "0", "0"]);
  });
  it("puts losses and wastes on table 5A rows", () => {
    const [, row] = itc04BackCsv([{ journalId: "j", gstin: "33AAACS5557K1Z6", state: "", challan: "JW/26-27/0001", challanDate: "2026-12-22", workerChallan: "", workerChallanDate: "", nature: "Machining", description: "Shaft", uqc: "NOS", qty: dec(40), wasteUqc: "KGS", wasteQty: dec("2.5") }]);
    expect(row).toEqual(["33AAACS5557K1Z6", "", "JW/26-27/0001", "22-12-2026", "", "", "Machining", "Shaft", "NOS", "40", "KGS", "2.5"]);
  });
});
