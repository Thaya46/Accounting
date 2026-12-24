import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
// Group reports put together each workspace's own statements: those are made up here.
vi.mock("@/lib/accounting/reports", () => ({
  profitAndLoss: vi.fn(async (id: string) => PL[id]),
  balanceSheet: vi.fn(async (id: string) => BS[id]),
}));

import type { Transaction } from "@prisma/client";
import type { Tx } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { alterStatus } from "@/lib/accounting/alter";
import { currentEntrySql } from "@/lib/accounting/entry-filter";
import { whatsappMessage, whatsappNumber } from "@/lib/accounting/document-email";
import { groupBalanceSheet, groupProfitAndLoss, type GroupWorkspace } from "@/lib/accounting/group-reports";
import { TRADE, TRADE_KINDS, TRADE_PREFIX_FIELD } from "@/lib/accounting/trade-kinds";
import { PREFIX_RE } from "@/lib/accounting/invoice-math";
import { backupDue, isAutoBackupMode } from "@/lib/workspaces/auto-backup";

const PL: Record<string, unknown> = {
  a: {
    income: [{ name: "Sales", amount: "1000.00" }, { name: "Interest", amount: "10.00" }],
    expenses: [{ name: "Rent", amount: "300.00" }],
    stock: { opening: "100.00", closing: "150.00" },
    totalIncome: "1010.00", totalExpenses: "250.00", netProfit: "760.00",
  },
  b: {
    income: [{ name: " sales ", amount: "500.00" }],
    expenses: [{ name: "Rent", amount: "200.00" }, { name: "Wages", amount: "400.00" }],
    stock: null,
    totalIncome: "500.00", totalExpenses: "600.00", netProfit: "-100.00",
  },
};
const BS: Record<string, unknown> = {
  a: { assets: [{ name: "Bank", amount: "900.00" }], liabilities: [{ name: "Loan from B", amount: "400.00" }], equity: [{ name: "Capital", amount: "100.00" }], currentEarnings: "400.00", totalAssets: "900.00", totalLiabilities: "400.00", totalEquity: "500.00", totalLiabilitiesAndEquity: "900.00", balanced: true },
  b: { assets: [{ name: "Bank", amount: "100.00" }, { name: "Loan to A", amount: "400.00" }], liabilities: [], equity: [{ name: "Capital", amount: "600.00" }], currentEarnings: "-100.00", totalAssets: "500.00", totalLiabilities: "0.00", totalEquity: "500.00", totalLiabilitiesAndEquity: "500.00", balanced: true },
};
const COLS: GroupWorkspace[] = [
  { id: "a", name: "Alpha", code: "A", currency: "INR" },
  { id: "b", name: "Beta", code: "B", currency: "INR" },
];

describe("group reports", () => {
  it("puts ledgers of the same name on one row, with a total", async () => {
    const r = await groupProfitAndLoss(COLS, "2026-04-01", "2027-03-31");
    const income = r.sections.find((s) => s.key === "income")!;
    expect(income.rows[0]).toEqual({ name: "Sales", amounts: ["1000.00", "500.00"], total: "1500.00" });
    expect(income.rows.find((x) => x.name === "Interest")).toEqual({ name: "Interest", amounts: ["10.00", "0.00"], total: "10.00" });
    expect(income.totals).toEqual(["1010.00", "500.00"]);
    expect(income.total).toBe("1510.00");
    expect(r.result).toEqual({ name: "Net profit", amounts: ["760.00", "-100.00"], total: "660.00" });
  });

  it("shows opening stock first and closing stock last, taken off", async () => {
    const rows = (await groupProfitAndLoss(COLS, "2026-04-01", "2027-03-31")).sections.find((s) => s.key === "expenses")!.rows;
    expect(rows[0]).toMatchObject({ name: "Opening stock", amounts: ["100.00", "0.00"] });
    expect(rows.at(-1)).toMatchObject({ name: "Closing stock", amounts: ["-150.00", "0.00"] });
    // The rows add up to each workspace's own total.
    expect(rows.reduce((s, x) => s + Number(x.amounts[0]), 0)).toBe(250);
  });

  it("keeps amounts between the businesses on both sides", async () => {
    const r = await groupBalanceSheet(COLS, "2027-03-31");
    expect(r.sections.find((s) => s.key === "assets")!.rows.map((x) => x.name)).toEqual(["Bank", "Loan to A"]);
    expect(r.sections.find((s) => s.key === "liabilities")!.total).toBe("400.00");
    expect(r.sections.find((s) => s.key === "equity")!.rows.find((x) => x.name === "Profit and loss account")?.amounts).toEqual(["400.00", "-100.00"]);
    expect(r.result.total).toBe("1400.00");
    expect(r.sections.find((s) => s.key === "assets")!.total).toBe(r.result.total);
  });
});

describe("WhatsApp sharing", () => {
  it("adds India's code to a ten-digit mobile in a rupee workspace", () => {
    expect(whatsappNumber("98765 43210", "INR")).toBe("919876543210");
    expect(whatsappNumber("098765-43210", "INR")).toBe("919876543210");
    expect(whatsappNumber("+91 98765 43210", "INR")).toBe("919876543210");
    expect(whatsappNumber("0091 98765 43210", "INR")).toBe("919876543210");
    expect(whatsappNumber("919876543210", "INR")).toBe("919876543210");
  });

  it("needs the country code otherwise, and refuses what can't be a number", () => {
    expect(whatsappNumber("98765 43210", "USD")).toBeNull();
    expect(whatsappNumber("+1 650 555 0100", "USD")).toBe("16505550100");
    expect(whatsappNumber("12345", "INR")).toBeNull();
    expect(whatsappNumber("1234567890", "INR")).toBeNull(); // not a mobile
    expect(whatsappNumber("+0 1234567", "INR")).toBeNull();
  });

  it("says what the document is, links to it and asks for payment only on invoices", () => {
    const m = { party: "Ravi", label: "Invoice", number: "INV/26-27/0001", date: "22 Dec 2026", amount: "₹944.00", dueDate: "21 Jan 2027", url: "https://x/share/t", company: "ABC", upi: "abc@hdfc", receipt: false };
    const text = whatsappMessage(m);
    expect(text).toContain("Dear Ravi,");
    expect(text).toContain("Invoice INV/26-27/0001 dated 22 Dec 2026 for ₹944.00, due by 21 Jan 2027.");
    expect(text).toContain("https://x/share/t");
    expect(text).toContain("Pay by UPI: abc@hdfc");
    expect(whatsappMessage({ ...m, label: "Receipt", receipt: true, dueDate: null })).not.toContain("UPI");
    const noted = whatsappMessage({ ...m, note: "Thanks for the order." });
    expect(noted.indexOf("Thanks")).toBeGreaterThan(noted.indexOf("Dear"));
    expect(noted.indexOf("Thanks")).toBeLessThan(noted.indexOf("Invoice INV"));
  });
});

describe("automatic backups", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 22, 0, 30) + h * 3_600_000);
  it("makes the first at once, then a day or a week apart, with an hour or so to spare", () => {
    expect(backupDue("DAILY", null, at(0))).toBe(true);
    expect(backupDue("DAILY", at(0), at(23.9))).toBe(true);
    expect(backupDue("DAILY", at(0), at(12))).toBe(false);
    expect(backupDue("WEEKLY", at(0), at(24 * 6))).toBe(false);
    expect(backupDue("WEEKLY", at(0), at(24 * 7 - 0.5))).toBe(true);
    expect(backupDue("OFF", null, at(0))).toBe(false);
  });
  it("knows its settings", () => {
    expect(["OFF", "DAILY", "WEEKLY"].every(isAutoBackupMode)).toBe(true);
    expect(isAutoBackupMode("HOURLY")).toBe(false);
  });
});

describe("order and note prefixes", () => {
  it("has a setting for every kind, with distinct valid defaults", () => {
    expect(Object.keys(TRADE_PREFIX_FIELD).sort()).toEqual([...TRADE_KINDS].sort());
    const defaults = TRADE_KINDS.map((k) => TRADE[k].prefix);
    expect(new Set(defaults).size).toBe(defaults.length);
    for (const p of defaults) expect(PREFIX_RE.test(p)).toBe(true);
  });
});

describe("altering posted vouchers", () => {
  const ctx = { workspace: { id: "ws" } } as WorkspaceContext;
  const txn = (o: Partial<Transaction> = {}) =>
    ({ id: "t1", status: "POSTED", journalEntryId: "je1", date: new Date("2026-12-10"), voucherType: null, partyLedgerId: null, invoiceNumber: null, externalRef: null, foreignCurrency: null, gstAdvance: false, gstRegistrationId: null, ...o }) as Transaction;
  const counts = { invoiceLines: 0, billAllocations: 0, tdsEntries: 0, advanceAdjustments: 0, advanceUses: 0, exportItems: 0, statementLines: 0, notesAgainst: 0 };
  function db(o: { closed?: string; links?: Record<string, unknown>; count?: Partial<typeof counts>; system?: string; reconciled?: number; g1?: string[]; g3?: string[]; advances?: number; sourced?: number } = {}) {
    return {
      workspaceSettings: { findUnique: async () => ({ closedThrough: o.closed ? new Date(o.closed) : null }) },
      transaction: {
        findUniqueOrThrow: async () => ({
          posBill: null, expenseClaim: null, claimPayments: [], payRun: null, payRunPayment: null, tdsChallan: null, interestCharge: null, cheque: null, chequeBounce: null, yearEndDepreciation: null, yearEndTransfer: null, eDocument: null,
          ...o.links,
          _count: { ...counts, ...o.count },
        }),
      },
      $queryRaw: async () => [{ what: o.system ?? null }],
      journalLine: { count: async () => o.reconciled ?? 0 },
      gstr1Filing: { findMany: async () => (o.g1 ?? []).map((period) => ({ period })) },
      gstReturn: { findMany: async () => (o.g3 ?? []).map((period) => ({ period })) },
      tdsEntry: { findFirst: async () => null },
      billAllocation: { count: async () => o.advances ?? 0 },
      invoiceLine: { count: async () => o.sourced ?? 0 },
    } as unknown as Tx;
  }
  const blocked = async (d: Tx, t: Transaction) => {
    const s = await alterStatus(d, ctx, t);
    return "blocked" in s ? s.blocked : null;
  };

  it("lets an ordinary posted voucher be altered", async () => {
    expect(await alterStatus(db(), ctx, txn())).toEqual({ kind: "voucher" });
  });

  it("refuses drafts and closed periods", async () => {
    expect(await blocked(db(), txn({ status: "DRAFT" }))).toMatch(/Only posted/);
    expect(await blocked(db({ closed: "2026-12-31" }), txn())).toMatch(/closed through/);
    expect(await blocked(db({ closed: "2026-11-30" }), txn())).toBeNull();
  });

  it("sends vouchers made elsewhere back to where they were made", async () => {
    expect(await blocked(db({ links: { posBill: { transactionId: "t1" } } }), txn())).toMatch(/point of sale/);
    expect(await blocked(db({ system: "GSTR-3B filing" }), txn())).toMatch(/GSTR-3B filing/);
    expect(await blocked(db(), txn({ externalRef: "CMP08:2026-Q3" }))).toMatch(/CMP-08/);
  });

  it("refuses what others rely on", async () => {
    expect(await blocked(db(), txn({ voucherType: "CREDIT_NOTE" }))).toMatch(/notes can't be altered/);
    expect(await blocked(db({ count: { notesAgainst: 1 } }), txn())).toMatch(/issued against it/);
    expect(await blocked(db({ count: { statementLines: 1 } }), txn())).toMatch(/bank statement/);
    expect(await blocked(db({ reconciled: 1 }), txn())).toMatch(/reconciled/);
    expect(await blocked(db({ links: { eDocument: { irn: "x", irnCancelled: false, ewbNo: null } } }), txn())).toMatch(/IRN/);
    expect(await blocked(db({ links: { eDocument: { irn: "x", irnCancelled: true, ewbNo: null } } }), txn())).toBeNull();
  });

  it("refuses a sale in a month whose GSTR-1 is filed, and anything in a filed GSTR-3B", async () => {
    const sale = txn({ voucherType: "SALES", gstRegistrationId: "reg", partyLedgerId: "p", invoiceNumber: "INV-1" });
    const purchase = txn({ voucherType: "PURCHASE", gstRegistrationId: "reg", partyLedgerId: "p" });
    expect(await blocked(db({ g1: ["2026-12"], count: { invoiceLines: 1 } }), sale)).toMatch(/GSTR-1 for/);
    expect(await blocked(db({ g1: ["2026-11"], count: { invoiceLines: 1 } }), sale)).toBeNull();
    expect(await blocked(db({ g1: ["2026-12"], count: { invoiceLines: 1 } }), purchase)).toBeNull();
    expect(await blocked(db({ g3: ["2026-12"], count: { invoiceLines: 1 } }), purchase)).toMatch(/GSTR-3B/);
  });

  it("alters an invoice from Billing, but not one tied to advances, orders or another currency", async () => {
    const sale = txn({ voucherType: "SALES", partyLedgerId: "p", invoiceNumber: "INV-1" });
    const lines = { count: { invoiceLines: 1, billAllocations: 1 } };
    expect(await alterStatus(db(lines), ctx, sale)).toEqual({ kind: "bill" });
    expect(await blocked(db(lines), { ...sale, foreignCurrency: "USD" } as Transaction)).toMatch(/Foreign-currency/);
    expect(await blocked(db({ count: { invoiceLines: 1, advanceAdjustments: 1 } }), sale)).toMatch(/advance/);
    expect(await blocked(db({ ...lines, sourced: 1 }), sale)).toMatch(/from an order/);
    expect(await blocked(db(lines), txn({ invoiceLines: undefined } as Partial<Transaction>))).toMatch(/only if made in Billing/);
    expect(await blocked(db(), sale)).toMatch(/can't be altered/);
  });

  it("leaves earlier versions out of ledger lists", () => {
    expect(currentEntrySql("e").strings.join("?")).toContain("NOT EXISTS");
  });
});
