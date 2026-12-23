import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { readShipTo, shipToOf, shipToText, NO_SHIP_TO } from "@/lib/accounting/ship-to";
import { eInvoiceJson, eWayBillJson } from "@/lib/accounting/e-document-json";
import type { InvoiceDocument } from "@/lib/accounting/invoice-document";
import { datesDue, fillPlaceholders, nextRecurringDate, recurringDate } from "@/lib/accounting/recurring-dates";
import { rescale } from "@/lib/accounting/cost-splits";
import { copiesOf } from "@/lib/accounting/print-many";
import { lineCosts, salesBy, type SaleLine } from "@/lib/accounting/sales-analysis";
import type { Movement } from "@/lib/accounting/stock-valuation";
import { ageColumn, BALANCE_SHEET_FACE, defaultHead, figure, foldParties, headsFor, headTotal, isHead, noteNumbers, placeBalance, profitSteps, unitAllowed, usualUnit, type Head, type HeadLedger } from "@/lib/accounting/schedule-iii";
import { beside, yearCells } from "@/lib/dashboard/compare";
import { shortRange, yearBefore } from "@/lib/dashboard/periods";
import { Decimal, dec } from "@/lib/money";

const KARNATAKA = "29AAACB5678K1Z6";
const columns = (v: Parameters<typeof readShipTo>[0], exportSale = false) => {
  const r = readShipTo(v, "Asha & Co", exportSale);
  return "columns" in r ? r.columns : r.problem;
};

describe("delivery address", () => {
  it("is the billing address when nothing is entered", () => {
    expect(columns({ shipToName: " ", shipToAddress: "" })).toEqual(NO_SHIP_TO);
    expect(shipToOf(NO_SHIP_TO)).toBeNull();
    expect(shipToText(null)).toBe("Billing address");
  });
  it("needs an address and a state, takes the state from a GSTIN, and is addressed to the customer unless someone is named", () => {
    expect(columns({ shipToName: "Godown" })).toMatch(/Enter the delivery address/);
    expect(columns({ shipToAddress: "1 MG Road" })).toMatch(/Choose the state/);
    expect(columns({ shipToAddress: "1 MG Road", shipToGstin: "29AAACB5678K1Z7" })).toMatch(/GSTIN at the delivery address isn't valid/);
    expect(columns({ shipToAddress: "1 MG Road", shipToGstin: KARNATAKA })).toEqual({ shipToName: "Asha & Co", shipToGstin: KARNATAKA, shipToAddress: "1 MG Road", shipToState: "29" });
    expect(columns({ shipToAddress: "5 Main St, Dallas", shipToState: "96" })).toMatch(/Choose the state/);
    expect(columns({ shipToAddress: "5 Main St, Dallas", shipToState: "96" }, true)).toMatchObject({ shipToState: "96" });
  });
});

describe("delivery address in the e-invoice and e-way bill", () => {
  const doc = (o: Partial<InvoiceDocument> = {}) =>
    ({
      id: "t1", kind: "SALES", status: "POSTED", currency: "INR", number: "INV-0001", date: new Date("2026-12-05T00:00:00Z"), against: null, mode: "interstate",
      supplier: { name: "ABC Technologies", gstin: "33AABCA1234F1ZG", state: { code: "33", name: "Tamil Nadu" }, address: "12 Anna Salai\nTeynampet, Chennai 600018", phone: null, email: null },
      buyer: { name: "Bengaluru Retail", gstin: KARNATAKA, address: "45 MG Road, Bengaluru - 560001", state: { code: "29", name: "Karnataka" } },
      placeOfSupply: { code: "29", name: "Karnataka" },
      lines: [{ lineNo: 1, description: "Laptop", hsn: "8471", unit: "NOS", qty: "2", rate: "30000.00", discountPct: "0", taxable: "60000.00", gstRate: "18", cgst: "0.00", sgst: "0.00", igst: "10800.00", total: "70800.00" }],
      totals: { taxable: "60000.00", cgst: "0.00", sgst: "0.00", igst: "10800.00", total: "70800.00" },
      tcs: null, eDocument: null, shipTo: null,
      ...o,
    }) as unknown as InvoiceDocument;
  const shipTo = { name: "Kerala Branch", gstin: null, address: "7 Beach Road, Kochi 682001", state: { code: "32", name: "Kerala" } };
  const transport = { mode: "1", distance: "550", vehicle: "TN01AB1234", vehicleType: "R", transporterId: "", transporterName: "", docNo: "", docDate: "" } as unknown as Parameters<typeof eWayBillJson>[1];

  it("sends the goods to the delivery address, and the bill to the customer", () => {
    expect(eInvoiceJson(doc())).not.toHaveProperty("ShipDtls");
    const j = eInvoiceJson(doc({ shipTo }));
    expect(j.ShipDtls).toMatchObject({ LglNm: "Kerala Branch", Addr1: "7 Beach Road", Loc: "Kochi", Pin: 682001, Stcd: "32" });
    expect(j.BuyerDtls).toMatchObject({ Gstin: KARNATAKA, Stcd: "29" });
    expect(eWayBillJson(doc(), transport)).toMatchObject({ transType: 1, toPincode: 560001, actualToStateCode: 29 });
    expect(eWayBillJson(doc({ shipTo }), transport)).toMatchObject({ transType: 2, toGstin: KARNATAKA, toPincode: 682001, toStateCode: 29, actualToStateCode: 32 });
  });
});

describe("recurring invoice dates", () => {
  it("keeps the 31st at the month's end and comes back to it", () => {
    expect([0, 1, 2, 3].map((i) => recurringDate("2027-01-31", "MONTHLY", i))).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(recurringDate("2028-02-29", "YEARLY", 1)).toBe("2029-02-28");
    expect(recurringDate("2026-12-28", "WEEKLY", 1)).toBe("2027-01-04");
    expect([recurringDate("2026-11-30", "QUARTERLY", 1), recurringDate("2026-08-31", "HALF_YEARLY", 1)]).toEqual(["2027-02-28", "2027-02-28"]);
  });
  it("ends after so many invoices or past the last day", () => {
    const s = { first: "2026-10-01", frequency: "MONTHLY" as const, index: 0, occurrences: 3, end: null };
    expect(datesDue(s, "2027-06-30")).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(datesDue({ ...s, index: 1 }, "2026-11-15")).toEqual(["2026-11-01"]);
    expect(nextRecurringDate({ ...s, index: 3 })).toBeNull();
    expect(datesDue({ ...s, occurrences: null, end: "2026-11-01" }, "2027-06-30")).toEqual(["2026-10-01", "2026-11-01"]);
    expect(datesDue({ ...s, first: "2020-01-01", frequency: "WEEKLY", occurrences: null }, "2027-01-01")).toHaveLength(60);
  });
  it("fills in the month and year of the invoice", () => {
    expect(fillPlaceholders("Rent for {month}", "2027-01-31")).toBe("Rent for January 2027");
    expect(fillPlaceholders("Support, {Last Month} ({ year })", "2027-01-31")).toBe("Support, December 2026 (2027)");
    expect(fillPlaceholders("Plan {gold}", "2027-01-31")).toBe("Plan {gold}");
  });
});

describe("cost splits after an alteration", () => {
  const go = (parts: string[], from: string, to: string) => rescale(parts.map(dec), dec(from), dec(to)).map((p) => p.toFixed(2));
  it("keep their proportions, to the paisa when everything was split", () => {
    expect(go(["600", "400"], "1000", "1500")).toEqual(["900.00", "600.00"]);
    const thirds = go(["33.33", "33.33", "33.34"], "100", "50");
    expect(thirds.reduce((s, x) => s + Number(x), 0)).toBeCloseTo(50, 5);
    expect(go(["250"], "1000", "500")).toEqual(["125.00"]);
    // A sale (credit) that becomes smaller keeps its sign.
    expect(go(["-600", "-400"], "-1000", "-500")).toEqual(["-300.00", "-200.00"]);
  });
});

it("prints three copies for goods and two for services or notes", () => {
  const doc = (kind: string, hsn: string | null) => ({ kind, lines: [{ hsn }] }) as unknown as Parameters<typeof copiesOf>[0];
  expect(copiesOf(doc("SALES", "8471"), true)).toHaveLength(3);
  expect(copiesOf(doc("SALES", "998314"), true)).toEqual(["Original for recipient", "Duplicate for supplier"]);
  expect(copiesOf(doc("CREDIT_NOTE", "8471"), true)).toHaveLength(2);
  expect(copiesOf(doc("SALES", "8471"), false)).toEqual(["Original for recipient"]);
});

describe("sales and profit", () => {
  const move = (o: Omit<Partial<Movement>, "qty"> & { qty: string | number; date: string }): Movement => ({ itemId: "i", godownId: "g", cost: null, kind: "SALE", order: 0, ...o, qty: dec(o.qty) }) as Movement;
  const fifo = new Map([["i", { valuation: "FIFO" as const, fallbackRate: dec(0) }]]);
  it("costs each line from the stock it took, and corrects goods sold before they came in", () => {
    const { costs, corrections } = lineCosts(
      [
        move({ kind: "PURCHASE", qty: 10, cost: dec(1000), date: "2026-12-01", lineId: "b1" }),
        move({ qty: -4, date: "2026-12-02", lineId: "s1", order: 1 }),
        move({ kind: "SALES_RETURN", qty: 1, date: "2026-12-03", lineId: "c1", order: 2 }),
        move({ qty: 4, kind: "SALE", reversal: true, date: "2026-12-04", lineId: "s1", order: 3 }),
      ],
      fifo, "2026-12-31",
    );
    expect([costs.get("s1"), costs.get("c1"), costs.get("s1|r")].map((d) => d?.toFixed(2))).toEqual(["400.00", "-100.00", "-400.00"]);
    expect(corrections).toEqual([]);
  });
  const line = (o: Partial<SaleLine>): SaleLine => ({ kind: "invoice", reversal: false, transactionId: "t", number: "1", date: "2026-12-01", itemKey: "a", item: "Widget", groupKey: "g", group: "Goods", customerKey: "c", customer: "Asha", qty: dec(1), unit: "NOS", value: dec(100), cost: dec(60), ...o }) as SaleLine;
  it("adds up by item and by customer, with services at no cost", () => {
    const lines = [line({}), line({ customerKey: "d", customer: "Bharat", value: dec(300), cost: dec(330), qty: dec(3) }), line({ itemKey: "s", item: "Fitting", value: dec(50), cost: null, qty: null })];
    const items = salesBy(lines, "item");
    expect(items.rows.map((r) => [r.name, r.qty, r.sales, r.cost, r.profit, r.margin])).toEqual([["Widget", "4", "400.00", "390.00", "10.00", "2.5"], ["Fitting", null, "50.00", null, "50.00", "100.0"]]);
    expect(items.total).toEqual({ sales: "450.00", cost: "390.00", profit: "60.00", margin: "13.3" });
    expect(salesBy(lines, "customer").rows.map((r) => [r.name, r.profit])).toEqual([["Bharat", "-30.00"], ["Asha", "90.00"]]);
  });
});

describe("last year beside this year", () => {
  it("finds the same dates, keeping month ends", () => {
    expect([yearBefore("2026-12-23"), yearBefore("2028-02-29"), yearBefore("2025-02-28"), yearBefore("2027-03-31")]).toEqual(["2025-12-23", "2027-02-28", "2024-02-29", "2026-03-31"]);
  });
  it("keeps ledgers from either year", () => {
    const row = (id: string, amount: string) => ({ id, amount });
    expect(beside([row("a", "10.00"), row("b", "5.00")], [row("b", "7.00"), row("c", "2.00")]).map((x) => [x.row.id, x.now, x.before])).toEqual([["a", "10.00", "0.00"], ["b", "5.00", "7.00"], ["c", "0.00", "2.00"]]);
    expect(beside([row("a", "10.00")], undefined)).toHaveLength(1);
    expect(yearCells(true, "5.00", "7.00")).toEqual(["5.00", "7.00", "-2.00"]);
    expect(yearCells(true, "5.00", undefined)).toEqual(["5.00", "0.00", "5.00"]);
    expect(yearCells(false, "5.00", undefined)).toEqual(["5.00"]);
  });
});

describe("Schedule III headings", () => {
  const ledger = (o: Partial<HeadLedger> & { type: string }): HeadLedger => ({ subtype: null, code: "X-1", name: "Ledger", partyType: null, groups: [], ...o });
  const head = (o: Parameters<typeof ledger>[0]) => defaultHead(ledger(o));

  it("places the default ledgers", () => {
    const cases: [Head, Parameters<typeof ledger>[0]][] = [
      ["CASH", { type: "ASSET", subtype: "BANK", name: "HDFC Bank" }],
      ["TRADE_RECEIVABLES", { type: "ASSET", partyType: "DEBTOR", name: "Asha", groups: ["Chennai Customers", "Sundry Debtors", "Current Assets"] }],
      ["ST_LOANS_ADVANCES", { type: "ASSET", subtype: "TAX", name: "Input Tax Credit" }],
      ["PPE", { type: "ASSET", subtype: "FIXED_ASSET", name: "Office Equipment" }],
      ["INTANGIBLES", { type: "ASSET", name: "Accounting Software", groups: ["Fixed Assets"] }],
      ["CWIP", { type: "ASSET", name: "Building work-in-progress", groups: ["Fixed Assets"] }],
      ["OTHER_NC_ASSETS", { type: "ASSET", name: "Rent Deposit", groups: ["Deposits (Asset)", "Current Assets"] }],
      ["INVENTORIES", { type: "ASSET", subtype: "INVENTORY", name: "Stock-in-Hand" }],
      ["TRADE_PAYABLES", { type: "LIABILITY", subtype: "PAYABLE", name: "Accounts Payable" }],
      ["OTHER_CURRENT_LIAB", { type: "LIABILITY", subtype: "TAX", name: "TDS Payable" }],
      ["OTHER_CURRENT_LIAB", { type: "LIABILITY", name: "Salary Payable", groups: ["Provisions", "Current Liabilities"] }],
      ["ST_PROVISIONS", { type: "LIABILITY", name: "Provision for Income Tax", groups: ["Provisions"] }],
      ["LT_PROVISIONS", { type: "LIABILITY", name: "Gratuity", groups: ["Provisions"] }],
      ["LT_BORROWINGS", { type: "LIABILITY", subtype: "LOAN", name: "HDFC Term Loan" }],
      ["ST_BORROWINGS", { type: "LIABILITY", subtype: "LOAN", name: "Cash Credit, Canara Bank" }],
      ["ST_BORROWINGS", { type: "LIABILITY", name: "ICICI", groups: ["Bank OD A/c", "Loans (Liability)"] }],
      ["SHARE_CAPITAL", { type: "EQUITY", subtype: "CAPITAL", name: "Share Capital" }],
      ["RESERVES", { type: "EQUITY", subtype: "RETAINED_EARNINGS", name: "Retained Earnings" }],
      ["REVENUE", { type: "INCOME", code: "INC-SERVICE", name: "Service Revenue" }],
      ["REVENUE", { type: "INCOME", name: "GST Sales 18%", groups: ["Sales Accounts"] }],
      ["OTHER_INCOME", { type: "INCOME", code: "INC-INTEREST", name: "Interest Income" }],
      ["PURCHASES", { type: "EXPENSE", name: "GST Purchases", groups: ["Purchase Accounts"] }],
      ["MATERIALS", { type: "EXPENSE", name: "Raw Materials", groups: ["Purchase Accounts"] }],
      ["EMPLOYEE", { type: "EXPENSE", name: "Employer's contribution to PF" }],
      ["EMPLOYEE", { type: "EXPENSE", name: "Salaries & Wages" }],
      ["FINANCE", { type: "EXPENSE", code: "EXP-INTEREST", name: "Interest on Loans" }],
      ["OTHER_EXPENSES", { type: "EXPENSE", name: "Interest on GST" }],
      ["DEPRECIATION", { type: "EXPENSE", name: "Depreciation" }],
      ["CURRENT_TAX", { type: "EXPENSE", name: "Income Tax Expense" }],
      ["OTHER_EXPENSES", { type: "EXPENSE", name: "Office Rent" }],
    ];
    for (const [expected, l] of cases) expect([l.name, head(l)]).toEqual([l.name, expected]);
    // Every usual heading is one the ledger could be given by hand.
    for (const [expected, l] of cases) expect(headsFor(l.type)).toContain(expected);
    expect([isHead("PPE"), isHead("toString"), isHead(null)]).toEqual([true, false, false]);
  });

  it("moves balances that are on the other side", () => {
    expect(placeBalance("TRADE_RECEIVABLES", dec(-500))).toMatchObject({ head: "OTHER_CURRENT_LIAB", as: "advance from customer", amount: dec(500) });
    expect(placeBalance("TRADE_PAYABLES", dec(-5)).head).toBe("ST_LOANS_ADVANCES");
    expect(placeBalance("CASH", dec(-5)).head).toBe("ST_BORROWINGS");
    expect(placeBalance("CASH", dec(5))).toMatchObject({ head: "CASH", as: null });
    expect(placeBalance("PPE", dec(-5)).head).toBe("PPE");
  });

  it("works down to the profit, and both sides of the balance sheet count every heading once", () => {
    const totals = { REVENUE: dec(1000), OTHER_INCOME: dec(50), PURCHASES: dec(600), INVENTORY_CHANGE: dec(-100), EMPLOYEE: dec(200), EXCEPTIONAL: dec(30), CURRENT_TAX: dec(80) };
    expect(Object.fromEntries(Object.entries(profitSteps(totals)).map(([k, v]) => [k, v.toNumber()]))).toEqual({ income: 1050, expenses: 700, beforeExceptional: 350, beforeExtraordinary: 320, beforeTax: 320, profit: 240 });
    const heads = BALANCE_SHEET_FACE.flatMap((l) => (l.kind === "head" ? [l.head] : []));
    expect(new Set(heads).size).toBe(heads.length);
    const grand = BALANCE_SHEET_FACE.flatMap((l) => (l.kind === "total" && l.grand ? [...l.heads] : []));
    expect([...grand].sort()).toEqual([...heads].sort());
    const parts = BALANCE_SHEET_FACE.flatMap((l) => (l.kind === "total" && !l.grand ? [...l.heads] : []));
    expect([...parts, "SHARE_APPLICATION"].sort()).toEqual([...heads].sort());
    expect(headTotal({ CASH: dec(5) }, ["CASH", "PPE"]).toNumber()).toBe(5);
    expect([...noteNumbers(new Map<Head, unknown[]>([["CASH", [1]], ["REVENUE", [1]]]), new Map<Head, unknown[]>([["SHARE_CAPITAL", [1]]]))]).toEqual([["SHARE_CAPITAL", 1], ["CASH", 2], ["REVENUE", 3]]);
  });

  it("puts a long list of customers on one line, and leaves short lists alone", () => {
    const customer = (i: number, as: string | null = null) => ({ key: `c${i}`, name: `Customer ${i}`, ledger: true, party: { who: "customer" as const, as }, now: dec(100), before: dec(i) });
    const many = Array.from({ length: 9 }, (_, i) => customer(i));
    const advances = [customer(20, "advance from customer"), customer(21, "advance from customer")];
    const other = { key: "x", name: "Deposit", ledger: true, now: dec(5), before: dec(0) };
    expect(foldParties([other, ...many, ...advances]).map((l) => [l.name, l.now.toNumber(), l.before.toNumber(), Boolean(l.ledger)])).toEqual([
      ["Deposit", 5, 0, true],
      ["9 customers", 900, 36, false],
      ["Customer 20", 100, 20, true],
      ["Customer 21", 100, 21, true],
    ]);
    expect(foldParties(many.slice(1))).toHaveLength(8);
    expect(foldParties(Array.from({ length: 9 }, (_, i) => customer(i, "advance from customer"))).map((l) => l.name)).toEqual(["Advances from 9 customers"]);
  });

  it("names whole years and months in column headings", () => {
    expect([shortRange("2026-04-01", "2027-03-31"), shortRange("2026-01-01", "2026-12-31"), shortRange("2028-02-01", "2028-02-29"), shortRange("2026-04-01", "2026-12-23")]).toEqual(["Apr 2026 – Mar 2027", "Jan 2026 – Dec 2026", "February 2028", "01 Apr 2026 – 23 Dec 2026"]);
  });

  it("rounds to the unit chosen, with brackets for minus", () => {
    expect([figure(dec("1234567.89"), "rupees"), figure(dec("1234567.89"), "lakhs"), figure(dec("-1500"), "thousands"), figure(dec("0.4"), "hundreds"), figure(new Decimal(0), "crores")]).toEqual(["12,34,567.89", "12.35", "(1.50)", "–", "–"]);
    expect([unitAllowed("hundreds", dec("999999999")), unitAllowed("hundreds", dec("1000000000")), unitAllowed("crores", dec("5")), unitAllowed("lakhs", dec("5")), unitAllowed("rupees", dec("5"))]).toEqual([true, false, false, true, false]);
    expect([usualUnit(dec(5)), usualUnit(dec("2000000000"))]).toEqual(["hundreds", "lakhs"]);
  });

  it("ages bills from the day they were due", () => {
    const r = (d: string) => ageColumn("receivable", d, "2027-03-31");
    expect([r("2027-04-30"), r("2027-03-31"), r("2026-10-01"), r("2026-09-30"), r("2026-03-31"), r("2025-03-31"), r("2024-03-31")]).toEqual([0, 1, 1, 2, 3, 4, 5]);
    const p = (d: string) => ageColumn("payable", d, "2027-03-31");
    expect([p("2027-04-01"), p("2026-04-01"), p("2026-03-31"), p("2025-03-31"), p("2020-01-01")]).toEqual([0, 1, 2, 3, 4]);
  });
});
