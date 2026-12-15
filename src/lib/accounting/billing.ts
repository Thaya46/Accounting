import type { Tx } from "@/lib/db";
import { prisma } from "@/lib/db";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { dec, money2 } from "@/lib/money";
import { parseISODate } from "@/lib/dates";
import { z } from "zod";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { isMoneyAccount } from "./account-roles";

const positive = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/).refine(v => dec(v).gt(0));
const item = z.object({ name: z.string().trim().min(1).max(120), qty: positive, price: positive });
export const billingInput = z.object({
  party: z.string().min(1), reference: z.string().trim().min(1).max(100), date: z.string(), due: z.string(),
  account: z.string().min(1), items: z.array(item).min(1).max(100), payment: z.boolean(),
  taxAccount: z.string(), gst: z.enum(["none","local","interstate"]), rate: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/),
  requestId: z.string().uuid(),
});

export async function checkBillBalance(tx: Tx, workspaceId: string, accountId: string, refNo: string, amount: string, date: Date) {
  await tx.$queryRaw`SELECT id FROM accounts WHERE id=${accountId} AND "workspaceId"=${workspaceId} FOR UPDATE`;
  const where = { workspaceId, accountId, refNo };
  const original = await tx.billAllocation.findFirst({ where: { ...where, type: "NEW_REF", transaction: { status: "POSTED", date: { lte: date } } } });
  if (!original) throw conflict("Select a posted invoice or bill dated on or before this payment.");
  const paid = await tx.billAllocation.aggregate({ where: { ...where, type: "AGST_REF", transaction: { status: "POSTED" } }, _sum: { amount: true } });
  if (dec(original.amount).minus(dec(paid._sum.amount)).lt(amount)) throw conflict("Payment exceeds the open balance.");
  // A backdated receipt must also fit the historical balance until any later reversal.
  const history = await tx.billAllocation.findMany({ where: { ...where, type: "AGST_REF", transaction: { status: "REVERSED", reversalEntry: { date: { gt: date } } } }, include: { transaction: { include: { reversalEntry: true } } } });
  const live = await tx.billAllocation.findMany({where: {...where, type:"AGST_REF", transaction:{status:"POSTED"}}, include:{transaction:true}});
  for (const day of [date, ...history.map(r => r.transaction.date), ...live.map(r => r.transaction.date)].filter(d => d >= date)) {
    const active = [...live.filter(r => r.transaction.date <= day), ...history.filter(r => r.transaction.date <= day && r.transaction.reversalEntry!.date > day)];
    if (active.reduce((s,r) => s.plus(dec(r.amount)), dec(amount)).gt(dec(original.amount))) throw conflict("This payment exceeds the invoice balance on its effective date.");
  }
}

export async function saveBill(ctx: ServiceCtx, raw: z.input<typeof billingInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE") || !ctx.permissions.has("TRANSACTION_VIEW")) throw forbidden("Billing requires transaction creation and viewing permissions.");
  const v = billingInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const date = parseISODate(v.date);
  const dueDate = v.payment ? null : parseISODate(v.due);
  if (dueDate && dueDate < date) throw badRequest("Due date must be on or after the issue date.");
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id=${v.party} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const party = await tx.account.findFirstOrThrow({ where: { id: v.party, workspaceId, isActive: true } });
    const sale = party.partyType === "DEBTOR" || party.subtype === "RECEIVABLE";
    if (!(sale && party.type === "ASSET") && !(!sale && party.type === "LIABILITY" && (party.partyType === "CREDITOR" || party.subtype === "PAYABLE"))) throw badRequest("Select a receivable or payable ledger.");
    const existing = await tx.transaction.findFirst({where:{workspaceId, externalRef:v.requestId,createdById:ctx.actor.id}});
    if (existing) return existing;
    const account = await tx.account.findFirstOrThrow({ where:{ id:v.account, workspaceId,isActive:true } });
    if (account.id === party.id || (v.payment ? !isMoneyAccount(account) : account.type !== (sale ? "INCOME" : "EXPENSE"))) throw badRequest(v.payment ? "Select a bank or cash account." : "Choose the income or expense account for this document.");
    let taxable = dec(0);
    const line = (accountId:string, debit:boolean, value:string, description:string) => ({accountId, debit:debit ? value : "0", credit:debit ? "0" : value, description});
    const lines = v.items.map(i => {
      const value = money2(dec(i.qty).times(i.price));
      if (!dec(value).gt(0)) throw badRequest("Each item must round to a positive value.");
      taxable = taxable.plus(value);
      return line(account.id, v.payment ? sale : !sale, value, i.name + " (" + i.qty + " × " + i.price + ")");
    });
    const tax = v.payment || v.gst === "none" ? dec(0) : dec(money2(taxable.times(v.rate).div(100)));
    const cgst = v.gst === "local" ? dec(money2(tax.div(2))) : dec(0);
    const sgst = v.gst === "local" ? tax.minus(cgst) : dec(0);
    const igst = v.gst === "interstate" ? tax : dec(0);
    if (tax.gt(0)) {
      const ledger = await tx.account.findFirst({where:{id:v.taxAccount,workspaceId,isActive:true,type:sale ? "LIABILITY" : "ASSET"}});
      if (!ledger || ledger.id === party.id) throw badRequest("Choose a separate input or output tax ledger.");
      lines.push(line(ledger.id,!sale,money2(tax),"GST"));
    }
    const amount = money2(taxable.plus(tax));
    lines.push(line(party.id,v.payment ? !sale : sale,amount,v.reference));
    if (v.payment) await checkBillBalance(tx,workspaceId,party.id,v.reference,amount,date);
    else if (await tx.billAllocation.findFirst({where:{workspaceId,accountId:party.id,refNo:v.reference,type:"NEW_REF"}})) throw conflict("This document reference already exists for this party.");
    const label = v.payment ? sale ? "Receipt" : "Payment" : sale ? "Sales invoice" : "Supplier bill";
    const txn = await createTransaction(ctx,{type:"JOURNAL",date:v.date,description:label+" "+v.reference+" · "+party.name,reference:v.reference,lines},{
      db:tx,source:"MANUAL",intent:ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx,amount) ? "post" : "submit",
      extra:{ externalRef:v.requestId, partyLedgerId:party.id, invoiceNumber:v.reference, invoiceDate:date,
        voucherType:v.payment ? sale ? "RECEIPT" : "PAYMENT" : sale ? "SALES" : "PURCHASE",
        ...(!v.payment && v.gst !== "none" ? {taxableAmount:money2(taxable),gstRate:v.rate,cgstAmount:money2(cgst),sgstAmount:money2(sgst),igstAmount:money2(igst)} : {}) },
    });
    await tx.billAllocation.create({data:{workspaceId,accountId:party.id,transactionId:txn.id,type:v.payment?"AGST_REF":"NEW_REF",refNo:v.reference,dueDate,amount,pendingAmount:v.payment?"0":amount}});
    return txn;
  },{timeout:30000});
}
