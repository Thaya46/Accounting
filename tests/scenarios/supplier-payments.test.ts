/**
 * Milestone 24: paying many suppliers at once, approval by two people, and emailing orders and payslips. Runs on
 * its own fresh PostgreSQL database, starting on 24 December 2026. No email leaves: they are only logged.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

type Ctx = import("@/lib/accounting/transactions").ServiceCtx;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let txns: typeof import("@/lib/accounting/transactions");
let billing: typeof import("@/lib/accounting/billing");
let sb: typeof import("@/lib/accounting/salary-bank");
let sp: typeof import("@/lib/accounting/supplier-payments");
let alter: typeof import("@/lib/accounting/alter");
let queue: typeof import("@/lib/transactions/queries");
let trade: typeof import("@/lib/accounting/trade-documents");
let orders: typeof import("@/lib/accounting/order-email");
let orderDoc: typeof import("@/lib/accounting/order-document");
let pr: typeof import("@/lib/accounting/payroll");
let slips: typeof import("@/lib/accounting/payslip-email");
let admin: Ctx, maker: Ctx, first: Ctx, second: Ctx;
let ws = "", bank = "", registration = "";
const L: Record<string, string> = {};
const TODAY = "2026-12-24";
let clock = new Date(`${TODAY}T06:00:00Z`).getTime();
/** Time stands still in the tests unless moved, and what happened first matters here. */
const later = (minutes = 1) => void vi.setSystemTime((clock += minutes * 60_000));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: clock });
  db = await createTestDatabase();
  const [dbm, provision, workspaces] = await Promise.all([import("@/lib/db"), import("@/lib/workspaces/provision"), import("@/lib/auth/workspace")]);
  // One after the other: loaded together, modules that import each other wait on each other for ever.
  txns = await import("@/lib/accounting/transactions");
  billing = await import("@/lib/accounting/billing");
  sb = await import("@/lib/accounting/salary-bank");
  sp = await import("@/lib/accounting/supplier-payments");
  alter = await import("@/lib/accounting/alter");
  queue = await import("@/lib/transactions/queries");
  trade = await import("@/lib/accounting/trade-documents");
  orders = await import("@/lib/accounting/order-email");
  orderDoc = await import("@/lib/accounting/order-document");
  pr = await import("@/lib/accounting/payroll");
  slips = await import("@/lib/accounting/payslip-email");
  prisma = dbm.prisma;
  await prisma.platformSettings.create({ data: {} });
  await provision.ensurePermissions(prisma);
  const person = (name: string) => prisma.user.create({ data: { email: `${name.toLowerCase()}@supply.test`, name, passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date() } });
  const people = { Anand: await person("Anand"), Meena: await person("Meena"), Farid: await person("Farid"), Sunil: await person("Sunil") };
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Supply Works", code: "SUP", companyName: "Supply Works Pvt Ltd", companyEmail: "a@supply.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, people.Anand.id);
    const roleOf = { Anand: "Workspace Admin", Meena: "Accountant", Farid: "Approver", Sunil: "Approver" } as const;
    for (const [name, role] of Object.entries(roleOf)) await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: people[name as keyof typeof people].id, roleId: roles[role], status: "ACTIVE" } });
    return workspace.id;
  }, { timeout: 60_000 });
  const contextOf = async (id: string): Promise<Ctx> => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id } });
    const r = await workspaces.loadWorkspaceContext({ id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: false }, ws);
    if (!r.ok) throw new Error(`access ${r.error}`);
    return { ...r.ctx, meta: { ip: "127.0.0.1", userAgent: "vitest" } };
  };
  reload = async () => {
    admin = await contextOf(people.Anand.id);
    maker = await contextOf(people.Meena.id);
    first = await contextOf(people.Farid.id);
    second = await contextOf(people.Sunil.id);
  };
  await reload();
  registration = (await prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: ws, gstin: "33AABCA1234F1ZG", legalName: "Supply Works", constitution: "Private Limited" } })).id;
  bank = (await prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "BANK-PRIMARY" } })).id;
  const ledger = (code: string, name: string, extra = {}) => prisma.account.create({ data: { workspaceId: ws, code, name, type: "LIABILITY", subtype: "PAYABLE", partyType: "CREDITOR", state: "33", ...extra } });
  await ledger("S-ALPHA", "Alpha Traders", { creditDays: 30, email: "accounts@alpha.test" });
  await ledger("S-BETA", "Beta Mills", { creditDays: 30 });
  await ledger("S-GAMMA", "Gamma Papers");
  await prisma.account.create({ data: { workspaceId: ws, code: "C-RAM", name: "Ram Stores", type: "ASSET", subtype: "RECEIVABLE", partyType: "DEBTOR", state: "33" } });
  await prisma.account.create({ data: { workspaceId: ws, code: "EXP-GOODS", name: "Goods bought", type: "EXPENSE" } });
  for (const a of await prisma.account.findMany({ where: { workspaceId: ws } })) L[a.code] = a.id;
  const bill = (party: string, reference: string, price: string, date: string, due: string) =>
    billing.saveBill(admin, { party: L[party], account: L["EXP-GOODS"], date, due, payment: false, registration, place: "33", taxAccount: L["TAX-INPUT"], gst: "none", rate: "0", requestId: randomUUID(), reference, items: [{ name: "Goods", qty: "1", price, gstRate: "0" }] });
  await bill("S-ALPHA", "A-1", "10000", "2026-11-01", "2026-12-01");
  await bill("S-ALPHA", "A-2", "5000", "2026-12-10", "2027-01-09");
  await bill("S-BETA", "B-1", "40000", "2026-11-20", "2026-12-20");
  await bill("S-GAMMA", "G-1", "700", "2026-12-01", "2026-12-01");
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

let reload: () => Promise<void>;
/** Changes the approval settings and reads everyone's access again, as the next request would. */
const settings = async (data: { requireApproval?: boolean; approvalThreshold?: string | null; secondApprovalThreshold?: string | null }) => {
  await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data });
  await reload();
};
const pay = (ctx: Ctx, bills: [string, string, string][], over: Partial<Parameters<typeof sp.makeSupplierPayments>[1]> = {}) =>
  sp.makeSupplierPayments(ctx, { accountId: bank, payDate: TODAY, remarks: "", requestId: randomUUID(), bills: bills.map(([party, ref, amount]) => ({ partyId: L[party], ref, amount })), ...over });
const left = async (party: string) => Object.fromEntries((await sp.payablesView(admin)).suppliers.find((s) => s.id === L[party])?.bills.map((b) => [b.ref, b.pending]) ?? []);
const view = async (id: string, ctx = admin) => (await sp.supplierPaymentView(ctx, id))!;
const balance = async (id: string) => {
  const s = (await prisma.journalLine.aggregate({ where: { workspaceId: ws, accountId: id }, _sum: { debit: true, credit: true } }))._sum;
  return Number(s.debit ?? 0) - Number(s.credit ?? 0);
};
const ALPHA = "50100000000017", BETA = "00112233445566";

describe("suppliers' bank accounts", () => {
  it("are kept encrypted, and need the permission to manage accounts", async () => {
    await sp.saveSupplierBank(maker, { accountId: L["S-ALPHA"], holderName: "Alpha Traders", number: "5010 0000-0000 17", ifsc: "hdfc0000017", bankName: "HDFC Bank" });
    await sp.saveSupplierBank(maker, { accountId: L["S-BETA"], holderName: "Beta Mills", number: BETA, ifsc: "ICIC0000099" });
    const row = await prisma.supplierBank.findUniqueOrThrow({ where: { accountId: L["S-ALPHA"] } });
    expect([row.last4, row.ifsc, row.numberEnc.includes(ALPHA)]).toEqual(["0017", "HDFC0000017", false]);
    expect(JSON.stringify(await prisma.auditEvent.findMany({ where: { workspaceId: ws, action: "SUPPLIER_BANK_SAVED" } }))).not.toContain(ALPHA);
    await expect(sp.saveSupplierBank(first, { accountId: L["S-GAMMA"], holderName: "Gamma", number: "123456789", ifsc: "HDFC0000001" })).rejects.toThrow(/permission/);
    await expect(sp.saveSupplierBank(maker, { accountId: L["C-RAM"], holderName: "Ram", number: "123456789", ifsc: "HDFC0000001" })).rejects.toThrow(/one of your suppliers/);
  });
  it("lists what is due, and who can't be paid yet", async () => {
    const v = await sp.payablesView(maker);
    expect(v.suppliers.map((s) => [s.name, s.bills.map((b) => `${b.ref} ${b.pending} ${b.due}`), s.problem])).toEqual([
      ["Alpha Traders", ["A-1 10000.00 2026-12-01", "A-2 5000.00 2027-01-09"], null],
      ["Beta Mills", ["B-1 40000.00 2026-12-20"], null],
      ["Gamma Papers", ["G-1 700.00 2026-12-01"], "No bank details saved"],
    ]);
    expect(JSON.stringify(v)).not.toContain(ALPHA);
  });
});

describe("a payment without approval", () => {
  let id = "";
  it("makes a voucher for each supplier, once", async () => {
    const requestId = randomUUID();
    const bills: [string, string, string][] = [["S-ALPHA", "A-1", "4000"], ["S-ALPHA", "A-2", "5000"], ["S-BETA", "B-1", "10000"]];
    const a = await pay(maker, bills, { requestId });
    const b = await pay(maker, bills, { requestId });
    expect(a.id).toBe(b.id);
    expect(a.number).toBe("PR/26-27/0001");
    id = a.id;
    expect(await prisma.supplierPaymentLine.count()).toBe(2);
    expect([await balance(L["S-ALPHA"]), await balance(L["S-BETA"]), await balance(bank)]).toEqual([-6000, -30000, -19000]);
    expect([await left("S-ALPHA"), await left("S-BETA")]).toEqual([{ "A-1": "6000.00" }, { "B-1": "30000.00" }]);
  });
  it("won't pay more than is left, a supplier without an account, or in the past", async () => {
    await expect(pay(maker, [["S-ALPHA", "A-1", "6000.01"]])).rejects.toThrow(/Only .*6,000\.00 of bill A-1 of Alpha Traders/);
    await expect(pay(maker, [["S-ALPHA", "A-2", "1"]])).rejects.toThrow(/already paid/);
    await expect(pay(maker, [["S-GAMMA", "G-1", "700"]])).rejects.toThrow(/no bank details/);
    await expect(pay(maker, [["S-ALPHA", "A-1", "1"]], { payDate: "2026-12-23" })).rejects.toThrow(/past/);
    await expect(pay(first, [["S-ALPHA", "A-1", "1"]])).rejects.toThrow(/permission/);
  });
  it("makes the bank file, with each supplier's bill numbers", async () => {
    await expect(sp.makeSupplierFile(maker, id, { layout: "general", payDate: TODAY })).rejects.toThrow();
    await sb.savePayingAccount(maker, { accountId: bank, number: "99887766554433", ifsc: "HDFC0000001" });
    const f = await sp.makeSupplierFile(maker, id, { layout: "general", payDate: TODAY });
    expect([f.payees, f.total, f.name]).toEqual([2, "19000.00", "PR-26-27-0001-2026-12-24-1.csv"]);
    const text = (await sp.supplierFileDownload(maker, f.id))!.body.toString("utf8");
    expect(text).toContain(ALPHA);
    expect(text).toMatch(/Alpha Traders.*9000\.00.*A 1/);
    expect(text).toMatch(/Beta Mills.*00112233445566.*10000\.00.*B 1/);
    expect((await prisma.supplierPaymentFile.findUniqueOrThrow({ where: { id: f.id } })).content).not.toContain(ALPHA);
    await expect(sp.makeSupplierFile(maker, id, { layout: "general", payDate: TODAY })).rejects.toThrow(/No payment is ready/);
    // While it is in a file nobody has said anything about, nothing can be taken back.
    const line = (await view(id)).lines[0];
    expect(line.state).toBe("IN_FILE");
    await expect(sp.stopSupplierPayment(maker, id, line.id, { date: TODAY, reason: "Wrong supplier" })).rejects.toThrow(/Say first whether that file was sent/);
    // Not sent: the payments can go into another file, and the first can't be downloaded any more.
    await sp.settleSupplierFile(maker, id, f.id, false);
    await expect(sp.supplierFileDownload(maker, f.id)).rejects.toThrow(/cancelled/);
    const again = await sp.makeSupplierFile(maker, id, { layout: "icici", payDate: "2026-12-26" });
    expect(again.name).toMatch(/-2\.xlsx$/);
    await expect(sp.emailAdvice(maker, line.id, "x@alpha.test")).rejects.toThrow(/once the bank file has gone/);
    await sp.settleSupplierFile(maker, id, again.id, true);
    expect((await view(id)).state).toBe("SENT");
  });
  it("emails the advice, and opens the bills again when the bank returns a payment", async () => {
    const [alpha, beta] = (await view(id)).lines;
    expect(await sp.emailAdvice(maker, beta.id, "pay@beta.test")).toMatchObject({ status: "DEV_LOGGED", to: "pay@beta.test" });
    expect((await view(id)).lines[1]).toMatchObject({ emailedTo: "pay@beta.test" });
    expect(await sp.stopSupplierPayment(maker, id, alpha.id, { date: TODAY, reason: "Account closed" })).toEqual({ name: "Alpha Traders", returned: true });
    expect(await left("S-ALPHA")).toEqual({ "A-1": "10000.00", "A-2": "5000.00" });
    const v = await view(id);
    expect([v.total, v.lines[0].state, v.state]).toEqual(["10000.00", "REVERSED", "SENT"]);
  });
  it("can't be altered as a plain voucher", async () => {
    const line = (await view(id)).lines[1];
    const row = await prisma.transaction.findUniqueOrThrow({ where: { id: line.txn.id } });
    expect(JSON.stringify(await alter.alterStatus(prisma, admin, row))).toMatch(/comes from supplier payment PR\/26-27\/0001/);
  });
});

describe("approval by two people", () => {
  let id = "";
  it("judges the whole payment, not each supplier's share", async () => {
    await settings({ requireApproval: false, approvalThreshold: "10000", secondApprovalThreshold: "20000" });
    // ₹3,000 and ₹18,000: together over the limit for two approvals, though neither is alone.
    id = (await pay(maker, [["S-ALPHA", "A-1", "3000"], ["S-BETA", "B-1", "18000"]])).id;
    const rows = await prisma.transaction.findMany({ where: { supplierPaymentLine: { paymentId: id } }, select: { status: true, approvalsNeeded: true } });
    expect(rows).toEqual([{ status: "PENDING_APPROVAL", approvalsNeeded: 2 }, { status: "PENDING_APPROVAL", approvalsNeeded: 2 }]);
    expect(await balance(L["S-BETA"])).toBe(-30000);
  });
  it("counts what waits as paid, so it isn't paid twice", async () => {
    expect((await sp.payablesView(maker)).suppliers.map((s) => s.bills.map((b) => [b.ref, b.pending, b.held]))).toEqual([[["A-1", "7000.00", "3000.00"], ["A-2", "5000.00", "0.00"]], [["B-1", "12000.00", "18000.00"]], [["G-1", "700.00", "0.00"]]]);
    await expect(pay(maker, [["S-BETA", "B-1", "12000.01"]])).rejects.toThrow(/Only/);
    await expect(sp.makeSupplierFile(maker, id, { layout: "general", payDate: TODAY })).rejects.toThrow(/No payment is ready/);
  });
  it("needs two different people, neither of them the maker", async () => {
    await expect(sp.decideSupplierPayment(maker, id, "APPROVED")).rejects.toThrow(/permission/);
    expect((await view(id, first)).approval).toMatchObject({ needed: 2, first: true, approveBlocked: null });
    later();
    expect(await sp.decideSupplierPayment(first, id, "APPROVED")).toMatchObject({ count: 2, first: true, posted: false });
    expect((await view(id)).state).toBe("PENDING");
    expect(await balance(L["S-BETA"])).toBe(-30000);
    await expect(sp.decideSupplierPayment(first, id, "APPROVED")).rejects.toThrow();
    const item = (await queue.listApprovalQueue(first)).pending.find((i) => i.approvalsNeeded === 2)!;
    expect([item.firstApprovedBy, Boolean(item.approveBlocked)]).toEqual(["Farid", true]);
    later();
    expect(await sp.decideSupplierPayment(second, id, "APPROVED")).toMatchObject({ count: 2, first: false, posted: true });
    expect([await balance(L["S-BETA"]), (await view(id)).state]).toEqual([-12000, "READY"]);
    expect(await prisma.auditEvent.count({ where: { workspaceId: ws, action: "FIRST_APPROVED" } })).toBe(2);
  });
  it("keeps a payment out of the file when the account changed after it was approved", async () => {
    later();
    await sp.saveSupplierBank(maker, { accountId: L["S-BETA"], holderName: "Beta Mills", number: "777788889999", ifsc: "ICIC0000099" });
    const [alpha, beta] = (await view(id)).lines;
    expect([alpha.problem, beta.problem]).toEqual([null, expect.stringMatching(/changed by Meena after this payment was approved/)]);
    const f = await sp.makeSupplierFile(maker, id, { layout: "general", payDate: TODAY });
    expect([f.payees, f.total]).toEqual([1, "3000.00"]);
    // Correcting only the name isn't a new account.
    await sp.saveSupplierBank(maker, { accountId: L["S-ALPHA"], holderName: "Alpha Traders LLP", number: "", ifsc: "HDFC0000017" });
    expect(await sp.cancelSupplierPayment(maker, id, "Beta's account changed")).toBe(1);
    expect(await left("S-BETA")).toEqual({ "B-1": "30000.00" });
    const next = await sp.payablesView(maker);
    expect(next.suppliers.find((s) => s.id === L["S-BETA"])!.notes).toEqual([{ strong: true, text: expect.stringMatching(/Account changed on .* by Meena, after the last payment/) }]);
  });
  it("notices a change between the first and the second approval", async () => {
    const run = await pay(maker, [["S-BETA", "B-1", "25000"]]);
    later();
    await sp.decideSupplierPayment(first, run.id, "APPROVED");
    later();
    await sp.saveSupplierBank(maker, { accountId: L["S-BETA"], holderName: "Beta Mills", number: BETA, ifsc: "ICIC0000099" });
    later();
    await sp.decideSupplierPayment(second, run.id, "APPROVED");
    expect((await view(run.id)).lines[0].problem).toMatch(/after this payment was approved/);
    await expect(sp.makeSupplierFile(maker, run.id, { layout: "general", payDate: TODAY })).rejects.toThrow(/No payment is ready/);
    await sp.cancelSupplierPayment(maker, run.id, "Account changed");
  });
  it("can be rejected or withdrawn, and the bills are open again", async () => {
    const run = await pay(maker, [["S-BETA", "B-1", "30000"]]);
    await sp.decideSupplierPayment(first, run.id, "APPROVED");
    expect(await sp.decideSupplierPayment(second, run.id, "REJECTED", "Goods were short")).toMatchObject({ count: 1, posted: false });
    const rejected = await view(run.id);
    expect([rejected.state, rejected.total]).toEqual(["STOPPED", "0.00"]);
    expect(Number(rejected.asked)).toBeGreaterThan(0);
    expect(rejected.lines[0].txn.reason).toMatch(/^Rejected by .+: Goods were short$/);
    expect((await view(run.id)).state).toBe("STOPPED");
    const other = await pay(maker, [["S-BETA", "B-1", "30000"]]);
    expect(await sp.cancelSupplierPayment(maker, other.id, "Not this month")).toBe(1);
    expect(await left("S-BETA")).toEqual({ "B-1": "30000.00" });
  });
  it("holds for single vouchers, admins included, and counts again after a change of limit", async () => {
    const draft = (ctx: Ctx, amount: string) => txns.createTransaction(ctx, { type: "EXPENSE", date: TODAY, amount: `${amount}.00`, description: "Rent", debitAccountId: L["EXP-GOODS"], creditAccountId: bank }, { source: "MANUAL", intent: "draft" });
    const one = await draft(admin, "15000");
    await txns.submitTransaction(admin, one.id);
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: one.id } })).approvalsNeeded).toBe(1);
    // The limit comes down while it waits: it now needs two.
    await settings({ secondApprovalThreshold: "12000" });
    await expect(txns.decideApproval(admin, one.id, "APPROVED")).rejects.toThrow();
    await txns.decideApproval(first, one.id, "APPROVED");
    expect((await prisma.transaction.findUniqueOrThrow({ where: { id: one.id } })).status).toBe("PENDING_APPROVAL");
    await txns.decideApproval(second, one.id, "APPROVED");
    expect(["APPROVED", "POSTED"]).toContain((await prisma.transaction.findUniqueOrThrow({ where: { id: one.id } })).status);
    // Switched off, one approval does, even for what was sent when two were needed.
    const two = await draft(maker, "50000");
    await txns.submitTransaction(maker, two.id);
    await settings({ secondApprovalThreshold: null });
    await txns.decideApproval(first, two.id, "APPROVED");
    expect(["APPROVED", "POSTED"]).toContain((await prisma.transaction.findUniqueOrThrow({ where: { id: two.id } })).status);
    await settings({ approvalThreshold: null });
  });
});

describe("emailing quotations and orders", () => {
  it("sends what the other side should have, until it is cancelled", async () => {
    const make = (kind: "QUOTATION" | "PURCHASE_ORDER" | "RECEIPT_NOTE", party: string) =>
      trade.saveTradeDocument(maker, { kind, party: L[party], date: TODAY, due: kind === "RECEIPT_NOTE" ? "" : "2027-01-10", gst: "none", registration, items: [{ name: "Paper", qty: "10", price: "120", gstRate: "0" }], requestId: randomUUID() });
    const quote = await make("QUOTATION", "C-RAM");
    const r = await orders.emailOrder(maker, quote.id, { to: "Ram@Stores.test ", note: "As discussed" });
    expect(r).toMatchObject({ status: "DEV_LOGGED", to: "ram@stores.test", label: "Quotation", number: quote.number });
    expect(await prisma.account.findUniqueOrThrow({ where: { id: L["C-RAM"] } })).toMatchObject({ email: "ram@stores.test" });
    expect(await prisma.tradeDocument.findUniqueOrThrow({ where: { id: quote.id } })).toMatchObject({ emailedTo: "ram@stores.test" });
    const wa = await orders.whatsappOrder(maker, quote.id, { phone: "98765 43210" });
    expect(decodeURIComponent(wa.link)).toMatch(/wa\.me\/919876543210.*Quotation .* for ₹1,200\.00, valid until 10 Jan 2027/s);
    expect(await orderDoc.loadSharedOrder(ws, quote.id)).toMatchObject({ number: quote.number, party: { name: "Ram Stores" }, totals: { total: "1200.00" } });
    expect(await orderDoc.loadSharedOrder(randomUUID(), quote.id)).toBeNull();
    // The database stamps the audit with the real time, so the hourly limit is tried on the real clock.
    vi.useRealTimers();
    for (let i = 0; i < 4; i++) await orders.emailOrder(maker, quote.id, { to: "ram@stores.test" });
    await expect(orders.emailOrder(maker, quote.id, { to: "ram@stores.test" })).rejects.toThrow(/5 times in the last hour/);
    vi.useFakeTimers({ toFake: ["Date"], now: clock });
    await trade.cancelTradeDocument(admin, quote.id, "Prices changed");
    expect(await orderDoc.loadSharedOrder(ws, quote.id)).toBeNull();
    await expect(orders.whatsappOrder(maker, quote.id, { phone: "9876543210" })).rejects.toThrow(/cancelled/);
    const po = await make("PURCHASE_ORDER", "S-ALPHA");
    expect((await orders.emailOrder(maker, po.id, { to: "accounts@alpha.test" })).label).toBe("Purchase order");
    const grn = await make("RECEIPT_NOTE", "S-ALPHA");
    await expect(orders.emailOrder(maker, grn.id, { to: "accounts@alpha.test" })).rejects.toThrow(/your own record/);
    await expect(orders.emailOrder(first, po.id, { to: "accounts@alpha.test" })).rejects.toThrow(/permission/);
  });
});

describe("emailing payslips", () => {
  it("asks for the employee's PAN or date of birth, and stops guessing", async () => {
    const comp = Object.fromEntries((await pr.listComponents(ws)).map((c) => [c.name, c.id]));
    const person = (name: string, over: object) => pr.saveEmployee(admin, { code: "", name, designation: "", department: "", gender: "", dateOfBirth: "", joinDate: "2024-01-01", leaveDate: "", pan: "", uan: "", esiNumber: "", bankName: "", ifsc: "", pf: false, pfFullWages: false, eps: false, esi: false, pt: false, isActive: true, salary: [{ componentId: comp.Basic, amount: "20000" }], ...over });
    await person("Asha", { pan: "ABCDE1234F", email: "Asha@home.test" });
    await person("Bala", { dateOfBirth: "1990-05-17" });
    await person("Chitra", {});
    const run = await pr.startPayRun(admin, "2026-11");
    const [asha, bala, chitra] = await slips.payslipList(admin, run.id);
    expect([asha.lock, bala.lock, chitra.lock, asha.email]).toEqual(["PAN", "DOB", null, "asha@home.test"]);
    await expect(slips.emailPayslip(admin, asha.id, { to: "asha@home.test" })).rejects.toThrow(/once the pay run is posted/);
    expect(await slips.payslipDoor(ws, asha.id)).toBeNull();
    await pr.postRun(admin, run.id, { date: "2026-11-30" });
    await expect(slips.emailPayslip(maker, asha.id, { to: "asha@home.test" })).rejects.toThrow(/permission/);
    expect(await slips.emailPayslip(admin, asha.id, { to: "asha@home.test" })).toMatchObject({ status: "DEV_LOGGED" });
    await slips.emailPayslip(admin, bala.id, { to: "bala@home.test" });
    expect((await prisma.employee.findFirstOrThrow({ where: { name: "Bala" } })).email).toBe("bala@home.test");
    await expect(slips.emailPayslip(admin, chitra.id, { to: "c@home.test" })).rejects.toThrow(/PAN or date of birth first/);
    // The email and its log don't say how much.
    const log = await prisma.notificationLog.findFirstOrThrow({ where: { toEmail: "asha@home.test" } });
    expect(log.subject).toBe("Payslip for November 2026 - Supply Works Pvt Ltd");
    expect(JSON.stringify(log)).not.toMatch(/20,?000/);

    expect(await slips.payslipDoor(ws, asha.id)).toEqual({ company: "Supply Works Pvt Ltd", lock: "PAN" });
    expect(await slips.openPayslip(ws, asha.id, "abcde 1234 f")).toEqual({ ok: true });
    expect((await slips.sharedPayslip(ws, asha.id))!.slips.map((s) => [s.name, s.net])).toEqual([["Asha", "20000.00"]]);
    expect(await slips.sharedPayslip(randomUUID(), asha.id)).toBeNull();
    expect(await slips.openPayslip(ws, bala.id, "1990-05-18")).toMatchObject({ ok: false, message: expect.stringMatching(/doesn't match/) });
    expect(await slips.openPayslip(ws, bala.id, "1990-05-17")).toEqual({ ok: true });
    for (let i = 0; i < 5; i++) await slips.openPayslip(ws, bala.id, `1980-01-0${i + 1}`);
    expect(await slips.openPayslip(ws, bala.id, "1990-05-17")).toMatchObject({ ok: false, message: expect.stringMatching(/Too many tries/) });
    // Sending it again lets the employee in.
    await slips.emailPayslip(admin, bala.id, { to: "bala@home.test" });
    expect(await slips.openPayslip(ws, bala.id, "1990-05-17")).toEqual({ ok: true });
  });
});
