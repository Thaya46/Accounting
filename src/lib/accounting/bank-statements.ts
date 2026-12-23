/**
 * Bank statements: upload the bank's CSV, match each line to an entry in the books (or make one
 * from it), then reconcile the matched lines against the statement's closing balance.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, money2 } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import { parseStatement, referenceTokens, StatementError } from "./statement-parse";
import { completeReconciliation, isReconcilable } from "./reconciliation";
import { clearFromStatement } from "./cheques";
import { isParty, moneyEntry } from "./bank-entries";
import { billShare } from "./billing";
import { CURRENT_ENTRY } from "./entry-filter";
import { isMoneyAccount } from "./account-roles";

export type LineStatus = "UNMATCHED" | "MATCHED" | "CREATED" | "IGNORED";
const WINDOW_DAYS = 7;
const DAY = 86_400_000;

const need = (ctx: ServiceCtx) => {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Bank statements need the Manage accounts permission.");
};

/** Accounts a statement can be uploaded for. */
export async function statementAccounts(workspaceId: string) {
  // Statements are matched in the books' currency, so a foreign-currency account is reconciled by hand.
  const accounts = await prisma.account.findMany({ where: { workspaceId, isActive: true, currency: null }, orderBy: { name: "asc" }, select: { id: true, name: true, subtype: true } });
  return accounts.filter((a) => isReconcilable(a.subtype) && a.subtype !== "CASH").map((a) => ({ id: a.id, name: a.name }));
}

export async function statementList(workspaceId: string) {
  const [statements, counts] = await Promise.all([
    prisma.bankStatement.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 100, include: { account: { select: { name: true } } } }),
    prisma.bankStatementLine.groupBy({ by: ["statementId", "status"], where: { workspaceId }, _count: true }),
  ]);
  return statements.map((s) => {
    const by = (st: LineStatus) => counts.find((c) => c.statementId === s.id && c.status === st)?._count ?? 0;
    return {
      id: s.id, bank: s.account.name, fileName: s.fileName, fromDate: isoDate(s.fromDate), toDate: isoDate(s.toDate), closingBalance: s.closingBalance ? money2(s.closingBalance) : null,
      lines: s.lineCount, matched: by("MATCHED") + by("CREATED"), unmatched: by("UNMATCHED"), ignored: by("IGNORED"), createdByName: s.createdByName, createdAt: s.createdAt,
    };
  });
}

// ───────────────────────── Import ─────────────────────────

export async function importStatement(ctx: ServiceCtx, input: { accountId: string; fileName: string; text: string | string[][] }) {
  need(ctx);
  const workspaceId = ctx.workspace.id;
  const account = await prisma.account.findFirst({ where: { id: input.accountId, workspaceId, isActive: true } });
  if (!account || !isReconcilable(account.subtype) || account.subtype === "CASH") throw badRequest("Choose a bank, card or wallet account.");
  if (account.currency) throw badRequest(`${account.name} is kept in ${account.currency}. Statement upload matches amounts in the books' currency, so reconcile this account by hand.`);
  let parsed;
  try {
    parsed = parseStatement(input.text);
  } catch (e) {
    if (e instanceof StatementError) throw badRequest(e.message);
    throw e;
  }
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (parsed.rows.some((r) => r.date > today)) throw badRequest("Some rows are dated in the future. Check the dates are day-month-year.");
  // The same row twice on a day is kept twice; the same rows in an overlapping statement are skipped.
  const seen = new Map<string, number>();
  const rows = parsed.rows.map((r) => {
    const key = `${r.date}|${r.amount}|${r.description.toLowerCase()}|${r.reference ?? ""}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { ...r, fingerprint: createHash("sha256").update(`${key}|${n}`).digest("hex") };
  });
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${account.id} FOR UPDATE`;
      const existing = new Set((await tx.bankStatementLine.findMany({ where: { accountId: account.id, fingerprint: { in: rows.map((r) => r.fingerprint) } }, select: { fingerprint: true } })).map((r) => r.fingerprint));
      const fresh = rows.filter((r) => !existing.has(r.fingerprint));
      if (!fresh.length) throw conflict("Every row of this statement was uploaded before. Nothing new to add.");
      const dates = rows.map((r) => r.date).sort();
      // Banks list oldest first or newest first; the closing balance is on the latest row.
      const withBalance = rows.filter((r) => r.balance !== null);
      const oldestFirst = rows[0].date <= rows[rows.length - 1].date;
      const closing = withBalance.length ? (oldestFirst ? withBalance[withBalance.length - 1] : withBalance[0]).balance : null;
      const statement = await tx.bankStatement.create({
        data: {
          workspaceId, accountId: account.id, fileName: input.fileName.slice(0, 200) || "statement.csv", fromDate: parseISODate(dates[0]), toDate: parseISODate(dates[dates.length - 1]),
          closingBalance: closing, lineCount: fresh.length, skipped: parsed.skipped + (rows.length - fresh.length), createdById: ctx.actor.id, createdByName: ctx.actor.name,
        },
      });
      await tx.bankStatementLine.createMany({
        data: fresh.map((r, i) => ({ statementId: statement.id, workspaceId, accountId: account.id, lineNo: i + 1, date: parseISODate(r.date), description: r.description, reference: r.reference, amount: r.amount, balance: r.balance, fingerprint: r.fingerprint })),
      });
      const matched = await autoMatch(tx, ctx, statement.id);
      await audit(tx, {
        workspaceId, actor: ctx.actor, entityType: "BANK_STATEMENT", entityId: statement.id, action: "IMPORTED",
        after: { account: account.name, file: input.fileName, from: formatDate(dates[0]), to: formatDate(dates[dates.length - 1]), rows: fresh.length, alreadyUploaded: rows.length - fresh.length, matched },
        ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
      });
      return { id: statement.id, added: fresh.length, duplicates: rows.length - fresh.length, skipped: parsed.skipped, matched, columns: parsed.columns };
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

// ───────────────────────── Matching ─────────────────────────

type Candidate = { id: string; date: Date; amount: string; tokens: Set<string>; transactionId: string | null };

async function candidates(tx: Tx, workspaceId: string, accountId: string, from: Date, to: Date): Promise<Candidate[]> {
  const lines = await tx.journalLine.findMany({
    where: { workspaceId, accountId, reconciledAt: null, statementLine: null, journalEntry: { date: { gte: from, lte: to }, ...CURRENT_ENTRY } },
    select: {
      id: true, debit: true, credit: true, description: true,
      journalEntry: { select: { date: true, reference: true, description: true, transaction: { select: { id: true, reference: true } }, reversalOfTxn: { select: { reference: true } } } },
    },
  });
  return lines.map((l) => ({
    id: l.id,
    date: l.journalEntry.date,
    amount: money2(dec(l.debit).minus(dec(l.credit))),
    tokens: referenceTokens(l.journalEntry.reference, l.journalEntry.transaction?.reference, l.journalEntry.reversalOfTxn?.reference, l.description, l.journalEntry.description),
    transactionId: l.journalEntry.transaction?.id ?? null,
  }));
}

/** Links a statement line to a journal line, and clears the cheque behind it. */
async function link(tx: Tx, workspaceId: string, line: { id: string; date: Date }, cand: { id: string; transactionId: string | null }, status: "MATCHED" | "CREATED" = "MATCHED") {
  await tx.bankStatementLine.update({ where: { id: line.id }, data: { status, journalLineId: cand.id, ...(cand.transactionId ? { transactionId: cand.transactionId } : {}) } });
  if (cand.transactionId) await clearFromStatement(tx, workspaceId, cand.transactionId, line.date);
}

/**
 * Pairs each unmatched line with an unreconciled entry of the same amount within a week,
 * preferring one that carries the same cheque or reference number, then the nearest date.
 * Lines made into entries that were waiting for approval are linked once those are posted.
 */
export async function autoMatch(tx: Tx, ctx: ServiceCtx, statementId: string) {
  const workspaceId = ctx.workspace.id;
  const statement = await tx.bankStatement.findFirst({ where: { id: statementId, workspaceId } });
  if (!statement) throw notFound("That statement isn't in this workspace.");
  let matched = 0;
  const waiting = await tx.bankStatementLine.findMany({ where: { statementId, status: "CREATED", journalLineId: null, transactionId: { not: null } } });
  for (const l of waiting) {
    const t = await tx.transaction.findUnique({ where: { id: l.transactionId! }, select: { status: true, journalEntryId: true } });
    if (t?.status !== "POSTED" || !t.journalEntryId) continue;
    const jl = await tx.journalLine.findFirst({ where: { journalEntryId: t.journalEntryId, accountId: l.accountId, statementLine: null } });
    if (jl) await tx.bankStatementLine.update({ where: { id: l.id }, data: { journalLineId: jl.id } }), matched++;
  }
  const open = await tx.bankStatementLine.findMany({ where: { statementId, status: "UNMATCHED" }, orderBy: [{ date: "asc" }, { lineNo: "asc" }] });
  if (!open.length) return matched;
  const from = new Date(Math.min(...open.map((l) => l.date.getTime())) - WINDOW_DAYS * DAY);
  const to = new Date(Math.max(...open.map((l) => l.date.getTime())) + WINDOW_DAYS * DAY);
  const pool = await candidates(tx, workspaceId, statement.accountId, from, to);
  const taken = new Set<string>();
  // Lines with a reference number go first, so a cheque claims its own entry.
  const scored = open.flatMap((l) => {
    const amount = money2(l.amount);
    const tokens = referenceTokens(l.reference, l.description);
    return pool
      .filter((c) => c.amount === amount && Math.abs(c.date.getTime() - l.date.getTime()) <= WINDOW_DAYS * DAY)
      .map((c) => ({ line: l, cand: c, ref: [...tokens].some((t) => c.tokens.has(t)), gap: Math.abs(c.date.getTime() - l.date.getTime()) }));
  });
  scored.sort((a, b) => Number(b.ref) - Number(a.ref) || a.gap - b.gap || a.line.lineNo - b.line.lineNo);
  const done = new Set<string>();
  for (const s of scored) {
    if (done.has(s.line.id) || taken.has(s.cand.id)) continue;
    done.add(s.line.id);
    taken.add(s.cand.id);
    await link(tx, workspaceId, s.line, s.cand);
    matched++;
  }
  return matched;
}

export async function rematch(ctx: ServiceCtx, statementId: string) {
  need(ctx);
  return prisma.$transaction((tx) => autoMatch(tx, ctx, statementId), { maxWait: 10_000, timeout: 60_000 });
}

async function lockLine(tx: Tx, ctx: ServiceCtx, lineId: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM bank_statement_lines WHERE id = ${lineId} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  if (!row) throw notFound("That statement line isn't in this workspace.");
  return tx.bankStatementLine.findUniqueOrThrow({ where: { id: lineId }, include: { journalLine: { select: { reconciledAt: true } } } });
}

/** Unreconciled entries of the same amount near the line's date, for matching by hand. */
export async function lineCandidates(ctx: ServiceCtx, lineId: string) {
  need(ctx);
  const line = await prisma.bankStatementLine.findFirst({ where: { id: lineId, workspaceId: ctx.workspace.id } });
  if (!line) return [];
  const amount = dec(line.amount);
  const rows = await prisma.journalLine.findMany({
    where: {
      workspaceId: ctx.workspace.id, accountId: line.accountId, reconciledAt: null, statementLine: null,
      ...(amount.gt(0) ? { debit: amount.toFixed(2) } : { credit: amount.abs().toFixed(2) }),
      journalEntry: { date: { gte: new Date(line.date.getTime() - 60 * DAY), lte: new Date(line.date.getTime() + 60 * DAY) } },
    },
    select: { id: true, description: true, journalEntry: { select: { date: true, number: true, description: true, transaction: { select: { number: true } } } } },
    orderBy: { journalEntry: { date: "asc" } },
    take: 50,
  });
  return rows
    .map((r) => ({ id: r.id, date: isoDate(r.journalEntry.date), entry: r.journalEntry.transaction?.number ?? null, journal: r.journalEntry.number, description: r.journalEntry.description || r.description || "" }))
    .sort((a, b) => Math.abs(parseISODate(a.date).getTime() - line.date.getTime()) - Math.abs(parseISODate(b.date).getTime() - line.date.getTime()));
}

export async function matchLine(ctx: ServiceCtx, lineId: string, journalLineId: string) {
  need(ctx);
  return prisma.$transaction(async (tx) => {
    const line = await lockLine(tx, ctx, lineId);
    if (line.status !== "UNMATCHED") throw conflict("This line is already matched or ignored.");
    const jl = await tx.journalLine.findFirst({
      where: { id: journalLineId, workspaceId: ctx.workspace.id, accountId: line.accountId },
      include: { statementLine: { select: { id: true } }, journalEntry: { select: { transaction: { select: { id: true } } } } },
    });
    if (!jl) throw badRequest("Choose an entry on this account.");
    if (jl.reconciledAt) throw conflict("That entry is already reconciled.");
    if (jl.statementLine) throw conflict("That entry is already matched to another statement line.");
    if (!dec(jl.debit).minus(dec(jl.credit)).eq(dec(line.amount))) throw badRequest("The entry's amount is different from the statement line.");
    await link(tx, ctx.workspace.id, line, { id: jl.id, transactionId: jl.journalEntry.transaction?.id ?? null });
  });
}

export async function unmatchLine(ctx: ServiceCtx, lineId: string) {
  need(ctx);
  return prisma.$transaction(async (tx) => {
    const line = await lockLine(tx, ctx, lineId);
    if (line.journalLine?.reconciledAt) throw conflict("This line is already reconciled.");
    if (line.status === "UNMATCHED") return;
    await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: "UNMATCHED", journalLineId: null, transactionId: null } });
  });
}

export async function ignoreLine(ctx: ServiceCtx, lineId: string, ignore: boolean) {
  need(ctx);
  return prisma.$transaction(async (tx) => {
    const line = await lockLine(tx, ctx, lineId);
    if (ignore && line.status !== "UNMATCHED") throw conflict("Only an unmatched line can be ignored.");
    if (!ignore && line.status !== "IGNORED") return;
    await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: ignore ? "IGNORED" : "UNMATCHED" } });
  });
}

export const createFromLineInput = z.object({
  ledgerId: z.string().min(1, "ledger"),
  /** The bills it settles, and how much of each; the rest stays on account. */
  bills: z.array(billShare).max(100).optional().default([]),
  narration: z.string().trim().max(300).optional().default(""),
});

/** Books the line as a receipt, payment or contra entry against the chosen ledger. */
export async function createFromLine(ctx: ServiceCtx, lineId: string, raw: z.input<typeof createFromLineInput>) {
  need(ctx);
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Making entries needs permission to create transactions.");
  const v = createFromLineInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    const line = await lockLine(tx, ctx, lineId);
    if (line.status !== "UNMATCHED") throw conflict("This line is already matched or ignored.");
    const [bank, other] = await Promise.all([
      tx.account.findFirstOrThrow({ where: { id: line.accountId } }),
      tx.account.findFirst({ where: { id: v.ledgerId, workspaceId: ctx.workspace.id, isActive: true } }),
    ]);
    if (!other || other.id === bank.id) throw badRequest("Choose the ledger this money came from or went to.");
    const moneyIn = dec(line.amount).gt(0);
    const txn = await moneyEntry(tx, ctx, {
      bank, other, amount: money2(dec(line.amount).abs()), moneyIn, date: isoDate(line.date), bills: v.bills,
      description: v.narration || line.description, lineText: line.description, reference: line.reference, paymentMethod: "Bank transfer",
    });
    const posted = await tx.transaction.findUniqueOrThrow({ where: { id: txn.id }, select: { status: true, journalEntryId: true } });
    const jl = posted.journalEntryId ? await tx.journalLine.findFirst({ where: { journalEntryId: posted.journalEntryId, accountId: bank.id } }) : null;
    await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: "CREATED", transactionId: txn.id, journalLineId: jl?.id ?? null } });
    return txn;
  });
}

// ───────────────────────── View, reconcile, delete ─────────────────────────

export async function statementView(ctx: ServiceCtx, id: string, filter: LineStatus | "ALL" = "ALL") {
  const s = await prisma.bankStatement.findFirst({ where: { id, workspaceId: ctx.workspace.id }, include: { account: { select: { id: true, name: true, type: true } } } });
  if (!s) return null;
  const [lines, counts, lastRec] = await Promise.all([
    prisma.bankStatementLine.findMany({
      where: { statementId: id, ...(filter === "ALL" ? {} : filter === "MATCHED" ? { status: { in: ["MATCHED", "CREATED"] } } : { status: filter }) },
      orderBy: [{ date: "asc" }, { lineNo: "asc" }],
      include: {
        journalLine: { select: { reconciledAt: true, journalEntry: { select: { number: true, date: true, transaction: { select: { id: true, number: true } }, reversalOfTxn: { select: { id: true, number: true } } } } } },
        transaction: { select: { id: true, number: true, status: true } },
      },
    }),
    prisma.bankStatementLine.groupBy({ by: ["status"], where: { statementId: id }, _count: true, _sum: { amount: true } }),
    prisma.reconciliation.findFirst({ where: { workspaceId: ctx.workspace.id, accountId: s.accountId }, orderBy: [{ statementDate: "desc" }, { createdAt: "desc" }], select: { statementDate: true } }),
  ]);
  const by = (st: LineStatus) => counts.find((c) => c.status === st)?._count ?? 0;
  const ready = await prisma.bankStatementLine.count({ where: { statementId: id, journalLineId: { not: null }, journalLine: { reconciledAt: null } } });
  return {
    id: s.id, bank: s.account, fileName: s.fileName, fromDate: isoDate(s.fromDate), toDate: isoDate(s.toDate), closingBalance: s.closingBalance ? money2(s.closingBalance) : null,
    skipped: s.skipped, createdByName: s.createdByName, createdAt: s.createdAt,
    counts: { all: counts.reduce((n, c) => n + c._count, 0), unmatched: by("UNMATCHED"), matched: by("MATCHED") + by("CREATED"), ignored: by("IGNORED"), toReconcile: ready },
    lastReconciled: lastRec ? isoDate(lastRec.statementDate) : null,
    lines: lines.map((l) => {
      const je = l.journalLine?.journalEntry;
      const entry = je ? (je.transaction ?? je.reversalOfTxn) : null;
      return {
        id: l.id, date: isoDate(l.date), description: l.description, reference: l.reference, amount: money2(l.amount), balance: l.balance ? money2(l.balance) : null, status: l.status as LineStatus,
        entry: entry ? { id: entry.id, number: entry.number, date: isoDate(je!.date), reversal: !je!.transaction } : l.transaction ? { id: l.transaction.id, number: l.transaction.number, date: null, reversal: false } : null,
        waiting: l.status === "CREATED" && !l.journalLineId,
        reconciled: Boolean(l.journalLine?.reconciledAt),
      };
    }),
  };
}
export type StatementLineView = NonNullable<Awaited<ReturnType<typeof statementView>>>["lines"][number];

/** Reconciles the matched lines up to the statement's last day against its closing balance. */
export async function reconcileStatement(ctx: ServiceCtx, id: string, input: { balance: string; acceptDifference: boolean }) {
  need(ctx);
  const s = await prisma.bankStatement.findFirst({ where: { id, workspaceId: ctx.workspace.id } });
  if (!s) throw notFound("That statement isn't in this workspace.");
  const lines = await prisma.bankStatementLine.findMany({
    where: { statementId: id, journalLineId: { not: null }, journalLine: { reconciledAt: null } },
    select: { journalLineId: true, journalLine: { select: { journalEntry: { select: { date: true } } } } },
  });
  const inside = lines.filter((l) => l.journalLine!.journalEntry.date <= s.toDate);
  if (!inside.length) throw badRequest("No matched lines are waiting to be reconciled.");
  const result = await completeReconciliation(ctx, { accountId: s.accountId, statementDate: isoDate(s.toDate), statementBalance: input.balance, lineIds: inside.map((l) => l.journalLineId!), acceptDifference: input.acceptDifference });
  return { ...result, later: lines.length - inside.length };
}

export async function deleteStatement(ctx: ServiceCtx, id: string) {
  need(ctx);
  return prisma.$transaction(async (tx) => {
    const s = await tx.bankStatement.findFirst({ where: { id, workspaceId: ctx.workspace.id }, include: { account: { select: { name: true } } } });
    if (!s) throw notFound("That statement isn't in this workspace.");
    const reconciled = await tx.bankStatementLine.count({ where: { statementId: id, journalLine: { reconciledAt: { not: null } } } });
    if (reconciled) throw conflict(`${reconciled} of its lines are reconciled, so the statement has to stay. Entries made from it are kept either way.`);
    await tx.bankStatement.delete({ where: { id } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "BANK_STATEMENT", entityId: id, action: "DELETED", before: { account: s.account.name, file: s.fileName, from: formatDate(isoDate(s.fromDate)), to: formatDate(isoDate(s.toDate)) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  });
}

/** Ledgers a statement line can be booked against, parties first. */
export async function lineLedgers(workspaceId: string, bankId: string) {
  const accounts = await prisma.account.findMany({ where: { workspaceId, isActive: true, id: { not: bankId } }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true, subtype: true, partyType: true } });
  return accounts.map((a) => ({ id: a.id, name: a.name, group: isParty(a) ? "Customers and suppliers" : isMoneyAccount(a) ? "Your other accounts (contra)" : a.type === "INCOME" ? "Income" : a.type === "EXPENSE" ? "Expenses" : "Other ledgers", party: isParty(a) }));
}
