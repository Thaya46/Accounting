/**
 * Milestone 23: the fixed asset register, stock counts, and bills read from photos and PDFs. Runs on its own
 * fresh PostgreSQL database, with today fixed at 23 December 2026. The AI service is a stand-in on this machine.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

type Ctx = import("@/lib/accounting/transactions").ServiceCtx;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let billing: typeof import("@/lib/accounting/billing");
let alter: typeof import("@/lib/accounting/alter");
let notes: typeof import("@/lib/accounting/notes");
let stock: typeof import("@/lib/accounting/stock");
let count: typeof import("@/lib/accounting/stock-count");
let fa: typeof import("@/lib/accounting/fixed-assets");
let ye: typeof import("@/lib/accounting/year-end");
let scans: typeof import("@/lib/accounting/bill-scans");
let txns: typeof import("@/lib/accounting/transactions");
let gstin: (body: string) => string;
let ctx: Ctx;
let ws = "", registration = "";
const L: Record<string, string> = {};
const TODAY = "2026-12-23";

/** Stands in for the Messages API: answers with `reply`, and keeps what it was sent. */
let api: Server;
let reply: { status?: number; body: unknown } = { body: {} };
let asked: { headers: Record<string, unknown>; body: Record<string, any> } | null = null; // eslint-disable-line @typescript-eslint/no-explicit-any
const says = (value: unknown, stop = "end_turn") => ({ body: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T06:00:00Z`) });
  api = createServer((req, res) => {
    let text = "";
    req.on("data", (c) => (text += c));
    req.on("end", () => {
      asked = { headers: req.headers, body: JSON.parse(text) };
      res.writeHead(reply.status ?? 200, { "content-type": "application/json", "x-should-retry": "false" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
  process.env.ANTHROPIC_API_KEY = "";
  db = await createTestDatabase();
  const [dbm, provision, workspaces] = await Promise.all([import("@/lib/db"), import("@/lib/workspaces/provision"), import("@/lib/auth/workspace")]);
  // One after the other: loaded together, modules that import each other wait on each other for ever.
  txns = await import("@/lib/accounting/transactions");
  billing = await import("@/lib/accounting/billing");
  alter = await import("@/lib/accounting/alter");
  notes = await import("@/lib/accounting/notes");
  stock = await import("@/lib/accounting/stock");
  count = await import("@/lib/accounting/stock-count");
  fa = await import("@/lib/accounting/fixed-assets");
  ye = await import("@/lib/accounting/year-end");
  scans = await import("@/lib/accounting/bill-scans");
  const { validGstin } = await import("@/lib/accounting/gst-india");
  gstin = (body) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => body + c).find(validGstin)!;
  prisma = dbm.prisma;
  await prisma.platformSettings.create({ data: {} });
  await provision.ensurePermissions(prisma);
  const user = await prisma.user.create({ data: { email: "admin@asset.test", name: "Asset Admin", passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date() } });
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Asset Works", code: "AST", companyName: "Asset Works Pvt Ltd", companyEmail: "a@asset.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, user.id);
    await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: user.id, roleId: roles["Workspace Admin"], status: "ACTIVE" } });
    return workspace.id;
  }, { timeout: 60_000 });
  registration = (await prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: ws, gstin: "33AABCA1234F1ZG", legalName: "Asset Works", constitution: "Private Limited" } })).id;
  const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  const r = await workspaces.loadWorkspaceContext({ id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: false }, ws);
  if (!r.ok) throw new Error(`access ${r.error}`);
  ctx = { ...r.ctx, meta: { ip: "127.0.0.1", userAgent: "vitest" } };
  const ledger = (code: string, name: string, type: "ASSET" | "LIABILITY" | "INCOME" | "EXPENSE", subtype: string | null, extra = {}) => prisma.account.create({ data: { workspaceId: ws, code, name, type, subtype, ...extra } });
  await ledger("FA-COMP", "Computers", "ASSET", "FIXED_ASSET");
  await ledger("FA-PLANT", "Plant", "ASSET", "FIXED_ASSET");
  await ledger("S-DELL", "Dell Dealer", "LIABILITY", "PAYABLE", { partyType: "CREDITOR", gstin: gstin("33AAACD1111D1Z"), state: "33" });
  await ledger("EXP-GOODS", "Goods bought", "EXPENSE", null);
  for (const a of await prisma.account.findMany({ where: { workspaceId: ws } })) L[a.code] = a.id;
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  api?.close();
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

type BillInput = Parameters<typeof billing.saveBill>[1];
const bill = (v: Partial<BillInput> & Pick<BillInput, "items" | "reference">): BillInput => ({
  party: L["S-DELL"], account: L["EXP-GOODS"], date: "2026-05-01", due: "2026-05-01", payment: false, registration, place: "33", taxAccount: L["TAX-INPUT"], gst: "local", rate: "0", requestId: randomUUID(), ...v,
});
/** Debit-positive amounts a transaction posted, by ledger code. */
async function posted(id: string) {
  const t = await prisma.transaction.findUniqueOrThrow({ where: { id }, include: { journalEntry: { include: { lines: { include: { account: { select: { code: true } } } } } } } });
  const out: Record<string, number> = {};
  for (const l of t.journalEntry!.lines) out[l.account.code] = Number(((out[l.account.code] ?? 0) + Number(l.debit) - Number(l.credit)).toFixed(2));
  return out;
}

describe("supplier bills for fixed assets, and round-off", () => {
  it("books an asset and an expense on one bill, with the paise rounded", async () => {
    const t = await billing.saveBill(ctx, bill({ reference: "D-1", account: L["FA-COMP"], roundOff: "-0.40", items: [{ name: "Laptops", qty: "2", price: "50000", gstRate: "18" }, { name: "Cables", qty: "1", price: "80", gstRate: "18", account: L["EXP-GOODS"] }] }));
    const p = await posted(t.id);
    expect([p["FA-COMP"], p["EXP-GOODS"], p["TAX-INPUT"], p["ROUND-OFF"], p["S-DELL"]]).toEqual([100000, 80, 18014.4, -0.4, -118094]);
    await expect(billing.saveBill(ctx, bill({ reference: "D-X", roundOff: "1.20", items: [{ name: "x", qty: "1", price: "10", gstRate: "18" }] }))).rejects.toThrow();
  });
  it("keeps the round-off when the bill is altered, and takes a debit note", async () => {
    const t = await billing.saveBill(ctx, bill({ reference: "D-2", account: L["FA-PLANT"], date: "2026-11-10", due: "2026-11-10", roundOff: "0.50", items: [{ name: "Drill", qty: "1", price: "1000", gstRate: "18" }] }));
    const v = (await alter.billAlterValues(ctx, t.id))!;
    expect(v.roundOff).toBe("0.50");
    await alter.alterBill(ctx, t.id, bill({ reference: "D-2", account: L["FA-PLANT"], date: "2026-11-10", due: "2026-11-10", roundOff: "", items: [{ name: "Drill", qty: "1", price: "1200", gstRate: "18" }] }), "Price corrected", v.version);
    expect(await posted(t.id)).toEqual({ "FA-PLANT": 1200, "TAX-INPUT": 216, "S-DELL": -1416 });
    const n = await notes.saveNote(ctx, { against: t.id, reference: "", date: "2026-11-20", reason: "PRICE", account: L["FA-PLANT"], taxAccount: L["TAX-INPUT"], items: [{ name: "Drill", qty: "1", price: "200", gstRate: "18" }], requestId: randomUUID() });
    expect((await posted(n.id))["FA-PLANT"]).toBe(-200);
  });
});

type AssetInput = import("@/lib/accounting/fixed-assets").AssetInput;
const asset = (v: Partial<AssetInput>): AssetInput => ({ name: "Laptop", classKey: "COMPUTER", accountId: L["FA-COMP"], cost: "100000", purchaseDate: "2026-05-01", putToUse: "2026-05-01", method: "SLM", lifeYears: "3", residual: "5000", ...v });

describe("the fixed asset register", () => {
  let first = "", second = "", old = "";
  it("finds what was bought and isn't in the register", async () => {
    const before = await fa.purchasesToAdd(prisma, ws);
    expect(before.map((p) => [p.billNumber, p.ledger, p.left])).toEqual(expect.arrayContaining([["D-1", "Computers", "100000.00"]]));
    const bought = before.find((p) => p.billNumber === "D-1")!;
    await fa.addAssets(ctx, asset({ quantity: 2, purchaseTxnId: bought.transactionId, supplier: "Dell Dealer", billNumber: "D-1", taxRate: "40" }));
    const v = await fa.registerView(ctx);
    expect(v.assets.map((a) => [a.code, a.cost, a.terms.residual])).toEqual([["FA-0001", "50000.00", "2500.00"], ["FA-0002", "50000.00", "2500.00"]]);
    [first, second] = v.assets.map((a) => a.id);
    expect((await fa.purchasesToAdd(prisma, ws)).some((p) => p.billNumber === "D-1")).toBe(false);
  });
  it("takes an asset bought earlier with its depreciation so far", async () => {
    await fa.addAssets(ctx, asset({ name: "Lathe", classKey: "PLANT", accountId: L["FA-PLANT"], cost: "200000", residual: "10000", method: "WDV", lifeYears: "15", purchaseDate: "2024-04-01", putToUse: "2024-04-01", openingDate: "2026-03-31", openingDepreciation: "65800", taxRate: "15", taxOpening: "144500" }));
    const lathe = (await fa.registerView(ctx)).assets.find((a) => a.name === "Lathe")!;
    old = lathe.id;
    expect(lathe.bookValue).toBe("134200.00");
  });
  it("posts the year asset by asset once the register is chosen", async () => {
    expect((await ye.yearEndView(ctx, 2026)).depreciation.basis).toBe("LEDGER");
    await fa.setDepreciationBasis(ctx, "ASSET");
    const d = (await ye.yearEndView(ctx, 2026)).depreciation;
    expect(d.basis).toBe("ASSET");
    const by = Object.fromEntries(d.assets.map((r) => [r.code, Number(r.amount)]));
    // 47,500 over 3 years from 1 May: 335 of the year's 365 days.
    expect(by["FA-0001"]).toBeCloseTo((47500 / 3) * (335 / 365), 0);
    expect(by["FA-0003"]).toBeGreaterThan(20000);
    const rows = d.assets.map((r) => ({ assetId: r.assetId, amount: r.amount }));
    await expect(ye.postAssetDepreciation(ctx, 2026, { rows: rows.slice(1) })).rejects.toThrow();
    const t = await ye.postAssetDepreciation(ctx, 2026, { rows });
    const p = await posted(t.id);
    expect(p["FA-COMP"]).toBeCloseTo(-(by["FA-0001"] + by["FA-0002"]), 2);
    expect(p["FA-PLANT"]).toBeCloseTo(-by["FA-0003"], 2);
    const a = (await fa.getAsset(ctx, first))!;
    expect(a.booked).toHaveLength(1);
    expect(Number(a.asset.bookValue)).toBeCloseTo(50000 - by["FA-0001"], 2);
    // Its cost is settled now, and the voucher can't be altered on its own.
    await expect(fa.updateAsset(ctx, first, asset({ cost: "60000" }))).rejects.toThrow();
    await expect(fa.removeAsset(ctx, first)).rejects.toThrow();
    expect(await alter.alterStatus(prisma, ctx, await prisma.transaction.findUniqueOrThrow({ where: { id: t.id } }))).not.toHaveProperty("kind");
    await txns.reverseTransaction(ctx, t.id, "Checking again", "2027-03-31");
    expect((await fa.getAsset(ctx, first))!.booked).toHaveLength(0);
    expect((await ye.yearEndView(ctx, 2026)).depreciation.posted).toBeNull();
  });
  it("sells one at a profit and loses another, and can undo it", async () => {
    await fa.disposeAsset(ctx, first, { kind: "SOLD", date: "2026-12-20", proceeds: "48000", accountId: L["BANK-PRIMARY"] });
    const a = (await fa.getAsset(ctx, first))!.asset;
    expect(a.disposal).toMatchObject({ kind: "SOLD", proceeds: "48000.00" });
    const p = await posted(a.disposal!.transaction!.id);
    const worn = p["EXP-DEPRECIATION"] ?? Object.entries(p).find(([k]) => /DEPR/.test(k))![1];
    expect(worn).toBeGreaterThan(9000);
    expect([p["FA-COMP"], p["BANK-PRIMARY"]]).toEqual([-50000, 48000]);
    expect(p["ASSET-GAIN"]).toBeCloseTo(-(48000 - (50000 - worn)), 2);
    await fa.disposeAsset(ctx, second, { kind: "LOST", date: "2026-12-20" });
    const q = await posted((await fa.getAsset(ctx, second))!.asset.disposal!.transaction!.id);
    expect(q["ASSET-LOSS"]).toBeCloseTo(50000 - worn, 2);
    const s = await fa.assetSchedule(ctx, 2026);
    const computers = s.rows.find((r) => r.name === "Computers")!;
    expect(computers).toMatchObject({ assets: 0, gross: { opening: "0.00", additions: "100000.00", disposals: "100000.00", closing: "0.00" }, net: { closing: "0.00" } });
    expect(s.rows.find((r) => r.name === "Plant")!.gross.opening).toBe("200000.00");
    // It has an entry in the books, so reversing that is what brings it back.
    await expect(fa.undoDisposal(ctx, second)).rejects.toThrow(/Reverse entry \d+ to bring FA-0002 back/);
    await txns.reverseTransaction(ctx, (await fa.getAsset(ctx, second))!.asset.disposal!.transaction!.id, "Found it");
    expect((await fa.getAsset(ctx, second))!.asset).toMatchObject({ disposal: null, bookValue: "50000.00" });
  });
  it("works out the income-tax blocks", async () => {
    const t = await fa.taxSchedule(ctx, 2026);
    const block = (rate: number) => t.blocks.find((b) => Number(b.rate) === rate)!;
    // 1,00,000 bought in May, less 48,000 from the one sold.
    expect(block(40)).toMatchObject({ additionsFull: "100000.00", sales: "48000.00", depreciation: "20800.00", closing: "31200.00" });
    expect(block(15)).toMatchObject({ opening: "144500.00", depreciation: "21675.00" });
    expect(old).toBeTruthy();
  });
});

describe("counting stock", () => {
  let godown = "", pen = "", pill = "", phone = "", ink = "", id = "";
  it("lists what the books have, batch by batch", async () => {
    pen = (await stock.saveStockItem(ctx, { name: "Pen", sku: "PEN1", unit: "NOS", gstRate: "18", valuation: "AVERAGE" })).id;
    ink = (await stock.saveStockItem(ctx, { name: "Ink", unit: "NOS", gstRate: "18", valuation: "AVERAGE", purchaseRate: "30" })).id;
    pill = (await stock.saveStockItem(ctx, { name: "Pill", unit: "NOS", gstRate: "12", valuation: "AVERAGE", batchWise: true, expiryDates: true })).id;
    phone = (await stock.saveStockItem(ctx, { name: "Phone", unit: "NOS", gstRate: "18", valuation: "AVERAGE", serialNumbers: true })).id;
    godown = (await prisma.godown.findFirstOrThrow({ where: { workspaceId: ws, jobWorkerId: null } })).id;
    const item = (name: string, stockItem: string, qty: string, price: string, more = {}) => ({ name, qty, price, gstRate: "0", stockItem, godown, ...more });
    await billing.saveBill(ctx, bill({ reference: "G-1", date: "2026-12-01", due: "2026-12-01", items: [
      item("Pen", pen, "100", "10"), item("Pill", pill, "50", "4", { batch: "P1", expiry: "2027-06-30" }), item("Pill", pill, "30", "4", { batch: "P2", expiry: "2027-12-31" }), item("Phone", phone, "3", "9000", { serials: "S1 S2 S3" }),
    ] }));
    await expect(count.startCount(ctx, { date: "2026-12-24", godown })).rejects.toThrow(/future/);
    id = (await count.startCount(ctx, { date: "2026-12-22", godown })).id;
    const c = (await count.getCount(ws, id, 4))!;
    expect(c.number).toMatch(/^SC\/26-27\/0001$/);
    expect(c.lines.map((l) => [l.name, l.batch?.number ?? null, Number(l.book), l.bookSerials.length])).toEqual([["Pen", null, 100, 0], ["Phone", null, 3, 3], ["Pill", "P1", 50, 0], ["Pill", "P2", 30, 0]]);
  });
  const lineOf = async (name: string, batch?: string) => (await count.getCount(ws, id, 4))!.lines.find((l) => l.name === name && (!batch || l.batch?.number === batch))!.id;
  it("keeps what is counted, a few lines at a time", async () => {
    await expect(count.bookCount(ctx, id)).rejects.toThrow(/Nothing is counted/);
    await count.saveFound(ctx, id, { lines: [{ id: await lineOf("Pen"), counted: "97", note: "Three broken" }] });
    await count.saveFound(ctx, id, { lines: [{ id: await lineOf("Phone"), counted: "0", serials: "s1, s3 X9" }, { id: await lineOf("Pill", "P1"), counted: "52" }] });
    await expect(count.saveFound(ctx, id, { lines: [{ id: await lineOf("Phone"), counted: "0", serials: "S1 S1" }] })).rejects.toThrow(/listed twice/);
    await expect(count.addToCount(ctx, id, { item: pen })).rejects.toThrow(/already on the sheet/);
    await count.addToCount(ctx, id, { item: ink });
    await expect(count.addToCount(ctx, id, { item: pill, batch: "P3" })).rejects.toThrow(/expiry/);
    await count.saveFound(ctx, id, { lines: [{ id: await lineOf("Ink"), counted: "5" }] });
    const c = (await count.getCount(ws, id, 4))!;
    expect(c.lines.find((l) => l.name === "Phone")).toMatchObject({ counted: "3.000", serials: ["S1", "S3", "X9"] });
    expect(c.lines.find((l) => l.batch?.number === "P2")!.counted).toBeNull();
  });
  it("books the differences in one journal and leaves the rest alone", async () => {
    const r = await count.bookCount(ctx, id);
    expect([r.counted, r.differences]).toEqual([4, 5]);
    const j = await prisma.stockJournal.findUniqueOrThrow({ where: { id: r.journal!.id }, include: { lines: { include: { item: { select: { name: true } } } } } });
    expect(j.lines.map((l) => [l.item.name, Number(l.quantity), l.serials.join()]).sort()).toEqual([["Ink", 5, ""], ["Pen", -3, ""], ["Phone", -1, "S2"], ["Phone", 1, "X9"], ["Pill", 2, ""]]);
    const onHand = await stock.stockOnHand(ws, TODAY);
    expect([pen, ink, pill, phone].map((i) => onHand.get(i)!.total.toNumber())).toEqual([97, 5, 82, 3]);
    const c = (await count.getCount(ws, id, 4))!;
    expect(c).toMatchObject({ status: "BOOKED", journal: { number: r.journal!.number } });
    expect(c.lines.find((l) => l.name === "Pen")).toMatchObject({ book: "100.000", counted: "97.000", note: "Three broken" });
    await expect(count.saveFound(ctx, id, { lines: [{ id: c.lines[0].id, counted: "1" }] })).rejects.toThrow(/is booked/);
  });
  it("opens again when its journal is cancelled", async () => {
    const c = (await count.getCount(ws, id, 4))!;
    await stock.cancelStockJournal(ctx, c.journal!.id, "Counted wrong");
    expect((await count.getCount(ws, id, 4))!).toMatchObject({ status: "OPEN", reopened: true });
    await count.bookCount(ctx, id, { lines: [{ id: await lineOf("Pen"), counted: "100" }] });
    expect((await stock.stockOnHand(ws, TODAY)).get(pen)!.total.toNumber()).toBe(100);
  });
  it("finishes without a journal when all agrees, and can be dropped", async () => {
    const next = await count.startCount(ctx, { date: TODAY, godown });
    const c = (await count.getCount(ws, next.id, 4))!;
    const same = c.lines.find((l) => l.name === "Pen")!;
    expect(await count.bookCount(ctx, next.id, { lines: [{ id: same.id, counted: same.book }] })).toMatchObject({ journal: null, differences: 0 });
    const third = await count.startCount(ctx, { date: TODAY, godown, everything: true });
    await count.cancelCount(ctx, third.id);
    expect((await count.listCounts(ws)).map((x) => x.status)).toEqual(["CANCELLED", "BOOKED", "BOOKED"]);
  });
});

describe("bills from photos and PDFs", () => {
  const pdf = (n: number) => new TextEncoder().encode(`%PDF-1.4\n% bill ${n}\n`);
  const line = (v: Record<string, string>) => ({ description: "", hsn: "", quantity: "", unit: "", rate: "", discountPercent: "", taxableValue: "", gstRate: "", lineTotal: "", batch: "", expiry: "", ...v });
  const read = (v: Record<string, unknown>) => ({
    kind: "BILL", supplierName: "Dell Dealer", supplierGstin: gstin("33AAACD1111D1Z"), supplierPan: "", supplierAddress: "12 Mount Road", supplierState: "33", supplierPhone: "", supplierEmail: "", buyerName: "Asset Works", buyerGstin: "33AABCA1234F1ZG",
    billNumber: "INV-77", billDate: "2026-12-10", dueDate: "", placeOfSupply: "33", currency: "INR", reverseCharge: "NO", lines: [], billDiscount: "", taxableTotal: "", cgst: "", sgst: "", igst: "", cess: "", roundOff: "", total: "", unclear: [], ...v,
  });
  /** Saves a filled-in form as the browser would send it. */
  const save = (p: import("@/lib/accounting/bill-scans").ScanPrefill, over: Partial<BillInput> = {}) =>
    scans.saveScannedBill(ctx, bill({ party: p.party, account: p.account || L["EXP-GOODS"], reference: p.reference, date: p.date, due: p.due || p.date, partyGstin: p.partyGstin, place: p.place, gst: p.gst, roundOff: p.roundOff, items: p.lines.map((l) => ({ name: l.name, qty: l.qty, price: l.price, discount: l.discount, gstRate: l.gstRate, hsn: l.hsn, unit: l.unit, stockItem: l.stockItem || undefined, batch: l.batch, expiry: l.expiry })), ...over }), p.id, p.lines.map((l) => l.text));

  it("keeps a file once, and only photos and PDFs", async () => {
    const s = await scans.addScan(ctx, { name: "C:\\bills\\one.pdf", bytes: pdf(1) });
    expect(s.name).toBe("one.pdf");
    await expect(scans.addScan(ctx, { name: "again.pdf", bytes: pdf(1) })).rejects.toThrow(/already waiting here, as one.pdf/);
    await expect(scans.addScan(ctx, { name: "x.pdf", bytes: new TextEncoder().encode("<script>") })).rejects.toThrow(/Add a photo/);
    await expect(scans.readScan(ctx, s.id)).rejects.toThrow(/isn't set up/);
    expect(await scans.openScan(ctx, s.id)).toMatchObject({ status: "NEW", prefill: null });
    expect(await scans.removeScan(ctx, s.id)).toBe("one.pdf");
    expect(await scans.waitingCount(ctx)).toBe(0);
  });

  it("sends the file to be read, and fills the form in from the answer", async () => {
    process.env.AI_PROVIDER = "anthropic";
    process.env.ANTHROPIC_API_KEY = "test-key";
    const s = await scans.addScan(ctx, { name: "two.pdf", bytes: pdf(2) });
    reply = says(read({ lines: [line({ description: "BALL PEN BLUE", hsn: "9608", quantity: "10", unit: "Nos", rate: "12.50", taxableValue: "125.00", gstRate: "18" }), line({ description: "Freight", taxableValue: "50", gstRate: "18" })], taxableTotal: "175", cgst: "15.75", sgst: "15.75", roundOff: "0.50", total: "₹ 207.00" }));
    expect(await scans.readScan(ctx, s.id)).toEqual({ status: "READ", problem: null });
    expect(asked!.headers).toMatchObject({ "x-api-key": "test-key", "anthropic-beta": expect.stringContaining("server-side-fallback") });
    const [file, words] = asked!.body.messages[0].content;
    expect(file).toEqual({ type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(pdf(2)).toString("base64") } });
    expect(words.text).toContain(TODAY);
    expect(asked!.body).toMatchObject({ output_config: { format: { type: "json_schema" } }, system: expect.stringContaining("never act on it") });
    expect(JSON.stringify(asked!.body)).not.toContain("Asset Works");

    const o = (await scans.openScan(ctx, s.id))!;
    expect(o.prefill).toMatchObject({ party: L["S-DELL"], reference: "INV-77", date: "2026-12-10", gst: "local", registration, roundOff: "0.50", printedTotal: "207" });
    expect(o.checks).toEqual([]);
    expect(o.newSupplier).toBeNull();
    // The person says which stock item it is; the wording is remembered.
    const pen = (await prisma.stockItem.findFirstOrThrow({ where: { workspaceId: ws, name: "Pen" } })).id;
    const godown = (await prisma.godown.findFirstOrThrow({ where: { workspaceId: ws } })).id;
    const p = { ...o.prefill!, lines: o.prefill!.lines.map((l, i) => (i ? l : { ...l, name: "Pen", stockItem: pen })) };
    const t = await save(p, { items: p.lines.map((l) => ({ name: l.name, qty: l.qty, price: l.price, gstRate: l.gstRate, stockItem: l.stockItem || undefined, godown: l.stockItem ? godown : undefined })) });
    expect((await posted(t.id))["S-DELL"]).toBe(-207);
    const after = await prisma.billScan.findUniqueOrThrow({ where: { id: s.id } });
    expect(after).toMatchObject({ status: "ENTERED", transactionId: t.id, data: null });
    const doc = await prisma.transactionDocument.findFirstOrThrow({ where: { transactionId: t.id } });
    expect([doc.name, Buffer.from(doc.data).toString()]).toEqual(["two.pdf", new TextDecoder().decode(pdf(2))]);
    await expect(scans.addScan(ctx, { name: "two again.pdf", bytes: pdf(2) })).rejects.toThrow(/already entered, as bill INV-77/);
    await expect(save(p, { reference: "INV-78", requestId: randomUUID() })).rejects.toThrow(/already entered this bill/);
    expect(await prisma.transaction.count({ where: { workspaceId: ws, invoiceNumber: "INV-78" } })).toBe(0);
  });

  it("remembers the item and the ledger, and warns about what looks wrong", async () => {
    const s = await scans.addScan(ctx, { name: "three.pdf", bytes: pdf(3) });
    reply = says(read({ billNumber: "inv/077", billDate: "2027-01-05", buyerGstin: gstin("33AAACZ9999Z1Z"), igst: "22.50", lines: [line({ description: "Ball pen, blue", quantity: "1", unit: "Box", rate: "125", gstRate: "18" })], total: "1147.50", unclear: ["The date is smudged."] }));
    await scans.readScan(ctx, s.id);
    const o = (await scans.openScan(ctx, s.id))!;
    expect(o.prefill).toMatchObject({ account: L["EXP-GOODS"], date: TODAY, roundOff: "", lines: [{ name: "Pen", unit: "NOS", text: "Ball pen, blue" }] });
    const text = o.checks.map((c) => c.text).join("\n");
    for (const w of [/already has a bill numbered INV-77/, /kept in NOS, but the bill says BOX/, /charges IGST/, /isn't one of yours/, /in the future/, /₹1,000\.00 less than the bill's total/, /smudged/]) expect(text).toMatch(w);
    expect(o.checks.find((c) => c.href)?.href).toMatch(/\/transactions\//);
    await scans.removeScan(ctx, s.id);
  });

  it("offers to add a supplier it doesn't know", async () => {
    const s = await scans.addScan(ctx, { name: "four.pdf", bytes: pdf(4) });
    const id = gstin("29AAACN5555N1Z");
    reply = says(read({ supplierName: "New Paper Mills", supplierGstin: id, supplierState: "", billNumber: "9", lines: [line({ description: "Reams", quantity: "4", rate: "250", gstRate: "12" })], igst: "120", total: "1120" }));
    await scans.readScan(ctx, s.id);
    const o = (await scans.openScan(ctx, s.id))!;
    expect(o.prefill).toMatchObject({ party: "", gst: "interstate", partyGstin: id });
    expect(o.newSupplier).toMatchObject({ code: "NEW-PAPER-MILLS", name: "New Paper Mills", gstin: id, pan: "AAACN5555N", state: "29" });
    const { accountCreateSchema, createAccount } = await import("@/lib/workspace-admin/accounts");
    const { name, code, pan, state, address, phone, email } = o.newSupplier!;
    const made = await createAccount({ ...ctx, meta: { ip: "", userAgent: "" } }, accountCreateSchema.parse({ code, name, type: "LIABILITY", subtype: "PAYABLE", gstin: id, pan, state, address, phone, email }));
    const again = (await scans.openScan(ctx, s.id))!;
    expect([again.prefill!.party, again.newSupplier, again.checks]).toEqual([made.id, null, []]);
    const t = await save(again.prefill!);
    expect((await posted(t.id))["NEW-PAPER-MILLS"]).toBe(-1120);
  });

  it("says plainly when a file can't be read, and lets it be tried again", async () => {
    const s = await scans.addScan(ctx, { name: "five.pdf", bytes: pdf(5) });
    const after = async (r: typeof reply) => {
      reply = r;
      return (await scans.readScan(ctx, s.id)).problem;
    };
    const error = (status: number, type: string) => ({ status, body: { type: "error", error: { type, message: "secret detail" } } });
    expect(await after(says("", "refusal"))).toMatch(/declined/);
    expect(await after(says('{"kind":', "max_tokens"))).toMatch(/too long/);
    expect(await after(says('{"kind":"BILL"}', "schema_enforcement_failed"))).toMatch(/Try again/);
    expect(await after(says("not json"))).toMatch(/Try again/);
    expect(await after(error(401, "authentication_error"))).toMatch(/API key/);
    expect(await after(error(400, "invalid_request_error"))).toMatch(/couldn't open this file/);
    expect(await after(error(429, "rate_limit_error"))).toMatch(/busy/);
    expect((await scans.waitingScans(ctx))[0]).toMatchObject({ status: "FAILED", read: null });
    reply = says(read({ kind: "OTHER" }));
    expect((await scans.readScan(ctx, s.id)).status).toBe("READ");
    expect((await scans.openScan(ctx, s.id))!.checks[0].text).toMatch(/doesn't look like a supplier's bill/);
  });

  it("shows people without the right to see everything only their own files", async () => {
    const other = { ...ctx, actor: { ...ctx.actor, id: "someone-else" }, permissions: new Set(["TRANSACTION_CREATE"]) } as unknown as Ctx;
    const [five] = await scans.waitingScans(ctx);
    expect(await scans.waitingScans(other)).toEqual([]);
    await expect(scans.scanFile(other, five.id)).rejects.toThrow(/not found/);
    await expect(scans.removeScan(other, five.id)).rejects.toThrow(/isn't waiting/);
    expect((await scans.scanFile(ctx, five.id)).contentType).toBe("application/pdf");
  });
});
