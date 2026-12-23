/**
 * End-to-end business scenarios from the specification (§15), run against a
 * fresh PostgreSQL database with the real service layer, guards and DB triggers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "./test-db";

// Server actions read the signed-in user from cookies; here each test chooses the user instead.
const actingAs = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/lib/auth/guards", () => ({ requireWorkspace: async () => actingAs.ctx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

type Mods = {
  prisma: typeof import("@/lib/db").prisma;
  provision: typeof import("@/lib/workspaces/provision");
  invitations: typeof import("@/lib/workspaces/invitations");
  ws: typeof import("@/lib/auth/workspace");
  session: typeof import("@/lib/auth/session");
  txns: typeof import("@/lib/accounting/transactions");
  reports: typeof import("@/lib/accounting/reports");
  ai: typeof import("@/lib/ai/provider");
  password: typeof import("@/lib/auth/password");
  totp: typeof import("@/lib/auth/totp");
  crypto: typeof import("@/lib/auth/crypto");
  aiContext: (workspaceId: string) => Promise<import("@/lib/ai/parser").ParseContext>;
};

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let m: Mods;
const META = { ip: "127.0.0.1", userAgent: "vitest" };

// Shared state across the ordered scenarios.
const S: Record<string, string> = {};

async function ctxFor(userId: string, workspaceId: string) {
  const u = await m.prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const r = await m.ws.loadWorkspaceContext(
    { id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: false },
    workspaceId,
  );
  if (!r.ok) throw new Error(`access ${r.error}`);
  return { ...r.ctx, meta: META };
}

/** Pulls the single-use link out of the dev-outbox copy of the latest email to `email`. */
async function latestInviteToken(email: string) {
  const log = await m.prisma.notificationLog.findFirstOrThrow({ where: { toEmail: email }, orderBy: { createdAt: "desc" } });
  const match = /\/invite\/([A-Za-z0-9_-]+)/.exec(log.devBody ?? "");
  expect(match, "invitation link in the outbox body").not.toBeNull();
  return { token: match![1], body: log.devBody ?? "" };
}

beforeAll(async () => {
  process.env.EMAIL_DEV_OUTBOX = "true";
  db = await createTestDatabase();
  const [dbm, provision, invitations, ws, session, txns, reports, ai, password, totp, crypto, parser] = await Promise.all([
    import("@/lib/db"),
    import("@/lib/workspaces/provision"),
    import("@/lib/workspaces/invitations"),
    import("@/lib/auth/workspace"),
    import("@/lib/auth/session"),
    import("@/lib/accounting/transactions"),
    import("@/lib/accounting/reports"),
    import("@/lib/ai/provider"),
    import("@/lib/auth/password"),
    import("@/lib/auth/totp"),
    import("@/lib/auth/crypto"),
    import("@/lib/ai/parser"),
  ]);
  void parser;
  m = {
    prisma: dbm.prisma,
    provision,
    invitations,
    ws,
    session,
    txns,
    reports,
    ai,
    password,
    totp,
    crypto,
    aiContext: async (workspaceId: string) => {
      const w = await dbm.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
      const [accounts, categories] = await Promise.all([
        dbm.prisma.account.findMany({ where: { workspaceId, isActive: true } }),
        dbm.prisma.accountCategory.findMany({ where: { workspaceId, isActive: true } }),
      ]);
      return {
        today: "2026-10-15",
        currency: w.defaultCurrency,
        accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype, bankName: a.bankName })),
        categories: categories.map((c) => ({ id: c.id, name: c.name, kind: c.kind, accountId: c.accountId, keywords: c.keywords })),
      };
    },
  };
  await m.prisma.platformSettings.create({ data: {} });
  await m.provision.ensurePermissions(m.prisma);
}, 180_000);

afterAll(async () => {
  await m?.prisma.$disconnect();
  await db?.drop();
}, 60_000);

describe("Scenario 1 — Super Admin creates Workspace A with MFA", () => {
  it("requires MFA for the Super Admin and verifies a TOTP code", async () => {
    const admin = await m.prisma.user.create({
      data: { email: "root@vledger.test", name: "Super Admin", passwordHash: await m.password.hashPassword("Root!Pass2026"), platformRole: "SUPER_ADMIN", status: "ACTIVE", emailVerifiedAt: new Date() },
    });
    S.superAdmin = admin.id;
    expect(await m.session.isMfaRequired(admin.id)).toBe(true);
    const secret = m.totp.generateTotpSecret();
    await m.prisma.mfaCredential.create({ data: { userId: admin.id, secretEncrypted: m.crypto.encrypt(secret), enabledAt: new Date() } });
    const cred = await m.prisma.mfaCredential.findUniqueOrThrow({ where: { userId: admin.id } });
    expect(await m.password.verifyPassword("Root!Pass2026", admin.passwordHash)).toBe(true);
    expect(m.totp.verifyTotp(m.crypto.decrypt(cred.secretEncrypted), m.totp.totp(secret))).not.toBeNull();
  });

  it("creates Workspace A with chart of accounts and a pending admin invitation (no password emailed)", async () => {
    const actor = { id: S.superAdmin, name: "Super Admin", email: "root@vledger.test" };
    const { workspace, invite } = await m.prisma.$transaction(
      async (tx) => {
        const { workspace, roles } = await m.provision.provisionWorkspace(
          tx,
          { name: "Workspace A", code: "WSA", companyName: "A Pvt Ltd", companyEmail: "a@a.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" },
          S.superAdmin,
        );
        const invite = await m.invitations.createInvitation(tx, { workspaceId: workspace.id, email: "admin.a@a.test", name: "Admin A", roleId: roles["Workspace Admin"] }, actor, META);
        return { workspace, invite };
      },
      { timeout: 60_000 },
    );
    S.wsA = workspace.id;
    await m.invitations.sendInvitationEmail({
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      email: "admin.a@a.test",
      name: "Admin A",
      roleName: "Workspace Admin",
      isAdmin: true,
      invitedByName: actor.name,
      token: invite.token,
      ttlHours: invite.ttlHours,
      userId: invite.user.id,
    });

    expect(workspace.seq).toBeGreaterThan(0);
    expect(await m.prisma.account.count({ where: { workspaceId: workspace.id } })).toBeGreaterThan(20);
    expect(await m.prisma.accountCategory.count({ where: { workspaceId: workspace.id } })).toBeGreaterThan(10);
    expect(await m.prisma.workspaceSettings.count({ where: { workspaceId: workspace.id } })).toBe(1);
    const inv = await m.prisma.workspaceInvitation.findFirstOrThrow({ where: { workspaceId: workspace.id } });
    expect(inv.status).toBe("PENDING");
    expect(inv.tokenHash).not.toContain(invite.token); // only the hash is stored
    const { body } = await latestInviteToken("admin.a@a.test");
    expect(body).not.toMatch(/password\s*[:=]/i);
  });

  it("lets Admin A activate their account from the invitation", async () => {
    const { token } = await latestInviteToken("admin.a@a.test");
    const { user } = await m.invitations.acceptInvitation(token, { name: "Admin A", password: "AdminA!Pass2026" }, META);
    S.adminA = user.id;
    const u = await m.prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { memberships: true } });
    expect(u.status).toBe("ACTIVE");
    expect(u.emailVerifiedAt).not.toBeNull();
    expect(u.memberships[0].status).toBe("ACTIVE");
    expect(await m.session.isMfaRequired(user.id)).toBe(true); // workspace admins must set up MFA
    await expect(m.invitations.acceptInvitation(token, { name: "Admin A", password: "AdminA!Pass2026" }, META)).rejects.toThrow(/already been used/);
  });
});

describe("Scenario 2 — Admin A creates User A and User B", () => {
  it("invites both users who then sign in with their assigned permissions", async () => {
    const ctx = await ctxFor(S.adminA, S.wsA);
    expect(ctx.permissions.has("USERS_MANAGE")).toBe(true);
    const roles = await m.prisma.role.findMany({ where: { workspaceId: S.wsA } });
    const roleId = (n: string) => roles.find((r) => r.name === n)!.id;
    await m.invitations.inviteAndEmail({ workspaceId: S.wsA, email: "user.a@a.test", name: "User A", roleId: roleId("Accountant"), employeeId: "E-1", department: "Finance" }, ctx.actor, META);
    await m.invitations.inviteAndEmail({ workspaceId: S.wsA, email: "user.b@a.test", name: "User B", roleId: roleId("Staff"), permissionKeys: ["TRANSACTION_POST"] }, ctx.actor, META);

    const a = await m.invitations.acceptInvitation((await latestInviteToken("user.a@a.test")).token, { name: "User A", password: "UserA!Pass2026" }, META);
    const b = await m.invitations.acceptInvitation((await latestInviteToken("user.b@a.test")).token, { name: "User B", password: "UserB!Pass2026" }, META);
    S.userA = a.user.id;
    S.userB = b.user.id;

    const ca = await ctxFor(S.userA, S.wsA);
    const cb = await ctxFor(S.userB, S.wsA);
    expect(ca.permissions.has("TRANSACTION_POST")).toBe(true);
    expect(ca.permissions.has("USERS_MANAGE")).toBe(false);
    expect(cb.permissions.has("TRANSACTION_CREATE")).toBe(true);
    expect(cb.permissions.has("TRANSACTION_POST")).toBe(true); // granted individually
    expect(cb.permissions.has("TRANSACTION_VIEW")).toBe(false);
  });
});

describe("Scenario 3 — User A records an expense by voice", () => {
  it("creates, attributes, posts a balanced journal and writes audit history", async () => {
    const ctxAdmin = await ctxFor(S.adminA, S.wsA);
    const hdfc = await m.prisma.account.create({ data: { workspaceId: S.wsA, code: "BANK-HDFC", name: "HDFC Bank", type: "ASSET", subtype: "BANK", bankName: "HDFC Bank" } });
    S.hdfc = hdfc.id;
    void ctxAdmin;

    const ctx = await ctxFor(S.userA, S.wsA);
    const parsed = await m.ai.extractTransaction("Today I spent ₹2,500 for office electricity through HDFC Bank.", await m.aiContext(S.wsA));
    expect(parsed).toMatchObject({ type: "EXPENSE", amount: "2500.00", categoryName: "Electricity Expense", paymentAccountName: "HDFC Bank", missing: [] });

    const before = Date.now();
    const txn = await m.txns.createTransaction(
      ctx,
      { type: "EXPENSE", date: parsed.date, amount: parsed.amount!, description: parsed.description, categoryId: parsed.categoryId, creditAccountId: parsed.paymentAccountId, paymentMethod: parsed.paymentMethod },
      { source: "VOICE", intent: "post", rawInput: "Today I spent ₹2,500 for office electricity through HDFC Bank.", aiConfidence: parsed.confidence },
    );
    S.txnA = txn.id;
    expect(txn.workspaceId).toBe(S.wsA);
    expect(txn.createdById).toBe(S.userA);
    expect(txn.createdByName).toBe("User A");
    expect(txn.createdAt.getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(txn.source).toBe("VOICE");
    expect(txn.status).toBe("POSTED");

    const je = await m.prisma.journalEntry.findUniqueOrThrow({ where: { id: txn.journalEntryId! }, include: { lines: { include: { account: true }, orderBy: { lineNo: "asc" } } } });
    expect(je.lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([
      ["EXP-ELEC", "2500.00", "0.00"],
      ["BANK-HDFC", "0.00", "2500.00"],
    ]);
    const events = await m.prisma.auditEvent.findMany({ where: { transactionId: txn.id }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.action)).toEqual(["CREATED", "POSTED"]);
    expect(events.every((e) => e.actorUserId === S.userA && e.workspaceId === S.wsA)).toBe(true);
  });
});

describe("Scenario 4 — User B records income", () => {
  it("keeps records distinct and filterable by who entered them", async () => {
    const ctx = await ctxFor(S.userB, S.wsA);
    const parsed = await m.ai.extractTransaction("Received ₹75,000 from ABC Technologies for website development into HDFC Bank", await m.aiContext(S.wsA));
    expect(parsed).toMatchObject({ type: "INCOME", amount: "75000.00", categoryName: "Service Revenue", counterparty: "ABC Technologies", paymentAccountName: "HDFC Bank" });
    const txn = await m.txns.createTransaction(
      ctx,
      { type: "INCOME", date: parsed.date, amount: parsed.amount!, description: parsed.description, categoryId: parsed.categoryId, debitAccountId: parsed.paymentAccountId, customerName: parsed.counterparty },
      { source: "TEXT", intent: "post", aiConfidence: parsed.confidence },
    );
    S.txnB = txn.id;
    expect(txn.createdById).toBe(S.userB);
    expect(txn.createdByName).toBe("User B");

    const byA = await m.prisma.transaction.findMany({ where: { workspaceId: S.wsA, createdById: S.userA } });
    const byB = await m.prisma.transaction.findMany({ where: { workspaceId: S.wsA, createdById: S.userB } });
    expect(byA.map((t) => t.id)).toEqual([S.txnA]);
    expect(byB.map((t) => t.id)).toEqual([S.txnB]);

    // User B (no View Transactions) cannot see User A's entry; the admin can.
    const ctxB = await ctxFor(S.userB, S.wsA);
    const ctxAdmin = await ctxFor(S.adminA, S.wsA);
    expect(await m.txns.getTransactionDetail(ctxB, S.txnA)).toBeNull();
    expect((await m.txns.getTransactionDetail(ctxAdmin, S.txnA))?.txn.createdByName).toBe("User A");
  });
});

describe("Scenario 5 — Workspace separation", () => {
  it("denies Workspace B's admin any access to Workspace A", async () => {
    const actor = { id: S.superAdmin, name: "Super Admin" };
    const { workspace, invite } = await m.prisma.$transaction(
      async (tx) => {
        const { workspace, roles } = await m.provision.provisionWorkspace(
          tx,
          { name: "Workspace B", code: "WSB", companyName: "B LLP", companyEmail: "b@b.test", country: "India", defaultCurrency: "INR", fyStartMonth: 4, timeZone: "Asia/Kolkata", status: "ACTIVE" },
          S.superAdmin,
        );
        return { workspace, invite: await m.invitations.createInvitation(tx, { workspaceId: workspace.id, email: "admin.b@b.test", name: "Admin B", roleId: roles["Workspace Admin"] }, actor) };
      },
      { timeout: 60_000 },
    );
    S.wsB = workspace.id;
    const { user } = await m.invitations.acceptInvitation(invite.token, { name: "Admin B", password: "AdminB!Pass2026" });
    S.adminB = user.id;

    const adminB = await m.prisma.user.findUniqueOrThrow({ where: { id: S.adminB } });
    const access = await m.ws.loadWorkspaceContext({ ...adminB, mfaEnabled: false }, S.wsA);
    expect(access).toEqual({ ok: false, error: "FORBIDDEN" });

    const ctxB = await ctxFor(S.adminB, S.wsB);
    expect(await m.txns.getTransactionDetail(ctxB, S.txnA)).toBeNull();
    await expect(m.txns.postTransaction(ctxB, S.txnA)).rejects.toThrow(/not found/i);
    await expect(m.txns.reverseTransaction(ctxB, S.txnA, "attempt")).rejects.toThrow(/not found/i);
    // Referencing another workspace's account is rejected by the service…
    await expect(
      m.txns.createTransaction(ctxB, { type: "EXPENSE", date: "2026-10-15", amount: "10.00", description: "x", creditAccountId: S.hdfc }, { source: "MANUAL" }),
    ).rejects.toThrow(/not found in this workspace/i);
    // …and by the database even if application code were bypassed.
    await expect(
      m.prisma.transaction.create({
        data: { workspaceId: S.wsB, number: 999, date: new Date("2026-10-15"), type: "EXPENSE", amount: "10.00", currency: "INR", description: "bypass", creditAccountId: S.hdfc, source: "MANUAL", createdById: S.adminB, createdByName: "Admin B" },
      }),
    ).rejects.toThrow(/different workspace/);
    expect(await m.prisma.transaction.count({ where: { workspaceId: S.wsB } })).toBe(0);

    // Tally ledger groups, bill-wise allocations and party ledgers follow the same rule.
    const groupA = await m.prisma.accountGroup.create({ data: { workspaceId: S.wsA, name: "Isolation Check", nature: "ASSET", isPrimary: true } });
    const accountB = await m.prisma.account.findFirstOrThrow({ where: { workspaceId: S.wsB } });
    await expect(
      m.prisma.accountGroup.create({ data: { workspaceId: S.wsB, name: "Child of A", nature: "ASSET", parentGroupId: groupA.id } }),
    ).rejects.toThrow(/different workspace/);
    await expect(m.prisma.account.update({ where: { id: accountB.id }, data: { groupId: groupA.id } })).rejects.toThrow(/different workspace/);
    await expect(
      m.prisma.billAllocation.create({ data: { workspaceId: S.wsB, transactionId: S.txnA, accountId: accountB.id, refNo: "INV-1", amount: "10.00", pendingAmount: "10.00" } }),
    ).rejects.toThrow(/different workspace/);
    await expect(m.prisma.transaction.update({ where: { id: S.txnA }, data: { partyLedgerId: accountB.id } })).rejects.toThrow(/different workspace/);
    await m.prisma.accountGroup.delete({ where: { id: groupA.id } });
  });
});

describe("Scenario 6 — JSON export of Workspace A", () => {
  it("exports only Workspace A, as valid canonical JSON with journals and creator information", async () => {
    const svc = await import("@/lib/export/service");
    const { exportRequestSchema } = await import("@/lib/export/filters");
    const { canonicalExportSchema } = await import("@/lib/export/canonical-schema");
    const ctx = await ctxFor(S.adminA, S.wsA);
    const job = await svc.generateExport(ctx, exportRequestSchema.parse({ adapterKey: "canonical-json", period: { kind: "fy", startYear: 2026 } }));
    S.exportJob = job.id;
    const file = await svc.downloadExportFile(ctx, job.id, "data");
    const data = canonicalExportSchema.parse(JSON.parse(file.content));

    expect(data.schemaVersion).toBe("1.0");
    expect(data.exportType).toBe("accounting_transactions");
    expect(data.workspace).toMatchObject({ workspaceName: "Workspace A", currency: "INR" });
    const posted = await m.prisma.transaction.count({ where: { workspaceId: S.wsA, status: { in: ["POSTED", "REVERSED"] } } });
    expect(data.transactions).toHaveLength(posted);

    const expense = data.transactions.find((t) => t.description === "Office Electricity")!;
    const income = data.transactions.find((t) => t.type === "income")!;
    expect(expense).toMatchObject({ type: "expense", amount: "2500.00", currency: "INR", category: "Electricity Expense" });
    expect(expense.audit.createdBy.name).toBe("User A");
    expect(expense.audit.source).toBe("voice");
    expect(income).toMatchObject({ amount: "75000.00" });
    expect(income.audit.createdBy.name).toBe("User B");
    expect(expense.journalLines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ["EXP-ELEC", "2500.00", "0.00"],
      ["BANK-HDFC", "0.00", "2500.00"],
    ]);
    for (const t of data.transactions) {
      const d = t.journalLines.reduce((s, l) => s + Number(l.debit), 0);
      const c = t.journalLines.reduce((s, l) => s + Number(l.credit), 0);
      expect(d.toFixed(2)).toBe(c.toFixed(2));
      expect(t.audit.createdBy.userId).toMatch(/^USR-\d+/);
    }
    // Every exported transaction gets an EXPORTED audit event.
    expect(await m.prisma.auditEvent.count({ where: { workspaceId: S.wsA, action: "EXPORTED" } })).toBe(posted);
  });

  it("does not let Workspace B read Workspace A's export", async () => {
    const svc = await import("@/lib/export/service");
    const ctxB = await ctxFor(S.adminB, S.wsB);
    await expect(svc.downloadExportFile(ctxB, S.exportJob, "data")).rejects.toThrow(/not found/i);
    expect(await svc.listExportJobs(ctxB)).toHaveLength(0);
  });
});

describe("Scenario 7 — Accounting software export", () => {
  it("requires configuration, applies account mappings, and keeps full audit metadata in a separate file", async () => {
    const svc = await import("@/lib/export/service");
    const integrations = await import("@/lib/export/integrations");
    const { exportRequestSchema } = await import("@/lib/export/filters");
    const ctx = await ctxFor(S.adminA, S.wsA);
    const req = exportRequestSchema.parse({ adapterKey: "tallyprime", period: { kind: "fy", startYear: 2026 } });

    const before = await svc.previewExport(ctx, req);
    expect(before.status.status).toBe("configuration_required");
    await expect(svc.generateExport(ctx, req)).rejects.toThrow();

    const used = before.accountsUsed;
    await integrations.updateIntegration(ctx, "tallyprime", {
      config: { companyName: "A Pvt Ltd" },
      mappings: used.map((a) => ({ accountId: a.accountId, externalCode: `${a.name} A/c` })),
    });
    const ready = await svc.previewExport(ctx, req);
    expect(ready.status.status).toBe("available");

    const job = await svc.generateExport(ctx, req);
    const xml = (await svc.downloadExportFile(ctx, job.id, "data")).content;
    expect(xml).toContain("<SVCURRENTCOMPANY>A Pvt Ltd</SVCURRENTCOMPANY>");
    expect(xml).toContain("<LEDGERNAME>HDFC Bank A/c</LEDGERNAME>");
    expect(xml).toMatch(/<NARRATION>[^<]*User A/); // creator mapped into a supported field
    expect(xml).not.toMatch(/<(CREATEDBY|CREATED_BY|createdBy)/); // no unsupported elements

    const auditFile = JSON.parse((await svc.downloadExportFile(ctx, job.id, "audit")).content);
    expect(JSON.stringify(auditFile)).toContain("User B");

    // Duplicate-export prevention: the same transactions are not exported to Tally twice.
    const again = await svc.previewExport(ctx, { ...req, excludeAlreadyExported: true });
    expect(again.counts.transactions).toBe(0);
  });

  it("clearly identifies unsupported integrations", async () => {
    const svc = await import("@/lib/export/service");
    const { exportRequestSchema } = await import("@/lib/export/filters");
    const ctx = await ctxFor(S.adminA, S.wsA);
    const req = exportRequestSchema.parse({ adapterKey: "sap", period: { kind: "fy", startYear: 2026 } });
    expect((await svc.previewExport(ctx, req)).status.status).toBe("not_implemented");
    await expect(svc.generateExport(ctx, req)).rejects.toThrow();
  });
});

describe("Scenario 8 — Audit trail on edit and reversal", () => {
  it("retains the original creator when an admin edits a draft", async () => {
    const ctxA = await ctxFor(S.userA, S.wsA);
    const cat = await m.prisma.accountCategory.findFirstOrThrow({ where: { workspaceId: S.wsA, name: "Fuel" } });
    const draft = await m.txns.createTransaction(ctxA, { type: "EXPENSE", date: "2026-10-14", amount: "1500.00", description: "Petrol", categoryId: cat.id, creditAccountId: S.hdfc }, { source: "TEXT", intent: "draft" });
    const ctxAdmin = await ctxFor(S.adminA, S.wsA);
    const edited = await m.txns.updateDraft(ctxAdmin, draft.id, { type: "EXPENSE", date: "2026-10-14", amount: "1650.00", description: "Petrol (corrected)", categoryId: cat.id, creditAccountId: S.hdfc }, "Receipt showed ₹1,650");
    expect(edited.createdById).toBe(S.userA);
    expect(edited.createdByName).toBe("User A");
    expect(edited.updatedById).toBe(S.adminA);
    const update = await m.prisma.auditEvent.findFirstOrThrow({ where: { transactionId: draft.id, action: "UPDATED" } });
    expect(update.actorUserId).toBe(S.adminA);
    expect(update.reason).toBe("Receipt showed ₹1,650");
    expect(update.before).toMatchObject({ amount: "1500.00", description: "Petrol" });
    expect(update.after).toMatchObject({ amount: "1650.00", description: "Petrol (corrected)" });
  });

  it("reverses a posted entry with a mirror journal, keeping the creator and logging the action", async () => {
    const ctxAdmin = await ctxFor(S.adminA, S.wsA);
    const reversed = await m.txns.reverseTransaction(ctxAdmin, S.txnA, "Recorded against the wrong bank");
    expect(reversed.status).toBe("REVERSED");
    expect(reversed.createdById).toBe(S.userA);
    const rev = await m.prisma.journalEntry.findUniqueOrThrow({ where: { id: reversed.reversalEntryId! }, include: { lines: { include: { account: true }, orderBy: { lineNo: "asc" } } } });
    expect(rev.type).toBe("REVERSAL");
    expect(rev.lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([
      ["EXP-ELEC", "0.00", "2500.00"],
      ["BANK-HDFC", "2500.00", "0.00"],
    ]);
    const ev = await m.prisma.auditEvent.findFirstOrThrow({ where: { transactionId: S.txnA, action: "REVERSED" } });
    expect(ev).toMatchObject({ actorUserId: S.adminA, reason: "Recorded against the wrong bank", reversalId: rev.id });
    await expect(m.txns.reverseTransaction(ctxAdmin, S.txnA, "again")).rejects.toThrow(/only posted/i);
  });

  it("keeps attribution visible after the creator is deactivated, and audit rows are immutable", async () => {
    await m.prisma.workspaceMembership.update({ where: { workspaceId_userId: { workspaceId: S.wsA, userId: S.userA } }, data: { status: "DISABLED" } });
    const ctxAdmin = await ctxFor(S.adminA, S.wsA);
    const detail = await m.txns.getTransactionDetail(ctxAdmin, S.txnA);
    expect(detail?.txn.createdByName).toBe("User A");
    expect(detail?.txn.createdBy.email).toBe("user.a@a.test");
    expect(detail?.auditEvents.map((e) => e.action)).toEqual(["CREATED", "POSTED", "EXPORTED", "EXPORTED", "REVERSED"]);
    const any = await m.prisma.auditEvent.findFirstOrThrow({ where: { transactionId: S.txnA } });
    await expect(m.prisma.auditEvent.update({ where: { id: any.id }, data: { reason: "tamper" } })).rejects.toThrow(/append-only/);
    await expect(m.prisma.auditEvent.delete({ where: { id: any.id } })).rejects.toThrow(/append-only/);
    await expect(m.prisma.transaction.update({ where: { id: S.txnA }, data: { createdById: S.adminA } })).rejects.toThrow(/immutable/);
  });
});

describe("Accounting integrity", () => {
  it("routes large amounts through approval and blocks self-approval", async () => {
    await m.prisma.workspaceSettings.update({ where: { workspaceId: S.wsA }, data: { approvalThreshold: "100000.00" } });
    const ctxB = await ctxFor(S.userB, S.wsA);
    const cat = await m.prisma.accountCategory.findFirstOrThrow({ where: { workspaceId: S.wsA, name: "Service Revenue" } });
    const big = await m.txns.createTransaction(ctxB, { type: "INCOME", date: "2026-10-15", amount: "150000.00", description: "Big project", categoryId: cat.id, debitAccountId: S.hdfc }, { source: "MANUAL" });
    await expect(m.txns.postTransaction(ctxB, big.id)).rejects.toThrow(/needs approval/);
    await m.txns.submitTransaction(ctxB, big.id);
    const ctxAdmin = await ctxFor(S.adminA, S.wsA);
    const posted = await m.txns.decideApproval(ctxAdmin, big.id, "APPROVED", "OK", true);
    expect(posted.status).toBe("POSTED");
    expect(posted.approvedById).toBe(S.adminA);
    expect(posted.createdById).toBe(S.userB);
    await expect(m.txns.postTransaction(ctxAdmin, big.id)).rejects.toThrow(/already posted/);
  });

  it("produces a balanced trial balance and balance sheet", async () => {
    const tb = await m.reports.trialBalance(S.wsA, "2026-12-31");
    expect(tb.balanced).toBe(true);
    const bs = await m.reports.balanceSheet(S.wsA, "2026-12-31");
    expect(bs.balanced).toBe(true);
    const pl = await m.reports.profitAndLoss(S.wsA, "2026-04-01", "2027-03-31");
    expect(pl.totalIncome).toBe("225000.00");
    expect(pl.totalExpenses).toBe("0.00"); // the electricity expense was reversed
  });

  it("rejects an unbalanced journal at the database level", async () => {
    const acc = await m.prisma.account.findFirstOrThrow({ where: { workspaceId: S.wsA, code: "CASH" } });
    await expect(
      m.prisma.journalEntry.create({
        data: {
          workspaceId: S.wsA,
          number: 9999,
          date: new Date("2026-10-15"),
          description: "bad",
          totalDebit: "10.00",
          totalCredit: "10.00",
          postedById: S.adminA,
          postedByName: "Admin A",
          lines: { create: [{ workspaceId: S.wsA, accountId: acc.id, lineNo: 1, debit: "10.00", credit: "0" }, { workspaceId: S.wsA, accountId: S.hdfc, lineNo: 2, debit: "0", credit: "9.99" }] },
        },
      }),
    ).rejects.toThrow(/not balanced/);
  });

  it("posts a loan EMI split into principal and interest, and uses a bank saved without a subtype", async () => {
    const ctx = await ctxFor(S.adminA, S.wsA);
    const { loanEmiLines } = await import("@/lib/accounting/loan-emi");
    const loan = await m.prisma.account.create({ data: { workspaceId: S.wsA, code: "CAR-LOAN", name: "HDFC Car Loan", type: "LIABILITY" } });
    const interest = await m.prisma.account.findFirstOrThrow({ where: { workspaceId: S.wsA, code: "EXP-INTEREST" } });
    const emi = await m.txns.createTransaction(
      ctx,
      {
        type: "JOURNAL",
        date: "2026-10-05",
        description: "EMI – HDFC Car Loan (Oct 2026)",
        lines: loanEmiLines({ loanAccountId: loan.id, principal: "18000", interest: "7000", interestAccountId: interest.id, fromAccountId: S.hdfc }),
      },
      { source: "VOICE", intent: "post", rawInput: "loan emi | HDFC car loan | 18000 | 7000" },
    );
    expect(emi.status).toBe("POSTED");
    expect(Number(emi.amount)).toBe(25000);
    const je = await m.prisma.journalEntry.findUniqueOrThrow({ where: { id: emi.journalEntryId! }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    expect(je.lines.map((l) => [l.accountId, Number(l.debit), Number(l.credit)])).toEqual([
      [loan.id, 18000, 0],
      [interest.id, 7000, 0],
      [S.hdfc, 0, 25000],
    ]);
    expect((await m.reports.trialBalance(S.wsA, "2026-12-31")).balanced).toBe(true);

    // A bank account added with subtype "None" can send and receive transfers.
    const icici = await m.prisma.account.create({ data: { workspaceId: S.wsA, code: "ICICI", name: "ICICI Bank", type: "ASSET" } });
    const moved = await m.txns.createTransaction(ctx, { type: "TRANSFER", date: "2026-10-06", amount: "5000.00", description: "Move to ICICI", debitAccountId: icici.id, creditAccountId: S.hdfc }, { source: "MANUAL", intent: "post" });
    expect(moved.status).toBe("POSTED");
  });
});

it("posts an itemised invoice, splits GST, allocates receipts and preserves historical aging across reversal and close", async () => {
  const { randomUUID } = await import("node:crypto");
  const { saveBill } = await import("@/lib/accounting/billing");
  const { tallyOutstandingBills, tallyGstSummary } = await import("@/lib/accounting/tally-reports");
  const ctx = await ctxFor(S.adminA,S.wsA);
  const idFor = async (code:string) => (await m.prisma.account.findFirstOrThrow({where:{workspaceId:S.wsA,code}})).id;
  const party = await idFor("AR");
  const invoice = {party, account:await idFor("INC-SALES"), date:"2026-04-01",due:"2026-04-30",reference:"APR-INV-01",payment:false,
    items:[{name:"Design",qty:"2",price:"100"}],gst:"local" as const,rate:"18",taxAccount:await idFor("TAX-OUTPUT"),requestId:randomUUID()};
  const issued=await saveBill(ctx,invoice);
  expect(issued.status).toBe("POSTED");
  expect((await saveBill(ctx,invoice)).id).toBe(issued.id);
  expect((await tallyGstSummary(S.wsA,invoice.date,invoice.date)).totalCgst).toBe("18.00");
  const receipt={...invoice,requestId:randomUUID(),payment:true,account:await idFor("CASH"),date:"2026-08-10",items:[{name:"Receipt",qty:"1",price:"100"}]};
  const paid=await saveBill(ctx,receipt);
  const balance=async(day:string)=>(await tallyOutstandingBills(S.wsA,"DEBTOR",day)).parties.find(p=>p.id===party)?.daysAbove90;
  expect(await balance("2026-08-09")).toBe("236.00");
  expect(await balance("2026-08-10")).toBe("136.00");
  await expect(saveBill(ctx,{...receipt,requestId:randomUUID(),items:[{name:"Extra payment",qty:"1",price:"137"}]})).rejects.toThrow(/exceeds/);
  await expect(m.txns.reverseTransaction(ctx,issued.id,"Cancel","2026-08-11")).rejects.toThrow(/payments/);
  await m.txns.reverseTransaction(ctx,paid.id,"Returned","2026-08-11");
  expect(await balance("2026-08-10")).toBe("136.00");
  expect(await balance("2026-08-11")).toBe("236.00");
  await m.prisma.workspaceSettings.update({where:{workspaceId:S.wsA},data:{closedThrough:new Date("2026-08-31")}});
  await expect(saveBill(ctx,{...receipt,requestId:randomUUID()})).rejects.toThrow(/closed through/);
});

it("saves item lines with their own GST rates, numbers sales invoices, files them for GSTR-1 and prints them", async () => {
  const { randomUUID } = await import("node:crypto");
  const { saveBill, previewDocumentNumber } = await import("@/lib/accounting/billing");
  const { gstr1Report, hsnRows } = await import("@/lib/accounting/gst-register");
  const { b2bCsv, validGstin } = await import("@/lib/accounting/gst-india");
  const { loadInvoiceDocument } = await import("@/lib/accounting/invoice-document");
  const ctx = await ctxFor(S.adminA, S.wsA);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: S.wsA, code } })).id;
  const gstin = (first14: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => first14 + c).find(validGstin)!;
  const [ours, theirs] = [gstin("33CCCCC2222C1Z"), gstin("29DDDDD3333D1Z")];
  const reg = await m.prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: S.wsA, gstin: ours, legalName: "Workspace A Traders", constitution: "Partnership" } });
  const party = await idFor("AR");
  const base = { party, account: await idFor("INC-SALES"), date: "2026-12-05", due: "2026-12-31", payment: false, taxAccount: await idFor("TAX-OUTPUT"), rate: "0", reference: "" };
  const items = [
    { name: "Laptop", qty: "2", price: "40000", hsn: "8471", unit: "NOS", discount: "10", gstRate: "18" },
    { name: "Setup service", qty: "1", price: "2000", hsn: "998314", unit: "NOS", discount: "", gstRate: "5" },
  ];
  const expectedNumber = await previewDocumentNumber(S.wsA, "SALES", "2026-12-05", 4);
  expect(expectedNumber).toMatch(/^INV\/26-27\/\d{4}$/);

  // Karnataka customer, Tamil Nadu supplier: CGST + SGST is the wrong tax.
  await expect(saveBill(ctx, { ...base, items, gst: "local", registration: reg.id, partyGstin: theirs, place: "29", requestId: randomUUID() })).rejects.toThrow(/charge IGST/);
  await expect(saveBill(ctx, { ...base, items, gst: "interstate", partyGstin: "29ABCDE1234F1Z0", requestId: randomUUID() })).rejects.toThrow(/GSTIN isn't valid/);

  const issued = await saveBill(ctx, { ...base, items, gst: "interstate", registration: reg.id, partyGstin: theirs, place: "29", partyAddress: "1 MG Road, Bengaluru", requestId: randomUUID() });
  expect(issued.status).toBe("POSTED");
  expect(issued.invoiceNumber).toBe(expectedNumber);
  expect(issued.amount.toFixed(2)).toBe("87060.00"); // 72,000 + 2,000 taxable; 12,960 + 100 IGST
  expect(issued).toMatchObject({ placeOfSupply: "29", partyGstin: theirs, partyState: "29", gstRegistrationId: reg.id, gstRate: null });
  expect(issued.igstAmount?.toFixed(2)).toBe("13060.00");
  const lines = await m.prisma.invoiceLine.findMany({ where: { transactionId: issued.id }, orderBy: { lineNo: "asc" } });
  expect(lines.map((l) => [l.hsnCode, l.taxableValue.toFixed(2), l.igstAmount.toFixed(2)])).toEqual([["8471", "72000.00", "12960.00"], ["998314", "2000.00", "100.00"]]);

  // The next invoice takes the next number; a number can't be reused in the year.
  const second = await saveBill(ctx, { ...base, items: [items[1]], gst: "interstate", registration: reg.id, partyGstin: theirs, place: "29", requestId: randomUUID() });
  expect(Number(second.invoiceNumber!.slice(-4))).toBe(Number(expectedNumber.slice(-4)) + 1);
  await expect(saveBill(ctx, { ...base, reference: expectedNumber, items, gst: "interstate", requestId: randomUUID() })).rejects.toThrow(/already used this financial year/);

  // Blank ledger details are filled in from the invoice.
  expect(await m.prisma.account.findUnique({ where: { id: party }, select: { gstin: true, state: true, address: true } })).toEqual({ gstin: theirs, state: "29", address: "1 MG Road, Bengaluru" });

  // Straight into GSTR-1: one B2B row per rate, and the HSN summary.
  const rows = (await gstr1Report(S.wsA, reg.id, "2026-12"))!.report.b2b.filter((r) => r.number === expectedNumber);
  expect(rows.map((r) => [Number(r.rate), r.taxable, r.igst])).toEqual([[5, "2000.00", "100.00"], [18, "72000.00", "12960.00"]]);
  expect(() => b2bCsv(rows)).not.toThrow();
  const hsn = await hsnRows(S.wsA, "2026-12", reg.id);
  expect(hsn.find((r) => r.hsn === "8471")).toMatchObject({ unit: "NOS", qty: "2.000", taxable: "72000.00" });

  // The printed invoice.
  const doc = (await loadInvoiceDocument(ctx, issued.id))!;
  expect(doc).toMatchObject({ number: expectedNumber, mode: "interstate", placeOfSupply: { code: "29", name: "Karnataka" }, supplier: { gstin: ours, name: "Workspace A Traders" }, buyer: { gstin: theirs, address: "1 MG Road, Bengaluru" } });
  expect(doc.totals).toEqual({ taxable: "74000.00", cgst: "0.00", sgst: "0.00", igst: "13060.00", total: "87060.00" });
  expect(doc.words).toBe("Rupees Eighty Seven Thousand Sixty Only");
  expect(doc.rates.map((r) => r.rate)).toEqual(["18", "5"]);

  // An invoice saved before item lines existed still prints from its journal.
  const old = await saveBill(ctx, { ...base, reference: "OLD-1", items: [{ name: "Design", qty: "2", price: "100" }], gst: "local", rate: "18", place: "", partyGstin: "", requestId: randomUUID() });
  await m.prisma.invoiceLine.deleteMany({ where: { transactionId: old.id } });
  const oldDoc = (await loadInvoiceDocument(ctx, old.id))!;
  expect(oldDoc.lines).toMatchObject([{ description: "Design", qty: "2", rate: "100.00", taxable: "200.00", cgst: "18.00", sgst: "18.00", total: "236.00" }]);
  expect(await loadInvoiceDocument(ctx, S.txnA)).toBeNull();
});

it("credit and debit notes adjust invoices and bills, stay within them, and reach GSTR-1 and GSTR-3B", async () => {
  const { randomUUID } = await import("node:crypto");
  const { saveBill } = await import("@/lib/accounting/billing");
  const { saveNote } = await import("@/lib/accounting/notes");
  const { gstr1Report } = await import("@/lib/accounting/gst-register");
  const { sectionCsv } = await import("@/lib/accounting/gstr1");
  const { validGstin } = await import("@/lib/accounting/gst-india");
  const { loadInvoiceDocument } = await import("@/lib/accounting/invoice-document");
  const ctx = await ctxFor(S.adminA, S.wsA);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: S.wsA, code } })).id;
  const gstin = (first14: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => first14 + c).find(validGstin)!;
  const [ours, customer, supplier] = [gstin("33EEEEE4444E1Z"), gstin("27FFFFF5555F1Z"), gstin("33GGGGG6666G1Z")];
  const reg = await m.prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: S.wsA, gstin: ours, legalName: "Notes Traders", constitution: "Proprietorship" } });
  const [ar, ap, sales, office, output, input] = await Promise.all(["AR", "AP", "INC-SALES", "EXP-OFFICE", "TAX-OUTPUT", "TAX-INPUT"].map(idFor));

  // Sales invoice to Maharashtra: 2 laptops at 18% and 10 cables at 12%, IGST.
  const invoice = await saveBill(ctx, {
    party: ar, account: sales, date: "2026-12-08", due: "2026-12-31", payment: false, taxAccount: output, rate: "0", reference: "", gst: "interstate", registration: reg.id, partyGstin: customer, place: "27",
    items: [{ name: "Laptop", qty: "2", price: "30000", hsn: "8471", unit: "NOS", gstRate: "18" }, { name: "Cable", qty: "10", price: "100", hsn: "8544", unit: "NOS", gstRate: "12" }],
    requestId: randomUUID(),
  });
  expect(invoice.amount.toFixed(2)).toBe("71920.00");
  const note = (v: Partial<Parameters<typeof saveNote>[1]>) =>
    saveNote(ctx, { against: invoice.id, reference: "", date: "2026-12-10", reason: "RETURN", account: sales, taxAccount: output, items: [{ name: "Laptop", qty: "1", price: "30000", hsn: "8471", unit: "NOS", gstRate: "18" }], requestId: randomUUID(), ...v });

  await expect(note({ date: "2026-12-07" })).rejects.toThrow(/can't be dated before the invoice/);
  await expect(note({ items: [{ name: "Laptop", qty: "1", price: "30000", gstRate: "5" }] })).rejects.toThrow(/use a GST rate from the invoice \(12%, 18%\)/);
  await expect(note({ items: [{ name: "Laptop", qty: "3", price: "30000", gstRate: "18" }] })).rejects.toThrow(/more than the invoice has left/);
  await expect(note({ items: [{ name: "Cable", qty: "20", price: "100", gstRate: "12" }] })).rejects.toThrow(/At 12% GST, only 1000.00/);
  await expect(note({ account: output })).rejects.toThrow(/income account/);

  // One laptop comes back.
  const cn = await note({});
  expect(cn).toMatchObject({ status: "POSTED", voucherType: "CREDIT_NOTE", originalTransactionId: invoice.id, partyGstin: customer, placeOfSupply: "27", gstRegistrationId: reg.id, noteReason: "RETURN" });
  expect(cn.invoiceNumber).toMatch(/^CN\/26-27\/\d{4}$/);
  expect(cn.amount.toFixed(2)).toBe("35400.00");
  expect(cn.igstAmount?.toFixed(2)).toBe("5400.00");
  const lines = await m.prisma.journalLine.findMany({ where: { journalEntryId: cn.journalEntryId! }, orderBy: { lineNo: "asc" } });
  expect(lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([[sales, "30000.00", "0.00"], [output, "5400.00", "0.00"], [ar, "0.00", "35400.00"]]);
  expect(await m.prisma.billAllocation.findMany({ where: { transactionId: cn.id }, select: { type: true, refNo: true, amount: true } })).toEqual([{ type: "AGST_REF", refNo: invoice.invoiceNumber, amount: expect.anything() }]);
  await expect(note({ reference: cn.invoiceNumber! })).rejects.toThrow(/already used this financial year/);

  // A discount on the cables: value off, quantity unchanged.
  const discount = await note({ reason: "DISCOUNT", items: [{ name: "Cable discount", qty: "10", price: "10", hsn: "8544", unit: "NOS", gstRate: "12" }] });
  expect(discount.amount.toFixed(2)).toBe("112.00");
  await expect(m.txns.reverseTransaction(ctx, invoice.id, "Cancel", "2026-12-11")).rejects.toThrow(/notes against this document/);

  // The note prints against its invoice.
  const doc = (await loadInvoiceDocument(ctx, cn.id))!;
  expect(doc).toMatchObject({ kind: "CREDIT_NOTE", against: { number: invoice.invoiceNumber }, reason: "Goods returned", totals: { taxable: "30000.00", igst: "5400.00", total: "35400.00" } });

  // Supplier bill under the same GSTIN, and a debit note returning 20 reams.
  const bill = await saveBill(ctx, {
    party: ap, account: office, date: "2026-12-09", due: "2026-12-31", payment: false, taxAccount: input, rate: "0", reference: "SUP-77", gst: "local", registration: reg.id, partyGstin: supplier, place: "33",
    items: [{ name: "Paper", qty: "100", price: "50", hsn: "4802", unit: "PAC", gstRate: "12" }], requestId: randomUUID(),
  });
  const dn = await saveNote(ctx, { against: bill.id, reference: "", date: "2026-12-12", reason: "RETURN", account: office, taxAccount: input, items: [{ name: "Paper", qty: "20", price: "50", hsn: "4802", unit: "PAC", gstRate: "12" }], requestId: randomUUID() });
  expect(dn.invoiceNumber).toMatch(/^DN\/26-27\/\d{4}$/);
  const dnLines = await m.prisma.journalLine.findMany({ where: { journalEntryId: dn.journalEntryId! }, orderBy: { lineNo: "asc" } });
  expect(dnLines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([[office, "0.00", "1000.00"], [input, "0.00", "120.00"], [ap, "1120.00", "0.00"]]);

  // GSTR-1: the invoice in B2B, both notes in CDNR, the HSN summary net of them; GSTR-3B nets the debit note.
  const { report, gstr3b } = (await gstr1Report(S.wsA, reg.id, "2026-12"))!;
  expect(report.b2b.map((r) => r.number)).toEqual([invoice.invoiceNumber, invoice.invoiceNumber]);
  expect(report.cdnr.map((r) => [r.number, r.rate, r.taxable, r.igst])).toEqual([[cn.invoiceNumber, "18.00", "30000.00", "5400.00"], [discount.invoiceNumber, "12.00", "100.00", "12.00"]]);
  expect(sectionCsv(report, "cdnr")).toContain(`"${customer}","Accounts Receivable","${cn.invoiceNumber}","10-Dec-2026","C","27-Maharashtra","N","Regular B2B","35400.00","","18.00","30000.00","0.00"`);
  expect(report.hsnB2b.map((r) => [r.hsn, r.qty, r.taxable])).toEqual([["8471", "1.000", "30000.00"], ["8544", "10.000", "900.00"]]);
  expect(report.docs.map((d) => [d.nature, d.total])).toEqual([["Credit Note", 2], ["Invoices for outward supply", 1]]);
  expect(gstr3b.heads).toEqual([
    { head: "igst", output: "5508.00", rcm: "0.00", credit: "0.00", net: "5508.00" },
    { head: "cgst", output: "0.00", rcm: "0.00", credit: "240.00", net: "-240.00" },
    { head: "sgst", output: "0.00", rcm: "0.00", credit: "240.00", net: "-240.00" },
  ]);

  // Nothing is left on the invoice once a note covers the rest.
  await note({ items: [{ name: "Laptop", qty: "1", price: "30000", hsn: "8471", gstRate: "18" }, { name: "Cable", qty: "9", price: "100", hsn: "8544", gstRate: "12" }] });
  await expect(note({ items: [{ name: "Cable", qty: "1", price: "1", gstRate: "12" }] })).rejects.toThrow(/already been fully adjusted/);
});

it("keeps stock: opening stock in the ledger, bills in, invoices out, returns, journals, and closing stock in the statements", async () => {
  const { randomUUID } = await import("node:crypto");
  const { saveBill } = await import("@/lib/accounting/billing");
  const { saveNote } = await import("@/lib/accounting/notes");
  const stock = await import("@/lib/accounting/stock");
  const { setOpeningBalance } = await import("@/lib/accounting/opening");
  const { tallyTradingAndPnL } = await import("@/lib/accounting/tally-reports");
  const ws = S.wsB;
  const ctx = await ctxFor(S.adminB, ws);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code } })).id;
  const [ar, ap, sales, office] = await Promise.all(["AR", "AP", "INC-SALES", "EXP-OFFICE"].map(idFor));
  const item = (v: Partial<Parameters<typeof stock.saveStockItem>[1]>) => stock.saveStockItem(ctx, { name: "Widget", unit: "NOS", gstRate: "0", valuation: "AVERAGE", ...v });

  const widget = await item({ purchaseRate: "90", reorderLevel: "6" });
  const gadget = await item({ name: "Gadget", valuation: "FIFO", newGroup: "Electronics" });
  await expect(item({})).rejects.toThrow(/already a stock item called Widget/);
  const main = await m.prisma.godown.findFirstOrThrow({ where: { workspaceId: ws } });
  expect(main.name).toBe("Main Location");
  const shop = await stock.saveGodown(ctx, { name: "Shop" });

  // Opening stock goes into the Stock-in-Hand ledger against Opening Balance Equity.
  await stock.saveOpeningStock(ctx, { itemId: widget.id, date: "2026-04-01", rows: [{ godownId: main.id, qty: "10", rate: "100" }] });
  const ledger = await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, subtype: "INVENTORY" } });
  expect([ledger.name, ledger.openingBalance.toFixed(2)]).toEqual(["Stock-in-Hand", "1000.00"]);
  await expect(setOpeningBalance(ctx, ledger.id, "5.00", "2026-04-01")).rejects.toThrow(/comes from your stock items/);
  await expect(
    m.txns.createTransaction(ctx, { type: "JOURNAL", date: "2026-12-01", description: "x", lines: [{ accountId: ledger.id, debit: "5", credit: "0" }, { accountId: office, debit: "0", credit: "5" }] }, { source: "MANUAL" }),
  ).rejects.toThrow(/valued from your stock items/);
  await expect(item({ id: widget.id, unit: "KGS" })).rejects.toThrow(/unit can't change/);

  // A bill brings stock in; an invoice takes it out.
  const doc = (party: string, account: string, date: string, items: Parameters<typeof saveBill>[1]["items"], reference = "") =>
    saveBill(ctx, { party, account, date, due: date, payment: false, taxAccount: "", rate: "0", reference, gst: "none", items, requestId: randomUUID() });
  const bill = await doc(ap, office, "2026-12-01", [
    { name: "Widget", qty: "10", price: "120", stockItem: widget.id, unit: "KGS" },
    { name: "Gadget", qty: "5", price: "200", stockItem: gadget.id },
    { name: "Gadget", qty: "5", price: "300", stockItem: gadget.id },
  ], "SUP-1");
  const billLines = await m.prisma.invoiceLine.findMany({ where: { transactionId: bill.id }, orderBy: { lineNo: "asc" } });
  expect(billLines.map((l) => [l.stockItemId, l.godownId, l.unit])).toEqual([[widget.id, main.id, "NOS"], [gadget.id, main.id, "NOS"], [gadget.id, main.id, "NOS"]]);
  const sale = await doc(ar, sales, "2026-12-05", [{ name: "Widget", qty: "15", price: "150", stockItem: widget.id }, { name: "Gadget", qty: "6", price: "500", stockItem: gadget.id }]);
  await expect(doc(ar, sales, "2026-12-05", [{ name: "Widget", qty: "1", price: "1", stockItem: "nope" }])).rejects.toThrow(/Line 1: choose a stock item/);

  // Returns move stock; a discount note doesn't.
  const note = (against: string, date: string, reason: "RETURN" | "DISCOUNT", account: string, line: { name: string; qty: string; price: string; stockItem: string }) =>
    saveNote(ctx, { against, reference: "", date, reason, account, taxAccount: "", items: [{ ...line, gstRate: "0" }], requestId: randomUUID() });
  await note(sale.id, "2026-12-06", "RETURN", sales, { name: "Widget", qty: "1", price: "150", stockItem: widget.id });
  await note(sale.id, "2026-12-06", "DISCOUNT", sales, { name: "Widget", qty: "1", price: "10", stockItem: widget.id });

  // Stock journals: a transfer, one that would empty a godown twice over, and a write-off.
  const journal = (kind: "TRANSFER" | "ADJUSTMENT", date: string, lines: Parameters<typeof stock.saveStockJournal>[1]["lines"]) => stock.saveStockJournal(ctx, { kind, date, lines, requestId: randomUUID() });
  const sj1 = await journal("TRANSFER", "2026-12-07", [{ item: widget.id, qty: "2", from: main.id, to: shop.id }]);
  expect(sj1.number).toMatch(/^SJ\/26-27\/0001$/);
  await expect(journal("TRANSFER", "2026-12-07", [{ item: widget.id, qty: "5", from: main.id, to: shop.id }])).rejects.toThrow(/Only 4 NOS of Widget were in Main Location/);
  const writeOff = await journal("ADJUSTMENT", "2026-12-08", [{ item: widget.id, qty: "1", from: shop.id, direction: "out" }]);
  await note(bill.id, "2026-12-09", "RETURN", office, { name: "Gadget", qty: "1", price: "300", stockItem: gadget.id });

  // A sale reversed later gives its stock back on the day of the reversal.
  const sale2 = await doc(ar, sales, "2026-12-10", [{ name: "Widget", qty: "1", price: "150", stockItem: widget.id }]);
  await m.txns.reverseTransaction(ctx, sale2.id, "Entered by mistake", "2026-12-15");

  const summary = async (from: string, to: string) =>
    Object.fromEntries((await stock.stockSummary(ws, from, to)).rows.map((r) => [r.name, [r.opening.qty, r.opening.value, r.inward.qty, r.inward.value, r.outward.qty, r.outward.value, r.closing.qty, r.closing.value]]));
  expect(await summary("2026-12-01", "2026-12-31")).toEqual({
    // Average cost 110: 15 sold, 1 returned and 1 written off at 110; the reversed sale out and back in.
    Widget: ["10.000", "1000.00", "12.000", "1420.00", "17.000", "1870.00", "5.000", "550.00"],
    // FIFO: the 200s go first, then one at 300; the return to the supplier takes another 300.
    Gadget: ["0.000", "0.00", "10.000", "2500.00", "7.000", "1600.00", "3.000", "900.00"],
  });
  expect((await summary("2026-12-01", "2026-12-12")).Widget.slice(6)).toEqual(["4.000", "440.00"]);
  const full = await stock.stockSummary(ws, "2026-12-01", "2026-12-31");
  const w = full.rows.find((r) => r.id === widget.id)!;
  expect([w.godowns[main.id], w.godowns[shop.id], w.low]).toEqual(["4.000", "1.000", true]);

  // Statements: purchases are expensed, closing stock comes back; the balance sheet still balances.
  const pl = await m.reports.profitAndLoss(ws, "2026-04-01", "2027-03-31");
  expect([pl.totalIncome, pl.stock, pl.totalExpenses, pl.netProfit]).toEqual(["5090.00", { opening: "1000.00", closing: "1450.00" }, "2950.00", "2140.00"]);
  const bs = await m.reports.balanceSheet(ws, "2026-12-31");
  expect(bs.balanced).toBe(true);
  expect(bs.assets.find((a) => a.subtype === "INVENTORY")).toMatchObject({ name: "Closing stock", amount: "1450.00" });
  expect(bs.currentEarnings).toBe("2140.00");
  expect((await m.reports.trialBalance(ws, "2026-12-31")).balanced).toBe(true);

  // Cancelling the write-off puts the widget back, everywhere at once.
  await expect(stock.cancelStockJournal(ctx, writeOff.id, "")).rejects.toThrow(/reason/);
  await stock.cancelStockJournal(ctx, writeOff.id, "Found it after all");
  const trading = await tallyTradingAndPnL(ws, "2026-04-01", "2027-03-31");
  expect([trading.trading.openingStock, trading.trading.closingStock]).toEqual(["1000.00", "1560.00"]);
  expect((await m.reports.balanceSheet(ws, "2026-12-31")).balanced).toBe(true);
  await expect(stock.saveGodown(ctx, { id: shop.id, name: "Shop", active: false })).rejects.toThrow(/still holds an item/);

  const ledgerRows = (await stock.itemLedger(ws, widget.id, "2026-12-01", "2026-12-31"))!;
  expect(ledgerRows.rows.map((r) => [r.ref?.label, r.inQty ?? `-${r.outQty}`, r.balance.qty])).toEqual([
    ["Supplier bill", "10.000", "20.000"],
    ["Sales invoice", "-15.000", "5.000"],
    ["Credit note", "1.000", "6.000"],
    ["Stock transfer", "-2.000", "6.000"],
    ["Stock transfer", "2.000", "6.000"],
    ["Sales invoice", "-1.000", "5.000"],
    ["Sales invoice reversed", "1.000", "6.000"],
  ]);

  // Changing opening stock re-posts the ledger's opening balance; the widget's average cost becomes 2400 / 22.
  await stock.saveOpeningStock(ctx, { itemId: widget.id, date: "2026-04-01", rows: [{ godownId: main.id, qty: "12", rate: "100" }] });
  expect((await m.prisma.account.findUniqueOrThrow({ where: { id: ledger.id } })).openingBalance.toFixed(2)).toBe("1200.00");
  const after = await m.reports.balanceSheet(ws, "2026-12-31");
  expect([after.balanced, after.assets.find((a) => a.subtype === "INVENTORY")?.amount]).toEqual([true, "1772.73"]);
});

it("quotes and orders: purchase orders become receipt notes and bills, quotations become orders, delivery notes and invoices", async () => {
  const { randomUUID } = await import("node:crypto");
  const { saveBill } = await import("@/lib/accounting/billing");
  const { loadInvoiceDocument } = await import("@/lib/accounting/invoice-document");
  const trade = await import("@/lib/accounting/trade-documents");
  const stock = await import("@/lib/accounting/stock");
  const ws = S.wsB;
  const ctx = await ctxFor(S.adminB, ws);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code } })).id;
  const [ar, ap, sales, office] = await Promise.all(["AR", "AP", "INC-SALES", "EXP-OFFICE"].map(idFor));
  const sprocket = await stock.saveStockItem(ctx, { name: "Sprocket", unit: "NOS", gstRate: "18", valuation: "AVERAGE", salesRate: "250", purchaseRate: "100" });
  type Kind = Parameters<typeof trade.saveTradeDocument>[1]["kind"];
  type Items = Parameters<typeof trade.saveTradeDocument>[1]["items"];
  const doc = (kind: Kind, party: string, date: string, items: Items, extra: Partial<Parameters<typeof trade.saveTradeDocument>[1]> = {}) =>
    trade.saveTradeDocument(ctx, { kind, party, date, gst: "none", items, requestId: randomUUID(), ...extra });
  const lineIds = async (id: string) => (await m.prisma.tradeDocumentLine.findMany({ where: { documentId: id }, orderBy: { lineNo: "asc" } })).map((l) => l.id);
  const state = async (id: string) => (await trade.loadTradeDocument(ctx, id, "2026-12-31"))!.state.text;
  const onHand = async () => (await stock.stockOnHand(ws, "2026-12-31")).get(sprocket.id)?.total.toFixed(0) ?? "0";
  const bill = (party: string, account: string, date: string, items: Parameters<typeof saveBill>[1]["items"], reference = "") =>
    saveBill(ctx, { party, account, date, due: "2026-12-31", payment: false, taxAccount: "", rate: "0", reference, gst: "none", items, requestId: randomUUID() });

  // A purchase order for 50; 30 arrive on a receipt note and are billed.
  const po = await doc("PURCHASE_ORDER", ap, "2026-12-16", [{ name: "Sprocket", qty: "50", price: "100", stockItem: sprocket.id }]);
  expect(po.number).toBe("PO/26-27/0001");
  await expect(doc("PURCHASE_ORDER", ar, "2026-12-16", [{ name: "x", qty: "1", price: "1" }])).rejects.toThrow(/Choose a supplier ledger/);
  const [poLine] = await lineIds(po.id);
  await expect(doc("RECEIPT_NOTE", ap, "2026-12-17", [{ name: "Sprocket", qty: "60", price: "100", stockItem: sprocket.id, sourceLine: poLine }])).rejects.toThrow(/only 50 NOS of Sprocket are left on PO\/26-27\/0001/);
  await expect(doc("RECEIPT_NOTE", ap, "2026-12-17", [{ name: "Sprocket", qty: "5", price: "100", sourceLine: poLine }])).rejects.toThrow(/keep the stock item/);
  await expect(doc("DELIVERY_NOTE", ar, "2026-12-17", [{ name: "Sprocket", qty: "5", price: "100", stockItem: sprocket.id, sourceLine: poLine }])).rejects.toThrow(/delivery note can't be made from purchase order/);
  const grn = await doc("RECEIPT_NOTE", ap, "2026-12-17", [{ name: "Sprocket", qty: "30", price: "100", stockItem: sprocket.id, sourceLine: poLine }], { reference: "CH-12" });
  expect([grn.number, await state(po.id), await onHand()]).toEqual(["GRN/26-27/0001", "Partly received", "30"]);
  const [grnLine] = await lineIds(grn.id);
  await bill(ap, office, "2026-12-18", [{ name: "Sprocket", qty: "30", price: "100", stockItem: sprocket.id, sourceLine: grnLine }], "SPR-9");
  expect([await state(grn.id), await onHand()]).toEqual(["Billed", "30"]); // the bill doesn't bring the stock in twice
  await expect(trade.cancelTradeDocument(ctx, grn.id, "Wrong")).rejects.toThrow(/SPR-9 was made from it/);
  await trade.setTradeDocumentClosed(ctx, po.id, true, "Supplier ran out");
  expect(await state(po.id)).toBe("Closed");
  expect((await trade.listTradeDocuments(ws, "PURCHASE_ORDER", "open", "2026-12-31")).map((d) => d.number)).toEqual([]);
  await expect(doc("RECEIPT_NOTE", ap, "2026-12-19", [{ name: "Sprocket", qty: "1", price: "100", stockItem: sprocket.id, sourceLine: poLine }])).rejects.toThrow(/is closed/);

  // A quotation with GST; the order may ask for more than was quoted.
  const qt = await doc("QUOTATION", ar, "2026-12-16", [{ name: "Sprocket", qty: "10", price: "250", gstRate: "18", stockItem: sprocket.id }, { name: "Fitting", qty: "1", price: "500", gstRate: "18" }], { gst: "local", due: "2026-12-20" });
  expect([qt.number, qt.taxableAmount.toFixed(2), qt.taxAmount.toFixed(2), qt.totalAmount.toFixed(2), await state(qt.id)]).toEqual(["QT/26-27/0001", "3000.00", "540.00", "3540.00", "Expired"]);
  const [qtSprocket, qtFitting] = await lineIds(qt.id);
  const so = await doc("SALES_ORDER", ar, "2026-12-19", [
    { name: "Sprocket", qty: "12", price: "250", gstRate: "18", stockItem: sprocket.id, sourceLine: qtSprocket },
    { name: "Fitting", qty: "1", price: "500", gstRate: "18", sourceLine: qtFitting },
  ], { gst: "local", reference: "CUST-PO-77" });
  expect([so.sourceId, await state(qt.id)]).toEqual([qt.id, "Accepted"]);
  const [soSprocket, soFitting] = await lineIds(so.id);

  // 8 go out on a delivery note; the invoice bills them and the fitting straight from the order.
  const dn = await doc("DELIVERY_NOTE", ar, "2026-12-20", [{ name: "Sprocket", qty: "8", price: "250", gstRate: "18", stockItem: sprocket.id, sourceLine: soSprocket }], { gst: "local" });
  expect([dn.number, await state(so.id), await onHand()]).toEqual(["DC/26-27/0001", "Partly delivered", "22"]);
  await expect(doc("DELIVERY_NOTE", ar, "2026-12-20", [{ name: "Sprocket", qty: "5", price: "250", stockItem: sprocket.id, sourceLine: soSprocket }])).rejects.toThrow(/only 4 NOS of Sprocket are left on SO\/26-27\/0001/);
  const [dnLine] = await lineIds(dn.id);
  await expect(bill(ap, office, "2026-12-21", [{ name: "Sprocket", qty: "8", price: "250", stockItem: sprocket.id, sourceLine: dnLine }], "X-1")).rejects.toThrow(/supplier bill can't be made from delivery note/);
  const inv = await bill(ar, sales, "2026-12-21", [{ name: "Sprocket", qty: "8", price: "250", stockItem: sprocket.id, sourceLine: dnLine }, { name: "Fitting", qty: "1", price: "500", sourceLine: soFitting }]);
  expect([await state(dn.id), await state(so.id), await onHand()]).toEqual(["Invoiced", "Partly delivered", "22"]);
  const order = (await trade.loadTradeDocument(ctx, so.id, "2026-12-31"))!;
  expect(order.lines.map((l) => [l.taken.toFixed(0), l.left.toFixed(0)])).toEqual([["8", "4"], ["1", "0"]]);
  expect(order.followers.docs.map((d) => d.number)).toEqual([dn.number]);
  expect(order.followers.invoices.map((t) => t.id)).toEqual([inv.id]);
  expect((await loadInvoiceDocument(ctx, inv.id))!.sources.map((d) => d.number)).toEqual([so.number, dn.number]);
  const prefill = await trade.prefillFrom(ctx, so.id, "DELIVERY_NOTE");
  expect(prefill && "prefill" in prefill && prefill.prefill.lines.map((l) => [l.name, l.qty])).toEqual([["Sprocket", "4"]]);
  expect(await trade.prefillFrom(ctx, dn.id, "SALES")).toEqual({ problem: `Everything on delivery note ${dn.number} has already been taken forward.` });

  // Reversing the invoice reopens the note without moving stock; cancelling the note brings the stock back.
  await expect(trade.cancelTradeDocument(ctx, dn.id, "Refused")).rejects.toThrow(/was made from it/);
  await m.txns.reverseTransaction(ctx, inv.id, "Wrong price", "2026-12-22");
  expect([await state(dn.id), await onHand()]).toEqual(["To invoice", "22"]);
  await trade.cancelTradeDocument(ctx, dn.id, "Customer refused delivery");
  expect([await state(dn.id), await state(so.id), await onHand()]).toEqual(["Cancelled", "Pending", "30"]);
  const ledger = (await stock.itemLedger(ws, sprocket.id, "2026-12-01", "2026-12-31"))!;
  expect(ledger.rows.map((r) => [r.ref?.label, r.ref?.number, r.inValue])).toEqual([["Receipt note", grn.number, "3000.00"]]);
  expect((await m.reports.balanceSheet(ws, "2026-12-31")).balanced).toBe(true);
});

it("TDS and TCS: bills deduct TDS past the limits, sales collect TCS, customers' TDS settles invoices, and challans clear the payable", async () => {
  const { randomUUID } = await import("node:crypto");
  const { saveBill } = await import("@/lib/accounting/billing");
  const { loadInvoiceDocument } = await import("@/lib/accounting/invoice-document");
  const tds = await import("@/lib/accounting/tds");
  const ws = S.wsB;
  const ctx = await ctxFor(S.adminB, ws);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code } })).id;
  const [sales, office, bank, input, output] = await Promise.all(["INC-SALES", "EXP-OFFICE", "BANK-PRIMARY", "TAX-INPUT", "TAX-OUTPUT"].map(idFor));
  const party = (code: string, name: string, kind: "DEBTOR" | "CREDITOR", extra: { pan?: string; gstin?: string }) =>
    m.prisma.account.create({ data: { workspaceId: ws, code, name, type: kind === "DEBTOR" ? "ASSET" : "LIABILITY", subtype: kind === "DEBTOR" ? "RECEIVABLE" : "PAYABLE", partyType: kind, ...extra } });
  const builder = await party("SUP-BUILD", "Kumar Builders", "CREDITOR", { pan: "AABCK1234F" });
  const scrapBuyer = await party("CUS-SCRAP", "Metro Scrap Traders", "DEBTOR", { gstin: "29AAACB5678K1Z6" });
  const sections = await tds.listSections(ws);
  const contractors = sections.find((s) => s.oldSection === "194C")!;
  const scrap = sections.find((s) => s.name === "Scrap")!;
  const professional = sections.find((s) => s.name === "Professional fees")!;
  expect(sections.length).toBe(16);
  const balance = async (accountId: string) => {
    const sum = await m.prisma.journalLine.aggregate({ where: { accountId }, _sum: { debit: true, credit: true } });
    return sum._sum.credit!.minus(sum._sum.debit!).toFixed(2);
  };
  type BillInput = Parameters<typeof saveBill>[1];
  const save = (input: Partial<BillInput>) =>
    saveBill(ctx, { party: builder.id, account: office, date: "2026-11-10", due: "2026-12-31", payment: false, taxAccount: "", rate: "0", reference: "", gst: "none", items: [], requestId: randomUUID(), ...input });
  const work = (reference: string, price: string, date: string, extra: Partial<BillInput> = {}) => save({ reference, date, items: [{ name: "Civil work", qty: "1", price }], tdsSection: contractors.id, ...extra });
  const entryOf = (transactionId: string) => m.prisma.tdsEntry.findFirstOrThrow({ where: { transactionId } });
  const owed = async (transactionId: string) => (await m.prisma.billAllocation.findFirstOrThrow({ where: { transactionId } })).amount.toFixed(2);

  // Two contractor bills stay under both limits; the third, with GST, takes the year past ₹1 lakh and catches them up.
  const b1 = await work("KB-1", "25000", "2026-11-10");
  const b2 = await work("KB-2", "28000", "2026-11-20");
  expect([(await entryOf(b1.id)).note, (await entryOf(b2.id)).amount.toFixed(2), await owed(b2.id)]).toEqual(["BELOW_THRESHOLD", "0.00", "28000.00"]);
  const b3 = await work("KB-3", "50000", "2026-11-25", { gst: "local", taxAccount: input, items: [{ name: "Civil work", qty: "1", price: "50000", gstRate: "18" }] });
  const e3 = await entryOf(b3.id);
  expect([e3.base.toFixed(2), e3.taxable.toFixed(2), e3.rate.toFixed(3), e3.amount.toFixed(2), e3.pan]).toEqual(["50000.00", "103000.00", "2.000", "2060.00", "AABCK1234F"]);
  expect(await owed(b3.id)).toBe("56940.00");
  const b4 = await work("KB-4", "10000", "2026-12-02");
  expect((await entryOf(b4.id)).amount.toFixed(2)).toBe("200.00");
  const payable = (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "TDS-PAYABLE" } })).id;
  expect(await balance(payable)).toBe("2260.00");
  await expect(work("KB-5", "1000", "2026-12-03", { tdsRate: "5" })).rejects.toThrow(/can't be more than 2%/);
  await expect(save({ reference: "KB-6", items: [{ name: "x", qty: "1", price: "1000" }], tdsSection: scrap.id })).rejects.toThrow(/Choose one of your TDS sections/);
  // A lower-deduction certificate.
  const prof = await save({ reference: "CA-1", date: "2026-12-04", items: [{ name: "Audit", qty: "1", price: "80000" }], tdsSection: professional.id, tdsRate: "2" });
  expect([(await entryOf(prof.id)).amount.toFixed(2), (await entryOf(prof.id)).note]).toEqual(["1600.00", "LOWER"]);

  // The quarter's view: November's TDS is overdue on 21 December.
  const q3 = await tds.tdsOverview(ws, "TDS", "2026-Q3", "2026-12-21");
  expect(q3.rows.map((r) => [r.reference, r.state])).toEqual([["KB-1", "below"], ["KB-2", "below"], ["KB-3", "overdue"], ["KB-4", "due"], ["CA-1", "due"]]);
  expect([q3.totals.amount, q3.totals.open, q3.totals.overdue, q3.totals.overdueCount]).toEqual(["3860.00", "3860.00", "2060.00", 1]);

  // One challan for the contractor TDS, with interest for November's late deposit.
  const deposit = (entries: string[], extra: Partial<Parameters<typeof tds.recordChallan>[1]> = {}) =>
    tds.recordChallan(ctx, { kind: "TDS", section: contractors.id, entries, date: "2026-12-22", account: bank, bsr: "0510308", serial: "00421", interest: "62", requestId: randomUUID(), ...extra });
  await expect(deposit([e3.id, (await entryOf(prof.id)).id])).rejects.toThrow(/aren't TDS under 194C/);
  await expect(deposit([(await entryOf(b1.id)).id])).rejects.toThrow(/Nothing was deducted/);
  await expect(deposit([e3.id], { date: "2026-11-20" })).rejects.toThrow(/before Kumar Builders's KB-3/);
  const challanTxn = await deposit([e3.id, (await entryOf(b4.id)).id]);
  expect(await balance(payable)).toBe("1600.00");
  expect(await balance((await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "TDS-INTEREST" } })).id)).toBe("-62.00");
  await expect(deposit([e3.id])).rejects.toThrow(/already deposited with challan 00421/);
  const after = await tds.tdsOverview(ws, "TDS", "2026-Q3", "2026-12-22");
  expect([after.totals.deposited, after.totals.open, after.challans.map((c) => [c.serial, c.tax, c.interest])]).toEqual(["2260.00", "1600.00", [["00421", "2260.00", "62.00"]]]);
  await expect(m.txns.reverseTransaction(ctx, b3.id, "Wrong bill", "2026-12-23")).rejects.toThrow(/deposited with challan 00421/);
  const csv = await tds.returnCsv(ws, "TDS", "2026-Q3", "2026-12-22");
  expect(csv.split("\r\n")[1]).toBe("1,393(1),194C,,AABCK1234F,Kumar Builders,25/11/2026,103000.00,2,2060.00,25/11/2026,,0510308,22/12/2026,00421,KB-3");
  expect(csv).toContain(",CA-1");
  expect(csv).not.toContain("KB-1");

  // Reversing the deposit makes the TDS due again.
  await m.txns.reverseTransaction(ctx, challanTxn.id, "Bank returned the challan", "2026-12-23");
  expect((await tds.tdsOverview(ws, "TDS", "2026-Q3", "2026-12-23")).totals.open).toBe("3860.00");

  // TCS on a scrap sale is worked out on the value including GST and added to what the customer owes.
  const inv = await saveBill(ctx, {
    party: scrapBuyer.id, account: sales, date: "2026-12-10", due: "2026-12-31", payment: false, taxAccount: output, rate: "18", reference: "", gst: "interstate",
    items: [{ name: "MS scrap", qty: "1", price: "100000", gstRate: "18" }], tdsSection: scrap.id, requestId: randomUUID(),
  });
  const tcs = await entryOf(inv.id);
  expect([tcs.kind, tcs.base.toFixed(2), tcs.amount.toFixed(2), tcs.pan]).toEqual(["TCS", "118000.00", "2360.00", "AAACB5678K"]);
  expect(await owed(inv.id)).toBe("120360.00");
  const printed = (await loadInvoiceDocument(ctx, inv.id))!;
  expect([printed.totals.total, printed.tcs]).toEqual(["120360.00", { rate: "2", amount: "2360.00", section: "206C(1)" }]);
  expect(await balance((await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "TCS-PAYABLE" } })).id)).toBe("2360.00");

  // The customer pays ₹1,17,000 and deducts ₹3,360 TDS: the invoice is settled in full.
  const receipt = (price: string, customerTds: string, partyId = scrapBuyer.id, reference = inv.invoiceNumber!) =>
    saveBill(ctx, { party: partyId, account: bank, date: "2026-12-20", due: "", payment: true, taxAccount: "", rate: "0", reference, gst: "none", items: [{ name: "Payment", qty: "1", price }], customerTds, customerTdsSection: professional.id, requestId: randomUUID() });
  await expect(receipt("118000", "3360")).rejects.toThrow(/exceeds the open balance/);
  await expect(receipt("1000", "10", builder.id, "KB-2")).rejects.toThrow(/TDS is deducted on supplier bills/);
  const paid = await receipt("117000", "3360");
  expect([await owed(paid.id), (await entryOf(paid.id)).kind, (await entryOf(paid.id)).amount.toFixed(2)]).toEqual(["120360.00", "TDS_BY_CUSTOMER", "3360.00"]);
  expect(await balance((await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "TDS-RECEIVABLE" } })).id)).toBe("-3360.00");
  const byCustomers = await tds.tdsOverview(ws, "TDS_BY_CUSTOMER", "2026-Q3", "2026-12-21");
  expect(byCustomers.rows.map((r) => [r.partyName, r.amount, r.section, r.state])).toEqual([["Metro Scrap Traders", "3360.00", "194J", "claim"]]);
  expect((await m.reports.balanceSheet(ws, "2026-12-31")).balanced).toBe(true);
});

it("GSTR-2B, e-invoices and e-way bills: imports 2B and matches it to bills, then records an IRN and an e-way bill on a sales invoice", async () => {
  const { randomUUID } = await import("node:crypto");
  const { validGstin } = await import("@/lib/accounting/gst-india");
  const { saveBill } = await import("@/lib/accounting/billing");
  const { loadInvoiceDocument } = await import("@/lib/accounting/invoice-document");
  const g2b = await import("@/lib/accounting/gstr2b");
  const edocs = await import("@/lib/accounting/e-documents");
  const ws = S.wsB;
  const ctx = await ctxFor(S.adminB, ws);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code } })).id;
  const [sales, office, input, output] = await Promise.all(["INC-SALES", "EXP-OFFICE", "TAX-INPUT", "TAX-OUTPUT"].map(idFor));
  const gstin = (first14: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => first14 + c).find(validGstin)!;
  const [ours, supplierGstin, otherGstin, buyerGstin] = [gstin("33EEEEE4444E1Z"), gstin("27FFFFF5555F1Z"), gstin("33GGGGG6666G1Z"), gstin("29HHHHH7777H1Z")];
  const reg = await m.prisma.gstRegistration.create({ data: { id: randomUUID(), workspaceId: ws, gstin: ours, legalName: "Workspace B Traders", constitution: "Partnership" } });
  await m.prisma.invoiceProfile.upsert({ where: { workspaceId: ws }, create: { workspaceId: ws, address: "12 Anna Salai\nTeynampet, Chennai 600018" }, update: { address: "12 Anna Salai\nTeynampet, Chennai 600018" } });
  const ledger = (code: string, name: string, kind: "DEBTOR" | "CREDITOR", g: string, address?: string) =>
    m.prisma.account.create({ data: { workspaceId: ws, code, name, type: kind === "DEBTOR" ? "ASSET" : "LIABILITY", subtype: kind === "DEBTOR" ? "RECEIVABLE" : "PAYABLE", partyType: kind, gstin: g, address } });
  const supplier = await ledger("SUP-2B", "Pune Components", "CREDITOR", supplierGstin);
  const other = await ledger("SUP-2B2", "Madurai Paper", "CREDITOR", otherGstin);
  const buyer = await ledger("CUS-EINV", "Bengaluru Electronics", "DEBTOR", buyerGstin, "45 MG Road, Bengaluru - 560001");
  const bill = (party: string, reference: string, date: string, price: string, gst: "local" | "interstate" = "interstate") =>
    saveBill(ctx, { party, account: office, date, due: "2026-12-31", payment: false, taxAccount: input, rate: "18", reference, gst, registration: reg.id, items: [{ name: "Parts", qty: "1", price, gstRate: "18" }], requestId: randomUUID() });
  const b1 = await bill(supplier.id, "PC/0101", "2026-11-04", "10000");
  const b2 = await bill(supplier.id, "PC/0102", "2026-11-12", "5000");
  const b3 = await bill(supplier.id, "OUR-77", "2026-11-20", "2000");
  const b4 = await bill(other.id, "MP-9", "2026-11-25", "3000", "local");

  const statement = {
    data: {
      gstin: ours, rtnprd: "112026", gendt: "14-12-2026",
      docdata: {
        b2b: [{
          ctin: supplierGstin, trdnm: "Pune Components", supprd: "112026",
          inv: [
            { inum: "PC-101", dt: "04-11-2026", val: 11800, pos: "33", rev: "N", itcavl: "Y", txval: 10000, igst: 1800, cgst: 0, sgst: 0, cess: 0 },
            { inum: "PC-102", dt: "12-11-2026", val: 5950, pos: "33", rev: "N", itcavl: "Y", txval: 5000, igst: 950, cgst: 0, sgst: 0, cess: 0 },
            { inum: "PC-103", dt: "21-11-2026", val: 2360, pos: "33", rev: "N", itcavl: "Y", txval: 2000, igst: 360, cgst: 0, sgst: 0, cess: 0 },
            { inum: "PC-104", dt: "28-11-2026", val: 1180, pos: "33", rev: "N", itcavl: "Y", txval: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0 },
          ],
        }],
      },
    },
  };
  const upload = (body: unknown, registrationId = reg.id) => g2b.importGstr2b(ctx, { registrationId, fileName: "2b.json", text: JSON.stringify(body) });
  await expect(g2b.importGstr2b(ctx, { registrationId: reg.id, fileName: "x.json", text: "not json" })).rejects.toThrow(/isn't valid JSON/);
  await expect(upload({ data: { ...statement.data, gstin: otherGstin } })).rejects.toThrow(/is for .* not /);
  const imported = await upload(statement);
  expect([imported.period, imported.rowCount]).toEqual(["2026-11", 4]);

  const view = await g2b.gstr2bView(ws, reg.id, "2026-11");
  expect(view.results.map((r) => [r.row.number, r.state, r.book?.id ?? null])).toEqual([
    ["PC-101", "matched", b1.id],
    ["PC-102", "differs", b2.id],
    ["PC-103", "probable", b3.id],
    ["PC-104", "missing", null],
  ]);
  expect(view.results[1].taxDiff).toBe("50.00");
  expect(view.notIn2b.map((b) => b.id)).toEqual([b4.id]);
  expect(view.summary).toMatchObject({ itcIn2b: "3290.00", itcMatched: "1800.00", itcNotBooked: "180.00", itcWaiting: "540.00" });

  // Matching by hand survives importing the month again.
  const probable = view.results[2].row.id;
  await expect(g2b.linkGstr2bRow(ctx, probable, b4.id)).rejects.toThrow(/is from/);
  await g2b.linkGstr2bRow(ctx, probable, b3.id);
  await upload(statement);
  const again = await g2b.gstr2bView(ws, reg.id, "2026-11");
  expect(again.results.map((r) => r.state)).toEqual(["matched", "differs", "matched", "missing"]);
  expect(await m.prisma.gstr2bImport.count({ where: { workspaceId: ws } })).toBe(1);

  // A B2B sale with goods over ₹50,000: the e-invoice file, the IRN, then the e-way bill.
  const sale = await saveBill(ctx, {
    party: buyer.id, account: sales, date: "2026-12-05", due: "2026-12-31", payment: false, taxAccount: output, rate: "0", reference: "", gst: "interstate", registration: reg.id, place: "29",
    items: [{ name: "Laptop", qty: "2", price: "30000", hsn: "8471", unit: "NOS", discount: "", gstRate: "18" }], requestId: randomUUID(),
  });
  const list = await edocs.eInvoiceList(ctx, reg.id, "2026-12");
  expect(list.map((d) => [d.doc.id, d.problems])).toEqual([[sale.id, []]]);
  const file = await edocs.portalFile(ctx, "einvoice", [sale.id]);
  const [einv] = file.body as { DocDtls: { No: string }; ValDtls: { TotInvVal: number }; BuyerDtls: { Pin: number } }[];
  expect([einv.DocDtls.No, einv.ValDtls.TotInvVal, einv.BuyerDtls.Pin]).toEqual([sale.invoiceNumber, 70800, 560001]);
  await expect(edocs.portalFile(ctx, "ewaybill", [sale.id])).rejects.toThrow(/Enter the transport details/);

  const irn = "a".repeat(63) + "1";
  await expect(edocs.saveEDocument(ctx, sale.id, { part: "irn", irn: "short", ackNo: "1", ackDate: "2026-12-05T10:00" })).rejects.toThrow();
  await edocs.saveEDocument(ctx, sale.id, { part: "irn", irn, ackNo: "112610012345678", ackDate: "2026-12-05T10:30", signedQr: "eyJhbGciOi.signed.token" });
  await edocs.saveEDocument(ctx, sale.id, { part: "transport", transMode: "1", distance: 350, vehicleNo: "tn 01 ab 1234", vehicleType: "R" });
  const ewb = await edocs.portalFile(ctx, "ewaybill", [sale.id]);
  expect((ewb.body as { billLists: { vehicleNo: string; transDistance: string; totInvValue: number }[] }).billLists[0]).toMatchObject({ vehicleNo: "TN01AB1234", transDistance: "350", totInvValue: 70800 });
  await expect(edocs.saveEDocument(ctx, sale.id, { part: "ewb", ewbNo: "1234", ewbDate: "2026-12-05T11:00" })).rejects.toThrow();
  await edocs.saveEDocument(ctx, sale.id, { part: "ewb", ewbNo: "3410 1234 5678", ewbDate: "2026-12-05T11:00", ewbValidUntil: "2026-12-07T23:59" });
  const printed = (await loadInvoiceDocument(ctx, sale.id))!;
  expect(printed.eDocument).toMatchObject({ irn, ackNo: "112610012345678", ewbNo: "341012345678", irnCancelled: false });
  expect((await edocs.eInvoiceList(ctx, reg.id, "2026-12"))[0].irn).toBe(irn);
  expect((await edocs.eWayBillList(ctx, reg.id, "2026-12"))[0]).toMatchObject({ needed: true, ewbNo: "341012345678", problems: [] });
  // The same IRN can't go on two invoices.
  const second = await saveBill(ctx, { party: buyer.id, account: sales, date: "2026-12-06", due: "2026-12-31", payment: false, taxAccount: output, rate: "0", reference: "", gst: "interstate", registration: reg.id, place: "29", items: [{ name: "Mouse", qty: "1", price: "500", hsn: "8471", unit: "NOS", discount: "", gstRate: "18" }], requestId: randomUUID() });
  await expect(edocs.saveEDocument(ctx, second.id, { part: "irn", irn, ackNo: "2", ackDate: "2026-12-06T10:00" })).rejects.toThrow(/already recorded/);
  expect((await m.reports.balanceSheet(ws, "2026-12-31")).balanced).toBe(true);
});

it("year-end closing: checks the year, books depreciation, transfers the profit to capital, closes and reopens it", async () => {
  const ye = await import("@/lib/accounting/year-end");
  const ws = S.wsB;
  const ctx = await ctxFor(S.adminB, ws);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code } })).id;
  const [bank, sales, rent, owner] = await Promise.all(["BANK-PRIMARY", "INC-SALES", "EXP-RENT", "CAPITAL"].map(idFor));
  const ledger = (code: string, name: string, type: "ASSET" | "EQUITY", subtype: string) => m.prisma.account.create({ data: { workspaceId: ws, code, name, type, subtype } });
  const computers = await ledger("FA-COMP", "Computers", "ASSET", "FIXED_ASSET");
  const furniture = await ledger("FA-FURN", "Furniture", "ASSET", "FIXED_ASSET");
  const partner = await ledger("CAP-B", "Partner B Capital", "EQUITY", "CAPITAL");
  const drawings = await ledger("DRAW-A", "Partner A Drawings", "EQUITY", "DRAWINGS");
  const journal = (date: string, description: string, dr: string, cr: string, amount: string, intent: "post" | "draft" = "post") =>
    m.txns.createTransaction(ctx, { type: "JOURNAL", date, description, lines: [{ accountId: dr, debit: amount, credit: "0" }, { accountId: cr, debit: "0", credit: amount }] }, { source: "MANUAL", intent });
  expect((await ye.yearEndView(ctx, 2025)).profit).toBe("0.00");
  await journal("2025-04-10", "Laptops", computers.id, bank, "100000");
  await journal("2025-11-15", "Office chairs", furniture.id, bank, "40000"); // used under 180 days: half rate
  await journal("2025-06-01", "Sales", bank, sales, "300000");
  await journal("2025-08-01", "Rent", rent, bank, "60000");
  await journal("2025-09-01", "Partner A took cash", drawings.id, bank, "10000");
  const draft = await journal("2026-02-01", "Rent for February", rent, bank, "1000", "draft");

  const view = await ye.yearEndView(ctx, 2025);
  expect(view.year).toMatchObject({ from: "2025-04-01", to: "2026-03-31", label: "FY 2025-26" });
  expect(view.profit).toBe("240000.00");
  expect(view.checks.find((c) => c.key === "unposted")?.state).toBe("block");
  expect(view.status.blockers.join(" ")).toMatch(/Post, approve or delete/);
  expect(view.depreciation.rows.map((r) => [r.name, r.rate, r.amount])).toEqual([["Computers", "40", "40000.00"], ["Furniture", "10", "2000.00"]]);
  expect(view.transfer.drawings).toEqual([{ id: drawings.id, name: "Partner A Drawings", amount: "10000.00" }]);

  // Depreciation: one journal on 31 March, and the rates are kept.
  const dep = await ye.postDepreciation(ctx, 2025, { rows: [{ accountId: computers.id, rate: "40", amount: "40000" }, { accountId: furniture.id, rate: "10", amount: "2000" }] });
  expect([dep.status, dep.date.toISOString().slice(0, 10), dep.isAdjustment]).toEqual(["POSTED", "2026-03-31", true]);
  expect((await m.prisma.account.findUniqueOrThrow({ where: { id: computers.id } })).depreciationRate?.toString()).toBe("40");
  await expect(ye.postDepreciation(ctx, 2025, { rows: [{ accountId: computers.id, rate: "40", amount: "1" }] })).rejects.toThrow(/already booked/);
  await expect(ye.postDepreciation(ctx, 2026, { rows: [{ accountId: computers.id, rate: "40", amount: "999999" }] })).rejects.toThrow(/book value/);
  const afterDep = await ye.yearEndView(ctx, 2025);
  expect([afterDep.profit, afterDep.checks.find((c) => c.key === "depreciation")?.state]).toEqual(["198000.00", "ok"]);

  // Profit to the partners 60:40, drawings into Partner A's capital.
  await expect(ye.postTransfer(ctx, 2025, { shares: [{ accountId: owner, percent: "60" }, { accountId: partner.id, percent: "30" }], drawings: [] })).rejects.toThrow(/add up to 100/);
  await expect(ye.postTransfer(ctx, 2025, { shares: [{ accountId: drawings.id, percent: "100" }], drawings: [] })).rejects.toThrow(/capital or reserve/);
  const transfer = async () => ye.postTransfer(ctx, 2025, { shares: [{ accountId: owner, percent: "60" }, { accountId: partner.id, percent: "40" }], drawings: [{ accountId: drawings.id, capitalId: owner }] });
  const t1 = await transfer();
  const lines = await m.prisma.journalLine.findMany({ where: { journalEntryId: t1.journalEntryId! }, include: { account: true }, orderBy: { lineNo: "asc" } });
  expect(lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([
    ["RETAINED", "198000.00", "0.00"], ["CAPITAL", "0.00", "118800.00"], ["CAP-B", "0.00", "79200.00"], ["CAPITAL", "10000.00", "0.00"], ["DRAW-A", "0.00", "10000.00"],
  ]);
  await expect(transfer()).rejects.toThrow(/already transferred/);

  // The balance sheet shows the profit and loss account moved to capital, and nothing brought forward next year.
  const march = await m.reports.balanceSheet(ws, "2026-03-31");
  expect([march.balanced, march.earnings.profit, march.earnings.transferred, march.earnings.wholeYear]).toEqual([true, "198000.00", "-198000.00", true]);
  expect(march.equity.find((r) => r.code === "CAP-B")?.amount).toBe("79200.00");
  expect(march.equity.some((r) => r.code === "RETAINED")).toBe(false);
  const april = await m.reports.balanceSheet(ws, "2026-04-30");
  expect([april.balanced, april.earnings.year, april.earnings.broughtForward]).toEqual([true, "FY 2026-27", "0.00"]);

  // Closing waits for the draft; posting it changes the profit, so the transfer has to be redone.
  await expect(ye.closeYear(ctx, 2025, "")).rejects.toThrow(/Post, approve or delete/);
  await m.txns.postTransaction(ctx, draft.id);
  await expect(ye.closeYear(ctx, 2025, "")).rejects.toThrow(/profit has changed/);
  await m.txns.reverseTransaction(ctx, t1.id, "Profit changed", "2026-03-31");
  await transfer();
  await expect(ye.closeYear(ctx, 2026, "")).rejects.toThrow(/ends on/);
  await ye.closeYear(ctx, 2025, "Audited");
  const settings = () => m.prisma.workspaceSettings.findUniqueOrThrow({ where: { workspaceId: ws } });
  expect((await settings()).closedThrough?.toISOString().slice(0, 10)).toBe("2026-03-31");
  expect(await m.prisma.yearEnd.findFirstOrThrow({ where: { workspaceId: ws }, select: { status: true, profit: true } })).toMatchObject({ status: "CLOSED" });
  expect((await ye.yearEndView(ctx, 2025)).status).toMatchObject({ closed: true, closedProfit: "197000.00" });
  await expect(journal("2026-03-20", "Late bill", rent, bank, "500")).rejects.toThrow(/closed through 2026-03-31/);
  await expect(ye.closeYear(ctx, 2025, "")).rejects.toThrow(/already closed/);

  // Reopening puts the lock back where it was.
  await expect(ye.reopenYear(ctx, 2025, " ")).rejects.toThrow(/reason/);
  await ye.reopenYear(ctx, 2025, "Auditor's adjustment");
  expect((await settings()).closedThrough).toBeNull();
  expect((await ye.yearEndView(ctx, 2025)).status.closed).toBe(false);
  await ye.closeYear(ctx, 2025, "");
  await ye.reopenYear(ctx, 2025, "Leave it open for the other tests");
  expect((await m.reports.balanceSheet(ws, "2026-12-31")).balanced).toBe(true);
});

it("payroll: employees, a monthly pay run with PF, ESI and PT, posting, payments, files, reversal and approval", async () => {
  const pr = await import("@/lib/accounting/payroll");
  const ws = S.wsB;
  const ctx = await ctxFor(S.adminB, ws);
  const bank = (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "BANK-PRIMARY" } })).id;
  const components = await pr.listComponents(ws);
  expect(components.map((c) => c.name)).toEqual(["Basic", "Dearness Allowance", "House Rent Allowance", "Conveyance Allowance", "Special Allowance", "Overtime", "Bonus and incentive", "Salary advance recovery"]);
  const comp = (name: string) => components.find((c) => c.name === name)!.id;

  // Karnataka professional tax: ₹200 a month from ₹25,000, ₹300 in February.
  const pt = pr.defaultPt("29")!.table;
  await pr.saveSettings(ctx, {
    ptState: "29", ptPeriod: "MONTH", ptMonths: [], ptRows: pt.rows.map((r) => ({ from: r.from, amount: r.amount, feb: r.feb ?? "", women: false })),
    pfCeiling: "25000", wageRule50: true, pfAdminRate: "0.5", edliRate: "0.5", esiCeiling: "21000", esiEmployeeRate: "0.75", esiEmployerRate: "3.25", pfCode: "KNBNG0012345000", esiCode: "",
  });

  const person = (over: Partial<import("zod").input<typeof pr.employeeInput>>) => ({
    code: "", name: "", designation: "", department: "", gender: "" as const, dateOfBirth: "", joinDate: "2025-01-01", leaveDate: "", pan: "", uan: "", esiNumber: "", bankName: "", ifsc: "", accountLast4: "",
    pf: true, pfFullWages: false, eps: true, esi: false, pt: true, isActive: true, salary: [], ...over,
  });
  const meena = await pr.saveEmployee(ctx, person({ name: "Meena K", pan: "abcpk1234q", uan: "101010101010", salary: [{ componentId: comp("Basic"), amount: "20000" }, { componentId: comp("House Rent Allowance"), amount: "10000" }, { componentId: comp("Special Allowance"), amount: "10000" }] }));
  const ravi = await pr.saveEmployee(ctx, person({ name: "Ravi T", joinDate: "2026-10-16", uan: "202020202020", esiNumber: "3101234567", esi: true, salary: [{ componentId: comp("Basic"), amount: "12000" }, { componentId: comp("House Rent Allowance"), amount: "4000" }] }));
  expect([meena.code, meena.pan, ravi.code]).toEqual(["EMP-001", "ABCPK1234Q", "EMP-002"]);
  await expect(pr.saveEmployee(ctx, person({ name: "Bad PAN", pan: "12345" }))).rejects.toThrow();
  await expect(pr.saveEmployee(ctx, person({ name: "Twin", code: "emp-001" }))).rejects.toThrow(/already used by Meena K/);
  await expect(pr.saveEmployee(ctx, person({ name: "Time traveller", joinDate: "2026-05-01", leaveDate: "2026-04-01" }))).rejects.toThrow(/before the joining date/);

  // October: Ravi joined on the 16th, so he is paid for 16 of 31 days.
  await expect(pr.startPayRun(ctx, "2099-01")).rejects.toThrow(/this month or earlier/);
  const oct = await pr.startPayRun(ctx, "2026-10");
  await expect(pr.startPayRun(ctx, "2026-10")).rejects.toThrow(/already a pay run for October 2026/);
  let view = (await pr.payRunView(ctx, oct.id))!;
  const line = (name: string) => view.lines.find((l) => l.name === name)!;
  expect([line("Meena K").gross, line("Meena K").pfEmployee, line("Meena K").pt, line("Meena K").tds, line("Meena K").net]).toEqual(["40000.00", "2400.00", "200.00", "0.00", "37400.00"]);
  expect([line("Ravi T").paidDays, line("Ravi T").gross, line("Ravi T").pfEmployee, line("Ravi T").esiEmployee, line("Ravi T").employerEsi, line("Ravi T").pt]).toEqual(["16", "8259.00", "743.00", "62.00", "269.00", "0.00"]);
  expect(view.status).toBe("DRAFT");

  // A day without pay, overtime and an advance recovered for Meena.
  const meenaLine = line("Meena K").id;
  await expect(pr.updateLine(ctx, oct.id, meenaLine, { lop: "32", tds: "", variable: {} })).rejects.toThrow(/31 days/);
  await pr.updateLine(ctx, oct.id, meenaLine, { lop: "1", tds: "", variable: { [comp("Overtime")]: "2000", [comp("Salary advance recovery")]: "5000" } });
  view = (await pr.payRunView(ctx, oct.id))!;
  // 30/31 of each component, to the rupee: 19,355 + 9,677 + 9,677, plus 2,000 overtime.
  expect([line("Meena K").paidDays, line("Meena K").gross, line("Meena K").other]).toEqual(["30", "40709.00", "5000.00"]);

  // Posting: one balanced journal with what is owed for PF, ESI, PT and the net pay.
  await expect(pr.postRun(ctx, oct.id, { date: "2026-09-30" })).rejects.toThrow(/on or after/);
  await expect(pr.postRun(ctx, oct.id, { date: "2099-01-01" })).rejects.toThrow(/future/);
  const posted = await pr.postRun(ctx, oct.id, { date: "2026-10-31" });
  expect(posted.status).toBe("POSTED");
  const jl = await m.prisma.journalLine.findMany({ where: { journalEntryId: posted.journalEntryId! }, include: { account: true } });
  const by = (code: string) => jl.filter((l) => l.account.code === code).reduce((s, l) => s + Number(l.credit) - Number(l.debit), 0);
  expect(jl.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0)).toBeCloseTo(0, 2);
  view = (await pr.payRunView(ctx, oct.id))!;
  expect(view.status).toBe("POSTED");
  expect(by("EXP-SALARY")).toBe(-Number(view.totals.gross));
  expect(by("SALARY-PAYABLE")).toBe(Number(view.totals.net));
  expect(by("PF-PAYABLE")).toBe(Number(view.totals.pf));
  expect(by("PT-PAYABLE")).toBe(200);
  expect(by("SALARY-ADVANCE")).toBe(5000);
  expect(by("ESI-PAYABLE")).toBe(62 + 269);
  expect(view.totals.pfAdmin).toBe("500.00"); // the ₹500 minimum
  await expect(pr.updateLine(ctx, oct.id, meenaLine, { lop: "0", tds: "", variable: {} })).rejects.toThrow(/posted/);

  // Payments: no more than what is left.
  await expect(pr.recordPayment(ctx, oct.id, { head: "NET", accountId: bank, date: "2026-11-01", amount: "999999" })).rejects.toThrow(/left to pay/);
  await expect(pr.recordPayment(ctx, oct.id, { head: "NET", accountId: comp("Basic"), date: "2026-11-01", amount: "1" })).rejects.toThrow(/bank or cash/);
  await pr.recordPayment(ctx, oct.id, { head: "NET", accountId: bank, date: "2026-11-01", amount: view.totals.net });
  await pr.recordPayment(ctx, oct.id, { head: "PF", accountId: bank, date: "2026-11-14", amount: "1000", reference: "TRRN 1" });
  view = (await pr.payRunView(ctx, oct.id))!;
  const head = (h: string) => view.heads.find((x) => x.head === h)!;
  expect([head("NET").left, head("PF").paid, head("PF").dueDate, head("ESI").dueDate]).toEqual(["0.00", "1000.00", "2026-11-15", "2026-11-15"]);
  expect(Number(head("PF").left)).toBe(Number(view.totals.pf) - 1000);

  // Files.
  const ecr = (await pr.payRunFile(ctx, oct.id, "ecr"))!;
  expect(ecr.body.trim().split("\n")).toEqual([
    "101010101010#~#MEENA K#~#40709#~#20355#~#20355#~#20355#~#2443#~#1696#~#747#~#1#~#0",
    "202020202020#~#RAVI T#~#8259#~#6194#~#6194#~#6194#~#743#~#516#~#227#~#15#~#0",
  ]);
  expect((await pr.payRunFile(ctx, oct.id, "esi"))!.body).toContain("3101234567,Ravi T,16,8259,0,");
  expect((await pr.payRunFile(ctx, oct.id, "register"))!.body.split("\r\n")[0]).toMatch(/^Code,Name,Designation,Days,Paid days,Basic,House Rent Allowance,Special Allowance,Overtime,Salary advance recovery,Gross/);
  const slips = (await pr.payslips(ctx, oct.id))!;
  expect(slips.slips.find((s) => s.name === "Meena K")!.deductions.map((d) => d.name)).toEqual(["Provident fund", "Professional tax", "Salary advance recovery"]);

  // Reversing the salary journal opens the run again; it can be corrected and posted again.
  await m.txns.reverseTransaction(ctx, posted.id, "Wrong overtime", "2026-10-31");
  expect((await pr.payRunView(ctx, oct.id))!.status).toBe("DRAFT");
  await pr.updateLine(ctx, oct.id, meenaLine, { lop: "1", tds: "", variable: { [comp("Overtime")]: "1500", [comp("Salary advance recovery")]: "5000" } });
  await expect(pr.deleteRun(ctx, oct.id)).rejects.toThrow(/Payments are recorded/);
  await pr.postRun(ctx, oct.id, { date: "2026-10-31" });
  expect((await pr.payRunView(ctx, oct.id))!.status).toBe("POSTED");

  // November: Ravi's raise takes him over the ESI ceiling, but ESI continues to the end of the period (March).
  await pr.saveEmployee(ctx, person({ id: ravi.id, code: ravi.code, name: "Ravi T", joinDate: "2026-10-16", uan: "202020202020", esiNumber: "3101234567", esi: true, salary: [{ componentId: comp("Basic"), amount: "18000" }, { componentId: comp("House Rent Allowance"), amount: "6000" }] }));
  await m.prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { approvalThreshold: "10000.00" } });
  try {
    const limited = await ctxFor(S.adminB, ws);
    const nov = await pr.startPayRun(limited, "2026-11");
    const nv = (await pr.payRunView(limited, nov.id))!;
    expect(nv.lines.find((l) => l.name === "Ravi T")!.esiEmployee).toBe("180.00");
    // Over the approval limit, the salary entry waits for approval before anything can be paid.
    const t = await pr.postRun(limited, nov.id, { date: "2026-11-30" });
    expect([t.status, (await pr.payRunView(limited, nov.id))!.status]).toEqual(["PENDING_APPROVAL", "APPROVAL"]);
    await expect(pr.recordPayment(limited, nov.id, { head: "NET", accountId: bank, date: "2026-12-01", amount: "1" })).rejects.toThrow(/approved/);
    await m.txns.decideApproval(limited, t.id, "APPROVED", null, true);
    expect((await pr.payRunView(limited, nov.id))!.status).toBe("POSTED");
  } finally {
    await m.prisma.workspaceSettings.update({ where: { workspaceId: ws }, data: { approvalThreshold: null } });
  }

  // A draft with nothing paid can be deleted; the audit keeps who did what.
  const dec = await pr.startPayRun(ctx, "2026-12");
  await pr.deleteRun(ctx, dec.id);
  expect(await m.prisma.payRun.count({ where: { workspaceId: ws } })).toBe(2);
  const actions = (await m.prisma.auditEvent.findMany({ where: { workspaceId: ws, entityType: { in: ["PAY_RUN", "EMPLOYEE"] } }, select: { action: true } })).map((a) => a.action);
  expect(new Set(actions)).toEqual(new Set(["CREATED", "UPDATED", "PAY_RUN_STARTED", "PAYROLL_POSTED", "PAYROLL_PAID", "PAY_RUN_DELETED"]));
  expect((await m.reports.balanceSheet(ws, "2026-12-31")).balanced).toBe(true);
});

it("cheques, bank statements, interest and reminders: post-dated cheques, a bounce, statement matching and reconciliation, interest bills and reminder emails", async () => {
  const { randomUUID } = await import("node:crypto");
  const { saveBill } = await import("@/lib/accounting/billing");
  const chq = await import("@/lib/accounting/cheques");
  const bs = await import("@/lib/accounting/bank-statements");
  const intr = await import("@/lib/accounting/interest");
  const rem = await import("@/lib/accounting/reminders");
  const ws = S.wsB;
  const ctx = await ctxFor(S.adminB, ws);
  const idFor = async (code: string) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code } })).id;
  const [sales, bank, interestIncome] = await Promise.all(["INC-SALES", "BANK-PRIMARY", "INC-INTEREST"].map(idFor));
  const customer = await m.prisma.account.create({ data: { workspaceId: ws, code: "CUS-CHQ", name: "Chennai Traders", type: "ASSET", subtype: "RECEIVABLE", partyType: "DEBTOR", email: "pay@chennai.test", interestRate: "18" } });
  const supplier = await m.prisma.account.create({ data: { workspaceId: ws, code: "SUP-CHQ", name: "Madurai Supplies", type: "LIABILITY", subtype: "PAYABLE", partyType: "CREDITOR" } });
  const inv = await saveBill(ctx, { party: customer.id, account: sales, date: "2026-11-01", due: "2026-11-15", payment: false, taxAccount: "", rate: "0", reference: "", gst: "none", items: [{ name: "Goods", qty: "1", price: "50000" }], requestId: randomUUID() });
  const invNo = (await m.prisma.billAllocation.findFirstOrThrow({ where: { transactionId: inv.id, type: "NEW_REF" } })).refNo;
  const pending = async (refNo: string) => (await chq.partyBills(ws, customer.id, "2026-12-21")).find((b) => b.refNo === refNo)?.pending ?? "0.00";
  const cheque = (over: Partial<import("zod").input<typeof chq.chequeInput>>) =>
    chq.recordCheque(ctx, { direction: "RECEIVED", bankAccountId: bank, partyAccountId: customer.id, number: "123", chequeDate: "2026-12-05", onDate: "2026-11-20", amount: "31234.56", bills: [{ ref: invNo, amount: over.amount ?? "31234.56" }], ...over });

  // A post-dated cheque waits without an entry; a second one can't promise more than the bill has left.
  const pdc = await cheque({});
  expect([pdc.cheque.number, pdc.cheque.status, pdc.txn]).toEqual(["000123", "PDC", null]);
  await expect(cheque({ number: "124" })).rejects.toThrow(/other post-dated cheques for it already add up/);
  await expect(chq.bookCheque(ctx, pdc.cheque.id, "2026-12-04")).rejects.toThrow(/on or after that day/);
  const receipt = await chq.bookCheque(ctx, pdc.cheque.id, "2026-12-05");
  expect([receipt.status, receipt.voucherType, receipt.reference, await pending(invNo)]).toEqual(["POSTED", "RECEIPT", "Chq 000123", "18765.44"]);
  await expect(chq.bookCheque(ctx, pdc.cheque.id, "2026-12-05")).rejects.toThrow(/already in the books/);

  // Issued cheques: one number per bank account, and the cheque book suggests the leaf after the last used.
  const paid = await chq.recordCheque(ctx, { direction: "ISSUED", bankAccountId: bank, partyAccountId: supplier.id, number: "7", chequeDate: "2026-12-06", onDate: "2026-12-06", amount: "5123.45" });
  expect([paid.cheque.status, paid.txn?.voucherType]).toEqual(["ISSUED", "PAYMENT"]);
  await expect(chq.recordCheque(ctx, { direction: "ISSUED", bankAccountId: bank, partyAccountId: supplier.id, number: "000007", chequeDate: "2026-12-06", onDate: "2026-12-06", amount: "1" })).rejects.toThrow(/already issued to Madurai Supplies/);
  await chq.saveChequeBook(ctx, { accountId: bank, firstNumber: 1, lastNumber: 50, label: "" });
  await expect(chq.saveChequeBook(ctx, { accountId: bank, firstNumber: 40, lastNumber: 60, label: "" })).rejects.toThrow(/already in a cheque book/);
  expect((await chq.nextLeaves(ws))[bank]).toBe("000008");
  const later = await chq.recordCheque(ctx, { direction: "ISSUED", bankAccountId: bank, partyAccountId: supplier.id, number: "8", chequeDate: "2027-01-15", onDate: "2026-12-10", amount: "999" });
  await chq.cancelCheque(ctx, later.cheque.id, { date: "2026-12-11", reason: "Order cancelled" });
  expect((await m.prisma.cheque.findUniqueOrThrow({ where: { id: later.cheque.id } })).status).toBe("CANCELLED");

  // The customer's cheque bounces: the receipt is reversed, the bill is unpaid again and the bank's charge is billed to them.
  await chq.moveCheque(ctx, pdc.cheque.id, "DEPOSITED", "2026-12-05");
  const charge = await chq.bounceCheque(ctx, pdc.cheque.id, { date: "2026-12-08", reason: "Funds insufficient", charges: "345.67", chargeParty: true });
  expect([await pending(invNo), await pending("CHQ-RET/000123"), charge?.status]).toEqual(["50000.00", "345.67", "POSTED"]);
  expect((await m.prisma.transaction.findUniqueOrThrow({ where: { id: receipt.id } })).status).toBe("REVERSED");
  await expect(chq.bounceCheque(ctx, pdc.cheque.id, { date: "2026-12-08", reason: "Again", charges: "" })).rejects.toThrow(/not yet cleared/);

  // The bank's statement: four lines match those entries (the cheque number picks the right one), one becomes a new entry.
  const csv = [
    "ABC Bank statement,,,,,",
    "Txn Date,Description,Ref No./Cheque No.,Debit,Credit,Balance",
    "05-12-2026,CLG CHQ 000123 CHENNAI TRADERS,000123,,\"31,234.56\",",
    "06-12-2026,CHQ PAID 000007,000007,\"5,123.45\",,",
    "08-12-2026,CHQ RETURN 000123 FUNDS INSUFFICIENT,000123,\"31,234.56\",,",
    "08-12-2026,CHQ RETURN CHARGES,,345.67,,",
    "10-12-2026,SB INTEREST,,,75.50,",
    "Closing balance,,,,,",
  ].join("\n");
  const imported = await bs.importStatement(ctx, { accountId: bank, fileName: "dec.csv", text: csv });
  expect([imported.added, imported.matched, imported.skipped]).toEqual([5, 4, 1]);
  await expect(bs.importStatement(ctx, { accountId: bank, fileName: "dec.csv", text: csv })).rejects.toThrow(/uploaded before/);
  expect((await m.prisma.cheque.findUniqueOrThrow({ where: { id: paid.cheque.id } })).status).toBe("CLEARED");
  expect((await m.prisma.cheque.findUniqueOrThrow({ where: { id: pdc.cheque.id } })).status).toBe("BOUNCED");
  let view = (await bs.statementView(ctx, imported.id))!;
  const sbi = view.lines.find((l) => l.description === "SB INTEREST")!;
  expect(sbi.status).toBe("UNMATCHED");
  const candidates = await bs.lineCandidates(ctx, sbi.id);
  expect(candidates).toEqual([]);
  const made = await bs.createFromLine(ctx, sbi.id, { ledgerId: interestIncome });
  expect([made.status, made.voucherType]).toEqual(["POSTED", "RECEIPT"]);
  view = (await bs.statementView(ctx, imported.id))!;
  expect([view.counts.matched, view.counts.unmatched, view.counts.toReconcile]).toEqual([5, 0, 5]);

  // Reconcile against the closing balance: everything reconciled before plus these five lines.
  const before = await m.prisma.journalLine.aggregate({ where: { accountId: bank, reconciledAt: { not: null } }, _sum: { debit: true, credit: true } });
  const cleared = (before._sum.debit ?? 0).toString();
  const closing = (Number(cleared) - Number((before._sum.credit ?? 0).toString()) + 31234.56 - 5123.45 - 31234.56 - 345.67 + 75.5).toFixed(2);
  await expect(bs.reconcileStatement(ctx, imported.id, { balance: (Number(closing) + 1).toFixed(2), acceptDifference: false })).rejects.toThrow(/differs from the cleared balance by 1.00/);
  const rec = await bs.reconcileStatement(ctx, imported.id, { balance: closing, acceptDifference: false });
  expect([rec.lineCount, rec.difference, rec.later]).toEqual([5, "0.00", 0]);
  await expect(bs.deleteStatement(ctx, imported.id)).rejects.toThrow(/reconciled/);

  // Interest: the bounced receipt never counted as payment, so November runs on the full ₹50,000 from the 16th.
  const nov = await intr.interestPreview(ctx, "2026-11-01", "2026-11-30");
  const row = nov.rows.find((r) => r.accountId === customer.id)!;
  expect([row.rate, row.total, row.bills.map((b) => [b.refNo, b.interestFrom, b.days])]).toEqual(["18", "369.86", [[invNo, "2026-11-16", 15]]]);
  const booked = await intr.chargeInterest(ctx, { from: "2026-11-01", to: "2026-11-30", date: "2026-11-30", accountIds: [customer.id] });
  expect(booked.map((b) => [b.amount, b.status])).toEqual([["369.86", "POSTED"]]);
  expect(await pending("INT/26-27/0001")).toBe("369.86");
  await expect(intr.chargeInterest(ctx, { from: "2026-11-01", to: "2026-11-30", date: "2026-11-30", accountIds: [customer.id] })).rejects.toThrow(/No interest is due/);
  // December starts after the charged period; the returned-cheque charge earns interest too, the interest bill doesn't.
  const decRow = (await intr.interestPreview(ctx, "2026-11-20", "2026-12-10")).rows.find((r) => r.accountId === customer.id)!;
  expect([decRow.from, decRow.chargedTo, decRow.bills.map((b) => b.refNo).sort(), decRow.total]).toEqual(["2026-12-01", "2026-11-30", ["CHQ-RET/000123", invNo].sort(), "246.92"]);

  // Reminders list every overdue bill; a second one within a day needs confirming, and only account managers send them.
  const { customers } = await rem.overdueCustomers(ctx);
  const c = customers.find((x) => x.accountId === customer.id)!;
  expect([c.overdue, c.bills.map((b) => b.refNo)]).toEqual(["50715.53", [invNo, "INT/26-27/0001", "CHQ-RET/000123"]]);
  const sent = await rem.sendReminder(ctx, customer.id, { to: "pay@chennai.test", note: "Please pay this week." });
  expect(sent.status).toBe("DEV_LOGGED");
  const mail = await m.prisma.notificationLog.findFirstOrThrow({ where: { toEmail: "pay@chennai.test", template: "PAYMENT_REMINDER" }, orderBy: { createdAt: "desc" } });
  expect(mail.subject).toContain("₹50,715.53 overdue");
  expect(mail.devBody).toContain(`${invNo}  dated 01 Nov 2026, due 15 Nov 2026`);
  await expect(rem.sendReminder(ctx, customer.id, { to: "pay@chennai.test" })).rejects.toThrow(/Send again/);
  expect((await rem.sendReminder(ctx, customer.id, { to: "pay@chennai.test", again: true })).status).toBe("DEV_LOGGED");
  const noManage = { ...ctx, permissions: new Set([...ctx.permissions].filter((p) => p !== "ACCOUNTS_MANAGE")) } as typeof ctx;
  await expect(rem.sendReminder(noManage, customer.id, { to: "pay@chennai.test", again: true })).rejects.toThrow(/Manage accounts/);
  await expect(bs.importStatement(noManage, { accountId: bank, fileName: "x.csv", text: csv })).rejects.toThrow(/Manage accounts/);
  expect(await m.prisma.paymentReminder.count({ where: { accountId: customer.id } })).toBe(2);

  const actions = new Set((await m.prisma.auditEvent.findMany({ where: { workspaceId: ws, action: { startsWith: "CHEQUE_" } }, select: { action: true } })).map((a) => a.action));
  expect(actions).toEqual(new Set(["CHEQUE_RECORDED", "CHEQUE_BOOKED", "CHEQUE_DEPOSITED", "CHEQUE_BOUNCED", "CHEQUE_CANCELLED"]));
  expect((await m.reports.balanceSheet(ws, "2026-12-31")).balanced).toBe(true);
});

it("remote support: the Super Admin opens any workspace with full access, every visit is in its audit log, and access ends with the visit", async () => {
  const support = await import("@/lib/admin/support");
  const ws = S.wsB;
  const u = await m.prisma.user.findUniqueOrThrow({ where: { id: S.superAdmin } });
  const user = { id: u.id, seq: u.seq, email: u.email, name: u.name, platformRole: u.platformRole, status: u.status, mfaEnabled: true };
  const newSession = () => m.prisma.session.create({ data: { userId: u.id, tokenHash: `support-test-${Math.random()}`, mfaVerified: true, expiresAt: new Date(Date.now() + 3_600_000) } });
  const session = await newSession();
  const caller = { user, session };

  // Not a member: no way in until a visit is opened for this session.
  expect(await m.prisma.workspaceMembership.count({ where: { workspaceId: ws, userId: u.id } })).toBe(0);
  expect(await m.ws.loadWorkspaceContext(user, ws, session.id)).toMatchObject({ ok: false, error: "SUPPORT_NOT_OPEN" });
  await expect(support.openSupportVisit({ ...caller, user: { ...user, platformRole: "USER" } }, ws, "", META)).rejects.toThrow(/Only the Super Admin/);

  await support.openSupportVisit(caller, ws, "  Fixing their opening balances  ", META);
  await support.openSupportVisit(caller, ws, "again", META); // the same session reuses its visit
  const r = await m.ws.loadWorkspaceContext(user, ws, session.id);
  if (!r.ok) throw new Error(r.error);
  expect([r.ctx.membership.roleName, r.ctx.membership.isAdmin, r.ctx.permissions.size, r.ctx.actor.name, !!r.ctx.support]).toEqual(["BIZACC support", true, Object.keys((await import("@/lib/permissions")).PERMISSIONS).length, "Super Admin (BIZACC support)", true]);
  // Another sign-in session of the same Super Admin has to open its own visit.
  expect(await m.ws.loadWorkspaceContext(user, ws, (await newSession()).id)).toMatchObject({ ok: false, error: "SUPPORT_NOT_OPEN" });

  // Full access: what support records is theirs, marked as support.
  const ctx = { ...r.ctx, meta: META };
  const bank = (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "BANK-PRIMARY" } })).id;
  const sales = (await m.prisma.account.findFirstOrThrow({ where: { workspaceId: ws, code: "INC-SALES" } })).id;
  const txn = await m.txns.createTransaction(ctx, { type: "JOURNAL", date: "2026-12-20", description: "Correction made by support", lines: [{ accountId: bank, debit: "10", credit: "0" }, { accountId: sales, debit: "0", credit: "10" }] }, { source: "MANUAL", intent: "post" });
  expect([txn.status, txn.createdById, txn.createdByName]).toEqual(["POSTED", u.id, "Super Admin (BIZACC support)"]);

  // Suspended workspaces stay open to support; archived ones are closed.
  await m.prisma.workspace.update({ where: { id: ws }, data: { status: "SUSPENDED" } });
  try {
    expect((await m.ws.loadWorkspaceContext(user, ws, session.id)).ok).toBe(true);
    await m.prisma.workspace.update({ where: { id: ws }, data: { status: "ARCHIVED" } });
    expect(await m.ws.loadWorkspaceContext(user, ws, session.id)).toMatchObject({ ok: false, error: "INACTIVE" });
    await expect(support.openSupportVisit({ user, session: await newSession() }, ws, "", META)).rejects.toThrow(/archived/);
  } finally {
    await m.prisma.workspace.update({ where: { id: ws }, data: { status: "ACTIVE" } });
  }

  expect((await support.supportVisits(ws, session.id)).map((v) => [v.state, v.mine, v.note])).toEqual([["open", true, "Fixing their opening balances"]]);
  expect(await support.endSupportVisit(caller, ws, META)).toBe(true);
  expect(await support.endSupportVisit(caller, ws, META)).toBe(false);
  expect(await m.ws.loadWorkspaceContext(user, ws, session.id)).toMatchObject({ ok: false, error: "SUPPORT_NOT_OPEN" });
  expect((await support.supportVisits(ws, session.id)).map((v) => v.state)).toEqual(["ended"]);

  // The workspace's own audit log shows who came in, why, and when they left.
  const events = await m.prisma.auditEvent.findMany({ where: { workspaceId: ws, action: { startsWith: "SUPPORT_" } }, orderBy: { createdAt: "asc" } });
  expect(events.map((e) => [e.action, e.actorName, e.reason])).toEqual([
    ["SUPPORT_OPENED", "Super Admin (BIZACC support)", "Fixing their opening balances"],
    ["SUPPORT_ENDED", "Super Admin (BIZACC support)", null],
  ]);
});

describe("form actions explain invalid input instead of failing", () => {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [k, v] of Object.entries(values)) data.set(k, v);
    return data;
  };
  const account = async (code: string, workspaceId = S.wsA) => (await m.prisma.account.findFirstOrThrow({ where: { workspaceId, code } })).id;

  it("budgets: names the field to fix, saves nothing, then accepts a valid target", async () => {
    actingAs.ctx = await ctxFor(S.adminA, S.wsA);
    const { saveBudget } = await import("@/app/w/[workspaceId]/planning/actions");
    const rent = await account("EXP-RENT");
    const save = (v: Record<string, string>) => saveBudget(S.wsA, null, form({ month: "2026-10", account: rent, amount: "5000", ...v }));
    expect(await save({ month: "2026-13" })).toEqual({ ok: false, message: "Choose a budget month." });
    for (const amount of ["", "-5", "1.234", "1e5"]) expect(await save({ amount })).toMatchObject({ ok: false, message: expect.stringMatching(/monthly target of 0 or more/) });
    expect(await save({ account: await account("CASH") })).toMatchObject({ ok: false, message: expect.stringMatching(/income or expense account/) });
    expect(await save({ account: await account("EXP-RENT", S.wsB) })).toMatchObject({ ok: false }); // another workspace's account
    expect(await m.prisma.monthlyBudget.count()).toBe(0);
    expect(await save({})).toEqual({ ok: true, message: "Budget for Office Rent saved: ₹5,000." });
    expect(await m.prisma.monthlyBudget.count()).toBe(1);
  });

  it("schedules: rejects bad input, then creates drafts and points out closed-period dates", async () => {
    actingAs.ctx = await ctxFor(S.adminA, S.wsA);
    const { addSchedule, generateDue } = await import("@/app/w/[workspaceId]/planning/actions");
    const [rent, cash] = [await account("EXP-RENT"), await account("CASH")];
    const add = (v: Record<string, string>) => addSchedule(S.wsA, null, form({ name: "Office rent", debit: rent, credit: cash, amount: "1000", firstDate: "2026-08-31", occurrences: "2", ...v }));
    const cases: [Record<string, string>, RegExp][] = [
      [{ name: "  " }, /description/],
      [{ credit: rent }, /two different accounts/],
      [{ amount: "0" }, /greater than zero/],
      [{ firstDate: "2026-02-30" }, /valid first date/],
      [{ occurrences: "0" }, /between 1 and 600/],
      [{ occurrences: "2.5" }, /between 1 and 600/],
      [{ credit: await account("CASH", S.wsB) }, /active accounts/],
    ];
    for (const [values, message] of cases) expect(await add(values)).toMatchObject({ ok: false, message: expect.stringMatching(message) });
    expect(await m.prisma.monthlySchedule.count()).toBe(0);
    expect(await add({})).toEqual({ ok: true, message: "Schedule “Office rent” added, starting 31 Aug 2026." });

    // The previous scenario closed the period through 31 Aug, so one of the two drafts falls inside it.
    const schedule = await m.prisma.monthlySchedule.findFirstOrThrow({ where: { workspaceId: S.wsA } });
    const drafts = await generateDue(S.wsA, schedule.id);
    expect(drafts).toMatchObject({ ok: true, message: expect.stringMatching(/^2 drafts created\..*Note: 1 is dated in the closed period \(through 31 Aug 2026\)/) });
    expect(await m.prisma.transaction.count({ where: { workspaceId: S.wsA, reference: schedule.id, status: "DRAFT" } })).toBe(2);
    expect(await generateDue(S.wsA, schedule.id)).toEqual({ ok: true, message: "Nothing is due yet." });
    expect(await generateDue(S.wsB, schedule.id)).toMatchObject({ ok: false, message: expect.stringMatching(/no longer exists/) });
  });

  it("projects and cost centres: explains duplicates and unknown transaction numbers", async () => {
    actingAs.ctx = await ctxFor(S.adminA, S.wsA);
    const { addDimension, tagVoucher } = await import("@/app/w/[workspaceId]/dimensions/actions");
    const add = (name: string, kind = "Project") => addDimension(S.wsA, null, form({ name, kind }));
    expect(await add(" ")).toMatchObject({ ok: false, message: expect.stringMatching(/Enter a name/) });
    expect(await add("Website", "Team")).toMatchObject({ ok: false, message: expect.stringMatching(/Project or Cost centre/) });
    expect(await add("Website")).toEqual({ ok: true, message: "Project “Website” added." });
    expect(await add("Website")).toEqual({ ok: false, message: "A project named “Website” already exists." });

    const [dim] = await m.prisma.reportingDimension.findMany({ where: { workspaceId: S.wsA } });
    const number = String((await m.prisma.transaction.findUniqueOrThrow({ where: { id: S.txnA } })).number);
    const tag = (v: Record<string, string>) => tagVoucher(S.wsA, null, form({ number, dimension: dim.id, ...v }));
    expect(await tag({ number: "99999" })).toEqual({ ok: false, message: "There is no transaction number 99999 in this workspace." });
    expect(await tag({ number: "99999999999" })).toMatchObject({ ok: false, message: expect.stringMatching(/no transaction number/) });
    expect(await tag({ number: "1.5" })).toMatchObject({ ok: false, message: expect.stringMatching(/whole number/) });
    expect(await tag({ dimension: "nope" })).toMatchObject({ ok: false, message: expect.stringMatching(/from the list/) });
    expect(await m.prisma.transactionDimension.count()).toBe(0);
    expect(await tag({})).toEqual({ ok: true, message: `Transaction ${number} assigned to Website.` });
    expect(await tag({})).toMatchObject({ ok: true, message: expect.stringMatching(/already assigned/) });
  });

  it("period lock: explains a bad date, a missing reason and a change made by someone else", async () => {
    actingAs.ctx = await ctxFor(S.adminA, S.wsA);
    const { savePeriodLock } = await import("@/app/w/[workspaceId]/settings/period-actions");
    const closed = async () => (await m.prisma.workspaceSettings.findUniqueOrThrow({ where: { workspaceId: S.wsA } })).closedThrough?.toISOString().slice(0, 10) ?? null;
    const save = (v: Record<string, string>, expected = "2026-08-31") => savePeriodLock(S.wsA, expected, null, form({ day: "2026-09-30", reason: "Quarter closed", ...v }));
    expect(await save({ day: "2999-01-01" })).toMatchObject({ ok: false, message: expect.stringMatching(/beyond today/) });
    expect(await save({ day: "2026-02-30" })).toMatchObject({ ok: false, message: expect.stringMatching(/valid date/) });
    expect(await save({ reason: " " })).toMatchObject({ ok: false, message: expect.stringMatching(/Give a reason/) });
    expect(await save({}, "2026-03-31")).toMatchObject({ ok: false, message: expect.stringMatching(/Someone else has just closed the period through 31 Aug 2026/) });
    expect(await closed()).toBe("2026-08-31");
    expect(await save({})).toEqual({ ok: true, message: "Period closed through 30 Sep 2026." });
    expect(await closed()).toBe("2026-09-30");
    expect(await save({ day: "" }, "2026-09-30")).toEqual({ ok: true, message: "All periods are open." });
    expect(await closed()).toBeNull();
    const last = await m.prisma.auditEvent.findFirstOrThrow({ where: { workspaceId: S.wsA, action: "PERIOD_LOCK_CHANGED" }, orderBy: { createdAt: "desc" } });
    expect(last.reason).toBe("Quarter closed");
  });

  it("invoices: names the fields to fix, explains the period lock, then saves", async () => {
    actingAs.ctx = await ctxFor(S.adminA, S.wsA);
    const { recordBill } = await import("@/app/w/[workspaceId]/billing/actions");
    const { randomUUID } = await import("node:crypto");
    const base = { mode: "issue", party: await account("AR"), account: await account("INC-SALES"), reference: "MSG-01", date: "2026-11-05", due: "2026-11-30", gst: "none", rate: "", taxAccount: "", item: "Design", qty: "1", price: "100", requestId: randomUUID() };
    const save = (v: Partial<typeof base>) => recordBill(S.wsA, null, form({ ...base, ...v }));
    expect(await save({ price: "", qty: "0" })).toEqual({ ok: false, message: "Please check the quantity on line 1, rate on line 1." });
    expect(await save({ reference: " ", party: "" })).toEqual({ ok: false, message: "Please check the customer or supplier." });
    // A blank number is fine on a sales invoice (it is numbered automatically) but not on a supplier's bill.
    expect(await save({ reference: "", party: await account("AP"), account: await account("EXP-RENT") })).toEqual({ ok: false, message: "Enter the supplier's bill number." });
    expect(await save({ hsn: "12", unit: "NOS", discount: "", lineRate: "0" } as Partial<typeof base>)).toEqual({ ok: false, message: "Please check the HSN/SAC code on line 1." });
    expect(await save({ due: "2026-11-01" })).toMatchObject({ ok: false, message: expect.stringMatching(/Due date must be on or after/) });
    expect(await save({ mode: "payment", reference: "NOPE", account: await account("CASH") })).toMatchObject({ ok: false, message: expect.stringMatching(/Select a posted invoice/) });
    await m.prisma.workspaceSettings.update({ where: { workspaceId: S.wsA }, data: { closedThrough: new Date("2026-11-30") } });
    expect(await save({})).toEqual({ ok: false, message: "The accounting period is closed through 30 Nov 2026. Use a later date, or ask an administrator to reopen the period in Workspace Settings." });
    await m.prisma.workspaceSettings.update({ where: { workspaceId: S.wsA }, data: { closedThrough: null } });
    await expect(save({})).rejects.toThrow(/NEXT_REDIRECT/); // saved: goes to the new transaction
    expect(await m.prisma.transaction.count({ where: { workspaceId: S.wsA, invoiceNumber: "MSG-01", status: "POSTED" } })).toBe(1);
  });

  it("GST: explains an invalid GSTIN and an unsuitable invoice, then includes a reviewed one", async () => {
    actingAs.ctx = await ctxFor(S.adminA, S.wsA);
    const { addRegistration, classifyInvoice } = await import("@/app/w/[workspaceId]/gst/actions");
    const { validGstin } = await import("@/lib/accounting/gst-india");
    const { gstr1Report } = await import("@/lib/accounting/gst-register");
    const b2b = async (id: string) => (await gstr1Report(S.wsA, id, "2026-11"))!.report;
    const { saveBill } = await import("@/lib/accounting/billing");
    const { randomUUID } = await import("node:crypto");
    /** Completes the 15th (check) character of a made-up GSTIN. */
    const gstin = (first14: string) => [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => first14 + c).find(validGstin)!;
    const [ours, theirs] = [gstin("33AAAAA0000A1Z"), gstin("33BBBBB1111B1Z")];
    const register = (v: Record<string, string>) => addRegistration(S.wsA, null, form({ gstin: ours, legalName: "Workspace A LLP", constitution: "LLP", ...v }));
    expect(await register({ gstin: "33AAAAA0000A1Z" })).toMatchObject({ ok: false, message: expect.stringMatching(/GSTIN isn't valid/) });
    expect(await register({ legalName: "" })).toMatchObject({ ok: false, message: expect.stringMatching(/legal name/) });
    expect(await register({ gstin: ours.toLowerCase() })).toEqual({ ok: true, message: `${ours} added for Workspace A LLP.` });
    expect(await register({})).toEqual({ ok: false, message: "This GSTIN is already registered in the workspace." });

    const ctx = await ctxFor(S.adminA, S.wsA);
    const bill = await saveBill(ctx, { party: await account("AR"), account: await account("INC-SALES"), reference: "GST-01", date: "2026-11-10", due: "2026-11-30", payment: false, items: [{ name: "Design", qty: "1", price: "1000" }], gst: "local", rate: "18", taxAccount: await account("TAX-OUTPUT"), requestId: randomUUID() });
    const [reg] = await m.prisma.gstRegistration.findMany({ where: { workspaceId: S.wsA } });
    const classify = (v: Record<string, string>) => classifyInvoice(S.wsA, "2026-11", null, form({ invoice: bill.id, registration: reg.id, recipient: theirs, name: "Customer Ltd", place: "33", confirmed: "on", ...v }));
    expect(await classify({ confirmed: "" })).toMatchObject({ ok: false, message: expect.stringMatching(/Tick the box/) });
    expect(await classify({ recipient: "ABC" })).toMatchObject({ ok: false, message: expect.stringMatching(/customer's GSTIN/) });
    expect(await classify({ place: "29" })).toEqual({ ok: false, message: "Invoice GST-01 charged CGST and SGST, so the place of supply must be Tamil Nadu, the state of your registration." });
    expect(await classify({ invoice: S.txnA })).toMatchObject({ ok: false, message: expect.stringMatching(/Choose a posted INR sales invoice/) });
    expect((await b2b(reg.id)).b2b).toHaveLength(0);
    // An unregistered customer goes to B2C instead, by state and rate.
    expect(await classify({ recipient: "", name: "" })).toEqual({ ok: true, message: "Invoice GST-01 reviewed as a sale to an unregistered customer." });
    expect((await b2b(reg.id)).b2cs).toEqual([{ place: "33", rate: "18.00", taxable: "1000.00", cgst: "90.00", sgst: "90.00", igst: "0.00" }]);
    expect(await classify({})).toEqual({ ok: true, message: "Invoice GST-01 reviewed. It is now included in the B2B file." });
    expect((await b2b(reg.id)).b2b).toHaveLength(1);
    expect((await b2b(reg.id)).b2cs).toHaveLength(0);
    expect(await m.prisma.transaction.findUnique({ where: { id: bill.id }, select: { gstRegistrationId: true, partyGstin: true, placeOfSupply: true } })).toEqual({ gstRegistrationId: reg.id, partyGstin: theirs, placeOfSupply: "33" });
  });

  it("an unexpected failure becomes a general message without leaking details", async () => {
    const { actionResult } = await import("@/lib/action-result");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await actionResult(async () => { throw new Error("connect ECONNREFUSED db.internal"); })).toEqual({ ok: false, message: "Something went wrong and nothing was saved. Please try again." });
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });
});
