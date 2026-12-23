/**
 * Milestone 21: delivery addresses, several sales ledgers on an invoice, recurring invoices, cost centres split
 * within a voucher, sales and profit, last year's figures and the Schedule III statements. Runs on its own fresh
 * PostgreSQL database, with today fixed at 23 December 2026.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

type Ctx = import("@/lib/accounting/transactions").ServiceCtx;
type BillInput = Parameters<typeof import("@/lib/accounting/billing").saveBill>[1];
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let billing: typeof import("@/lib/accounting/billing");
let notes: typeof import("@/lib/accounting/notes");
let alter: typeof import("@/lib/accounting/alter");
let txns: typeof import("@/lib/accounting/transactions");
let documents: typeof import("@/lib/accounting/invoice-document");
let recurring: typeof import("@/lib/accounting/recurring");
let costs: typeof import("@/lib/accounting/cost-splits");
let sales: typeof import("@/lib/accounting/sales-analysis");
let ctxOf: (userId?: string) => Promise<Ctx>;
let ws = "";
let registration = "";
let adminId = "";
const TODAY = "2026-12-23";
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
/** Ledger ids by code. */
const L: Record<string, string> = {};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T06:00:00Z`) });
  process.env.EMAIL_DEV_OUTBOX = "true";
  db = await createTestDatabase();
  const [dbm, provision, workspaces] = await Promise.all([import("@/lib/db"), import("@/lib/workspaces/provision"), import("@/lib/auth/workspace")]);
  // One after the other: loaded together, modules that import each other wait on each other for ever.
  billing = await import("@/lib/accounting/billing");
  notes = await import("@/lib/accounting/notes");
  alter = await import("@/lib/accounting/alter");
  txns = await import("@/lib/accounting/transactions");
  documents = await import("@/lib/accounting/invoice-document");
  recurring = await import("@/lib/accounting/recurring");
  costs = await import("@/lib/accounting/cost-splits");
  sales = await import("@/lib/accounting/sales-analysis");
  prisma = dbm.prisma;
  await prisma.platformSettings.create({ data: {} });
  await provision.ensurePermissions(prisma);
  const user = await prisma.user.create({ data: { email: "admin@inv.test", name: "Inv Admin", passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date() } });
  adminId = user.id;
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Inv Traders", code: "INV", companyName: "Inv Traders Pvt Ltd", companyEmail: "a@inv.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, user.id);
    await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: user.id, roleId: roles["Workspace Admin"], status: "ACTIVE" } });
    return workspace.id;
  }, { timeout: 60_000 });
  registration = (await prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: ws, gstin: "33AABCA1234F1ZG", legalName: "Inv Traders", constitution: "Private Limited" } })).id;
  const party = (code: string, name: string, kind: "DEBTOR" | "CREDITOR", extra: Record<string, unknown> = {}) =>
    prisma.account.create({ data: { workspaceId: ws, code, name, type: kind === "DEBTOR" ? "ASSET" : "LIABILITY", subtype: kind === "DEBTOR" ? "RECEIVABLE" : "PAYABLE", partyType: kind, ...extra } });
  await party("C-ASHA", "Asha & Co", "DEBTOR", { state: "33", address: "4 Mount Road, Chennai 600002", email: "asha@customer.test" });
  await party("C-BLR", "Bengaluru Retail", "DEBTOR", { state: "29", gstin: "29AAACB5678K1Z6", address: "45 MG Road, Bengaluru 560001" });
  await party("S-KUMAR", "Kumar Supplies", "CREDITOR", { msmeType: "MICRO", msmeActivity: "MANUFACTURING" });
  await party("S-BIG", "Big Supplies", "CREDITOR");
  for (const a of await prisma.account.findMany({ where: { workspaceId: ws }, select: { id: true, code: true } })) L[a.code] = a.id;
  ctxOf = async (userId = user.id) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const r = await workspaces.loadWorkspaceContext({ id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: false }, ws);
    if (!r.ok) throw new Error(`access ${r.error}`);
    return { ...r.ctx, meta: { ip: "127.0.0.1", userAgent: "vitest" } };
  };
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

const invoice = (o: Partial<BillInput> & { items: BillInput["items"] }): BillInput => ({
  party: L["C-ASHA"], account: L["INC-SALES"], date: "2026-12-05", due: "2026-12-20", payment: false, taxAccount: L["TAX-OUTPUT"], rate: "0", gst: "local", reference: "", registration, place: "33", requestId: randomUUID(), ...o,
});
/** Credit-positive amounts posted to each ledger code by a voucher. */
async function posted(transactionId: string) {
  const t = await prisma.transaction.findUniqueOrThrow({ where: { id: transactionId }, include: { journalEntry: { include: { lines: { include: { account: { select: { code: true } } } } } } } });
  const out: Record<string, number> = {};
  for (const l of t.journalEntry!.lines) out[l.account.code] = Number(((out[l.account.code] ?? 0) + Number(l.credit) - Number(l.debit)).toFixed(2));
  return out;
}

describe("several sales ledgers on one invoice", () => {
  let id = "";
  const items: BillInput["items"] = [
    { name: "Cabinet", qty: "1", price: "1000", hsn: "9403", gstRate: "18" },
    { name: "Fitting", qty: "1", price: "400", hsn: "998719", gstRate: "18", account: "" },
  ];

  it("books each line to its own ledger", async () => {
    items[1].account = L["INC-SERVICE"];
    const t = await billing.saveBill(await ctxOf(), invoice({ items }));
    id = t.id;
    expect(await posted(id)).toEqual({ "C-ASHA": -1652, "INC-SALES": 1000, "INC-SERVICE": 400, "TAX-OUTPUT": 252 });
    await expect(billing.saveBill(await ctxOf(), invoice({ items: [{ ...items[0], account: L["EXP-RENT"] }] }))).rejects.toThrow(/Line 1: choose an income ledger/);
  });

  it("takes a credit note off the ledger that earned it", async () => {
    const note = await notes.saveNote(await ctxOf(), { against: id, reference: "", date: "2026-12-06", reason: "DISCOUNT", account: L["INC-SALES"], taxAccount: L["TAX-OUTPUT"], items: [{ name: "Fitting", qty: "1", price: "100", gstRate: "18", hsn: "998719", account: L["INC-SERVICE"] }], requestId: randomUUID() });
    expect(await posted(note.id)).toEqual({ "C-ASHA": 118, "INC-SERVICE": -100, "TAX-OUTPUT": -18 });
  });

  it("opens in the form with its ledgers, and can move a line to another", async () => {
    const other = await billing.saveBill(await ctxOf(), invoice({ items }));
    const values = (await alter.billAlterValues(await ctxOf(), other.id))!;
    expect([values.account, ...values.lines.map((l) => l.account)]).toEqual([L["INC-SALES"], "", L["INC-SERVICE"]]);
    await alter.alterBill(await ctxOf(), other.id, invoice({ reference: other.invoiceNumber!, items: [items[0], { ...items[1], account: L["INC-OTHER"] }] }), "Wrong ledger", values.version);
    expect(await posted(other.id)).toEqual({ "C-ASHA": -1652, "INC-SALES": 1000, "INC-OTHER": 400, "TAX-OUTPUT": 252 });
    await txns.reverseTransaction(await ctxOf(), other.id, "Test", "2026-12-07");
  });
});

describe("a delivery address", () => {
  it("goes from the order to the invoice, its print and its history", async () => {
    const trade = await import("@/lib/accounting/trade-documents");
    const ctx = await ctxOf();
    const line = { name: "Cabinet", qty: "2", price: "500", hsn: "9403", gstRate: "18" };
    const where = { shipToName: "Kochi Branch", shipToAddress: "7 Beach Road, Kochi 682001", shipToState: "32", shipToGstin: "" };
    await expect(trade.saveTradeDocument(ctx, { kind: "SALES_ORDER", party: L["C-BLR"], date: "2026-12-08", gst: "interstate", registration, place: "29", items: [line], requestId: randomUUID(), ...where, shipToState: "" })).rejects.toThrow(/Choose the state/);
    const order = await trade.saveTradeDocument(ctx, { kind: "SALES_ORDER", party: L["C-BLR"], date: "2026-12-08", gst: "interstate", registration, place: "29", items: [line], requestId: randomUUID(), ...where });
    const next = (await trade.prefillFrom(ctx, order.id, "SALES"))!;
    if ("problem" in next) throw new Error(next.problem);
    expect(next.prefill.shipTo).toEqual({ name: "Kochi Branch", address: "7 Beach Road, Kochi 682001", state: "32", gstin: "" });

    const t = await billing.saveBill(ctx, invoice({ party: L["C-BLR"], gst: "interstate", place: "29", partyGstin: "29AAACB5678K1Z6", items: [line], ...where }));
    const doc = (await documents.loadInvoiceDocument(ctx, t.id))!;
    expect(doc.shipTo).toEqual({ name: "Kochi Branch", gstin: null, address: "7 Beach Road, Kochi 682001", state: { code: "32", name: "Kerala" } });
    // The tax still follows the customer's state.
    expect(doc.placeOfSupply?.code).toBe("29");

    const values = (await alter.billAlterValues(ctx, t.id))!;
    expect(values.shipTo?.name).toBe("Kochi Branch");
    await alter.alterBill(ctx, t.id, invoice({ reference: t.invoiceNumber!, party: L["C-BLR"], gst: "interstate", place: "29", partyGstin: "29AAACB5678K1Z6", items: [line] }), "Delivered to them after all", values.version);
    expect((await documents.loadInvoiceDocument(ctx, t.id))!.shipTo).toBeNull();
    const [version] = await alter.versionHistory(ws, t.id);
    expect(JSON.stringify(version)).toMatch(/Kochi Branch, 7 Beach Road, Kochi 682001, Kerala/);
  });
});

describe("recurring invoices", () => {
  let first = "";
  let id = "";
  const settings = { name: "Monthly support", occurrences: 4, endDate: null, autoCreate: true, emailEach: true, overLimit: false, dueDays: 10, items: [{ name: "Support for {month}", qty: "1", price: "2000", discount: "" }] };
  const row = () => prisma.recurringInvoice.findUniqueOrThrow({ where: { id }, include: { runs: { orderBy: { index: "asc" }, include: { transaction: true } } } });

  it("repeats an invoice on each date that has passed, with the month filled in, and emails it", async () => {
    const ctx = await ctxOf();
    first = (await billing.saveBill(ctx, invoice({ date: "2026-10-01", due: "2026-10-11", account: L["INC-SERVICE"], items: [{ name: "Support", qty: "1", price: "2000", hsn: "998313", gstRate: "18" }] }))).id;
    await expect(recurring.createRecurring(ctx, first, { ...settings, frequency: "MONTHLY", firstDate: "2024-01-01" })).rejects.toThrow(/more than a year ago/);
    id = (await recurring.createRecurring(ctx, first, { ...settings, frequency: "MONTHLY", firstDate: "2026-11-01" })).id;
    expect(await recurring.dueRecurringCount(ws, TODAY)).toBe(1);
    const r = await recurring.createDueInvoices(ctx);
    expect([r.made.length, r.problems.length, r.more]).toEqual([2, 0, false]);
    const now = await row();
    expect(now.runs.map((x) => [x.outcome, x.dueDate.toISOString().slice(0, 10), x.transaction?.amount.toFixed(2), x.transaction?.date.toISOString().slice(0, 10)])).toEqual([["CREATED", "2026-11-01", "2360.00", "2026-11-01"], ["CREATED", "2026-12-01", "2360.00", "2026-12-01"]]);
    expect(now.nextDate?.toISOString().slice(0, 10)).toBe("2027-01-01");
    const lines = await prisma.invoiceLine.findMany({ where: { transactionId: { in: now.runs.map((x) => x.transactionId!) } }, orderBy: { transaction: { date: "asc" } } });
    expect(lines.map((l) => l.description)).toEqual(["Support for November 2026", "Support for December 2026"]);
    // Emailed or not, the outcome is on the run.
    expect(now.runs.every((x) => /mail/.test(x.note ?? ""))).toBe(true);
    // Nothing more is due, however often it is asked.
    expect((await recurring.createDueInvoices(ctx)).made).toEqual([]);
  });

  it("passes over a date, and ends after the last invoice", async () => {
    const ctx = await ctxOf();
    await expect(recurring.skipRecurring(ctx, id, "2026-12-01")).rejects.toThrow(/already done/);
    await recurring.skipRecurring(ctx, id, "2027-01-01");
    expect(await row()).toMatchObject({ nextIndex: 3, status: "ACTIVE" });
    vi.setSystemTime(new Date("2027-02-02T06:00:00Z"));
    try {
      expect((await recurring.createDueInvoices(ctx, id)).made).toHaveLength(1);
      const end = await row();
      expect([end.status, end.nextDate, end.runs.length]).toEqual(["ENDED", null, 4]);
      await expect(recurring.setRecurringStatus(ctx, id, "ACTIVE")).rejects.toThrow(/has ended/);
    } finally {
      vi.setSystemTime(new Date(`${TODAY}T06:00:00Z`));
    }
    await txns.reverseTransaction(ctx, (await row()).runs[3].transactionId!, "Test", "2027-02-02");
  });

  it("stops at a problem, says why, and carries on once it is fixed", async () => {
    const ctx = await ctxOf();
    const next = await recurring.createRecurring(ctx, first, { ...settings, name: "Hosting", emailEach: false, autoCreate: true, occurrences: null, frequency: "MONTHLY", firstDate: "2026-12-10" });
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { closedThrough: day("2026-12-15") } });
    expect((await recurring.createDueInvoices(ctx, next.id)).problems).toEqual([{ name: "Hosting", message: expect.stringMatching(/closed through .*Skip this date, or reopen/) }]);
    expect(await prisma.recurringInvoice.findUniqueOrThrow({ where: { id: next.id } })).toMatchObject({ nextIndex: 0, lastError: expect.stringMatching(/closed/) });
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { closedThrough: null } });

    // The daily run makes it as the person who saved it.
    const daily = await recurring.runRecurringInvoices(new Date());
    expect(daily).toEqual([{ workspace: "Inv Traders", made: 1, problems: 0 }]);
    const run = await prisma.recurringInvoiceRun.findFirstOrThrow({ where: { recurringId: next.id }, include: { transaction: true } });
    expect([run.actorName, run.transaction?.createdById]).toEqual(["Daily run, as Inv Admin", adminId]);
    expect(await prisma.recurringInvoice.findUniqueOrThrow({ where: { id: next.id } })).toMatchObject({ nextIndex: 1, lastError: null });

    // Someone who has left can't have invoices made in their name.
    await prisma.recurringInvoice.update({ where: { id: next.id }, data: { nextIndex: 0, nextDate: day("2026-12-10") } });
    await prisma.recurringInvoiceRun.deleteMany({ where: { recurringId: next.id } });
    await prisma.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: adminId }, data: { status: "DISABLED" } });
    expect(await recurring.runRecurringInvoices(new Date())).toEqual([{ workspace: "Inv Traders", made: 0, problems: 1 }]);
    await prisma.workspaceMembership.updateMany({ where: { workspaceId: ws, userId: adminId }, data: { status: "ACTIVE" } });
    expect((await prisma.recurringInvoice.findUniqueOrThrow({ where: { id: next.id } })).lastError).toMatch(/can no longer create invoices/);
    await recurring.setRecurringStatus(ctx, next.id, "PAUSED");
    expect((await recurring.createDueInvoices(ctx)).made).toEqual([]);
    await recurring.setRecurringStatus(ctx, next.id, "ACTIVE");
  });

  it("won't repeat what can't be repeated, and a restored copy waits to be started", async () => {
    const ctx = await ctxOf();
    const receipt = await billing.saveBill(ctx, invoice({ payment: true, account: L["BANK-PRIMARY"], date: "2026-12-20", gst: "none", taxAccount: "", registration: undefined, place: undefined, items: [{ name: "Receipt", qty: "1", price: "500" }], bills: [] }));
    expect(await recurring.repeatable(ctx, receipt.id)).toEqual({ problem: "Only sales invoices made in Billing can be repeated." });
    const backup = await import("@/lib/workspaces/backup");
    const copy = await prisma.$transaction(async (tx) => backup.restoreBackup(tx, backup.unpackBackup(backup.packBackup(await backup.collectBackup(tx, ws, { name: "Inv Admin", email: null }))), { name: "Copy", code: "INVCOPY", actorId: adminId }), { timeout: 60_000 });
    const rows = await prisma.recurringInvoice.findMany({ where: { workspaceId: copy.workspaceId }, orderBy: { name: "asc" } });
    expect(rows.map((r) => [r.name, r.status])).toEqual([["Hosting", "PAUSED"], ["Monthly support", "ENDED"]]);
    expect(rows[0].partyId).not.toBe(L["C-ASHA"]);
    expect((rows[0].template as { party: string }).party).toBe(rows[0].partyId);
    expect((await recurring.runRecurringInvoices(new Date())).map((r) => r.workspace)).toEqual(["Inv Traders"]);
  });
});

describe("cost centres within a voucher", () => {
  let id = "";
  const centre: Record<string, string> = {};
  const totals = async () => Object.fromEntries((await costs.costTotals(ws, "Cost centre", day("2026-12-01"), day("2026-12-31"))).filter((r) => r.accountId === L["EXP-RENT"]).map((r) => [Object.keys(centre).find((k) => centre[k] === r.dimensionId) ?? "none", Number(r.amount)]));

  it("splits a ledger over several, with the rest left where the voucher is", async () => {
    const ctx = await ctxOf();
    for (const name of ["Factory", "Office", "Shop"]) centre[name] = (await prisma.reportingDimension.create({ data: { id: randomUUID(), workspaceId: ws, kind: "Cost centre", name } })).id;
    id = (await txns.createTransaction(ctx, { type: "JOURNAL", date: "2026-12-10", description: "Rent", lines: [{ accountId: L["EXP-RENT"], debit: "1000", credit: "0" }, { accountId: L["BANK-PRIMARY"], debit: "0", credit: "1000" }] }, { source: "MANUAL", intent: "post" } as never)).id;
    const share = (name: string, amount: string) => ({ accountId: L["EXP-RENT"], dimensionId: centre[name], amount });
    await expect(costs.saveCostAssignment(ctx, id, { kind: "Cost centre", whole: null, splits: [share("Factory", "700"), share("Office", "400")] })).rejects.toThrow(/1100.00 is split, but this voucher has only 1000.00/);
    await expect(costs.saveCostAssignment(ctx, id, { kind: "Cost centre", whole: null, splits: [{ ...share("Factory", "1"), accountId: L["BANK-PRIMARY"] }] })).rejects.toThrow(/income and expense ledgers/);
    await costs.saveCostAssignment(ctx, id, { kind: "Cost centre", whole: centre.Shop, splits: [share("Factory", "600"), share("Office", "300")] });
    expect(await totals()).toEqual({ Factory: 600, Office: 300, Shop: 100 });
    expect((await costs.loadCostAssignment(ws, id))!.splits).toHaveLength(2);
    expect((await costs.costVouchers(ws, "Cost centre", centre.Office, day("2026-12-01"), day("2026-12-31"))).map((v) => v.expenses)).toEqual(["300.00"]);
  });

  it("keeps the shares when the voucher is altered, and nets to nothing when it is reversed", async () => {
    const ctx = await ctxOf();
    await alter.alterVoucher(ctx, id, { type: "JOURNAL", date: "2026-12-10", description: "Rent", lines: [{ accountId: L["EXP-RENT"], debit: "2000", credit: "0" }, { accountId: L["BANK-PRIMARY"], debit: "0", credit: "2000" }] }, "Rent went up");
    expect(await totals()).toEqual({ Factory: 1200, Office: 600, Shop: 200 });
    await txns.reverseTransaction(ctx, id, "Cancelled", "2026-12-11");
    expect(Object.values(await totals()).every((v) => v === 0)).toBe(true);
  });
});

describe("sales and profit", () => {
  it("shows what each item and customer made, less returns", async () => {
    const ctx = await ctxOf();
    const stock = await import("@/lib/accounting/stock");
    const lamp = await stock.saveStockItem(ctx, { name: "Lamp", unit: "NOS", gstRate: "0", valuation: "FIFO", newGroup: "Lights" });
    const plain = { gst: "none" as const, taxAccount: "", registration: undefined, place: undefined };
    const bill = (date: string, qty: string, price: string, party: string, reference: string) => billing.saveBill(ctx, invoice({ ...plain, party, account: L["EXP-OFFICE"], date, due: date, reference, items: [{ name: "Lamp", qty, price, stockItem: lamp.id }] }));
    await bill("2026-08-01", "10", "100", L["S-KUMAR"], "K-1");
    await bill("2026-08-02", "10", "120", L["S-BIG"], "B-1");
    const a = await billing.saveBill(ctx, invoice({ ...plain, date: "2026-08-10", due: "2026-08-10", items: [{ name: "Lamp", qty: "12", price: "150", stockItem: lamp.id }, { name: "Installation", qty: "1", price: "300" }] }));
    const b = await billing.saveBill(ctx, invoice({ ...plain, party: L["C-BLR"], date: "2026-08-12", due: "2026-08-12", items: [{ name: "Lamp", qty: "2", price: "200", stockItem: lamp.id }] }));
    await notes.saveNote(ctx, { against: a.id, reference: "", date: "2026-08-15", reason: "RETURN", account: L["INC-SALES"], taxAccount: "", items: [{ name: "Lamp", qty: "2", price: "150", gstRate: "0", stockItem: lamp.id }], requestId: randomUUID() });
    const lines = await sales.saleLines(ws, "2026-08-01", "2026-08-31");
    // 12 sold for 1,800 cost 10×100 + 2×120; two came back.
    const items = sales.salesBy(lines, "item");
    const lampRow = items.rows.find((r) => r.name === "Lamp")!;
    expect([lampRow.qty, lampRow.sales]).toEqual(["12", "1900.00"]);
    const [opening, closing] = [0, Number((await stock.stockValuesOn(ws, ["2026-08-31"]))!.get("2026-08-31")!)];
    expect(Number(lampRow.cost)).toBeCloseTo(opening + 2200 - closing, 2);
    const customers = sales.salesBy(lines, "customer");
    expect(customers.rows.map((r) => [r.name, r.sales])).toEqual([["Asha & Co", "1800.00"], ["Bengaluru Retail", "400.00"]]);
    expect(customers.total).toEqual(items.total);
    expect(sales.salesBy(lines, "group").rows.map((r) => r.name).sort()).toEqual(["Lights", "Services and other items"]);

    await txns.reverseTransaction(ctx, b.id, "Cancelled", "2026-09-01");
    expect(sales.salesBy(await sales.saleLines(ws, "2026-08-01", "2026-08-31"), "customer").rows.find((r) => r.name === "Bengaluru Retail")!.sales).toBe("400.00");
    const september = sales.salesBy(await sales.saleLines(ws, "2026-09-01", "2026-09-30"), "customer").rows;
    expect(september.map((r) => [r.name, r.sales])).toEqual([["Bengaluru Retail", "-400.00"]]);
  });
});

describe("last year and Schedule III", () => {
  it("sets last year beside this year in the statements", async () => {
    const ctx = await ctxOf();
    await billing.saveBill(ctx, invoice({ gst: "none", taxAccount: "", registration: undefined, place: undefined, date: "2025-12-10", due: "2025-12-31", items: [{ name: "Old work", qty: "1", price: "700" }] }));
    const { loadReport } = await import("@/lib/dashboard/report-data");
    const args = { period: "custom", from: "2026-12-01", to: "2026-12-31" };
    const pl = await loadReport(ctx, "profit-and-loss", { ...args, compare: true } as Parameters<typeof loadReport>[2]);
    if (pl.slug !== "profit-and-loss") throw new Error("wrong report");
    expect([pl.previous?.from, pl.previous?.to, pl.previous?.totalIncome]).toEqual(["2025-12-01", "2025-12-31", "700.00"]);
    const alone = await loadReport(ctx, "profit-and-loss", args as Parameters<typeof loadReport>[2]);
    expect("previous" in alone && alone.previous).toBeNull();
    const bs = await loadReport(ctx, "balance-sheet", { asOf: "2026-02-28", compare: true } as Parameters<typeof loadReport>[2]);
    if (bs.slug !== "balance-sheet") throw new Error("wrong report");
    expect([bs.previous?.asOf, bs.data.totalAssets, bs.previous?.totalAssets]).toEqual(["2025-02-28", "700.00", "0.00"]);
  });

  it("puts every ledger under a heading, and both sides agree", async () => {
    const ctx = await ctxOf();
    const report = await import("@/lib/accounting/schedule-iii-report");
    const { headTotal, BALANCE_SHEET_FACE } = await import("@/lib/accounting/schedule-iii");
    const { balanceSheet, profitAndLoss } = await import("@/lib/accounting/reports");
    // An overpaid supplier is an advance, not a payable.
    await billing.saveBill(ctx, invoice({ gst: "none", taxAccount: "", registration: undefined, place: undefined, payment: true, party: L["S-BIG"], account: L["BANK-PRIMARY"], date: "2026-12-20", items: [{ name: "Payment", qty: "1", price: "1500" }], bills: [{ ref: "B-1", amount: "1200" }] }));
    const r = await report.scheduleThree(ctx, null, TODAY);
    expect([r.label.includes("2026"), r.partYear, r.years.map((y) => y.startYear)]).toEqual([true, true, [2026, 2025]]);
    const [funds, assets] = BALANCE_SHEET_FACE.flatMap((l) => (l.kind === "total" && l.grand ? [l] : []));
    for (const y of [r.now, r.last]) expect(headTotal(y.totals, funds.heads).toFixed(2)).toBe(headTotal(y.totals, assets.heads).toFixed(2));
    expect(r.now.steps.profit.toFixed(2)).toBe((await profitAndLoss(ws, "2026-04-01", TODAY)).netProfit);
    expect(r.last.steps.income.toFixed(2)).toBe("700.00");
    expect(r.now.notes.get("ST_LOANS_ADVANCES")?.map((n) => [n.name, n.amount.toFixed(2)])).toContainEqual(["Big Supplies (advance to supplier)", "300.00"]);
    // The bank is overdrawn, so it is a borrowing.
    expect(r.now.notes.get("ST_BORROWINGS")?.map((n) => n.name)).toEqual(["Primary Bank Account (overdrawn)"]);
    expect([r.now.msmeDues.toFixed(2), r.now.payables.map((p) => [p.label, p.total.toFixed(2), p.ages[1].toFixed(2)])]).toEqual(["1000.00", [["Micro and small enterprises", "1000.00", "1000.00"], ["Others", "0.00", "0.00"]]]);
    const receivable = r.now.receivables[0];
    expect(receivable.ages.reduce((s, x) => s.plus(x), receivable.loose).toFixed(2)).toBe(receivable.total.toFixed(2));
    expect(receivable.total.toFixed(2)).toBe(headTotal(r.now.totals, ["TRADE_RECEIVABLES"]).toFixed(2));
    // ₹700 due on 31 December 2025 is six months to a year old by now; the ₹500 receipt isn't against a bill.
    expect([receivable.ages[2].toFixed(2), receivable.loose.toFixed(2)]).toEqual(["700.00", "-500.00"]);
    expect((await balanceSheet(ws, TODAY)).balanced).toBe(true);
  });

  it("moves a ledger to the heading chosen for it, and works out earnings per share", async () => {
    const ctx = await ctxOf();
    const report = await import("@/lib/accounting/schedule-iii-report");
    await expect(report.saveHeadings(ctx, { heads: { [L["INC-OTHER"]]: "PPE" }, shareCount: "" })).rejects.toThrow(/Other Income can't go under that heading/);
    await expect(report.saveHeadings(ctx, { heads: {}, shareCount: "ten" })).rejects.toThrow(/whole number/);
    await report.saveHeadings(ctx, { heads: { [L["INC-SERVICE"]]: "OTHER_INCOME" }, shareCount: "1000" });
    const r = await report.scheduleThree(await ctxOf(), 2026, TODAY);
    expect(r.now.notes.get("OTHER_INCOME")?.map((n) => n.name)).toContain("Service Revenue");
    expect(report.perShare(r.now.steps.profit, r.shareCount)).toBe(r.now.steps.profit.div(1000).toFixed(2));
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { workspaceId: ws, action: "SCHEDULE_HEADINGS_CHANGED" } });
    expect(event.after).toEqual({ shares: "1000", headings: ["Service Revenue: OTHER_INCOME"] });
    await report.saveHeadings(ctx, { heads: { [L["INC-SERVICE"]]: "" }, shareCount: "1000" });
    expect((await prisma.account.findUniqueOrThrow({ where: { id: L["INC-SERVICE"] } })).scheduleHead).toBeNull();
  });
});
