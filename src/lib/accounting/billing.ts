import type { Tx } from "@/lib/db";
import { prisma } from "@/lib/db";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { dec, money2, type Decimal } from "@/lib/money";
import { parseISODate } from "@/lib/dates";
import { z } from "zod";
import { createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { isMoneyAccount } from "./account-roles";
import { states, validGstin } from "./gst-india";
import { formatDocumentNumber, financialYearOf, gstModeFor, GST_DOCUMENT_NUMBER_RE, HSN_RE, invoiceTotals, UQC_CODES } from "./invoice-math";
import { audit } from "@/lib/audit";
import { resolveStockLines } from "./stock-lines";
import { claimSourceLines } from "./trade-links";
import { ensureLedger } from "./system-ledgers";
import { partyBalance } from "./credit";
import { customerTdsPlan, planTds, saveTdsEntry, tdsLedger, type TdsPlan } from "./tds";

const positive = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/).refine(v => dec(v).gt(0));
const quantity = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/).refine(v => dec(v).gt(0));
const percent = z.string().regex(/^\d{1,2}(\.\d{1,2})?$|^100(\.0{1,2})?$/);
const gstRate = z.string().regex(/^\d{1,2}(\.\d{1,2})?$/);
const optional = <T extends z.ZodTypeAny>(schema: T) => z.union([schema, z.literal("")]).optional();
export const billingItem = z.object({
  name: z.string().trim().min(1).max(120), qty: quantity, price: positive,
  hsn: optional(z.string().trim().regex(HSN_RE)), unit: optional(z.enum(UQC_CODES as [string, ...string[]])),
  discount: optional(percent), gstRate: optional(gstRate),
  /** A stock item and godown, for goods kept in stock. */
  stockItem: z.string().optional(), godown: z.string().optional(),
  /** The quotation, order or note line this invoice line bills. */
  sourceLine: z.string().optional(),
});
export const billingInput = z.object({
  party: z.string().min(1), reference: z.string().trim().max(100), date: z.string(), due: z.string(),
  account: z.string().min(1), items: z.array(billingItem).min(1).max(100), payment: z.boolean(),
  taxAccount: z.string(), gst: z.enum(["none","local","interstate"]), rate: gstRate,
  registration: z.string().optional(), place: optional(z.string().regex(/^\d{2}$/)),
  partyGstin: optional(z.string().trim().toUpperCase()), partyAddress: z.string().trim().max(400).optional(),
  /** TDS to deduct on a supplier bill, or TCS to collect on a sales invoice, and a lower rate if the party has a certificate. */
  tdsSection: z.string().optional(), tdsRate: optional(z.string().trim().regex(/^\d{1,2}(\.\d{1,3})?$/)),
  /** TDS a customer deducted from this receipt. */
  customerTds: optional(positive), customerTdsSection: z.string().optional(),
  /** Supplier bills: GST payable by us under reverse charge (the supplier charged none). */
  reverseCharge: z.boolean().optional(),
  /** Sales invoices: save even though it takes the customer past their credit limit. */
  overLimit: z.boolean().optional(),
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

/** Reserves the next number in a document series, skipping any already typed by hand. */
export async function nextDocumentNumber(tx: Tx, workspaceId: string, kind: string, isoDay: string, fyStartMonth: number, prefix: string, taken: (n: string) => Promise<boolean>) {
  const fy = financialYearOf(isoDay, fyStartMonth);
  for (let attempt = 0; attempt < 100; attempt++) {
    const [row] = await tx.$queryRaw<{ n: number }[]>`INSERT INTO document_series("workspaceId",kind,"financialYear","nextNumber") VALUES (${workspaceId},${kind},${fy},2)
      ON CONFLICT ("workspaceId",kind,"financialYear") DO UPDATE SET "nextNumber"=document_series."nextNumber"+1 RETURNING ("nextNumber"-1)::int AS n`;
    const number = formatDocumentNumber(prefix, fy, Number(row.n), fyStartMonth);
    if (!(await taken(number))) return number;
  }
  throw conflict("Couldn't find a free invoice number. Type one instead.");
}

export type SeriesKind = "SALES" | "CREDIT_NOTE" | "DEBIT_NOTE";
const PREFIX_FIELD = { SALES: "salesPrefix", CREDIT_NOTE: "creditPrefix", DEBIT_NOTE: "debitPrefix" } as const;
const DEFAULT_PREFIX = { SALES: "INV", CREDIT_NOTE: "CN", DEBIT_NOTE: "DN" } as const;

/** The prefix a document series uses, from the invoice details in Settings. */
export async function seriesPrefix(db: Tx, workspaceId: string, kind: SeriesKind) {
  const profile = await db.invoiceProfile.findUnique({ where: { workspaceId }, select: { salesPrefix: true, creditPrefix: true, debitPrefix: true } });
  return profile?.[PREFIX_FIELD[kind]] ?? DEFAULT_PREFIX[kind];
}

/** The number the next document in a series would get, for a form's placeholder. */
export async function previewDocumentNumber(workspaceId: string, kind: SeriesKind, isoDay: string, fyStartMonth: number) {
  const fy = financialYearOf(isoDay, fyStartMonth);
  const [series, prefix] = await Promise.all([
    prisma.documentSeries.findUnique({ where: { workspaceId_kind_financialYear: { workspaceId, kind, financialYear: fy } } }),
    seriesPrefix(prisma, workspaceId, kind),
  ]);
  return formatDocumentNumber(prefix, fy, series?.nextNumber ?? 1, fyStartMonth);
}

export async function saveBill(ctx: ServiceCtx, raw: z.input<typeof billingInput>) {
  return prisma.$transaction(tx => saveBillIn(tx, ctx, raw), { timeout: 30000 });
}

/** Options the point-of-sale counter uses: its own number series, and rounding the bill to the rupee. */
export type BillOptions = { series?: { kind: string; prefix: string }; roundOff?: { accountId: string; amount: Decimal }; /** Paid on the spot (the counter), so the customer's credit doesn't change. */ paidNow?: boolean };

/** Saves an invoice, bill, receipt or payment inside a database transaction the caller holds. */
export async function saveBillIn(tx: Tx, ctx: ServiceCtx, raw: z.input<typeof billingInput>, opts: BillOptions = {}) {
  if (!ctx.permissions.has("TRANSACTION_CREATE") || !ctx.permissions.has("TRANSACTION_VIEW")) throw forbidden("Billing requires transaction creation and viewing permissions.");
  const v = billingInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const date = parseISODate(v.date);
  const dueDate = v.payment ? null : parseISODate(v.due);
  if (dueDate && dueDate < date) throw badRequest("Due date must be on or after the issue date.");
  if (v.partyGstin && !validGstin(v.partyGstin)) throw badRequest("The customer or supplier GSTIN isn't valid. Check all 15 characters.");
  if (v.place && !Object.hasOwn(states, v.place)) throw badRequest("Choose the place of supply.");
  {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id=${v.party} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const party = await tx.account.findFirstOrThrow({ where: { id: v.party, workspaceId, isActive: true } });
    const sale = party.partyType === "DEBTOR" || party.subtype === "RECEIVABLE";
    if (!(sale && party.type === "ASSET") && !(!sale && party.type === "LIABILITY" && (party.partyType === "CREDITOR" || party.subtype === "PAYABLE"))) throw badRequest("Select a receivable or payable ledger.");
    const existing = await tx.transaction.findFirst({where:{workspaceId, externalRef:v.requestId,createdById:ctx.actor.id}});
    if (existing) return existing;
    const account = await tx.account.findFirstOrThrow({ where:{ id:v.account, workspaceId,isActive:true } });
    if (account.id === party.id || (v.payment ? !isMoneyAccount(account) : account.type !== (sale ? "INCOME" : "EXPENSE"))) throw badRequest(v.payment ? "Select a bank or cash account." : "Choose the income or expense account for this document.");

    // Who the document is with, as at this date. A GSTIN fixes the state.
    const partyGstin = v.payment ? null : (v.partyGstin || party.gstin || null);
    const ledgerState = party.state && Object.hasOwn(states, party.state) ? party.state : null;
    const partyState = partyGstin ? partyGstin.slice(0, 2) : ledgerState;
    const partyAddress = v.payment ? null : (v.partyAddress?.trim() || party.address || null);
    const registration = v.registration && !v.payment ? await tx.gstRegistration.findFirst({ where: { id: v.registration, workspaceId } }) : null;
    if (v.registration && !v.payment && !registration) throw badRequest("Choose one of your GST registrations.");
    const ourState = registration?.gstin.slice(0, 2) ?? null;
    const place = v.payment ? null : (v.place || (sale ? partyState : ourState) || null);
    if (!v.payment && v.gst !== "none") {
      const expected = gstModeFor(sale ? ourState : partyState, place);
      if (expected && expected !== v.gst) {
        throw badRequest(expected === "local"
          ? `The supply is within ${states[place!]}, so charge CGST + SGST, not IGST.`
          : `The place of supply (${states[place!]}) is in another state, so charge IGST, not CGST + SGST.`);
      }
    }
    if (registration && partyGstin === registration.gstin) throw badRequest("The customer or supplier GSTIN is the same as yours.");
    // Reverse charge: we work out and pay the GST on what we buy; the supplier is owed only the value.
    const rcm = Boolean(v.reverseCharge);
    if (rcm && (v.payment || sale)) throw badRequest("Reverse charge applies to supplier bills only.");
    if (rcm && v.gst === "none") throw badRequest("Under reverse charge you pay the GST yourself: choose CGST + SGST or IGST and the rate.");
    if (rcm && !registration) throw badRequest("Choose your GST registration: reverse charge is paid under it.");

    // Goods kept in stock move in or out of a godown; the unit is always the item's own.
    const stock = v.payment ? v.items.map(() => null) : await resolveStockLines(tx, workspaceId, v.items);
    const items = v.items.map((i, n) => ({ ...i, gstRate: i.gstRate || v.rate, unit: stock[n]?.unit ?? i.unit, unitFactor: stock[n]?.factor ?? "1" }));
    const sources = v.payment ? [] : await claimSourceLines(tx, workspaceId, sale ? "SALES" : "PURCHASE", party.id, items.map((i, n) => ({ sourceLine: i.sourceLine || undefined, qty: i.qty, stockItemId: stock[n]?.stockItemId ?? null, unit: stock[n]?.unit })));
    const totals = invoiceTotals(items.map(i => ({ qty: i.qty, price: i.price, discount: i.discount || "0", gstRate: i.gstRate })), v.payment ? "none" : v.gst);
    const line = (accountId:string, debit:boolean, value:string, description:string) => ({accountId, debit:debit ? value : "0", credit:debit ? "0" : value, description});
    const lines = items.map((i, n) => {
      const value = totals.lines[n].taxable;
      if (!value.gt(0)) throw badRequest("Each item must round to a positive value.");
      const less = i.discount && dec(i.discount).gt(0) ? ", less " + i.discount + "%" : "";
      return line(account.id, v.payment ? sale : !sale, money2(value), i.name + " (" + i.qty + " × " + i.price + less + ")");
    });
    const tax = totals.tax;
    if (tax.gt(0)) {
      const ledger = await tx.account.findFirst({where:{id:v.taxAccount,workspaceId,isActive:true,type:sale ? "LIABILITY" : "ASSET"}});
      if (!ledger || ledger.id === party.id) throw badRequest("Choose a separate input or output tax ledger.");
      // That ledger holds only the GST we owe on reverse-charge purchases; sales GST goes to the output tax ledger.
      if (ledger.code === "GST-RCM") throw badRequest(`${ledger.name} is only for reverse-charge purchases. Choose your GST payable ledger.`);
      lines.push(line(ledger.id,!sale,money2(tax),"GST"));
      if (rcm) {
        const payable = await ensureLedger(tx, ctx, "GST-RCM", { name: "GST Payable on Reverse Charge", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "GST we owe on purchases under reverse charge. Paid in cash with the GSTR-3B; the same tax comes back as input credit." });
        lines.push(line(payable.id, false, money2(tax), "GST on reverse charge"));
      }
    }

    // TDS comes off what we owe a supplier; TCS is added to what a customer owes; a customer's TDS settles part of their invoice.
    let tds: TdsPlan | null = null;
    if (!v.payment && v.tdsSection) {
      tds = await planTds(tx, workspaceId, { kind: sale ? "TCS" : "TDS", sectionId: v.tdsSection, party: { id: party.id, pan: party.pan, gstin: partyGstin ?? party.gstin }, base: sale ? totals.total : totals.taxable, date: v.date, rate: v.tdsRate || undefined });
    } else if (v.payment && v.customerTds) {
      if (!sale) throw badRequest("TDS is deducted on supplier bills, not on payments. Enter it on the bill.");
      tds = await customerTdsPlan(tx, workspaceId, { sectionId: v.customerTdsSection || undefined, party: { pan: party.pan, gstin: party.gstin }, received: totals.total, amount: dec(v.customerTds) });
    }
    let owed = rcm ? totals.taxable : totals.total;
    if (tds?.amount.gt(0)) {
      const label = tds.label ? ` under ${tds.label}` : "";
      if (tds.kind === "TDS_BY_CUSTOMER") {
        lines.push(line((await tdsLedger(tx, ctx, "TDS-RECEIVABLE")).id, true, money2(tds.amount), `TDS deducted by ${party.name}${label}`));
        owed = owed.plus(tds.amount);
      } else if (tds.kind === "TCS") {
        lines.push(line((await tdsLedger(tx, ctx, "TCS-PAYABLE")).id, false, money2(tds.amount), `TCS${label} @ ${tds.rate.toString()}%`));
        owed = owed.plus(tds.amount);
      } else {
        owed = owed.minus(tds.amount);
        if (!owed.gt(0)) throw badRequest("The TDS can't be the whole bill. Check the TDS rate.");
        lines.push(line((await tdsLedger(tx, ctx, "TDS-PAYABLE")).id, false, money2(tds.amount), `TDS${label} @ ${tds.rate.toString()}%`));
      }
    }
    // Rounding to the rupee: the customer pays the rounded total; the difference goes to the round-off ledger.
    const roundOff = opts.roundOff && !v.payment && sale && !opts.roundOff.amount.isZero() ? opts.roundOff : null;
    if (roundOff) {
      if (roundOff.amount.abs().gte(1)) throw badRequest("Round-off must be less than one rupee.");
      const ledger = await tx.account.findFirst({ where: { id: roundOff.accountId, workspaceId, isActive: true } });
      if (!ledger || ledger.id === party.id) throw badRequest("Choose a round-off ledger.");
      owed = owed.plus(roundOff.amount);
      lines.push(line(ledger.id, roundOff.amount.lt(0), money2(roundOff.amount.abs()), "Round off"));
    }
    const amount = money2(owed);

    // Sales invoices are numbered per financial year; a GST invoice number can't repeat in the year.
    const fy = financialYearOf(v.date, ctx.workspace.fyStartMonth);
    const fyStart = new Date(Date.UTC(fy, ctx.workspace.fyStartMonth - 1, 1));
    const fyEnd = new Date(Date.UTC(fy + 1, ctx.workspace.fyStartMonth - 1, 1));
    const salesNumberTaken = async (n: string) => Boolean(await tx.transaction.findFirst({ where: { workspaceId, voucherType: "SALES", invoiceNumber: n, invoiceDate: { gte: fyStart, lt: fyEnd } }, select: { id: true } }));
    let reference = v.reference;
    if (!reference) {
      if (v.payment || !sale) throw badRequest(v.payment ? "Enter the invoice or bill being settled." : "Enter the supplier's bill number.");
      reference = await nextDocumentNumber(tx, workspaceId, opts.series?.kind ?? "SALES", v.date, ctx.workspace.fyStartMonth, opts.series?.prefix ?? (await seriesPrefix(tx, workspaceId, "SALES")), salesNumberTaken);
    } else if (sale && !v.payment && await salesNumberTaken(reference)) {
      throw conflict(`Invoice number ${reference} is already used this financial year.`);
    }
    if (registration && sale && !v.payment && !GST_DOCUMENT_NUMBER_RE.test(reference)) throw badRequest("A GST invoice number can have up to 16 letters, digits, \"/\" or \"-\".");

    // A customer's credit limit: an invoice that takes them past it is saved only when confirmed.
    if (sale && !v.payment && party.creditLimit !== null && !opts.paidNow) {
      const after = (await partyBalance(tx, workspaceId, party.id)).plus(amount);
      if (after.gt(party.creditLimit)) {
        if (!v.overLimit) throw conflict(`This invoice takes ${party.name} to ${money2(after)} owed, past their credit limit of ${money2(party.creditLimit)}. Tick "Go over the credit limit" to save it anyway.`);
        await audit(tx, { workspaceId, actor: ctx.actor, entityType: "ACCOUNT", entityId: party.id, action: "CREDIT_LIMIT_EXCEEDED", after: { invoice: reference, limit: money2(party.creditLimit), owedAfter: money2(after) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
      }
    }
    // Buying from an unregistered supplier under reverse charge needs a self invoice: RCM/26-27/0001.
    const selfInvoiceNumber = rcm && !partyGstin
      ? await nextDocumentNumber(tx, workspaceId, "RCM", v.date, ctx.workspace.fyStartMonth, "RCM", async (n) => Boolean(await tx.transaction.findFirst({ where: { workspaceId, selfInvoiceNumber: n, date: { gte: fyStart, lt: fyEnd } }, select: { id: true } })))
      : null;

    lines.push(line(party.id,v.payment ? !sale : sale,amount,reference));
    if (v.payment) await checkBillBalance(tx,workspaceId,party.id,reference,amount,date);
    else if (await tx.billAllocation.findFirst({where:{workspaceId,accountId:party.id,refNo:reference,type:"NEW_REF"}})) throw conflict("This document reference already exists for this party.");
    const label = v.payment ? sale ? "Receipt" : "Payment" : sale ? "Sales invoice" : "Supplier bill";
    const rates = [...new Set(items.map(i => dec(i.gstRate).toFixed(2)))];
    const hsns = [...new Set(items.map(i => i.hsn).filter(Boolean))];
    const txn = await createTransaction(ctx,{type:"JOURNAL",date:v.date,description:label+" "+reference+" · "+party.name,reference,lines},{
      db:tx,source:"MANUAL",intent:ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx,amount) ? "post" : "submit",
      extra:{ externalRef:v.requestId, partyLedgerId:party.id, invoiceNumber:reference, invoiceDate:date, ...(roundOff || rcm ? { amount } : {}), ...(rcm ? { reverseCharge: true, selfInvoiceNumber } : {}),
        voucherType:v.payment ? sale ? "RECEIPT" : "PAYMENT" : sale ? "SALES" : "PURCHASE",
        ...(v.payment ? {} : { partyName: party.name, partyGstin, partyState, partyAddress, placeOfSupply: place, gstRegistrationId: registration?.id ?? null, hsnCode: hsns.length === 1 ? hsns[0] : null }),
        ...(!v.payment && v.gst !== "none" ? {taxableAmount:money2(totals.taxable),gstRate:rates.length === 1 ? rates[0] : null,cgstAmount:money2(totals.cgst),sgstAmount:money2(totals.sgst),igstAmount:money2(totals.igst)} : {}) },
    });
    if (!v.payment) {
      await tx.invoiceLine.createMany({ data: items.map((i, n) => ({
        workspaceId, transactionId: txn.id, lineNo: n + 1, description: i.name, hsnCode: i.hsn || null, quantity: i.qty, unit: i.unit || "NOS", unitFactor: i.unitFactor, rate: i.price,
        discountPct: i.discount || "0", taxableValue: money2(totals.lines[n].taxable), gstRate: v.gst === "none" ? "0" : i.gstRate,
        cgstAmount: money2(totals.lines[n].cgst), sgstAmount: money2(totals.lines[n].sgst), igstAmount: money2(totals.lines[n].igst), accountId: account.id,
        stockItemId: stock[n]?.stockItemId ?? null, godownId: sources[n]?.godownId ?? stock[n]?.godownId ?? null, sourceLineId: sources[n]?.id ?? null,
      })) });
      // Fill in, never overwrite, the party's ledger details.
      if (ctx.permissions.has("ACCOUNTS_MANAGE")) {
        const fill = { ...(!party.gstin && partyGstin ? { gstin: partyGstin } : {}), ...(!ledgerState && partyState ? { state: partyState } : {}), ...(!party.address && partyAddress ? { address: partyAddress } : {}) };
        if (Object.keys(fill).length) await tx.account.update({ where: { id: party.id }, data: fill });
      }
      // A GST sale to a registered customer goes straight into the GSTR-1 B2B file.
      if (sale && registration && partyGstin && place && v.gst !== "none" && ctx.workspace.defaultCurrency === "INR") {
        const gstYear = financialYearOf(v.date, 4);
        if (await tx.gstB2bInvoice.findFirst({ where: { registrationId: registration.id, financialYear: gstYear, invoiceNumber: reference } })) throw conflict(`Invoice number ${reference} is already used under ${registration.gstin} this financial year.`);
        await tx.gstB2bInvoice.create({ data: { transactionId: txn.id, workspaceId, registrationId: registration.id, recipientGstin: partyGstin, recipientName: party.name.slice(0, 160), placeOfSupply: place, invoiceNumber: reference, financialYear: gstYear } });
        await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GST_INVOICE", entityId: txn.id, transactionId: txn.id, action: "B2B_CLASSIFIED", after: { supplier: registration.gstin, recipient: partyGstin, place, automatic: true } });
      }
    }
    await tx.billAllocation.create({data:{workspaceId,accountId:party.id,transactionId:txn.id,type:v.payment?"AGST_REF":"NEW_REF",refNo:reference,dueDate,amount,pendingAmount:v.payment?"0":amount}});
    if (tds) await saveTdsEntry(tx, { workspaceId, transactionId: txn.id, party, date, plan: tds });
    return txn;
  }
}
