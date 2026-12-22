import { describe, expect, it } from "vitest";
import { validGstin } from "@/lib/accounting/gst-india";
import { buildGstr1, documentSeries, sectionCsv, sectionTotals, summary3b, type Gstr1Doc } from "@/lib/accounting/gstr1";

const gstin = (first14: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => first14 + c).find(validGstin)!;
const ours = gstin("33AAAAA0000A1Z");
const customer = gstin("29BBBBB1111B1Z");
const day = new Date("2026-12-05T00:00:00Z");

let n = 0;
const doc = (over: Partial<Gstr1Doc>): Gstr1Doc => ({
  id: String(++n), kind: "SALES", status: "POSTED", number: `INV/26-27/${String(n).padStart(4, "0")}`, date: day, value: "1180.00",
  recipient: null, name: "", place: "33", reviewed: false, originalValue: null, originalPlace: null,
  rates: [{ rate: "18", taxable: "1000.00", cgst: "90.00", sgst: "90.00", igst: "0.00" }], exempt: "0", ...over,
});
const igst = (taxable: string, rate = "18") => ({ rate, taxable, cgst: "0", sgst: "0", igst: (Number(taxable) * Number(rate) / 100).toFixed(2) });

describe("GSTR-1 tables", () => {
  it("sorts sales by buyer and size: B2B, B2C large over ₹1 lakh inter-state, B2C others", () => {
    const docs = [
      doc({ recipient: customer, name: "Customer Ltd", place: "29", reviewed: true, value: "1180.00", rates: [igst("1000.00")] }),
      doc({ recipient: customer, place: "29", reviewed: false, rates: [igst("500.00")] }), // not reviewed yet
      doc({ place: "29", value: "118000.00", rates: [igst("100000.00")] }), // inter-state, over 1 lakh
      doc({ place: "29", value: "100000.00", rates: [igst("84745.76")] }), // exactly 1 lakh: B2C others
      doc({ place: "33", value: "236000.00", rates: [{ rate: "18", taxable: "200000.00", cgst: "18000.00", sgst: "18000.00", igst: "0" }] }), // intra-state, any size
      doc({ status: "REVERSED", place: "29", value: "500000.00", rates: [igst("423728.81")] }), // cancelled
    ];
    const r = buildGstr1(docs, ours);
    expect(r.b2b.map((x) => x.number)).toEqual([docs[0].number]);
    expect(r.unreviewed.map((x) => x.number)).toEqual([docs[1].number]);
    expect(r.b2cl.map((x) => [x.number, x.place, x.taxable])).toEqual([[docs[2].number, "29", "100000.00"]]);
    expect(r.b2cs).toEqual([
      { place: "29", rate: "18.00", taxable: "84745.76", cgst: "0.00", sgst: "0.00", igst: "15254.24" },
      { place: "33", rate: "18.00", taxable: "200000.00", cgst: "18000.00", sgst: "18000.00", igst: "0.00" },
    ]);
    expect(r.docs).toEqual([{ nature: "Invoices for outward supply", from: docs[0].number, to: docs[5].number, total: 6, cancelled: 1 }]);
  });

  it("puts credit notes in CDNR, CDNUR (against B2C large) or nets them off B2C others", () => {
    const sale = doc({ place: "33", rates: [{ rate: "18", taxable: "5000.00", cgst: "450.00", sgst: "450.00", igst: "0" }] });
    const docs = [
      sale,
      doc({ kind: "CREDIT_NOTE", number: "CN/26-27/0001", recipient: customer, name: "Customer Ltd", place: "29", value: "590.00", rates: [igst("500.00")] }),
      doc({ kind: "CREDIT_NOTE", number: "CN/26-27/0002", place: "29", value: "11800.00", originalValue: "236000.00", originalPlace: "29", rates: [igst("10000.00")] }),
      doc({ kind: "CREDIT_NOTE", number: "CN/26-27/0003", place: "33", value: "1180.00", originalValue: "5900.00", originalPlace: "33", rates: [{ rate: "18", taxable: "1000.00", cgst: "90.00", sgst: "90.00", igst: "0" }] }),
    ];
    const r = buildGstr1(docs, ours);
    expect(r.cdnr.map((x) => [x.number, x.place, x.taxable])).toEqual([["CN/26-27/0001", "29", "500.00"]]);
    expect(r.cdnur.map((x) => [x.number, x.taxable])).toEqual([["CN/26-27/0002", "10000.00"]]);
    expect(r.b2cs).toEqual([{ place: "33", rate: "18.00", taxable: "4000.00", cgst: "360.00", sgst: "360.00", igst: "0.00" }]);
    const report = { ...r, hsnB2b: [], hsnB2c: [] };
    expect(sectionCsv(report, "cdnur")).toContain('"B2CL","CN/26-27/0002","05-Dec-2026","C","29-Karnataka","11800.00","","18.00","10000.00","0.00"');
    expect(sectionCsv(report, "b2cs")).toContain('"OE","33-Tamil Nadu","","18.00","4000.00","0.00",""');
    expect(sectionTotals(report, "cdnr")).toEqual({ count: 1, taxable: "500.00", tax: "90.00" });
  });

  it("refuses a B2C file where credit notes outweigh the month's sales", () => {
    const r = buildGstr1([doc({ kind: "CREDIT_NOTE", number: "CN/1", place: "33", originalValue: "1180", originalPlace: "33" })], ours);
    expect(() => sectionCsv({ ...r, hsnB2b: [], hsnB2c: [] }, "b2cs")).toThrow(/more than this month's sales/);
  });

  it("splits zero-rated sales into the four nil-rated rows", () => {
    const r = buildGstr1(
      [
        doc({ recipient: customer, place: "29", reviewed: true, rates: [], exempt: "300.00" }),
        doc({ place: "33", rates: [], exempt: "200.00" }),
        doc({ kind: "CREDIT_NOTE", number: "CN/1", place: "33", rates: [], exempt: "50.00" }),
      ],
      ours,
    );
    expect(r.nil.map((x) => x.amount)).toEqual(["300.00", "0.00", "0.00", "150.00"]);
    expect(sectionCsv({ ...r, hsnB2b: [], hsnB2c: [] }, "exemp").split("\r\n")[1]).toBe('"Inter-State supplies to registered persons","300.00","0.00","0.00"');
  });

  it("reports each document series with its first and last number", () => {
    const rows = documentSeries([
      { kind: "SALES", number: "INV/26-27/0010", status: "POSTED" },
      { kind: "SALES", number: "INV/26-27/0002", status: "REVERSED" },
      { kind: "SALES", number: "MAN-7", status: "POSTED" },
      { kind: "CREDIT_NOTE", number: "CN/26-27/0001", status: "POSTED" },
    ]);
    expect(rows).toEqual([
      { nature: "Credit Note", from: "CN/26-27/0001", to: "CN/26-27/0001", total: 1, cancelled: 0 },
      { nature: "Invoices for outward supply", from: "INV/26-27/0002", to: "INV/26-27/0010", total: 2, cancelled: 1 },
      { nature: "Invoices for outward supply", from: "MAN-7", to: "MAN-7", total: 1, cancelled: 0 },
    ]);
  });
});

describe("GSTR-3B summary", () => {
  it("nets credit notes off output tax and compares it with input tax credit", () => {
    const docs = [
      doc({ place: "29", rates: [igst("10000.00")] }),
      doc({ kind: "CREDIT_NOTE", place: "29", rates: [igst("1000.00")], exempt: "0" }),
      doc({ status: "REVERSED", rates: [igst("99999.00")] }),
    ];
    const s = summary3b(docs, { igst: "2000.00", cgst: "100.00", sgst: "100.00", documents: 3 });
    expect(s).toMatchObject({
      taxable: "9000.00",
      nil: "0.00",
      zeroRated: { taxable: "0.00", igst: "0.00" },
      heads: [
        { head: "igst", output: "1620.00", rcm: "0.00", credit: "2000.00", net: "-380.00" },
        { head: "cgst", output: "0.00", rcm: "0.00", credit: "100.00", net: "-100.00" },
        { head: "sgst", output: "0.00", rcm: "0.00", credit: "100.00", net: "-100.00" },
      ],
      purchaseDocuments: 3,
      reverseCharge: { taxable: "0.00", cash: "0.00", documents: 0 },
    });
  });

  it("adds reverse charge to both the tax owed and the credit, and says what must be paid in cash", () => {
    const docs = [doc({ place: "29", rates: [igst("10000.00")] })];
    const s = summary3b(docs, { igst: "500.00", cgst: "0.00", sgst: "0.00", documents: 1, rcm: { taxable: "2000.00", igst: "0.00", cgst: "180.00", sgst: "180.00", documents: 1 } });
    expect(s.heads).toEqual([
      { head: "igst", output: "1800.00", rcm: "0.00", credit: "500.00", net: "1300.00" },
      { head: "cgst", output: "0.00", rcm: "180.00", credit: "180.00", net: "0.00" },
      { head: "sgst", output: "0.00", rcm: "180.00", credit: "180.00", net: "0.00" },
    ]);
    expect(s.reverseCharge).toEqual({ taxable: "2000.00", cash: "360.00", documents: 1 });
  });

  it("reports exports as zero-rated, keeping the IGST paid on them as output tax", () => {
    const docs = [
      doc({ place: "29", rates: [igst("10000.00")] }),
      doc({ place: "96", value: "50000.00", rates: [], exempt: "50000.00" }), // under a LUT
      doc({ place: "96", value: "23600.00", rates: [igst("20000.00")] }), // IGST paid
      doc({ kind: "CREDIT_NOTE", place: "96", value: "5000.00", rates: [], exempt: "5000.00" }),
    ];
    const s = summary3b(docs, { igst: "0.00", cgst: "0.00", sgst: "0.00", documents: 0 });
    expect(s.taxable).toBe("10000.00");
    expect(s.nil).toBe("0.00");
    expect(s.zeroRated).toEqual({ taxable: "65000.00", igst: "3600.00" });
    expect(s.heads[0]).toEqual({ head: "igst", output: "5400.00", rcm: "0.00", credit: "0.00", net: "5400.00" });
  });
});

describe("GSTR-1 exports (6A)", () => {
  it("lists export invoices as WPAY or WOPAY with their shipping bill, and notes on them as EXPWP/EXPWOP", () => {
    const sb = new Date("2026-12-07T00:00:00Z");
    const docs = [
      doc({ number: "EXP/1", place: "96", value: "50000.00", rates: [], exempt: "50000.00", port: "INMAA1", shippingBill: "1234567", shippingDate: sb }),
      doc({ number: "EXP/2", place: "96", value: "23600.00", rates: [igst("20000.00")] }),
      doc({ kind: "CREDIT_NOTE", number: "CN/1", place: "96", value: "5000.00", rates: [], exempt: "5000.00" }),
    ];
    const r = buildGstr1(docs, ours);
    expect(r.exp.map((x) => [x.type, x.number, x.rate, x.taxable, x.igst])).toEqual([["WOPAY", "EXP/1", "0.00", "50000.00", "0.00"], ["WPAY", "EXP/2", "18.00", "20000.00", "3600.00"]]);
    expect(r.cdnur.map((x) => [x.urType, x.number, x.place])).toEqual([["EXPWOP", "CN/1", ""]]);
    expect(r.b2cs).toEqual([]);
    expect(r.nil.every((x) => x.amount === "0.00")).toBe(true);
    const report = { ...r, hsnB2b: [], hsnB2c: [] };
    expect(sectionTotals(report, "exp")).toEqual({ count: 2, taxable: "70000.00", tax: "3600.00" });
    expect(sectionCsv(report, "exp").split("\r\n")[1]).toBe('"WOPAY","EXP/1","05-Dec-2026","50000.00","INMAA1","1234567","07-Dec-2026","0.00","50000.00","0.00"');
  });
});
