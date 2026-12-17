import { describe, expect, it } from "vitest";
import {
  amountInWords,
  financialYearLabel,
  financialYearOf,
  formatDocumentNumber,
  GST_DOCUMENT_NUMBER_RE,
  gstModeFor,
  indianNumberWords,
  invoiceTotals,
  lineAmounts,
} from "@/lib/accounting/invoice-math";
import { b2bCsv, hsnCsv, validGstin, type B2bRow } from "@/lib/accounting/gst-india";

const s = (v: { toFixed(n: number): string }) => v.toFixed(2);

describe("invoice lines", () => {
  it("applies the discount before tax and splits CGST and SGST", () => {
    const l = lineAmounts({ qty: "3", price: "1000", discount: "10", gstRate: "18" }, "local");
    expect([s(l.gross), s(l.taxable), s(l.cgst), s(l.sgst), s(l.igst), s(l.total)]).toEqual(["3000.00", "2700.00", "243.00", "243.00", "0.00", "3186.00"]);
  });

  it("puts an odd paisa on SGST so the halves add up", () => {
    const l = lineAmounts({ qty: "1", price: "10.05", gstRate: "5" }, "local");
    expect([s(l.cgst), s(l.sgst)]).toEqual(["0.25", "0.25"]);
    const odd = lineAmounts({ qty: "1", price: "10.10", gstRate: "5" }, "local"); // tax 0.51
    expect([s(odd.cgst), s(odd.sgst)]).toEqual(["0.26", "0.25"]);
  });

  it("charges IGST across states and nothing when there is no GST", () => {
    expect(s(lineAmounts({ qty: "2", price: "500", gstRate: "12" }, "interstate").igst)).toBe("120.00");
    expect(s(lineAmounts({ qty: "2", price: "500", gstRate: "12" }, "none").total)).toBe("1000.00");
  });

  it("handles fractional quantities and treats half-typed values as zero", () => {
    expect(s(lineAmounts({ qty: "2.125", price: "80", gstRate: "5" }, "interstate").total)).toBe("178.50");
    expect(s(lineAmounts({ qty: "1", price: "", gstRate: "18" }, "local").total)).toBe("0.00");
  });

  it("totals several rates on one invoice", () => {
    const t = invoiceTotals(
      [
        { qty: "1", price: "1000", gstRate: "18" },
        { qty: "4", price: "250", discount: "5", gstRate: "5" },
        { qty: "1", price: "300", gstRate: "0" },
      ],
      "interstate",
    );
    expect([s(t.gross), s(t.discount), s(t.taxable), s(t.igst), s(t.total)]).toEqual(["2300.00", "50.00", "2250.00", "227.50", "2477.50"]);
  });

  it("picks CGST + SGST inside a state and IGST across states", () => {
    expect(gstModeFor("33", "33")).toBe("local");
    expect(gstModeFor("33", "29")).toBe("interstate");
    expect(gstModeFor(null, "29")).toBeNull();
  });
});

describe("amount in words", () => {
  it("uses lakh and crore", () => {
    expect(indianNumberWords(12345678)).toBe("One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight");
    expect(indianNumberWords(100000)).toBe("One Lakh");
    expect(indianNumberWords(0)).toBe("Zero");
  });
  it("adds paise and the currency", () => {
    expect(amountInWords("1180.50")).toBe("Rupees One Thousand One Hundred Eighty and Fifty Paise Only");
    expect(amountInWords("2477.50", "USD")).toBe("Dollars Two Thousand Four Hundred Seventy Seven and Fifty Cents Only");
    expect(amountInWords("100")).toBe("Rupees One Hundred Only");
  });
});

describe("invoice numbers", () => {
  it("numbers per financial year within the GST limit", () => {
    expect(financialYearOf("2026-03-31")).toBe(2025);
    expect(financialYearOf("2026-04-01")).toBe(2026);
    expect(financialYearOf("2026-03-31", 1)).toBe(2026);
    expect(financialYearLabel(2026)).toBe("26-27");
    expect(financialYearLabel(2099)).toBe("99-00");
    expect(financialYearLabel(2026, 1)).toBe("2026");
    const longest = formatDocumentNumber("ABCDE", 2026, 9999);
    expect(longest).toBe("ABCDE/26-27/9999");
    expect(GST_DOCUMENT_NUMBER_RE.test(longest)).toBe(true);
    expect(formatDocumentNumber("INV", 2026, 7)).toBe("INV/26-27/0007");
  });
});

describe("GSTR-1 files", () => {
  const id = (prefix: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => prefix + c).find(validGstin)!;
  const base: B2bRow = { supplier: id("33ABCDE1234F1Z"), recipient: id("29ABCDE1234F1Z"), name: "Buyer Ltd", number: "INV/26-27/0001", date: new Date("2026-09-01"), place: "29", rate: "18", taxable: "1000", gross: "2477.50", cgst: "0", sgst: "0", igst: "180", exempt: "300" };

  it("writes one B2B row per rate with the full invoice value on each", () => {
    const csv = b2bCsv([base, { ...base, rate: "5.00", taxable: "950", igst: "47.50" }]);
    const rows = csv.trim().split("\r\n");
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain('"2477.50","29-Karnataka","N","","Regular B2B","","18.00","1000.00"');
    expect(rows[2]).toContain('"2477.50","29-Karnataka","N","","Regular B2B","","5.00","950.00"');
  });

  it("refuses rows that don't add up to the invoice value", () => {
    expect(() => b2bCsv([base])).toThrow(/split/);
    expect(() => b2bCsv([base, { ...base, rate: "18.00", taxable: "950", igst: "47.50" }])).toThrow(/split/);
  });

  it("allows a few paise of per-line rounding but not a wrong rate", () => {
    const rounded = { ...base, exempt: "0", taxable: "1000.03", igst: "180.02", gross: "1180.05" };
    expect(() => b2bCsv([rounded])).not.toThrow();
    expect(() => b2bCsv([{ ...rounded, igst: "50", gross: "1050.03" }])).toThrow(/split/);
  });

  it("writes the HSN summary with units for goods and NA for services", () => {
    const csv = hsnCsv([
      { hsn: "8471", description: "Laptop", unit: "NOS", rate: "18.00", qty: "2.000", taxable: "100000", igst: "18000", cgst: "0", sgst: "0" },
      { hsn: "998314", description: "IT consulting", unit: "NOS", rate: "18.00", qty: "1.000", taxable: "5000", igst: "0", cgst: "450", sgst: "450" },
    ]);
    expect(csv).toContain('"8471","Laptop","NOS-NUMBERS","2.00","118000.00","18.00","100000.00","18000.00","0.00","0.00","0.00"');
    expect(csv).toContain('"998314","IT consulting","NA","0.00","5900.00","18.00","5000.00","0.00","450.00","450.00","0.00"');
    expect(() => hsnCsv([{ hsn: "", description: "x", unit: "NOS", rate: "18", qty: "1", taxable: "1", igst: "0", cgst: "0", sgst: "0" }])).toThrow(/HSN/);
  });
});
