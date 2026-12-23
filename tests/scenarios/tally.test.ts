/**
 * Moving a company's books from Tally: masters, opening bills and vouchers from the XML export, and what they
 * come to here. Runs on its own fresh PostgreSQL database, like the other scenarios.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readTallyNow, type TallyVoucher } from "@/lib/import/tally/file";
import { TALLY_MASTERS, TALLY_VOUCHERS } from "../fixtures/tally";
import { createTestDatabase } from "./test-db";

type Ctx = import("@/lib/accounting/transactions").ServiceCtx;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let masters: typeof import("@/lib/import/tally/masters");
let vouchers: typeof import("@/lib/import/tally/vouchers");
let excel: typeof import("@/lib/import/masters");
let ctxOf: () => Promise<Ctx>;
let ws = "";
const file = readTallyNow([{ name: "Master.xml", text: TALLY_MASTERS }, { name: "DayBook.xml", text: TALLY_VOUCHERS }]);
const FILE = "Master.xml, DayBook.xml";
const OPENING = "2026-04-01";

beforeAll(async () => {
  process.env.EMAIL_DEV_OUTBOX = "true";
  db = await createTestDatabase();
  const [dbm, provision, workspaces] = await Promise.all([import("@/lib/db"), import("@/lib/workspaces/provision"), import("@/lib/auth/workspace")]);
  // One after the other: loaded together, modules that import each other wait on each other for ever.
  excel = await import("@/lib/import/masters");
  masters = await import("@/lib/import/tally/masters");
  vouchers = await import("@/lib/import/tally/vouchers");
  prisma = dbm.prisma;
  await prisma.platformSettings.create({ data: {} });
  await provision.ensurePermissions(prisma);
  const user = await prisma.user.create({ data: { email: "admin@rao.test", name: "Rao Admin", passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date() } });
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Rao & Sons", code: "RAO", companyName: "Rao & Sons", companyEmail: "a@rao.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, user.id);
    await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: user.id, roleId: roles["Workspace Admin"], status: "ACTIVE" } });
    return workspace.id;
  }, { timeout: 60_000 });
  await prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: ws, gstin: "33AABCA1234F1ZG", legalName: "Rao & Sons", constitution: "Partnership" } });
  ctxOf = async () => {
    const r = await workspaces.loadWorkspaceContext({ id: user.id, seq: user.seq, email: user.email, name: user.name, platformRole: user.platformRole, status: user.status, mfaEnabled: false }, ws);
    if (!r.ok) throw new Error(`access ${r.error}`);
    return { ...r.ctx, meta: { ip: "127.0.0.1", userAgent: "vitest" } };
  };
}, 180_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

const account = (name: string) => prisma.account.findFirstOrThrow({ where: { workspaceId: ws, name } });
/** Debit-positive balance of a ledger. */
async function balance(name: string) {
  const s = await prisma.journalLine.aggregate({ where: { workspaceId: ws, account: { name } }, _sum: { debit: true, credit: true } });
  return (Number(s._sum.debit ?? 0) - Number(s._sum.credit ?? 0)).toFixed(2);
}
async function openRefs(name: string, asOf: string) {
  const { openBills, billTransaction } = await import("@/lib/accounting/bill-balances");
  const rows = await prisma.billAllocation.findMany({ where: { workspaceId: ws, accountId: (await account(name)).id }, include: { transaction: billTransaction } });
  return Object.fromEntries(openBills(rows, new Date(`${asOf}T00:00:00Z`)).map((b) => [b.refNo, b.pending.toFixed(2)]));
}
const voucher = (number: string) => prisma.transaction.findFirstOrThrow({ where: { workspaceId: ws, OR: [{ invoiceNumber: number }, { description: { contains: ` ${number} · ` } }] }, include: { invoiceLines: { orderBy: { lineNo: "asc" } }, billAllocations: true, journalEntry: { include: { lines: true } } } });

describe("masters", () => {
  const input = (mode: "check" | "import") => ({ mode, fileName: FILE, openingDate: OPENING, groups: file.groups, ledgers: file.ledgers, profit: file.profit });

  it("checks without saving anything", async () => {
    const ctx = await ctxOf();
    const before = await prisma.account.count({ where: { workspaceId: ws } });
    expect(await masters.tallyGroups(ctx, { mode: "check", fileName: FILE, groups: file.groups })).toMatchObject({ created: 1, names: ["Chennai Customers"] });
    const r = await masters.tallyLedgers(ctx, input("check"));
    expect(r.rows.filter((x) => x.status === "error")).toEqual([]);
    expect(r.bills).toBe(3);
    const asha = r.rows.find((x) => x.name === "Asha & Co")!;
    expect(asha.detail).toContain("2 unpaid bills");
    expect(asha.messages.join(" ")).toMatch(/Email “not an email” isn't valid/);
    expect(await prisma.account.count({ where: { workspaceId: ws } })).toBe(before);
  });

  it("creates groups, ledgers, opening balances and opening bills", async () => {
    const ctx = await ctxOf();
    await masters.tallyGroups(ctx, { mode: "import", fileName: FILE, groups: file.groups });
    const r = await masters.tallyLedgers(ctx, input("import"));
    expect(r.counts.error).toBe(0);
    const asha = await prisma.account.findFirstOrThrow({ where: { workspaceId: ws, name: "Asha & Co" }, include: { group: true } });
    expect(asha).toMatchObject({ type: "ASSET", partyType: "DEBTOR", creditDays: 30, gstin: "33AAPFU0939F1Z2", state: "33", email: null });
    expect(asha.group?.name).toBe("Chennai Customers");
    expect([await balance("Asha & Co"), await balance("Bharat Traders"), await balance("HDFC Bank"), await balance("Retained Earnings")]).toEqual(["15000.00", "-8000.00", "50000.00", "-20000.00"]);
    expect(await openRefs("Asha & Co", OPENING)).toEqual({ "OLD-1": "10000.00", "OLD-2": "5000.00" });
    expect(await openRefs("Bharat Traders", OPENING)).toEqual({ "BT-77": "8000.00" });
  });

  it("creates godowns and stock items, and the opening balances then agree", async () => {
    const ctx = await ctxOf();
    const r = await masters.tallyItems(ctx, { mode: "import", fileName: FILE, openingDate: OPENING, godowns: file.godowns, items: file.items });
    expect(r).toMatchObject({ created: 1, counts: { error: 0 } });
    const bolt = await prisma.stockItem.findFirstOrThrow({ where: { workspaceId: ws, name: "Steel Bolt" } });
    expect([bolt.unit, bolt.hsnCode, bolt.gstRate.toString(), bolt.sku]).toEqual(["NOS", "7318", "18", "SB-1"]);
    const difference = await prisma.journalLine.aggregate({ where: { workspaceId: ws, account: { subtype: "OPENING_BALANCE" } }, _sum: { debit: true, credit: true } });
    expect(Number(difference._sum.debit ?? 0) - Number(difference._sum.credit ?? 0)).toBe(0);
  });

  it("changes nothing when it runs again", async () => {
    const ctx = await ctxOf();
    const r = await masters.tallyLedgers(ctx, input("import"));
    expect(r).toMatchObject({ created: 0, openings: 0, bills: 0 });
    expect(await openRefs("Asha & Co", OPENING)).toEqual({ "OLD-1": "10000.00", "OLD-2": "5000.00" });
    expect((await masters.tallyItems(ctx, { mode: "import", fileName: FILE, openingDate: OPENING, godowns: file.godowns, items: file.items })).created).toBe(0);
  });
});

describe("vouchers", () => {
  const send = async (mode: "check" | "import", list: TallyVoucher[] = file.vouchers, jobId?: string) => vouchers.tallyVouchers(await ctxOf(), { mode, fileName: FILE, heads: file.heads, vouchers: list, jobId, total: list.length });

  it("checks them, and names what is missing", async () => {
    expect(await send("check")).toMatchObject({ created: 9, exists: 0, errors: [] });
    const [first] = file.vouchers;
    const bad = await send("check", [{ ...first, id: "x1", lines: first.lines.map((l, i) => (i ? l : { ...l, ledger: "Nobody" })) }, { ...first, id: "x2", lines: first.lines.slice(1) }]);
    expect(bad.errors.map((e) => e.message)).toEqual([expect.stringMatching(/no ledger called “Nobody”/), expect.stringMatching(/differ by 1180\.00/)]);
    expect(await prisma.transaction.count({ where: { workspaceId: ws } })).toBe(0);
  });

  it("imports them posted, in batches, beside one that can't be", async () => {
    const [first] = file.vouchers;
    const a = await send("import", [...file.vouchers.slice(0, 4), { ...first, id: "x1", number: "BAD", lines: first.lines.slice(1) }]);
    expect(a).toMatchObject({ created: 4, errors: [expect.objectContaining({ number: "BAD" })] });
    const b = await send("import", file.vouchers.slice(4), a.jobId!);
    expect(b).toMatchObject({ created: 5, errors: [], jobId: a.jobId });
    await vouchers.finishTallyVouchers(await ctxOf(), { jobId: a.jobId!, skipped: file.skipped });
    const job = await prisma.importJob.findUniqueOrThrow({ where: { id: a.jobId! } });
    expect(job).toMatchObject({ status: "COMPLETED", importedCount: 9, errorCount: 1 });
    expect(await prisma.transaction.count({ where: { workspaceId: ws, status: "POSTED", source: "IMPORT" } })).toBe(8);
  });

  it("matches Tally's closing balances, ledger by ledger", async () => {
    expect([await balance("Asha & Co"), await balance("Bharat Traders"), await balance("HDFC Bank"), await balance("Cash"), await balance("Sales")]).toEqual(["4854.00", "-7200.00", "58180.00", "7675.00", "-1300.00"]);
    const sums = file.ledgers.map((l) => ({ name: l.name, amount: (Number(l.opening) + file.vouchers.flatMap((v) => v.lines).filter((x) => x.ledger === l.name).reduce((s, x) => s + Number(x.amount), 0)).toFixed(2) }));
    expect(await masters.tallyBalances(await ctxOf(), { asOf: "2026-04-30", rows: [...sums, { name: "Not here", amount: "5.00" }] })).toEqual({ same: sums.length, more: 0, different: [{ id: null, name: "Not here", file: "5.00", here: "" }] });
    const reports = await import("@/lib/accounting/reports");
    expect((await reports.balanceSheet(ws, "2026-04-30")).balanced).toBe(true);
  });

  it("keeps bill balances as Tally shows them, with the advance used up", async () => {
    expect(await openRefs("Asha & Co", "2026-04-30")).toEqual({ "OLD-2": "4764.00", "S/2": "90.00" });
    expect(await openRefs("Bharat Traders", "2026-04-30")).toEqual({ "BT-77": "5000.00", "BT-101": "2200.00" });
    const use = await prisma.advanceAdjustment.findMany({ where: { workspaceId: ws } });
    expect(use).toEqual([expect.objectContaining({ invoiceId: (await voucher("S/2")).id, advanceId: (await voucher("R/2")).id })]);
  });

  it("saves invoices with GST, items and parties", async () => {
    const sale = await voucher("S/1");
    expect(sale).toMatchObject({ voucherType: "SALES", type: "JOURNAL", partyName: "Asha & Co", partyGstin: "33AAPFU0939F1Z2", placeOfSupply: "33", source: "IMPORT" });
    expect([sale.amount, sale.taxableAmount, sale.cgstAmount, sale.sgstAmount, sale.igstAmount].map((x) => Number(x))).toEqual([1180, 1000, 90, 90, 0]);
    expect([sale.description, sale.notes]).toEqual(["Sales invoice S/1 · Asha & Co", "Bolts for site <A>"]);
    expect(sale.invoiceLines).toEqual([expect.objectContaining({ description: "Steel Bolt", unit: "NOS", hsnCode: "7318" })]);
    expect([sale.invoiceLines[0].quantity, sale.invoiceLines[0].rate, sale.invoiceLines[0].gstRate].map(Number)).toEqual([10, 100, 18]);
    expect(await prisma.gstB2bInvoice.count({ where: { workspaceId: ws } })).toBe(2);
    const bill = await voucher("BT-101");
    expect([bill.voucherType, bill.invoiceDate?.toISOString().slice(0, 10)]).toEqual(["PURCHASE", "2026-04-04"]);
    const note = await voucher("CN/1");
    expect([note.voucherType, note.noteReason, Number(note.taxableAmount)]).toEqual(["CREDIT_NOTE", "RETURN", 200]);
    const receipt = await voucher("R/1");
    expect(receipt.reference).toBe("Chq 000123");
    const bank = (await account("HDFC Bank")).id;
    expect(receipt.journalEntry!.lines.find((l) => l.accountId === bank)!.reconciledAt?.toISOString().slice(0, 10)).toBe("2026-04-15");
  });

  it("moves stock", async () => {
    const stock = await import("@/lib/accounting/stock");
    const { rows } = await stock.stockSummary(ws, OPENING, "2026-04-30");
    expect(Number(rows.find((r) => r.name === "Steel Bolt")!.closing.qty)).toBe(127);
    const j = await prisma.stockJournal.findMany({ where: { workspaceId: ws }, include: { lines: { include: { godown: true }, orderBy: { lineNo: "asc" } } } });
    expect(j.map((x) => [x.kind, x.lines.map((l) => [l.godown.name, Number(l.quantity)])])).toEqual([["TRANSFER", [["Main Location", -20], ["Shop", 20]]]]);
  });

  it("skips what is already here, and can't be altered with its bills", async () => {
    expect(await send("import")).toMatchObject({ created: 0, exists: 9, errors: [] });
    const { alterStatus } = await import("@/lib/accounting/alter");
    expect(await alterStatus(prisma, await ctxOf(), await prisma.transaction.findUniqueOrThrow({ where: { id: (await voucher("S/1")).id } }))).toEqual({ blocked: expect.stringMatching(/came from Tally/) });
  });

  it("imports go on numbering after them", async () => {
    const settings = await prisma.workspaceSettings.findUniqueOrThrow({ where: { workspaceId: ws } });
    const max = await prisma.transaction.aggregate({ where: { workspaceId: ws }, _max: { number: true } });
    expect(settings.nextTransactionNumber).toBe(max._max.number! + 1);
  });

  it("needs permission to post", async () => {
    const ctx = await ctxOf();
    const permissions = new Set(ctx.permissions);
    permissions.delete("TRANSACTION_POST");
    await expect(vouchers.tallyVouchers({ ...ctx, permissions }, { mode: "import", fileName: FILE, heads: {}, vouchers: file.vouchers })).rejects.toThrow(/permission to create and post/);
  });

  it("refuses vouchers in a closed period", async () => {
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { closedThrough: new Date("2026-04-30T00:00:00Z") } });
    const r = await send("check", file.vouchers.map((v) => ({ ...v, id: `c-${v.id}` })));
    expect([r.created, r.errors.length, r.errors[0].message]).toEqual([0, 9, expect.stringMatching(/closed through/)]);
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { closedThrough: null } });
  });
});

describe("opening bills by hand and from Excel, and one receipt for several of them", () => {
  it("saves opening bills with the ledger's opening balance", async () => {
    const ob = await import("@/lib/accounting/opening-bills");
    const ctx = await ctxOf();
    const party = await prisma.account.create({ data: { workspaceId: ws, code: "CUS-MANY", name: "Many Bills", type: "ASSET", subtype: "RECEIVABLE", partyType: "DEBTOR" } });
    const bills = [{ ref: "A-1", date: "2026-01-05", due: "", amount: "1000" }, { ref: "A-2", date: "2026-02-05", due: "2026-03-07", amount: "2000.50" }];
    expect(await ob.saveOpeningBills(ctx, party.id, { openingDate: OPENING, bills, setBalance: true })).toEqual({ count: 2, total: "3000.50" });
    expect(await ob.openingBills(ws, party.id)).toMatchObject({ openingBalance: "3000.50", onAccount: "0.00", openingDate: OPENING });
    await expect(ob.saveOpeningBills(ctx, party.id, { openingDate: OPENING, bills: [bills[0], bills[0]] })).rejects.toThrow();
    await expect(ob.saveOpeningBills(ctx, party.id, { openingDate: OPENING, bills: [{ ...bills[0], date: "2026-04-02" }] })).rejects.toThrow();
  });

  it("settles several bills with one receipt and keeps the rest on account", async () => {
    const { saveBill } = await import("@/lib/accounting/billing");
    const ctx = await ctxOf();
    const [party, bank] = [await account("Many Bills"), await account("HDFC Bank")];
    const receipt = (amount: string, bills: { ref: string; amount: string }[]) => saveBill(ctx, { party: party.id, account: bank.id, date: "2026-04-25", due: "2026-04-25", payment: true, taxAccount: "", rate: "0", reference: "", gst: "none", items: [{ name: "Receipt", qty: "1", price: amount }], bills, requestId: randomUUID() });
    await expect(receipt("2500", [{ ref: "A-1", amount: "1000.01" }])).rejects.toThrow();
    await expect(receipt("1000", [{ ref: "A-1", amount: "1000" }, { ref: "A-2", amount: "1" }])).rejects.toThrow();
    const t = await receipt("2500", [{ ref: "A-1", amount: "1000" }, { ref: "A-2", amount: "1400.50" }]);
    const rows = await prisma.billAllocation.findMany({ where: { transactionId: t.id }, orderBy: { amount: "asc" } });
    expect(rows.map((r) => [r.type, Number(r.amount)])).toEqual([["ON_ACCOUNT", 99.5], ["AGST_REF", 1000], ["AGST_REF", 1400.5]]);
    expect(await openRefs("Many Bills", "2026-04-30")).toEqual({ "A-2": "600.00" });
    expect(await balance("Many Bills")).toBe("500.50");
    // A settled opening bill can't be taken away.
    const ob = await import("@/lib/accounting/opening-bills");
    await expect(ob.saveOpeningBills(ctx, party.id, { openingDate: OPENING, bills: [] })).rejects.toThrow();
  });

  it("imports opening bills from a sheet", async () => {
    const ctx = await ctxOf();
    await prisma.account.create({ data: { workspaceId: ws, code: "SUP-XL", name: "Excel Supplier", type: "LIABILITY", subtype: "PAYABLE", partyType: "CREDITOR" } });
    const csv = "Ledger name,Bill no.,Bill date,Due date,Amount\nExcel Supplier,X-1,05-01-2026,,1500\nExcel Supplier,X-2,06-02-2026,,2500.25\nNobody,X-3,06-02-2026,,1\n";
    const input = { fileName: "bills.csv", bytes: new Uint8Array(Buffer.from(csv)), openingDate: OPENING };
    const p = await excel.previewMasters(ctx, "bills", input);
    expect(p.rows.map((r) => r.status)).toEqual(["new", "new", "error"]);
    expect((await excel.importMasters(ctx, "bills", input)).created).toBe(2);
    expect(await openRefs("Excel Supplier", OPENING)).toEqual({ "X-1": "1500.00", "X-2": "2500.25" });
  });
});
