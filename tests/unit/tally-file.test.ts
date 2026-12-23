import { describe, expect, it } from "vitest";
import { baseType, readTallyNow, tallyAmount, tallyDate, tallyQuantity } from "@/lib/import/tally/file";
import { decodeEntities, decodeText } from "@/lib/import/tally/xml";
import { isTallyXml, parseTallyXml } from "@/lib/import/tally-xml";
import { TALLY_MASTERS, TALLY_VOUCHERS } from "../fixtures/tally";

const read = (...texts: string[]) => readTallyNow(texts.map((text, i) => ({ name: `file${i + 1}.xml`, text })));
const utf16 = (s: string, bom = true) => {
  const b = Buffer.from((bom ? "\uFEFF" : "") + s, "utf16le");
  return new Uint8Array(b);
};

describe("reading Tally's files", () => {
  it("decodes UTF-16 with and without a byte order mark, UTF-8 and older Windows files", () => {
    const xml = "<ENVELOPE><NAME>Café ₹</NAME></ENVELOPE>";
    expect(decodeText(utf16(xml))).toBe(xml);
    expect(decodeText(utf16(xml, false))).toBe(xml);
    expect(decodeText(new Uint8Array(Buffer.from(xml, "utf8")))).toBe(xml);
    expect(decodeText(new Uint8Array(Buffer.from("<A>Caf\xe9</A>", "latin1")))).toBe("<A>Café</A>");
  });

  it("decodes entities once", () => {
    expect(decodeEntities("Rao &amp; Sons &lt;Pvt&gt; &#39;A&#39; &#x20B9;")).toBe("Rao & Sons <Pvt> 'A' ₹");
    expect(decodeEntities("&amp;lt;")).toBe("&lt;");
  });

  it("reads dates, amounts and quantities the way Tally writes them", () => {
    expect(tallyDate("20260401")).toBe("2026-04-01");
    expect(tallyDate("20260231")).toBe("");
    expect(tallyAmount("-1180.00")?.toString()).toBe("-1180");
    expect(tallyAmount("-$100.00 @ ₹82.50/$ = -₹8,250.00")?.toString()).toBe("-8250");
    expect(tallyAmount("")).toBeNull();
    expect(tallyQuantity(" 10 Nos")).toMatchObject({ unit: "Nos" });
    const box = new Map([["box of 10 nos", { tail: "Nos", per: tallyAmount("10")! }]]);
    const q = tallyQuantity(" 2 Box 5 Nos", box, "Box of 10 Nos")!;
    expect([q.quantity.toString(), q.unit]).toEqual(["25", "Nos"]);
  });

  it("follows voucher types to their standard kind", () => {
    const parents = new Map([["gst sales", "Sales"], ["local", "GST Sales"], ["so", "Sales Order"]]);
    expect(baseType("Local", parents)).toEqual({ base: "SALES", guessed: false });
    expect(baseType("SO", parents)).toEqual({ skip: "Orders" });
    expect(baseType("Bank Payment", new Map())).toEqual({ base: "PAYMENT", guessed: true });
    expect(baseType("Memorandum", new Map())).toEqual({ skip: "Memorandum" });
  });
});

describe("a company's masters and vouchers", () => {
  const f = read(TALLY_MASTERS, TALLY_VOUCHERS);
  const v = (n: string, base: string) => f.vouchers.find((x) => x.number === n && x.base === base)!;

  it("reads groups and ledgers, with opening bills and contact details", () => {
    expect(f.company).toBe("Rao & Sons");
    expect(f.groups).toEqual([expect.objectContaining({ name: "Chennai Customers", parent: "Sundry Debtors" })]);
    const asha = f.ledgers.find((l) => l.name === "Asha & Co")!;
    expect(asha).toMatchObject({ parent: "Chennai Customers", opening: "15000.00", state: "Tamil Nadu", creditDays: "30" });
    expect(asha.bills).toEqual([
      { ref: "OLD-1", date: "2026-02-10", credit: "30 Days", amount: "10000.00" },
      { ref: "OLD-2", date: "2026-03-20", credit: "30 Days", amount: "5000.00" },
    ]);
    expect(f.ledgers.find((l) => l.name === "Bharat Traders")!.opening).toBe("-8000.00");
    expect(f.profit).toBe("-20000.00");
    expect(f.ledgers.some((l) => /profit/i.test(l.name))).toBe(false);
    expect(f.heads).toEqual({ "Output CGST 9%": "CGST", "Output SGST 9%": "SGST" });
  });

  it("reads stock items with opening stock, HSN and rate", () => {
    expect(f.items.find((i) => i.name === "Steel Bolt")).toMatchObject({ unit: "Nos", hsn: "7318", gst: "18", opening: [{ quantity: "100", value: "5000.00" }] });
    expect(f.godowns).toEqual(["Main Location", "Shop"]);
  });

  it("keeps an item invoice's sales ledger, which sits inside its item lines", () => {
    const sale = v("S/1", "SALES");
    expect(sale.lines).toEqual([
      expect.objectContaining({ ledger: "Asha & Co", amount: "1180.00", bills: [{ type: "NEW", ref: "S/1", amount: "1180.00", credit: "30 Days" }] }),
      expect.objectContaining({ ledger: "Output CGST 9%", amount: "-90.00" }),
      expect.objectContaining({ ledger: "Output SGST 9%", amount: "-90.00" }),
      expect.objectContaining({ ledger: "Sales", amount: "-1000.00" }),
    ]);
    expect(sale.items).toEqual([expect.objectContaining({ item: "Steel Bolt", ledger: "Sales", quantity: "-10", unit: "Nos", value: "1000.00", rate: "100.00" })]);
  });

  it("reads a receipt's bills and cheque, and the day the bank cleared it", () => {
    const r = v("R/1", "RECEIPT");
    expect(r.lines.find((l) => l.ledger === "Asha & Co")!.bills).toEqual([{ type: "AGAINST", ref: "OLD-1", amount: "-10000.00" }, { type: "AGAINST", ref: "S/1", amount: "-1180.00" }]);
    expect(r.lines.find((l) => l.ledger === "HDFC Bank")).toMatchObject({ amount: "11180.00", cheque: "000123", cleared: "2026-04-15" });
  });

  it("leaves out cancelled and optional vouchers and orders, and counts them", () => {
    expect(f.skipped).toEqual({ Cancelled: 1, Optional: 1, Orders: 1 });
    expect([f.from, f.to]).toEqual(["2026-04-05", "2026-04-20"]);
  });

  it("reads stock journals as goods out and in", () => {
    expect(v("SJ/1", "STOCK_JOURNAL").items.map((i) => [i.godown, i.quantity])).toEqual([["Main Location", "-20"], ["Shop", "20"]]);
  });

  it("notices a file that ends in the middle", () => {
    expect(read(TALLY_VOUCHERS.slice(0, -400)).cut).toBe(true);
    expect(f.cut).toBe(false);
  });

  it("rejects a file that isn't from Tally", () => {
    expect(() => read("<html></html>")).toThrow(/isn't a Tally XML file/);
  });
});

describe("the Vouchers tab", () => {
  it("reads the same files as ledger entries that balance", () => {
    expect(isTallyXml(TALLY_VOUCHERS)).toBe(true);
    const x = parseTallyXml(TALLY_VOUCHERS);
    expect(x.transactions.map((t) => t.transactionId)).not.toContain("SJ/1");
    for (const t of x.transactions) {
      const sum = (k: "debit" | "credit") => t.journalLines.reduce((s, l) => s + Number(l[k]), 0);
      expect(sum("debit")).toBeCloseTo(sum("credit"), 2);
      expect(Number(t.amount)).toBeGreaterThan(0);
    }
    expect(x.transactions.find((t) => t.transactionId === "S/1")!.journalLines.map((l) => l.accountName)).toContain("Asha & Co");
  });
});
