/** Receipts and payments through a bank account, made from a cheque or a bank statement line. */
import { badRequest } from "@/lib/errors";
import { parseISODate } from "@/lib/dates";
import type { Tx } from "@/lib/db";
import { money2 } from "@/lib/money";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { checkBillBalance } from "./billing";
import { isMoneyAccount } from "./account-roles";

type Ledger = { id: string; name: string; type: string; subtype: string | null; partyType: string | null };

export const isParty = (a: { subtype: string | null; partyType: string | null }) => Boolean(a.partyType) || a.subtype === "RECEIVABLE" || a.subtype === "PAYABLE";
export const intentFor = (ctx: ServiceCtx, amount: string) => (ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, amount) ? "post" : "submit");

/**
 * Money in (Dr bank, Cr ledger) or out (Dr ledger, Cr bank). A receipt or payment for a party
 * can settle one of its bills; between two of your own accounts it is a contra entry.
 */
export async function moneyEntry(
  tx: Tx,
  ctx: ServiceCtx,
  o: { bank: { id: string }; other: Ledger; amount: string; moneyIn: boolean; date: string; billRef?: string | null; description: string; lineText?: string; reference?: string | null; paymentMethod?: string | null },
) {
  const amount = money2(o.amount);
  const billRef = o.billRef || null;
  if (billRef) {
    if (!isParty(o.other)) throw badRequest("Only a customer's or supplier's receipt or payment can settle a bill.");
    await checkBillBalance(tx, ctx.workspace.id, o.other.id, billRef, amount, parseISODate(o.date));
  }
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
    { db: tx, source: "MANUAL", intent: intentFor(ctx, amount), extra: { voucherType, ...(isParty(o.other) ? { partyLedgerId: o.other.id } : {}), ...(billRef ? { invoiceNumber: billRef } : {}) } },
  );
  if (billRef) await tx.billAllocation.create({ data: { workspaceId: ctx.workspace.id, accountId: o.other.id, transactionId: txn.id, type: "AGST_REF", refNo: billRef, amount, pendingAmount: "0" } });
  return txn;
}
