/**
 * Cheques issued and received. A cheque dated today or earlier is a payment or receipt at once;
 * a post-dated one waits in the register until its date. A bounced or cancelled cheque reverses
 * its entry, which puts the bill it settled back to unpaid.
 */
import { z } from "zod";
import type { Prisma, TransactionStatus } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney, money2 } from "@/lib/money";
import { createTransaction, reverseTransaction, type ServiceCtx } from "./transactions";
import { intentFor, isParty, moneyEntry, sharesTotal } from "./bank-entries";
import { billShare, checkBillBalance } from "./billing";
import { billTransaction, joinRefs, mergeShares, openBills, type BillShare } from "./bill-balances";
import { isBankLike, isMoneyAccount } from "./account-roles";
import { ensureLedger } from "./system-ledgers";
import { DEFAULT_LAYOUT, LAYOUT_FIELDS, type ChequeLayoutValues } from "./cheque-layout";

export { DEFAULT_LAYOUT, LAYOUT_FIELDS, isParty, type ChequeLayoutValues };

export type Direction = "ISSUED" | "RECEIVED";
export type ChequeStatus = "PDC" | "ISSUED" | "IN_HAND" | "DEPOSITED" | "CLEARED" | "BOUNCED" | "CANCELLED";
export const STATUS_LABEL: Record<ChequeStatus, string> = {
  PDC: "Post-dated",
  ISSUED: "Issued",
  IN_HAND: "In hand",
  DEPOSITED: "Deposited",
  CLEARED: "Cleared",
  BOUNCED: "Bounced",
  CANCELLED: "Cancelled",
};
/** Booked and not yet settled one way or the other. */
const OPEN: ChequeStatus[] = ["ISSUED", "IN_HAND", "DEPOSITED"];
const DEAD: TransactionStatus[] = ["REVERSED", "REJECTED"];

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const cash = (ctx: ServiceCtx, v: Prisma.Decimal | string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
const today = (ctx: ServiceCtx) => todayInTimeZone(ctx.workspace.timeZone);

// ───────────────────────── Register ─────────────────────────

export async function chequeRegister(ctx: ServiceCtx, filter: { direction?: Direction | null; status?: string | null; bank?: string | null } = {}) {
  const workspaceId = ctx.workspace.id;
  const where: Prisma.ChequeWhereInput = {
    workspaceId,
    ...(filter.direction ? { direction: filter.direction } : {}),
    ...(filter.bank ? { bankAccountId: filter.bank } : {}),
    ...(filter.status === "OPEN" ? { status: { in: [...OPEN, "PDC"] } } : filter.status ? { status: filter.status } : {}),
  };
  const [cheques, counts] = await Promise.all([
    prisma.cheque.findMany({
      where,
      orderBy: [{ chequeDate: "desc" }, { createdAt: "desc" }],
      take: 300,
      include: {
        bankAccount: { select: { id: true, name: true } },
        partyAccount: { select: { id: true, name: true } },
        transaction: { select: { id: true, number: true, status: true, date: true } },
        bounceTransaction: { select: { id: true, number: true } },
      },
    }),
    prisma.cheque.groupBy({ by: ["direction", "status"], where: { workspaceId }, _count: true, _sum: { amount: true } }),
  ]);
  const t = today(ctx);
  const sum = (direction: Direction, statuses: string[]) => {
    const rows = counts.filter((c) => c.direction === direction && statuses.includes(c.status));
    return { count: rows.reduce((s, r) => s + r._count, 0), amount: money2(rows.reduce((s, r) => s.plus(dec(r._sum.amount)), dec(0))) };
  };
  return {
    today: t,
    summary: {
      receivedPdc: sum("RECEIVED", ["PDC"]),
      inHand: sum("RECEIVED", ["IN_HAND", "DEPOSITED"]),
      issuedPdc: sum("ISSUED", ["PDC"]),
      issuedOpen: sum("ISSUED", ["ISSUED"]),
    },
    cheques: cheques.map((c) => ({
      id: c.id,
      direction: c.direction as Direction,
      status: c.status as ChequeStatus,
      number: c.number,
      chequeDate: isoDate(c.chequeDate),
      amount: money2(c.amount),
      payee: c.payee,
      drawnOn: c.drawnOn,
      billRef: c.billRef,
      narration: c.narration,
      bank: c.bankAccount,
      party: c.partyAccount,
      entry: c.transaction ? { ...c.transaction, date: isoDate(c.transaction.date) } : null,
      /** The entry was reversed or rejected outside the register. */
      entryGone: Boolean(c.transaction && DEAD.includes(c.transaction.status) && !["BOUNCED", "CANCELLED"].includes(c.status)),
      bounceEntry: c.bounceTransaction,
      dueToBook: c.status === "PDC" && isoDate(c.chequeDate) <= t,
      depositedOn: c.depositedOn ? isoDate(c.depositedOn) : null,
      clearedOn: c.clearedOn ? isoDate(c.clearedOn) : null,
      bouncedOn: c.bouncedOn ? isoDate(c.bouncedOn) : null,
      cancelledOn: c.cancelledOn ? isoDate(c.cancelledOn) : null,
      reason: c.reason,
      printedAt: c.printedAt,
    })),
  };
}
export type RegisterCheque = Awaited<ReturnType<typeof chequeRegister>>["cheques"][number];

/** Bank accounts that cheques can be drawn on or deposited into, and the ledgers a cheque can be for. */
export async function chequeOptions(workspaceId: string) {
  const accounts = await prisma.account.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true, subtype: true, partyType: true, currency: true } });
  // Cheques are in the books' currency: a foreign-currency account takes wires, entered as payments or receipts.
  const banks = accounts.filter((a) => isBankLike(a) && !a.currency);
  const parties = accounts.filter((a) => !isMoneyAccount(a));
  return {
    banks: banks.map((a) => ({ id: a.id, name: a.name })),
    ledgers: parties.map((a) => ({ id: a.id, name: a.name, party: isParty(a), kind: a.partyType ?? a.subtype ?? a.type })),
  };
}

/** Open invoices and bills of a party ledger, for choosing what a receipt, payment or cheque settles (`except`: leave this voucher's own out). */
export async function partyBills(workspaceId: string, accountId: string, asOf: string, except?: string) {
  const rows = await prisma.billAllocation.findMany({ where: { workspaceId, accountId, ...(except ? { OR: [{ transactionId: null }, { transactionId: { not: except } }] } : {}) }, include: { transaction: billTransaction }, orderBy: { createdAt: "asc" } });
  const out = new Map<string, OpenBill>();
  for (const b of openBills(rows, parseISODate(asOf))) {
    // Bills sharing a number are settled together, oldest first.
    const same = out.get(b.refNo);
    if (same) same.pending = money2(dec(same.pending).plus(b.pending));
    else out.set(b.refNo, { refNo: b.refNo, date: isoDate(b.date), pending: money2(b.pending), dueDate: b.dueDate ? isoDate(b.dueDate) : null, currency: b.currency });
  }
  return [...out.values()];
}
export type OpenBill = { refNo: string; date: string; pending: string; dueDate: string | null; currency: string | null };

// ───────────────────────── Recording and booking ─────────────────────────

export const chequeInput = z.object({
  direction: z.enum(["ISSUED", "RECEIVED"]),
  bankAccountId: z.string().min(1),
  partyAccountId: z.string().min(1),
  /** Cheque numbers are six digits; shorter ones get their leading zeros back. */
  number: z.string().trim().regex(/^\d{1,10}$/, "number").transform(leaf),
  chequeDate: z.string().regex(ISO, "chequeDate"),
  /** The day it was handed over or received. A later cheque date makes it post-dated. */
  onDate: z.string().regex(ISO, "onDate"),
  amount: z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/, "amount").refine((v) => dec(v).gt(0), "amount"),
  payee: z.string().trim().max(120).optional().default(""),
  drawnOn: z.string().trim().max(80).optional().default(""),
  /** The bills it settles, and how much of each; what is left of the amount stays on account. */
  bills: z.array(billShare).max(100).optional().default([]),
  narration: z.string().trim().max(200).optional().default(""),
  accountPayee: z.boolean().optional().default(true),
});

async function chequeAccounts(tx: Tx, workspaceId: string, bankAccountId: string, partyAccountId: string) {
  const [bank, party] = await Promise.all([
    tx.account.findFirst({ where: { id: bankAccountId, workspaceId, isActive: true } }),
    tx.account.findFirst({ where: { id: partyAccountId, workspaceId, isActive: true } }),
  ]);
  if (!bank || !isBankLike(bank)) throw badRequest("Choose one of your bank accounts.");
  if (bank.currency) throw badRequest(`${bank.name} is kept in ${bank.currency}. Cheques are for accounts in the books' currency; enter this as a payment or receipt in ${bank.currency}.`);
  if (!party || isMoneyAccount(party)) throw badRequest("Choose who the cheque is for: a customer, supplier or other ledger. For a transfer between your own accounts, use a contra entry.");
  return { bank, party };
}

/** The bills a cheque settles. Cheques saved before several could be chosen name one bill, for the whole amount. */
export function chequeBills(c: { bills: Prisma.JsonValue; billRef: string | null; amount: Prisma.Decimal | string }): BillShare[] {
  if (Array.isArray(c.bills)) return c.bills as BillShare[];
  return c.billRef ? [{ ref: c.billRef, amount: money2(c.amount) }] : [];
}

/** Books the payment or receipt for a cheque, settling the bills it names. */
function bookEntry(tx: Tx, ctx: ServiceCtx, c: { direction: string; number: string; amount: Prisma.Decimal | string; billRef: string | null; bills: Prisma.JsonValue; narration: string | null }, bank: { id: string }, party: { id: string; name: string; type: string; subtype: string | null; partyType: string | null }, date: string) {
  const received = c.direction === "RECEIVED";
  const what = `Cheque ${c.number} ${received ? "from" : "to"} ${party.name}${c.billRef ? ` against ${c.billRef}` : ""}`;
  return moneyEntry(tx, ctx, {
    bank, other: party, amount: money2(c.amount), moneyIn: received, date, bills: chequeBills(c),
    description: c.narration ? `${what} · ${c.narration}` : what, lineText: what, reference: `Chq ${c.number}`, paymentMethod: "Cheque",
  });
}

export async function recordCheque(ctx: ServiceCtx, raw: z.input<typeof chequeInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Recording cheques needs permission to create transactions.");
  const v = chequeInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const t = today(ctx);
  if (v.onDate > t) throw badRequest("The date it was issued or received can't be in the future.");
  if (v.chequeDate < addMonths(v.onDate, -3)) throw badRequest("A cheque is valid for three months from its date. This one has expired.");
  const postDated = v.chequeDate > v.onDate;
  const bills = mergeShares(v.bills);
  if (sharesTotal(bills).gt(v.amount)) throw badRequest(`The bills add up to ${cash(ctx, sharesTotal(bills))}, more than the cheque.`);
  return prisma.$transaction(async (tx) => {
    const { bank, party } = await chequeAccounts(tx, workspaceId, v.bankAccountId, v.partyAccountId);
    let bookId: string | null = null;
    if (v.direction === "ISSUED") {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${bank.id} FOR UPDATE`;
      const used = await tx.cheque.findFirst({ where: { workspaceId, bankAccountId: bank.id, direction: "ISSUED", number: v.number }, select: { payee: true, chequeDate: true } });
      if (used) throw conflict(`Cheque ${v.number} from ${bank.name} was already issued to ${used.payee} on ${formatDate(isoDate(used.chequeDate))}.`);
      const n = Number(v.number);
      bookId = (await tx.chequeBook.findFirst({ where: { workspaceId, accountId: bank.id, firstNumber: { lte: n }, lastNumber: { gte: n } }, select: { id: true } }))?.id ?? null;
    }
    const cheque = await tx.cheque.create({
      data: {
        workspaceId, direction: v.direction, bankAccountId: bank.id, partyAccountId: party.id, bookId, number: v.number, chequeDate: parseISODate(v.chequeDate), amount: money2(v.amount),
        payee: v.payee || party.name, drawnOn: v.drawnOn || null, ...(bills.length ? { billRef: joinRefs(bills.map((b) => b.ref)), bills } : {}), narration: v.narration || null, accountPayee: v.accountPayee,
        status: postDated ? "PDC" : v.direction === "ISSUED" ? "ISSUED" : "IN_HAND", createdById: ctx.actor.id, createdByName: ctx.actor.name,
      },
    });
    if (postDated && bills.length) {
      if (!isParty(party)) throw badRequest("Only a customer's or supplier's cheque can settle a bill.");
      // Other post-dated cheques for the same bills will need their balance too.
      const others = (await tx.cheque.findMany({ where: { workspaceId, partyAccountId: party.id, billRef: { not: null }, status: "PDC", id: { not: cheque.id } }, select: { bills: true, billRef: true, amount: true } })).flatMap(chequeBills);
      for (const b of bills) {
        const waiting = sharesTotal(others.filter((o) => o.ref === b.ref));
        try {
          await checkBillBalance(tx, workspaceId, party.id, b.ref, money2(dec(b.amount).plus(waiting)), parseISODate(v.onDate));
        } catch (e) {
          if (waiting.gt(0)) throw conflict(`${b.ref} doesn't have enough left to pay: other post-dated cheques for it already add up to ${cash(ctx, waiting)}.`);
          throw e;
        }
      }
    }
    let txn = null;
    if (!postDated) {
      txn = await bookEntry(tx, ctx, cheque, bank, party, v.onDate);
      await tx.cheque.update({ where: { id: cheque.id }, data: { transactionId: txn.id } });
    }
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "CHEQUE", entityId: cheque.id, transactionId: txn?.id ?? null, action: "CHEQUE_RECORDED",
      after: { cheque: v.number, [v.direction === "ISSUED" ? "to" : "from"]: party.name, bank: bank.name, date: formatDate(v.chequeDate), amount: cash(ctx, v.amount), postDated },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return { cheque, txn };
  });
}

/** "101" and "000101" are the same leaf. */
export function leaf(n: string | number) {
  return String(n).padStart(6, "0");
}

function addMonths(iso: string, months: number) {
  const d = parseISODate(iso);
  d.setUTCMonth(d.getUTCMonth() + months);
  return isoDate(d);
}

async function lockCheque(tx: Tx, ctx: ServiceCtx, id: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cheques WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  if (!row) throw notFound("That cheque isn't in this workspace.");
  return tx.cheque.findUniqueOrThrow({ where: { id }, include: { bankAccount: true, partyAccount: true, transaction: { select: { id: true, status: true, date: true } } } });
}

/** A post-dated cheque whose date has come: book its payment or receipt. */
export async function bookCheque(ctx: ServiceCtx, id: string, date: string) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Booking cheques needs permission to create transactions.");
  if (!ISO.test(date)) throw badRequest("Choose the date.");
  return prisma.$transaction(async (tx) => {
    const c = await lockCheque(tx, ctx, id);
    if (c.status !== "PDC") throw conflict("This cheque is already in the books.");
    if (date < isoDate(c.chequeDate)) throw badRequest(`It is dated ${formatDate(isoDate(c.chequeDate))}: book it on or after that day.`);
    if (date > today(ctx)) throw badRequest("The date can't be in the future.");
    const { bank, party } = await chequeAccounts(tx, ctx.workspace.id, c.bankAccountId, c.partyAccountId);
    const txn = await bookEntry(tx, ctx, c, bank, party, date);
    await tx.cheque.update({ where: { id }, data: { transactionId: txn.id, status: c.direction === "ISSUED" ? "ISSUED" : "IN_HAND" } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "CHEQUE", entityId: id, transactionId: txn.id, action: "CHEQUE_BOOKED", after: { cheque: c.number, date: formatDate(date) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return txn;
  });
}

/** Deposited (received cheques) or cleared by the bank. */
export async function moveCheque(ctx: ServiceCtx, id: string, to: "DEPOSITED" | "CLEARED", date: string) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Updating cheques needs permission to create transactions.");
  if (!ISO.test(date)) throw badRequest("Choose the date.");
  if (date > today(ctx)) throw badRequest("The date can't be in the future.");
  return prisma.$transaction(async (tx) => {
    const c = await lockCheque(tx, ctx, id);
    if (!c.transaction || DEAD.includes(c.transaction.status)) throw conflict("This cheque has no live payment or receipt in the books.");
    const allowed = to === "DEPOSITED" ? c.direction === "RECEIVED" && c.status === "IN_HAND" : OPEN.includes(c.status as ChequeStatus);
    if (!allowed) throw conflict(`A cheque that is ${STATUS_LABEL[c.status as ChequeStatus].toLowerCase()} can't be marked ${to === "DEPOSITED" ? "deposited" : "cleared"}.`);
    const from = isoDate(c.depositedOn ?? c.transaction.date);
    if (date < from) throw badRequest(`Choose ${formatDate(from)} or later.`);
    const updated = await tx.cheque.update({ where: { id }, data: to === "DEPOSITED" ? { status: "DEPOSITED", depositedOn: parseISODate(date) } : { status: "CLEARED", clearedOn: parseISODate(date) } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "CHEQUE", entityId: id, transactionId: c.transactionId, action: to === "DEPOSITED" ? "CHEQUE_DEPOSITED" : "CHEQUE_CLEARED", after: { cheque: c.number, date: formatDate(date) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return updated;
  });
}

export const bounceInput = z.object({
  date: z.string().regex(ISO, "date"),
  reason: z.string().trim().min(2, "reason").max(160),
  charges: z.string().trim().regex(/^(\d{1,9}(\.\d{1,2})?)?$/, "charges").optional().default(""),
  /** Recover the bank's charges from the customer instead of bearing them. */
  chargeParty: z.boolean().optional().default(false),
});

/**
 * Bounced: the payment or receipt is reversed on the day, so the bill is open again, and the bank's
 * charges are booked to Bank Charges or, for a customer's cheque, recovered from the customer.
 */
export async function bounceCheque(ctx: ServiceCtx, id: string, raw: z.input<typeof bounceInput>) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("A bounced cheque reverses its entry, which needs permission to reverse transactions.");
  const v = bounceInput.parse(raw);
  if (v.date > today(ctx)) throw badRequest("The date can't be in the future.");
  const c = await prisma.cheque.findFirst({ where: { id, workspaceId: ctx.workspace.id }, include: { transaction: true, partyAccount: true } });
  if (!c) throw notFound("That cheque isn't in this workspace.");
  if (!OPEN.includes(c.status as ChequeStatus) || !c.transaction) throw conflict("Only a cheque that is in the books and not yet cleared can bounce. Mark it as bounced before clearing it.");
  if (c.transaction.status !== "POSTED") throw conflict("Its entry isn't posted yet: reject or delete that entry instead.");
  if (v.date < isoDate(c.transaction.date)) throw badRequest(`Choose ${formatDate(isoDate(c.transaction.date))} or later.`);
  const charges = v.charges ? dec(v.charges) : dec(0);
  if (v.chargeParty && (c.direction !== "RECEIVED" || !isParty(c.partyAccount))) throw badRequest("Only a customer's bounced cheque charges can be recovered from them.");
  await reverseTransaction(ctx, c.transaction.id, `Cheque ${c.number} bounced: ${v.reason}`, v.date);
  return prisma.$transaction(async (tx) => {
    let chargeTxn = null;
    if (charges.gt(0)) {
      const to = v.chargeParty ? c.partyAccount : await ensureLedger(tx, ctx, "EXP-BANK", { name: "Bank Charges", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Bank fees and charges." });
      const what = `Charges for cheque ${c.number} returned${v.chargeParty ? ` (recoverable from ${c.partyAccount.name})` : ""}`;
      const amount = money2(charges);
      chargeTxn = await createTransaction(ctx, {
        type: "JOURNAL", date: v.date, description: what, reference: `Chq ${c.number}`,
        lines: [{ accountId: to.id, debit: amount, credit: "0", description: what }, { accountId: c.bankAccountId, debit: "0", credit: amount, description: what }],
      }, { db: tx, source: "MANUAL", intent: intentFor(ctx, amount), extra: v.chargeParty ? { partyLedgerId: c.partyAccountId } : {} });
      if (v.chargeParty) await tx.billAllocation.create({ data: { workspaceId: ctx.workspace.id, accountId: c.partyAccountId, transactionId: chargeTxn.id, type: "NEW_REF", refNo: `CHQ-RET/${c.number}`, dueDate: parseISODate(v.date), amount, pendingAmount: amount } });
    }
    await tx.cheque.update({ where: { id }, data: { status: "BOUNCED", bouncedOn: parseISODate(v.date), reason: v.reason, bounceTransactionId: chargeTxn?.id ?? null } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "CHEQUE", entityId: id, transactionId: c.transactionId, action: "CHEQUE_BOUNCED", reason: v.reason, after: { cheque: c.number, date: formatDate(v.date), charges: charges.gt(0) ? cash(ctx, charges) : null }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return chargeTxn;
  });
}

export const cancelInput = z.object({ date: z.string().regex(ISO, "date"), reason: z.string().trim().min(2, "reason").max(160) });

/** Cancelled, stopped or returned before it cleared. A booked cheque's entry is reversed. */
export async function cancelCheque(ctx: ServiceCtx, id: string, raw: z.input<typeof cancelInput>) {
  const v = cancelInput.parse(raw);
  if (v.date > today(ctx)) throw badRequest("The date can't be in the future.");
  const c = await prisma.cheque.findFirst({ where: { id, workspaceId: ctx.workspace.id }, include: { transaction: true } });
  if (!c) throw notFound("That cheque isn't in this workspace.");
  if (c.status !== "PDC" && !OPEN.includes(c.status as ChequeStatus)) throw conflict("Only a cheque that hasn't cleared, bounced or been cancelled can be cancelled.");
  const live = c.transaction && !DEAD.includes(c.transaction.status);
  if (live) {
    if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Cancelling a booked cheque reverses its entry, which needs permission to reverse transactions.");
    if (c.transaction!.status !== "POSTED") throw conflict("Its entry isn't posted yet: reject or delete that entry instead.");
    if (v.date < isoDate(c.transaction!.date)) throw badRequest(`Choose ${formatDate(isoDate(c.transaction!.date))} or later.`);
    await reverseTransaction(ctx, c.transaction!.id, `Cheque ${c.number} cancelled: ${v.reason}`, v.date);
  } else if (!ctx.permissions.has("TRANSACTION_CREATE")) {
    throw forbidden("Updating cheques needs permission to create transactions.");
  }
  return prisma.$transaction(async (tx) => {
    const updated = await tx.cheque.update({ where: { id }, data: { status: "CANCELLED", cancelledOn: parseISODate(v.date), reason: v.reason } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "CHEQUE", entityId: id, transactionId: c.transactionId, action: "CHEQUE_CANCELLED", reason: v.reason, after: { cheque: c.number, date: formatDate(v.date) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return updated;
  });
}

/** Cheques whose bank line was matched on a statement are cleared on the statement's date. */
export async function clearFromStatement(tx: Tx, workspaceId: string, transactionId: string, date: Date) {
  await tx.cheque.updateMany({ where: { workspaceId, transactionId, status: { in: OPEN } }, data: { status: "CLEARED", clearedOn: date } });
}

// ───────────────────────── Cheque books ─────────────────────────

export const bookInput = z.object({
  accountId: z.string().min(1),
  firstNumber: z.coerce.number().int().min(1).max(9_999_999_999),
  lastNumber: z.coerce.number().int().min(1).max(9_999_999_999),
  label: z.string().trim().max(60).optional().default(""),
});

export async function saveChequeBook(ctx: ServiceCtx, raw: z.input<typeof bookInput>) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Cheque books need the Manage accounts permission.");
  const v = bookInput.parse(raw);
  if (v.lastNumber < v.firstNumber) throw badRequest("The last leaf number is before the first.");
  if (v.lastNumber - v.firstNumber >= 1000) throw badRequest("A cheque book has at most 1,000 leaves.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const bank = await tx.account.findFirst({ where: { id: v.accountId, workspaceId, isActive: true } });
    if (!bank || !isBankLike(bank)) throw badRequest("Choose one of your bank accounts.");
    if (bank.currency) throw badRequest(`${bank.name} is kept in ${bank.currency}, so it has no cheque book here.`);
    const overlap = await tx.chequeBook.findFirst({ where: { workspaceId, accountId: bank.id, firstNumber: { lte: v.lastNumber }, lastNumber: { gte: v.firstNumber } } });
    if (overlap) throw conflict(`Leaves ${leaf(overlap.firstNumber)}–${leaf(overlap.lastNumber)} of ${bank.name} are already in a cheque book.`);
    const book = await tx.chequeBook.create({ data: { workspaceId, accountId: bank.id, firstNumber: v.firstNumber, lastNumber: v.lastNumber, label: v.label || null } });
    // Cheques already issued from these leaves belong to the book.
    const issued = await tx.cheque.findMany({ where: { workspaceId, bankAccountId: bank.id, direction: "ISSUED", bookId: null }, select: { id: true, number: true } });
    const inBook = issued.filter((c) => Number(c.number) >= v.firstNumber && Number(c.number) <= v.lastNumber).map((c) => c.id);
    if (inBook.length) await tx.cheque.updateMany({ where: { id: { in: inBook } }, data: { bookId: book.id } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "CHEQUE_BOOK", entityId: book.id, action: "CREATED", after: { bank: bank.name, leaves: `${v.firstNumber}–${v.lastNumber}` }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return book;
  });
}

export async function chequeBooks(workspaceId: string) {
  const books = await prisma.chequeBook.findMany({ where: { workspaceId }, orderBy: [{ accountId: "asc" }, { firstNumber: "asc" }], include: { account: { select: { name: true } }, cheques: { select: { number: true, status: true } } } });
  return books.map((b) => {
    const leaves = b.lastNumber - b.firstNumber + 1;
    const used = new Set(b.cheques.map((c) => Number(c.number)));
    // The leaf after the last one used; once the book's end is reached, any leaf skipped earlier.
    const last = used.size ? Math.max(...used) : b.firstNumber - 1;
    let next: number | null = last < b.lastNumber ? last + 1 : null;
    for (let n = b.firstNumber; next === null && n <= b.lastNumber; n++) if (!used.has(n)) next = n;
    return { id: b.id, accountId: b.accountId, bank: b.account.name, label: b.label, firstNumber: b.firstNumber, lastNumber: b.lastNumber, leaves, used: used.size, cancelled: b.cheques.filter((c) => c.status === "CANCELLED").length, next, isActive: b.isActive };
  });
}

/** The next unused leaf for each bank account, from its cheque books, padded like the book's numbers. */
export async function nextLeaves(workspaceId: string) {
  const books = await chequeBooks(workspaceId);
  const out: Record<string, string> = {};
  for (const b of books) if (b.isActive && b.next && !out[b.accountId]) out[b.accountId] = leaf(b.next);
  return out;
}

// ───────────────────────── Printing ─────────────────────────


export async function chequeLayout(workspaceId: string, accountId: string): Promise<ChequeLayoutValues> {
  const row = await prisma.chequeLayout.findFirst({ where: { workspaceId, accountId } });
  const saved = (row?.layout ?? {}) as Partial<ChequeLayoutValues>;
  return Object.fromEntries(LAYOUT_FIELDS.map((k) => [k, typeof saved[k] === "number" ? saved[k] : DEFAULT_LAYOUT[k]])) as ChequeLayoutValues;
}

export async function saveChequeLayout(ctx: ServiceCtx, accountId: string, values: Record<string, string>) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Cheque layouts need the Manage accounts permission.");
  const workspaceId = ctx.workspace.id;
  const bank = await prisma.account.findFirst({ where: { id: accountId, workspaceId } });
  if (!bank || !isBankLike(bank)) throw badRequest("Choose one of your bank accounts.");
  const layout: Record<string, number> = {};
  for (const k of LAYOUT_FIELDS) {
    const n = Number(String(values[k] ?? "").trim());
    const min = k.startsWith("offset") ? -20 : 0;
    if (!Number.isFinite(n) || n < min || n > 210) throw badRequest("Positions are millimetres between 0 and 210 (the offsets between -20 and 20).");
    layout[k] = Math.round(n * 10) / 10;
  }
  await prisma.chequeLayout.upsert({ where: { accountId }, create: { accountId, workspaceId, layout }, update: { layout } });
}

export async function chequeForPrint(ctx: ServiceCtx, id: string) {
  const c = await prisma.cheque.findFirst({ where: { id, workspaceId: ctx.workspace.id, direction: "ISSUED" }, include: { bankAccount: { select: { id: true, name: true } } } });
  if (!c) return null;
  return {
    id: c.id, number: c.number, chequeDate: isoDate(c.chequeDate), amount: money2(c.amount), payee: c.payee, accountPayee: c.accountPayee, status: c.status as ChequeStatus,
    bank: c.bankAccount, company: ctx.workspace.companyName, layout: await chequeLayout(ctx.workspace.id, c.bankAccountId), printedAt: c.printedAt,
  };
}

export async function markPrinted(ctx: ServiceCtx, id: string) {
  await prisma.cheque.updateMany({ where: { id, workspaceId: ctx.workspace.id, direction: "ISSUED" }, data: { printedAt: new Date() } });
}
