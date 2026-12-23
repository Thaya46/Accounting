/**
 * Milestone 22: attendance and leave feeding the pay run, the yearly bonus, gratuity, final settlement and the bank's
 * payment file. Runs on its own fresh PostgreSQL database, with today fixed at 23 December 2026.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

type Ctx = import("@/lib/accounting/transactions").ServiceCtx;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let pr: typeof import("@/lib/accounting/payroll");
let at: typeof import("@/lib/accounting/attendance");
let bn: typeof import("@/lib/accounting/benefits");
let sb: typeof import("@/lib/accounting/salary-bank");
let txns: typeof import("@/lib/accounting/transactions");
let xlsx: typeof import("@/lib/import/xlsx");
let reports: typeof import("@/lib/accounting/reports");
let ctx: Ctx;
let ws = "";
let bank = "";
const TODAY = "2026-12-23";
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const comp: Record<string, string> = {};
const type: Record<string, string> = {};
const ids: Record<"asha" | "bala" | "chitra", string> = { asha: "", bala: "", chitra: "" };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T06:00:00Z`) });
  db = await createTestDatabase();
  const [dbm, provision, workspaces] = await Promise.all([import("@/lib/db"), import("@/lib/workspaces/provision"), import("@/lib/auth/workspace")]);
  // One after the other: loaded together, modules that import each other wait on each other for ever.
  txns = await import("@/lib/accounting/transactions");
  pr = await import("@/lib/accounting/payroll");
  at = await import("@/lib/accounting/attendance");
  bn = await import("@/lib/accounting/benefits");
  sb = await import("@/lib/accounting/salary-bank");
  xlsx = await import("@/lib/import/xlsx");
  reports = await import("@/lib/accounting/reports");
  prisma = dbm.prisma;
  await prisma.platformSettings.create({ data: {} });
  await provision.ensurePermissions(prisma);
  const user = await prisma.user.create({ data: { email: "admin@pay.test", name: "Pay Admin", passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date() } });
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Pay Works", code: "PAY", companyName: "Pay Works Pvt Ltd", companyEmail: "a@pay.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, user.id);
    await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: user.id, roleId: roles["Workspace Admin"], status: "ACTIVE" } });
    return workspace.id;
  }, { timeout: 60_000 });
  const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  const r = await workspaces.loadWorkspaceContext({ id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: false }, ws);
  if (!r.ok) throw new Error(`access ${r.error}`);
  ctx = { ...r.ctx, meta: { ip: "127.0.0.1", userAgent: "vitest" } };
  bank = (await prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "BANK-PRIMARY" } })).id;
  for (const c of await pr.listComponents(ws)) comp[c.name] = c.id;
  ids.asha = (await pr.saveEmployee(ctx, person("Asha D'Souza", "2019-06-01", { Basic: "12000", "House Rent Allowance": "6000", "Special Allowance": "6000" }))).id;
  ids.bala = (await pr.saveEmployee(ctx, person("Bala K", "2022-01-10", { Basic: "30000" }))).id;
  ids.chitra = (await pr.saveEmployee(ctx, person("Chitra V", "2026-10-05", { Basic: "10000" }))).id;
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

type EmployeeInput = import("zod").input<typeof pr.employeeInput>;
const person = (name: string, joinDate: string, salary: Record<string, string>, over: Partial<EmployeeInput> = {}): EmployeeInput => ({
  code: "", name, designation: "", department: "", gender: "", dateOfBirth: "", joinDate, leaveDate: "", pan: "", uan: "", esiNumber: "", bankName: "", ifsc: "",
  pf: false, pfFullWages: false, eps: false, esi: false, pt: false, isActive: true, salary: Object.entries(salary).map(([k, amount]) => ({ componentId: comp[k], amount })), ...over,
});
const line = async (runId: string, name: string) => (await pr.payRunView(ctx, runId))!.lines.find((l) => l.name.startsWith(name))!;
/** Credit-positive amounts a transaction posted to each ledger code. */
async function posted(transactionId: string) {
  const t = await prisma.transaction.findUniqueOrThrow({ where: { id: transactionId }, include: { journalEntry: { include: { lines: { include: { account: { select: { code: true } } } } } } } });
  const out: Record<string, number> = {};
  for (const l of t.journalEntry!.lines) out[l.account.code] = Number(((out[l.account.code] ?? 0) + Number(l.credit) - Number(l.debit)).toFixed(2));
  return out;
}
const mark = (employeeId: string, date: string, m: { leave?: "0.5" | "1"; type?: string; absent?: "0.5" | "1" }) => ({ employeeId, date, leaveTypeId: m.type ?? null, leave: m.leave ?? ("0" as const), absent: m.absent ?? ("0" as const) });

describe("attendance and leave", () => {
  let oct = "";
  it("starts with the usual kinds of leave and a sheet for everyone on the rolls", async () => {
    const a = await at.attendanceMonth(ctx, "2026-10");
    for (const t of a.types) type[t.code] = t.id;
    expect(Object.keys(type)).toEqual(["EL", "CL", "SL", "ML", "LWP"]);
    // October 2026 has four Sundays. Chitra joined on the 5th.
    expect(a.rows.map((r) => [r.name, r.working, r.worked])).toEqual([["Asha D'Souza", 27, 27], ["Bala K", 27, 27], ["Chitra V", 24, 24]]);
    expect((await at.attendanceMonth(ctx, "2026-09")).rows).toHaveLength(2);
    await at.saveCalendar(ctx, { weeklyOffs: [0], altSaturdays: false, leaveYearStart: 1, leaveFrom: "2026-10-01" });
    await expect(at.saveCalendar(ctx, { weeklyOffs: [0], altSaturdays: false, leaveYearStart: 1, leaveFrom: "2027-01-01" })).rejects.toThrow(/future/);
  });

  it("takes days without pay into the pay run, and keeps a draft up to date", async () => {
    await at.saveMarks(ctx, [mark(ids.asha, "2026-10-06", { absent: "1" }), mark(ids.asha, "2026-10-07", { absent: "0.5" })]);
    oct = (await pr.startPayRun(ctx, "2026-10")).id;
    expect([(await line(oct, "Asha")).paidDays, (await line(oct, "Asha")).inputs.attendance]).toEqual(["29.5", "1.5"]);
    expect((await at.saveMarks(ctx, [mark(ids.asha, "2026-10-08", { leave: "1", type: type.LWP })])).redone).toBe(1);
    expect((await line(oct, "Asha")).paidDays).toBe("28.5");
    await at.saveMarks(ctx, [mark(ids.asha, "2026-10-08", {})]);
    // A figure typed in the pay run wins over attendance, even none; emptying it goes back to attendance.
    const id = (await line(oct, "Asha")).id;
    await pr.updateLine(ctx, oct, id, { lop: "0", tds: "", variable: {} });
    expect((await line(oct, "Asha")).paidDays).toBe("31");
    await pr.updateLine(ctx, oct, (await line(oct, "Asha")).id, { lop: "", tds: "", variable: {} });
    expect((await line(oct, "Asha")).paidDays).toBe("29.5");
    // Paid leave costs nothing.
    await at.saveMarks(ctx, [mark(ids.asha, "2026-10-12", { leave: "1", type: type.CL })]);
    expect((await line(oct, "Asha")).paidDays).toBe("29.5");
  });

  it("refuses marks that can't be right", async () => {
    await expect(at.saveMarks(ctx, [mark(ids.chitra, "2026-10-03", { absent: "1" })])).rejects.toThrow(/wasn't employed/);
    await expect(at.saveMarks(ctx, [mark(ids.asha, "2026-10-13", { absent: "1", leave: "1", type: type.CL })])).rejects.toThrow(/more than one whole day/);
    await expect(at.saveMarks(ctx, [mark(ids.asha, "2026-10-13", { leave: "1" })])).rejects.toThrow(/kind of leave/);
    await expect(at.saveMarks(ctx, [mark("nobody", "2026-10-13", { absent: "1" })])).rejects.toThrow(/isn't in this workspace/);
  });

  it("closes the days without pay once the month is posted, but not paid leave", async () => {
    await pr.postRun(ctx, oct, { date: "2026-10-31" });
    await expect(at.saveMarks(ctx, [mark(ids.bala, "2026-10-14", { absent: "1" })])).rejects.toThrow(/Bala K's days without pay can't change/);
    expect(await prisma.attendanceDay.count({ where: { employeeId: ids.bala } })).toBe(0);
    await at.saveMarks(ctx, [mark(ids.bala, "2026-10-14", { leave: "1", type: type.CL })]);
    // Turning a paid leave into an absence would change the pay too.
    await expect(at.saveMarks(ctx, [mark(ids.bala, "2026-10-14", { absent: "1" })])).rejects.toThrow(/posted/);
  });

  it("records leave over several days, skipping Sundays and holidays unless they count", async () => {
    await at.addHolidays(ctx, "10/11/2026 Diwali");
    const five = await at.recordLeave(ctx, { employeeId: ids.bala, what: type.EL, from: "2026-11-05", to: "2026-11-11", half: false, countOffs: false });
    // Seven days less Sunday the 8th and Diwali. No opening balance yet, so 3 earned less 5 taken: allowed, but said.
    expect([five.days, five.short]).toEqual([5, -2]);
    const unpaid = await at.recordLeave(ctx, { employeeId: ids.chitra, what: type.LWP, from: "2026-11-14", to: "2026-11-16", half: false, countOffs: true });
    expect([unpaid.days, unpaid.short]).toEqual([3, null]); // the Sunday in between too
    await expect(at.recordLeave(ctx, { employeeId: ids.bala, what: type.EL, from: "2026-11-08", to: "", half: false, countOffs: false })).rejects.toThrow(/weekly offs or holidays/);
    await expect(at.recordLeave(ctx, { employeeId: ids.bala, what: type.EL, from: "2026-11-20", to: "2026-11-21", half: true, countOffs: false })).rejects.toThrow(/one day/);
    const nov = await pr.startPayRun(ctx, "2026-11");
    expect([(await line(nov.id, "Bala")).paidDays, (await line(nov.id, "Chitra")).paidDays]).toEqual(["30", "27"]);
    await pr.postRun(ctx, nov.id, { date: "2026-11-30" });
  });

  it("works out balances from the opening figure, days worked and leave taken", async () => {
    await at.saveOpenings(ctx, ids.bala, { [type.EL]: "12", [type.CL]: "3" });
    const v = await at.leaveOverview(ctx, ids.bala);
    expect(v.unopened.map((e) => e.name)).toEqual(["Asha D'Souza"]); // here before balances started; Chitra joined later
    const bala = Object.fromEntries(v.detail!.balances.map((b) => [b.type.code, b.balance]));
    // Working days from 1 October: 27, then 24 in November (five Sundays and Diwali), then 20 by 23 December: 71, less 5 on
    // earned leave and 1 on casual = 65, so 3 days are earned. 12 + 3 - 5 = 10.
    expect([bala.EL.balance, bala.EL.pending, bala.CL.balance]).toEqual([10, 0, 2]);
    expect(v.detail!.runs.find((r) => r.what === "Earned leave")).toMatchObject({ from: "2026-11-05", to: "2026-11-11", days: 5 });
    await at.adjustLeave(ctx, ids.bala, { leaveTypeId: type.EL, days: "1", date: "2026-11-10", note: "Worked on Diwali" });
    const after = await at.leaveOverview(ctx, ids.bala);
    expect(after.detail!.balances[0].balance.balance).toBe(11);
    await at.removeAdjustment(ctx, after.detail!.entries[0].id);
    await expect(at.adjustLeave(ctx, ids.bala, { leaveTypeId: type.LWP, days: "1", date: "2026-11-10", note: "none kept" })).rejects.toThrow(/keeps a balance/);
    await expect(at.saveLeaveType(ctx, { id: type.CL, code: "CL", name: "Casual leave", paid: false, accrual: "YEARLY", days: "12", workedPer: 20, minWorked: 0, carryLimit: "0", encashable: false, countOffs: false, isActive: true })).rejects.toThrow(/can't change between paid and unpaid/);
  });

  it("writes the sheet as a file", async () => {
    const csv = (await at.attendanceCsv(ctx, "2026-11")).body.split("\r\n");
    const bala = csv.find((l) => l.includes("Bala"))!.split(",");
    expect(bala.slice(2, 2 + 12)).toEqual(["W", "P", "P", "P", "EL", "EL", "EL", "W", "EL", "H", "EL", "P"]);
    expect(bala.slice(-4)).toEqual(["24", "19", "5", "0"]);
  });
});

describe("bonus, gratuity and settlement through December's salaries", () => {
  let dec = "";
  let bonus26 = "";
  let bonus25 = "";
  const extras = (l: { earnings: { componentId: string; amount: string }[] }) => Object.fromEntries(l.earnings.filter((e) => e.componentId.startsWith("extra:")).map((e) => [e.componentId.slice(6), e.amount]));

  it("works out the bonus from the salaries posted", async () => {
    expect((await bn.bonusView(ctx)).year).toBe(2026); // nothing was posted here for last year
    await expect(bn.setBonus(ctx, 2026, "8")).rejects.toThrow(/between 8.33% and 20%/);
    bonus26 = (await bn.setBonus(ctx, 2026, "8.33")).id;
    const v = await bn.bonusView(ctx, 2026);
    const by = (n: string) => v.run!.lines.find((l) => l.name.startsWith(n))!;
    // Asha: ₹7,000 × 29.5/31 + ₹7,000 = 13,661. Chitra: ₹7,000 × 27/31 + ₹7,000 × 27/30 = 12,397.
    expect([by("Asha").wages, by("Asha").bonus]).toEqual(["13661.00", "1138.00"]);
    expect([by("Chitra").wages, by("Chitra").bonus]).toEqual(["12397.00", "1033.00"]);
    expect(by("Bala").reason).toMatch(/over ₹21,000/);
    // Asha worked 27 + 24 working days less 1.5 absent; leave with pay counts.
    expect([by("Asha").worked, by("Chitra").worked]).toEqual([49.5, 45]);
    expect(v.run!.totals).toMatchObject({ payable: "2171.00", people: 2 });
    expect(v.missing).toEqual(["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"]);
  });

  it("takes figures entered by hand, and sets the bonus aside once", async () => {
    const chitra = (await bn.bonusView(ctx, 2026)).run!.lines.find((l) => l.name.startsWith("Chitra"))!;
    await expect(bn.updateBonusLine(ctx, chitra.id, { wages: "", worked: "", paidEarlier: "", excluded: true, note: "" })).rejects.toThrow(/why/);
    expect((await bn.updateBonusLine(ctx, chitra.id, { wages: "", worked: "", paidEarlier: "500", excluded: false, note: "Diwali gift" })).payable).toBe("533.00");
    const t = await bn.bookBonusProvision(ctx, bonus26, TODAY);
    expect(await posted(t.id)).toEqual({ "EXP-BONUS": -1671, "BONUS-PROVISION": 1671 });
    await expect(bn.bookBonusProvision(ctx, bonus26, TODAY)).rejects.toThrow(/already booked/);
    await expect(bn.deleteBonus(ctx, bonus26)).rejects.toThrow(/Reverse that entry/);
  });

  it("sets gratuity aside for everyone, and only the difference afterwards", async () => {
    const v = await bn.gratuityView(ctx);
    // Asha: 7 years 6 months 23 days counts as 8 × 15/26 × 12,000. Bala: 4 years 11 months counts as 5, not payable yet.
    expect(v.rows.map((r) => [r.years, r.amount, r.due])).toEqual([[8, "55385.00", true], [5, "86538.00", false], [0, "0.00", false]]);
    expect([v.all, v.vested, v.provided]).toEqual(["141923.00", "55385.00", "0.00"]);
    // On 30 November Asha has exactly 7 years 6 months, which counts as 7: 48,462 + 86,538.
    expect(await posted((await bn.bookGratuity(ctx, "2026-11-30", "ALL")).txn.id)).toEqual({ "EXP-GRATUITY": -135000, "GRATUITY-PROVISION": 135000 });
    expect(await posted((await bn.bookGratuity(ctx, TODAY, "ALL")).txn.id)).toEqual({ "EXP-GRATUITY": -6923, "GRATUITY-PROVISION": 6923 });
    await expect(bn.bookGratuity(ctx, TODAY, "ALL")).rejects.toThrow(/nothing to book/);
    const back = await bn.bookGratuity(ctx, TODAY, "VESTED");
    expect(await posted(back.txn.id)).toEqual({ "EXP-GRATUITY": 86538, "GRATUITY-PROVISION": -86538 });
    await txns.reverseTransaction(ctx, back.txn.id, "Everyone counts", TODAY);
    expect((await bn.gratuityView(ctx)).provided).toBe("141923.00");
  });

  it("pays out unused leave with the salaries, never more than the balance", async () => {
    const ask = { employeeId: ids.bala, leaveTypeId: type.EL, date: TODAY, month: "2026-12" };
    await expect(bn.encashLeave(ctx, { ...ask, days: "11" })).rejects.toThrow(/has 10 days/);
    await expect(bn.encashLeave(ctx, { ...ask, days: "1", leaveTypeId: type.CL })).rejects.toThrow(/can't be paid out/);
    await expect(bn.encashLeave(ctx, { ...ask, days: "1", month: "2026-11" })).rejects.toThrow(/same month or a later one/);
    const first = await bn.encashLeave(ctx, { ...ask, days: "2" });
    expect(first.amount).toBe("2308.00"); // 30,000 / 26 × 2
    const e = (await at.leaveOverview(ctx, ids.bala)).detail!;
    expect(e.balances[0].balance.balance).toBe(8);
    await bn.undoEncashment(ctx, e.entries[0].extra!.id);
    expect(await prisma.payExtra.count({ where: { employeeId: ids.bala } })).toBe(0);
    expect((await bn.encashLeave(ctx, { ...ask, days: "4" })).amount).toBe("4615.00");
  });

  it("pays one bonus with the salaries and another ahead of them", async () => {
    dec = (await pr.startPayRun(ctx, "2026-12")).id;
    const paid = await bn.payBonus(ctx, bonus26, { how: "SALARY", month: "2026-12" });
    expect([paid.redone, paid.people]).toEqual([true, 2]);
    expect(extras(await line(dec, "Asha"))).toEqual({ BONUS: "1138.00" });
    await expect(bn.setBonus(ctx, 2026, "10")).rejects.toThrow(/Take it back first/);

    // Last year's, before BIZACC: the wages are typed in.
    bonus25 = (await bn.setBonus(ctx, 2025, "8.33")).id;
    const lines = (await bn.bonusView(ctx, 2025)).run!.lines;
    expect(lines.map((l) => l.reason)).toEqual([expect.stringMatching(/No salaries posted/), expect.stringMatching(/No salaries posted/)]);
    expect((await bn.updateBonusLine(ctx, lines[0].id, { wages: "84000", worked: "", paidEarlier: "", excluded: false, note: "" })).payable).toBe("6997.00");
    const now = await bn.payBonus(ctx, bonus25, { how: "NOW", date: "2026-12-10", accountId: bank });
    expect(await posted(now.txn!.id)).toEqual({ "SALARY-ADVANCE": -6997, "BANK-PRIMARY": 6997 });
    const asha = await line(dec, "Asha");
    expect(asha.earnings.filter((e) => e.componentId === "extra:BONUS").map((e) => e.amount)).toEqual(["1138.00", "6997.00"]);
    expect(asha.deductions).toEqual([{ componentId: "extra:AHEAD", name: "Bonus paid on 10 Dec 2026", amount: "6997.00" }]);
    expect([asha.gross, asha.net]).toEqual(["32135.00", "25138.00"]);
  });

  it("won't post figures that changed underneath", async () => {
    const run = await prisma.bonusRun.findUniqueOrThrow({ where: { id: bonus25 } });
    await expect(bn.undoBonusPayment(ctx, bonus25)).rejects.toThrow(/Reverse that entry first/);
    await txns.reverseTransaction(ctx, run.advanceTxnId!, "Bank refused it", TODAY);
    await expect(pr.postRun(ctx, dec, { date: TODAY })).rejects.toThrow(/Work out again/);
    await bn.undoBonusPayment(ctx, bonus25);
    expect((await line(dec, "Asha")).net).toBe("25138.00");
    const again = await bn.payBonus(ctx, bonus25, { how: "NOW", date: "2026-12-11", accountId: bank });
    expect(again.txn!.status).toBe("POSTED");
  });

  it("settles someone who is leaving, and undoes it while nothing is posted", async () => {
    const p = (await bn.settlementPreview(ctx, ids.asha, "2026-12-20", "RESIGNED"))!;
    // 27 + 24 working days, then 17 by 20 December, less 1.5 absent and 1 on casual leave: 65.5, so 3 days earned.
    expect([p.gratuity.suggested, p.leave.map((l) => [l.name, l.days, l.amount]), p.month, p.leaveExempt]).toEqual(["55385.00", [["Earned leave", 3, "1385.00"]], "2026-12", "0.00"]);
    expect((await bn.settlementPreview(ctx, ids.asha, "2026-12-20", "DISMISSED"))!.gratuity.suggested).toBe("0.00");
    expect(Number((await bn.settlementPreview(ctx, ids.asha, "2026-12-20", "RETIRED"))!.leaveExempt)).toBe(1200); // 3 days at 12,000 / 30
    const input = { employeeId: ids.asha, lastDay: "2026-12-20", reason: "RESIGNED", month: "2026-12", gratuity: "55385", gratuityExempt: "55385", leave: { [type.EL]: "3" }, leaveExempt: "" };
    await expect(bn.settle(ctx, { ...input, leave: { [type.EL]: "4" } })).rejects.toThrow(/has 3 days/);
    await expect(bn.settle(ctx, { ...input, gratuityExempt: "60000" })).rejects.toThrow(/tax-free part/);
    await expect(bn.settle(ctx, { ...input, lastDay: "2026-10-15" })).rejects.toThrow(/already paid for October 2026/);
    expect(await bn.settle(ctx, input)).toMatchObject({ total: "56770.00", redone: true });
    const asha = await line(dec, "Asha");
    expect([asha.paidDays, extras(asha).GRATUITY, extras(asha).LEAVE]).toEqual(["20", "55385.00", "1385.00"]);
    await expect(pr.saveEmployee(ctx, person("Asha D'Souza", "2019-06-01", { Basic: "12000" }, { id: ids.asha, code: "EMP-001", leaveDate: "2026-12-22" }))).rejects.toThrow(/final settlement/);
    await bn.undoSettlement(ctx, ids.asha);
    expect([(await line(dec, "Asha")).paidDays, extras(await line(dec, "Asha")).GRATUITY]).toEqual(["31", undefined]);
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: ids.asha } })).leaveDate).toBeNull();
    await bn.settle(ctx, input);
    expect((await bn.gratuityView(ctx)).all).toBe("141923.00"); // still owed until it is paid
  });

  it("books December: provisions first, the rest as this month's cost, and no tax on what is exempt", async () => {
    const asha = await line(dec, "Asha");
    // 20 of 31 days of 12,000 + 6,000 + 6,000, to the rupee: 7,742 + 3,871 + 3,871 = 15,484.
    expect([asha.gross, asha.net, asha.tds]).toEqual([(15484 + 1138 + 6997 + 55385 + 1385).toFixed(2), (15484 + 1138 + 55385 + 1385).toFixed(2), "0.00"]);
    expect(Number((await prisma.payRunLine.findUniqueOrThrow({ where: { id: asha.id } })).exempt)).toBe(55385);
    const t = await pr.postRun(ctx, dec, { date: TODAY });
    const by = await posted(t.id);
    expect(by).toMatchObject({ "EXP-SALARY": -(15484 + 30000 + 10000), "BONUS-PROVISION": -1671, "EXP-BONUS": -6997, "GRATUITY-PROVISION": -55385, "EXP-LEAVE": -(1385 + 4615), "SALARY-ADVANCE": 6997 });
    expect(by["EXP-GRATUITY"]).toBeUndefined();
    expect(Object.values(by).reduce((s, v) => s + v, 0)).toBeCloseTo(0, 2);
    // Asha's gratuity is paid; what is left set aside is what is owed to the others.
    const g = await bn.gratuityView(ctx);
    expect([g.all, g.provided, g.exits[0].paid]).toEqual(["86538.00", "86538.00", true]);
    await expect(bn.undoSettlement(ctx, ids.asha)).rejects.toThrow(/already posted/);
    await expect(bn.undoBonusPayment(ctx, bonus26)).rejects.toThrow(/already posted/);
    expect((await reports.balanceSheet(ws, TODAY)).balanced).toBe(true);
    expect((await bn.bonusCsv(ctx, bonus25))!.body.split("\r\n")[1]).toBe("1,EMP-001,Asha D'Souza,,0,0.00,84000.00,8.33,6997.00,0.00,6997.00,11 Dec 2026,");
  });

  it("shows it on the payslip and in the year's tax statement", async () => {
    const slip = (await pr.payslips(ctx, dec))!.slips.find((s) => s.name.startsWith("Asha"))!;
    expect(slip.earnings.map((e) => e.name)).toEqual(expect.arrayContaining(["Bonus for 2025-26", "Bonus for 2026-27", "Gratuity", "Leave encashment (3 days)"]));
    expect(slip.deductions).toEqual([{ name: "Bonus paid on 11 Dec 2026", amount: "6997.00" }]);
  });
});

describe("the bank's payment file", () => {
  let run = "";
  const NUMBER = "50100000000007";
  const source = () => ({ payRunId: run });
  const make = (over: Partial<Parameters<typeof sb.makeBankFile>[2]> = {}) => sb.makeBankFile(ctx, source(), { accountId: bank, layout: "icici", payDate: TODAY, remarks: "Salary December 2026", employeeIds: [ids.asha, ids.bala], ...over });

  it("keeps account numbers encrypted, and out of the audit trail", async () => {
    run = (await prisma.payRun.findFirstOrThrow({ where: { workspaceId: ws, month: day("2026-12-01") } })).id;
    await pr.saveEmployee(ctx, person("Bala K", "2022-01-10", { Basic: "30000" }, { id: ids.bala, code: "EMP-002", ifsc: "HDFC0000002", bankName: "HDFC Bank", accountNumber: "5010 0000-0000 07" }));
    const saved = await prisma.employee.findUniqueOrThrow({ where: { id: ids.bala } });
    expect([saved.accountLast4, saved.accountNumberEnc!.includes(NUMBER)]).toEqual(["0007", false]);
    // Saving again without the number keeps it.
    await pr.saveEmployee(ctx, person("Bala K", "2022-01-10", { Basic: "30000" }, { id: ids.bala, code: "EMP-002", ifsc: "HDFC0000002", bankName: "HDFC Bank" }));
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: ids.bala } })).accountNumberEnc).toBe(saved.accountNumberEnc);
    await expect(pr.saveEmployee(ctx, person("Bala K", "2022-01-10", {}, { id: ids.bala, code: "EMP-002", accountNumber: "12*45" }))).rejects.toThrow();
    // Asha has left; her last pay still goes through the bank, so her details can still be added.
    await pr.saveEmployee(ctx, person("Asha D'Souza", "2019-06-01", { Basic: "12000", "House Rent Allowance": "6000", "Special Allowance": "6000" }, { id: ids.asha, code: "EMP-001", leaveDate: "2026-12-20", isActive: false, ifsc: "ICIC0000099", accountNumber: "000111222333" }));
  });

  it("says who can't be paid yet, and needs your own account first", async () => {
    const v = await sb.bankPayView(ctx, source());
    expect(v.people.map((p) => [p.name, p.problem])).toEqual([["Asha D'Souza", null], ["Bala K", null], ["Chitra V", "No account number saved"]]);
    expect(JSON.stringify(v)).not.toContain(NUMBER);
    await expect(make()).rejects.toThrow(/Save the account number/);
    await expect(sb.savePayingAccount(ctx, { accountId: bank, number: "", ifsc: "ICIC0000011" })).rejects.toThrow(/Enter the account number/);
    await sb.savePayingAccount(ctx, { accountId: bank, number: "001234567890", ifsc: "icic0000011" });
    await expect(make({ employeeIds: [ids.chitra] })).rejects.toThrow(/Chitra V: no account number/);
    await expect(make({ payDate: "2026-12-22" })).rejects.toThrow(/past/);
  });

  it("makes ICICI's sheet, pays nobody twice, and frees everyone when it wasn't sent", async () => {
    const f = await make();
    expect(f.name).toBe("Salary-December-2026-2026-12-23-1.xlsx");
    const rows = xlsx.readWorkbook((await sb.bankFileDownload(ctx, f.id))!.body)[0].rows.map((r) => r.map(String));
    const nets = { asha: Number((await line(run, "Asha")).net), bala: Number((await line(run, "Bala")).net) };
    expect(rows[1]).toEqual([String(nets.asha), "001234567890", "", "000111222333", "Asha D Souza", "Salary December 2026", "Salary December 2026"]);
    expect(rows[2].slice(0, 5)).toEqual([String(nets.bala), "001234567890", "HDFC0000002", NUMBER, "Bala K"]);
    expect((await prisma.salaryBankFile.findUniqueOrThrow({ where: { id: f.id } })).content).not.toContain(NUMBER);
    await expect(make()).rejects.toThrow(/already in another file/);
    await sb.cancelBankFile(ctx, f.id);
    await expect(sb.bankFileDownload(ctx, f.id)).rejects.toThrow(/cancelled/);
    await expect(sb.markFilePaid(ctx, f.id, { date: TODAY })).rejects.toThrow(/cancelled/);
    expect((await sb.bankPayView(ctx, source())).people).toHaveLength(3);
  });

  it("records the salaries as paid once the bank has the file", async () => {
    const f = await make({ layout: "general" });
    const bala = Number((await line(run, "Bala")).net);
    expect((await sb.bankFileDownload(ctx, f.id))!.body.toString("utf8").split("\r\n")[2]).toBe(`2,NEFT,Bala K,${NUMBER},HDFC0000002,${bala.toFixed(2)},23/12/2026,001234567890,Salary December 2026`);
    const r = await sb.markFilePaid(ctx, f.id, { date: TODAY, reference: "UTR 42" });
    expect(await posted(r.txn!.id)).toEqual({ "SALARY-PAYABLE": -Number(r.total), "BANK-PRIMARY": Number(r.total) });
    const view = (await pr.payRunView(ctx, run))!;
    const chitra = (await line(run, "Chitra")).net;
    expect(view.heads.find((h) => h.head === "NET")!.left).toBe(chitra);
    await expect(sb.markFilePaid(ctx, f.id, { date: TODAY })).rejects.toThrow(/already marked/);
    // Someone paid by hand can't go into a file as well.
    await pr.recordPayment(ctx, run, { head: "NET", accountId: bank, date: TODAY, amount: chitra });
    await pr.saveEmployee(ctx, person("Chitra V", "2026-10-05", { Basic: "10000" }, { id: ids.chitra, code: "EMP-003", ifsc: "HDFC0000002", accountNumber: NUMBER }));
    await expect(make({ employeeIds: [ids.chitra] })).rejects.toThrow(/recorded as paid by hand/);
    // The payment reversed: everyone in the file is to be paid again, and a shared account number is pointed out.
    await txns.reverseTransaction(ctx, r.txn!.id, "Bank returned it", TODAY);
    expect((await sb.bankPayView(ctx, source())).people.map((p) => p.twin)).toEqual([null, null, "Bala K"]);
  });

  it("makes a file for a bonus paid on its own", async () => {
    const id = (await prisma.bonusRun.findFirstOrThrow({ where: { workspaceId: ws, year: 2025 } })).id;
    const with26 = (await prisma.bonusRun.findFirstOrThrow({ where: { workspaceId: ws, year: 2026 } })).id;
    await expect(sb.bankPayView(ctx, { bonusRunId: with26 })).rejects.toThrow(/pay run's bank file/);
    const f = await sb.makeBankFile(ctx, { bonusRunId: id }, { accountId: bank, layout: "general", payDate: TODAY, remarks: "Bonus", employeeIds: [ids.asha] });
    expect(f.total).toBe("6997.00");
    expect((await sb.markFilePaid(ctx, f.id, { date: TODAY })).txn).toBeNull();
  });

  it("keeps your own layouts", async () => {
    const base = (await sb.fileLayouts(prisma, ws)).find((l) => l.key === "general")!.spec;
    await expect(sb.saveLayout(ctx, { name: "Short", spec: { ...base, columns: base.columns.filter((c) => c.field !== "ACCOUNT") } })).rejects.toThrow(/account number and the amount/);
    const id = await sb.saveLayout(ctx, { name: "My bank", spec: { ...base, format: "txt", separator: "|" } });
    await expect(sb.saveLayout(ctx, { name: "my BANK", spec: base })).rejects.toThrow(/already a layout/);
    expect((await sb.fileLayouts(prisma, ws))[0]).toMatchObject({ key: id, name: "My bank", own: true });
    expect(await sb.deleteLayout(ctx, id)).toBe("My bank");
  });

  it("never writes an account number to the audit trail, and needs payroll permission", async () => {
    const trail = JSON.stringify(await prisma.auditEvent.findMany({ where: { workspaceId: ws } }));
    for (const n of [NUMBER, "000111222333", "001234567890"]) expect(trail).not.toContain(n);
    expect(trail).toContain("BANK_FILE_DOWNLOADED");
    const other = { ...ctx, permissions: new Set([...ctx.permissions].filter((p) => p !== "PAYROLL_MANAGE")) } as Ctx;
    await expect(sb.bankPayView(other, source())).rejects.toThrow();
    await expect(at.attendanceMonth(other, "2026-12")).rejects.toThrow();
    await expect(bn.bonusView(other)).rejects.toThrow();
    await expect(bn.gratuityView(other)).rejects.toThrow();
  });
});
