import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
import { gstr3bJson, interStateUnregistered, portalPeriod, type Gstr3bFigures } from "@/lib/accounting/gstr3b-file";

const h = (igst = "0.00", cgst = "0.00", sgst = "0.00", cess = "0.00") => ({ igst, cgst, sgst, cess });
const figures = (over: Partial<Gstr3bFigures> = {}): Gstr3bFigures => ({
  gstin: "33AABCA1234F1ZG", period: "2026-11", taxed: { taxable: "0.00", ...h() }, zeroRated: { taxable: "0.00", igst: "0.00" }, exempt: "0.00", reverseCharge: { taxable: "0.00", ...h() }, unregistered: [],
  table4: { a1: h(), a2: h(), a3: h(), a5: h(), b1: h(), b2: h(), c: h(), d1: h() }, inward: { inter: "0.00", intra: "0.00" }, interest: h(), ...over,
});

describe("the GSTR-3B file", () => {
  it("names the period by its last month", () => {
    expect([portalPeriod("2026-11"), portalPeriod("2026-Q1"), portalPeriod("2026-Q4")]).toEqual(["112026", "062026", "032027"]);
  });

  it("writes amounts as numbers with at most two decimals, and lets sales go below zero", () => {
    const j = gstr3bJson(figures({ taxed: { taxable: "-1000.10", ...h("0.00", "-90.01", "-90.01") } }));
    expect(JSON.stringify(j.sup_details)).toContain('"osup_det":{"txval":-1000.1,"iamt":0,"camt":-90.01,"samt":-90.01,"csamt":0}');
  });

  it("never sends reversals, purchases or interest below zero, which the portal refuses", () => {
    const j = gstr3bJson(figures({ table4: { ...figures().table4, b1: h("0.00", "-5.00"), b2: h("7.00") }, inward: { inter: "-3.00", intra: "8.00" }, interest: h("-1.00") }));
    expect(j.itc_elg.itc_rev.map((r) => [r.ty, r.iamt, r.camt])).toEqual([["RUL", 0, 0], ["OTH", 7, 0]]);
    expect([j.inward_sup.isup_details[0], j.intr_ltfee.intr_details.iamt]).toEqual([{ ty: "GST", inter: 0, intra: 8 }, 0]);
  });

  it("puts credit in the portal's rows, imports of goods with their cess", () => {
    const j = gstr3bJson(figures({ table4: { ...figures().table4, a1: h("100.00", "0.00", "0.00", "4.00"), a2: h("20.00"), a3: h("0.00", "3.00", "3.00"), a5: h("5.00"), d1: h("0.00", "2.00", "2.00") } }));
    expect(j.itc_elg.itc_avl.map((r) => [r.ty, r.iamt, r.camt, r.csamt])).toEqual([["IMPG", 100, 0, 4], ["IMPS", 20, 0, 0], ["ISRC", 0, 3, 0], ["ISD", 0, 0, 0], ["OTH", 5, 0, 0]]);
    expect(j.itc_elg.itc_inelg.map((r) => [r.ty, r.camt])).toEqual([["RUL", 2], ["OTH", 0]]);
  });

  it("adds table 3.2 up by state, over the months of a quarter", () => {
    const row = (place: string, taxable: string, igst: string) => ({ place, taxable, igst });
    expect(
      interStateUnregistered("33", [
        { b2cl: [row("32", "200000", "36000")], b2cs: [row("33", "1000", "0"), row("29", "2000", "360"), row("29", "100", "5")], notes: [row("32", "10000", "1800")] },
        { b2cl: [], b2cs: [row("29", "-2100", "-365"), row("07", "50", "9"), row("96", "9", "9")], notes: [] },
      ]),
    ).toEqual([{ place: "07", taxable: "50.00", igst: "9.00" }, { place: "32", taxable: "190000.00", igst: "34200.00" }]);
  });
});
