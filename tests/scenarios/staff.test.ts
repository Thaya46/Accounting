/**
 * Milestone 25: employees who sign in, the leave they ask for and the expenses they claim back. Runs on its own
 * fresh PostgreSQL database, on Thursday 24 December 2026. No email leaves: they are only logged.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

type Ctx = import("@/lib/workspace-admin/common").AdminCtx;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let txns: typeof import("@/lib/accounting/transactions");
let pr: typeof import("@/lib/accounting/payroll");
let at: typeof import("@/lib/accounting/attendance");
let st: typeof import("@/lib/accounting/staff");
let lr: typeof import("@/lib/accounting/leave-requests");
let ec: typeof import("@/lib/accounting/expense-claims");
let pay: typeof import("@/lib/accounting/my-pay");
let alter: typeof import("@/lib/accounting/alter");
let contextOf: (email: string) => Promise<Ctx>;
let admin: Ctx, books: Ctx, payroll: Ctx, approver: Ctx, asha: Ctx, meenaStaff: Ctx;
let ws = "", bank = "";
const ids: Record<"asha" | "bala" | "meena" | "paul", string> = { asha: "", bala: "", meena: "", paul: "" };
const type: Record<string, string> = {};
const comp: Record<string, string> = {};
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
let clock = new Date("2026-12-24T06:00:00Z").getTime();
const later = (minutes = 1) => void vi.setSystemTime((clock += minutes * 60_000));
/** Emails go out after the answer: wait for the one expected. */
const mailed = (toEmail: string, subject: RegExp) => vi.waitFor(async () => {
  const rows = await prisma.notificationLog.findMany({ where: { toEmail }, select: { subject: true, status: true } });
  const hit = rows.find((r) => subject.test(r.subject));
  if (!hit) throw new Error(`no email to ${toEmail} like ${subject}: ${rows.map((r) => r.subject).join(" | ")}`);
  expect(hit.status).toBe("DEV_LOGGED");
}, { timeout: 5000, interval: 50 });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: clock });
  db = await createTestDatabase();
  const [dbm, provision, workspaces] = await Promise.all([import("@/lib/db"), import("@/lib/workspaces/provision"), import("@/lib/auth/workspace")]);
  // One after the other: loaded together, modules that import each other wait on each other for ever.
  txns = await import("@/lib/accounting/transactions");
  pr = await import("@/lib/accounting/payroll");
  at = await import("@/lib/accounting/attendance");
  st = await import("@/lib/accounting/staff");
  lr = await import("@/lib/accounting/leave-requests");
  ec = await import("@/lib/accounting/expense-claims");
  pay = await import("@/lib/accounting/my-pay");
  alter = await import("@/lib/accounting/alter");
  prisma = dbm.prisma;
  await prisma.platformSettings.create({ data: {} });
  const permissions = await provision.ensurePermissions(prisma);
  const person = (name: string, extra = {}) => prisma.user.create({ data: { email: `${name.toLowerCase()}@staff.test`, name, passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date(), ...extra } });
  const people = { Anand: await person("Anand"), Meena: await person("Meena"), Paul: await person("Paul"), Farid: await person("Farid") };
  await person("Root", { platformRole: "SUPER_ADMIN" });
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Staff Works", code: "STF", companyName: "Staff Works Pvt Ltd", companyEmail: "a@staff.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, people.Anand.id);
    const roleOf = { Anand: "Workspace Admin", Meena: "Accountant", Paul: "Viewer", Farid: "Approver" } as const;
    for (const [name, role] of Object.entries(roleOf)) {
      await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: people[name as keyof typeof people].id, roleId: roles[role], status: "ACTIVE", ...(name === "Paul" ? { permissions: { create: { permissionId: permissions.find((p) => p.key === "PAYROLL_MANAGE")!.id } } } : {}) } });
    }
    // An older workspace, made before the Employee role existed.
    await tx.role.delete({ where: { id: roles.Employee } });
    return workspace.id;
  }, { timeout: 60_000 });
  contextOf = async (email) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { email } });
    const r = await workspaces.loadWorkspaceContext({ id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: false }, ws);
    if (!r.ok) throw new Error(`access ${r.error}`);
    return { ...r.ctx, meta: { ip: "127.0.0.1", userAgent: "vitest" } };
  };
  admin = await contextOf("anand@staff.test");
  books = await contextOf("meena@staff.test");
  payroll = await contextOf("paul@staff.test");
  approver = await contextOf("farid@staff.test");
  bank = (await prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "BANK-PRIMARY" } })).id;
  for (const c of await pr.listComponents(ws)) comp[c.name] = c.id;
  const employee = async (name: string, joinDate: string, basic: string) => (await pr.saveEmployee(admin, {
    code: "", name, designation: "", department: name === "Paul Raj" ? "Office" : "Sales", gender: "", dateOfBirth: "", joinDate, leaveDate: "", pan: "", uan: "", esiNumber: "", bankName: "", ifsc: "",
    pf: false, pfFullWages: false, eps: false, esi: false, pt: false, isActive: true, salary: [{ componentId: comp.Basic, amount: basic }],
  })).id;
  ids.asha = await employee("Asha Nair", "2024-06-01", "31000");
  ids.bala = await employee("Bala K", "2025-01-10", "20000");
  ids.meena = await employee("Meena R", "2023-01-01", "40000");
  ids.paul = await employee("Paul Raj", "2023-01-01", "40000");
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

describe("logins for employees", () => {
  it("invites someone new with a role that sees nothing but their own pages", async () => {
    await expect(st.giveLogin(payroll, ids.asha, { email: "asha@home.test" })).rejects.toThrow(/Manage users/);
    await expect(st.giveLogin(books, ids.asha, { email: "asha@home.test" })).rejects.toThrow(/payroll/i);
    const r = await st.giveLogin(admin, ids.asha, { email: " Asha@Home.test " });
    expect([r.how, r.email, r.delivery?.status]).toEqual(["INVITED", "asha@home.test", "DEV_LOGGED"]);
    expect((await st.employeeLogins(ws)).get(ids.asha)).toMatchObject({ state: "INVITED", email: "asha@home.test", role: "Employee" });
    // The payslip email was empty, so it is filled in as well.
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: ids.asha } })).email).toBe("asha@home.test");
    // Accepting the invitation.
    const user = await prisma.user.update({ where: { email: "asha@home.test" }, data: { passwordHash: "x", status: "ACTIVE" } });
    await prisma.workspaceMembership.update({ where: { workspaceId_userId: { workspaceId: ws, userId: user.id } }, data: { status: "ACTIVE" } });
    asha = await contextOf("asha@home.test");
    expect([...asha.permissions]).toEqual([]);
    expect((await st.requireEmployee(asha)).name).toBe("Asha Nair");
  });

  it("links someone who already signs in here, and keeps one login to one employee", async () => {
    await expect(st.giveLogin(admin, ids.bala, { email: "root@staff.test" })).rejects.toThrow(/administrator/);
    await expect(st.giveLogin(admin, ids.bala, { email: "asha@home.test" })).rejects.toThrow(/already Asha Nair's/);
    await expect(st.giveLogin(admin, ids.asha, { email: "other@home.test" })).rejects.toThrow(/already signs in as asha/);
    // Whoever runs payroll can link a person who is here already.
    expect((await st.giveLogin(payroll, ids.meena, { email: "meena@staff.test" })).how).toBe("LINKED");
    expect((await st.giveLogin(payroll, ids.paul, { email: "paul@staff.test" })).how).toBe("LINKED");
    expect((await contextOf("meena@staff.test")).permissions.has("TRANSACTION_POST")).toBe(true);
    meenaStaff = await contextOf("meena@staff.test");
    expect(await prisma.role.count({ where: { workspaceId: ws, name: "Employee" } })).toBe(1);
  });

  it("closes a login that was only for being an employee, and opens it again", async () => {
    await st.giveLogin(admin, ids.bala, { email: "bala@home.test" });
    const user = await prisma.user.update({ where: { email: "bala@home.test" }, data: { passwordHash: "x", status: "ACTIVE" } });
    const where = { workspaceId_userId: { workspaceId: ws, userId: user.id } };
    await prisma.workspaceMembership.update({ where, data: { status: "ACTIVE" } });
    expect((await st.removeLogin(admin, ids.bala)).closed).toBe(true);
    expect((await prisma.workspaceMembership.findUniqueOrThrow({ where })).status).toBe("DISABLED");
    expect((await st.giveLogin(admin, ids.bala, { email: "bala@home.test" })).how).toBe("REOPENED");
    expect((await prisma.workspaceMembership.findUniqueOrThrow({ where })).status).toBe("ACTIVE");
    // Someone with work of their own here keeps it.
    expect((await st.removeLogin(admin, ids.meena)).closed).toBe(false);
    await st.giveLogin(admin, ids.meena, { email: "meena@staff.test" });
  });

  it("shows an employee only their own posted payslips", async () => {
    const run = await pr.startPayRun(admin, "2026-11");
    const me = await st.requireEmployee(asha);
    expect((await pay.myPayslips(asha, me)).slips).toEqual([]);
    const lines = await prisma.payRunLine.findMany({ where: { payRunId: run.id } });
    const mine = lines.find((l) => l.employeeId === ids.asha)!, other = lines.find((l) => l.employeeId === ids.bala)!;
    expect(await pay.myPayslip(asha, me, mine.id)).toBeNull();
    await pr.postRun(admin, run.id, { date: "2026-11-30" });
    const { years } = await pay.myPayslips(asha, me);
    expect(years.map((y) => [y.year, y.net, y.slips.length])).toEqual([["FY 2026-27", "31000.00", 1]]);
    expect((await pay.myPayslip(asha, me, mine.id))?.slips.map((s) => s.name)).toEqual(["Asha Nair"]);
    expect(await pay.myPayslip(asha, me, other.id)).toBeNull();
  });
});

describe("asking for leave", () => {
  const ask = (ctx: Ctx, from: string, to = "", over: { half?: boolean; kind?: string; note?: string } = {}) => lr.requestLeave(ctx, { leaveTypeId: type[over.kind ?? "CL"], from, to, half: over.half ?? false, note: over.note ?? "" });
  const marks = async (id: string) => (await prisma.attendanceDay.findMany({ where: { employeeId: id }, orderBy: { date: "asc" } })).map((m) => `${m.date.toISOString().slice(5, 10)} ${Number(m.leave)}/${Number(m.absent)}`);
  let trip = "";

  it("counts the working days, tells payroll, and marks nothing yet", async () => {
    await at.saveCalendar(admin, { weeklyOffs: [0], altSaturdays: false, leaveYearStart: 1, leaveFrom: "2026-01-01" });
    await at.addHolidays(admin, "25/12/2026 Christmas\n01/01/2027 New Year");
    const mine = await lr.myLeave(asha, await st.requireEmployee(asha));
    for (const t of mine.types) type[t.code] = t.id;
    expect(mine.here).toBe(true);
    // Friday the 25th is a holiday and the 27th a Sunday.
    const r = await ask(asha, "2026-12-24", "2026-12-29", { note: "Family visit" });
    trip = r.id;
    // Casual leave starts afresh each year, as balances did here; earned leave from before them isn't known until it is entered.
    expect(mine.types.filter((t) => t.tracked).map((t) => t.code).sort()).toEqual(["CL", "SL"]);
    const earned = mine.types.find((t) => t.code === "EL")!.id;
    await at.saveOpenings(admin, ids.asha, { [earned]: "0" });
    expect((await lr.myLeave(asha, await st.requireEmployee(asha))).types.find((t) => t.code === "EL")).toMatchObject({ tracked: true });
    expect(r.days).toBe(4);
    expect(await marks(ids.asha)).toEqual([]);
    await mailed("paul@staff.test", /^Asha Nair asks for leave/);
    await mailed("anand@staff.test", /^Asha Nair asks for leave/);
    expect(await prisma.notificationLog.count({ where: { toEmail: "meena@staff.test", subject: { contains: "asks for leave" } } })).toBe(0);
  });

  it("refuses what can't be right", async () => {
    await expect(ask(asha, "2026-12-29")).rejects.toThrow(/already asked/);
    await expect(ask(asha, "2026-12-27")).rejects.toThrow(/already asked/);
    await expect(ask(asha, "2027-01-03")).rejects.toThrow(/weekly offs or holidays/);
    await expect(ask(asha, "2027-01-05", "2027-01-04")).rejects.toThrow(/before the first/);
    await expect(ask(asha, "2027-01-05", "2027-01-06", { half: true })).rejects.toThrow(/one day/);
    await expect(ask(asha, "2026-08-01")).rejects.toThrow(/90 days/);
    await expect(ask(asha, "2028-01-10")).rejects.toThrow(/year ahead/);
    await expect(ask(approver, "2027-01-05")).rejects.toThrow(/linked/);
    await expect(lr.leaveRequests(asha)).rejects.toThrow(/payroll/i);
    await expect(lr.decideLeave(asha, trip, true, "")).rejects.toThrow(/payroll/i);
    await expect(lr.cancelRequest(meenaStaff, trip)).rejects.toThrow(/isn't here/);
  });

  it("shows payroll who else is away and what is left, and marks the days once approved", async () => {
    await at.recordLeave(admin, { employeeId: ids.bala, what: type.SL, from: "2026-12-28", to: "", half: false, countOffs: false });
    await at.saveMarks(admin, [{ employeeId: ids.asha, date: "2026-12-24", leaveTypeId: null, leave: "0", absent: "1" }]);
    const { pending } = await lr.leaveRequests(payroll);
    expect(pending.map((r) => [r.employee.name, r.days, r.balance, r.left, r.away])).toEqual([["Asha Nair", 4, 12, 8, ["Bala K"]]]);
    later();
    await lr.decideLeave(payroll, trip, true, "Enjoy");
    // Leave takes the place of the absence marked on the 24th.
    expect(await marks(ids.asha)).toEqual(["12-24 1/0", "12-26 1/0", "12-28 1/0", "12-29 1/0"]);
    await expect(lr.decideLeave(payroll, trip, false, "Changed my mind")).rejects.toThrow(/already decided/);
    await mailed("asha@home.test", /^Your leave is approved/);
    const mine = await lr.myLeave(asha, await st.requireEmployee(asha));
    expect(mine.requests[0]).toMatchObject({ status: "APPROVED", decidedBy: "Paul", reason: "Enjoy", open: false });
    expect(mine.types.find((t) => t.code === "CL")).toMatchObject({ balance: 11, planned: 3 });
    await expect(lr.cancelRequest(asha, trip)).rejects.toThrow(/already begun/);
  });

  it("lets payroll take leave back, keeping what else is marked", async () => {
    await at.saveMarks(admin, [{ employeeId: ids.asha, date: "2026-12-30", leaveTypeId: type.SL, leave: "1", absent: "0" }]);
    await expect(lr.undoLeave(payroll, trip, "")).rejects.toThrow(/reason/);
    await lr.undoLeave(payroll, trip, "Needed at the shop");
    expect(await marks(ids.asha)).toEqual(["12-30 1/0"]);
    await mailed("asha@home.test", /^Your leave was taken back/);
    // The days are free to ask for again, except the one with other leave.
    await expect(ask(asha, "2026-12-29", "2026-12-30")).rejects.toThrow(/already on leave on 30 Dec/);
  });

  it("clears approved leave the employee no longer needs, and corrects a draft pay run with it", async () => {
    const run = await pr.startPayRun(admin, "2026-12");
    const paid = async () => (await pr.payRunView(admin, run.id))!.lines.find((l) => l.name === "Asha Nair")!.paidDays;
    const { id } = await ask(asha, "2026-12-28", "2026-12-29", { kind: "LWP" });
    expect(await paid()).toBe("31");
    await lr.decideLeave(payroll, id, true, "");
    expect(await paid()).toBe("29");
    // Asha has no permissions at all, and still may cancel what hasn't begun.
    expect((await lr.cancelRequest(asha, id)).approved).toBe(true);
    expect(await paid()).toBe("31");
    await mailed("paul@staff.test", /^Asha Nair took back/);
  });

  it("keeps people from deciding on their own leave, unless they are the admin", async () => {
    const paul = await contextOf("paul@staff.test");
    const { id } = await ask(paul, "2027-01-04", "", { half: true });
    expect((await lr.leaveRequests(paul)).pending.map((r) => [r.days, r.own])).toEqual([[0.5, true]]);
    await expect(lr.decideLeave(paul, id, true, "")).rejects.toThrow(/own leave/);
    await expect(lr.decideLeave(admin, id, false, "")).rejects.toThrow(/reason/);
    await lr.decideLeave(admin, id, false, "Stock count that day");
    expect(await marks(ids.paul)).toEqual([]);
    expect(await lr.leaveRequestsWaiting(ws)).toBe(0);
  });

  it("stops leave once someone has left, but not their payslips", async () => {
    await prisma.employee.update({ where: { id: ids.bala }, data: { leaveDate: day("2026-12-20") } });
    const bala = await contextOf("bala@home.test");
    await expect(ask(bala, "2027-01-05")).rejects.toThrow(/while you work here/);
    expect((await pay.myPayslips(bala, await st.requireEmployee(bala))).slips).toHaveLength(1);
    await prisma.employee.update({ where: { id: ids.bala }, data: { leaveDate: null } });
  });
});

describe("expense claims", () => {
  const jpeg = (n: number) => ({ name: `bill ${n}.jpg`, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n, 1, 2, 3]) });
  const accounts: Record<string, string> = {};
  let travel = "", trip = "";
  const claim = (lines: [string, string, string][], title = "Client visit") => ec.saveClaim(asha, null, { title, lines: lines.map(([date, description, amount]) => ({ date, description, categoryId: travel, amount })) });
  const review = async (id: string, amounts?: string[], note = "", date = "2026-12-24") => {
    const v = (await ec.claimView(books, id))!;
    return { date, note, lines: v.lines.map((l, i) => ({ id: l.id, accountId: l.accountId!, amount: amounts?.[i] ?? l.amount })) };
  };
  const state = async (id: string) => (await ec.claimView(books, id))?.state;
  const balance = async (name: string) => {
    const rows = await prisma.journalLine.findMany({ where: { account: { workspaceId: ws, name } }, select: { debit: true, credit: true } });
    return rows.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);
  };

  it("is the employee's own until sent, bills and all", async () => {
    for (const a of await prisma.account.findMany({ where: { workspaceId: ws } })) accounts[a.name] = a.id;
    travel = (await ec.claimCategories(ws)).find((c) => /travel/i.test(c.name))!.id;
    await expect(claim([["2026-12-25", "Taxi", "100"]])).rejects.toThrow(/future/);
    await expect(claim([["2025-01-01", "Taxi", "100"]])).rejects.toThrow(/too long ago/);
    await expect(claim([["2026-12-20", "Taxi", "0"]])).rejects.toThrow();
    const c = await claim([["2026-12-20", "Train to Chennai", "1240.50"], ["2026-12-21", "Hotel", "3000"]]);
    trip = c.id;
    expect(c.number).toBe("EC/26-27/0001");
    await ec.addReceipt(asha, trip, jpeg(1));
    const second = await ec.addReceipt(asha, trip, jpeg(2));
    await expect(ec.addReceipt(asha, trip, jpeg(2))).rejects.toThrow(/already on the claim/);
    await expect(ec.addReceipt(asha, trip, { name: "x.exe", bytes: new Uint8Array([0x4d, 0x5a, 0, 0]) })).rejects.toThrow(/photo/);
    await expect(ec.addReceipt(meenaStaff, trip, jpeg(3))).rejects.toThrow(/isn't here/);
    expect(await ec.claimView(books, trip)).toBeNull();
    await expect(ec.receiptFile(books, trip, second.id)).rejects.toThrow(/not found/);
    expect((await ec.listClaims(books)).length).toBe(0);
    await expect(ec.listClaims(asha)).rejects.toThrow(/permission/);
    await ec.sendClaim(asha, trip);
    await mailed("meena@staff.test", /^Asha Nair claims .*4,240\.50: Client visit/);
    expect((await ec.receiptFile(books, trip, second.id)).contentType).toBe("image/jpeg");
    await expect(ec.saveClaim(asha, trip, { title: "Changed", lines: [{ date: "2026-12-20", description: "Taxi", amount: "1" }] })).rejects.toThrow(/already sent/);
    await expect(ec.deleteClaim(asha, trip)).rejects.toThrow(/already sent/);
  });

  it("goes back to be put right, and comes again", async () => {
    await expect(ec.refuseClaim(asha, trip, "no reason")).rejects.toThrow(/permission/);
    await ec.refuseClaim(books, trip, "Whose hotel bill is this?");
    await mailed("asha@home.test", /was sent back/);
    expect((await ec.claimView(asha, trip))).toMatchObject({ state: "REJECTED", note: "Whose hotel bill is this?", mine: true });
    await ec.saveClaim(asha, trip, { title: "Client visit to Chennai", lines: [{ date: "2026-12-20", description: "Train to Chennai", categoryId: travel, amount: "1240.50" }, { date: "2026-12-21", description: "Hotel, one night", categoryId: travel, amount: "3000" }] });
    await ec.sendClaim(asha, trip);
    expect(await ec.takeBackClaim(asha, trip)).toBe("EC/26-27/0001");
    await ec.sendClaim(asha, trip);
    expect(await ec.claimsWaiting(ws)).toBe(1);
  });

  it("books what is approved as owed to the employee", async () => {
    await expect(ec.approveClaim(approver, trip, await review(trip))).rejects.toThrow(/permission/);
    await expect(ec.approveClaim(books, trip, await review(trip, ["1240.50", "3000.01"]))).rejects.toThrow(/up to/);
    await expect(ec.approveClaim(books, trip, await review(trip, ["1240.50", "2500"]))).rejects.toThrow(/Say why/);
    await expect(ec.approveClaim(books, trip, await review(trip, ["0", "0"]))).rejects.toThrow(/Nothing is approved/);
    await expect(ec.approveClaim(books, trip, await review(trip, undefined, "", "2026-12-25"))).rejects.toThrow(/future/);
    const r = await ec.approveClaim(books, trip, await review(trip, ["1240.50", "2500"], "Hotel limit is 2,500"));
    expect([r.posted, r.less]).toEqual([true, true]);
    expect(await state(trip)).toBe("TO_PAY");
    expect(await balance("Staff claims payable")).toBeCloseTo(-3740.5);
    await mailed("asha@home.test", /is approved/);
    await expect(ec.approveClaim(books, trip, await review(trip))).rejects.toThrow(/already reviewed/);
    const v = (await ec.claimView(books, trip))!;
    const row = await prisma.transaction.findUniqueOrThrow({ where: { id: v.voucher!.id } });
    expect(await alter.alterStatus(prisma, admin, row)).toMatchObject({ blocked: expect.stringContaining("expense claim EC/26-27/0001") });
  });

  it("pays several claims of one person together, and notices when that is undone", async () => {
    const b = await claim([["2026-12-22", "Courier", "259.50"]], "Courier");
    await ec.sendClaim(asha, b.id);
    const order = { claimIds: [trip, b.id], accountId: bank, date: "2026-12-24", reference: "UTR123" };
    await expect(ec.payClaims(books, order)).rejects.toThrow(/isn't waiting to be paid/);
    await ec.approveClaim(books, b.id, await review(b.id));
    await expect(ec.payClaims(books, { ...order, date: "2026-12-23" })).rejects.toThrow(/on or after/);
    await expect(ec.payClaims(books, { ...order, accountId: accounts["Staff claims payable"] ?? "none" })).rejects.toThrow(/bank or cash/);
    const r = await ec.payClaims(books, order);
    expect([r.count, r.posted]).toEqual([2, true]);
    expect(await balance("Staff claims payable")).toBeCloseTo(0);
    expect([await state(trip), await state(b.id)]).toEqual(["PAID", "PAID"]);
    await mailed("asha@home.test", /4,000\.00 paid for your expense claims/);
    const v = (await ec.claimView(books, trip))!;
    // The entry stays while it is paid; with the payment reversed, the claim is due again.
    await expect(txns.reverseTransaction(admin, v.voucher!.id, "Wrong")).rejects.toThrow(/Reverse its payment first/);
    await txns.reverseTransaction(admin, v.payment!.id, "Bank returned it");
    expect([await state(trip), await state(b.id)]).toEqual(["TO_PAY", "TO_PAY"]);
    await ec.payClaims(books, { ...order, claimIds: [trip] });
    expect([await state(trip), await state(b.id)]).toEqual(["PAID", "TO_PAY"]);
  });

  it("follows approval limits, and starts over when an approver says no", async () => {
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { approvalThreshold: 5000 } });
    const [m, f] = [await contextOf("meena@staff.test"), await contextOf("farid@staff.test")];
    const big = await claim([["2026-12-23", "Flight", "9000"]], "Flight to Delhi");
    await ec.addReceipt(asha, big.id, jpeg(1));
    await ec.sendClaim(asha, big.id);
    const help = await ec.reviewHelp(m, (await ec.claimView(m, big.id))!);
    expect(help.used.map((u) => u.where)).toEqual(["claim EC/26-27/0001 of Asha Nair"]);
    expect((await ec.approveClaim(m, big.id, await review(big.id))).posted).toBe(false);
    expect(await state(big.id)).toBe("BOOKING");
    await expect(ec.payClaims(m, { claimIds: [big.id], accountId: bank, date: "2026-12-24" })).rejects.toThrow(/isn't waiting to be paid/);
    const old = (await ec.claimView(m, big.id))!.voucher!.id;
    await txns.decideApproval(f, old, "REJECTED", "Book the cheaper one next time");
    expect([await state(big.id), await ec.claimsWaiting(ws)]).toEqual(["SUBMITTED", 1]);
    await expect(txns.updateDraft(m, old, { type: "JOURNAL", date: "2026-12-24", description: "x", lines: [] })).rejects.toThrow(/expense claim/);
    await ec.approveClaim(m, big.id, await review(big.id, ["6000"], "Up to the usual fare"));
    // The first voucher is replaced, and can't come back beside the new one.
    await expect(txns.submitTransaction(m, old)).rejects.toThrow(/another voucher/);
    await txns.decideApproval(f, (await ec.claimView(m, big.id))!.voucher!.id, "APPROVED", null, true);
    expect(await state(big.id)).toBe("TO_PAY");
    expect((await ec.payClaims(m, { claimIds: [big.id], accountId: bank, date: "2026-12-24" })).posted).toBe(false);
    expect(await state(big.id)).toBe("PAYING");
    await txns.decideApproval(f, (await ec.claimView(m, big.id))!.payment!.id, "APPROVED", null, true);
    expect(await state(big.id)).toBe("PAID");
    await prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { approvalThreshold: null } });
  });

  it("needs someone else to review an accountant's own claim", async () => {
    const c = await ec.saveClaim(meenaStaff, null, { title: "Stationery", lines: [{ date: "2026-12-23", description: "Paper", categoryId: travel, amount: "200" }] });
    await ec.sendClaim(meenaStaff, c.id);
    await expect(ec.approveClaim(meenaStaff, c.id, await review(c.id))).rejects.toThrow(/own claim/);
    await ec.approveClaim(admin, c.id, await review(c.id));
    expect(await state(c.id)).toBe("TO_PAY");
    const d = await ec.saveClaim(meenaStaff, null, { title: "Unsent", lines: [{ date: "2026-12-23", description: "Pens", amount: "20" }] });
    await ec.deleteClaim(meenaStaff, d.id);
    expect(await prisma.expenseClaim.count({ where: { id: d.id } })).toBe(0);
  });
});
