import { describe, expect, it } from "vitest";
import { buildGstr1, b2baCsv, b2csaCsv, expaCsv, gstr1Json, type Gstr1Doc } from "@/lib/accounting/gstr1";
import { amendments, lastAmendingMonth, snapshotOf, type Gstr1Snapshot } from "@/lib/accounting/gstr1-amend";

const SUPPLIER = "33AABCA1234F1ZG";
const OUT = { taxable: "0", nil: "0", zeroRated: { taxable: "0", igst: "0" }, output: { igst: "0", cgst: "0", sgst: "0" } };
const doc = (over: Partial<Gstr1Doc> & { number: string; taxable: string; inter?: boolean }): Gstr1Doc => {
  const { taxable, inter = false, ...rest } = over;
  const tax = (Number(taxable) * 0.18).toFixed(2);
  return {
    id: over.number, kind: "SALES", status: "POSTED", date: new Date("2026-10-10T00:00:00Z"), value: (Number(taxable) * 1.18).toFixed(2),
    recipient: null, name: "", place: "33", reviewed: false, originalValue: null, originalPlace: null, exempt: "0",
    rates: [{ rate: "18", taxable, igst: inter ? tax : "0", cgst: inter ? "0" : (Number(tax) / 2).toFixed(2), sgst: inter ? "0" : (Number(tax) / 2).toFixed(2) }],
    ...rest,
  };
};
const october = () => [
  doc({ number: "INV1", taxable: "1000", inter: true, recipient: "29AAACB5678K1Z6", name: "Buyer B", place: "29", reviewed: true }),
  doc({ number: "INV2", taxable: "500" }),
  { ...doc({ number: "EXP1", taxable: "2000", place: "96" }), exempt: "2000", rates: [] },
];
const file = (month: string, docs: Gstr1Doc[], earlier: Gstr1Snapshot[] = [], current = new Map<string, Gstr1Doc[]>()) => {
  const { amend, late } = amendments(month, SUPPLIER, earlier, current);
  const report = { ...buildGstr1([...docs, ...late], SUPPLIER), amend };
  return { snapshot: snapshotOf(month, report, OUT), amend, report };
};

describe("GSTR-1 amendments", () => {
  const oct = file("2026-10", october());

  it("reports nothing when the filed month hasn't changed", () => {
    const { amend } = amendments("2026-11", SUPPLIER, [oct.snapshot], new Map([["2026-10", october()]]));
    expect([amend.b2ba, amend.b2csa, amend.expa, amend.late, amend.attention].every((x) => x.length === 0)).toBe(true);
    expect(amend.delta).toEqual({ taxable: "0.00", zeroRated: "0.00", zeroIgst: "0.00", igst: "0.00", cgst: "0.00", sgst: "0.00" });
  });

  it("reports changed invoices, B2C totals and a late invoice, with the tax difference", () => {
    const now = october();
    now[0] = doc({ number: "INV1", taxable: "1200", inter: true, recipient: "29AAACB5678K1Z6", name: "Buyer B", place: "29", reviewed: true });
    now[1] = doc({ number: "INV2", taxable: "600" });
    now[2] = { ...now[2], shippingBill: "1234567", shippingDate: new Date("2026-10-20T00:00:00Z"), port: "INMAA1" };
    now.push(doc({ number: "INV3", taxable: "100", recipient: "33AAACS5557K1Z6", name: "Buyer C", reviewed: true }));
    const { amend, late } = amendments("2026-11", SUPPLIER, [oct.snapshot], new Map([["2026-10", now]]));
    expect(amend.b2ba).toHaveLength(1);
    expect(amend.b2ba[0]).toMatchObject({ originalNumber: "INV1", number: "INV1", taxable: "1200.00", igst: "216.00" });
    expect(amend.expa[0]).toMatchObject({ shippingBill: "1234567", port: "INMAA1" });
    expect(amend.b2csa).toEqual([{ month: "2026-10", place: "33", rate: "18.00", taxable: "600.00", cgst: "54.00", sgst: "54.00", igst: "0.00" }]);
    expect(late.map((d) => d.number)).toEqual(["INV3"]);
    // 200 more on INV1 (IGST 36) and 100 more on B2C (CGST and SGST 9 each); the export's shipping bill changes no tax.
    expect(amend.delta).toEqual({ taxable: "300.00", zeroRated: "0.00", zeroIgst: "0.00", igst: "36.00", cgst: "9.00", sgst: "9.00" });
    expect(b2baCsv(amend.b2ba).split("\r\n")[1]).toContain('"INV1","10-Oct-2026","INV1","10-Oct-2026","1416.00","29-Karnataka"');
    expect(b2csaCsv(amend.b2csa).split("\r\n")[1]).toBe('"2026-27","October","33-Tamil Nadu","OE","18.00","","600.00","0.00",""');
    expect(expaCsv(amend.expa).split("\r\n")[1]).toContain('"1234567","20-Oct-2026"');
    const json = gstr1Json({ ...buildGstr1(late, SUPPLIER), hsnB2b: [], hsnB2c: [], amend }, SUPPLIER, "2026-11") as Record<string, unknown>;
    expect(json.b2ba).toEqual([{ ctin: "29AAACB5678K1Z6", inv: [expect.objectContaining({ oinum: "INV1", oidt: "10-10-2026", inum: "INV1", pos: "29" })] }]);
    expect(json.b2csa).toEqual([expect.objectContaining({ omon: "102026", sply_ty: "INTRA", pos: "33" })]);
  });

  it("doesn't report an amendment twice once it has been filed", () => {
    const now = october();
    now[1] = doc({ number: "INV2", taxable: "600" });
    const nov = file("2026-11", [], [oct.snapshot], new Map([["2026-10", now]]));
    expect(nov.amend.b2csa).toHaveLength(1);
    const { amend } = amendments("2026-12", SUPPLIER, [oct.snapshot, nov.snapshot], new Map([["2026-10", now]]));
    expect(amend.b2csa).toHaveLength(0);
  });

  it("lists a cancelled invoice to deal with by hand, once", () => {
    const now = october();
    now[0] = { ...now[0], status: "REVERSED" };
    const nov = file("2026-11", [], [oct.snapshot], new Map([["2026-10", now]]));
    expect(nov.amend.attention).toEqual([expect.objectContaining({ number: "INV1", month: "2026-10" })]);
    expect(nov.amend.attention[0].message).toMatch(/credit note/);
    expect(amendments("2026-12", SUPPLIER, [oct.snapshot, nov.snapshot], new Map([["2026-10", now]])).amend.attention).toHaveLength(0);
  });

  it("reports an invoice cancelled and issued again under a new number as an amendment of the original", () => {
    const now = october();
    now[0] = { ...now[0], status: "REVERSED" };
    now.push(doc({ number: "INV1-R", taxable: "1100", inter: true, recipient: "29AAACB5678K1Z6", name: "Buyer B", place: "29", reviewed: true, date: new Date("2026-10-12T00:00:00Z") }));
    const nov = file("2026-11", [], [oct.snapshot], new Map([["2026-10", now]]));
    expect(nov.amend.b2ba).toEqual([expect.objectContaining({ originalNumber: "INV1", number: "INV1-R", taxable: "1100.00", igst: "198.00" })]);
    expect(nov.amend.replaced).toEqual([expect.objectContaining({ number: "INV1", by: "INV1-R" })]);
    expect([nov.amend.late, nov.amend.attention].every((x) => x.length === 0)).toBe(true);
    expect(nov.amend.delta).toMatchObject({ taxable: "100.00", igst: "18.00" });
    const dec = amendments("2026-12", SUPPLIER, [oct.snapshot, nov.snapshot], new Map([["2026-10", now]])).amend;
    expect([dec.b2ba, dec.late, dec.attention].every((x) => x.length === 0)).toBe(true);
  });

  it("doesn't guess when two new invoices could replace a cancelled one", () => {
    const now = october();
    now[0] = { ...now[0], status: "REVERSED" };
    for (const n of ["A1", "A2"]) now.push(doc({ number: n, taxable: "500", inter: true, recipient: "29AAACB5678K1Z6", name: "Buyer B", place: "29", reviewed: true }));
    const { amend } = amendments("2026-11", SUPPLIER, [oct.snapshot], new Map([["2026-10", now]]));
    expect(amend.b2ba).toHaveLength(0);
    expect(amend.late.map((l) => l.number)).toEqual(["A1", "A2"]);
    expect(amend.attention).toEqual([expect.objectContaining({ number: "INV1" })]);
  });

  it("stops after the October return following the financial year", () => {
    expect(lastAmendingMonth("2026-10")).toBe("2027-10");
    expect(lastAmendingMonth("2027-03")).toBe("2027-10");
    expect(lastAmendingMonth("2027-04")).toBe("2028-10");
    const now = october();
    now[1] = doc({ number: "INV2", taxable: "600" });
    expect(amendments("2027-11", SUPPLIER, [oct.snapshot], new Map([["2026-10", now]])).amend.b2csa).toHaveLength(0);
  });
});
