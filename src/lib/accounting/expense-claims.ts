/**
 * Expense claims: what employees spent for the business and claim back, with photos of the bills. Whoever keeps
 * the books reviews a claim, which books the expenses against "Staff claims payable", and pays it from a bank or
 * cash account. Both vouchers follow the usual approval limits, and the claim shows wherever they have got to.
 */
import { createHash } from "node:crypto";
import type { Prisma, TransactionStatus } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/auth/rate-limit";
import { addDays, formatDate, isoDate, parseISODate } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { later } from "@/lib/later";
import { dec, formatMoney, money2, sumDec } from "@/lib/money";
import { isMoneyAccount } from "./account-roles";
import { intentFor, moneyEntry } from "./bank-entries";
import { fileTypeOf, MAX_SCAN_BYTES } from "./bill-scans";
import { BILL_LEDGERS, nextDocumentNumber } from "./billing";
import { peopleWho, requireEmployee, tell, tellEmployee, todayFor, type StaffMember } from "./staff";
import { ensureLedger } from "./system-ledgers";
import { CLAIM_REF, createTransaction, type ServiceCtx } from "./transactions";

export const MAX_LINES = 50;
export const MAX_RECEIPTS = 20;
/** How old an expense can be and still be claimed. */
const BACK_DAYS = 400;
const DEAD: TransactionStatus[] = ["REJECTED", "REVERSED"];

// ───────────────────────── Where a claim has got to ─────────────────────────

export type ClaimState = "DRAFT" | "SUBMITTED" | "REJECTED" | "BOOKING" | "TO_PAY" | "PAYING" | "PAID";
export const CLAIM_STATE: Record<ClaimState, { label: string; mine: string; badge: "muted" | "warning" | "danger" | "info" | "success" }> = {
  DRAFT: { label: "Not sent yet", mine: "Not sent yet", badge: "muted" },
  SUBMITTED: { label: "To review", mine: "Being reviewed", badge: "warning" },
  REJECTED: { label: "Sent back", mine: "Sent back to you", badge: "danger" },
  BOOKING: { label: "Entry waiting for approval", mine: "Being reviewed", badge: "warning" },
  TO_PAY: { label: "To be paid", mine: "Approved, to be paid", badge: "info" },
  PAYING: { label: "Payment waiting for approval", mine: "Approved, to be paid", badge: "info" },
  PAID: { label: "Paid", mine: "Paid", badge: "success" },
};

const live = (t: { status: TransactionStatus } | null) => (t && !DEAD.includes(t.status) ? t : null);
/** A rejected or reversed voucher puts the claim back where it was before that voucher. */
export function claimState(c: { status: string; transaction: { status: TransactionStatus } | null; payment: { status: TransactionStatus } | null }): ClaimState {
  if (c.status !== "APPROVED") return c.status as ClaimState;
  const booked = live(c.transaction), paid = live(c.payment);
  if (!booked) return "SUBMITTED";
  if (booked.status !== "POSTED") return "BOOKING";
  return !paid ? "TO_PAY" : paid.status === "POSTED" ? "PAID" : "PAYING";
}

const VOUCHERS = { transaction: { select: { id: true, number: true, status: true, date: true } }, payment: { select: { id: true, number: true, status: true, date: true } } } satisfies Prisma.ExpenseClaimInclude;
const LIST = { ...VOUCHERS, employee: { select: { id: true, name: true, code: true, userId: true } }, _count: { select: { lines: true, receipts: true } } } satisfies Prisma.ExpenseClaimInclude;

const listView = (c: Prisma.ExpenseClaimGetPayload<{ include: typeof LIST }>) => ({
  id: c.id, number: c.number, title: c.title, state: claimState(c), total: money2(c.approvedTotal && c.status === "APPROVED" ? c.approvedTotal : c.total), asked: money2(c.total), employee: { id: c.employee.id, name: c.employee.name, code: c.employee.code },
  lines: c._count.lines, receipts: c._count.receipts, sentAt: c.submittedAt?.toISOString() ?? null, createdAt: c.createdAt.toISOString(),
  paidOn: c.payment?.status === "POSTED" ? isoDate(c.payment.date) : null, bookedOn: c.transaction?.status === "POSTED" ? isoDate(c.transaction.date) : null,
});
export type ClaimRow = ReturnType<typeof listView>;

/** The kinds of expense an employee chooses from: the workspace's own expense categories. */
export const claimCategories = (workspaceId: string) =>
  prisma.accountCategory.findMany({ where: { workspaceId, kind: "EXPENSE", isActive: true, account: { type: "EXPENSE", isActive: true } }, orderBy: { name: "asc" }, select: { id: true, name: true } });

// ───────────────────────── The employee's side ─────────────────────────

export async function myClaims(ctx: ServiceCtx, me: StaffMember) {
  return (await prisma.expenseClaim.findMany({ where: { workspaceId: ctx.workspace.id, employeeId: me.id }, include: LIST, orderBy: { createdAt: "desc" }, take: 200 })).map(listView);
}

const amount = z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/).refine((v) => Number(v) > 0);
export const claimInput = z.object({
  title: z.string().trim().min(3).max(120),
  lines: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), description: z.string().trim().min(2).max(200), categoryId: z.string().max(40).optional().default(""), amount })).min(1).max(MAX_LINES),
});

const EDITABLE = ["DRAFT", "REJECTED"];
async function lockClaim(tx: Tx, workspaceId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM expense_claims WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  const c = await tx.expenseClaim.findFirst({ where: { id, workspaceId }, include: { ...VOUCHERS, employee: { select: { id: true, name: true, userId: true } }, lines: { orderBy: { lineNo: "asc" } }, _count: { select: { receipts: true } } } });
  if (!c) throw notFound("That claim isn't here any more. Reload the page.");
  return c;
}
async function lockMine(tx: Tx, ctx: ServiceCtx, me: StaffMember, id: string, change = true) {
  const c = await lockClaim(tx, ctx.workspace.id, id);
  if (c.employeeId !== me.id) throw notFound("That claim isn't here any more. Reload the page.");
  if (change && !EDITABLE.includes(c.status)) throw conflict("This claim was already sent. Take it back first to change it.");
  return c;
}
const log = (tx: Tx, ctx: ServiceCtx, c: { id: string; number: string }, action: string, after: object, o: { reason?: string | null; transactionId?: string } = {}) =>
  audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "EXPENSE_CLAIM", entityId: c.id, action, after: { claim: c.number, ...after }, reason: o.reason ?? null, transactionId: o.transactionId ?? null, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });

export async function saveClaim(ctx: ServiceCtx, id: string | null, raw: z.input<typeof claimInput>) {
  const me = await requireEmployee(ctx);
  const v = claimInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const today = todayFor(ctx);
  for (const l of v.lines) {
    if (l.date > today) throw badRequest(`${formatDate(l.date)} is in the future. Claim an expense once you have paid it.`);
    if (l.date < addDays(today, -BACK_DAYS)) throw badRequest(`${formatDate(l.date)} is too long ago to claim here. Ask your accounts team.`);
  }
  const wanted = [...new Set(v.lines.map((l) => l.categoryId).filter(Boolean))];
  if (wanted.length && (await prisma.accountCategory.count({ where: { workspaceId, id: { in: wanted }, kind: "EXPENSE" } })) !== wanted.length) throw badRequest("One of the kinds of expense isn't available any more. Reload the page.");
  const total = money2(sumDec(v.lines.map((l) => l.amount)));
  const lines = v.lines.map((l, i) => ({ workspaceId, lineNo: i + 1, date: parseISODate(l.date), description: l.description, categoryId: l.categoryId || null, amount: l.amount }));
  return prisma.$transaction(async (tx) => {
    if (id) {
      const c = await lockMine(tx, ctx, me, id);
      await tx.expenseClaimLine.deleteMany({ where: { claimId: id } });
      await tx.expenseClaim.update({ where: { id }, data: { title: v.title, total, lines: { create: lines } } });
      await log(tx, ctx, c, "CLAIM_CHANGED", { title: v.title, total, expenses: lines.length });
      return { id, number: c.number };
    }
    if ((await tx.expenseClaim.count({ where: { employeeId: me.id, status: "DRAFT" } })) >= 20) throw conflict("You have 20 claims that aren't sent yet. Send or delete some of them first.");
    const number = await nextDocumentNumber(tx, workspaceId, "EXPENSE_CLAIM", today, ctx.workspace.fyStartMonth, "EC", async (n) => Boolean(await tx.expenseClaim.findUnique({ where: { workspaceId_number: { workspaceId, number: n } }, select: { id: true } })));
    const c = await tx.expenseClaim.create({ data: { workspaceId, employeeId: me.id, number, title: v.title, total, createdById: ctx.user.id, createdByName: ctx.actor.name, lines: { create: lines } } });
    await log(tx, ctx, c, "CLAIM_MADE", { employee: me.name, title: v.title, total, expenses: lines.length });
    return { id: c.id, number };
  });
}

export async function addReceipt(ctx: ServiceCtx, claimId: string, file: { name: string; bytes: Uint8Array }) {
  const me = await requireEmployee(ctx);
  if (!file.bytes.length || file.bytes.length > MAX_SCAN_BYTES) throw badRequest("Each file can be up to 4 MB.");
  const contentType = fileTypeOf(file.bytes);
  if (!contentType) throw badRequest("Add a photo (JPEG, PNG or WebP) or a PDF.");
  const digest = createHash("sha256").update(file.bytes).digest("hex");
  const name = file.name.split(/[\\/]/).pop()?.trim().slice(0, 200) || "receipt";
  return prisma.$transaction(async (tx) => {
    const c = await lockMine(tx, ctx, me, claimId);
    if (c._count.receipts >= MAX_RECEIPTS) throw conflict(`A claim can have up to ${MAX_RECEIPTS} files. Send this one and put the rest in another claim.`);
    if (await tx.expenseReceipt.findUnique({ where: { claimId_digest: { claimId, digest } }, select: { id: true } })) throw conflict("This file is already on the claim.");
    const r = await tx.expenseReceipt.create({ data: { workspaceId: ctx.workspace.id, claimId, name, contentType, size: file.bytes.length, digest, data: Buffer.from(file.bytes) }, select: { id: true, name: true } });
    await log(tx, ctx, c, "RECEIPT_ADDED", { file: name });
    return r;
  });
}

export async function removeReceipt(ctx: ServiceCtx, claimId: string, receiptId: string) {
  const me = await requireEmployee(ctx);
  return prisma.$transaction(async (tx) => {
    const c = await lockMine(tx, ctx, me, claimId);
    const r = await tx.expenseReceipt.findFirst({ where: { id: receiptId, claimId }, select: { id: true, name: true } });
    if (!r) throw notFound("That file isn't on the claim any more. Reload the page.");
    await tx.expenseReceipt.delete({ where: { id: r.id } });
    await log(tx, ctx, c, "RECEIPT_REMOVED", { file: r.name });
    return r.name;
  });
}

const cash = (ctx: ServiceCtx, v: Prisma.Decimal | string) => formatMoney(money2(v), ctx.workspace.defaultCurrency, { decimals: true });
/** Whoever reviews claims: they can record entries and see everyone's. */
const REVIEW = ["TRANSACTION_CREATE", "TRANSACTION_VIEW"] as const;
export const mayReview = (ctx: ServiceCtx) => REVIEW.every((p) => ctx.permissions.has(p));

export async function sendClaim(ctx: ServiceCtx, id: string) {
  const me = await requireEmployee(ctx);
  const limit = await rateLimit(`claim-send:${me.id}`, 30, 3600);
  if (!limit.allowed) throw conflict("That's a lot of claims in an hour. Please try again later.");
  const done = await prisma.$transaction(async (tx) => {
    const c = await lockMine(tx, ctx, me, id);
    if (!c.lines.length || !dec(c.total).gt(0)) throw badRequest("Add at least one expense first.");
    await tx.expenseClaim.update({ where: { id }, data: { status: "SUBMITTED", submittedAt: new Date(), approvedTotal: null, decidedById: null, decidedByName: null, decidedAt: null, decisionNote: null } });
    await log(tx, ctx, c, "CLAIM_SENT", { employee: me.name, total: money2(c.total), files: c._count.receipts });
    return { number: c.number, title: c.title, total: cash(ctx, c.total), files: c._count.receipts };
  });
  later(async () => tell(ctx.workspace, await peopleWho(ctx.workspace.id, [...REVIEW], ctx.user.id), {
    subject: `${me.name} claims ${done.total}: ${done.title}`, button: "Review the claim", path: `/claims/${id}`,
    lines: [`${me.name} sent expense claim ${done.number} for ${done.total}, with ${done.files === 1 ? "1 file" : `${done.files || "no"} files`}.`],
  }));
  return done;
}

export async function takeBackClaim(ctx: ServiceCtx, id: string) {
  const me = await requireEmployee(ctx);
  return prisma.$transaction(async (tx) => {
    const c = await lockMine(tx, ctx, me, id, false);
    if (c.status !== "SUBMITTED") throw conflict(c.status === "APPROVED" ? "This claim was already approved." : "This claim isn't sent.");
    await tx.expenseClaim.update({ where: { id }, data: { status: "DRAFT", submittedAt: null } });
    await log(tx, ctx, c, "CLAIM_TAKEN_BACK", { employee: me.name });
    return c.number;
  });
}

export async function deleteClaim(ctx: ServiceCtx, id: string) {
  const me = await requireEmployee(ctx);
  return prisma.$transaction(async (tx) => {
    const c = await lockMine(tx, ctx, me, id);
    await tx.expenseClaim.delete({ where: { id } });
    await log(tx, ctx, c, "CLAIM_DELETED", { employee: me.name, title: c.title, total: money2(c.total) });
    return c.number;
  });
}

// ───────────────────────── One claim, for either side ─────────────────────────

const canSee = (ctx: ServiceCtx, c: { status: string; employee: { userId: string | null } }) => c.employee.userId === ctx.user.id || (c.status !== "DRAFT" && ctx.permissions.has("TRANSACTION_VIEW"));

export async function claimView(ctx: ServiceCtx, id: string) {
  const workspaceId = ctx.workspace.id;
  const c = await prisma.expenseClaim.findFirst({
    where: { id, workspaceId },
    include: {
      ...VOUCHERS, employee: { select: { id: true, name: true, code: true, department: true, userId: true, isActive: true } },
      lines: { orderBy: { lineNo: "asc" }, include: { category: { select: { name: true, accountId: true } }, account: { select: { id: true, name: true } } } },
      receipts: { orderBy: { createdAt: "asc" }, select: { id: true, name: true, contentType: true, size: true, digest: true } },
    },
  });
  if (!c || !canSee(ctx, c)) return null;
  return {
    id: c.id, number: c.number, title: c.title, state: claimState(c), total: money2(c.total), approvedTotal: c.status === "APPROVED" && c.approvedTotal ? money2(c.approvedTotal) : null,
    employee: { id: c.employee.id, name: c.employee.name, code: c.employee.code, department: c.employee.department },
    /** This person's own claim, which someone else has to review unless they are a Workspace Admin. */
    mine: c.employee.userId === ctx.user.id,
    sentAt: c.submittedAt?.toISOString() ?? null, decidedBy: c.decidedByName, decidedAt: c.decidedAt?.toISOString() ?? null, note: c.decisionNote,
    lines: c.lines.map((l) => ({
      id: l.id, date: isoDate(l.date), description: l.description, categoryId: l.categoryId, category: l.category?.name ?? null, amount: money2(l.amount),
      approved: l.approvedAmount === null ? null : money2(l.approvedAmount), accountId: l.accountId ?? l.category?.accountId ?? null, account: l.account?.name ?? null,
    })),
    receipts: c.receipts,
    voucher: c.transaction && { id: c.transaction.id, number: c.transaction.number, status: c.transaction.status, date: isoDate(c.transaction.date) },
    payment: c.payment && { id: c.payment.id, number: c.payment.number, status: c.payment.status, date: isoDate(c.payment.date) },
  };
}
export type ClaimView = NonNullable<Awaited<ReturnType<typeof claimView>>>;

export async function receiptFile(ctx: ServiceCtx, claimId: string, receiptId: string) {
  const r = await prisma.expenseReceipt.findFirst({ where: { id: receiptId, claimId, workspaceId: ctx.workspace.id }, select: { name: true, contentType: true, data: true, claim: { select: { status: true, employee: { select: { userId: true } } } } } });
  if (!r || !canSee(ctx, r.claim)) throw notFound("File not found.");
  return { name: r.name, contentType: r.contentType, data: r.data };
}

// ───────────────────────── Reviewing ─────────────────────────

function requireReview(ctx: ServiceCtx) {
  if (!mayReview(ctx)) throw forbidden("Reviewing claims needs permission to create and view transactions.");
}

export const claimsWaiting = (workspaceId: string) =>
  prisma.expenseClaim.count({ where: { workspaceId, OR: [{ status: "SUBMITTED" }, { status: "APPROVED", OR: [{ transactionId: null }, { transaction: { status: { in: DEAD } } }] }] } });

/** Every claim that was sent, newest first. */
export async function listClaims(ctx: ServiceCtx) {
  if (!ctx.permissions.has("TRANSACTION_VIEW")) throw forbidden("Seeing claims needs permission to view transactions.");
  return (await prisma.expenseClaim.findMany({ where: { workspaceId: ctx.workspace.id, status: { not: "DRAFT" } }, include: LIST, orderBy: [{ submittedAt: "desc" }], take: 500 })).map(listView);
}

/** What a reviewer needs beside the claim: ledgers to book to, and files that were used before. */
export async function reviewHelp(ctx: ServiceCtx, claim: ClaimView) {
  const workspaceId = ctx.workspace.id;
  const digests = claim.receipts.map((r) => r.digest);
  const [ledgers, twice, bills, settings] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, isActive: true, ...BILL_LEDGERS }, orderBy: [{ type: "desc" }, { name: "asc" }], select: { id: true, name: true, type: true } }),
    digests.length ? prisma.expenseReceipt.findMany({ where: { workspaceId, digest: { in: digests }, claimId: { not: claim.id }, claim: { status: { not: "DRAFT" } } }, select: { digest: true, claim: { select: { id: true, number: true, employee: { select: { name: true } } } } } }) : [],
    digests.length ? prisma.billScan.findMany({ where: { workspaceId, digest: { in: digests } }, select: { digest: true, status: true, transaction: { select: { invoiceNumber: true, number: true } } } }) : [],
    prisma.workspaceSettings.findUnique({ where: { workspaceId }, select: { closedThrough: true } }),
  ]);
  const today = todayFor(ctx);
  const last = claim.lines.map((l) => l.date).sort().at(-1) ?? today;
  const closed = settings?.closedThrough ? isoDate(settings.closedThrough) : null;
  return {
    ledgers, today, closed, date: closed && last <= closed ? today : last,
    used: claim.receipts.flatMap((r) => {
      const c = twice.find((t) => t.digest === r.digest), b = bills.find((x) => x.digest === r.digest);
      return c ? [{ id: r.id, name: r.name, where: `claim ${c.claim.number} of ${c.claim.employee.name}`, claimId: c.claim.id as string | null }]
        : b ? [{ id: r.id, name: r.name, where: b.transaction ? `bill ${b.transaction.invoiceNumber ?? b.transaction.number}` : "a supplier's bill waiting to be entered", claimId: null }] : [];
    }),
  };
}

export const reviewInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().trim().max(500).optional().default(""),
  lines: z.array(z.object({ id: z.string().min(1), accountId: z.string().min(1), amount: z.string().trim().regex(/^\d{1,9}(\.\d{1,2})?$/) })).min(1).max(MAX_LINES),
});

const payableLedger = (tx: Tx, ctx: ServiceCtx) =>
  ensureLedger(tx, ctx, "STAFF-CLAIMS", { name: "Staff claims payable", type: "LIABILITY", subtype: "CURRENT_LIABILITY", groups: ["Provisions", "Current Liabilities"], description: "Expenses employees paid for the business, until they are paid back." });

/** A claim that can be decided on: sent, or approved with a voucher that was since rejected or reversed. */
async function lockForReview(tx: Tx, ctx: ServiceCtx, id: string) {
  const c = await lockClaim(tx, ctx.workspace.id, id);
  if (claimState(c) !== "SUBMITTED") throw conflict(c.status === "DRAFT" || c.status === "REJECTED" ? "This claim isn't waiting for a review. Reload the page." : "This claim was already reviewed. Reload the page.");
  if (live(c.payment)) throw conflict(`This claim was paid with voucher ${c.payment!.number}. Reverse that payment first.`);
  if (c.employee.userId === ctx.user.id && !ctx.membership.isAdmin) throw forbidden("You can't review your own claim. Someone else must.");
  return c;
}

/** Approves a claim, in full or in part, and books it. */
export async function approveClaim(ctx: ServiceCtx, id: string, raw: z.input<typeof reviewInput>) {
  requireReview(ctx);
  const v = reviewInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  if (v.date > todayFor(ctx)) throw badRequest("The entry can't be dated in the future.");
  const done = await prisma.$transaction(async (tx) => {
    const c = await lockForReview(tx, ctx, id);
    const given = new Map(v.lines.map((l) => [l.id, l]));
    if (given.size !== c.lines.length || c.lines.some((l) => !given.has(l.id))) throw conflict("The claim has changed since you opened it. Reload the page.");
    const ledgers = new Map((await tx.account.findMany({ where: { workspaceId, isActive: true, ...BILL_LEDGERS, id: { in: v.lines.map((l) => l.accountId) } }, select: { id: true, name: true } })).map((a) => [a.id, a]));
    const booked = c.lines.map((l) => ({ line: l, ...given.get(l.id)! }));
    for (const b of booked) {
      if (dec(b.amount).gt(b.line.amount)) throw badRequest(`${b.line.description}: you can approve up to ${cash(ctx, b.line.amount)}, what was claimed.`);
      if (dec(b.amount).gt(0) && !ledgers.has(b.accountId)) throw badRequest(`${b.line.description}: choose the ledger to book it to.`);
    }
    const total = money2(sumDec(booked.map((b) => b.amount)));
    if (!dec(total).gt(0)) throw badRequest("Nothing is approved. Send the claim back with a reason instead.");
    if (dec(total).lt(c.total) && v.note.length < 3) throw badRequest("You are approving less than was claimed. Say why, so they know.");
    const payable = await payableLedger(tx, ctx);
    const what = `Expense claim ${c.number}, ${c.employee.name}: ${c.title}`.slice(0, 500);
    const txn = await createTransaction(ctx, {
      type: "JOURNAL", date: v.date, description: what, reference: c.number,
      lines: [
        ...booked.filter((b) => dec(b.amount).gt(0)).map((b) => ({ accountId: b.accountId, debit: money2(b.amount), credit: "0", description: `${formatDate(isoDate(b.line.date))}: ${b.line.description}`.slice(0, 300) })),
        { accountId: payable.id, debit: "0", credit: total, description: `${c.employee.name}, ${c.number}` },
      ],
    }, { db: tx, source: "MANUAL", intent: intentFor(ctx, total), extra: { voucherType: "JOURNAL" } });
    // Marked only now: a voucher carrying the mark is checked against its claim whenever it is submitted.
    await tx.transaction.update({ where: { id: txn.id }, data: { externalRef: `${CLAIM_REF}${id}` } });
    for (const b of booked) await tx.expenseClaimLine.update({ where: { id: b.id }, data: { approvedAmount: b.amount, accountId: ledgers.has(b.accountId) ? b.accountId : null } });
    await tx.expenseClaim.update({ where: { id }, data: { status: "APPROVED", approvedTotal: total, transactionId: txn.id, paymentId: null, decidedById: ctx.actor.id, decidedByName: ctx.actor.name, decidedAt: new Date(), decisionNote: v.note || null } });
    await log(tx, ctx, c, "CLAIM_APPROVED", { employee: c.employee.name, claimed: money2(c.total), approved: total }, { reason: v.note || null, transactionId: txn.id });
    return { number: c.number, employeeId: c.employeeId, name: c.employee.name, total: cash(ctx, total), claimed: cash(ctx, c.total), less: dec(total).lt(c.total), posted: txn.status === "POSTED" };
  }, { timeout: 30000 });
  // An entry that still needs approval may yet be refused: they hear once the claim is settled, from its page.
  if (done.posted) {
    later(() => tellEmployee(ctx.workspace, done.employeeId, {
      subject: `Your expense claim ${done.number} is approved`, button: "See your claim", path: `/me/claims/${id}`,
      lines: [done.less ? `${ctx.actor.name} approved ${done.total} of the ${done.claimed} you claimed.` : `${ctx.actor.name} approved your claim for ${done.total}. It will be paid to you next.`, ...(v.note ? [`Note: ${v.note}`] : [])],
    }));
  }
  return done;
}

/** Sends a claim back to the employee, who can change it and send it again. */
export async function refuseClaim(ctx: ServiceCtx, id: string, reason: string) {
  requireReview(ctx);
  const why = reason.trim().slice(0, 500);
  if (why.length < 3) throw badRequest("Say what is wrong, so they can put it right.");
  const done = await prisma.$transaction(async (tx) => {
    const c = await lockForReview(tx, ctx, id);
    await tx.expenseClaim.update({ where: { id }, data: { status: "REJECTED", approvedTotal: null, transactionId: null, paymentId: null, decidedById: ctx.actor.id, decidedByName: ctx.actor.name, decidedAt: new Date(), decisionNote: why } });
    await log(tx, ctx, c, "CLAIM_SENT_BACK", { employee: c.employee.name, total: money2(c.total) }, { reason: why });
    return { number: c.number, employeeId: c.employeeId, name: c.employee.name };
  });
  later(() => tellEmployee(ctx.workspace, done.employeeId, { subject: `Your expense claim ${done.number} was sent back`, button: "Change the claim", path: `/me/claims/${id}`, lines: [`${ctx.actor.name} sent your claim back: ${why}`, "You can change it and send it again."] }));
  return done;
}

// ───────────────────────── Paying ─────────────────────────

export const moneyAccounts = async (workspaceId: string) =>
  (await prisma.account.findMany({ where: { workspaceId, isActive: true, type: "ASSET", currency: null }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true, subtype: true } })).filter(isMoneyAccount);

export const payInput = z.object({
  claimIds: z.array(z.string().min(1)).min(1).max(50),
  accountId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reference: z.string().trim().max(120).optional().default(""),
});

/** Pays one employee's approved claims with one voucher. */
export async function payClaims(ctx: ServiceCtx, raw: z.input<typeof payInput>) {
  requireReview(ctx);
  const v = payInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  if (v.date > todayFor(ctx)) throw badRequest("The payment can't be dated in the future.");
  const ids = [...new Set(v.claimIds)].sort();
  const bank = (await moneyAccounts(workspaceId)).find((a) => a.id === v.accountId);
  if (!bank) throw badRequest("Choose the bank or cash account it is paid from.");
  const done = await prisma.$transaction(async (tx) => {
    const claims = [];
    for (const id of ids) claims.push(await lockClaim(tx, workspaceId, id));
    if (new Set(claims.map((c) => c.employeeId)).size > 1) throw badRequest("One payment is for one employee. Pay the others separately.");
    const off = claims.find((c) => claimState(c) !== "TO_PAY");
    if (off) throw conflict(`Claim ${off.number} isn't waiting to be paid. Reload the page.`);
    const booked = claims.map((c) => isoDate(c.transaction!.date)).sort().at(-1)!;
    if (v.date < booked) throw badRequest(`The claim is in the books from ${formatDate(booked)}. Pay it on or after that day.`);
    const total = money2(sumDec(claims.map((c) => c.approvedTotal!)));
    const name = claims[0].employee.name;
    const numbers = claims.map((c) => c.number).join(", ");
    const payable = await payableLedger(tx, ctx);
    const txn = await moneyEntry(tx, ctx, { bank, other: payable, amount: total, moneyIn: false, date: v.date, description: `Expense ${claims.length === 1 ? "claim" : "claims"} paid to ${name}: ${numbers}`.slice(0, 500), lineText: `${name}, ${numbers}`.slice(0, 300), reference: v.reference || claims[0].number, paymentMethod: bank.subtype === "CASH" ? "Cash" : "Bank transfer" });
    await tx.transaction.update({ where: { id: txn.id }, data: { externalRef: `${CLAIM_REF}${ids[0]}:PAY` } });
    await tx.expenseClaim.updateMany({ where: { id: { in: ids } }, data: { paymentId: txn.id } });
    for (const c of claims) await log(tx, ctx, c, "CLAIM_PAID", { employee: name, amount: money2(c.approvedTotal!), from: bank.name }, { transactionId: txn.id });
    return { employeeId: claims[0].employeeId, name, numbers, count: claims.length, total: cash(ctx, total), posted: txn.status === "POSTED", from: bank.name };
  }, { timeout: 30000 });
  if (done.posted) {
    later(() => tellEmployee(ctx.workspace, done.employeeId, {
      subject: `${done.total} paid for your expense ${done.count === 1 ? "claim" : "claims"}`, button: "See your claims", path: ids.length === 1 ? `/me/claims/${ids[0]}` : "/me/claims",
      lines: [`${done.total} was paid to you on ${formatDate(v.date)} for ${done.numbers}.${v.reference ? ` Reference: ${v.reference}.` : ""}`],
    }));
  }
  return done;
}
