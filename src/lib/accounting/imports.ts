/**
 * Imports of goods: a bill of entry books the customs duty (into the cost of the goods) and the IGST and cess
 * paid at customs (input credit, GSTR-3B 4A(1)), paid from a bank or owed to a customs broker. Linked to the
 * supplier's import bill, its duty is added to the stock cost of that bill's goods.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { createTransaction, needsApproval, reverseTransactionIn, type ServiceCtx } from "./transactions";
import { ensureLedger } from "./system-ledgers";
import { isMoneyAccount } from "./account-roles";
import { validGstin } from "./gst-india";
import { BOE_NUMBER_RE, importIgst, periodBounds, periodLabel, PORT_CODE_RE, SWS_RATE } from "./gst-setoff";

const LIVE = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] as const;
const AMOUNT_RE = /^\d{1,13}(\.\d{1,2})?$/;
const amount = z.string().trim().transform((v) => v.replace(/,/g, "")).refine((v) => v === "" || AMOUNT_RE.test(v), "Enter amounts such as 125000 or 125000.50");

export const billOfEntryInput = z.object({
  registration: z.string().min(1, "Choose the GSTIN"),
  number: z.string().trim().refine((v) => BOE_NUMBER_RE.test(v), "The bill of entry number has 4 to 7 digits"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the bill of entry date"),
  port: z.string().trim().toUpperCase().refine((v) => PORT_CODE_RE.test(v), "The port code has 6 characters, like INMAA1"),
  fromSez: z.boolean().optional(),
  supplierGstin: z.string().trim().toUpperCase().optional(),
  assessable: amount.refine((v) => v !== "" && dec(v).gt(0), "Enter the assessable value"),
  basicDuty: amount.optional(),
  /** Empty: 10% of the basic duty. */
  welfareSurcharge: amount.optional(),
  otherDuty: amount.optional(),
  igstRate: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/, "Choose the IGST rate"),
  /** As on the bill of entry; empty: worked out. */
  igst: amount.optional(),
  cess: amount.optional(),
  purchase: z.string().optional(),
  dutyAccount: z.string().optional(),
  paidFrom: z.string().min(1, "Choose who was paid: the bank, or the customs broker"),
  inputLedger: z.string().min(1, "Choose the GST credit ledger"),
  requestId: z.string().min(8).max(64),
});

/** Records a bill of entry: Dr customs duty and GST credit, Cr the bank or the customs broker. */
export async function recordBillOfEntry(ctx: ServiceCtx, raw: z.input<typeof billOfEntryInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Recording a bill of entry needs permission to create transactions.");
  const v = billOfEntryInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  if (v.date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("A bill of entry can't be dated in the future.");
  if (v.fromSez && !(v.supplierGstin && validGstin(v.supplierGstin))) throw badRequest("Enter the GSTIN of the SEZ unit the goods came from.");
  const assessable = dec(v.assessable), basicDuty = dec(v.basicDuty || "0"), otherDuty = dec(v.otherDuty || "0");
  const welfareSurcharge = v.welfareSurcharge ? dec(v.welfareSurcharge) : basicDuty.times(SWS_RATE).div(100).toDecimalPlaces(0);
  const { igst: worked } = importIgst({ assessable, basicDuty, welfareSurcharge, otherDuty, igstRate: dec(v.igstRate) });
  const igst = v.igst ? dec(v.igst) : worked;
  if (igst.minus(worked).abs().gt(1)) throw badRequest(`IGST at ${Number(v.igstRate)}% on these values is ${money2(worked)}. Check the rate and the duties, or leave IGST empty.`);
  const cess = dec(v.cess || "0");
  const duty = basicDuty.plus(welfareSurcharge).plus(otherDuty);
  const credit = igst.plus(cess);
  const total = duty.plus(credit);
  if (!total.gt(0)) throw badRequest("Enter the duty and IGST paid on the bill of entry.");

  return prisma.$transaction(async (tx) => {
    const existing = await tx.billOfEntry.findUnique({ where: { requestId: v.requestId } });
    if (existing) {
      if (existing.workspaceId !== workspaceId) throw conflict("Reload the page and try again.");
      return existing;
    }
    await tx.$queryRaw`SELECT id FROM gst_registrations WHERE id=${v.registration} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const reg = await tx.gstRegistration.findFirst({ where: { id: v.registration, workspaceId } });
    if (!reg) throw notFound("GST registration not found");
    if (reg.scheme !== "REGULAR") throw badRequest(`${reg.gstin} is under the composition scheme: the IGST on imports is part of the cost, not credit. Book it as a purchase expense.`);
    await checkReturnOpen(tx, workspaceId, reg.id, v.date, "record a bill of entry dated");
    const same = await tx.billOfEntry.findMany({ where: { workspaceId, registrationId: reg.id, number: v.number, date: parseISODate(v.date) }, select: { transactionId: true } });
    if (same.length && (await tx.transaction.count({ where: { id: { in: same.map((s) => s.transactionId) }, status: { in: [...LIVE] } } }))) throw conflict(`Bill of entry ${v.number} of ${v.date} is already recorded.`);

    const purchase = v.purchase ? await tx.transaction.findFirst({ where: { id: v.purchase, workspaceId, voucherType: "PURCHASE", status: "POSTED" }, include: { invoiceLines: { select: { accountId: true }, take: 1 } } }) : null;
    if (v.purchase && !purchase) throw badRequest("Choose a posted supplier bill for the imported goods, or none.");
    const paidFrom = await tx.account.findFirst({ where: { id: v.paidFrom, workspaceId, isActive: true } });
    const party = paidFrom && paidFrom.type === "LIABILITY" && (paidFrom.partyType === "CREDITOR" || paidFrom.subtype === "PAYABLE");
    if (!paidFrom || !(isMoneyAccount(paidFrom) || party)) throw badRequest("Choose the bank it was paid from, or the customs broker (a supplier) who paid it.");
    const input = credit.gt(0) ? await tx.account.findFirst({ where: { id: v.inputLedger, workspaceId, isActive: true, type: "ASSET" } }) : null;
    if (credit.gt(0) && !input) throw badRequest("Choose the GST credit (input tax) ledger.");
    let dutyAccount = null;
    if (duty.gt(0)) {
      const chosen = v.dutyAccount || purchase?.invoiceLines[0]?.accountId;
      dutyAccount = chosen ? await tx.account.findFirst({ where: { id: chosen, workspaceId, isActive: true, type: "EXPENSE" } }) : null;
      if (v.dutyAccount && !dutyAccount) throw badRequest("Choose an expense account for the customs duty.");
      dutyAccount ??= await ensureLedger(tx, ctx, "CUSTOMS-DUTY", { name: "Customs Duty", type: "EXPENSE", subtype: null, groups: ["Purchase Accounts", "Direct Expenses"], description: "Basic customs duty, social welfare surcharge and other customs levies on imported goods: part of their cost." });
    }

    const line = (accountId: string, debit: boolean, value: Decimal, description: string) => ({ accountId, debit: debit ? money2(value) : "0", credit: debit ? "0" : money2(value), description });
    const lines = [];
    if (duty.gt(0)) lines.push(line(dutyAccount!.id, true, duty, `Customs duty: BCD ${money2(basicDuty)}, SWS ${money2(welfareSurcharge)}${otherDuty.gt(0) ? `, other ${money2(otherDuty)}` : ""}`));
    if (credit.gt(0)) lines.push(line(input!.id, true, credit, `IGST ${money2(igst)}${cess.gt(0) ? ` and cess ${money2(cess)}` : ""} on import`));
    const reference = `BOE ${v.number}`;
    lines.push(line(paidFrom.id, false, total, `${reference} · ${v.port}`));
    const txn = await createTransaction(
      ctx,
      { type: "JOURNAL", date: v.date, description: `Bill of entry ${v.number} · ${v.port}${purchase ? ` · ${purchase.invoiceNumber ?? purchase.reference ?? ""}` : ""}`, reference, lines },
      { db: tx, source: "MANUAL", intent: ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, money2(total)) ? "post" : "submit", extra: { externalRef: v.requestId, voucherType: party ? "JOURNAL" : "PAYMENT", gstRegistrationId: reg.id, ...(party ? { partyLedgerId: paidFrom.id } : {}) } },
    );
    if (party) {
      if (await tx.billAllocation.findFirst({ where: { workspaceId, accountId: paidFrom.id, refNo: reference, type: "NEW_REF" } })) throw conflict(`${paidFrom.name} already has a bill ${reference}.`);
      await tx.billAllocation.create({ data: { workspaceId, accountId: paidFrom.id, transactionId: txn.id, type: "NEW_REF", refNo: reference, dueDate: parseISODate(v.date), amount: money2(total), pendingAmount: money2(total) } });
    }
    const entry = await tx.billOfEntry.create({
      data: {
        workspaceId, registrationId: reg.id, transactionId: txn.id, purchaseId: purchase?.id ?? null, number: v.number, date: parseISODate(v.date), portCode: v.port,
        fromSez: Boolean(v.fromSez), supplierGstin: v.fromSez ? v.supplierGstin! : null, assessableValue: money2(assessable), basicDuty: money2(basicDuty), welfareSurcharge: money2(welfareSurcharge),
        otherDuty: money2(otherDuty), igstRate: dec(v.igstRate).toFixed(2), igst: money2(igst), cess: money2(cess), requestId: v.requestId, createdById: ctx.actor.id, createdByName: ctx.actor.name,
      },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "BILL_OF_ENTRY", entityId: entry.id, transactionId: txn.id, action: "CREATED", after: entry, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return entry;
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** A filed GSTR-3B already reported this period's credit: change it only after cancelling that return. */
async function checkReturnOpen(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], workspaceId: string, registrationId: string, day: string, what: string) {
  const filed = await tx.gstReturn.findMany({ where: { workspaceId, registrationId, status: "FILED" }, select: { period: true } });
  const covering = filed.find((r) => periodBounds(r.period).from <= day && day < periodBounds(r.period).to);
  if (covering) throw conflict(`The GSTR-3B for ${periodLabel(covering.period)} is filed in BIZACC. To ${what} ${day}, cancel that return first.`);
}

export async function cancelBillOfEntry(ctx: ServiceCtx, id: string, reason: string) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Missing permission: TRANSACTION_REVERSE");
  const why = reason.trim();
  if (!why) throw badRequest("Give a reason for cancelling.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const entry = await tx.billOfEntry.findFirst({ where: { id, workspaceId } });
    if (!entry) throw notFound("Bill of entry not found");
    await tx.$queryRaw`SELECT id FROM gst_registrations WHERE id=${entry.registrationId} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    await checkReturnOpen(tx, workspaceId, entry.registrationId, isoDate(entry.date), "cancel a bill of entry dated");
    const t = await tx.transaction.findFirst({ where: { id: entry.transactionId, workspaceId } });
    if (!t || t.status === "REVERSED" || t.status === "REJECTED") throw conflict("This bill of entry is already cancelled.");
    if (t.status === "POSTED") await reverseTransactionIn(tx, ctx, t.id, `Bill of entry cancelled: ${why}`, isoDate(t.date));
    else await tx.transaction.update({ where: { id: t.id }, data: { status: "REJECTED", updatedById: ctx.actor.id, updatedByName: ctx.actor.name } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "BILL_OF_ENTRY", entityId: entry.id, transactionId: t.id, action: "CANCELLED", reason: why, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  }, { maxWait: 10_000, timeout: 30_000 });
}

export type BillOfEntryRow = {
  id: string; number: string; date: string; port: string; fromSez: boolean; supplierGstin: string | null; assessable: string; duty: string; igstRate: string; igst: string; cess: string;
  status: string; transactionId: string; entryNumber: number; purchase: { id: string; number: string } | null; createdByName: string;
};
export async function listBillsOfEntry(workspaceId: string, registrationId: string): Promise<BillOfEntryRow[]> {
  const rows = await prisma.billOfEntry.findMany({ where: { workspaceId, registrationId }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 200 });
  const ids = [...rows.map((r) => r.transactionId), ...rows.map((r) => r.purchaseId).filter(Boolean)] as string[];
  const txns = new Map((await prisma.transaction.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true, number: true, status: true, invoiceNumber: true, reference: true } })).map((t) => [t.id, t]));
  return rows.map((r) => {
    const t = txns.get(r.transactionId);
    const p = r.purchaseId ? txns.get(r.purchaseId) : undefined;
    return {
      id: r.id, number: r.number, date: isoDate(r.date), port: r.portCode, fromSez: r.fromSez, supplierGstin: r.supplierGstin, assessable: money2(r.assessableValue),
      duty: money2(dec(r.basicDuty).plus(r.welfareSurcharge).plus(r.otherDuty)), igstRate: dec(r.igstRate).toString(), igst: money2(r.igst), cess: money2(r.cess),
      status: t?.status ?? "REJECTED", transactionId: r.transactionId, entryNumber: t?.number ?? 0,
      purchase: p ? { id: p.id, number: p.invoiceNumber ?? p.reference ?? String(p.number) } : null, createdByName: r.createdByName,
    };
  });
}
