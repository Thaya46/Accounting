/**
 * Opening balances bill by bill, as Tally's bill-wise breakup of a party's opening balance: the invoices and
 * bills still unpaid when the books start here. Each is a bill reference with no voucher, counted from the
 * opening balance's date. They explain the ledger's opening balance and don't change it; whatever they don't
 * cover (or an advance) is the part "on account".
 */
import type { Account } from "@prisma/client";
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import type { ServiceCtx } from "./transactions";
import { writeOpeningBalance } from "./opening";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_OPENING_BILLS = 500;
const LIVE = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] as const;

export const openingBillInput = z.object({
  ref: z.string().trim().min(1, "ref").max(100, "ref"),
  date: z.string().regex(ISO, "date"),
  /** Blank: due on the bill's date. */
  due: z.union([z.string().regex(ISO, "due"), z.literal("")]).optional().default(""),
  amount: z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "amount").refine((v) => dec(v).gt(0), "amount"),
});
export type OpeningBill = z.output<typeof openingBillInput>;
export const openingBillsInput = z.object({
  /** The day the opening balance is as on. */
  openingDate: z.string().regex(ISO, "openingDate"),
  bills: z.array(openingBillInput).max(MAX_OPENING_BILLS, "bills"),
  /** Also make the ledger's opening balance the total of these bills. */
  setBalance: z.boolean().optional().default(false),
});

/** Customers' and suppliers' ledgers: the ones with bills. */
export const keepsBills = (a: Pick<Account, "type" | "subtype" | "partyType">) =>
  (a.type === "ASSET" && (a.partyType === "DEBTOR" || a.subtype === "RECEIVABLE")) || (a.type === "LIABILITY" && (a.partyType === "CREDITOR" || a.subtype === "PAYABLE"));

export async function openingBills(workspaceId: string, accountId: string) {
  const [account, rows] = await Promise.all([
    prisma.account.findFirst({ where: { id: accountId, workspaceId } }),
    prisma.billAllocation.findMany({ where: { workspaceId, accountId, transactionId: null }, orderBy: [{ billDate: "asc" }, { createdAt: "asc" }] }),
  ]);
  if (!account || !keepsBills(account)) return null;
  const paid = await settledOf(prisma, workspaceId, accountId, rows.map((r) => r.refNo));
  const total = rows.reduce((s, r) => s.plus(dec(r.amount)), dec(0));
  return {
    account: { id: account.id, code: account.code, name: account.name, customer: account.type === "ASSET", currency: account.currency },
    openingBalance: money2(account.openingBalance),
    openingDate: account.openingBalanceDate ? isoDate(account.openingBalanceDate) : rows[0]?.openingDate ? isoDate(rows[0].openingDate) : null,
    bills: rows.map((r) => ({ ref: r.refNo, date: isoDate(r.billDate!), due: r.dueDate ? isoDate(r.dueDate) : isoDate(r.billDate!), amount: money2(r.amount), settled: money2(paid.get(r.refNo) ?? 0) })),
    total: money2(total),
    onAccount: money2(dec(account.openingBalance).minus(total)),
  };
}
export type OpeningBillsView = NonNullable<Awaited<ReturnType<typeof openingBills>>>;

/** What vouchers have settled (or will, once approved) against these bill numbers of a ledger. */
async function settledOf(db: Tx, workspaceId: string, accountId: string, refs: string[]) {
  if (!refs.length) return new Map<string, Decimal>();
  const rows = await db.billAllocation.groupBy({ by: ["refNo"], where: { workspaceId, accountId, refNo: { in: [...new Set(refs)] }, type: "AGST_REF", transaction: { status: { in: [...LIVE] } } }, _sum: { amount: true } });
  return new Map(rows.map((r) => [r.refNo, dec(r._sum.amount)]));
}

/** Replaces a customer's or supplier's opening bills. */
export async function saveOpeningBills(ctx: ServiceCtx, accountId: string, raw: z.input<typeof openingBillsInput>) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Opening bills need permission to manage accounts.");
  const v = openingBillsInput.parse(raw);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  parseISODate(v.openingDate);
  if (v.openingDate > today) throw badRequest("The opening date can't be in the future.");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
    const account = await tx.account.findFirst({ where: { id: accountId, workspaceId: ctx.workspace.id } });
    if (!account) throw notFound("Ledger not found.");
    const total = v.bills.reduce((s, b) => s.plus(b.amount), dec(0));
    // The opening balance's own date rules, unless it is being set now.
    const openingDate = v.setBalance || !account.openingBalanceDate || dec(account.openingBalance).isZero() ? v.openingDate : isoDate(account.openingBalanceDate);
    await writeOpeningBills(tx, ctx, account, v.bills, openingDate);
    if (v.setBalance && (!total.eq(dec(account.openingBalance)) || !account.openingBalanceDate || isoDate(account.openingBalanceDate) !== openingDate)) {
      await writeOpeningBalance(tx, ctx, account, money2(total), openingDate);
    }
    return { count: v.bills.length, total: money2(total) };
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** Writes a ledger's opening bills in place of the ones it has. Callers check permissions and lock the ledger. */
export async function writeOpeningBills(tx: Tx, ctx: ServiceCtx, account: Account, bills: OpeningBill[], openingDate: string) {
  const workspaceId = ctx.workspace.id;
  if (!keepsBills(account)) throw badRequest("Opening bills are for customers and suppliers.");
  if (account.currency && account.currency !== ctx.workspace.defaultCurrency) throw badRequest(`${account.name} is kept in ${account.currency}: opening bills are in ${ctx.workspace.defaultCurrency} only.`);
  const seen = new Set<string>();
  for (const b of bills) {
    if (seen.has(b.ref)) throw badRequest(`Bill ${b.ref} is listed twice.`);
    seen.add(b.ref);
    parseISODate(b.date);
    if (b.due) parseISODate(b.due);
    if (b.date > openingDate) throw badRequest(`Bill ${b.ref} is dated ${formatDate(b.date)}, after the opening date (${formatDate(openingDate)}). Enter it as an invoice or bill in Billing.`);
    if (b.due && b.due < b.date) throw badRequest(`Bill ${b.ref}: the due date is before the bill date.`);
  }
  const before = await tx.billAllocation.findMany({ where: { workspaceId, accountId: account.id, transactionId: null }, orderBy: [{ billDate: "asc" }, { createdAt: "asc" }] });
  // A bill in the books with the same number would share its payments.
  const clash = bills.length ? await tx.billAllocation.findFirst({ where: { workspaceId, accountId: account.id, type: "NEW_REF", refNo: { in: [...seen].filter((ref) => !before.some((o) => o.refNo === ref)) }, transaction: { status: { in: [...LIVE] } } }, select: { refNo: true } }) : null;
  if (clash) throw conflict(`${clash.refNo} is already an invoice or bill of ${account.name}. Leave it out of the opening bills.`);
  // Bills receipts and payments were matched to have to stay, for at least that much.
  const settled = await settledOf(tx, workspaceId, account.id, before.map((o) => o.refNo));
  for (const [ref, paid] of settled) {
    if (!paid.gt(0)) continue;
    const kept = bills.find((b) => b.ref === ref);
    if (!kept) throw conflict(`${money2(paid)} has been ${account.type === "ASSET" ? "received" : "paid"} against ${ref}. Reverse that first, or keep the bill.`);
    const others = await tx.billAllocation.aggregate({ where: { workspaceId, accountId: account.id, type: "NEW_REF", refNo: ref, transaction: { status: { in: [...LIVE] } } }, _sum: { amount: true } });
    if (dec(kept.amount).plus(dec(others._sum.amount)).lt(paid)) throw conflict(`${money2(paid)} has already been settled against ${ref}: its amount can't be less than that.`);
  }
  await tx.billAllocation.deleteMany({ where: { workspaceId, accountId: account.id, transactionId: null } });
  if (bills.length) await tx.billAllocation.createMany({ data: openingRows(workspaceId, account.id, bills, openingDate) });
  const list = (rows: { ref: string; amount: string }[]) => rows.slice(0, 200).map((b) => `${b.ref}: ${b.amount}`);
  await audit(tx, {
    workspaceId, actor: ctx.actor, entityType: "ACCOUNT", entityId: account.id, action: "OPENING_BILLS_SET",
    before: { bills: list(before.map((o) => ({ ref: o.refNo, amount: money2(o.amount) }))) },
    after: { ledger: account.name, openingDate, count: bills.length, total: money2(bills.reduce((s, b) => s.plus(b.amount), dec(0))), bills: list(bills.map((b) => ({ ref: b.ref, amount: money2(b.amount) }))) },
    ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
  });
}

/** Opening bills as rows to insert. */
export function openingRows(workspaceId: string, accountId: string, bills: OpeningBill[], openingDate: string) {
  return bills.map((b) => ({
    workspaceId, accountId, transactionId: null, type: "NEW_REF" as const, refNo: b.ref, billDate: parseISODate(b.date), openingDate: parseISODate(openingDate),
    dueDate: parseISODate(b.due || b.date), amount: money2(b.amount), pendingAmount: money2(b.amount),
  }));
}
