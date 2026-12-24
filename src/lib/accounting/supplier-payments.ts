/**
 * Paying many suppliers at once: the bills due, a payment voucher for each supplier, approval of all of them
 * together, and one upload file for the bank. The file can be made only from vouchers that are in the books, so
 * nothing goes to the bank before it is approved. Suppliers' account numbers are stored encrypted, and never written
 * to the audit trail or a log: those only ever show the last four characters.
 */
import type { Prisma, TransactionStatus } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { encrypt } from "@/lib/auth/crypto";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, formatMoney, money2, type Decimal } from "@/lib/money";
import { addDays, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { approvalState, decideApprovalIn, postInTx, reverseTransactionIn, withdrawIn, type ServiceCtx } from "./transactions";
import { moneyEntry, sharesTotal } from "./bank-entries";
import { billTransaction, joinRefs, mergeShares, openBills } from "./bill-balances";
import { nextDocumentNumber } from "./billing";
import { chequeBills } from "./cheques";
import { emailDocument } from "./document-email";
import { msmeCovered, msmeDueDate } from "./msme";
import { ACCOUNT_RE, cleanAccount, IFSC_RE, sameBank } from "./bank-file";
import { CONTENT, debitAccount, fileBody, fileLayouts, payingAccounts, read } from "./salary-bank";

type Db = Tx | typeof prisma;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const WAITING = ["DRAFT", "PENDING_APPROVAL", "APPROVED"] as const satisfies TransactionStatus[];
const TX = { maxWait: 10_000, timeout: 55_000 } as const;
/** Every supplier is a voucher of its own, made in one go. */
export const MAX_SUPPLIERS = 50;
const MAX_BILLS = 500;

const meta = (ctx: ServiceCtx) => ({ workspaceId: ctx.workspace.id, actor: ctx.actor, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
const cash = (ctx: ServiceCtx, v: Decimal | string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
const today = (ctx: ServiceCtx) => todayInTimeZone(ctx.workspace.timeZone);
const need = (ctx: ServiceCtx, p: "TRANSACTION_VIEW" | "TRANSACTION_CREATE" | "TRANSACTION_POST" | "ACCOUNTS_MANAGE", what: string) => {
  if (!ctx.permissions.has(p)) throw forbidden(what);
};

// ───────────────────────── Suppliers' bank accounts ─────────────────────────

const supplierWhere = (workspaceId: string): Prisma.AccountWhereInput => ({ workspaceId, isActive: true, type: "LIABILITY", OR: [{ partyType: { not: null } }, { subtype: "PAYABLE" }] });

export async function supplierBanks(ctx: ServiceCtx) {
  need(ctx, "ACCOUNTS_MANAGE", "Suppliers' bank details need the permission to manage accounts.");
  const accounts = await prisma.account.findMany({
    where: supplierWhere(ctx.workspace.id),
    orderBy: { name: "asc" },
    select: { id: true, name: true, email: true, supplierBank: { select: { holderName: true, last4: true, ifsc: true, bankName: true, changedAt: true, changedByName: true, numberEnc: true } } },
  });
  return accounts.map(({ supplierBank: b, ...a }) => {
    if (!b) return { ...a, bank: null };
    const { numberEnc, ...bank } = b;
    return { ...a, bank: { ...bank, readable: read(numberEnc) !== null } };
  });
}

export const supplierBankInput = z.object({
  accountId: z.string().min(1),
  holderName: z.string().trim().min(2).max(120),
  /** Empty: keep the number already saved. */
  number: z.string().transform(cleanAccount).refine((v) => v === "" || ACCOUNT_RE.test(v), "number"),
  ifsc: z.string().trim().toUpperCase().regex(IFSC_RE, "ifsc"),
  bankName: z.string().trim().max(80).optional().default(""),
});

export async function saveSupplierBank(ctx: ServiceCtx, raw: z.input<typeof supplierBankInput>) {
  need(ctx, "ACCOUNTS_MANAGE", "Suppliers' bank details need the permission to manage accounts.");
  const v = supplierBankInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const account = await tx.account.findFirst({ where: { ...supplierWhere(workspaceId), id: v.accountId } });
    if (!account) throw badRequest("Choose one of your suppliers.");
    const before = await tx.supplierBank.findUnique({ where: { accountId: account.id } });
    const old = before && read(before.numberEnc);
    if (!v.number && !old) throw badRequest("Enter the account number.");
    const number = v.number || old!;
    // Only a different account counts as a change: payments approved for the earlier one aren't sent to it.
    const moved = number !== old || v.ifsc !== before?.ifsc;
    const data = {
      holderName: v.holderName, ifsc: v.ifsc, bankName: v.bankName || null, last4: number.slice(-4),
      ...(number !== old ? { numberEnc: encrypt(number) } : {}),
      ...(moved ? { changedAt: new Date(), changedByName: ctx.actor.name } : {}),
    };
    const after = before
      ? await tx.supplierBank.update({ where: { accountId: account.id }, data })
      : await tx.supplierBank.create({ data: { accountId: account.id, workspaceId, ...data, numberEnc: encrypt(number), changedAt: new Date(), changedByName: ctx.actor.name } });
    const pick = (b: { holderName: string; last4: string; ifsc: string; bankName: string | null }) => ({ supplier: account.name, holder: b.holderName, number: `ends in ${b.last4}`, ifsc: b.ifsc, bank: b.bankName });
    await audit(tx, { ...meta(ctx), entityType: "ACCOUNT", entityId: account.id, action: "SUPPLIER_BANK_SAVED", before: before ? pick(before) : undefined, after: { ...pick(after), ...(before && number !== old ? { change: "new account number" } : {}) } });
    return account.name;
  });
}

export async function removeSupplierBank(ctx: ServiceCtx, accountId: string) {
  need(ctx, "ACCOUNTS_MANAGE", "Suppliers' bank details need the permission to manage accounts.");
  return prisma.$transaction(async (tx) => {
    const b = await tx.supplierBank.findFirst({ where: { accountId, workspaceId: ctx.workspace.id }, include: { account: { select: { name: true } } } });
    if (!b) throw notFound("No bank details are saved for that supplier.");
    await tx.supplierBank.delete({ where: { accountId } });
    await audit(tx, { ...meta(ctx), entityType: "ACCOUNT", entityId: accountId, action: "SUPPLIER_BANK_REMOVED", before: { supplier: b.account.name, number: `ends in ${b.last4}`, ifsc: b.ifsc } });
    return b.account.name;
  });
}

type Bank = { holderName: string; numberEnc: string; last4: string; ifsc: string; bankName: string | null; changedAt: Date; changedByName: string };
/** Something to check before money goes to an account. */
export type BankNote = { text: string; strong: boolean };

/** What to look at before paying: an account never paid before, or changed since the last payment, is where frauds and typing mistakes show. */
async function bankNotes(db: Db, workspaceId: string, partyIds: string[], except?: string) {
  const [banks, paid] = await Promise.all([
    db.supplierBank.findMany({ where: { workspaceId }, include: { account: { select: { name: true } } } }),
    db.supplierPaymentLine.findMany({
      where: { partyId: { in: partyIds }, payment: { workspaceId, ...(except ? { id: { not: except } } : {}) }, transaction: { status: "POSTED" }, fileId: { not: null } },
      orderBy: { payment: { createdAt: "desc" } }, select: { partyId: true, bankChangedAt: true },
    }),
  ]);
  const key = (b: Bank) => { const n = read(b.numberEnc); return n && `${n} ${b.ifsc}`; };
  const keys = new Map(banks.map((b) => [b.accountId, key(b)]));
  return new Map(partyIds.map((id) => {
    const notes: BankNote[] = [];
    const bank = banks.find((b) => b.accountId === id);
    if (bank) {
      const last = paid.find((p) => p.partyId === id);
      if (!last) notes.push({ text: "First payment to this account", strong: false });
      else if (last.bankChangedAt < bank.changedAt) notes.push({ text: `Account changed on ${formatDate(isoDate(bank.changedAt))} by ${bank.changedByName}, after the last payment. Confirm it with the supplier on a number you already know.`, strong: true });
      const twin = keys.get(id) && banks.find((b) => b.accountId !== id && keys.get(b.accountId) === keys.get(id));
      if (twin) notes.push({ text: `Same account number as ${twin.account.name}`, strong: true });
    }
    return [id, notes] as const;
  }));
}

const bankProblem = (b: Bank | null) => (!b ? "No bank details saved" : read(b.numberEnc) === null ? "The account number can't be read any more. Enter it again" : null);

// ───────────────────────── Bills to pay ─────────────────────────

export type PayableBill = { ref: string; date: string; due: string; /** The due date comes from the MSMED Act, not from your terms. */ msme: boolean; pending: string; /** Already in payments that aren't in the books yet, or in post-dated cheques. */ held: string };
type Payable = { bills: PayableBill[]; foreign: number; heldTotal: string };

/** What can still be paid of each open bill. Payments waiting for approval, dated later or made by post-dated cheque count as paid. */
async function payable(db: Db, workspaceId: string, parties: { id: string; creditDays: number | null; msmeType: string | null; msmeActivity: string | null; msmeAgreedDays: number | null }[], asOf: string): Promise<Map<string, Payable>> {
  const ids = parties.map((p) => p.id);
  const day = parseISODate(asOf);
  const [rows, cheques] = await Promise.all([
    db.billAllocation.findMany({
      where: { workspaceId, accountId: { in: ids }, type: { in: ["NEW_REF", "AGST_REF"] }, OR: [{ transactionId: null }, { transaction: { status: { in: ["POSTED", ...WAITING] } } }] },
      include: { transaction: billTransaction }, orderBy: { createdAt: "asc" },
    }),
    db.cheque.findMany({ where: { workspaceId, partyAccountId: { in: ids }, direction: "ISSUED", status: "PDC" }, select: { partyAccountId: true, bills: true, billRef: true, amount: true } }),
  ]);
  const settled = { date: day, status: "POSTED", reversalEntry: null };
  return new Map(parties.map((p) => {
    const own = rows.filter((r) => r.accountId === p.id);
    const billed = own.filter((r) => r.type === "NEW_REF" && (!r.transaction || r.transaction.status === "POSTED"));
    const held = new Map<string, Decimal>();
    const hold = (ref: string, amount: { toString(): string }) => held.set(ref, dec(held.get(ref)).plus(amount.toString()));
    const paid = own.filter((r) => r.type === "AGST_REF").map((r) => {
      if (r.transaction!.status !== "POSTED" || r.transaction!.date > day) hold(r.refNo, r.amount);
      return { ...r, transaction: settled };
    });
    for (const c of cheques.filter((x) => x.partyAccountId === p.id)) {
      for (const b of chequeBills(c)) {
        hold(b.ref, b.amount);
        paid.push({ ...({ id: "", workspaceId, accountId: p.id, transactionId: null } as (typeof own)[number]), type: "AGST_REF", refNo: b.ref, amount: dec(b.amount) as unknown as Prisma.Decimal, dueDate: null, transaction: settled });
      }
    }
    const foreign = openBills([...billed.filter((b) => b.currency), ...paid], day).length;
    const bills = new Map<string, PayableBill>();
    for (const b of openBills([...billed.filter((x) => !x.currency), ...paid], day)) {
      const date = isoDate(b.date);
      const agreed = b.dueDate ? isoDate(b.dueDate) : addDays(date, p.creditDays ?? 0);
      const legal = msmeCovered(p.msmeType, p.msmeActivity) ? msmeDueDate(date, p.msmeAgreedDays) : null;
      const due = legal && legal < agreed ? legal : agreed;
      // Bills sharing a number are settled together, oldest first.
      const same = bills.get(b.refNo);
      if (same) same.pending = money2(dec(same.pending).plus(b.pending));
      else bills.set(b.refNo, { ref: b.refNo, date, due, msme: due !== agreed, pending: money2(b.pending), held: money2(held.get(b.refNo) ?? 0) });
    }
    const heldTotal = [...held.values()].reduce((s, h) => s.plus(h), dec(0));
    return [p.id, { bills: [...bills.values()].sort((a, b) => a.due.localeCompare(b.due) || a.date.localeCompare(b.date)), foreign, heldTotal: money2(heldTotal) }] as const;
  }));
}

/** Everyone with bills to pay, the accounts to pay from, and what to look at first. Full account numbers stay on the server. */
export async function payablesView(ctx: ServiceCtx) {
  need(ctx, "TRANSACTION_CREATE", "Paying suppliers needs permission to create transactions.");
  const workspaceId = ctx.workspace.id;
  const asOf = today(ctx);
  const parties = await prisma.account.findMany({
    where: { ...supplierWhere(workspaceId), billAllocations: { some: { type: "NEW_REF" } } }, orderBy: { name: "asc" },
    select: { id: true, name: true, creditDays: true, msmeType: true, msmeActivity: true, msmeAgreedDays: true, supplierBank: true },
  });
  const ids = parties.map((p) => p.id);
  const [open, notes, sums, banks] = await Promise.all([
    payable(prisma, workspaceId, parties, asOf),
    bankNotes(prisma, workspaceId, ids),
    prisma.journalLine.groupBy({ by: ["accountId"], where: { workspaceId, accountId: { in: ids } }, _sum: { debit: true, credit: true } }),
    prisma.account.findMany({ where: { workspaceId, isActive: true, subtype: "BANK", currency: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  let foreign = 0;
  const suppliers = parties.flatMap((p) => {
    const o = open.get(p.id)!;
    foreign += o.foreign;
    if (!o.bills.length) return [];
    const s = sums.find((x) => x.accountId === p.id)?._sum;
    // Less owed in the ledger than its bills add up to: an advance or a payment on account isn't set against them.
    const spare = sharesTotal(o.bills.map((b) => ({ ref: b.ref, amount: b.pending }))).minus(dec(s?.credit).minus(dec(s?.debit)).minus(o.heldTotal));
    return [{
      id: p.id, name: p.name, bills: o.bills, advance: !o.foreign && spare.gt("0.99") ? money2(spare) : null,
      bank: p.supplierBank ? { last4: p.supplierBank.last4, ifsc: p.supplierBank.ifsc, name: p.supplierBank.bankName, holder: p.supplierBank.holderName } : null,
      problem: bankProblem(p.supplierBank), notes: notes.get(p.id)!,
    }];
  });
  return { today: asOf, suppliers, foreign, banks };
}
export type PayablesView = Awaited<ReturnType<typeof payablesView>>;

// ───────────────────────── Making the payments ─────────────────────────

export const makePaymentsInput = z.object({
  accountId: z.string().min(1),
  payDate: z.string().trim().regex(ISO),
  /** On the suppliers' bank statements. Empty: their bill numbers. */
  remarks: z.string().trim().max(60).optional().default(""),
  /** From the form, so sending it twice makes the payments once. */
  requestId: z.string().uuid(),
  bills: z.array(z.object({ partyId: z.string().min(1), ref: z.string().min(1).max(200), amount: z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/).refine((v) => dec(v).gt(0)) })).min(1).max(MAX_BILLS),
});

/** A payment voucher for each supplier, settling the bills chosen. They need approval as one payment: splitting it up doesn't avoid the limits. */
export async function makeSupplierPayments(ctx: ServiceCtx, raw: z.input<typeof makePaymentsInput>) {
  need(ctx, "TRANSACTION_CREATE", "Paying suppliers needs permission to create transactions.");
  const v = makePaymentsInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const now = today(ctx);
  if (v.payDate < now) throw badRequest("The payment date can't be in the past.");
  if (v.payDate > addDays(now, 60)) throw badRequest("Choose a payment date in the next 60 days.");
  const ids = [...new Set(v.bills.map((b) => b.partyId))].sort();
  if (ids.length > MAX_SUPPLIERS) throw badRequest(`Pay up to ${MAX_SUPPLIERS} suppliers at a time, and the rest after that.`);
  const done = await prisma.supplierPayment.findFirst({ where: { requestId: v.requestId, workspaceId }, select: { id: true, number: true } });
  if (done) return done;
  return prisma.$transaction(async (tx) => {
    // Two people paying the same suppliers go one after the other.
    for (const id of ids) await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const bank = await tx.account.findFirst({ where: { id: v.accountId, workspaceId, isActive: true, subtype: "BANK" } });
    if (!bank) throw badRequest("Choose the bank account to pay from.");
    if (bank.currency) throw badRequest(`${bank.name} is kept in ${bank.currency}. Choose an account in ${ctx.workspace.defaultCurrency}.`);
    const parties = await tx.account.findMany({ where: { ...supplierWhere(workspaceId), id: { in: ids } }, include: { supplierBank: true }, orderBy: { name: "asc" } });
    if (parties.length !== ids.length) throw conflict("One of the suppliers isn't available any more. Reload the page.");
    const open = await payable(tx, workspaceId, parties, v.payDate);
    const chosen = parties.map((party) => {
      const problem = bankProblem(party.supplierBank);
      if (problem) throw badRequest(`${party.name}: ${problem[0].toLowerCase()}${problem.slice(1)}. Add them, or leave this supplier out.`);
      const bills = mergeShares(v.bills.filter((b) => b.partyId === party.id).map((b) => ({ ref: b.ref, amount: b.amount })));
      for (const b of bills) {
        const left = open.get(party.id)!.bills.find((x) => x.ref === b.ref);
        if (!left) throw conflict(`Bill ${b.ref} of ${party.name} is already paid, or a payment for it is waiting. Reload the page.`);
        if (dec(b.amount).gt(left.pending)) throw conflict(`Only ${cash(ctx, left.pending)} of bill ${b.ref} of ${party.name} is left to pay.`);
      }
      return { party, bills, amount: money2(sharesTotal(bills)) };
    });
    const total = money2(chosen.reduce((s, c) => s.plus(c.amount), dec(0)));
    const number = await nextDocumentNumber(tx, workspaceId, "SUPPLIER_PAYMENT", v.payDate, ctx.workspace.fyStartMonth, "PR", async (n) => Boolean(await tx.supplierPayment.findFirst({ where: { workspaceId, number: n }, select: { id: true } })));
    const run = await tx.supplierPayment.create({ data: { workspaceId, number, accountId: bank.id, payDate: parseISODate(v.payDate), remarks: v.remarks || null, total, requestId: v.requestId, createdById: ctx.actor.id, createdByName: ctx.actor.name } });
    for (const c of chosen) {
      const txn = await moneyEntry(tx, ctx, {
        bank, other: c.party, amount: c.amount, moneyIn: false, date: v.payDate, bills: c.bills, reference: number, paymentMethod: "Bank Transfer", approvalAmount: total,
        description: `Payment to ${c.party.name} against ${joinRefs(c.bills.map((b) => b.ref))}`,
      });
      const b = c.party.supplierBank!;
      await tx.supplierPaymentLine.create({ data: { paymentId: run.id, partyId: c.party.id, amount: c.amount, transactionId: txn.id, bankChangedAt: b.changedAt, accountLast4: b.last4 } });
    }
    await audit(tx, { ...meta(ctx), entityType: "SUPPLIER_PAYMENT", entityId: run.id, action: "SUPPLIER_PAYMENT_MADE", after: { number, from: bank.name, suppliers: chosen.length, amount: cash(ctx, total), date: formatDate(v.payDate) } });
    return { id: run.id, number };
  }, TX);
}

// ───────────────────────── A payment and where it stands ─────────────────────────

/** Where one supplier's payment stands, from its voucher and its bank file. */
export type LineState = "PENDING" | "APPROVED" | "READY" | "IN_FILE" | "SENT" | "STOPPED" | "REVERSED";
const lineState = (l: { transaction: { status: TransactionStatus }; file: { status: string } | null }): LineState => {
  switch (l.transaction.status) {
    case "POSTED": return !l.file ? "READY" : l.file.status === "SENT" ? "SENT" : "IN_FILE";
    case "REVERSED": return "REVERSED";
    case "APPROVED": return "APPROVED";
    case "PENDING_APPROVAL": return "PENDING";
    default: return "STOPPED";
  }
};
const live = (s: LineState) => s !== "STOPPED" && s !== "REVERSED";

export const RUN_STATE = {
  PENDING: { label: "Waiting for approval", badge: "warning" }, APPROVED: { label: "Approved, not posted", badge: "info" }, READY: { label: "Ready for the bank file", badge: "info" },
  IN_FILE: { label: "File not marked as sent", badge: "warning" }, SENT: { label: "Sent to the bank", badge: "success" }, STOPPED: { label: "Cancelled", badge: "muted" },
} as const;
/** The first thing still to be done about the payments, over all of them. */
const runState = (states: LineState[]): keyof typeof RUN_STATE => (["PENDING", "APPROVED", "READY", "IN_FILE", "SENT"] as const).find((s) => states.includes(s)) ?? "STOPPED";

export async function listSupplierPayments(ctx: ServiceCtx) {
  need(ctx, "TRANSACTION_VIEW", "Seeing supplier payments needs permission to view transactions.");
  const runs = await prisma.supplierPayment.findMany({
    where: { workspaceId: ctx.workspace.id }, orderBy: { createdAt: "desc" }, take: 100,
    include: { account: { select: { name: true } }, lines: { select: { amount: true, transaction: { select: { status: true } }, file: { select: { status: true } } } } },
  });
  return runs.map((r) => {
    const lines = r.lines.map((l) => ({ amount: l.amount, state: lineState(l) }));
    const standing = lines.filter((l) => live(l.state));
    return {
      id: r.id, number: r.number, date: isoDate(r.payDate), from: r.account.name, by: r.createdByName, suppliers: lines.length, dropped: lines.length - standing.length,
      total: money2(standing.reduce((s, l) => s.plus(l.amount), dec(0))), asked: money2(r.total), state: runState(lines.map((l) => l.state)),
    };
  });
}

/** Payments with something waiting for approval, to review together instead of voucher by voucher. */
export async function supplierPaymentsWaiting(workspaceId: string) {
  const runs = await prisma.supplierPayment.findMany({
    where: { workspaceId, lines: { some: { transaction: { status: "PENDING_APPROVAL" } } } }, orderBy: { createdAt: "asc" },
    select: { id: true, number: true, createdByName: true, lines: { where: { transaction: { status: "PENDING_APPROVAL" } }, select: { amount: true } } },
  });
  return runs.map((r) => ({ id: r.id, number: r.number, by: r.createdByName, suppliers: r.lines.length, total: money2(r.lines.reduce((s, l) => s.plus(l.amount), dec(0))) }));
}

export async function supplierPaymentView(ctx: ServiceCtx, id: string) {
  need(ctx, "TRANSACTION_VIEW", "Seeing supplier payments needs permission to view transactions.");
  const workspaceId = ctx.workspace.id;
  const run = await prisma.supplierPayment.findFirst({
    where: { id, workspaceId },
    include: {
      account: { select: { id: true, name: true } },
      lines: {
        orderBy: { party: { name: "asc" } },
        include: { party: { select: { id: true, name: true, email: true, supplierBank: true } }, file: { select: { status: true } }, transaction: { include: { billAllocations: { where: { type: "AGST_REF" }, select: { refNo: true, amount: true } } } } },
      },
      files: { orderBy: { createdAt: "desc" }, include: { lines: { select: { amount: true, transaction: { select: { status: true } } } } } },
    },
  });
  if (!run) return null;
  const [notes, accounts, layouts] = await Promise.all([bankNotes(prisma, workspaceId, run.lines.map((l) => l.partyId), run.id), payingAccounts(workspaceId), fileLayouts(prisma, workspaceId)]);
  // Why a payment that never reached the books was stopped: the approver's comment, or the reason for cancelling.
  const stopped = run.lines.filter((l) => lineState(l) === "STOPPED").map((l) => l.transactionId);
  const why = stopped.length ? await prisma.auditEvent.findMany({ where: { workspaceId, transactionId: { in: stopped }, action: { in: ["REJECTED", "WITHDRAWN"] } }, orderBy: { createdAt: "asc" }, select: { transactionId: true, action: true, actorName: true, reason: true } }) : [];
  const whys = new Map(why.map((w) => [w.transactionId, `${w.action === "REJECTED" ? "Rejected" : "Cancelled"} by ${w.actorName}${w.reason ? `: ${w.reason}` : ""}`]));
  const lines = run.lines.map((l) => {
    const state = lineState(l);
    const bank = l.party.supplierBank;
    return {
      id: l.id, party: { id: l.party.id, name: l.party.name, email: l.party.email }, amount: money2(l.amount), state,
      bills: l.transaction.billAllocations.map((b) => ({ ref: b.refNo, amount: money2(b.amount) })),
      txn: { id: l.transaction.id, number: l.transaction.number, reason: l.transaction.reversalReason ? `Taken back: ${l.transaction.reversalReason}` : (whys.get(l.transactionId) ?? null) },
      last4: l.accountLast4, bank: bank ? { last4: bank.last4, ifsc: bank.ifsc, name: bank.bankName, holder: bank.holderName } : null,
      // Before the money goes, whoever approves or sends it should see what is unusual about the account.
      notes: !["PENDING", "APPROVED", "READY"].includes(state) ? [] : [
        ...(bank && bank.changedAt > l.bankChangedAt ? [{ text: `The account was changed by ${bank.changedByName} after this payment was made. It now goes to the account ending ${bank.last4}.`, strong: true }] : []),
        ...notes.get(l.partyId)!,
      ],
      problem: ["PENDING", "APPROVED", "READY"].includes(state) ? sendProblem(l) : null,
      emailedAt: l.emailedAt?.toISOString() ?? null, emailedTo: l.emailedTo,
    };
  });
  const waiting = run.lines.filter((l) => l.transaction.status === "PENDING_APPROVAL").map((l) => ({ ...approvalState(ctx, l.transaction), firstBy: l.transaction.firstApprovedByName }));
  const mine = waiting.find((w) => !w.approveBlocked) ?? waiting[0];
  const paying = accounts.find((a) => a.id === run.accountId);
  return {
    id: run.id, number: run.number, date: isoDate(run.payDate), remarks: run.remarks, from: run.account, by: run.createdByName, createdAt: run.createdAt.toISOString(),
    total: money2(lines.filter((l) => live(l.state)).reduce((s, l) => s.plus(l.amount), dec(0))), state: runState(lines.map((l) => l.state)), lines,
    approval: mine ? { needed: mine.needed, first: mine.first, firstBy: mine.firstBy, approveBlocked: mine.approveBlocked, rejectBlocked: mine.rejectBlocked } : null,
    asked: money2(run.total), paying: paying?.details ?? null, layouts: layouts.map(({ spec: _s, ...l }) => l),
    files: run.files.map((f) => ({
      id: f.id, name: f.fileName, layout: f.layoutName, date: isoDate(f.payDate), payees: f.payees, total: money2(f.total), status: f.status as "CREATED" | "SENT" | "CANCELLED", by: f.createdByName,
      /** Cancelled in the books after the file was made: the file mustn't be sent. */
      stale: f.status === "CREATED" ? f.lines.filter((l) => l.transaction.status !== "POSTED").length : 0,
    })),
  };
}
export type SupplierPaymentView = NonNullable<Awaited<ReturnType<typeof supplierPaymentView>>>;

/** Why a payment can't go into a bank file as things stand. */
function sendProblem(l: { bankChangedAt: Date; accountLast4: string; party: { supplierBank: Bank | null }; transaction: { approvedAt: Date | null; firstApprovedAt: Date | null } }) {
  const b = l.party.supplierBank;
  const problem = bankProblem(b);
  if (problem) return problem;
  // The approvers agreed to money going to the account shown then; with two, from the first one on.
  const agreed = l.transaction.firstApprovedAt ?? l.transaction.approvedAt;
  if (agreed && b!.changedAt > agreed) return `The account was changed by ${b!.changedByName} after this payment was approved. Cancel the payment and make it again`;
  return null;
}

// ───────────────────────── Approving, posting and cancelling ─────────────────────────

async function lockRun(tx: Tx, ctx: ServiceCtx, id: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM supplier_payments WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  if (!row) throw notFound("That payment isn't in this workspace.");
  return tx.supplierPayment.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { party: { name: "asc" } }, include: { party: { include: { supplierBank: true } }, file: true, transaction: true } } } });
}

/** Approves or rejects every voucher that waits, together. Approving also posts them when the approver may post. */
export async function decideSupplierPayment(ctx: ServiceCtx, id: string, decision: "APPROVED" | "REJECTED", comment?: string | null) {
  if (!ctx.permissions.has("TRANSACTION_APPROVE")) throw forbidden("Approving payments needs the permission to approve transactions.");
  return prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, ctx, id);
    const waiting = run.lines.filter((l) => l.transaction.status === "PENDING_APPROVAL");
    if (!waiting.length) throw conflict("None of these payments is waiting for approval.");
    const blocked = (l: (typeof waiting)[number]) => approvalState(ctx, l.transaction)[decision === "APPROVED" ? "approveBlocked" : "rejectBlocked"];
    const mine = waiting.filter((l) => !blocked(l));
    if (!mine.length) throw forbidden(blocked(waiting[0])!);
    const results: TransactionStatus[] = [];
    for (const l of mine) results.push((await decideApprovalIn(tx, ctx, l.transactionId, decision, comment, true)).status);
    return { number: run.number, count: mine.length, first: results.includes("PENDING_APPROVAL"), posted: results.every((s) => s === "POSTED") };
  }, TX);
}

/** Posts what was approved by someone who couldn't post. */
export async function postSupplierPayment(ctx: ServiceCtx, id: string) {
  need(ctx, "TRANSACTION_POST", "Posting payments needs the permission to post transactions.");
  return prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, ctx, id);
    const approved = run.lines.filter((l) => l.transaction.status === "APPROVED");
    if (!approved.length) throw conflict("None of these payments is waiting to be posted.");
    for (const l of approved) await postInTx(tx, ctx, l.transactionId);
    return approved.length;
  }, TX);
}

export const stopInput = z.object({ date: z.string().trim().regex(ISO), reason: z.string().trim().min(3).max(200) });

/** Takes payments back: out of the books if they were posted, or before that if they weren't. Their bills are open again. */
async function stop(tx: Tx, ctx: ServiceCtx, lines: Awaited<ReturnType<typeof lockRun>>["lines"], v: z.infer<typeof stopInput>) {
  for (const l of lines) {
    if (l.transaction.status === "POSTED") await reverseTransactionIn(tx, ctx, l.transactionId, v.reason, v.date);
    else await withdrawIn(tx, ctx, l.transactionId, v.reason);
  }
}

/** One supplier's payment: the bank returned it, or it shouldn't go after all. */
export async function stopSupplierPayment(ctx: ServiceCtx, id: string, lineId: string, raw: z.input<typeof stopInput>) {
  const v = stopInput.parse(raw);
  if (v.date > today(ctx)) throw badRequest("The date can't be in the future.");
  return prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, ctx, id);
    const line = run.lines.find((l) => l.id === lineId);
    if (!line) throw notFound("That payment isn't here.");
    const state = lineState(line);
    if (!live(state)) throw conflict("That payment is already cancelled.");
    if (state === "IN_FILE") throw conflict(`It is in the bank file ${line.file!.fileName}. Say first whether that file was sent.`);
    await stop(tx, ctx, [line], { ...v, date: latest(v.date, line.transaction.date) });
    await audit(tx, { ...meta(ctx), entityType: "SUPPLIER_PAYMENT", entityId: id, transactionId: line.transactionId, action: state === "SENT" ? "SUPPLIER_PAYMENT_RETURNED" : "SUPPLIER_PAYMENT_CANCELLED", reason: v.reason, after: { number: run.number, supplier: line.party.name, amount: cash(ctx, money2(line.amount)) } });
    return { name: line.party.name, returned: state === "SENT" };
  }, TX);
}

/** A payment dated later than today can be taken back only from its own date. */
const latest = (day: string, entry: Date) => (isoDate(entry) > day ? isoDate(entry) : day);

/** Everything not in a bank file yet. */
export async function cancelSupplierPayment(ctx: ServiceCtx, id: string, reason: string) {
  const v = stopInput.parse({ date: today(ctx), reason });
  return prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, ctx, id);
    const open = run.lines.filter((l) => ["PENDING", "APPROVED", "READY"].includes(lineState(l)));
    if (!open.length) throw conflict("There is nothing left to cancel: these payments are in a bank file, or cancelled already.");
    for (const l of open) await stop(tx, ctx, [l], { ...v, date: latest(v.date, l.transaction.date) });
    await audit(tx, { ...meta(ctx), entityType: "SUPPLIER_PAYMENT", entityId: id, action: "SUPPLIER_PAYMENT_CANCELLED", reason: v.reason, after: { number: run.number, suppliers: open.length, amount: cash(ctx, money2(open.reduce((s, l) => s.plus(l.amount), dec(0)))) } });
    return open.length;
  }, TX);
}

// ───────────────────────── The bank file ─────────────────────────

export const supplierFileInput = z.object({ layout: z.string().min(1), payDate: z.string().trim().regex(ISO) });

/** One file with every payment that is in the books and not in a file yet. */
export async function makeSupplierFile(ctx: ServiceCtx, id: string, raw: z.input<typeof supplierFileInput>) {
  need(ctx, "TRANSACTION_POST", "Making the bank file needs the permission to post transactions.");
  const v = supplierFileInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const now = today(ctx);
  if (v.payDate < now) throw badRequest("The payment date in the file can't be in the past.");
  if (v.payDate > addDays(now, 60)) throw badRequest("Choose a payment date in the next 60 days.");
  return prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, ctx, id);
    const from = await debitAccount(tx, workspaceId, run.accountId);
    const layout = (await fileLayouts(tx, workspaceId)).find((l) => l.key === v.layout);
    if (!layout) throw badRequest("Choose the file layout for your bank.");
    const ready = run.lines.filter((l) => lineState(l) === "READY" && !sendProblem(l));
    if (!ready.length) throw conflict("No payment is ready for a bank file. Reload the page.");
    const bills = await tx.billAllocation.findMany({ where: { transactionId: { in: ready.map((l) => l.transactionId) }, type: "AGST_REF" }, select: { transactionId: true, refNo: true } });
    const total = money2(ready.reduce((s, l) => s.plus(l.amount), dec(0)));
    const body = fileBody(layout.spec, {
      debitAccount: from.number, debitIfsc: from.ifsc, date: v.payDate, remarks: run.remarks ?? run.number,
      payments: ready.map((l) => {
        const b = l.party.supplierBank!;
        return { code: l.party.code, name: b.holderName, account: read(b.numberEnc)!, ifsc: b.ifsc, bank: b.bankName, amount: money2(l.amount), email: l.party.email, ...(run.remarks ? {} : { remarks: joinRefs(bills.filter((x) => x.transactionId === l.transactionId).map((x) => x.refNo)) }) };
      }),
    });
    const made = await tx.supplierPaymentFile.count({ where: { paymentId: id } });
    const fileName = `${run.number.replace(/[^A-Za-z0-9]+/g, "-")}-${v.payDate}-${made + 1}.${layout.spec.format}`;
    const file = await tx.supplierPaymentFile.create({ data: { workspaceId, paymentId: id, payDate: parseISODate(v.payDate), layoutName: layout.name, fileName, content: encrypt(body.toString("base64")), payees: ready.length, total, createdByName: ctx.actor.name } });
    for (const l of ready) await tx.supplierPaymentLine.update({ where: { id: l.id }, data: { fileId: file.id, accountLast4: l.party.supplierBank!.last4, bankChangedAt: l.party.supplierBank!.changedAt } });
    await tx.payingAccount.update({ where: { accountId: run.accountId }, data: { layout: v.layout } });
    await audit(tx, { ...meta(ctx), entityType: "SUPPLIER_PAYMENT", entityId: id, action: "BANK_FILE_MADE", after: { file: fileName, layout: layout.name, from: from.name, suppliers: ready.length, amount: cash(ctx, total), date: formatDate(v.payDate) } });
    return { id: file.id, name: fileName, payees: ready.length, total, sameBank: ready.filter((l) => sameBank(l.party.supplierBank!.ifsc, from.ifsc)).length };
  }, TX);
}

/** The file as it was made. Each download is recorded: it holds the suppliers' account numbers. */
export async function supplierFileDownload(ctx: ServiceCtx, fileId: string) {
  need(ctx, "TRANSACTION_POST", "Downloading the bank file needs the permission to post transactions.");
  const f = await prisma.supplierPaymentFile.findFirst({ where: { id: fileId, workspaceId: ctx.workspace.id }, include: { lines: { select: { transaction: { select: { status: true } } } } } });
  if (!f) return null;
  if (f.status === "CANCELLED") throw conflict("This file was cancelled, so it can't be downloaded. Make a new one.");
  if (f.status === "CREATED" && f.lines.some((l) => l.transaction.status !== "POSTED")) throw conflict("A payment in this file was cancelled in the books. Mark the file as not sent and make a new one.");
  const content = read(f.content);
  if (content === null) throw conflict("This file can't be read back any more. Mark it as not sent and make a new one.");
  await audit(prisma, { ...meta(ctx), entityType: "SUPPLIER_PAYMENT", entityId: f.paymentId, action: "BANK_FILE_DOWNLOADED", after: { file: f.fileName } });
  return { name: f.fileName, type: CONTENT[f.fileName.split(".").pop()!] ?? "application/octet-stream", body: Buffer.from(content, "base64") };
}

/** The file went to the bank, or it didn't (or the bank refused it): then its payments can go into a new one. */
export async function settleSupplierFile(ctx: ServiceCtx, id: string, fileId: string, sent: boolean) {
  need(ctx, "TRANSACTION_POST", "This needs the permission to post transactions.");
  return prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, ctx, id);
    const f = await tx.supplierPaymentFile.findFirst({ where: { id: fileId, paymentId: id } });
    if (!f) throw notFound("That bank file isn't here.");
    if (f.status === "CANCELLED" || (sent && f.status === "SENT")) throw conflict(sent ? "This file is already marked." : "This file was cancelled.");
    if (sent && run.lines.some((l) => l.fileId === fileId && l.transaction.status !== "POSTED")) throw conflict("A payment in this file was cancelled in the books. If the file did go to the bank, stop that payment there; otherwise mark the file as not sent.");
    await tx.supplierPaymentFile.update({ where: { id: fileId }, data: { status: sent ? "SENT" : "CANCELLED" } });
    if (!sent) await tx.supplierPaymentLine.updateMany({ where: { fileId }, data: { fileId: null } });
    await audit(tx, { ...meta(ctx), entityType: "SUPPLIER_PAYMENT", entityId: id, action: sent ? "BANK_FILE_SENT" : "BANK_FILE_CANCELLED", after: { file: f.fileName, amount: cash(ctx, money2(f.total)) } });
    return f.fileName;
  }, TX);
}

// ───────────────────────── Payment advice ─────────────────────────

/** Emails one supplier the advice for their payment, once it has gone to the bank. */
export async function emailAdvice(ctx: ServiceCtx, lineId: string, to: string) {
  const line = await prisma.supplierPaymentLine.findFirst({ where: { id: lineId, payment: { workspaceId: ctx.workspace.id } }, include: { file: { select: { status: true } }, transaction: { select: { status: true } } } });
  if (!line) throw notFound("That payment isn't in this workspace.");
  if (lineState(line) !== "SENT") throw conflict("Send the payment advice once the bank file has gone to the bank.");
  const r = await emailDocument(ctx, line.transactionId, { to });
  if (r.status !== "FAILED") await prisma.supplierPaymentLine.update({ where: { id: lineId }, data: { emailedAt: new Date(), emailedTo: r.to } });
  return r;
}


