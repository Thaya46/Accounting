/** Receipts and payments through a bank account, made from a cheque or a bank statement line. */
import { badRequest } from "@/lib/errors";
import { parseISODate } from "@/lib/dates";
import type { Tx } from "@/lib/db";
import { dec, money2 } from "@/lib/money";
import { approvalsFor, createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { checkBillBalance } from "./billing";
import { joinRefs, mergeShares, type BillShare } from "./bill-balances";
import { isMoneyAccount } from "./account-roles";

type Ledger = { id: string; name: string; type: string; subtype: string | null; partyType: string | null };

export const isParty = (a: { subtype: string | null; partyType: string | null }) => Boolean(a.partyType) || a.subtype === "RECEIVABLE" || a.subtype === "PAYABLE";
export const intentFor = (ctx: ServiceCtx, amount: string) => (ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, amount) ? "post" : "submit");

export const sharesTotal = (bills: BillShare[]) => bills.reduce((s, b) => s.plus(b.amount), dec(0));

/**
 * Money in (Dr bank, Cr ledger) or out (Dr ledger, Cr bank). A receipt or payment for a party
 * can settle its bills (what is left of it stays on account); between two of your own accounts it is a contra entry.
 */
export async function moneyEntry(
  tx: Tx,
  ctx: ServiceCtx,
  o: { bank: { id: string }; other: Ledger; amount: string; moneyIn: boolean; date: string; bills?: BillShare[]; description: string; lineText?: string; reference?: string | null; paymentMethod?: string | null; /** The amount approval goes by, when this is one of several payments made together. */ approvalAmount?: string },
) {
  const amount = money2(o.amount);
  const bills = mergeShares(o.bills ?? []);
  if (bills.length && !isParty(o.other)) throw badRequest("Only a customer's or supplier's receipt or payment can settle a bill.");
  const left = dec(amount).minus(sharesTotal(bills));
  if (left.lt(0)) throw badRequest(`The bills add up to ${money2(sharesTotal(bills))}, more than the ${amount} ${o.moneyIn ? "received" : "paid"}.`);
  for (const b of bills) await checkBillBalance(tx, ctx.workspace.id, o.other.id, b.ref, b.amount, parseISODate(o.date));
  const billRef = bills.length ? joinRefs(bills.map((b) => b.ref)) : null;
  const text = o.lineText ?? o.description;
  const bankLine = { accountId: o.bank.id, description: text };
  const otherLine = { accountId: o.other.id, description: billRef ?? text };
  const lines = o.moneyIn
    ? [{ ...bankLine, debit: amount, credit: "0" }, { ...otherLine, debit: "0", credit: amount }]
    : [{ ...otherLine, debit: amount, credit: "0" }, { ...bankLine, debit: "0", credit: amount }];
  const voucherType = isMoneyAccount(o.other) ? "CONTRA" : o.moneyIn ? "RECEIPT" : "PAYMENT";
  const txn = await createTransaction(
    ctx,
    { type: "JOURNAL", date: o.date, description: o.description, paymentMethod: o.paymentMethod ?? null, reference: o.reference ?? null, lines },
    { db: tx, source: "MANUAL", intent: intentFor(ctx, o.approvalAmount ?? amount), extra: { voucherType, ...(o.approvalAmount ? { approvalsNeeded: Math.max(approvalsFor(ctx, o.approvalAmount), 1) } : {}), ...(isParty(o.other) ? { partyLedgerId: o.other.id } : {}), ...(billRef ? { invoiceNumber: billRef } : {}) } },
  );
  const own = { workspaceId: ctx.workspace.id, accountId: o.other.id, transactionId: txn.id };
  for (const b of bills) await tx.billAllocation.create({ data: { ...own, type: "AGST_REF", refNo: b.ref, amount: b.amount, pendingAmount: "0" } });
  if (bills.length && left.gt(0)) await tx.billAllocation.create({ data: { ...own, type: "ON_ACCOUNT", refNo: "On account", amount: money2(left), pendingAmount: money2(left) } });
  return txn;
}
