import { describe, expect, it } from "vitest";
import { docKey, matchRows, parseGstr2b, portalDate, type BookDoc, type RowForMatch } from "@/lib/accounting/gstr2b-match";
import { eInvoiceJson, eInvoiceProblems, eWayBillFile, eWayBillJson, eWayBillProblems, goodsValue, splitAddress } from "@/lib/accounting/e-document-json";
import type { InvoiceDocument } from "@/lib/accounting/invoice-document";

const SUPPLIER = "29AAACB5678K1Z6";

const file = {
  chksum: "x",
  data: {
    gstin: "33AABCA1234F1ZG",
    rtnprd: "112026",
    gendt: "14-12-2026",
    version: "1.0",
    docdata: {
      b2b: [
        {
          ctin: SUPPLIER,
          trdnm: "Bengaluru Retail",
          supfildt: "11-12-2026",
          supprd: "112026",
          inv: [
            { inum: "BR/0042", typ: "R", dt: "05-11-2026", val: 11800, pos: "33", rev: "N", itcavl: "Y", rsn: "", txval: 10000, igst: 1800, cgst: 0, sgst: 0, cess: 0 },
            { inum: "BR-43", typ: "R", dt: "06-11-2026", val: 5900, pos: "33", rev: "N", itcavl: "Y", txval: 5000, igst: 900, cgst: 0, sgst: 0, cess: 0 },
            { inum: "BR-44", dt: "07-11-2026", val: 2360, pos: "33", rev: "Y", itcavl: "N", items: [{ txval: 2000, igst: 360 }] },
            { inum: "X-9", dt: "08-11-2026", val: 1180, pos: "33", rev: "N", itcavl: "Y", txval: 1000, igst: 180 },
          ],
        },
      ],
      cdnr: [{ ctin: SUPPLIER, trdnm: "Bengaluru Retail", nt: [{ ntnum: "CN-7", typ: "C", dt: "20-11-2026", val: 1180, txval: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0 }] }],
    },
  },
};

describe("GSTR-2B", () => {
  it("reads the portal's JSON however deeply it is wrapped", () => {
    const parsed = parseGstr2b(file);
    expect(parsed.gstin).toBe("33AABCA1234F1ZG");
    expect(parsed.period).toBe("2026-11");
    expect(parsed.generatedOn).toBe("2026-12-14");
    expect(parsed.rows).toHaveLength(5);
    expect(parsed.rows[0]).toMatchObject({ section: "B2B", number: "BR/0042", date: "2026-11-05", taxable: "10000.00", igst: "1800.00", itcAvailable: true, supplierPeriod: "112026" });
    // Totals from rate-wise items when the document has none of its own.
    expect(parsed.rows[2]).toMatchObject({ taxable: "2000.00", igst: "360.00", reverseCharge: true, itcAvailable: false });
    expect(parsed.rows[4]).toMatchObject({ section: "CDNR", noteType: "C", number: "CN-7" });
    expect(() => parseGstr2b({ hello: 1 })).toThrow(/GSTR-2B JSON/);
    expect(portalDate("31-03-2027")).toBe("2027-03-31");
  });

  it("matches bill numbers whatever the separators and leading zeros", () => {
    expect(docKey("BR/0042")).toBe(docKey("br-42"));
    expect(docKey("INV 2026/07")).toBe(docKey("inv-2026-7"));
    expect(docKey("A1")).not.toBe(docKey("A10"));
  });

  it("sorts each row into matched, differs, probable or missing", () => {
    const rows: RowForMatch[] = parseGstr2b(file).rows.map((r, i) => ({ ...r, id: `r${i}`, linkedTransactionId: null }));
    const bill = (id: string, number: string, date: string, taxable: string, tax: string, kind: BookDoc["kind"] = "PURCHASE"): BookDoc => ({ id, kind, supplierGstin: SUPPLIER, supplierName: "BR", number, date, taxable, tax });
    const books = [
      bill("b1", "BR-42", "2026-11-05", "10000.00", "1800.00"), // same bill, different separators
      bill("b2", "br/43", "2026-11-06", "5000.00", "800.00"), // tax differs by ₹100
      bill("b3", "OUR-REF-1", "2026-11-09", "1000.00", "180.00"), // number differs, same value a day later
      bill("d1", "DN-1", "2026-11-21", "1000.00", "180.00", "DEBIT_NOTE"),
    ];
    const results = matchRows(rows, books);
    expect(results.map((r) => [r.row.number, r.state, r.book?.id ?? null])).toEqual([
      ["BR/0042", "matched", "b1"],
      ["BR-43", "differs", "b2"],
      ["BR-44", "missing", null],
      ["X-9", "probable", "b3"],
      ["CN-7", "matched", "d1"],
    ]);
    expect(results[1].taxDiff).toBe("100.00");
    // A match made by hand wins.
    rows[2].linkedTransactionId = "b3";
    const linked = matchRows(rows, books);
    expect(linked[2].book?.id).toBe("b3");
    expect(linked[3].state).toBe("missing");
  });
});

const line = (o: Partial<InvoiceDocument["lines"][number]>) => ({
  lineNo: 1, description: "Laptop", hsn: "8471", qty: "2", unit: "NOS", rate: "30000.00", discountPct: "0", taxable: "60000.00", gstRate: "18",
  cgst: "0.00", sgst: "0.00", igst: "10800.00", total: "70800.00", accountId: null, ...o,
});
const doc = (o: Partial<InvoiceDocument> = {}) =>
  ({
    id: "t1", kind: "SALES", status: "POSTED", currency: "INR", number: "INV-0001", date: new Date("2026-12-05T00:00:00Z"), against: null, mode: "interstate",
    supplier: { name: "ABC Technologies Pvt Ltd", gstin: "33AABCA1234F1ZG", state: { code: "33", name: "Tamil Nadu" }, address: "12 Anna Salai\nTeynampet, Chennai 600018", phone: "+91 98400 12345", email: "accounts@abc.test" },
    buyer: { name: "Bengaluru Retail", gstin: SUPPLIER, address: "45 MG Road, Bengaluru - 560001", state: { code: "29", name: "Karnataka" } },
    placeOfSupply: { code: "29", name: "Karnataka" },
    lines: [line({}), line({ lineNo: 2, description: "Installation", hsn: "998713", qty: "1", rate: "5000.00", taxable: "5000.00", igst: "900.00", total: "5900.00" })],
    totals: { taxable: "65000.00", cgst: "0.00", sgst: "0.00", igst: "11700.00", total: "76700.00" },
    tcs: null, eDocument: null,
    ...o,
  }) as unknown as InvoiceDocument;

describe("E-invoice and e-way bill files", () => {
  it("splits an address into lines, place and PIN code", () => {
    expect(splitAddress("12 Anna Salai\nTeynampet, Chennai 600018")).toEqual({ addr1: "12 Anna Salai", addr2: "Teynampet", place: "Chennai", pin: "600018" });
    expect(splitAddress("45 MG Road, Bengaluru - 560001")).toEqual({ addr1: "45 MG Road", addr2: "", place: "Bengaluru", pin: "560001" });
    expect(splitAddress(null).pin).toBeNull();
  });

  it("builds the e-invoice in schema 1.1", () => {
    expect(eInvoiceProblems(doc())).toEqual([]);
    const j = eInvoiceJson(doc());
    expect(j.Version).toBe("1.1");
    expect(j.DocDtls).toEqual({ Typ: "INV", No: "INV-0001", Dt: "05/12/2026" });
    expect(j.SellerDtls).toMatchObject({ Gstin: "33AABCA1234F1ZG", Addr1: "12 Anna Salai", Loc: "Chennai", Pin: 600018, Stcd: "33", Ph: "9840012345" });
    expect(j.BuyerDtls).toMatchObject({ Gstin: SUPPLIER, Pos: "29", Loc: "Bengaluru", Pin: 560001, Stcd: "29" });
    expect(j.ItemList[0]).toMatchObject({ SlNo: "1", IsServc: "N", HsnCd: "8471", Qty: 2, UnitPrice: 30000, TotAmt: 60000, AssAmt: 60000, GstRt: 18, IgstAmt: 10800, TotItemVal: 70800 });
    expect(j.ItemList[1].IsServc).toBe("Y");
    expect(j.ValDtls).toMatchObject({ AssVal: 65000, IgstVal: 11700, TotInvVal: 76700 });
    expect("RndOffAmt" in j.ValDtls).toBe(false);
    const note = eInvoiceJson(doc({ kind: "CREDIT_NOTE", against: { id: "x", number: "INV-0001", date: new Date("2026-12-05T00:00:00Z") } }));
    expect(note.DocDtls.Typ).toBe("CRN");
    expect(note.RefDtls?.PrecDocDtls[0]).toEqual({ InvNo: "INV-0001", InvDt: "05/12/2026" });
  });

  it("lists what stops an invoice getting an IRN", () => {
    const problems = eInvoiceProblems(doc({ buyer: { name: "Walk-in", gstin: null, address: null, state: null }, lines: [line({ hsn: "84" })] }));
    expect(problems.join(" ")).toMatch(/only for B2B/);
    expect(problems.join(" ")).toMatch(/HSN/);
  });

  it("builds the e-way bill for the goods only", () => {
    expect(goodsValue(doc()).toFixed(2)).toBe("70800.00");
    expect(eWayBillProblems(doc(), null)).toEqual(["Enter the transport details."]);
    const t = { transMode: "1", distance: 350, vehicleNo: "tn01 ab 1234", vehicleType: "R", transporterId: null, transporterName: null, transDocNo: null, transDocDate: null };
    expect(eWayBillProblems(doc(), t)).toEqual([]);
    const bill = eWayBillJson(doc(), t);
    expect(bill).toMatchObject({ docNo: "INV-0001", docDate: "05/12/2026", fromPincode: 600018, fromStateCode: 33, toPincode: 560001, toStateCode: 29, totalValue: 60000, igstValue: 10800, totInvValue: 70800, transMode: 1, transDistance: "350", vehicleNo: "TN01AB1234", mainHsnCode: 8471 });
    expect(bill.itemList).toHaveLength(1);
    expect(bill.itemList[0]).toMatchObject({ hsnCode: 8471, igstRate: 18, cgstRate: 0 });
    expect(eWayBillFile([bill]).billLists).toHaveLength(1);
    expect(eWayBillProblems(doc(), { ...t, vehicleNo: null })).toContain("Enter the vehicle number or the transporter's ID.");
  });
});
