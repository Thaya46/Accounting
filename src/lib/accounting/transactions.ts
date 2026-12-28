import { Prisma, type Transaction, type TransactionStatus } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit, diff } from "@/lib/audit";
import { sha256 } from "@/lib/auth/crypto";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { ApiError, badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { addDays, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, money2, type DecimalLike } from "@/lib/money";
import { isPaymentAccount } from "./account-roles";
import { CASH_SUBTYPES, PAYMENT_SUBTYPES } from "./coa-template";
import { reverseLines, simpleLines, toBaseAmount, validateJournalLines, type JournalLineInput } from "./journal";
import { rescaleCostSplits } from "./cost-splits";
import { later } from "@/lib/later";

export type ServiceCtx = WorkspaceContext & { meta?: { ip?: string; userAgent?: string } };

const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

// ───────────────────────────── Input schema ─────────────────────────────

const amountString = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Enter an amount with at most 2 decimals")
  .refine((v) => dec(v).gt(0), "Amount must be greater than zero");

export const journalLineSchema = z.object({
  accountId: z.string().min(1),
  debit: z.string().trim().default("0"),
  credit: z.string().trim().default("0"),
  description: z.string().max(300).nullish(),
});

export const transactionInputSchema = z
  .object({
    type: z.enum(["INCOME", "EXPENSE", "TRANSFER", "JOURNAL"]),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
    amount: amountString.optional(),
    currency: z.string().length(3).toUpperCase().optional(),
    exchangeRate: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .refine((v) => dec(v).gt(0), "Exchange rate must be positive")
      .optional(),
    description: z.string().trim().min(1, "Description is required").max(500),
    categoryId: z.string().nullish(),
    debitAccountId: z.string().nullish(),
    creditAccountId: z.string().nullish(),
    lines: z.array(journalLineSchema).max(200).optional(),
    isAdjustment: z.boolean().optional(),
    paymentMethod: z.string().max(60).nullish(),
    reference: z.string().max(120).nullish(),
    notes: z.string().max(2000).nullish(),
    customerName: z.string().trim().max(160).nullish(),
    vendorName: z.string().trim().max(160).nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.type !== "JOURNAL" && !v.amount) ctx.addIssue({ code: "custom", path: ["amount"], message: "Amount is required" });
    if (v.type === "JOURNAL" && (!v.lines || v.lines.length < 2)) {
      ctx.addIssue({ code: "custom", path: ["lines"], message: "A journal needs at least two lines" });
    }
  });

export type TransactionInput = z.infer<typeof transactionInputSchema>;

/** memo: a memorandum voucher, kept for reference and never posted until it is turned into a regular one. */
export const intentSchema = z.enum(["draft", "submit", "post", "auto", "memo"]).default("draft");
export type Intent = z.infer<typeof intentSchema>;

// ───────────────────────────── Helpers ─────────────────────────────

export function snapshot(t: Transaction) {
  return {
    date: isoDate(t.date),
    type: t.type,
    amount: money2(t.amount),
    currency: t.currency,
    exchangeRate: t.exchangeRate.toString(),
    description: t.description,
    categoryId: t.categoryId,
    debitAccountId: t.debitAccountId,
    creditAccountId: t.creditAccountId,
    draftLines: t.draftLines,
    paymentMethod: t.paymentMethod,
    reference: t.reference,
    notes: t.notes,
    customerId: t.customerId,
    vendorId: t.vendorId,
    status: t.status,
    isAdjustment: t.isAdjustment,
  };
}

export async function allocateNumber(tx: Tx, workspaceId: string, kind: "transaction" | "journal"): Promise<number> {
  const col = Prisma.raw(kind === "transaction" ? `"nextTransactionNumber"` : `"nextJournalNumber"`);
  const rows = await tx.$queryRaw<{ n: number }[]>`
    UPDATE workspace_settings SET ${col} = ${col} + 1 WHERE "workspaceId" = ${workspaceId} RETURNING (${col} - 1)::int AS n`;
  if (!rows.length) throw new Error("Workspace settings missing");
  return rows[0].n;
}

async function lockTransaction(tx: Tx, ctx: ServiceCtx, id: string) {
  await tx.$queryRaw`SELECT id FROM transactions WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  const txn = await tx.transaction.findFirst({ where: { id, workspaceId: ctx.workspace.id } });
  if (!txn) throw notFound("Transaction not found");
  return txn;
}

export function canViewTransaction(ctx: WorkspaceContext, txn: Pick<Transaction, "createdById" | "workspaceId">) {
  if (txn.workspaceId !== ctx.workspace.id) return false;
  return txn.createdById === ctx.user.id || ctx.permissions.has("TRANSACTION_VIEW");
}

/** Marks vouchers made from expense claims. A rejected one that the claim has replaced must not come back. */
export const CLAIM_REF = "CLAIM:";
async function assertClaimCurrent(tx: Tx, txn: Transaction) {
  if (!txn.externalRef?.startsWith(CLAIM_REF)) return;
  if (!(await tx.expenseClaim.count({ where: { OR: [{ transactionId: txn.id }, { paymentId: txn.id }] } }))) throw conflict("The expense claim behind this voucher was reviewed or paid again since, with another voucher. This one can't be used any more.");
}

function assertCanEditDraft(ctx: WorkspaceContext, txn: Transaction) {
  if (!["DRAFT", "REJECTED"].includes(txn.status)) {
    throw conflict("Only draft or rejected transactions can be edited. Posted entries are corrected by reversal.");
  }
  const own = txn.createdById === ctx.user.id;
  if (!ctx.permissions.has("TRANSACTION_EDIT_DRAFT")) throw forbidden("Missing permission: TRANSACTION_EDIT_DRAFT");
  if (!own && !ctx.permissions.has("TRANSACTION_VIEW")) throw forbidden("You can only edit your own drafts");
}

/**
 * Approval policy: how many people must approve a voucher of this amount before it is posted. The limits
 * are in the workspace base currency, so foreign amounts are converted first.
 */
export function approvalsFor(ctx: WorkspaceContext, amount: Prisma.Decimal | string, exchangeRate: Prisma.Decimal | string = "1"): 0 | 1 | 2 {
  const s = ctx.workspace.settings;
  if (!s) return 0;
  const reaches = (limit: Prisma.Decimal | null) => limit !== null && dec(toBaseAmount(amount, exchangeRate)).gte(dec(limit));
  if (reaches(s.secondApprovalThreshold)) return 2;
  return s.requireApproval || reaches(s.approvalThreshold) ? 1 : 0;
}
export const needsApproval = (ctx: WorkspaceContext, amount: Prisma.Decimal | string, exchangeRate: Prisma.Decimal | string = "1") => approvalsFor(ctx, amount, exchangeRate) > 0;

/**
 * Where a submitted voucher stands, and whether the caller may decide on it. With two approvals, neither can come from
 * whoever entered it (a workspace admin included), and they come from two different people.
 */
export function approvalState(ctx: WorkspaceContext, t: Pick<Transaction, "createdById" | "approvalsNeeded" | "firstApprovedById"> & { amount: DecimalLike; exchangeRate?: DecimalLike }) {
  // Switching the second approval off frees what is waiting for one; switching it on covers what was already submitted.
  const two = Boolean(ctx.workspace.settings?.secondApprovalThreshold) && (t.approvalsNeeded > 1 || approvalsFor(ctx, money2(t.amount), String(t.exchangeRate ?? "1")) === 2);
  const own = t.createdById === ctx.user.id;
  const self = own && !ctx.membership.isAdmin ? "You cannot approve or reject your own transaction. Another approver must review it." : null;
  return {
    needed: two ? (2 as const) : (1 as const),
    /** Approving now records the first of two approvals. */
    first: two && !t.firstApprovedById,
    rejectBlocked: self,
    approveBlocked:
      self ??
      (two && own ? "This amount needs approval by two people other than whoever entered it." : two && t.firstApprovedById === ctx.user.id ? "You gave the first approval. Someone else must give the second." : null),
  };
}

export function duplicateHash(input: { type: string; amount: string; date: string; description: string }) {
  const norm = input.description.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return sha256(`${input.type}|${money2(input.amount)}|${input.date}|${norm}`);
}

function tokens(s: string) {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2 && !["the", "for", "and", "from", "with", "paid", "received"].includes(w)),
  );
}

function similarity(a: string, b: string) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Possible duplicates: same type & amount within the workspace's duplicate window, similar description. */
export async function findPossibleDuplicates(
  db: Tx,
  ctx: WorkspaceContext,
  input: { type: string; amount: string; date: string; description: string },
  excludeId?: string,
) {
  const window = ctx.workspace.settings?.duplicateWindowDays ?? 3;
  const candidates = await db.transaction.findMany({
    where: {
      workspaceId: ctx.workspace.id,
      type: input.type as Transaction["type"],
      amount: new Prisma.Decimal(money2(input.amount)),
      status: { notIn: ["REVERSED", "REJECTED"] },
      date: { gte: parseISODate(addDays(input.date, -window)), lte: parseISODate(addDays(input.date, window)) },
      ...(excludeId ? { NOT: { id: excludeId } } : {}),
    },
    select: { id: true, number: true, date: true, description: true, amount: true, currency: true, createdById: true, createdByName: true, status: true },
    take: 20,
  });
  const exact = duplicateHash(input);
  return candidates
    .map((c) => {
      const score =
        duplicateHash({ type: input.type, amount: c.amount.toString(), date: isoDate(c.date), description: c.description }) === exact
          ? 1
          : similarity(c.description, input.description);
      return { ...c, amount: money2(c.amount), date: isoDate(c.date), score };
    })
    .filter((c) => c.score >= 0.34)
    .sort((a, b) => b.score - a.score);
}

type Resolved = {
  amount: string;
  currency: string;
  exchangeRate: string;
  categoryId: string | null;
  debitAccountId: string | null;
  creditAccountId: string | null;
  draftLines: JournalLineInput[] | null;
  customerId: string | null;
  vendorId: string | null;
};

/**
 * Validates every referenced record against the caller's workspace (no
 * cross-workspace references) and derives debit/credit accounts.
 */
async function resolveInput(db: Tx, ctx: WorkspaceContext, input: TransactionInput): Promise<Resolved> {
  const wsId = ctx.workspace.id;
  const currency = (input.currency ?? ctx.workspace.defaultCurrency).toUpperCase();
  const exchangeRate = currency === ctx.workspace.defaultCurrency ? "1" : (input.exchangeRate ?? "");
  if (!exchangeRate) throw badRequest(`Enter the exchange rate from ${currency} to ${ctx.workspace.defaultCurrency}.`);

  const category = input.categoryId
    ? await db.accountCategory.findFirst({ where: { id: input.categoryId, workspaceId: wsId, isActive: true } })
    : null;
  if (input.categoryId && !category) throw badRequest("Category not found in this workspace");

  let debitAccountId = input.debitAccountId ?? null;
  let creditAccountId = input.creditAccountId ?? null;
  let draftLines: JournalLineInput[] | null = null;
  let amount = input.amount ?? "0";

  if (input.type === "EXPENSE") {
    if (category && category.kind !== "EXPENSE") throw badRequest("Choose an expense category");
    debitAccountId = debitAccountId ?? category?.accountId ?? null;
  } else if (input.type === "INCOME") {
    if (category && category.kind !== "INCOME") throw badRequest("Choose an income category");
    creditAccountId = creditAccountId ?? category?.accountId ?? null;
  } else if (input.type === "TRANSFER") {
    if (debitAccountId && creditAccountId && debitAccountId === creditAccountId) {
      throw badRequest("Transfer accounts must be different");
    }
  } else {
    debitAccountId = null;
    creditAccountId = null;
    draftLines = (input.lines ?? []).map((l) => ({
      accountId: l.accountId,
      debit: money2(l.debit || "0"),
      credit: money2(l.credit || "0"),
      description: l.description ?? null,
    }));
    const v = validateJournalLines(draftLines);
    if (!v.ok) throw badRequest(v.errors[0], v.errors);
    amount = v.totalDebit;
  }

  const ids = [debitAccountId, creditAccountId, ...(draftLines ?? []).map((l) => l.accountId)].filter(Boolean) as string[];
  if (ids.length) {
    const found = await db.account.findMany({ where: { id: { in: ids }, workspaceId: wsId }, select: { id: true, name: true, isActive: true, type: true, subtype: true, currency: true } });
    const byId = new Map(found.map((a) => [a.id, a]));
    for (const id of ids) {
      const a = byId.get(id);
      if (!a) throw badRequest("Account not found in this workspace");
      if (!a.isActive) throw badRequest("One of the selected accounts is inactive");
      if (a.subtype === "INVENTORY") throw badRequest("Stock-in-hand is valued from your stock items. Record stock with invoices, bills or a stock journal, and its opening value under Inventory.");
      // An account kept in a foreign currency takes vouchers in that currency only (a journal is checked when posted).
      if (input.type !== "JOURNAL" && a.currency && a.currency !== ctx.workspace.defaultCurrency && a.currency !== currency) {
        throw badRequest(`${a.name} is kept in ${a.currency}. Enter this voucher in ${a.currency} with the exchange rate.`);
      }
    }
    if (input.type === "TRANSFER") {
      for (const id of [debitAccountId, creditAccountId]) {
        const a = id ? byId.get(id) : null;
        if (a && !isPaymentAccount(a)) {
          throw badRequest("Transfers move money between bank, cash, wallet or card accounts");
        }
      }
    }
  }

  let customerId: string | null = null;
  let vendorId: string | null = null;
  if (input.customerName) {
    const c = await db.customer.upsert({
      where: { workspaceId_name: { workspaceId: wsId, name: input.customerName } },
      create: { workspaceId: wsId, name: input.customerName },
      update: {},
    });
    customerId = c.id;
  }
  if (input.vendorName) {
    const v = await db.vendor.upsert({
      where: { workspaceId_name: { workspaceId: wsId, name: input.vendorName } },
      create: { workspaceId: wsId, name: input.vendorName },
      update: {},
    });
    vendorId = v.id;
  }

  return { amount: money2(amount), currency, exchangeRate, categoryId: category?.id ?? null, debitAccountId, creditAccountId, draftLines, customerId, vendorId };
}

/** Fields still needed before a transaction can be posted (empty = complete). */
export function missingForPosting(t: Pick<Transaction, "type" | "debitAccountId" | "creditAccountId" | "draftLines" | "amount">) {
  const missing: string[] = [];
  if (t.type === "JOURNAL") {
    const lines = (t.draftLines as JournalLineInput[] | null) ?? [];
    if (!validateJournalLines(lines).ok) missing.push("balanced journal lines");
    return missing;
  }
  if (!dec(t.amount).gt(0)) missing.push("amount");
  if (!t.debitAccountId) missing.push(t.type === "INCOME" ? "receiving account" : t.type === "EXPENSE" ? "expense category/account" : "destination account");
  if (!t.creditAccountId) missing.push(t.type === "EXPENSE" ? "payment account" : t.type === "INCOME" ? "income category/account" : "source account");
  return missing;
}

// ───────────────────────────── Commands ─────────────────────────────

export async function createTransaction(
  ctx: ServiceCtx,
  input: TransactionInput,
  opts: { source: "VOICE" | "TEXT" | "MANUAL" | "IMPORT"; intent?: Intent; rawInput?: string | null; aiConfidence?: number | null; db?: Tx; extra?: Partial<Prisma.TransactionUncheckedCreateInput> },
) {
  if (!ctx.permissions.has("TRANSACTION_CREATE") && opts.source !== "IMPORT") throw forbidden("Missing permission: TRANSACTION_CREATE");
  parseISODate(input.date);

  const run = async (tx: Tx) => {
    const r = await resolveInput(tx, ctx, input);
    const number = await allocateNumber(tx, ctx.workspace.id, "transaction");
    const txn = await tx.transaction.create({
      data: {
        workspaceId: ctx.workspace.id,
        number,
        date: parseISODate(input.date),
        type: input.type,
        amount: r.amount,
        currency: r.currency,
        exchangeRate: r.exchangeRate,
        description: input.description,
        categoryId: r.categoryId,
        debitAccountId: r.debitAccountId,
        creditAccountId: r.creditAccountId,
        draftLines: r.draftLines ?? Prisma.DbNull,
        isAdjustment: input.type === "JOURNAL" ? Boolean(input.isAdjustment) : false,
        paymentMethod: input.paymentMethod ?? null,
        reference: input.reference ?? null,
        notes: input.notes ?? null,
        customerId: r.customerId,
        vendorId: r.vendorId,
        source: opts.source,
        rawInput: opts.rawInput ?? null,
        aiConfidence: opts.aiConfidence ?? null,
        duplicateHash: duplicateHash({ type: input.type, amount: r.amount, date: input.date, description: input.description }),
        // Attribution always comes from the authenticated session.
        createdById: ctx.actor.id,
        createdByName: ctx.actor.name,
        ...(opts.intent === "memo" ? { memo: true } : {}),
        ...(opts.extra ?? {}),
      },
    });
    await audit(tx, {
      workspaceId: ctx.workspace.id,
      actor: ctx.actor,
      entityType: "TRANSACTION",
      entityId: txn.id,
      transactionId: txn.id,
      action: "CREATED",
      after: { ...snapshot(txn), source: txn.source, aiConfidence: txn.aiConfidence },
      ip: ctx.meta?.ip,
      userAgent: ctx.meta?.userAgent,
    });

    const intent = opts.intent ?? "draft";
    if (intent === "submit") return submitInTx(tx, ctx, txn.id);
    if (intent === "post") return postInTx(tx, ctx, txn.id);
    if (intent === "auto") {
      const eligible =
        ctx.workspace.settings?.autoPostEnabled &&
        (opts.aiConfidence ?? 0) >= (ctx.workspace.settings?.autoPostMinConfidence ?? 0.9) &&
        missingForPosting(txn).length === 0 &&
        ctx.permissions.has("TRANSACTION_POST") &&
        !needsApproval(ctx, txn.amount, txn.exchangeRate) &&
        (await findPossibleDuplicates(tx, ctx, { type: txn.type, amount: r.amount, date: input.date, description: input.description }, txn.id)).length === 0;
      if (eligible) return postInTx(tx, ctx, txn.id, { autoPosted: true });
    }
    return txn;
  };

  return opts.db ? run(opts.db) : prisma.$transaction(run, TX_OPTIONS);
}

export async function updateDraft(ctx: ServiceCtx, id: string, input: TransactionInput, reason?: string | null) {
  return prisma.$transaction(async (tx) => {
    const before = await lockTransaction(tx, ctx, id);
    assertCanEditDraft(ctx, before);
    if (await tx.billAllocation.count({where:{transactionId:id}})) throw conflict("Billing vouchers retain their original document lines.");
    if (before.externalRef?.startsWith(CLAIM_REF)) throw conflict("This voucher comes from an expense claim. Review or pay the claim again instead.");
    parseISODate(input.date);
    const r = await resolveInput(tx, ctx, input);
    const updated = await tx.transaction.update({
      where: { id },
      data: {
        date: parseISODate(input.date),
        type: input.type,
        amount: r.amount,
        currency: r.currency,
        exchangeRate: r.exchangeRate,
        description: input.description,
        categoryId: r.categoryId,
        debitAccountId: r.debitAccountId,
        creditAccountId: r.creditAccountId,
        draftLines: r.draftLines ?? Prisma.DbNull,
        isAdjustment: input.type === "JOURNAL" ? Boolean(input.isAdjustment) : false,
        paymentMethod: input.paymentMethod ?? null,
        reference: input.reference ?? null,
        notes: input.notes ?? null,
        customerId: r.customerId,
        vendorId: r.vendorId,
        status: "DRAFT",
        // Worked out again for the new amount when it is submitted.
        approvalsNeeded: 1,
        duplicateHash: duplicateHash({ type: input.type, amount: r.amount, date: input.date, description: input.description }),
        updatedById: ctx.actor.id,
        updatedByName: ctx.actor.name,
      },
    });
    const d = diff(snapshot(before), snapshot(updated));
    await audit(tx, {
      workspaceId: ctx.workspace.id,
      actor: ctx.actor,
      entityType: "TRANSACTION",
      entityId: id,
      transactionId: id,
      action: "UPDATED",
      reason: reason ?? null,
      before: d.before,
      after: d.after,
      ip: ctx.meta?.ip,
      userAgent: ctx.meta?.userAgent,
    });
    return updated;
  }, TX_OPTIONS);
}

const telling = new WeakSet<ServiceCtx>();
/** Emails the people concerned once everything is saved: one look covers all the entries a request submitted or decided. */
function tellAboutApprovals(ctx: ServiceCtx) {
  if (!ctx.workspace.settings?.approvalEmails || telling.has(ctx)) return;
  telling.add(ctx);
  later(async () => {
    telling.delete(ctx);
    await (await import("./approval-mail")).sendApprovalNews(ctx.workspace.id);
  });
}

async function submitInTx(tx: Tx, ctx: ServiceCtx, id: string) {
  const txn = await lockTransaction(tx, ctx, id);
  if (!["DRAFT", "REJECTED"].includes(txn.status)) throw conflict("Only drafts can be submitted for approval");
  if (txn.memo) throw conflict("This is a memo voucher. Turn it into a regular voucher first.");
  await assertClaimCurrent(tx, txn);
  const own = txn.createdById === ctx.user.id;
  if (!own && !(ctx.permissions.has("TRANSACTION_EDIT_DRAFT") && ctx.permissions.has("TRANSACTION_VIEW"))) {
    throw forbidden("You can only submit your own drafts");
  }
  const missing = missingForPosting(txn);
  if (missing.length) throw badRequest(`Complete these fields before submitting: ${missing.join(", ")}`, { missing });
  // A supplier payment was judged by the total of its run when it was made, so it never needs fewer than that.
  const needed = Math.max(txn.approvalsNeeded, approvalsFor(ctx, txn.amount, txn.exchangeRate), 1);
  const updated = await tx.transaction.update({
    where: { id },
    data: { status: "PENDING_APPROVAL", approvalsNeeded: needed, ...NO_FIRST_APPROVAL, updatedById: ctx.actor.id, updatedByName: ctx.actor.name },
  });
  await audit(tx, {
    workspaceId: ctx.workspace.id,
    actor: ctx.actor,
    entityType: "TRANSACTION",
    entityId: id,
    transactionId: id,
    action: "SUBMITTED",
    before: { status: txn.status },
    after: { status: updated.status, ...(needed > 1 ? { approvalsNeeded: needed } : {}) },
    ip: ctx.meta?.ip,
    userAgent: ctx.meta?.userAgent,
  });
  tellAboutApprovals(ctx);
  return updated;
}

const NO_FIRST_APPROVAL = { firstApprovedById: null, firstApprovedByName: null, firstApprovedAt: null };

/** Takes back a voucher that isn't posted yet, whatever it was waiting for. It can be submitted again. */
export async function withdrawIn(tx: Tx, ctx: ServiceCtx, id: string, reason: string) {
  const txn = await lockTransaction(tx, ctx, id);
  if (!["DRAFT", "PENDING_APPROVAL", "APPROVED"].includes(txn.status)) throw conflict("Only a voucher that isn't posted yet can be withdrawn.");
  if (txn.createdById !== ctx.user.id && !ctx.permissions.has("TRANSACTION_EDIT_DRAFT")) throw forbidden("You can only withdraw your own vouchers");
  const updated = await tx.transaction.update({ where: { id }, data: { status: "REJECTED", ...NO_FIRST_APPROVAL, approvedById: null, approvedAt: null, updatedById: ctx.actor.id, updatedByName: ctx.actor.name } });
  await audit(tx, {
    workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "TRANSACTION", entityId: id, transactionId: id, action: "WITHDRAWN", reason,
    before: { status: txn.status }, after: { status: updated.status }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
  });
  return updated;
}

export function submitTransaction(ctx: ServiceCtx, id: string) {
  return prisma.$transaction((tx) => submitInTx(tx, ctx, id), TX_OPTIONS);
}

export function decideApproval(ctx: ServiceCtx, id: string, decision: "APPROVED" | "REJECTED", comment?: string | null, postAfter = false) {
  return prisma.$transaction((tx) => decideApprovalIn(tx, ctx, id, decision, comment, postAfter), TX_OPTIONS);
}

/** Approves or rejects a submitted voucher. The first of two approvals leaves it waiting for the second. */
export async function decideApprovalIn(tx: Tx, ctx: ServiceCtx, id: string, decision: "APPROVED" | "REJECTED", comment?: string | null, postAfter = false) {
  if (!ctx.permissions.has("TRANSACTION_APPROVE")) throw forbidden("Missing permission: TRANSACTION_APPROVE");
  if (decision === "REJECTED" && !comment?.trim()) throw badRequest("Give a reason for rejecting");
  {
    const txn = await lockTransaction(tx, ctx, id);
    if (txn.status !== "PENDING_APPROVAL") throw conflict("Only submitted transactions can be approved or rejected");
    const state = approvalState(ctx, txn);
    const blocked = decision === "APPROVED" ? state.approveBlocked : state.rejectBlocked;
    if (blocked) throw forbidden(blocked);
    const first = decision === "APPROVED" && state.first;
    const approval = await tx.approval.create({
      data: {
        workspaceId: ctx.workspace.id,
        transactionId: id,
        decision,
        comment: comment?.trim() || null,
        decidedById: ctx.actor.id,
        decidedByName: ctx.actor.name,
      },
    });
    const updated = await tx.transaction.update({
      where: { id },
      data:
        first
          ? { firstApprovedById: ctx.actor.id, firstApprovedByName: ctx.actor.name, firstApprovedAt: new Date(), updatedById: ctx.actor.id, updatedByName: ctx.actor.name }
          : decision === "APPROVED"
            ? { status: "APPROVED", approvedById: ctx.actor.id, approvedAt: new Date(), updatedById: ctx.actor.id, updatedByName: ctx.actor.name }
            : { status: "REJECTED", ...NO_FIRST_APPROVAL, updatedById: ctx.actor.id, updatedByName: ctx.actor.name },
    });
    await audit(tx, {
      workspaceId: ctx.workspace.id,
      actor: ctx.actor,
      entityType: "TRANSACTION",
      entityId: id,
      transactionId: id,
      action: first ? "FIRST_APPROVED" : decision,
      reason: comment ?? null,
      approvalId: approval.id,
      before: { status: txn.status },
      after: { status: updated.status },
      ip: ctx.meta?.ip,
      userAgent: ctx.meta?.userAgent,
    });
    tellAboutApprovals(ctx);
    if (updated.status === "APPROVED" && postAfter && ctx.permissions.has("TRANSACTION_POST")) {
      return postInTx(tx, ctx, id);
    }
    return updated;
  }
}

export async function postInTx(tx: Tx, ctx: ServiceCtx, id: string, opts: { autoPosted?: boolean } = {}) {
  if (!ctx.permissions.has("TRANSACTION_POST")) throw forbidden("Missing permission: TRANSACTION_POST");
  const txn = await lockTransaction(tx, ctx, id);
  if (txn.memo) throw conflict("This is a memo voucher. Turn it into a regular voucher first.");
  const postable: TransactionStatus[] = ["DRAFT", "APPROVED"];
  if (!postable.includes(txn.status)) {
    throw conflict(txn.status === "POSTED" ? "This transaction is already posted" : `A ${txn.status.toLowerCase().replace("_", " ")} transaction cannot be posted`);
  }
  if (txn.status !== "APPROVED" && needsApproval(ctx, txn.amount, txn.exchangeRate)) {
    throw new ApiError(409, "This transaction needs approval before it can be posted. Submit it for approval.", "APPROVAL_REQUIRED");
  }
  const missing = missingForPosting(txn);
  if (missing.length) throw badRequest(`Complete these fields before posting: ${missing.join(", ")}`, { missing });

  const lines: JournalLineInput[] =
    txn.type === "JOURNAL"
      ? (txn.draftLines as JournalLineInput[])
      : simpleLines(txn.debitAccountId!, txn.creditAccountId!, toBaseAmount(txn.amount, txn.exchangeRate), txn.description);
  const v = validateJournalLines(lines);
  if (!v.ok) throw badRequest(v.errors[0], v.errors);

  const accounts = await tx.account.findMany({ where: { id: { in: lines.map((l) => l.accountId) }, workspaceId: ctx.workspace.id, isActive: true }, select: { id: true, name: true, currency: true } });
  if (new Set(accounts.map((a) => a.id)).size !== new Set(lines.map((l) => l.accountId)).size) {
    throw badRequest("All journal accounts must be active accounts in this workspace");
  }
  withForeignAmounts(ctx, txn, lines, accounts);

  // A receipt or payment settling a bill. (An invoice that used up an advance settles itself: nothing to check.)
  const allocations = await tx.billAllocation.findMany({where:{transactionId:id, type:"AGST_REF"}});
  if (allocations.length && !(await tx.billAllocation.findFirst({where:{transactionId:id, type:"NEW_REF"}}))) {
    const { checkBillBalance } = await import("./billing");
    for (const a of allocations) await checkBillBalance(tx,ctx.workspace.id,a.accountId,a.refNo,a.amount.toString(),txn.date,a.foreignAmount?.toString() ?? null);
  }
  const number = await allocateNumber(tx, ctx.workspace.id, "journal");
  const entry = await tx.journalEntry.create({
    data: {
      workspaceId: ctx.workspace.id,
      number,
      date: txn.date,
      type: txn.type === "JOURNAL" && txn.isAdjustment ? "ADJUSTMENT" : "STANDARD",
      description: txn.description,
      reference: txn.reference,
      totalDebit: v.totalDebit,
      totalCredit: v.totalCredit,
      postedById: ctx.actor.id,
      postedByName: ctx.actor.name,
      lines: {
        create: lines.map((l, i) => ({
          workspaceId: ctx.workspace.id,
          accountId: l.accountId,
          lineNo: i + 1,
          debit: l.debit,
          credit: l.credit,
          description: l.description ?? null,
          foreignAmount: l.foreignAmount ?? null,
        })),
      },
    },
  });
  const updated = await tx.transaction.update({
    where: { id },
    data: {
      status: "POSTED",
      postedById: ctx.actor.id,
      postedAt: new Date(),
      journalEntryId: entry.id,
      updatedById: ctx.actor.id,
      updatedByName: ctx.actor.name,
    },
  });
  await audit(tx, {
    workspaceId: ctx.workspace.id,
    actor: ctx.actor,
    entityType: "TRANSACTION",
    entityId: id,
    transactionId: id,
    action: "POSTED",
    reason: opts.autoPosted ? "Auto-posted: high-confidence AI entry with complete account mapping" : null,
    before: { status: txn.status },
    after: { status: "POSTED", journalEntryId: entry.id, journalNumber: number, lines },
    ip: ctx.meta?.ip,
    userAgent: ctx.meta?.userAgent,
  });
  return updated;
}

/** The prefix of a forex revaluation journal's external reference: it moves foreign accounts in the base currency only. */
export const FX_REVALUATION_REF = "FXREV:";

/**
 * Fills in the foreign-currency amount of each line on a bank or cash account kept in a
 * foreign currency, so that account's balance is known in its own currency as well. A voucher
 * touching such an account has to be in that currency; only a forex revaluation moves it
 * in the base currency alone.
 */
function withForeignAmounts(ctx: ServiceCtx, txn: Transaction, lines: JournalLineInput[], accounts: { id: string; name: string; currency: string | null }[]) {
  const base = ctx.workspace.defaultCurrency;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  // A voucher entered in a foreign currency, or an invoice, bill, receipt or payment priced in one (kept beside the base amounts).
  const own = txn.currency !== base;
  const currency = own ? txn.currency : txn.foreignCurrency;
  const rate = own ? dec(txn.exchangeRate) : txn.foreignRate ? dec(txn.foreignRate) : null;
  for (const l of lines) {
    const a = byId.get(l.accountId);
    if (!a?.currency || a.currency === base) continue;
    if (txn.externalRef?.startsWith(FX_REVALUATION_REF)) {
      l.foreignAmount = "0.00";
      continue;
    }
    if (currency !== a.currency || !rate?.gt(0)) {
      throw badRequest(`${a.name} is kept in ${a.currency}. Enter this voucher in ${a.currency} with the exchange rate, so its ${a.currency} balance stays right.`);
    }
    const amount = dec(l.debit).gt(0) ? dec(l.debit) : dec(l.credit);
    // A simple voucher is one amount; a journal's lines are in the base currency, so convert back.
    l.foreignAmount = own && txn.type !== "JOURNAL" ? money2(txn.amount) : money2(amount.div(rate));
  }
}

export function postTransaction(ctx: ServiceCtx, id: string) {
  return prisma.$transaction((tx) => postInTx(tx, ctx, id), TX_OPTIONS);
}

/**
 * Turns a memo voucher into a regular one: kept as a draft, submitted for approval, or posted.
 * Its date and details stay as they were; edit the draft first to change them.
 */
export function convertMemo(ctx: ServiceCtx, id: string, intent: "draft" | "submit" | "post") {
  return prisma.$transaction(async (tx) => {
    const txn = await lockTransaction(tx, ctx, id);
    if (!txn.memo) throw conflict("This voucher isn't a memo.");
    const own = txn.createdById === ctx.user.id;
    if (!own && !ctx.permissions.has("TRANSACTION_EDIT_DRAFT")) throw forbidden("You can only convert your own memo vouchers");
    await tx.transaction.update({ where: { id }, data: { memo: false, updatedById: ctx.actor.id, updatedByName: ctx.actor.name } });
    await audit(tx, {
      workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "TRANSACTION", entityId: id, transactionId: id, action: "MEMO_CONVERTED",
      before: { memo: true }, after: { memo: false, then: intent }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    if (intent === "submit") return submitInTx(tx, ctx, id);
    if (intent === "post") return postInTx(tx, ctx, id);
    return tx.transaction.findUniqueOrThrow({ where: { id } });
  }, TX_OPTIONS);
}

/**
 * Reverses a posted transaction with a mirror-image journal entry. The original
 * entry and its attribution stay untouched.
 */
export async function reverseTransaction(ctx: ServiceCtx, id: string, reason: string, date?: string | null) {
  return prisma.$transaction((tx) => reverseTransactionIn(tx, ctx, id, reason, date), TX_OPTIONS);
}

/** Reverses a posted transaction inside a database transaction the caller holds. */
export async function reverseTransactionIn(tx: Tx, ctx: ServiceCtx, id: string, reason: string, date?: string | null) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Missing permission: TRANSACTION_REVERSE");
  if (!reason?.trim()) throw badRequest("A reason is required to reverse a transaction");
  {
    const txn = await lockTransaction(tx, ctx, id);
    if (txn.status !== "POSTED" || !txn.journalEntryId) throw conflict("Only posted transactions can be reversed");
    const original = await tx.journalEntry.findUniqueOrThrow({ where: { id: txn.journalEntryId }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    const reversalDate = date ?? todayInTimeZone(ctx.workspace.timeZone);
    if (parseISODate(reversalDate) < original.date) throw badRequest("The reversal date cannot be before the original entry date");

    if (await tx.transaction.count({ where: { workspaceId: ctx.workspace.id, originalTransactionId: id, status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] } } })) {
      throw conflict("Reverse the credit or debit notes against this document first.");
    }
    const paidClaim = await tx.expenseClaim.findFirst({ where: { transactionId: id, payment: { status: { notIn: ["REVERSED", "REJECTED"] } } }, select: { number: true } });
    if (paidClaim) throw conflict(`Expense claim ${paidClaim.number} was paid. Reverse its payment first.`);
    const deposited = await tx.tdsEntry.findFirst({ where: { transactionId: id, challan: { transaction: { status: { notIn: ["REVERSED", "REJECTED"] } } } }, include: { challan: true } });
    if (deposited?.challan) throw conflict(`Its ${deposited.kind} was deposited with challan ${deposited.challan.serialNo} of ${isoDate(deposited.challan.date)}. Reverse that deposit first.`);
    // Its own bills and advances (a journal can hold several), then the ledgers it settled.
    const bills = await tx.billAllocation.findMany({where:{transactionId:id}});
    for (const accountId of [...new Set(bills.map((b) => b.accountId))].sort()) await tx.$queryRaw`SELECT id FROM accounts WHERE id=${accountId} FOR UPDATE`;
    for (const bill of bills) {
      // An advance used up by an invoice stays until that invoice is reversed.
      if (bill.type === "ADVANCE") {
        const used = await tx.advanceAdjustment.findFirst({ where: { advanceId: id, invoice: { status: { notIn: ["REVERSED", "REJECTED"] } } }, include: { invoice: { select: { invoiceNumber: true, reference: true } } } });
        if (used) throw conflict(`This advance was adjusted against invoice ${used.invoice.invoiceNumber ?? used.invoice.reference}. Reverse that invoice first.`);
      }
      // The invoice's own advance adjustment isn't a payment against it.
      if (bill.type === "NEW_REF" && await tx.billAllocation.count({where:{workspaceId:ctx.workspace.id,accountId:bill.accountId,refNo:bill.refNo,type:"AGST_REF",transactionId:{not:id},
        transaction:{OR:[{status:"POSTED"},{status:"REVERSED",reversalEntry:{date:{gt:parseISODate(reversalDate)}}}]}}})) {
        throw conflict("Reverse the payments and notes allocated to it first, and choose a date on or after their reversal.");
      }
    }
    const lines = reverseLines(original.lines);
    const v = validateJournalLines(lines);
    if (!v.ok) throw badRequest(v.errors[0]);
    const number = await allocateNumber(tx, ctx.workspace.id, "journal");
    const reversal = await tx.journalEntry.create({
      data: {
        workspaceId: ctx.workspace.id,
        number,
        date: parseISODate(reversalDate),
        type: "REVERSAL",
        description: `Reversal of ${original.description}`,
        reference: txn.reference,
        reversesEntryId: original.id,
        totalDebit: v.totalDebit,
        totalCredit: v.totalCredit,
        postedById: ctx.actor.id,
        postedByName: ctx.actor.name,
        lines: {
          create: lines.map((l, i) => ({
            workspaceId: ctx.workspace.id,
            accountId: l.accountId,
            lineNo: i + 1,
            debit: l.debit,
            credit: l.credit,
            description: l.description,
            foreignAmount: l.foreignAmount ?? null,
          })),
        },
      },
    });
    const updated = await tx.transaction.update({
      where: { id },
      data: {
        status: "REVERSED",
        reversedById: ctx.actor.id,
        reversedAt: new Date(),
        reversalEntryId: reversal.id,
        reversalReason: reason.trim(),
        updatedById: ctx.actor.id,
        updatedByName: ctx.actor.name,
      },
    });
    await audit(tx, {
      workspaceId: ctx.workspace.id,
      actor: ctx.actor,
      entityType: "TRANSACTION",
      entityId: id,
      transactionId: id,
      action: "REVERSED",
      reason: reason.trim(),
      reversalId: reversal.id,
      before: { status: "POSTED", journalEntryId: original.id },
      after: { status: "REVERSED", reversalEntryId: reversal.id, reversalNumber: number, reversalDate },
      ip: ctx.meta?.ip,
      userAgent: ctx.meta?.userAgent,
    });
    return updated;
  }
}

/** Loads one transaction with everything the detail page needs, enforcing visibility. */
export async function getTransactionDetail(ctx: WorkspaceContext, id: string) {
  const txn = await prisma.transaction.findFirst({
    where: { id, workspaceId: ctx.workspace.id },
    include: {
      category: { select: { id: true, name: true } },
      debitAccount: { select: { id: true, code: true, name: true } },
      creditAccount: { select: { id: true, code: true, name: true } },
      customer: { select: { id: true, name: true } },
      vendor: { select: { id: true, name: true } },
      createdBy: { select: { id: true, seq: true, name: true, email: true, status: true, platformRole: true } },
      updatedBy: { select: { id: true, name: true } },
      approvedBy: { select: { id: true, name: true } },
      postedBy: { select: { id: true, name: true } },
      reversedBy: { select: { id: true, name: true } },
      journalEntry: { include: { lines: { include: { account: { select: { code: true, name: true } } }, orderBy: { lineNo: "asc" } } } },
      reversalEntry: { include: { lines: { include: { account: { select: { code: true, name: true } } }, orderBy: { lineNo: "asc" } } } },
      approvals: { orderBy: { createdAt: "asc" } },
      importJob: { select: { id: true, fileName: true } },
    },
  });
  if (!txn || !canViewTransaction(ctx, txn)) return null;
  const auditEvents = await prisma.auditEvent.findMany({
    where: { workspaceId: ctx.workspace.id, transactionId: id },
    orderBy: { createdAt: "asc" },
  });
  return { txn, auditEvents };
}

export { CASH_SUBTYPES, PAYMENT_SUBTYPES };

// ───────────────────────────── Altering a posted voucher ─────────────────────────────

/** A posted voucher's entry, cancelled for an alteration: the entry and the one that cancels it. */
export type Cancelled = { txn: Transaction; old: { id: string; number: number; date: Date; description: string; lines: { accountId: string; debit: Prisma.Decimal; credit: Prisma.Decimal; description: string | null }[] }; cancelId: string; cancelNumber: number };

/** What changed in an alteration, as label / before / after. */
export type VersionChange = { label: string; before: string; after: string };

/**
 * First half of altering a posted voucher, inside a database transaction the caller holds: its entry is
 * cancelled by a mirror-image entry of the same date, so the period it was in shows it no more.
 * The caller has checked that the voucher can be altered.
 */
export async function cancelForAlterIn(tx: Tx, ctx: ServiceCtx, id: string): Promise<Cancelled> {
  if (!ctx.permissions.has("TRANSACTION_POST") || !ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Altering a posted voucher needs the permissions to post and to reverse vouchers.");
  const txn = await lockTransaction(tx, ctx, id);
  if (txn.status !== "POSTED" || !txn.journalEntryId) throw conflict("Only posted vouchers can be altered.");
  const old = await tx.journalEntry.findUniqueOrThrow({ where: { id: txn.journalEntryId }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  const lines = reverseLines(old.lines);
  const v = validateJournalLines(lines);
  if (!v.ok) throw badRequest(v.errors[0]);
  const number = await allocateNumber(tx, ctx.workspace.id, "journal");
  const cancel = await tx.journalEntry.create({
    data: {
      workspaceId: ctx.workspace.id,
      number,
      date: old.date,
      type: "REVERSAL",
      description: `Altered: ${old.description}`,
      reference: old.reference,
      reversesEntryId: old.id,
      totalDebit: v.totalDebit,
      totalCredit: v.totalCredit,
      postedById: ctx.actor.id,
      postedByName: ctx.actor.name,
      lines: { create: lines.map((l, i) => ({ workspaceId: ctx.workspace.id, accountId: l.accountId, lineNo: i + 1, debit: l.debit, credit: l.credit, description: l.description, foreignAmount: l.foreignAmount ?? null })) },
    },
  });
  return { txn, old, cancelId: cancel.id, cancelNumber: number };
}

/**
 * Second half of altering a posted voucher: posts its new entry, keeps the earlier version, and points the voucher
 * at the new entry. `extra` sets other voucher fields (an invoice's party, GST and so on). The number, the
 * person who entered it and when stay as they were.
 */
export async function postAlteredIn(
  tx: Tx,
  ctx: ServiceCtx,
  c: Cancelled,
  input: TransactionInput,
  history: { reason: string; documents?: Prisma.InputJsonValue; expectedVersion?: number | null; /** Changes the entry doesn't show (a due date, an HSN code). */ changes?: VersionChange[] },
  extra: Prisma.TransactionUncheckedUpdateInput = {},
) {
  const { txn, old } = c;
  const reason = history.reason.trim();
  if (!reason) throw badRequest("Give a reason for the change.");
  const date = parseISODate(input.date);
  const closed = (await tx.workspaceSettings.findUnique({ where: { workspaceId: ctx.workspace.id }, select: { closedThrough: true } }))?.closedThrough;
  if (closed && date <= closed) throw conflict(`The books are closed through ${isoDate(closed)}. Choose a later date.`);
  const versions = await tx.transactionVersion.count({ where: { transactionId: txn.id } });
  if (history.expectedVersion != null && history.expectedVersion !== versions) throw conflict("This voucher was changed after you opened it. Open it again and redo your changes.");

  const r = await resolveInput(tx, ctx, input);
  const next = {
    ...txn,
    type: input.type,
    amount: new Prisma.Decimal(r.amount),
    currency: r.currency,
    exchangeRate: new Prisma.Decimal(r.exchangeRate),
    description: input.description,
    debitAccountId: r.debitAccountId,
    creditAccountId: r.creditAccountId,
    draftLines: (r.draftLines ?? null) as Prisma.JsonValue,
    ...(extra as Partial<Transaction>),
  } as Transaction;
  if (needsApproval(ctx, next.amount, next.exchangeRate)) throw conflict("At this amount the voucher needs approval. Reverse it and enter it again for approval.");
  const missing = missingForPosting(next);
  if (missing.length) throw badRequest(`Complete these fields: ${missing.join(", ")}`, { missing });
  const lines: JournalLineInput[] = next.type === "JOURNAL" ? (r.draftLines ?? []) : simpleLines(next.debitAccountId!, next.creditAccountId!, toBaseAmount(next.amount, next.exchangeRate), next.description);
  const v = validateJournalLines(lines);
  if (!v.ok) throw badRequest(v.errors[0], v.errors);
  const accounts = await tx.account.findMany({ where: { id: { in: [...new Set([...lines.map((l) => l.accountId), ...old.lines.map((l) => l.accountId)])] }, workspaceId: ctx.workspace.id }, select: { id: true, name: true, currency: true, isActive: true } });
  const active = new Set(accounts.filter((a) => a.isActive).map((a) => a.id));
  if (lines.some((l) => !active.has(l.accountId))) throw badRequest("All journal accounts must be active accounts in this workspace");
  withForeignAmounts(ctx, next, lines, accounts);

  const number = await allocateNumber(tx, ctx.workspace.id, "journal");
  const entry = await tx.journalEntry.create({
    data: {
      workspaceId: ctx.workspace.id,
      number,
      date,
      type: input.type === "JOURNAL" && input.isAdjustment ? "ADJUSTMENT" : "STANDARD",
      description: input.description,
      reference: input.reference ?? null,
      totalDebit: v.totalDebit,
      totalCredit: v.totalCredit,
      postedById: ctx.actor.id,
      postedByName: ctx.actor.name,
      lines: { create: lines.map((l, i) => ({ workspaceId: ctx.workspace.id, accountId: l.accountId, lineNo: i + 1, debit: l.debit, credit: l.credit, description: l.description ?? null, foreignAmount: l.foreignAmount ?? null })) },
    },
  });

  // What changed: the voucher's own details, then each ledger's amount.
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const changes: VersionChange[] = [];
  const note = (label: string, before: string | null | undefined, after: string | null | undefined) => {
    if ((before ?? "") !== (after ?? "")) changes.push({ label, before: before || "—", after: after || "—" });
  };
  note("Date", isoDate(old.date), input.date);
  note("Amount", money2(txn.amount), money2(next.amount));
  note("Narration", txn.description, input.description);
  note("Reference", txn.reference, input.reference ?? null);
  note("Party", txn.partyName, next.partyName);
  note("Party GSTIN", txn.partyGstin, next.partyGstin);
  note("Invoice number", txn.invoiceNumber, next.invoiceNumber);
  note("Place of supply", txn.placeOfSupply, next.placeOfSupply);
  note("Payment method", txn.paymentMethod, input.paymentMethod ?? null);
  note("Notes", txn.notes, input.notes ?? null);
  const net = (ls: { accountId: string; debit: Prisma.Decimal | string; credit: Prisma.Decimal | string }[]) => {
    const m = new Map<string, Prisma.Decimal>();
    for (const l of ls) m.set(l.accountId, (m.get(l.accountId) ?? dec(0)).plus(dec(l.debit)).minus(dec(l.credit)));
    return m;
  };
  const was = net(old.lines);
  const now = net(lines);
  const side = (n: Prisma.Decimal | undefined) => (!n || n.isZero() ? "—" : `${n.gt(0) ? "Dr" : "Cr"} ${money2(n.abs())}`);
  for (const a of new Set([...was.keys(), ...now.keys()])) {
    if (!(was.get(a) ?? dec(0)).eq(now.get(a) ?? dec(0))) changes.push({ label: names.get(a) ?? "Ledger", before: side(was.get(a)), after: side(now.get(a)) });
  }
  const describe = (ls: { description?: string | null }[]) => ls.map((l) => l.description ?? "").join("\n");
  if (describe(old.lines) !== describe(lines)) changes.push({ label: "Line details", before: "as before", after: "changed" });
  changes.push(...(history.changes ?? []));
  changes.push(...(await rescaleCostSplits(tx, ctx.workspace.id, txn.id, old.lines, lines)));
  if (!changes.length) throw badRequest("Nothing was changed. Change something, or go back to the voucher.");

  await tx.transactionVersion.create({
    data: {
      workspaceId: ctx.workspace.id,
      transactionId: txn.id,
      version: versions + 1,
      journalEntryId: old.id,
      cancelEntryId: c.cancelId,
      snapshot: {
        voucher: { ...snapshot(txn), voucherType: txn.voucherType, invoiceNumber: txn.invoiceNumber, partyName: txn.partyName, partyGstin: txn.partyGstin, placeOfSupply: txn.placeOfSupply,
          taxableAmount: txn.taxableAmount?.toString() ?? null, cgstAmount: txn.cgstAmount?.toString() ?? null, sgstAmount: txn.sgstAmount?.toString() ?? null, igstAmount: txn.igstAmount?.toString() ?? null },
        entry: { number: old.number, date: isoDate(old.date), lines: old.lines.map((l) => ({ account: names.get(l.accountId) ?? l.accountId, accountId: l.accountId, debit: money2(l.debit), credit: money2(l.credit), description: l.description })) },
        ...(history.documents ? { documents: history.documents } : {}),
      } as Prisma.InputJsonValue,
      changes: changes as unknown as Prisma.InputJsonValue,
      reason,
      alteredById: ctx.actor.id,
      alteredByName: ctx.actor.name,
    },
  });
  const updated = await tx.transaction.update({
    where: { id: txn.id },
    data: {
      date,
      type: input.type,
      amount: r.amount,
      currency: r.currency,
      exchangeRate: r.exchangeRate,
      description: input.description,
      categoryId: r.categoryId,
      debitAccountId: r.debitAccountId,
      creditAccountId: r.creditAccountId,
      draftLines: r.draftLines ?? Prisma.DbNull,
      isAdjustment: input.type === "JOURNAL" ? Boolean(input.isAdjustment) : false,
      paymentMethod: input.paymentMethod ?? null,
      reference: input.reference ?? null,
      notes: input.notes ?? null,
      customerId: r.customerId,
      vendorId: r.vendorId,
      duplicateHash: duplicateHash({ type: input.type, amount: r.amount, date: input.date, description: input.description }),
      ...extra,
      journalEntryId: entry.id,
      updatedById: ctx.actor.id,
      updatedByName: ctx.actor.name,
    },
  });
  await audit(tx, {
    workspaceId: ctx.workspace.id,
    actor: ctx.actor,
    entityType: "TRANSACTION",
    entityId: txn.id,
    transactionId: txn.id,
    action: "ALTERED",
    reason,
    before: { version: versions + 1, journalEntryId: old.id, journalNumber: old.number },
    after: { version: versions + 2, journalEntryId: entry.id, journalNumber: number, cancelledBy: c.cancelNumber, changes },
    ip: ctx.meta?.ip,
    userAgent: ctx.meta?.userAgent,
  });
  return updated;
}
