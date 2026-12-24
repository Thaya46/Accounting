/**
 * Paying salaries through the bank: the accounts they are paid from, the upload file for the bank, and
 * recording it in the books once it is sent. The accounts and file layouts are shared with supplier-payments.ts. Account numbers are stored encrypted, and never written to the audit
 * trail or a log: those only ever show the last four characters.
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { decrypt, encrypt } from "@/lib/auth/crypto";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, money2 } from "@/lib/money";
import { addDays, financialYearRange, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { writeWorkbook, XLSX_TYPE } from "@/lib/import/xlsx";
import type { ServiceCtx } from "./transactions";
import { cash, monthLabel, monthOf, payHead, payRunView, requirePayroll } from "./payroll";
import { ACCOUNT_RE, BUILT_IN, bankRows, bankText, cleanAccount, IFSC_RE, layoutSpec, type BankFileInput, type LayoutSpec } from "./bank-file";

type Db = Tx | typeof prisma;
const DEAD = ["REVERSED", "REJECTED"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const meta = (ctx: ServiceCtx) => ({ workspaceId: ctx.workspace.id, actor: ctx.actor, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });

/** An account number that can't be read back (the app's key changed) counts as missing, so it gets entered again. */
export function read(enc: string | null): string | null {
  if (!enc) return null;
  try {
    return decrypt(enc);
  } catch {
    return null;
  }
}

// ───────────────────────── Accounts salaries and suppliers are paid from ─────────────────────────

/** The bank accounts you pay from, and the file layouts, serve salaries and supplier payments alike. */
export const BANK_SETUP = ["PAYROLL_MANAGE", "ACCOUNTS_MANAGE"] as const;
export function requireBankSetup(ctx: ServiceCtx) {
  if (!BANK_SETUP.some((p) => ctx.permissions.has(p))) throw forbidden("Bank account details need the permission to manage accounts or payroll.");
}

/** Your bank accounts with the last digits saved for each. Callers check who may see them. */
export async function payingAccounts(workspaceId: string) {
  const [accounts, saved] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, isActive: true, subtype: "BANK" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.payingAccount.findMany({ where: { workspaceId }, select: { accountId: true, last4: true, ifsc: true, layout: true } }),
  ]);
  return accounts.map((a) => ({ ...a, details: saved.find((s) => s.accountId === a.id) ?? null }));
}

export const payingAccountInput = z.object({
  accountId: z.string().min(1),
  /** Empty: keep the number already saved. */
  number: z.string().transform(cleanAccount).refine((v) => v === "" || ACCOUNT_RE.test(v), "number"),
  ifsc: z.string().trim().toUpperCase().regex(IFSC_RE, "ifsc"),
});

export async function savePayingAccount(ctx: ServiceCtx, raw: z.input<typeof payingAccountInput>) {
  requireBankSetup(ctx);
  const v = payingAccountInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const account = await tx.account.findFirst({ where: { id: v.accountId, workspaceId, isActive: true, subtype: "BANK" } });
    if (!account) throw badRequest("Choose one of your bank accounts.");
    const before = await tx.payingAccount.findUnique({ where: { accountId: v.accountId } });
    if (!before && !v.number) throw badRequest("Enter the account number.");
    const number = v.number ? { numberEnc: encrypt(v.number), last4: v.number.slice(-4) } : {};
    const after = before
      ? await tx.payingAccount.update({ where: { accountId: v.accountId }, data: { ...number, ifsc: v.ifsc } })
      : await tx.payingAccount.create({ data: { accountId: v.accountId, workspaceId, numberEnc: encrypt(v.number), last4: v.number.slice(-4), ifsc: v.ifsc } });
    const pick = (p: { last4: string; ifsc: string }) => ({ account: account.name, number: `ends in ${p.last4}`, ifsc: p.ifsc });
    await audit(tx, { ...meta(ctx), entityType: "PAYROLL", entityId: workspaceId, action: "PAYING_ACCOUNT_SAVED", before: before ? pick(before) : undefined, after: pick(after) });
    return account.name;
  });
}

// ───────────────────────── File layouts ─────────────────────────

export async function fileLayouts(db: Db, workspaceId: string) {
  const own = await db.bankFileLayout.findMany({ where: { workspaceId }, orderBy: { name: "asc" } });
  return [
    ...own.flatMap((l) => {
      const spec = layoutSpec.safeParse(l.spec);
      return spec.success ? [{ key: l.id, name: l.name, note: "", spec: spec.data, own: true }] : [];
    }),
    ...BUILT_IN.map((b) => ({ ...b, own: false })),
  ];
}
export type FileLayout = Awaited<ReturnType<typeof fileLayouts>>[number];

export async function saveLayout(ctx: ServiceCtx, raw: { id?: string; name: string; spec: z.input<typeof layoutSpec> }) {
  requireBankSetup(ctx);
  const name = raw.name.trim().slice(0, 60);
  if (name.length < 2) throw badRequest("Give the layout a name, e.g. HDFC bulk upload.");
  const spec: LayoutSpec = layoutSpec.parse(raw.spec);
  const has = (f: string) => spec.columns.some((c) => c.field === f);
  if (!has("ACCOUNT") || !has("AMOUNT")) throw badRequest("The file needs at least the payee's account number and the amount.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const clash = await tx.bankFileLayout.findFirst({ where: { workspaceId, name: { equals: name, mode: "insensitive" }, ...(raw.id ? { NOT: { id: raw.id } } : {}) } });
    if (clash || BUILT_IN.some((b) => b.name.toLowerCase() === name.toLowerCase())) throw conflict("There is already a layout with that name.");
    if (raw.id && !(await tx.bankFileLayout.findFirst({ where: { id: raw.id, workspaceId } }))) throw notFound("That layout isn't there any more.");
    const data = { name, spec: spec as unknown as Prisma.InputJsonValue };
    const saved = raw.id ? await tx.bankFileLayout.update({ where: { id: raw.id }, data }) : await tx.bankFileLayout.create({ data: { workspaceId, ...data } });
    await audit(tx, { ...meta(ctx), entityType: "PAYROLL", entityId: workspaceId, action: "BANK_LAYOUT_SAVED", after: { name, format: spec.format, columns: spec.columns.map((c) => c.heading || c.field) } });
    return saved.id;
  });
}

export async function deleteLayout(ctx: ServiceCtx, id: string) {
  requireBankSetup(ctx);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const l = await tx.bankFileLayout.findFirst({ where: { id, workspaceId } });
    if (!l) throw notFound("That layout isn't there any more.");
    await tx.bankFileLayout.delete({ where: { id } });
    await tx.payingAccount.updateMany({ where: { workspaceId, layout: id }, data: { layout: null } });
    await audit(tx, { ...meta(ctx), entityType: "PAYROLL", entityId: workspaceId, action: "BANK_LAYOUT_DELETED", before: { name: l.name } });
    return l.name;
  });
}

// ───────────────────────── The file ─────────────────────────

export type BankSource = { payRunId: string } | { bonusRunId: string };

/** A file whose money counts as gone: made and not cancelled, unless the entry that recorded it was reversed. */
const counts = (f: { status: string; transaction: { status: string } | null }) => f.status === "CREATED" || (f.status === "PAID" && !(f.transaction && DEAD.includes(f.transaction.status)));

/** Who is still to be paid through the bank for a posted pay run (or a bonus paid on its own), and who can't be. */
async function payees(db: Db, ctx: ServiceCtx, source: BankSource) {
  const workspaceId = ctx.workspace.id;
  let owed: { employeeId: string; code: string; name: string; amount: Prisma.Decimal }[];
  let label: string;
  if ("payRunId" in source) {
    const run = await db.payRun.findFirst({ where: { id: source.payRunId, workspaceId }, include: { transaction: { select: { status: true } }, lines: { orderBy: { code: "asc" } } } });
    if (!run) throw notFound("That pay run isn't in this workspace.");
    if (run.status !== "POSTED" || run.transaction?.status !== "POSTED") throw conflict("Post the pay run (and have it approved) before making the bank file.");
    label = `Salary ${monthLabel(monthOf(run.month))}`;
    owed = run.lines.map((l) => ({ employeeId: l.employeeId, code: l.code, name: l.name, amount: l.net }));
  } else {
    const run = await db.bonusRun.findFirst({ where: { id: source.bonusRunId, workspaceId }, include: { advance: { select: { status: true } }, lines: { orderBy: { code: "asc" } } } });
    if (!run) throw notFound("That bonus isn't in this workspace.");
    if (!run.advance || DEAD.includes(run.advance.status)) throw conflict("This bonus is paid with the salaries, so it is in the pay run's bank file.");
    if (run.advance.status === "PENDING_APPROVAL") throw conflict("The bonus payment is waiting for approval. Make the bank file once it is approved.");
    label = `Bonus ${financialYearRange(run.year, ctx.workspace.fyStartMonth).label.replace(/^FY /, "")}`;
    owed = run.lines.map((l) => ({ employeeId: l.employeeId, code: l.code, name: l.name, amount: l.payable }));
  }
  const [files, employees] = await Promise.all([
    db.salaryBankFile.findMany({ where: { workspaceId, ...source }, include: { transaction: { select: { status: true } }, lines: { select: { employeeId: true, amount: true } } } }),
    db.employee.findMany({ where: { workspaceId, id: { in: owed.map((o) => o.employeeId) } }, select: { id: true, accountNumberEnc: true, accountLast4: true, ifsc: true, bankName: true, email: true } }),
  ]);
  const sent = new Set(files.filter(counts).flatMap((f) => f.lines.map((l) => l.employeeId)));
  const waiting = files.filter((f) => f.status === "CREATED").flatMap((f) => f.lines).reduce((s, l) => s.plus(l.amount), dec(0));
  const seen = new Map<string, string>();
  const people = owed.filter((o) => dec(o.amount).gt(0) && !sent.has(o.employeeId)).map((o) => {
    const e = employees.find((x) => x.id === o.employeeId)!;
    const account = read(e.accountNumberEnc);
    const problem = !account ? "No account number saved" : !e.ifsc || !IFSC_RE.test(e.ifsc) ? "No IFSC saved" : null;
    // Two people with one account number is usually a typing mistake, and sometimes worse.
    const twin = account && !problem ? seen.get(`${account} ${e.ifsc}`) ?? null : null;
    if (account && !problem && !twin) seen.set(`${account} ${e.ifsc}`, o.name);
    return { employeeId: o.employeeId, code: o.code, name: o.name, amount: money2(o.amount), account, ifsc: e.ifsc ?? "", bank: e.bankName, email: e.email, last4: e.accountLast4, problem, twin };
  });
  return { label, people, waiting, alreadyIn: sent.size };
}

/** What the page shows: who is ready, who isn't and why, and the files made so far. Full account numbers stay on the server. */
export async function bankPayView(ctx: ServiceCtx, source: BankSource) {
  requirePayroll(ctx);
  const workspaceId = ctx.workspace.id;
  const [accounts, layouts, files] = await Promise.all([
    payingAccounts(workspaceId), fileLayouts(prisma, workspaceId),
    prisma.salaryBankFile.findMany({ where: { workspaceId, ...source }, orderBy: { createdAt: "desc" }, include: { account: { select: { name: true } }, transaction: { select: { id: true, number: true, status: true } }, _count: { select: { lines: true } } } }),
  ]);
  const p = await payees(prisma, ctx, source);
  return {
    label: p.label, accounts, layouts: layouts.map(({ spec: _s, ...l }) => l),
    people: p.people.map(({ account: _a, ...rest }) => rest),
    files: files.map((f) => ({
      id: f.id, name: f.fileName, layout: f.layoutName, account: f.account.name, payDate: isoDate(f.payDate), total: money2(f.total), people: f._count.lines, status: f.status as "CREATED" | "PAID" | "CANCELLED",
      entry: f.transaction, live: counts(f), by: f.createdByName,
    })),
  };
}
export type BankPayView = Awaited<ReturnType<typeof bankPayView>>;

export const makeFileInput = z.object({
  accountId: z.string().min(1), layout: z.string().min(1), payDate: z.string().trim().regex(ISO), remarks: z.string().trim().min(1).max(60), employeeIds: z.array(z.string().min(1)).min(1).max(2000),
});

/** The account a file is paid from, with its number read back. */
export async function debitAccount(tx: Tx, workspaceId: string, accountId: string) {
  const from = await tx.payingAccount.findFirst({ where: { accountId, workspaceId }, include: { account: { select: { name: true, isActive: true } } } });
  const number = from && read(from.numberEnc);
  if (!from?.account.isActive || !number) throw badRequest("Save the account number and IFSC of the bank account you pay from first.");
  return { number, ifsc: from.ifsc, name: from.account.name };
}

/** The file itself, in the layout's own format. */
export function fileBody(spec: LayoutSpec, input: BankFileInput): Buffer {
  const rows = bankRows(spec, input);
  if (spec.format !== "xlsx") return Buffer.from(bankText(spec, rows), "utf8");
  const amounts = spec.columns.flatMap((c, i) => (c.field === "AMOUNT" ? [i] : []));
  // Account numbers stay text so Excel keeps their leading zeros; amounts are numbers.
  return writeWorkbook([{ name: "Payments", rows: rows.map((r, n) => r.map((c, i) => (amounts.includes(i) && !(spec.headings && n === 0) ? Number(c) : c))), textColumns: spec.columns.flatMap((_, i) => (amounts.includes(i) ? [] : [i])), header: spec.headings }]);
}

/** Makes the file for the chosen employees. Nobody is put in twice while an earlier file stands. */
export async function makeBankFile(ctx: ServiceCtx, source: BankSource, raw: z.input<typeof makeFileInput>) {
  requirePayroll(ctx);
  const v = makeFileInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (v.payDate < today) throw badRequest("The payment date in the file can't be in the past.");
  if (v.payDate > addDays(today, 60)) throw badRequest("Choose a payment date in the next 60 days.");
  return prisma.$transaction(async (tx) => {
    // Serialises two people making a file for the same salaries.
    if ("payRunId" in source) await tx.$queryRaw`SELECT id FROM pay_runs WHERE id = ${source.payRunId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    else await tx.$queryRaw`SELECT id FROM bonus_runs WHERE id = ${source.bonusRunId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const from = await debitAccount(tx, workspaceId, v.accountId);
    const layout = (await fileLayouts(tx, workspaceId)).find((l) => l.key === v.layout);
    if (!layout) throw badRequest("Choose the file layout for your bank.");
    const p = await payees(tx, ctx, source);
    const wanted = new Set(v.employeeIds);
    const chosen = p.people.filter((x) => wanted.has(x.employeeId));
    if (chosen.length !== wanted.size) throw conflict("Someone chosen is already in another file, or has nothing to be paid. Reload the page.");
    const bad = chosen.find((x) => x.problem);
    if (bad) throw badRequest(`${bad.name}: ${bad.problem!.toLowerCase()}. Add it under Employees, or leave them out of the file.`);
    const total = chosen.reduce((s, x) => s.plus(x.amount), dec(0));
    if ("payRunId" in source) {
      const net = (await payRunView(ctx, source.payRunId))!.heads.find((h) => h.head === "NET");
      const left = dec(net?.left ?? 0).minus(p.waiting);
      if (total.gt(left)) throw conflict(`Only ${cash(ctx, left)} of net salaries is left to pay: some was already recorded as paid by hand. Leave out those who have been paid.`);
    }
    const body = fileBody(layout.spec, { debitAccount: from.number, debitIfsc: from.ifsc, date: v.payDate, remarks: v.remarks, payments: chosen.map((x) => ({ code: x.code, name: x.name, account: x.account!, ifsc: x.ifsc, bank: x.bank, amount: x.amount, email: x.email })) });
    const made = await tx.salaryBankFile.count({ where: { workspaceId, ...source } });
    const fileName = `${p.label.replace(/[^A-Za-z0-9]+/g, "-")}-${v.payDate}-${made + 1}.${layout.spec.format}`;
    const file = await tx.salaryBankFile.create({
      data: {
        workspaceId, ...source, accountId: v.accountId, payDate: parseISODate(v.payDate), layoutName: layout.name, fileName, content: encrypt(body.toString("base64")), total: money2(total), createdByName: ctx.actor.name,
        lines: { create: chosen.map((x) => ({ employeeId: x.employeeId, amount: x.amount, accountLast4: x.account!.slice(-4) })) },
      },
    });
    await tx.payingAccount.update({ where: { accountId: v.accountId }, data: { layout: v.layout } });
    await audit(tx, { ...meta(ctx), entityType: "payRunId" in source ? "PAY_RUN" : "BONUS", entityId: "payRunId" in source ? source.payRunId : source.bonusRunId, action: "BANK_FILE_MADE", after: { file: fileName, layout: layout.name, from: from.name, people: chosen.length, amount: cash(ctx, total), date: formatDate(v.payDate) } });
    return { id: file.id, name: fileName, people: chosen.length, total: money2(total) };
  }, { timeout: 30000 });
}

export const CONTENT = { csv: "text/csv; charset=utf-8", txt: "text/plain; charset=utf-8", xlsx: XLSX_TYPE } as Record<string, string>;

/** The file as it was made. Each download is recorded: it holds everyone's account numbers. */
export async function bankFileDownload(ctx: ServiceCtx, id: string) {
  requirePayroll(ctx);
  const f = await prisma.salaryBankFile.findFirst({ where: { id, workspaceId: ctx.workspace.id } });
  if (!f) return null;
  if (f.status === "CANCELLED") throw conflict("This file was cancelled, so it can't be downloaded. Make a new one.");
  const content = read(f.content);
  if (content === null) throw conflict("This file can't be read back any more. Mark it as not sent and make a new one.");
  await audit(prisma, { ...meta(ctx), entityType: f.payRunId ? "PAY_RUN" : "BONUS", entityId: (f.payRunId ?? f.bonusRunId)!, action: "BANK_FILE_DOWNLOADED", after: { file: f.fileName } });
  return { name: f.fileName, type: CONTENT[f.fileName.split(".").pop()!] ?? "application/octet-stream", body: Buffer.from(content, "base64") };
}

async function openFile(tx: Tx, ctx: ServiceCtx, id: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM salary_bank_files WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  if (!row) throw notFound("That bank file isn't in this workspace.");
  const f = await tx.salaryBankFile.findUniqueOrThrow({ where: { id } });
  if (f.status !== "CREATED") throw conflict(f.status === "PAID" ? "This file is already marked as paid." : "This file was cancelled.");
  return f;
}

/** The bank took the file: records the net salaries as paid from that account. A bonus paid on its own is already in the books. */
export async function markFilePaid(ctx: ServiceCtx, id: string, raw: { date: string; reference?: string }) {
  requirePayroll(ctx);
  if (!ISO.test(raw.date)) throw badRequest("Choose the date the money left the bank.");
  if (raw.date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The payment date can't be in the future.");
  const reference = (raw.reference ?? "").trim().slice(0, 60);
  return prisma.$transaction(async (tx) => {
    const f = await openFile(tx, ctx, id);
    let txn = null;
    if (f.payRunId) {
      if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Recording payments also needs permission to create transactions.");
      txn = await payHead(tx, ctx, f.payRunId, { head: "NET", accountId: f.accountId, date: raw.date, amount: money2(f.total), reference, bsr: "", serial: "", challan: {} });
    }
    await tx.salaryBankFile.update({ where: { id }, data: { status: "PAID", transactionId: txn?.id ?? null } });
    await audit(tx, { ...meta(ctx), entityType: f.payRunId ? "PAY_RUN" : "BONUS", entityId: (f.payRunId ?? f.bonusRunId)!, transactionId: txn?.id, action: "BANK_FILE_PAID", after: { file: f.fileName, date: formatDate(raw.date), amount: cash(ctx, money2(f.total)), ...(reference ? { reference } : {}) } });
    return { txn, total: money2(f.total) };
  }, { timeout: 30000 });
}

/** The file was never sent, or the bank refused it: everyone in it can go into a new one. */
export async function cancelBankFile(ctx: ServiceCtx, id: string) {
  requirePayroll(ctx);
  return prisma.$transaction(async (tx) => {
    const f = await openFile(tx, ctx, id);
    await tx.salaryBankFile.update({ where: { id }, data: { status: "CANCELLED" } });
    await audit(tx, { ...meta(ctx), entityType: f.payRunId ? "PAY_RUN" : "BONUS", entityId: (f.payRunId ?? f.bonusRunId)!, action: "BANK_FILE_CANCELLED", before: { file: f.fileName, amount: cash(ctx, money2(f.total)) } });
    return f.fileName;
  });
}
