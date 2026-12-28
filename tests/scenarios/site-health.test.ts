/**
 * Milestone 25: the setup checklist, the Super Admin's list of problems and the emails about them, and the daily
 * job. Runs on its own fresh PostgreSQL database. No email leaves: they are only logged.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

type Ctx = import("@/lib/workspace-admin/common").AdminCtx;
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let prisma: typeof import("@/lib/db").prisma;
let store: typeof import("@/lib/problems/store");
let report: typeof import("@/lib/problems/report");
let setup: typeof import("@/lib/workspaces/setup");
let job: typeof import("@/lib/daily-job");
let state: typeof import("@/lib/daily-job-state");
let admin: Ctx, viewer: Ctx;
let ws = "";
// From the real time: the database stamps backups with its own clock, so a fixed date here stops working once it has passed.
let clock = Date.now();
const forward = (hours: number) => void vi.setSystemTime((clock += hours * 3_600_000));
const alerts = async () => (await prisma.notificationLog.findMany({ where: { template: "APP_PROBLEM" }, orderBy: { createdAt: "asc" }, select: { toEmail: true, subject: true, devBody: true } }));
const boom = (what = "Cannot read properties of undefined (reading 'id')") => ({ source: "PAGE" as const, error: new TypeError(what), path: `/w/${ws}/accounts` });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: clock });
  db = await createTestDatabase();
  vi.stubEnv("BREVO_API_KEY", "");
  vi.stubEnv("PROBLEM_REPORTS", "on");
  const provision = await import("@/lib/workspaces/provision");
  const workspaces = await import("@/lib/auth/workspace");
  prisma = (await import("@/lib/db")).prisma;
  store = await import("@/lib/problems/store");
  report = await import("@/lib/problems/report");
  setup = await import("@/lib/workspaces/setup");
  state = await import("@/lib/daily-job-state");
  job = await import("@/lib/daily-job");
  await prisma.platformSettings.create({ data: {} });
  await provision.ensurePermissions(prisma);
  const person = (name: string, extra = {}) => prisma.user.create({ data: { email: `${name.toLowerCase()}@health.test`, name, passwordHash: "x", status: "ACTIVE", emailVerifiedAt: new Date(), ...extra } });
  const anand = await person("Anand"), vera = await person("Vera");
  await person("Root", { platformRole: "SUPER_ADMIN" });
  await person("Gone", { platformRole: "SUPER_ADMIN", status: "DISABLED" });
  ws = await prisma.$transaction(async (tx) => {
    const { workspace, roles } = await provision.provisionWorkspace(tx, { name: "Health Works", code: "HLT", companyName: "Health Works", companyEmail: "a@health.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" }, anand.id);
    await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: anand.id, roleId: roles["Workspace Admin"], status: "ACTIVE" } });
    await tx.workspaceMembership.create({ data: { workspaceId: workspace.id, userId: vera.id, roleId: roles.Viewer, status: "ACTIVE" } });
    return workspace.id;
  }, { timeout: 60_000 });
  const contextOf = async (u: typeof anand) => {
    const r = await workspaces.loadWorkspaceContext({ id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: false }, ws);
    if (!r.ok) throw new Error(`access ${r.error}`);
    return { ...r.ctx, meta: { ip: "127.0.0.1", userAgent: "vitest" } };
  };
  admin = await contextOf(anand);
  viewer = await contextOf(vera);
}, 180_000);

afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await prisma?.$disconnect();
  await db?.drop();
}, 60_000);

describe("problems", () => {
  beforeEach(async () => {
    store.resetProblemThrottle();
    await prisma.appProblem.deleteMany();
    await prisma.notificationLog.deleteMany();
    await prisma.platformSettings.updateMany({ data: { alertsEnabled: true, alertEmail: null } });
  });

  it("lists a failure once, counts it, and emails the active Super Admins once a day", async () => {
    await store.recordProblem({ ...boom(), workspaceId: ws, userId: admin.user.id });
    expect((await alerts()).map((a) => [a.toEmail, a.subject])).toEqual([["root@health.test", "BIZACC: A page couldn't be loaded"]]);
    expect((await alerts())[0].devBody).toMatch(/This is the first time[\s\S]*Workspace: Health Works[\s\S]*\/admin\/problems#/);
    // Within the minute it is only counted up in memory, and written with the next one.
    await store.recordProblem(boom());
    await store.recordProblem(boom());
    forward(1);
    await store.recordProblem(boom());
    const { rows, open } = await store.listProblems({ fixed: false });
    expect([rows[0].firstAt.getTime(), rows[0].lastAt.getTime()]).toEqual([clock - 3_600_000, clock]);
    expect([open, rows.length, rows[0].count, rows[0].workspace?.name, rows[0].person]).toEqual([1, 1, 4, "Health Works", "Anand"]);
    expect(await alerts()).toHaveLength(1);
    forward(24);
    await store.recordProblem(boom());
    expect(await alerts()).toHaveLength(2);
    expect((await alerts())[1].devBody).toMatch(/still happening/);
  });

  it("opens a fixed problem again when it comes back, and says so at once", async () => {
    await store.recordProblem(boom());
    const [p] = (await store.listProblems({ fixed: false })).rows;
    expect(await store.setProblemFixed(p.id, true, "Root")).toBe(true);
    expect(await store.setProblemFixed(p.id, true, "Root")).toBe(false);
    expect((await store.listProblems({ fixed: true })).rows[0].fixedByName).toBe("Root");
    forward(2);
    await store.recordProblem(boom());
    expect((await store.listProblems({ fixed: false })).rows[0]).toMatchObject({ id: p.id, status: "OPEN", count: 2 });
    expect((await alerts()).at(-1)!.devBody).toMatch(/It is back: it was marked as fixed on 2\d Dec 2026/);
  });

  it("sends to the address in the settings, or to nobody when alerts are off", async () => {
    await prisma.platformSettings.updateMany({ data: { alertEmail: "it@health.test" } });
    await store.recordProblem(boom("one"));
    expect((await alerts()).map((a) => a.toEmail)).toEqual(["it@health.test"]);
    expect(await store.sendTestAlert()).toMatchObject({ to: ["it@health.test"], status: "DEV_LOGGED" });
    await prisma.platformSettings.updateMany({ data: { alertsEnabled: false } });
    await store.recordProblem(boom("two"));
    expect(await alerts()).toHaveLength(2);
    expect((await store.listProblems({ fixed: false })).open).toBe(2);
  });

  it("stops at ten emails an hour, and mentions the rest later", async () => {
    const word = (n: number) => String.fromCharCode(97 + n).repeat(3);
    for (let n = 0; n < 13; n++) await store.recordProblem(boom(`failure ${word(n)}`));
    expect(await alerts()).toHaveLength(store.ALERTS_PER_HOUR);
    expect((await store.listProblems({ fixed: false })).open).toBe(13);
    forward(2);
    await store.recordProblem(boom(`failure ${word(12)}`));
    expect(await alerts()).toHaveLength(store.ALERTS_PER_HOUR + 1);
  });

  it("writes one row when several servers fail at the same moment", async () => {
    await Promise.all(Array.from({ length: 6 }, () => {
      store.resetProblemThrottle();
      return store.recordProblem(boom());
    }));
    const { rows } = await store.listProblems({ fixed: false });
    expect([rows.length, rows[0].count]).toEqual([1, 6]);
    expect(await alerts()).toHaveLength(1);
  });

  it("finds a problem by the reference a person was shown", async () => {
    await store.recordProblem({ ...boom("one"), error: Object.assign(new Error("one"), { digest: "2841190377" }) });
    await store.recordProblem(boom("two"));
    expect((await store.listProblems({ fixed: false, q: "2841190377" })).rows.map((r) => r.message)).toEqual(["one"]);
    expect((await store.listProblems({ fixed: true, q: "TWO" })).rows).toHaveLength(1);
  });

  it("hears about a form that failed, but not about a mistake the person can correct", async () => {
    const { actionResult } = await import("@/lib/action-result");
    const { badRequest } = await import("@/lib/errors");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await actionResult(async () => { throw badRequest("Enter a date."); })).toEqual({ ok: false, message: "Enter a date." });
    expect((await actionResult(async () => { throw new Error("no such column"); }))?.message).toMatch(/nothing was saved/);
    await vi.waitFor(async () => expect((await store.listProblems({ fixed: false })).rows.map((r) => [r.source, r.message])).toEqual([["ACTION", "no such column"]]), { timeout: 5000 });
    vi.restoreAllMocks();
  });

  it("records an email the service refused, never an alert's own, nor a mistyped address", async () => {
    const { sendEmail } = await import("@/lib/email/send");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("BREVO_API_KEY", "xkeysib-test");
    const answers = (status: number, body: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));
    const mail = { to: "customer@shop.test", subject: "Invoice", html: "x", text: "x" };
    answers(400, '{"code":"invalid_parameter","message":"email is not valid in to"}');
    expect((await sendEmail({ ...mail, template: "DOCUMENT_SHARED" })).status).toBe("FAILED");
    answers(401, '{"message":"Key not found for customer@shop.test"}');
    await sendEmail({ ...mail, template: "DOCUMENT_SHARED", workspaceId: ws });
    await vi.waitFor(async () => expect((await prisma.notificationLog.count({ where: { template: "APP_PROBLEM", status: "FAILED" } }))).toBe(1), { timeout: 5000 });
    const { rows } = await store.listProblems({ fixed: false });
    expect(rows.map((r) => [r.source, r.workspaceId, r.message.includes("[email]"), r.message.includes("customer@")])).toEqual([["EMAIL", ws, true, false]]);
    // The alert didn't get through, so it is due again after an hour instead of a day.
    vi.unstubAllGlobals();
    vi.stubEnv("BREVO_API_KEY", "");
    store.resetProblemThrottle();
    forward(2);
    await report.reportProblemNow({ source: "EMAIL", error: new Error('Brevo API 401: {"message":"Key not found for a@b.test"}') });
    expect(await prisma.notificationLog.count({ where: { template: "APP_PROBLEM", status: "DEV_LOGGED" } })).toBe(1);
    vi.restoreAllMocks();
  });

  it("clears out what was fixed long ago or hasn't been seen for half a year", async () => {
    const old = (id: string, days: number, extra = {}) => prisma.appProblem.create({ data: { id, fingerprint: id, source: "API", message: id, lastAt: new Date(clock - days * 86_400_000), ...extra } });
    await old("fixed-old", 100, { status: "FIXED", fixedAt: new Date(clock - 95 * 86_400_000) });
    await old("fixed-lately", 100, { status: "FIXED", fixedAt: new Date(clock - 5 * 86_400_000) });
    await old("open-old", 100);
    await old("forgotten", 200);
    await store.tidyProblems(new Date());
    expect((await prisma.appProblem.findMany({ orderBy: { id: "asc" } })).map((p) => p.id)).toEqual(["fixed-lately", "open-old"]);
  });
});

describe("the daily job", () => {
  it("keeps when it ran and what it did, and is late after two days without a run", async () => {
    expect(await state.dailyJobState()).toMatchObject({ at: null, late: true, record: null });
    await prisma.workspaceSettings.updateMany({ where: { workspaceId: ws }, data: { autoBackup: "DAILY", dailySummaryEmail: true } });
    const { updatedAt } = await prisma.platformSettings.findFirstOrThrow();
    const r = await job.runDailyJob(new Date());
    expect(await prisma.platformSettings.findFirstOrThrow()).toMatchObject({ updatedAt, dailyJobAt: new Date(clock) });
    expect(r.record).toMatchObject({ invoices: 0, summaries: 1, backups: 1, failed: 0, waiting: 0 });
    expect(await state.dailyJobState()).toMatchObject({ late: false, record: { backups: 1 } });
    forward(49);
    expect((await state.dailyJobState()).late).toBe(false);
    forward(2);
    expect((await state.dailyJobState()).late).toBe(true);
  }, 60_000);

  it("goes on with the backups when an earlier part fails, and reports that part", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.appProblem.deleteMany();
    store.resetProblemThrottle();
    const broken = vi.spyOn(prisma.recurringInvoice, "findMany").mockRejectedValueOnce(new Error("relation is missing"));
    const r = await job.runDailyJob(new Date());
    broken.mockRestore();
    expect(r.record).toMatchObject({ backups: 1, failed: 1 });
    await vi.waitFor(async () => expect((await prisma.appProblem.findMany()).map((p) => [p.source, p.message])).toEqual([["JOB", "Recurring invoices: relation is missing"]]), { timeout: 5000 });
    vi.restoreAllMocks();
  }, 60_000);
});

describe("the setup checklist", () => {
  const done = async () => (await setup.setupChecklist(admin)).steps.filter((s) => s.done).map((s) => s.id);

  it("ticks a step off once the data shows it was done", async () => {
    await prisma.workspaceSettings.updateMany({ where: { workspaceId: ws }, data: { autoBackup: "OFF", requireApproval: false, approvalThreshold: null } });
    // Two people are in the workspace already.
    expect(await done()).toEqual(["team"]);
    await prisma.account.updateMany({ where: { workspaceId: ws, code: "BANK-PRIMARY" }, data: { name: "HDFC Current" } });
    await prisma.workspaceSettings.updateMany({ where: { workspaceId: ws }, data: { requireApproval: true } });
    expect(await done()).toEqual(["bank", "team", "approvals"]);
  });

  it("warns that automatic backups are on while the daily job doesn't run", async () => {
    await prisma.workspaceSettings.updateMany({ where: { workspaceId: ws }, data: { autoBackup: "WEEKLY" } });
    const backup = async () => (await setup.setupChecklist(admin)).steps.find((s) => s.id === "backup")!;
    expect((await backup()).warning).toBeUndefined();
    forward(60);
    expect(await backup()).toMatchObject({ done: true, warning: expect.stringMatching(/last ran on/) });
  });

  it("leaves out what isn't needed, keeps each person's change, and lets only managers change it", async () => {
    const before = await setup.setupChecklist(admin);
    await Promise.all([setup.skipSetupStep(admin, "gst", true), setup.skipSetupStep(admin, "items", true), setup.skipSetupStep(admin, "gst", true)]);
    const after = await setup.setupChecklist(admin);
    expect([after.total, after.done, after.next.some((s) => s.id === "gst")]).toEqual([before.total - 2, before.done, false]);
    expect((await prisma.workspaceSettings.findUniqueOrThrow({ where: { workspaceId: ws } })).setupSkipped.sort()).toEqual(["gst", "items"]);
    await setup.skipSetupStep(admin, "gst", false);
    expect((await setup.setupChecklist(admin)).total).toBe(before.total - 1);
    await expect(setup.skipSetupStep(viewer, "gst", true)).rejects.toThrow(/manage the settings/);
    await expect(setup.skipSetupStep(admin, "nonsense", true)).rejects.toThrow(/isn't on the list/);
    await setup.hideSetup(admin, true);
    expect((await setup.setupChecklist(admin)).hidden).toBe(true);
  });
});
