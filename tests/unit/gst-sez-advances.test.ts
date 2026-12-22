import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import { b2bInvoiceType, validGstin } from "@/lib/accounting/gst-india";
import { buildGstr1, gstr1Json, sectionCsv, summary3b, type Gstr1Doc } from "@/lib/accounting/gstr1";
import { buildGstr9, fyMonths } from "@/lib/accounting/gstr9";
import { advanceSplit } from "@/lib/accounting/advances";
import { cmp08Due, compositionTax, quarterLabel, quarterOf, quarterRange } from "@/lib/accounting/composition";

const gstin = (first14: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => first14 + c).find(validGstin)!;
const ours = gstin("33AAAAA0000A1Z");
const sez = gstin("33SSSSS2222S1Z");
const day = new Date("2026-12-05T00:00:00Z");

let n = 0;
const doc = (over: Partial<Gstr1Doc>): Gstr1Doc => ({
  id: String(++n), kind: "SALES", status: "POSTED", number: `INV/26-27/${String(n).padStart(4, "0")}`, date: day, value: "1180.00",
  recipient: sez, name: "SEZ Unit Ltd", place: "33", reviewed: true, originalValue: null, originalPlace: null,
  rates: [{ rate: "18", taxable: "1000.00", cgst: "0", sgst: "0", igst: "180.00" }], exempt: "0", ...over,
});
const advance = (taxable: string, cgst: string) => ({ place: "33", rate: "18.00", taxable, cgst, sgst: cgst, igst: "0.00" });
const noItc = { igst: "0", cgst: "0", sgst: "0", documents: 0 };

describe("SEZ supplies and deemed exports", () => {
  const docs = () => [
    doc({ supplyType: "SEZWP" }), // same state, still IGST
    doc({ supplyType: "SEZWOP", value: "1000.00", rates: [{ rate: "18", taxable: "1000.00", cgst: "0", sgst: "0", igst: "0" }] }), // under a LUT: rate kept, no tax
    doc({ supplyType: "DEXP", rates: [{ rate: "18", taxable: "1000.00", cgst: "90.00", sgst: "90.00", igst: "0" }] }),
  ];

  it("names the invoice type the Offline Tool expects", () => {
    expect([null, "SEZWP", "SEZWOP", "DEXP"].map(b2bInvoiceType)).toEqual(["Regular B2B", "SEZ supplies with payment", "SEZ supplies without payment", "Deemed Exp"]);
    const csv = sectionCsv({ ...buildGstr1(docs(), ours), hsnB2b: [], hsnB2c: [] }, "b2b");
    expect(csv).toContain('"SEZ supplies with payment","","18.00","1000.00","0.00"');
    expect(csv).toContain('"SEZ supplies without payment","","18.00","1000.00","0.00"');
    expect(csv).toContain('"Deemed Exp"');
  });

  it("counts SEZ supplies as zero-rated in 3B and deemed exports as ordinary taxed sales", () => {
    const s = summary3b(docs(), noItc);
    expect(s.zeroRated).toEqual({ taxable: "2000.00", igst: "180.00" });
    expect(s.taxable).toBe("1000.00");
    expect(s.heads.map((h) => [h.head, h.output])).toEqual([["igst", "180.00"], ["cgst", "90.00"], ["sgst", "90.00"]]);
  });
});

describe("advances with GST (table 11)", () => {
  it("takes the GST out of the amount received", () => {
    const local = advanceSplit(dec("11800"), dec("18"), false);
    expect([local.taxable, local.cgst, local.sgst, local.igst].map(String)).toEqual(["10000", "900", "900", "0"]);
    const inter = advanceSplit(dec("5900"), dec("18"), true);
    expect([inter.taxable, inter.igst, inter.cgst].map(String)).toEqual(["5000", "900", "0"]);
  });

  it("adds advances received to 3B and takes off advances used", () => {
    const s = summary3b([], noItc, { at: [advance("10000.00", "900.00")], atadj: [advance("4000.00", "360.00")] });
    expect(s.taxable).toBe("6000.00");
    expect(s.heads.map((h) => h.output)).toEqual(["0.00", "540.00", "540.00"]);
  });

  it("lists advances in the at and atadj files", () => {
    const report = { ...buildGstr1([], ours), hsnB2b: [], hsnB2c: [], at: [advance("10000.00", "900.00")], atadj: [advance("4000.00", "360.00")] };
    expect(sectionCsv(report, "at")).toBe('Place Of Supply,Applicable % of Tax Rate,Rate,Gross Advance Received,Cess Amount\r\n"33-Tamil Nadu","","18.00","10000.00","0.00"\r\n');
    expect(sectionCsv(report, "atadj")).toContain("Gross Advance Adjusted");
  });
});

describe("GSTR-1 portal JSON", () => {
  it("follows the portal's layout and leaves out empty tables", () => {
    const docs = [
      doc({ supplyType: "SEZWP", number: "INV/1" }),
      doc({ recipient: null, name: "", number: "INV/2", rates: [{ rate: "18", taxable: "1000.00", cgst: "90.00", sgst: "90.00", igst: "0" }] }),
    ];
    const report = { ...buildGstr1(docs, ours), hsnB2b: [], hsnB2c: [], at: [advance("10000.00", "900.00")], atadj: [] };
    const j = gstr1Json(report, ours, "2026-12") as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(j.gstin).toBe(ours);
    expect(j.fp).toBe("122026");
    expect(Object.keys(j)).toEqual(["gstin", "fp", "version", "hash", "b2b", "b2cs", "at", "doc_issue"]);
    expect(j.b2b).toEqual([{ ctin: sez, inv: [{ inum: "INV/1", idt: "05-12-2026", val: 1180, pos: "33", rchrg: "N", inv_typ: "SEWP", itms: [{ num: 1, itm_det: { rt: 18, txval: 1000, iamt: 180, csamt: 0 } }] }] }]);
    expect(j.b2cs).toEqual([{ sply_ty: "INTRA", typ: "OE", pos: "33", rt: 18, txval: 1000, camt: 90, samt: 90, csamt: 0 }]);
    expect(j.at).toEqual([{ pos: "33", sply_ty: "INTRA", itms: [{ rt: 18, ad_amt: 10000, iamt: 0, camt: 900, samt: 900, csamt: 0 }] }]);
    expect(j.doc_issue.doc_det[0]).toMatchObject({ doc_num: 1, docs: [{ num: 1, totnum: 2, cancel: 0, net_issue: 2 }] });
  });

  it("is refused while any table has a problem", () => {
    const report = { ...buildGstr1([doc({ supplyType: "SEZWP" })], ours), hsnB2b: [{ hsn: "", description: "No code", unit: "NOS", rate: "18", qty: "1", taxable: "1000", igst: "180", cgst: "0", sgst: "0" }], hsnB2c: [] };
    expect(() => gstr1Json(report, ours, "2026-12")).toThrow(/HSN/);
  });
});

describe("GSTR-9", () => {
  it("covers April to March", () => {
    expect(fyMonths(2026)[0]).toBe("2026-04");
    expect(fyMonths(2026)[11]).toBe("2027-03");
  });

  it("sorts the year's supplies into tables 4 and 5", () => {
    const g = buildGstr1([
      doc({ supplyType: "SEZWP" }),
      doc({ supplyType: "SEZWOP", rates: [{ rate: "18", taxable: "2000.00", cgst: "0", sgst: "0", igst: "0" }] }),
      doc({ supplyType: "DEXP", rates: [{ rate: "18", taxable: "3000.00", cgst: "270.00", sgst: "270.00", igst: "0" }] }),
      doc({ rates: [{ rate: "18", taxable: "4000.00", cgst: "360.00", sgst: "360.00", igst: "0" }] }),
      doc({ recipient: null, name: "", rates: [{ rate: "18", taxable: "500.00", cgst: "45.00", sgst: "45.00", igst: "0" }] }),
      doc({ kind: "CREDIT_NOTE", number: "CN/1", rates: [{ rate: "18", taxable: "400.00", cgst: "36.00", sgst: "36.00", igst: "0" }] }),
    ], ours);
    const zero = { taxable: dec(0), igst: dec(0), cgst: dec(0), sgst: dec(0) };
    const y = buildGstr9([{ gstr1: g, at: [advance("1000.00", "90.00")], atadj: [] }], { regular: zero, rcmUnregistered: zero, rcmRegistered: zero });
    const row = (r: string) => [...y.table4, ...y.table5].find((x) => x.row === r)!;
    expect(row("4A").taxable).toBe("500.00");
    expect(row("4B").taxable).toBe("4000.00");
    expect(row("4D")).toMatchObject({ taxable: "1000.00", igst: "180.00" });
    expect(row("4E")).toMatchObject({ taxable: "3000.00", cgst: "270.00" });
    expect(row("4F").taxable).toBe("1000.00");
    expect(row("4I").taxable).toBe("400.00");
    expect(row("4N").taxable).toBe("9100.00");
    expect(row("5B").taxable).toBe("2000.00");
    expect(row("5N").taxable).toBe("11100.00");
    expect(y.table9.map((t) => t.payable)).toEqual(["180.00", "729.00", "729.00"]);
    expect(y.optional).toBe(true);
  });
});

describe("composition quarters", () => {
  it("works out financial-year quarters and the CMP-08 due date", () => {
    expect(quarterOf("2026-12-22")).toBe("2026-Q3");
    expect(quarterOf("2027-02-01")).toBe("2026-Q4");
    expect(quarterRange("2026-Q4").start.toISOString().slice(0, 10)).toBe("2027-01-01");
    expect(quarterLabel("2026-Q2")).toBe("Jul 2026 to Sept 2026");
    expect(cmp08Due("2026-Q3").toISOString().slice(0, 10)).toBe("2027-01-18");
  });

  it("splits composition tax in half", () => {
    const t = compositionTax(dec("901"), dec("1"));
    expect([t.tax, t.cgst, t.sgst].map(String)).toEqual(["9.01", "4.51", "4.5"]);
  });
});
