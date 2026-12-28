/**
 * Milestone 26: copies of the automatic backups in storage outside the database, emails about approvals, and the
 * GSTR-3B file for the GST portal. Runs on its own fresh PostgreSQL database, against a stand-in storage server.
 * No email leaves: they are only logged.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

// On the site this work runs once the answer is sent. Here each test says when.
const waiting = vi.hoisted(() => [] as (() => Promise<unknown>)[]);
vi.mock("@/lib/later", () => ({ later: (work: () => Promise<unknown>) => void waiting.push(work) }));
const answered = async () => {
  for (const work of waiting.splice(0)) await work();
};

type Ctx = import("@/lib/accounting/transactions").ServiceCtx;
type BillInput = Parameters<typeof import("@/lib/accounting/billing").saveBill>[1];
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let txns: typeof import("@/lib/accounting/transactions");
let billing: typeof import("@/lib/accounting/billing");
let notes: typeof import("@/lib/accounting/notes");
let mail: typeof import("@/lib/accounting/approval-mail");
let file3b: typeof import("@/lib/accounting/gstr3b-file");
let backups: typeof import("@/lib/workspaces/auto-backup");
let copies: typeof import("@/lib/workspaces/outside-copies");
let admin: Ctx, maker: Ctx, first: Ctx, second: Ctx;
let reload: () => Promise<void>;
let ws = "", registration = "";
const L: Record<string, string> = {};

beforeAll(async () => {
  db = await createTestDatabase();
  vi.stubEnv("BREVO_API_KEY", "");
  vi.stubEnv("PROBLEM_REPORTS", "on");
  const [dbm, provision, workspaces] = await Promise.all([import("@/lib/db"), import("@/lib/workspaces/provision"), import("@/lib/auth/workspace")]);
  // One after the other: loaded together, modules that import each other wait on each other for ever.
  txns = await import("@/lib/accounting/transactions");
  billing = await import("@/lib/accounting/billing");
  notes = await import("@/lib/accounting/notes");
  mail = await import("@/lib/accounting/approval-mail");
  file3b = await import("@/lib/accounting/gstr3b-file");
  backups = await import("@/lib/workspaces/auto-backup");
  copies = await import("@/lib/workspaces/outside-copies");
  prisma = dbm.prisma;
  await prisma.platformSettings.create({ data: {} });
  await provision.ensurePermissions(prisma);
  const person = (name: string) => prisma.user.create({ data: { email: `${name.toLowerCase()}@copy.test`, name, passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date() } });
  const people = { Anand: await person("Anand"), Meena: await person("Meena"), Farid: await person("Farid"), Sunil: await person("Sunil"), Vera: await person("Vera") };
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Copy Works", code: "CPY", companyName: "Copy Works Pvt Ltd", companyEmail: "a@copy.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, people.Anand.id);
    const roleOf = { Anand: "Workspace Admin", Meena: "Accountant", Farid: "Approver", Sunil: "Approver", Vera: "Viewer" } as const;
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
  registration = (await prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: ws, gstin: "33AABCA1234F1ZG", legalName: "Copy Works", constitution: "Private Limited" } })).id;
  const party = (code: string, name: string, debtor: boolean, extra = {}) =>
    prisma.account.create({ data: { workspaceId: ws, code, name, type: debtor ? "ASSET" : "LIABILITY", subtype: debtor ? "RECEIVABLE" : "PAYABLE", partyType: debtor ? "DEBTOR" : "CREDITOR", ...extra } });
  await party("C-HOME", "Walk-in Chennai", true, { state: "33" });
  await party("C-KAR", "Buyer in Karnataka", true, { state: "29" });
  await party("C-KER", "Buyer in Kerala", true, { state: "32" });
  await party("C-REG", "Bengaluru Retail", true, { state: "29", gstin: "29AAACB5678K1Z6" });
  await party("S-REG", "Chennai Mills", false, { state: "33", gstin: "33AAACB5678K1ZH" });
  await party("S-FAR", "Bengaluru Dairy", false, { state: "29", gstin: "29AAACB5678K1Z6" });
  await party("S-SMALL", "Corner shop", false, { state: "33" });
  for (const a of await prisma.account.findMany({ where: { workspaceId: ws }, select: { id: true, code: true } })) L[a.code] = a.id;
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

describe("copies of the backups outside the database", () => {
  let server: Server;
  let refuse: string | null = null;
  const stored = new Map<string, Buffer>();
  const storage = (over: Record<string, string> = {}) => {
    const all: Record<string, string> = { REGION: "ap-south-1", BUCKET: "books", KEY_ID: "id", SECRET: "secret", ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, FOLDER: "bizacc", ...over };
    for (const [k, v] of Object.entries(all)) vi.stubEnv(`BACKUP_STORAGE_${k}`, v);
  };
  beforeAll(async () => {
    server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
        if (refuse) return void res.writeHead(403).end(`<Error><Code>${refuse}</Code></Error>`);
        stored.set(req.url!, Buffer.concat(parts));
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  });
  afterAll(() => {
    server.close();
    vi.stubEnv("BACKUP_STORAGE_REGION", "");
    vi.stubEnv("BACKUP_STORAGE_BUCKET", "");
    vi.stubEnv("BACKUP_STORAGE_KEY_ID", "");
    vi.stubEnv("BACKUP_STORAGE_SECRET", "");
  });

  it("does nothing until a storage is set up, and says so when it is only half set up", async () => {
    await backups.makeAutoBackup(ws, 7);
    storage({ REGION: "", BUCKET: "", KEY_ID: "", SECRET: "" });
    expect(await copies.runOutsideCopies()).toEqual([]);
    expect(await copies.outsideState()).toMatchObject({ storage: null, waiting: 1, last: null, missing: [] });
    storage({ SECRET: "" });
    await expect(copies.runOutsideCopies()).rejects.toThrow(/BACKUP_STORAGE_SECRET missing/);
  });

  it("copies each backup once, byte for byte, and can be restored from the copy", async () => {
    storage();
    const [kept] = await prisma.backupFile.findMany({ where: { workspaceId: ws } });
    expect(await copies.runOutsideCopies()).toEqual([{ workspace: "Copy Works", fileName: kept.fileName }]);
    const year = kept.createdAt.toISOString().slice(0, 4), time = kept.createdAt.toISOString().slice(11, 19).replaceAll(":", ""), path = `bizacc/CPY/${year}/${kept.fileName.replace(".bizacc", `-${time}.bizacc`)}`;
    expect([...stored.keys()]).toEqual([`/books/${path}`]);
    const copy = stored.get(`/books/${path}`)!;
    expect(copy.equals(Buffer.from(kept.data))).toBe(true);
    const { unpackBackup } = await import("@/lib/workspaces/backup");
    expect(unpackBackup(copy).workspace).toMatchObject({ code: "CPY" });

    expect((await backups.listAutoBackups(ws))[0].outsideAt).not.toBeNull();
    expect(await prisma.auditEvent.findFirst({ where: { workspaceId: ws, action: "AUTO_BACKUP_COPIED" } })).toMatchObject({ after: { fileName: kept.fileName, place: "Mumbai, India", path } });
    expect(await copies.runOutsideCopies()).toEqual([]);
    expect(stored.size).toBe(1);
  });

  it("keeps the reason when the storage refuses, tells the Super Admin, and tries again next time", async () => {
    await backups.makeAutoBackup(ws, 7);
    await backups.makeAutoBackup(ws, 7);
    refuse = "InvalidAccessKeyId";
    const rows = await copies.runOutsideCopies();
    // The same key would fail for every file, so the second one isn't tried.
    expect(rows.map((r) => [Boolean(r.error), Boolean(r.skipped)])).toEqual([[true, false], [false, true]]);
    expect(await copies.outsideState()).toMatchObject({ waiting: 2, error: expect.stringMatching(/doesn't know this access key/) });
    await answered();
    expect((await prisma.appProblem.findMany()).map((p) => p.message)).toEqual([expect.stringMatching(/Backup copy outside the site: .*access key/)]);
    refuse = null;
    expect((await copies.runOutsideCopies()).filter((r) => !r.error)).toHaveLength(2);
    expect(await copies.outsideState()).toMatchObject({ waiting: 0, error: null });
  });

  it("is part of the daily job, and the test button saves a small file", async () => {
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { autoBackup: "DAILY" } });
    await prisma.backupFile.deleteMany({ where: { workspaceId: ws } });
    const { runDailyJob } = await import("@/lib/daily-job");
    expect((await runDailyJob()).record).toMatchObject({ backups: 1, copies: 1, failed: 0 });
    expect(await copies.testOutsideStorage("Root")).toEqual({ path: "bizacc/test/bizacc-storage-test.txt", bucket: "books", place: "Mumbai, India", region: "ap-south-1" });
    expect(stored.get("/books/bizacc/test/bizacc-storage-test.txt")!.toString()).toMatch(/^BIZACC storage test/);
  });
});

describe("emails about approvals", () => {
  const settings = async (data: object) => {
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data });
    await reload();
  };
  const enter = (amount: string, description: string, ctx = maker) =>
    txns.createTransaction(ctx, { type: "EXPENSE", date: "2026-12-20", amount, description, debitAccountId: L["EXP-RENT"], creditAccountId: L["BANK-PRIMARY"] } as never, { source: "MANUAL", intent: "submit" });
  /** Who was written to since the last look, and about what. */
  const sent = async () => {
    await answered();
    const rows = await prisma.notificationLog.findMany({ where: { template: "APPROVAL_UPDATE" }, orderBy: { toEmail: "asc" } });
    await prisma.notificationLog.deleteMany({ where: { template: "APPROVAL_UPDATE" } });
    return rows.map((r) => ({ to: r.toEmail.split("@")[0], subject: r.subject, body: r.devBody ?? "" }));
  };
  const who = (rows: { to: string; subject: string }[]) => rows.map((r) => `${r.to}: ${r.subject}`);
  /** As if the emails and decisions so far were this many minutes older. */
  const minutesPass = async (n: number) => {
    await prisma.$executeRaw`UPDATE workspace_memberships SET "approvalMailAt" = "approvalMailAt" - ${n} * interval '1 minute' WHERE "workspaceId" = ${ws}`;
    await prisma.$executeRaw`UPDATE approvals SET "createdAt" = "createdAt" - ${n} * interval '1 minute' WHERE "workspaceId" = ${ws}`;
  };
  const refOf = (t: { number: number }) => `TXN-${String(t.number).padStart(4, "0")}`;
  let a: Awaited<ReturnType<typeof enter>>, b: typeof a;

  beforeAll(() => settings({ requireApproval: true }));
  beforeEach(() => void waiting.splice(0));

  it("tells everyone who can approve, once, and not whoever entered it", async () => {
    a = await enter("12500", "Office rent for December");
    const mails = await sent();
    expect(who(mails)).toEqual(["anand", "farid", "sunil"].map((p) => `${p}: ${refOf(a)} is waiting for your approval`));
    expect(mails[1].body).toMatch(new RegExp(`Hi Farid,[\\s\\S]*${refOf(a)}: ₹12,500.00, Office rent for December, entered by Meena\\.[\\s\\S]*/w/${ws}/approvals`));
    // More entries while the first still waits: they know to look.
    b = await enter("900", "Stationery");
    expect(await sent()).toEqual([]);
  });

  it("tells whoever entered it when it is approved, and at once when it is rejected", async () => {
    await txns.decideApproval(first, a.id, "APPROVED");
    // The approvers now hear about the second entry, the only one left.
    const mails = await sent(), left = `${refOf(b)} is waiting for your approval`;
    expect(who(mails)).toEqual([`anand: ${left}`, `farid: ${left}`, `meena: ${refOf(a)} was approved`, `sunil: ${left}`]);
    expect(mails[2].body).toMatch(/was approved by Farid\. It still has to be posted\.[\s\S]*Open the entry/);
    await txns.decideApproval(second, b.id, "REJECTED", "No bill attached");
    const [rejected] = await sent();
    expect([rejected.to, rejected.subject]).toEqual(["meena", `${refOf(b)} was rejected`]);
    expect(rejected.body).toContain(`${refOf(b)} (₹900.00, Stationery) was rejected by Sunil: "No bill attached"`);
  });

  it("writes to approvers again once nothing older waits", async () => {
    await txns.submitTransaction(maker, b.id);
    expect(who(await sent())).toEqual(["anand", "farid", "sunil"].map((p) => `${p}: ${refOf(b)} is waiting for your approval`));
  });

  it("sends one email when two things happen at the same moment", async () => {
    await txns.decideApproval(first, b.id, "REJECTED", "Still no bill");
    await Promise.all([mail.sendApprovalNews(ws), mail.sendApprovalNews(ws), mail.sendApprovalNews(ws)]);
    expect(who(await sent())).toEqual([`meena: ${refOf(b)} was rejected`]);
  });

  it("reminds each morning, but not the person who already gave the first of two approvals", async () => {
    await settings({ requireApproval: false, secondApprovalThreshold: "50000" });
    const big = await enter("75000", "New printer");
    expect(await sent()).toHaveLength(3);
    await txns.decideApproval(first, big.id, "APPROVED");
    // One approval of two is nothing to tell yet.
    expect(await sent()).toEqual([]);
    expect(await mail.runApprovalReminders()).toEqual([{ workspace: "Copy Works", emails: 2 }]);
    const mails = await sent();
    expect(mails.map((m) => m.to)).toEqual(["anand", "sunil"]);
    expect(mails[1].body).toContain("Farid approved it; a second person has to as well.");
    // Told of a rejection just now, so an approval alone waits: until the morning, or an hour later.
    await txns.decideApproval(second, big.id, "APPROVED");
    expect(await sent()).toEqual([]);
    expect(await mail.runApprovalReminders()).toEqual([{ workspace: "Copy Works", emails: 1 }]);
    expect(who(await sent())).toEqual([`meena: ${refOf(big)} was approved`]);
  });

  it("tells of approvals at most once an hour", async () => {
    const one = await enter("51000", "Shelves"), two = await enter("52000", "Racks");
    for (const t of [one, two]) for (const by of [first, second]) await txns.decideApproval(by, t.id, "APPROVED");
    expect((await sent()).filter((m) => m.to === "meena")).toEqual([]);
    await minutesPass(61);
    const three = await enter("53000", "Lamps");
    await txns.decideApproval(first, three.id, "APPROVED");
    await txns.decideApproval(second, three.id, "APPROVED");
    const [m, ...none] = (await sent()).filter((x) => x.to === "meena");
    // With the two that were held back.
    expect([m.subject, none.length]).toEqual(["3 of your entries were approved", 0]);
    expect([one, two, three].every((t) => m.body.includes(`${refOf(t)} (`))).toBe(true);
  });

  it("isn't misled by a clock that runs behind the database's", async () => {
    const t = await enter("54000", "Fans");
    const behind = new Date(Date.now() - 5000);
    expect((await mail.sendApprovalNews(ws, { now: behind })).map((m) => m.subject)).toEqual(Array(3).fill(`${refOf(t)} is waiting for your approval`));
    expect(await mail.sendApprovalNews(ws, { now: behind })).toEqual([]);
    await txns.decideApproval(admin, t.id, "REJECTED", "Test");
    await sent();
  });

  it("lists supplier payments made together as one", async () => {
    const pay = await enter("60000", "Alpha"), other = await enter("70000", "Beta");
    await prisma.supplierPayment.create({
      data: {
        workspaceId: ws, number: "SP/26-27/0001", accountId: L["BANK-PRIMARY"], payDate: new Date("2026-12-24"), total: "130000", requestId: randomUUID(), createdById: maker.user.id, createdByName: "Meena",
        lines: { create: [pay, other].map((t, i) => ({ partyId: L[i ? "S-FAR" : "S-REG"], amount: t.amount, transactionId: t.id, bankChangedAt: new Date(), accountLast4: "0017" })) },
      },
    });
    const [m] = await sent();
    expect(m.subject).toBe("SP/26-27/0001 is waiting for your approval");
    expect(m.body).toContain("SP/26-27/0001: ₹1,30,000.00 to 2 suppliers, made by Meena.");
    for (const t of [pay, other]) await txns.decideApproval(admin, t.id, "REJECTED", "Call them first");
    const [back, ...none] = await sent();
    expect([back.to, back.subject, none.length]).toEqual(["meena", "SP/26-27/0001 was rejected", 0]);
    expect(back.body).toMatch(/SP\/26-27\/0001 \(₹1,30,000\.00 to 2 suppliers\) was rejected by Anand: "Call them first"[\s\S]*are due again[\s\S]*\/supplier-payments\//);
    await prisma.supplierPayment.deleteMany({ where: { workspaceId: ws } });
  });

  it("stays quiet when the workspace turned these emails off", async () => {
    await settings({ approvalEmails: false, requireApproval: true });
    const c = await enter("100", "Tea");
    expect(await sent()).toEqual([]);
    expect(await mail.runApprovalReminders()).toEqual([]);
    await txns.decideApproval(first, c.id, "REJECTED", "Test");
    await settings({ approvalEmails: true, requireApproval: false, secondApprovalThreshold: null });
  });
});

describe("the GSTR-3B file", () => {
  const save = (o: Partial<BillInput> & { price: string; rate?: string }) => {
    const { price, rate = "18", ...rest } = o;
    const sale = !rest.party || rest.party.startsWith("C-");
    return billing.saveBill(admin, {
      account: sale ? L["INC-SALES"] : L["EXP-RENT"], date: "2026-11-10", due: "2026-12-10", payment: false, taxAccount: sale ? L["TAX-OUTPUT"] : L["TAX-INPUT"], rate: "0", gst: "local", reference: sale ? "" : randomUUID().slice(0, 8), registration, place: "33", requestId: randomUUID(),
      items: [{ name: "Goods", qty: "1", price, hsn: "9403", gstRate: rate }], ...rest, party: L[rest.party ?? "C-HOME"],
    });
  };
  const input = (over = {}) => ({ registration, period: "2026-11", filedOn: "2026-12-20", ...over });
  const make = async (over = {}) => file3b.gstr3bFile(admin, input(over));

  it("fills each table from the books", async () => {
    await save({ price: "1000" });
    await save({ price: "300", rate: "0", gst: "none" });
    await save({ party: "C-KAR", price: "2000", gst: "interstate", place: "29" });
    // Above ₹1 lakh this goes in GSTR-1's table 5, with a credit note on it in 9B.
    const large = await save({ party: "C-KER", price: "200000", gst: "interstate", place: "32" });
    await notes.saveNote(admin, { against: large.id, reference: "", date: "2026-11-20", reason: "DISCOUNT", account: L["INC-SALES"], taxAccount: L["TAX-OUTPUT"], items: [{ name: "Goods", qty: "1", price: "10000", gstRate: "18", hsn: "9403" }], requestId: randomUUID() } as never);
    await save({ party: "C-REG", price: "5000", gst: "interstate", place: "29", partyGstin: "29AAACB5678K1Z6" });
    await save({ party: "C-REG", price: "4000", gst: "interstate", place: "29", partyGstin: "29AAACB5678K1Z6", supplyType: "SEZ" });
    await save({ party: "S-REG", price: "4000", partyGstin: "33AAACB5678K1ZH" });
    await save({ party: "S-SMALL", price: "1000", reverseCharge: true });
    await save({ party: "S-REG", price: "700", rate: "0", gst: "none", partyGstin: "33AAACB5678K1ZH" });
    await save({ party: "S-FAR", price: "500", rate: "0", gst: "none", partyGstin: "29AAACB5678K1Z6" });
    await save({ party: "S-SMALL", price: "250", rate: "0", gst: "none" });

    const { figures, notes: says, label } = await make({ interest: { cgst: "12.50", sgst: "12.50" } });
    const json = file3b.gstr3bJson(figures);
    expect([label, json.gstin, json.ret_period]).toEqual(["November 2026", "33AABCA1234F1ZG", "112026"]);
    expect(json.sup_details).toEqual({
      // 1,000 + 2,000 + 2,00,000 − 10,000 + 5,000; the SEZ sale is zero-rated and apart.
      osup_det: { txval: 198000, iamt: 35460, camt: 90, samt: 90, csamt: 0 },
      osup_zero: { txval: 4000, iamt: 720, csamt: 0 },
      osup_nil_exmp: { txval: 300 },
      isup_rev: { txval: 1000, iamt: 0, camt: 90, samt: 90, csamt: 0 },
      osup_nongst: { txval: 0 },
    });
    expect(json).toHaveProperty("inter_sup", { unreg_details: [{ pos: "29", txval: 2000, iamt: 360 }, { pos: "32", txval: 190000, iamt: 34200 }], comp_details: [], uin_details: [] });
    const of = (rows: { ty: string }[], ty: string) => rows.find((r) => r.ty === ty);
    expect([of(json.itc_elg.itc_avl, "OTH"), of(json.itc_elg.itc_avl, "ISRC"), json.itc_elg.itc_net]).toEqual([
      { ty: "OTH", iamt: 0, camt: 360, samt: 360, csamt: 0 }, { ty: "ISRC", iamt: 0, camt: 90, samt: 90, csamt: 0 }, { iamt: 0, camt: 450, samt: 450, csamt: 0 },
    ]);
    expect(json.inward_sup.isup_details).toEqual([{ ty: "GST", inter: 500, intra: 700 }, { ty: "NONGST", inter: 0, intra: 0 }]);
    expect(json.intr_ltfee.intr_details).toEqual({ iamt: 0, camt: 12.5, samt: 12.5, csamt: 0 });
    expect(says).toEqual([expect.stringMatching(/isn't marked as filed/), expect.stringMatching(/outside GST altogether/), expect.stringMatching(/₹250\.00 of bills without GST/)]);
  });

  it("can leave out what the portal fills from GSTR-1", async () => {
    const json = file3b.gstr3bJson((await make()).figures, { own: true });
    expect(Object.keys(json)).toEqual(["gstin", "ret_period", "sup_details", "itc_elg", "inward_sup", "intr_ltfee"]);
    expect(json.sup_details).toEqual({ isup_rev: { txval: 1000, iamt: 0, camt: 90, samt: 90, csamt: 0 } });
  });

  it("keeps to the filed GSTR-1 when the books change after it", async () => {
    const waitingReview = await prisma.transaction.findMany({ where: { workspaceId: ws, voucherType: "SALES", partyGstin: { not: null } } });
    const { snapshotOf } = await import("@/lib/accounting/gstr1-amend");
    const { gstr1Report } = await import("@/lib/accounting/gst-register");
    expect(waitingReview).toHaveLength(2);
    const r = (await gstr1Report(ws, registration, "2026-11"))!;
    const heads = Object.fromEntries(r.gstr3b.heads.map((h) => [h.head, h.output])) as Record<"igst" | "cgst" | "sgst", string>;
    const snapshot = snapshotOf("2026-11", r.report, { taxable: r.gstr3b.taxable, nil: r.gstr3b.nil, zeroRated: r.gstr3b.zeroRated, output: heads });
    await prisma.gstr1Filing.create({ data: { workspaceId: ws, registrationId: registration, period: "2026-11", filedOn: new Date("2026-12-11"), snapshot: snapshot as object, requestId: randomUUID(), createdById: admin.user.id, createdByName: "Anand" } });
    await save({ party: "C-KAR", price: "9000", gst: "interstate", place: "29" });
    const { figures, notes: says } = await make();
    expect([figures.taxed.taxable, figures.taxed.igst, figures.zeroRated.igst, figures.unregistered]).toEqual(["198000.00", "35460.00", "720.00", [{ place: "29", taxable: "2000.00", igst: "360.00" }, { place: "32", taxable: "190000.00", igst: "34200.00" }]]);
    expect(says.some((n) => /marked as filed/.test(n))).toBe(false);
  });

  it("is refused for a period that isn't over, or of the wrong length", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T06:00:00Z") });
    await expect(make({ period: "2026-12" })).rejects.toThrow(/December 2026 isn't over yet/);
    await expect(make({ period: "2026-Q3" })).rejects.toThrow(/files monthly/);
    vi.useRealTimers();
  });
});
