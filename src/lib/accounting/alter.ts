/**
 * Altering posted vouchers, as in Tally. The voucher keeps its number and its place in the books, and
 * every earlier version is kept: its old entry stays, cancelled by an entry of the same date, and a new
 * entry is posted. Reports for any period show the voucher as it is now; its history shows who changed
 * what, when and why.
 *
 * A voucher can't be altered once something else depends on it as it was: a filed GST return, an IRN or
 * e-way bill, a TDS deposit, a bank reconciliation, an export to another system, or notes issued against
 * it. Vouchers that other parts of BIZACC make (the counter, payroll, GST payments and so on) are changed
 * there. Those are reversed and entered again instead.
 */
import { Prisma, type Transaction } from "@prisma/client";
import type { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate } from "@/lib/dates";
import { dec, money2 } from "@/lib/money";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { billingInput, saveBillIn } from "./billing";
import { periodBounds, periodLabel } from "./gst-setoff";
import { shipToOf, shipToText, type ShipTo } from "./ship-to";
import { cancelForAlterIn, FX_REVALUATION_REF, postAlteredIn, transactionInputSchema, type ServiceCtx, type TransactionInput, type VersionChange } from "./transactions";

export type AlterKind = "voucher" | "bill";
export type AlterStatus = { kind: AlterKind } | { blocked: string };

const BILL_TYPES = new Set(["SALES", "PURCHASE", "RECEIPT", "PAYMENT"]);
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

/** Voucher fields an invoice, bill, receipt or payment may set: cleared first, so a changed document drops what no longer applies. */
const BILL_RESET: Prisma.TransactionUncheckedUpdateInput = {
  reverseCharge: false, selfInvoiceNumber: null, itcUse: "ELIGIBLE", foreignCurrency: null, foreignRate: null, foreignAmount: null,
  shippingBillNumber: null, shippingBillDate: null, portCode: null, exportCountry: null, supplyType: null, gstAdvance: false,
  gstRegistrationId: null, placeOfSupply: null, taxableAmount: null, gstRate: null, cgstAmount: null, sgstAmount: null, igstAmount: null,
  partyName: null, partyGstin: null, partyState: null, partyAddress: null, hsnCode: null,
  shipToName: null, shipToGstin: null, shipToAddress: null, shipToState: null,
};

const canAlter = (ctx: WorkspaceContext) => ctx.permissions.has("TRANSACTION_POST") && ctx.permissions.has("TRANSACTION_REVERSE") && ctx.permissions.has("TRANSACTION_CREATE");

/** Whether a posted voucher can be altered here, and with which form; or why not. */
export async function alterStatus(db: Tx, ctx: WorkspaceContext, txn: Transaction): Promise<AlterStatus> {
  const workspaceId = ctx.workspace.id;
  if (txn.status !== "POSTED" || !txn.journalEntryId) return { blocked: "Only posted vouchers can be altered." };
  const closed = (await db.workspaceSettings.findUnique({ where: { workspaceId }, select: { closedThrough: true } }))?.closedThrough;
  if (closed && txn.date <= closed) return { blocked: `The books are closed through ${formatDate(isoDate(closed))}. Reopen that period to alter it.` };

  // Made by another part of BIZACC: changed there, or reversed.
  const links = await db.transaction.findUniqueOrThrow({
    where: { id: txn.id },
    select: {
      posBill: { select: { transactionId: true } }, payRun: { select: { id: true } }, payRunPayment: { select: { id: true } }, tdsChallan: { select: { id: true } },
      interestCharge: { select: { id: true } }, cheque: { select: { id: true } }, supplierPaymentLine: { select: { payment: { select: { number: true } } } }, expenseClaim: { select: { number: true } }, claimPayments: { select: { number: true }, take: 1 }, chequeBounce: { select: { id: true } },
      yearEndDepreciation: { select: { id: true } }, yearEndTransfer: { select: { id: true } }, assetDisposal: { select: { id: true } },
      eDocument: { select: { irn: true, irnCancelled: true, ewbNo: true } },
      _count: { select: { assetCharges: true, invoiceLines: true, billAllocations: true, tdsEntries: true, advanceAdjustments: true, advanceUses: true, exportItems: true, statementLines: true, notesAgainst: { where: { status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] } } } } },
    },
  });
  const [system] = await db.$queryRaw<{ what: string | null }[]>`
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM bills_of_entry WHERE "transactionId" = ${txn.id}) THEN 'an import (bill of entry)'
      WHEN EXISTS (SELECT 1 FROM bills_of_entry WHERE "purchaseId" = ${txn.id}) THEN 'a bill of entry linked to it'
      WHEN EXISTS (SELECT 1 FROM gst_challans WHERE "transactionId" = ${txn.id}) THEN 'a GST challan'
      WHEN EXISTS (SELECT 1 FROM gst_returns WHERE "transactionId" = ${txn.id} OR "reversalId" = ${txn.id}) THEN 'GSTR-3B filing'
      WHEN EXISTS (SELECT 1 FROM forex_revaluations WHERE "transactionId" = ${txn.id}) THEN 'forex revaluation'
      WHEN EXISTS (SELECT 1 FROM gst_itc_reversals WHERE "transactionId" = ${txn.id}) THEN 'an ITC reversal'
    END AS what`;
  const madeBy =
    links.posBill ? "the counter (point of sale)" : links.payRun || links.payRunPayment ? "payroll" : links.tdsChallan ? "a TDS deposit" : links.interestCharge ? "an interest charge"
    : links.cheque || links.chequeBounce ? "cheque printing" : links.supplierPaymentLine ? `supplier payment ${links.supplierPaymentLine.payment.number}` : links.expenseClaim || links.claimPayments.length ? `expense claim ${(links.expenseClaim ?? links.claimPayments[0]).number}` : links.yearEndDepreciation || links.yearEndTransfer ? "the year-end" : links.assetDisposal || links._count.assetCharges ? "the fixed asset register" : system?.what
    ?? (txn.externalRef?.startsWith(FX_REVALUATION_REF) ? "forex revaluation" : txn.externalRef?.startsWith("CMP08:") ? "CMP-08" : txn.externalRef?.startsWith("GSTR3B:") ? "GSTR-3B filing" : null);
  if (madeBy) return { blocked: `This voucher comes from ${madeBy}. Change it there, or reverse it.` };
  if (txn.voucherType === "CREDIT_NOTE" || txn.voucherType === "DEBIT_NOTE") return { blocked: "Credit and debit notes can't be altered. Reverse the note and issue it again." };
  if (links._count.notesAgainst) return { blocked: "Credit or debit notes were issued against it. Reverse them first." };
  if (links._count.exportItems) return { blocked: "It has been exported to another accounting system. Reverse it and enter it again, so the export stays right." };
  if (links._count.statementLines) return { blocked: "It's matched to a bank statement line. Unmatch it first." };
  if (await db.journalLine.count({ where: { journalEntryId: txn.journalEntryId, reconciledAt: { not: null } } })) return { blocked: "It's reconciled with the bank. Undo that reconciliation first." };
  const e = links.eDocument;
  if (e?.irn && !e.irnCancelled) return { blocked: "It has an IRN. Cancel the IRN first (within 24 hours of issue), or issue a credit or debit note." };
  if (e?.ewbNo) return { blocked: "It has an e-way bill. Cancel the e-way bill and the voucher, then enter it again." };
  const filed = await filedReturn(db, workspaceId, txn);
  if (filed) return { blocked: filed };
  const deposited = await db.tdsEntry.findFirst({ where: { transactionId: txn.id, challanId: { not: null } }, include: { challan: { select: { serialNo: true, date: true } } } });
  if (deposited?.challan) return { blocked: `Its ${deposited.kind === "TCS" ? "TCS" : "TDS"} was deposited with challan ${deposited.challan.serialNo} of ${formatDate(isoDate(deposited.challan.date))}. Reverse that deposit first.` };

  const billing = links._count.invoiceLines + links._count.billAllocations + links._count.tdsEntries + links._count.advanceAdjustments + links._count.advanceUses > 0;
  if (!billing) {
    if (txn.voucherType && BILL_TYPES.has(txn.voucherType) && txn.partyLedgerId && txn.invoiceNumber) return { blocked: "This document can't be altered. Reverse it and enter it again." };
    return { kind: "voucher" };
  }
  if (txn.externalRef?.startsWith("TALLY:")) return { blocked: "It came from Tally with its bills and items. Reverse it and enter it again." };
  if (!txn.voucherType || !BILL_TYPES.has(txn.voucherType) || !txn.partyLedgerId) return { blocked: "Vouchers with bill references can be altered only if made in Billing. Reverse it and enter it again." };
  if (txn.foreignCurrency) return { blocked: "Foreign-currency documents can't be altered yet. Reverse it and enter it again." };
  if (txn.gstAdvance || links._count.advanceUses || (await db.billAllocation.count({ where: { transactionId: txn.id, type: "ADVANCE" } }))) return { blocked: "Advances can't be altered. Reverse it and enter it again." };
  if (links._count.advanceAdjustments) return { blocked: "It uses a customer's advance. Reverse it and enter it again." };
  if (await db.invoiceLine.count({ where: { transactionId: txn.id, sourceLineId: { not: null } } })) return { blocked: "It was made from an order or a delivery or receipt note. Reverse it and make it again from that document." };
  return { kind: "bill" };
}

/** A filed GST return that reported this voucher, as a reason it can't change. */
async function filedReturn(db: Tx, workspaceId: string, t: { gstRegistrationId: string | null; date: Date; voucherType: string | null; cgstAmount?: unknown; sgstAmount?: unknown; igstAmount?: unknown; taxableAmount?: unknown }) {
  if (!t.gstRegistrationId) return null;
  const day = isoDate(t.date);
  const covers = (period: string) => periodBounds(period).from <= day && day < periodBounds(period).to;
  if (t.voucherType === "SALES") {
    const g1 = (await db.gstr1Filing.findMany({ where: { workspaceId, registrationId: t.gstRegistrationId, status: "FILED" }, select: { period: true } })).find((f) => covers(f.period));
    if (g1) return `GSTR-1 for ${periodLabel(g1.period)} is filed with it. Correct it with a credit or debit note, or cancel that filing in BIZACC first.`;
  }
  const g3 = (await db.gstReturn.findMany({ where: { workspaceId, registrationId: t.gstRegistrationId, status: "FILED" }, select: { period: true } })).find((f) => covers(f.period));
  if (g3) return `The GSTR-3B for ${periodLabel(g3.period)} is filed in BIZACC. Cancel that return first, or correct it with a credit or debit note.`;
  return null;
}

async function lock(tx: Tx, ctx: WorkspaceContext, id: string) {
  await tx.$queryRaw`SELECT id FROM transactions WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
  const txn = await tx.transaction.findFirst({ where: { id, workspaceId: ctx.workspace.id } });
  if (!txn) throw notFound("Transaction not found");
  if (txn.createdById !== ctx.user.id && !ctx.permissions.has("TRANSACTION_VIEW")) throw notFound("Transaction not found");
  return txn;
}

/** Alters a posted voucher made in the voucher form (income, expense, transfer or journal). */
export async function alterVoucher(ctx: ServiceCtx, id: string, raw: unknown, reason: string, expectedVersion?: number | null) {
  if (!canAlter(ctx)) throw forbidden("Altering a posted voucher needs the permissions to create, post and reverse vouchers.");
  const input: TransactionInput = transactionInputSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    const txn = await lock(tx, ctx, id);
    const status = await alterStatus(tx, ctx, txn);
    if ("blocked" in status) throw conflict(status.blocked);
    if (status.kind !== "voucher") throw badRequest("Alter this document from its own form.");
    const c = await cancelForAlterIn(tx, ctx, id);
    const updated = await postAlteredIn(tx, ctx, c, input, { reason, expectedVersion });
    const filed = await filedReturn(tx, ctx.workspace.id, updated);
    if (filed) throw conflict(filed);
    return updated;
  }, TX_OPTIONS);
}

/** An invoice, bill, receipt or payment's own records, kept with its earlier version. */
async function documentsOf(db: Tx, id: string) {
  const [lines, allocations, tds] = await Promise.all([
    db.invoiceLine.findMany({ where: { transactionId: id }, orderBy: { lineNo: "asc" }, include: { account: { select: { name: true } }, stockItem: { select: { name: true } }, godown: { select: { name: true } } } }),
    db.billAllocation.findMany({ where: { transactionId: id }, orderBy: { createdAt: "asc" } }),
    db.tdsEntry.findMany({ where: { transactionId: id }, include: { section: { select: { section: true, oldSection: true } } } }),
  ]);
  return {
    lines,
    allocations,
    tds,
    json: {
      lines: lines.map((l) => ({
        description: l.description, hsn: l.hsnCode, qty: l.quantity.toString(), unit: l.unit, rate: money2(l.rate), discount: l.discountPct.toString(), taxable: money2(l.taxableValue),
        gstRate: l.gstRate.toString(), cgst: money2(l.cgstAmount), sgst: money2(l.sgstAmount), igst: money2(l.igstAmount), account: l.account.name, stockItem: l.stockItem?.name ?? null, godown: l.godown?.name ?? null, serials: l.serials,
      })),
      bills: allocations.map((a) => ({ type: a.type, refNo: a.refNo, amount: money2(a.amount), dueDate: a.dueDate ? isoDate(a.dueDate) : null })),
      tds: tds.map((t) => ({ kind: t.kind, section: t.section?.oldSection ?? t.section?.section ?? null, rate: t.rate.toString(), amount: money2(t.amount) })),
    } as Prisma.InputJsonValue,
  };
}

/**
 * Alters a posted invoice, bill, receipt or payment made in Billing: the form is checked and saved as for a new
 * one, but the voucher, its number and its invoice number stay; its document lines, bill references and TDS
 * are replaced. Payments already against an invoice stay against it, so it can't drop below them.
 */
export async function alterBill(ctx: ServiceCtx, id: string, raw: z.input<typeof billingInput>, reason: string, expectedVersion?: number | null) {
  if (!canAlter(ctx)) throw forbidden("Altering a posted voucher needs the permissions to create, post and reverse vouchers.");
  if (!reason.trim()) throw badRequest("Give a reason for the change.");
  return prisma.$transaction(async (tx) => {
    const workspaceId = ctx.workspace.id;
    const txn = await lock(tx, ctx, id);
    const status = await alterStatus(tx, ctx, txn);
    if ("blocked" in status) throw conflict(status.blocked);
    if (status.kind !== "bill") throw badRequest("Alter this voucher from the voucher form.");
    const docs = await documentsOf(tx, id);
    // What other receipts, payments and notes have settled against it.
    const own = docs.allocations.find((a) => a.type === "NEW_REF");
    const settled = own
      ? (await tx.billAllocation.findMany({ where: { workspaceId, accountId: own.accountId, refNo: own.refNo, type: "AGST_REF", transactionId: { not: id }, transaction: { status: "POSTED" } }, select: { amount: true } })).reduce((s, a) => s.plus(dec(a.amount)), dec(0))
      : dec(0);

    const extra = documentChanges(txn, docs, billingInput.parse(raw));
    const c = await cancelForAlterIn(tx, ctx, id);
    await tx.invoiceLine.deleteMany({ where: { transactionId: id } });
    await tx.billAllocation.deleteMany({ where: { transactionId: id } });
    await tx.tdsEntry.deleteMany({ where: { transactionId: id } });
    await tx.gstB2bInvoice.deleteMany({ where: { transactionId: id } });
    const saved = await saveBillIn(tx, ctx, raw, {
      alter: {
        id,
        selfInvoiceNumber: txn.selfInvoiceNumber,
        post: (input, fields) => postAlteredIn(tx, ctx, c, input, { reason, documents: docs.json, expectedVersion, changes: extra }, { ...BILL_RESET, ...fields }),
      },
    });
    if (saved.id !== id) throw Error("The altered document was saved as a new voucher.");
    const after = await tx.transaction.findUniqueOrThrow({ where: { id } });
    if (after.voucherType !== txn.voucherType) throw badRequest(`This is a ${KIND[txn.voucherType ?? ""] ?? "document"}: it stays one. Choose a ${txn.voucherType === "SALES" || txn.voucherType === "RECEIPT" ? "customer" : "supplier"}, or reverse it and enter a new one.`);
    const filed = await filedReturn(tx, workspaceId, after);
    if (filed) throw conflict(filed);
    if (own && settled.gt(0)) {
      const mine = await tx.billAllocation.findFirst({ where: { transactionId: id, type: "NEW_REF" } });
      if (!mine || mine.accountId !== own.accountId || mine.refNo !== own.refNo) throw conflict(`${money2(settled)} has been received or paid against ${own.refNo}. Keep the same party and number, or reverse those first.`);
      if (dec(mine.amount).lt(settled)) throw conflict(`${money2(settled)} has already been settled against ${own.refNo}: the new total can't be less than that.`);
    }
    return after;
  }, TX_OPTIONS);
}

/** Changes to a document that its entry doesn't show: the due date, the address, and each line's HSN, unit, godown, batch and serial numbers. */
function documentChanges(txn: Transaction, docs: Awaited<ReturnType<typeof documentsOf>>, v: z.output<typeof billingInput>): VersionChange[] {
  const out: VersionChange[] = [];
  const own = docs.allocations.find((a) => a.type === "NEW_REF");
  const due = own?.dueDate ? isoDate(own.dueDate) : "";
  if (!v.payment && own && due !== v.due) out.push({ label: "Due date", before: due || "—", after: v.due || "—" });
  if (!v.payment && (v.partyAddress?.trim() ?? "") !== "" && (txn.partyAddress ?? "") !== v.partyAddress!.trim()) out.push({ label: "Address", before: txn.partyAddress || "—", after: v.partyAddress!.trim() });
  if (!v.payment) {
    const was = shipToText(shipToOf(txn));
    const now = shipToText(v.shipToAddress ? { name: v.shipToName || txn.partyName || "", gstin: v.shipToGstin ?? "", address: v.shipToAddress, state: v.shipToState || (v.shipToGstin ?? "").slice(0, 2) } : null);
    if (was !== now) out.push({ label: "Delivered to", before: was, after: now });
  }
  if (v.payment && v.bills) {
    const show = (list: { ref: string; amount: string }[]) => list.map((b) => `${b.ref} ${money2(b.amount)}`).sort().join(", ") || "On account";
    const before = show(docs.allocations.filter((a) => a.type === "AGST_REF").map((a) => ({ ref: a.refNo, amount: money2(a.amount) })));
    const after = show(v.bills);
    if (before !== after) out.push({ label: "Settles", before, after });
  }
  const sign = (l: { hsn: string; unit: string; stock: string; godown: string; batch: string; serials: string }) => [l.hsn, l.unit, l.stock, l.godown, l.batch, l.serials].join("|");
  const was = docs.lines.map((l) => sign({ hsn: l.hsnCode ?? "", unit: l.unit, stock: l.stockItemId ?? "", godown: l.stockItemId ? (l.godownId ?? "") : "", batch: l.batchId ? "b" : "", serials: l.serials.join(",") }));
  const now = v.payment ? [] : v.items.map((i) => sign({ hsn: i.hsn ?? "", unit: i.unit ?? "", stock: i.stockItem ?? "", godown: i.stockItem ? (i.godown ?? "") : "", batch: i.batch ? "b" : "", serials: (i.serials ?? "").split(/[\s,]+/).filter(Boolean).join(",") }));
  if (!v.payment && was.join("\n") !== now.join("\n")) out.push({ label: "Item details", before: `${docs.lines.length} line${docs.lines.length === 1 ? "" : "s"}`, after: "HSN, unit, stock item, godown, batch or serial numbers changed" });
  return out;
}

const KIND: Record<string, string> = { SALES: "sales invoice", PURCHASE: "supplier bill", RECEIPT: "receipt", PAYMENT: "payment" };

/** A posted invoice, bill, receipt or payment as the billing form takes it, to alter it. */
export type BillAlterValues = {
  id: string;
  ref: string;
  version: number;
  mode: "issue" | "payment";
  party: string;
  date: string;
  due: string;
  reference: string;
  account: string;
  taxAccount: string;
  registration: string;
  partyGstin: string;
  partyAddress: string;
  shipTo: ShipTo | null;
  place: string;
  gst: "local" | "interstate" | "none";
  rcm: boolean;
  itcUse: string;
  /** Supplier bills: paise added or taken off at the foot of the bill. */
  roundOff: string;
  lut: boolean;
  supply: "" | "SEZ" | "DEXP";
  tdsSection: string;
  tdsRate: string;
  customerTds: string;
  customerTdsSection: string;
  /** Receipts and payments: the bills settled. */
  bills: { ref: string; amount: string }[];
  shippingBill: string;
  shippingBillDate: string;
  port: string;
  exportCountry: string;
  amount: string;
  lines: { name: string; hsn: string; unit: string; qty: string; price: string; discount: string; gstRate: string; stockItem: string; godown: string; batch: string; expiry: string; serials: string; /** The line's own ledger, when not the document's. */ account: string }[];
};

export async function billAlterValues(ctx: WorkspaceContext, id: string): Promise<BillAlterValues | null> {
  const txn = await prisma.transaction.findFirst({ where: { id, workspaceId: ctx.workspace.id }, include: { journalEntry: { include: { lines: { include: { account: { select: { code: true, subtype: true, type: true } } } } } } } });
  if (!txn?.journalEntry || !txn.partyLedgerId) return null;
  const [docs, versions] = await Promise.all([documentsOf(prisma, id), prisma.transactionVersion.count({ where: { transactionId: id } })]);
  const batchIds = docs.lines.map((l) => l.batchId).filter((b): b is string => Boolean(b));
  const batches = new Map((await prisma.stockBatch.findMany({ where: { id: { in: batchIds } }, select: { id: true, number: true, expiryDate: true } })).map((b) => [b.id, b]));
  const payment = txn.voucherType === "RECEIPT" || txn.voucherType === "PAYMENT";
  const own = docs.allocations.find((a) => a.type === (payment ? "AGST_REF" : "NEW_REF"));
  const lines = txn.journalEntry.lines;
  // Receipts and payments: the bank or cash line; documents: the ledger the items went to, and the GST ledger.
  const moneyLine = payment ? lines.find((l) => l.accountId !== txn.partyLedgerId && l.account.type === "ASSET" && !["TAX"].includes(l.account.subtype ?? "") && !(l.description ?? "").startsWith("TDS")) : undefined;
  const taxLine = lines.find((l) => l.description === "GST");
  // The ledger most of the value is on is the document's; lines on others name theirs.
  const byLedger = new Map<string, ReturnType<typeof dec>>();
  for (const l of docs.lines) byLedger.set(l.accountId, (byLedger.get(l.accountId) ?? dec(0)).plus(dec(l.taxableValue)));
  const mainLedger = [...byLedger].reduce<[string, ReturnType<typeof dec>] | null>((best, x) => (!best || x[1].gt(best[1]) ? x : best), null)?.[0] ?? "";
  const tds = docs.tds[0];
  const rounding = txn.voucherType === "PURCHASE" ? lines.find((l) => l.description === "Round off") : undefined;
  const taxed = [txn.cgstAmount, txn.sgstAmount, txn.igstAmount].some((v) => v && dec(v).gt(0));
  const lut = !taxed && (txn.placeOfSupply === "96" || txn.supplyType === "SEZWOP") && docs.lines.some((l) => dec(l.gstRate).gt(0));
  const gst = txn.igstAmount && dec(txn.igstAmount).gt(0) ? "interstate" : txn.cgstAmount && dec(txn.cgstAmount).gt(0) ? "local" : lut ? "interstate" : "none";
  return {
    id,
    ref: txn.invoiceNumber ?? txn.reference ?? String(txn.number),
    version: versions,
    mode: payment ? "payment" : "issue",
    party: txn.partyLedgerId,
    date: isoDate(txn.date),
    due: own?.dueDate ? isoDate(own.dueDate) : isoDate(txn.date),
    reference: payment ? (own?.refNo ?? txn.reference ?? "") : (txn.invoiceNumber ?? txn.reference ?? ""),
    account: payment ? (moneyLine?.accountId ?? "") : mainLedger,
    taxAccount: taxLine?.accountId ?? "",
    registration: txn.gstRegistrationId ?? "",
    partyGstin: txn.partyGstin ?? "",
    partyAddress: txn.partyAddress ?? "",
    shipTo: shipToOf(txn),
    place: txn.placeOfSupply ?? "",
    gst,
    rcm: txn.reverseCharge,
    itcUse: txn.itcUse,
    roundOff: rounding ? money2(dec(rounding.debit).minus(dec(rounding.credit))) : "",
    lut,
    supply: txn.supplyType === "SEZWP" || txn.supplyType === "SEZWOP" ? "SEZ" : txn.supplyType === "DEXP" ? "DEXP" : "",
    tdsSection: tds && tds.kind !== "TDS_BY_CUSTOMER" ? (tds.sectionId ?? "") : "",
    tdsRate: tds && tds.kind !== "TDS_BY_CUSTOMER" ? dec(tds.rate).toString() : "",
    customerTds: tds?.kind === "TDS_BY_CUSTOMER" ? money2(tds.amount) : "",
    customerTdsSection: tds?.kind === "TDS_BY_CUSTOMER" ? (tds.sectionId ?? "") : "",
    bills: payment ? docs.allocations.filter((a) => a.type === "AGST_REF").map((a) => ({ ref: a.refNo, amount: money2(a.amount) })) : [],
    shippingBill: txn.shippingBillNumber ?? "",
    shippingBillDate: txn.shippingBillDate ? isoDate(txn.shippingBillDate) : "",
    port: txn.portCode ?? "",
    exportCountry: txn.exportCountry ?? "",
    amount: moneyLine ? money2(dec(moneyLine.debit).plus(dec(moneyLine.credit))) : "",
    lines: docs.lines.map((l) => {
      const b = l.batchId ? batches.get(l.batchId) : undefined;
      return {
        name: l.description, hsn: l.hsnCode ?? "", unit: l.unit, qty: dec(l.quantity).toString(), price: dec(l.rate).toFixed(2), discount: dec(l.discountPct).isZero() ? "" : dec(l.discountPct).toString(),
        gstRate: dec(l.gstRate).toString(), stockItem: l.stockItemId ?? "", godown: l.godownId ?? "", batch: b?.number ?? "", expiry: b?.expiryDate ? isoDate(b.expiryDate) : "", serials: l.serials.join(", "),
        account: l.accountId === mainLedger ? "" : l.accountId,
      };
    }),
  };
}

export type VersionView = {
  version: number;
  alteredAt: string;
  alteredBy: string;
  reason: string;
  changes: VersionChange[];
  entry: { number: number; date: string; lines: { account: string; debit: string; credit: string; description: string | null }[] };
  documents: { lines: { description: string; qty: string; unit: string; rate: string; taxable: string; gstRate: string }[] } | null;
};

/** A voucher's earlier versions, oldest first. */
export async function versionHistory(workspaceId: string, transactionId: string): Promise<VersionView[]> {
  const rows = await prisma.transactionVersion.findMany({ where: { workspaceId, transactionId }, orderBy: { version: "asc" } });
  return rows.map((r) => {
    const snap = r.snapshot as { entry: VersionView["entry"]; documents?: VersionView["documents"] };
    return {
      version: r.version,
      alteredAt: r.alteredAt.toISOString(),
      alteredBy: r.alteredByName,
      reason: r.reason,
      changes: (r.changes as VersionChange[]) ?? [],
      entry: snap.entry,
      documents: snap.documents ?? null,
    };
  });
}
