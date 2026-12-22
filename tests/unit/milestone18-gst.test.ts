import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { eInvoiceJson, eInvoiceProblems } from "@/lib/accounting/e-document-json";
import type { InvoiceDocument } from "@/lib/accounting/invoice-document";
import { buildGstr9c, gstr9cCsv, readGstr9cEntries } from "@/lib/accounting/gstr9c";
import { rule42, subHeads, headsOf, lateInterest } from "@/lib/accounting/gst-setoff";
import { dec } from "@/lib/money";

const exportDoc = (o: Partial<InvoiceDocument> = {}) =>
  ({
    id: "t1", kind: "SALES", status: "POSTED", currency: "INR", number: "EXP-0001", date: new Date("2026-12-05T00:00:00Z"), against: null, mode: "interstate",
    supplier: { name: "ABC Technologies Pvt Ltd", gstin: "33AABCA1234F1ZG", state: { code: "33", name: "Tamil Nadu" }, address: "12 Anna Salai\nTeynampet, Chennai 600018", phone: null, email: null },
    buyer: { name: "Acme Inc", gstin: null, address: "500 Market Street, San Francisco 94105", state: null },
    placeOfSupply: { code: "96", name: "Other countries" },
    lines: [{ lineNo: 1, description: "Software services", hsn: "998314", qty: "1", unit: "OTH", rate: "100000.00", discountPct: "0", taxable: "100000.00", gstRate: "18", cgst: "0.00", sgst: "0.00", igst: "0.00", total: "100000.00", accountId: null }],
    totals: { taxable: "100000.00", cgst: "0.00", sgst: "0.00", igst: "0.00", total: "100000.00" },
    tcs: null, eDocument: null, supplyType: null,
    exportSupply: { withTax: false, shippingBill: null, shippingDate: null, port: null, country: "US" },
    foreign: { currency: "USD", rate: "84", total: "1190.48", taxable: "1190.48", words: "" },
    ...o,
  }) as unknown as InvoiceDocument;

describe("export e-invoice", () => {
  it("is made for an export with the country entered", () => {
    expect(eInvoiceProblems(exportDoc())).toEqual([]);
    const j = eInvoiceJson(exportDoc()) as Record<string, any>;
    expect(j.TranDtls).toEqual({ TaxSch: "GST", SupTyp: "EXPWOP", RegRev: "N" });
    expect(j.BuyerDtls).toMatchObject({ Gstin: "URP", Pos: "96", Stcd: "96", Pin: 999999 });
    expect(j.ExpDtls).toEqual({ ForCur: "USD", CntCode: "US" });
    expect(j.ValDtls.TotInvValFc).toBe(1190.48);
  });

  it("carries the shipping bill and IGST paid", () => {
    const j = eInvoiceJson(exportDoc({ exportSupply: { withTax: true, shippingBill: "1234567", shippingDate: new Date("2026-12-08T00:00:00Z"), port: "INMAA1", country: "AE" }, foreign: null } as never)) as Record<string, any>;
    expect(j.TranDtls.SupTyp).toBe("EXPWP");
    expect(j.ExpDtls).toEqual({ ShipBNo: "1234567", ShipBDt: "08/12/2026", Port: "INMAA1", CntCode: "AE" });
  });

  it("asks for the country", () => {
    expect(eInvoiceProblems(exportDoc({ exportSupply: { withTax: false, shippingBill: null, shippingDate: null, port: null, country: null } } as never))).toEqual([expect.stringMatching(/country/)]);
  });
});

describe("GSTR-9C", () => {
  const r9 = {
    turnover: "1000000.00",
    rates: [{ rate: "18.00", taxable: "800000.00", igst: "0.00", cgst: "72000.00", sgst: "72000.00" }],
    reverseCharge: { taxable: "0.00", igst: "0.00", cgst: "0.00", sgst: "0.00" },
    untaxed: { exempt: "200000.00", zeroRated: "0.00" },
    netCredit: { taxable: "0.00", igst: "0.00", cgst: "30000.00", sgst: "30000.00" },
    table9: [{ head: "igst" as const, payable: "0.00" }, { head: "cgst" as const, payable: "72000.00" }, { head: "sgst" as const, payable: "72000.00" }],
  };

  it("reconciles when the books and the returns agree", () => {
    const c = buildGstr9c(r9, null, {});
    expect(c.reconciled).toBe(true);
    expect(c.t5.find((r) => r.row === "5R")!.value).toBe("0.00");
    expect(c.t7.find((r) => r.row === "7E")!.value).toBe("800000.00");
    expect(c.t12.find((r) => r.row === "12F")!.value).toBe("0.00");
  });

  it("applies the adjustments with their signs and shows what is left", () => {
    const c = buildGstr9c(r9, { returns: 12, months: 12, output: { igst: "0.00", cgst: "70000.00", sgst: "70000.00" }, credit: { igst: "0.00", cgst: "31000.00", sgst: "31000.00" } }, { "5A": "1100000", "5H": "150000", "5B": "50000", "12C": "2000" });
    // 1,100,000 + 50,000 (5B) − 150,000 (5H) = 1,000,000: turnover reconciles.
    expect(c.t5.find((r) => r.row === "5P")!.value).toBe("1000000.00");
    expect(c.t5.find((r) => r.row === "5R")!.value).toBe("0.00");
    // Declared 2,000 less CGST and SGST than the books: to pay with DRC-03.
    expect(c.t9.find((r) => r.row === "9R")).toMatchObject({ cgst: "-2000.00", sgst: "-2000.00" });
    expect(c.toPay).toEqual({ cgst: "2000.00", sgst: "2000.00" });
    // Credit: books 60,000 − 2,000 carried forward = 58,000; claimed 62,000.
    expect(c.t12.find((r) => r.row === "12F")!.value).toBe("4000.00");
    expect(c.reconciled).toBe(false);
    expect(gstr9cCsv(c, "33AABCA1234F1ZG", "2025-26")).toContain('"9","9R","Unreconciled tax (Q − P)","","0.00","-2000.00","-2000.00"');
  });

  it("takes the declared tax from the books until the whole year is filed in BIZACC", () => {
    const c = buildGstr9c(r9, { returns: 1, months: 1, output: { igst: "0.00", cgst: "6000.00", sgst: "6000.00" }, credit: { igst: "0.00", cgst: "2500.00", sgst: "2500.00" } }, {});
    expect(c.t9.find((r) => r.row === "9Q")).toMatchObject({ cgst: "72000.00", source: expect.stringMatching(/1 of 12 months/) });
    expect(c.reconciled).toBe(true);
  });

  it("checks what is entered", () => {
    expect(readGstr9cEntries((k) => ({ "5B": "1,500.50", r6: "Unbilled revenue" })[k] ?? "")).toEqual({ "5B": "1500.50", r6: "Unbilled revenue" });
    expect(() => readGstr9cEntries((k) => (k === "5C" ? "abc" : ""))).toThrow(/5C/);
  });
});

describe("rule 42 year-end", () => {
  it("takes back the shortfall with interest from 1 April, or gives back an excess", () => {
    const common = headsOf({ igst: "0", cgst: "10000", sgst: "10000", cess: "0" });
    const year = rule42(common, dec(250000), dec(1000000));
    const reversed = headsOf({ igst: "0", cgst: "2000", sgst: "2000", cess: "0" });
    const diff = subHeads(year.reverse, reversed);
    expect(diff.cgst.toFixed(2)).toBe("500.00");
    // 500 at 18% from 1 April to 20 May 2026: 50 days.
    expect(lateInterest(diff.cgst, "2026-03-31", "2026-05-20").toString()).toBe("12");
    expect(subHeads(rule42(common, dec(100000), dec(1000000)).reverse, reversed).cgst.toFixed(2)).toBe("-1000.00");
  });
});
