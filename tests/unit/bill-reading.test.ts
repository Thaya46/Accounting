/** What is read from a photo of a bill becomes form lines that come to the bill's own total. */
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ prisma: {} }));
import { billReadingJsonSchema, billReadingSchema, chargesGst, compareTotal, formLines, matchItem, matchSupplier, plainName, readDate, readNumber, readState, sameNumber, tidyReading, type BillReading } from "@/lib/accounting/bill-reading";
import { invoiceTotals } from "@/lib/accounting/invoice-math";
import { validGstin } from "@/lib/accounting/gst-india";
import { fileTypeOf } from "@/lib/accounting/bill-scans";

/** A GSTIN with the right check character. */
const gstin = (body: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => body + c).find(validGstin)!;
const TN = gstin("33AAACK1111A1Z"), KA = gstin("29AAACK1111A1Z"), OTHER = gstin("33AAACZ9999Z1Z");
type Line = BillReading["lines"][number];
const line = (v: Partial<Line>): Line => ({ description: "Paper", hsn: "", quantity: "", unit: "", rate: "", discountPercent: "", taxableValue: "", gstRate: "", lineTotal: "", batch: "", expiry: "", ...v });
const bill = (v: Partial<BillReading>): BillReading => ({
  kind: "BILL", supplierName: "Kumar Traders", supplierGstin: TN, supplierPan: "", supplierAddress: "", supplierState: "", supplierPhone: "", supplierEmail: "", buyerName: "", buyerGstin: "",
  billNumber: "K-1", billDate: "2026-12-01", dueDate: "", placeOfSupply: "", currency: "INR", reverseCharge: "NOT_SHOWN", lines: [], billDiscount: "", taxableTotal: "", cgst: "", sgst: "", igst: "", cess: "", roundOff: "", total: "", unclear: [], ...v,
});

describe("reading values", () => {
  it("takes numbers as bills print them", () => {
    expect(["₹ 1,18,000.50", "Rs. 500/-", "(12.50)", "18%", "-0.35", "INR 2,000", ".5"].map(readNumber)).toEqual(["118000.5", "500", "-12.5", "18", "-0.35", "2000", "0.5"]);
    expect(["", "abc", "12.3.4", "1 of 2"].map(readNumber)).toEqual(["", "", "", ""]);
  });
  it("takes real dates and states only", () => {
    expect([readDate("2026-12-01"), readDate("2026-02-30"), readDate("01/12/2026")]).toEqual(["2026-12-01", "", ""]);
    expect([readState("33"), readState("Tamil Nadu"), readState("33-Tamil Nadu"), readState("7"), readState("Atlantis")]).toEqual(["33", "33", "33", "07", ""]);
  });
  it("tidies a whole reading", () => {
    const t = tidyReading(bill({ supplierGstin: ` ${TN.toLowerCase()} `, supplierPan: "bad", total: "₹1,180.00", lines: [line({ hsn: "4802 56", quantity: "2 ", rate: "₹500" })], unclear: ["", " smudged  total "] }));
    expect(t).toMatchObject({ supplierGstin: TN, supplierPan: "", total: "1180", unclear: ["smudged total"] });
    expect(t.lines[0]).toMatchObject({ hsn: "480256", quantity: "2", rate: "500" });
  });
  it("asks the AI service for exactly the fields it checks", () => {
    const schema = billReadingJsonSchema as unknown as { required: string[]; properties: { lines: { items: { required: string[] } } } };
    expect([...schema.required].sort()).toEqual(Object.keys(billReadingSchema.shape).sort());
    expect([...schema.properties.lines.items.required].sort()).toEqual(Object.keys(billReadingSchema.shape.lines.element.shape).sort());
  });
  it("knows a file by its bytes, not its name", () => {
    const b = (...v: number[]) => new Uint8Array([...v, ...new Array(12).fill(0)]);
    const s = (t: string) => new TextEncoder().encode(t);
    expect([fileTypeOf(b(0xff, 0xd8, 0xff)), fileTypeOf(b(0x89, 0x50, 0x4e, 0x47)), fileTypeOf(s("RIFF1234WEBPVP8 ")), fileTypeOf(s("%PDF-1.7\n")), fileTypeOf(s("<html>")), fileTypeOf(s("GIF89a"))]).toEqual(["image/jpeg", "image/png", "image/webp", "application/pdf", null, null]);
  });
});

describe("finding the supplier and the items", () => {
  const ledgers = [
    { id: "a", name: "M/s. Kumar Traders", gstin: null, pan: null },
    { id: "b", name: "Kumar Traders Karnataka", gstin: KA, pan: null },
    { id: "c", name: "Zed Private Limited", gstin: OTHER, pan: null },
  ];
  it("goes by GSTIN, then PAN, then name", () => {
    expect(matchSupplier(bill({ supplierGstin: KA }), ledgers)).toMatchObject({ ledger: { id: "b" }, by: "GSTIN" });
    expect(matchSupplier(bill({}), ledgers)).toMatchObject({ ledger: { id: "b" }, by: "PAN" });
    expect(matchSupplier(bill({ supplierGstin: "" }), ledgers)).toMatchObject({ ledger: { id: "a" }, by: "NAME" });
    expect(matchSupplier(bill({ supplierName: "ZED PVT. LTD.", supplierGstin: "" }), ledgers)).toMatchObject({ ledger: { id: "c" }, by: "NAME" });
  });
  it("doesn't take another business with the same name", () => {
    expect(matchSupplier(bill({ supplierName: "Zed Pvt Ltd", supplierGstin: gstin("33AAACQ1234Q1Z") }), ledgers)).toBeNull();
    expect(matchSupplier(bill({ supplierName: "Kumar", supplierGstin: "" }), ledgers)).toBeNull();
    expect(plainName("A & B  Co., Ltd")).toBe("a and b co ltd");
  });
  it("takes a stock item only when it is certain", () => {
    const items = [{ id: "1", name: "A4 Paper", sku: "PAP-A4", barcode: "890100" }, { id: "2", name: "Lamp", sku: null, barcode: null }];
    expect(matchItem("a4  paper", items, {})?.id).toBe("1");
    expect(matchItem("PAP-A4", items, {})?.id).toBe("1");
    expect(matchItem("A4 paper 80gsm", items, {})).toBeNull();
    expect(matchItem("LED lamp 9W", items, { "led lamp 9w": "2" })?.id).toBe("2");
    expect(matchItem("LED lamp 9W", items, { "led lamp 9w": "gone" })).toBeNull();
  });
  it("sees the same bill number written differently", () => {
    expect([sameNumber("INV-0042", "inv/42"), sameNumber("0042", "42"), sameNumber("K-1", "K-2"), sameNumber("K-1", "K-10"), sameNumber("", "")]).toEqual([true, true, false, false, false]);
  });
});

describe("the lines", () => {
  const sums = (r: BillReading, gst: "local" | "interstate" | "none" = "local", stock = false) => {
    const { lines, notes } = formLines(r, () => stock);
    return { lines, notes, total: invoiceTotals(lines, gst).total.toFixed(2), ...compareTotal(r, lines, gst) };
  };
  it("keeps quantity, rate and discount when they come to the value", () => {
    const r = sums(bill({ lines: [line({ quantity: "10", rate: "120", discountPercent: "10", taxableValue: "1080", gstRate: "18" })], taxableTotal: "1080", cgst: "97.20", sgst: "97.20", roundOff: "-0.40", total: "1274" }));
    expect(r.lines[0]).toMatchObject({ qty: "10", price: "120", discount: "10", gstRate: "18" });
    expect(r).toMatchObject({ total: "1274.40", roundOff: "-0.40", difference: "", notes: [] });
  });
  it("works back from an amount that includes GST", () => {
    const r = sums(bill({ lines: [line({ quantity: "2", lineTotal: "236", gstRate: "18" })], cgst: "18", sgst: "18", total: "236" }));
    expect(r.lines[0]).toMatchObject({ qty: "2", price: "100" });
    expect(r).toMatchObject({ roundOff: "", difference: "" });
  });
  it("puts a rate with more decimals in as one lot, or as a small discount for stock", () => {
    const read = bill({ lines: [line({ quantity: "1000", rate: "1.234", taxableValue: "1234", gstRate: "5" })], taxableTotal: "1234", cgst: "30.85", sgst: "30.85", total: "1295.70" });
    expect(sums(read)).toMatchObject({ lines: [{ qty: "1", price: "1234.00", discount: "" }], difference: "", roundOff: "" });
    const stock = sums(read, "local", true);
    expect(stock.lines[0]).toMatchObject({ qty: "1000", price: "1.24", discount: "0.48" });
    expect(stock.difference).toBe("");
    expect(stock.notes[0]).toMatch(/more than two decimals/);
  });
  it("finds the GST rate from the bill's tax when the lines don't show it", () => {
    expect(formLines(bill({ lines: [line({ taxableValue: "500" }), line({ taxableValue: "500" })], taxableTotal: "1000", igst: "180", total: "1180" })).lines.map((l) => l.gstRate)).toEqual(["18", "18"]);
    expect(formLines(bill({ lines: [line({ taxableValue: "500" })], taxableTotal: "500", igst: "61", total: "561" })).lines[0].gstRate).toBe("");
  });
  it("charges nothing when the bill doesn't", () => {
    const r = bill({ supplierGstin: "", lines: [line({ quantity: "3", rate: "40", gstRate: "18" })], total: "120" });
    expect(chargesGst(r)).toBe(false);
    expect(sums(r, "none")).toMatchObject({ lines: [{ gstRate: "0" }], total: "120.00", difference: "" });
    expect(chargesGst(bill({ cgst: "0", sgst: "0", lines: [line({ gstRate: "18" })] }))).toBe(false);
  });
  it("compares only the value under reverse charge", () => {
    const r = sums(bill({ reverseCharge: "YES", lines: [line({ description: "Freight", taxableValue: "1000", gstRate: "5" })], total: "1000" }));
    expect(r).toMatchObject({ lines: [{ gstRate: "5" }], difference: "", roundOff: "" });
  });
  it("spreads a discount on the whole bill, once", () => {
    const lines = [line({ taxableValue: "600", gstRate: "18" }), line({ taxableValue: "300", gstRate: "18" }), line({ taxableValue: "100", gstRate: "18" })];
    const r = sums(bill({ lines, billDiscount: "100", taxableTotal: "900", cgst: "81", sgst: "81", total: "1062" }));
    expect(r.lines.map((l) => l.price)).toEqual(["540.00", "270.00", "90.00"]);
    expect(r).toMatchObject({ difference: "", roundOff: "" });
    // Already in the lines: left alone.
    expect(sums(bill({ lines, billDiscount: "100", taxableTotal: "1000", cgst: "90", sgst: "90", total: "1180" })).lines[0].price).toBe("600.00");
    // Printed as a line that takes money off.
    expect(sums(bill({ lines: [...lines, line({ description: "Less: scheme", taxableValue: "-100" })], taxableTotal: "900", cgst: "81", sgst: "81", total: "1062" }))).toMatchObject({ difference: "", total: "1062.00" });
  });
  it("leaves out free goods and says so", () => {
    const r = formLines(bill({ lines: [line({ taxableValue: "100", gstRate: "0" }), line({ description: "Pen", quantity: "1", rate: "0", taxableValue: "0" })], total: "100" }));
    expect(r.lines).toHaveLength(1);
    expect(r.notes[0]).toMatch(/Pen is free of charge/);
  });
  it("falls back to one line, and adds up a very long bill by rate", () => {
    expect(formLines(bill({ taxableTotal: "1000", cgst: "90", sgst: "90", total: "1180" })).lines).toMatchObject([{ qty: "1", price: "1000.00", gstRate: "18" }]);
    const many = Array.from({ length: 120 }, (_, i) => line({ taxableValue: "10", gstRate: i % 2 ? "5" : "18" }));
    const r = sums(bill({ lines: many, taxableTotal: "1200", cgst: "69", sgst: "69", total: "1338" }));
    expect(r.lines.map((l) => [l.gstRate, l.price])).toEqual([["18", "600.00"], ["5", "600.00"]]);
    expect(r.difference).toBe("");
  });
  it("shows a misread amount as a difference, not as a round-off", () => {
    const r = sums(bill({ lines: [line({ quantity: "1", rate: "100", gstRate: "18" })], cgst: "9", sgst: "9", total: "1118" }));
    expect(r).toMatchObject({ roundOff: "", difference: "1000.00" });
    expect(formLines(bill({ lines: [line({ description: "Smudge" })], taxableTotal: "", total: "" }))).toMatchObject({ lines: [], notes: [expect.stringMatching(/Couldn't read the amount of Smudge/)] });
  });
});
