import type { Account, Prisma, Transaction } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { prisma } from "@/lib/db";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { parseISODate } from "@/lib/dates";
import { z } from "zod";
import { createTransaction, needsApproval, type ServiceCtx, type TransactionInput } from "./transactions";
import { isBillLedger, isMoneyAccount } from "./account-roles";
import { states, validGstin } from "./gst-india";
import { isComposition } from "./composition";
import { NO_SHIP_TO, readShipTo, shipToFields } from "./ship-to";
import { isItcUse, ITC_INTO_COST, ITC_USES, type ItcUse } from "./gst-setoff";
import { advanceLedger, advanceLeft, advanceSplit, ADVANCE_GST_TEXT } from "./advances";
import { formatDocumentNumber, financialYearOf, gstModeFor, GST_DOCUMENT_NUMBER_RE, HSN_RE, invoiceTotals, UQC_CODES } from "./invoice-math";
import { audit } from "@/lib/audit";
import { resolveStockLines } from "./stock-lines";
import { claimSourceLines, takenSerials } from "./trade-links";
import { ensureLedger } from "./system-ledgers";
import { partyBalance } from "./credit";
import { customerTdsPlan, planTds, saveTdsEntry, tdsLedger, type TdsPlan } from "./tds";
import { assignBatches } from "./batches";
import { checkSerials, parseSerials } from "./serials";
import { batchFields } from "./batch-input";
import { carryingValue, convertTotals, EXPORT_PLACE, exchangeLedger, foreignBill } from "./forex";
import { billDay, joinRefs, mergeShares, type BillShare } from "./bill-balances";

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
  /** The income or expense ledger this line is booked to, when not the document's. */
  account: z.string().optional(),
  /** Items kept in batches: the batch, and its dates when it is new. */
  ...batchFields,
});
/** What a receipt or payment settles of one invoice or bill. */
export const billShare = z.object({ ref: z.string().trim().min(1).max(100), amount: positive });
export const billingInput = z.object({
  party: z.string().min(1), reference: z.string().trim().max(100), date: z.string(), due: z.string(),
  account: z.string().min(1), items: z.array(billingItem).min(1).max(100), payment: z.boolean(),
  taxAccount: z.string(), gst: z.enum(["none","local","interstate"]), rate: gstRate,
  registration: z.string().optional(), place: optional(z.string().regex(/^\d{2}$/)),
  partyGstin: optional(z.string().trim().toUpperCase()), partyAddress: z.string().trim().max(400).optional(),
  /** Sales invoices: where the goods go, when not to the billing address. */
  ...shipToFields,
  /** TDS to deduct on a supplier bill, or TCS to collect on a sales invoice, and a lower rate if the party has a certificate. */
  tdsSection: z.string().optional(), tdsRate: optional(z.string().trim().regex(/^\d{1,2}(\.\d{1,3})?$/)),
  /** TDS a customer deducted from this receipt. */
  customerTds: optional(positive), customerTdsSection: z.string().optional(),
  /** Supplier bills: GST payable by us under reverse charge (the supplier charged none). */
  reverseCharge: z.boolean().optional(),
  /** Supplier bills: what their GST can be claimed as. Empty: the expense ledger's setting, else eligible. */
  itcUse: z.enum(ITC_USES).optional(),
  /** Supplier bills: paise added or taken off at the foot of the bill, like 0.40 or -0.35. */
  roundOff: optional(z.string().trim().regex(/^-?(0(\.\d{1,2})?|\.\d{1,2})$/)),
  /** Sales invoices: save even though it takes the customer past their credit limit. */
  overLimit: z.boolean().optional(),
  /** Receipts and payments: the bills settled and how much of each. What is left of the amount stays on account. Without it, all of it settles `reference`. */
  bills: z.array(billShare).max(100).optional(),
  /** A foreign currency the document is priced in, and its rate to the base currency. Receipts and payments follow the bill. */
  currency: optional(z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/)),
  exchangeRate: optional(z.string().trim().regex(/^\d{1,9}(\.\d{1,6})?$/)),
  /** Exports: the shipping bill and port code, for GSTR-1. */
  shippingBill: z.string().trim().max(20).optional(), shippingBillDate: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  port: optional(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/)),
  exportCountry: optional(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Enter the country as a 2-letter code, like US.")),
  /** Sales to an SEZ unit or developer, or deemed exports (GSTR-1 tables 6B and 6C). */
  supplyType: optional(z.enum(["SEZ", "DEXP"])),
  /** Exports and SEZ supplies under a LUT or bond: no IGST is charged, the rate is still reported. */
  lut: z.boolean().optional(),
  /** Receipts: an advance from a customer before the invoice; for services, with the GST in it paid now. */
  advance: z.boolean().optional(), advanceGst: z.boolean().optional(), advanceRate: optional(gstRate),
  /** Sales invoices: an advance the customer paid earlier, and how much of it this invoice uses (all it can, if blank). */
  adjustAdvance: z.string().optional(), adjustAmount: optional(positive),
  requestId: z.string().uuid(),
});

export async function checkBillBalance(tx: Tx, workspaceId: string, accountId: string, refNo: string, baseAmount: string, date: Date, foreignAmount?: string | null) {
  await tx.$queryRaw`SELECT id FROM accounts WHERE id=${accountId} AND "workspaceId"=${workspaceId} FOR UPDATE`;
  const where = { workspaceId, accountId, refNo };
  // The invoice or bill itself, or one that makes up the opening balance. Bills sharing a number are settled together.
  const originals = await tx.billAllocation.findMany({ where: { ...where, type: "NEW_REF", OR: [{ transaction: { status: "POSTED" } }, { transactionId: null }] }, include: { transaction: { select: { date: true } } } });
  const starts = (o: (typeof originals)[number]) => o.openingDate ?? billDay({ ...o, transaction: o.transaction && { ...o.transaction, status: "POSTED", reversalEntry: null } });
  const original = originals.find((o) => starts(o) <= date);
  if (!original) throw conflict(`Select a posted invoice or bill dated on or before this payment: ${refNo} isn't one.`);
  // A foreign-currency bill is settled, and checked, in its own currency.
  const foreign = original.currency !== null && original.foreignAmount !== null;
  if (foreign && !foreignAmount) throw conflict(`${refNo} is a ${original.currency} bill. Settle it from Billing (receipt or payment) so the exchange difference is booked.`);
  const amount = foreign ? foreignAmount! : baseAmount;
  const of = (r: { amount: Decimal | { toString(): string }; foreignAmount: Decimal | { toString(): string } | null }) => dec(foreign ? r.foreignAmount ?? 0 : r.amount);
  const owedOn = (day: Date) => originals.filter((o) => starts(o) <= day).reduce((s, o) => s.plus(of(o)), dec(0));
  const paidRows = await tx.billAllocation.findMany({ where: { ...where, type: "AGST_REF", transaction: { status: "POSTED" } } });
  const open = originals.reduce((s, o) => s.plus(of(o)), dec(0)).minus(paidRows.reduce((s, r) => s.plus(of(r)), dec(0)));
  if (open.lt(amount)) throw conflict(`Payment exceeds the open balance of ${refNo} (${foreign ? original.currency + " " : ""}${money2(Decimal.max(open, 0))}).`);
  // A backdated receipt must also fit the historical balance until any later reversal.
  const history = await tx.billAllocation.findMany({ where: { ...where, type: "AGST_REF", transaction: { status: "REVERSED", reversalEntry: { date: { gt: date } } } }, include: { transaction: { include: { reversalEntry: true } } } });
  const live = await tx.billAllocation.findMany({where: {...where, type:"AGST_REF", transaction:{status:"POSTED"}}, include:{transaction:true}});
  for (const day of [date, ...history.map(r => r.transaction!.date), ...live.map(r => r.transaction!.date)].filter(d => d >= date)) {
    const active = [...live.filter(r => r.transaction!.date <= day), ...history.filter(r => r.transaction!.date <= day && r.transaction!.reversalEntry!.date > day)];
    if (active.reduce((s,r) => s.plus(of(r)), dec(amount)).gt(owedOn(day))) throw conflict(`This payment exceeds the balance of ${refNo} on its effective date.`);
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

/** Ledgers a supplier's bill can go to: expenses, and fixed assets it bought. */
export const BILL_LEDGERS = { OR: [{ type: "EXPENSE" as const }, { type: "ASSET" as const, subtype: "FIXED_ASSET" }] };

/** Where paise added or taken off a document go. */
export const roundOffLedger = (tx: Tx, ctx: ServiceCtx) =>
  ensureLedger(tx, ctx, "ROUND-OFF", { name: "Round Off", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Paise added or taken off when bills are rounded to the rupee." });

/** The income or expense ledger each line is booked to: its own, or the document's. */
export async function lineLedgers(tx: Tx, workspaceId: string, account: Account, items: { account?: string }[]): Promise<Account[]> {
  const others = [...new Set(items.map((i) => i.account).filter((id): id is string => Boolean(id) && id !== account.id))];
  const found = others.length ? await tx.account.findMany({ where: { id: { in: others }, workspaceId, isActive: true, ...(account.type === "INCOME" ? { type: "INCOME" as const } : BILL_LEDGERS) } }) : [];
  const byId = new Map([account, ...found].map((a) => [a.id, a]));
  return items.map((i, n) => {
    const own = i.account ? byId.get(i.account) : account;
    if (!own) throw badRequest(`Line ${n + 1}: choose ${account.type === "INCOME" ? "an income" : "an expense or fixed asset"} ledger.`);
    return own;
  });
}

/** Options the point-of-sale counter uses: its own number series, and rounding the bill to the rupee. */
export type BillOptions = { series?: { kind: string; prefix: string }; roundOff?: { accountId: string; amount: Decimal }; /** Paid on the spot (the counter), so the customer's credit doesn't change. */ paidNow?: boolean;
  /** Altering a posted document (see alter.ts): it keeps its voucher, and its new entry is posted by `post`. */
  alter?: { id: string; selfInvoiceNumber: string | null; post: (input: TransactionInput, extra: Prisma.TransactionUncheckedUpdateInput) => Promise<Transaction> } };

/** Saves an invoice, bill, receipt or payment inside a database transaction the caller holds. */
export async function saveBillIn(tx: Tx, ctx: ServiceCtx, raw: z.input<typeof billingInput>, opts: BillOptions = {}) {
  if (!ctx.permissions.has("TRANSACTION_CREATE") || !ctx.permissions.has("TRANSACTION_VIEW")) throw forbidden("Billing requires transaction creation and viewing permissions.");
  const parsed = billingInput.parse(raw);
  // The bills a receipt or payment settles. One bill is the same as naming it in `reference`.
  const shares: BillShare[] | null = parsed.payment && !parsed.advance && parsed.bills ? mergeShares(parsed.bills) : null;
  const v = shares ? { ...parsed, reference: shares.length === 1 ? shares[0].ref : "" } : parsed;
  const workspaceId = ctx.workspace.id;
  const date = parseISODate(v.date);
  const dueDate = v.payment ? null : parseISODate(v.due);
  if (dueDate && dueDate < date) throw badRequest("Due date must be on or after the issue date.");
  if (v.partyGstin && !validGstin(v.partyGstin)) throw badRequest("The customer or supplier GSTIN isn't valid. Check all 15 characters.");
  const exportSale = v.place === EXPORT_PLACE;
  if (v.place && !exportSale && !Object.hasOwn(states, v.place)) throw badRequest("Choose the place of supply.");
  {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id=${v.party} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const party = await tx.account.findFirstOrThrow({ where: { id: v.party, workspaceId, isActive: true } });
    const sale = party.partyType === "DEBTOR" || party.subtype === "RECEIVABLE";
    if (!(sale && party.type === "ASSET") && !(!sale && party.type === "LIABILITY" && (party.partyType === "CREDITOR" || party.subtype === "PAYABLE"))) throw badRequest("Select a receivable or payable ledger.");
    const existing = await tx.transaction.findFirst({where:{workspaceId, externalRef:v.requestId,createdById:ctx.actor.id}});
    if (existing && !opts.alter) return existing;
    const account = await tx.account.findFirstOrThrow({ where:{ id:v.account, workspaceId,isActive:true } });
    if (account.id === party.id || (v.payment ? !isMoneyAccount(account) : !isBillLedger(account, sale))) throw badRequest(v.payment ? "Select a bank or cash account." : "Choose the income or expense account for this document.");

    // Lines can go to ledgers of their own (goods and freight, say); the document's ledger takes the rest.
    const itemLedgers = v.payment ? v.items.map(() => account) : await lineLedgers(tx, workspaceId, account, v.items);
    // Goods sold and delivered somewhere else.
    const ship = sale && !v.payment ? readShipTo(v, party.name, exportSale) : { columns: NO_SHIP_TO };
    if ("problem" in ship) throw badRequest(ship.problem);

    // Foreign currency: a document priced in it, or a receipt or payment of a bill in it (which must use the bill's currency).
    const baseCurrency = ctx.workspace.defaultCurrency;
    const settling = v.payment && v.reference ? await foreignBill(tx, workspaceId, party.id, v.reference) : null;
    const asked = v.currency && v.currency !== baseCurrency ? v.currency : null;
    if (v.payment && asked && !settling) throw badRequest(`${v.reference || "That bill"} is in ${baseCurrency}. Enter the ${sale ? "receipt" : "payment"} in ${baseCurrency}.`);
    if (settling && asked && asked !== settling.currency) throw badRequest(`${v.reference} is a ${settling.currency} bill. Enter the ${sale ? "receipt" : "payment"} in ${settling.currency}.`);
    const fxCurrency = settling?.currency ?? asked;
    const fxRate = fxCurrency ? dec(v.exchangeRate || "0") : null;
    if (fxCurrency && !fxRate!.gt(0)) throw badRequest(`Enter the exchange rate: what one ${fxCurrency} is worth in ${baseCurrency}.`);
    if (fxCurrency && opts.paidNow) throw badRequest(`Counter bills are in ${baseCurrency} only.`);
    if (fxCurrency && (v.tdsSection || v.customerTds)) throw badRequest("TDS and TCS on foreign-currency documents aren't supported yet. Record them with a journal.");
    if (exportSale && (!sale || v.payment)) throw badRequest("Place of supply 96 (outside India) is for export invoices.");
    if (exportSale && v.gst === "local") throw badRequest("Exports are inter-state supplies: charge IGST, or no GST when you export under a LUT or bond.");
    // Supplies to an SEZ are inter-state wherever the SEZ is; deemed exports are taxed as usual.
    const sez = v.supplyType === "SEZ";
    if (v.supplyType && (!sale || v.payment)) throw badRequest("SEZ supplies and deemed exports are sales invoices.");
    if (v.supplyType && exportSale) throw badRequest("An export goes outside India (place 96); a supply to an SEZ or a deemed export has an Indian place of supply. Choose one.");
    if (v.supplyType && fxCurrency) throw badRequest("Bill SEZ supplies and deemed exports in " + baseCurrency + ".");
    if (sez && v.gst !== "interstate") throw badRequest("Supplies to an SEZ are inter-state: charge IGST, or tick \"Under a LUT or bond\" to charge none.");
    if (v.supplyType === "DEXP" && v.gst === "none") throw badRequest("Deemed exports are taxed: choose CGST + SGST or IGST and the rate.");
    if (v.lut && !exportSale && !sez) throw badRequest("Only exports and supplies to an SEZ can go under a LUT or bond.");
    if (v.lut && v.gst !== "interstate") throw badRequest("Under a LUT no IGST is charged, but choose IGST and the rate that would apply: GSTR-1 reports it.");
    const supplyType = sez ? (v.lut ? "SEZWOP" : "SEZWP") : v.supplyType === "DEXP" ? "DEXP" : null;

    // Who the document is with, as at this date. A GSTIN fixes the state.
    // A new document takes the ledger's GSTIN if none is typed; an altered one keeps exactly what the form shows.
    const partyGstin = v.payment ? null : (v.partyGstin || (opts.alter ? null : party.gstin) || null);
    const ledgerState = party.state && Object.hasOwn(states, party.state) ? party.state : null;
    const partyState = partyGstin ? partyGstin.slice(0, 2) : ledgerState;
    const partyAddress = v.payment ? null : (v.partyAddress?.trim() || party.address || null);
    const advance = Boolean(v.advance);
    const advanceGst = advance && Boolean(v.advanceGst);
    const registration = v.registration && (!v.payment || advanceGst) ? await tx.gstRegistration.findFirst({ where: { id: v.registration, workspaceId } }) : null;
    if (v.registration && (!v.payment || advanceGst) && !registration) throw badRequest("Choose one of your GST registrations.");
    if (supplyType && (!registration || !partyGstin)) throw badRequest("Choose your GSTIN and enter the customer's: SEZ units and deemed-export buyers are registered.");
    // A composition dealer charges no GST, sells only within the state, and gets no credit for GST it pays.
    const composition = !v.payment && isComposition(registration);
    if (composition && sale) {
      if (v.gst !== "none") throw badRequest(registration!.gstin + " is under the composition scheme: it can't charge GST. Choose \"No GST\" to issue a bill of supply.");
      if (exportSale || supplyType) throw badRequest("Composition dealers can't export or supply to an SEZ.");
    }
    const ourState = registration?.gstin.slice(0, 2) ?? null;
    const place = v.payment ? (advanceGst ? v.place || partyState || null : null) : (v.place || (sale ? partyState : ourState) || null);
    if (advance && (!v.payment || !sale)) throw badRequest("An advance is a receipt from a customer before the invoice.");
    if (advance && fxCurrency) throw badRequest("Record advances in " + baseCurrency + ".");
    if (advance && v.customerTds) throw badRequest("Enter TDS the customer deducted when you receive against the invoice.");
    if (v.advanceGst && !advance) throw badRequest("GST on an advance is for advances received.");
    if (advanceGst) {
      if (!registration) throw badRequest("Choose your GSTIN: the GST on the advance is paid under it.");
      if (isComposition(registration)) throw badRequest(registration.gstin + " is under the composition scheme: it doesn't pay GST on advances here.");
      if (!place || place === EXPORT_PLACE || !Object.hasOwn(states, place)) throw badRequest("Choose the place of supply of the services the advance is for.");
      if (!dec(v.advanceRate || "0").gt(0)) throw badRequest("Enter the GST rate of the services the advance is for.");
    }
    if (v.adjustAdvance && (v.payment || !sale)) throw badRequest("Advances are adjusted on sales invoices.");
    if (v.adjustAdvance && fxCurrency) throw badRequest("Advances are in " + baseCurrency + ": adjust them on " + baseCurrency + " invoices.");
    if (composition && sale && place && place !== ourState) throw badRequest("Composition dealers can't make inter-state supplies: the place of supply must be " + states[ourState!] + ".");
    if (!v.payment && v.gst !== "none" && !exportSale && !sez) {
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
    // Priced in the document's currency; booked in the base currency, line by line.
    const priced = invoiceTotals(items.map(i => ({ qty: i.qty, price: i.price, discount: i.discount || "0", gstRate: i.gstRate })), v.payment || v.lut ? "none" : v.gst);
    const totals = fxRate ? convertTotals(priced, fxRate) : priced;
    const money = (price: string) => (fxCurrency ? fxCurrency + " " : "") + price;

    // Items kept in batches: the batch each line moves. Lines billed from a delivery or receipt note keep its batch.
    const noteBilled = (n: number) => Boolean(sources[n] && ["DELIVERY_NOTE", "RECEIPT_NOTE"].includes(sources[n]!.document.kind));
    const batchIds = v.payment ? [] : await assignBatches(tx, workspaceId, v.date, items.map((i, n) => stock[n] && !noteBilled(n)
      ? { itemId: stock[n]!.stockItemId, godownId: stock[n]!.godownId, qty: dec(i.qty).times(dec(i.unitFactor)), inward: !sale, input: { batch: i.batch, expiry: i.expiry, mfg: i.mfg } }
      : null), { selling: sale });
    const batchOf = (n: number) => batchIds[n] ?? (noteBilled(n) ? sources[n]!.batchId : null) ?? null;
    // Serial-numbered items: the numbers of the units. Lines billed from a delivery or receipt note keep its numbers.
    const serialSets = v.payment ? [] : await checkSerials(tx, workspaceId, v.date, items.map((i, n) => stock[n] && !noteBilled(n)
      ? { itemId: stock[n]!.stockItemId, godownId: stock[n]!.godownId, qty: dec(i.qty).times(dec(i.unitFactor)), inward: !sale, serials: i.serials ?? "" }
      : null));
    // A line billing part of a note names which of its units it bills; billing all of it takes all its numbers.
    const billedUnits = await takenSerials(tx, sources.filter((s, n) => s && noteBilled(n) && s.serials.length).map((s) => s!.id));
    const noteSerials = items.map((i, n) => {
      if (!noteBilled(n) || !sources[n]!.serials.length) return [];
      const src = sources[n]!;
      const typed = parseSerials(i.serials);
      if (!typed.length) return dec(i.qty).eq(dec(src.quantity)) && !billedUnits.has(src.id) ? src.serials : [];
      const stray = typed.find((s) => !src.serials.includes(s));
      if (stray) throw badRequest(`Line ${n + 1}: serial number ${stray} isn't on ${src.document.number}.`);
      const again = typed.find((s) => billedUnits.get(src.id)?.has(s));
      if (again) throw conflict(`Line ${n + 1}: serial number ${again} from ${src.document.number} is already billed.`);
      if (new Set(typed).size !== typed.length || !dec(typed.length).eq(dec(i.qty))) throw badRequest(`Line ${n + 1}: enter one serial number from ${src.document.number} for each unit billed.`);
      return typed;
    });
    const serialsOf = (n: number) => (noteBilled(n) ? noteSerials[n] : serialSets[n]) ?? [];
    const line = (accountId:string, debit:boolean, value:string, description:string) => ({accountId, debit:debit ? value : "0", credit:debit ? "0" : value, description});
    // A composition dealer's purchase GST is part of the cost, and so is GST that can't be claimed (blocked, exempt-only or personal use).
    // One bill has one claim: ledgers that say different things need the choice made on the bill.
    const claims = [...new Set(itemLedgers.map((l): ItcUse => (isItcUse(l.itcUse) ? l.itcUse : "ELIGIBLE")))];
    if (!sale && !v.payment && v.gst !== "none" && !v.itcUse && claims.length > 1) throw badRequest("The ledgers on this bill claim GST differently. Choose what this bill's GST can be claimed as, or enter it as separate bills.");
    const itcUse: ItcUse = sale || v.payment || v.gst === "none" ? "ELIGIBLE" : (v.itcUse ?? claims[0]);
    const intoCost = !sale && !v.payment && (composition || ITC_INTO_COST.has(itcUse));
    const lines = items.map((i, n) => {
      const l = totals.lines[n];
      if (!l.taxable.gt(0)) throw badRequest("Each item must round to a positive value.");
      const value = intoCost ? l.taxable.plus(l.cgst).plus(l.sgst).plus(l.igst) : l.taxable;
      const less = i.discount && dec(i.discount).gt(0) ? ", less " + i.discount + "%" : "";
      const withTax = intoCost && value.gt(l.taxable) ? ", GST included: " + (composition ? "no input credit under composition" : itcUse === "BLOCKED" ? "blocked credit, s.17(5)" : itcUse === "EXEMPT" ? "used for exempt sales" : "personal use") : "";
      return line(itemLedgers[n].id, v.payment ? sale : !sale, money2(value), i.name + " (" + i.qty + " × " + money(i.price) + less + withTax + ")");
    });
    const tax = totals.tax;
    if (tax.gt(0) && intoCost && rcm) {
      const payable = await ensureLedger(tx, ctx, "GST-RCM", { name: "GST Payable on Reverse Charge", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "GST we owe on purchases under reverse charge. Paid in cash with the GSTR-3B; the same tax comes back as input credit." });
      lines.push(line(payable.id, false, money2(tax), "GST on reverse charge"));
    }
    if (tax.gt(0) && !intoCost) {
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

    // An advance for services: the GST in it is paid now. Dr GST Paid on Advances, Cr the GST payable ledger.
    let advanceTax: ReturnType<typeof advanceSplit> | null = null;
    if (advanceGst) {
      advanceTax = advanceSplit(totals.total, dec(v.advanceRate!), place !== ourState);
      if (advanceTax.tax.gt(0)) {
        const payable = await tx.account.findFirst({ where: { id: v.taxAccount, workspaceId, isActive: true, type: "LIABILITY" } });
        if (!payable || payable.id === party.id || payable.code === "GST-RCM") throw badRequest("Choose your GST payable ledger.");
        const paid = await advanceLedger(tx, ctx);
        lines.push(line(paid.id, true, money2(advanceTax.tax), ADVANCE_GST_TEXT));
        lines.push(line(payable.id, false, money2(advanceTax.tax), ADVANCE_GST_TEXT));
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
    let foreignOwed = fxCurrency ? (rcm ? priced.taxable : priced.total) : null;
    // Settling a foreign bill: the bill comes off at the rate it was booked at; the money came in or went out at today's.
    // The difference is an exchange gain or loss.
    if (settling) {
      const carrying = carryingValue(settling, priced.total);
      const difference = totals.total.minus(carrying);
      if (!difference.isZero()) {
        const fx = await exchangeLedger(tx, ctx);
        // Received more than booked, or paid less: a gain (credit). Otherwise a loss (debit).
        const gain = sale ? difference.gt(0) : difference.lt(0);
        lines.push(line(fx.id, !gain, money2(difference.abs()), `Exchange ${gain ? "gain" : "loss"} on ${v.reference} (${fxCurrency} ${money2(priced.total)} booked at ${baseCurrency} ${money2(carrying)})`));
      }
      owed = carrying;
      foreignOwed = priced.total;
    }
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
    // Rounding: the rounded total is what is owed; the difference goes to the round-off ledger. A supplier's bill has its own, as printed on it.
    const printed = !sale && !v.payment && v.roundOff ? dec(v.roundOff) : dec(0);
    if (!printed.isZero() && fxCurrency) throw badRequest("Round-off is only for bills in your own currency.");
    const wanted = printed.isZero() ? (sale ? opts.roundOff : undefined) : { accountId: (await roundOffLedger(tx, ctx)).id, amount: printed };
    const roundOff = wanted && !v.payment && !wanted.amount.isZero() ? wanted : null;
    if (roundOff) {
      if (roundOff.amount.abs().gte(1)) throw badRequest("Round-off must be less than one rupee.");
      const ledger = await tx.account.findFirst({ where: { id: roundOff.accountId, workspaceId, isActive: true } });
      if (!ledger || ledger.id === party.id) throw badRequest("Choose a round-off ledger.");
      owed = owed.plus(roundOff.amount);
      lines.push(line(ledger.id, sale ? roundOff.amount.lt(0) : roundOff.amount.gt(0), money2(roundOff.amount.abs()), "Round off"));
    }
    const amount = money2(owed);
    // What each bill gets, and what stays on account. A foreign-currency bill takes the whole receipt or payment.
    const settles: BillShare[] = !v.payment || v.advance ? [] : shares && !settling ? shares : [{ ref: v.reference, amount }];
    const onAccount = owed.minus(settles.reduce((s, b) => s.plus(b.amount), dec(0)));
    if (shares && !settling && onAccount.lt(0)) throw badRequest(`The bills add up to ${money2(owed.minus(onAccount))}, more than the ${amount} ${sale ? "received" : "paid"}${tds?.amount.gt(0) ? " with TDS" : ""}. Reduce what is settled, or correct the amount.`);

    // Sales invoices are numbered per financial year; a GST invoice number can't repeat in the year.
    const fy = financialYearOf(v.date, ctx.workspace.fyStartMonth);
    const fyStart = new Date(Date.UTC(fy, ctx.workspace.fyStartMonth - 1, 1));
    const fyEnd = new Date(Date.UTC(fy + 1, ctx.workspace.fyStartMonth - 1, 1));
    const salesNumberTaken = async (n: string) => Boolean(await tx.transaction.findFirst({ where: { workspaceId, voucherType: "SALES", invoiceNumber: n, invoiceDate: { gte: fyStart, lt: fyEnd }, ...(opts.alter ? { id: { not: opts.alter.id } } : {}) }, select: { id: true } }));
    let reference = shares && shares.length > 1 ? joinRefs(shares.map((b) => b.ref)) : v.reference;
    const withoutBill = Boolean(shares && !shares.length);
    // Advances get receipt voucher numbers of their own: ADV/26-27/0001.
    const advanceTaken = async (n: string) => Boolean(await tx.billAllocation.findFirst({ where: { workspaceId, refNo: n, type: { in: ["ADVANCE", "NEW_REF"] }, accountId: party.id }, select: { id: true } }));
    if (advance && !reference) reference = await nextDocumentNumber(tx, workspaceId, "ADVANCE", v.date, ctx.workspace.fyStartMonth, "ADV", advanceTaken);
    else if (advance && await advanceTaken(reference)) throw conflict("A bill or advance numbered " + reference + " already exists for " + party.name + ".");
    if (!reference && !withoutBill) {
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
      ? opts.alter?.selfInvoiceNumber ?? await nextDocumentNumber(tx, workspaceId, "RCM", v.date, ctx.workspace.fyStartMonth, "RCM", async (n) => Boolean(await tx.transaction.findFirst({ where: { workspaceId, selfInvoiceNumber: n, date: { gte: fyStart, lt: fyEnd } }, select: { id: true } })))
      : null;

    // An advance the customer paid earlier settles part of this invoice; the GST paid on it comes back off the GST payable.
    let adjustment: { advanceId: string; amount: Decimal; split: ReturnType<typeof advanceSplit> | null; rate: string; place: string | null } | null = null;
    if (v.adjustAdvance) {
      await tx.$queryRaw`SELECT id FROM transactions WHERE id=${v.adjustAdvance} AND "workspaceId"=${workspaceId} FOR UPDATE`;
      const left = await advanceLeft(tx, workspaceId, v.adjustAdvance);
      if (!left || left.advance.partyLedgerId !== party.id) throw badRequest("Choose an advance this customer paid.");
      if (left.advance.date > date) throw badRequest("The advance must be dated on or before the invoice.");
      if (!left.amount.gt(0)) throw conflict("Advance " + left.refNo + " has already been used up.");
      const want = v.adjustAmount ? dec(v.adjustAmount) : Decimal.min(left.amount, dec(amount));
      if (want.gt(left.amount)) throw conflict("Only " + money2(left.amount) + " of advance " + left.refNo + " is left.");
      if (want.gt(dec(amount))) throw badRequest("The advance used can't be more than the invoice total (" + amount + ").");
      const split = left.advance.gstAdvance ? (want.eq(left.amount) ? left.rest : advanceSplit(want, dec(left.advance.gstRate ?? 0), dec(left.advance.igstAmount ?? 0).gt(0))) : null;
      if (split && split.tax.gt(0)) {
        lines.push(line(left.taxLedgerId!, true, money2(split.tax), ADVANCE_GST_TEXT + " " + left.refNo + ", adjusted"));
        lines.push(line((await advanceLedger(tx, ctx)).id, false, money2(split.tax), ADVANCE_GST_TEXT + " " + left.refNo + ", adjusted"));
      }
      adjustment = { advanceId: left.advance.id, amount: want, split, rate: dec(left.advance.gstRate ?? 0).toFixed(2), place: left.advance.placeOfSupply };
    }
    lines.push(line(party.id,v.payment ? !sale : sale,amount,reference || "On account"));
    if (v.payment && !advance) for (const b of settles) await checkBillBalance(tx,workspaceId,party.id,b.ref,b.amount,date,foreignOwed ? money2(foreignOwed) : null);
    else if (await tx.billAllocation.findFirst({where:{workspaceId,accountId:party.id,refNo:reference,type:"NEW_REF"}})) throw conflict("This document reference already exists for this party.");
    const label = v.payment ? sale ? "Receipt" : "Payment" : sale ? "Sales invoice" : "Supplier bill";
    const rates = [...new Set(items.map(i => dec(i.gstRate).toFixed(2)))];
    const hsns = [...new Set(items.map(i => i.hsn).filter(Boolean))];
    const entry = {type:"JOURNAL" as const,date:v.date,description:label+" "+(reference || "on account")+" · "+party.name,reference:reference || null,lines};
    const extra = { partyLedgerId:party.id, invoiceNumber:reference || null, invoiceDate:date,
        // The voucher is for what the party owes or paid, not the sum of the journal (tax moved on an advance or reverse charge isn't part of it).
        ...(roundOff || rcm || advanceTax || adjustment ? { amount } : {}), ...(rcm ? { reverseCharge: true, selfInvoiceNumber } : {}),
        ...(itcUse !== "ELIGIBLE" ? { itcUse } : {}),
        // Settling a foreign bill: the voucher is for what the bank got or paid, not the value the bill was booked at.
        ...(settling ? { amount: money2(totals.total) } : {}),
        ...(fxCurrency ? { foreignCurrency: fxCurrency, foreignRate: fxRate!.toFixed(6), foreignAmount: money2(foreignOwed!) } : {}),
        ...(exportSale ? { shippingBillNumber: v.shippingBill || null, shippingBillDate: v.shippingBillDate ? parseISODate(v.shippingBillDate) : null, portCode: v.port || null, exportCountry: v.exportCountry || null } : {}),
        ...(supplyType ? { supplyType } : {}),
        ...(ship.columns.shipToAddress ? ship.columns : {}),
        ...(advanceTax ? { gstAdvance: true, gstRegistrationId: registration!.id, placeOfSupply: place, taxableAmount: money2(advanceTax.taxable), gstRate: dec(v.advanceRate!).toFixed(2), cgstAmount: money2(advanceTax.cgst), sgstAmount: money2(advanceTax.sgst), igstAmount: money2(advanceTax.igst) } : {}),
        voucherType:v.payment ? sale ? "RECEIPT" : "PAYMENT" : sale ? "SALES" : "PURCHASE",
        ...(v.payment ? {} : { partyName: party.name, partyGstin, partyState, partyAddress, placeOfSupply: place, gstRegistrationId: registration?.id ?? null, hsnCode: hsns.length === 1 ? hsns[0] : null }),
        ...(!v.payment && v.gst !== "none" ? {taxableAmount:money2(totals.taxable),gstRate:rates.length === 1 ? rates[0] : null,cgstAmount:money2(totals.cgst),sgstAmount:money2(totals.sgst),igstAmount:money2(totals.igst)} : {}) };
    const txn = opts.alter ? await opts.alter.post(entry, extra) : await createTransaction(ctx,entry,{
      db:tx,source:"MANUAL",intent:ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx,amount) ? "post" : "submit",
      extra:{ externalRef:v.requestId, ...extra },
    });
    if (!v.payment) {
      await tx.invoiceLine.createMany({ data: items.map((i, n) => ({
        workspaceId, transactionId: txn.id, lineNo: n + 1, description: i.name, hsnCode: i.hsn || null, quantity: i.qty, unit: i.unit || "NOS", unitFactor: i.unitFactor,
        rate: fxRate ? money2(dec(i.price).times(fxRate)) : i.price, ...(fxRate ? { foreignRate: i.price, foreignValue: money2(priced.lines[n].taxable) } : {}), batchId: batchOf(n), serials: serialsOf(n),
        discountPct: i.discount || "0", taxableValue: money2(totals.lines[n].taxable), gstRate: v.gst === "none" && !(composition && sale) ? "0" : i.gstRate,
        cgstAmount: money2(totals.lines[n].cgst), sgstAmount: money2(totals.lines[n].sgst), igstAmount: money2(totals.lines[n].igst), accountId: itemLedgers[n].id,
        stockItemId: stock[n]?.stockItemId ?? null, godownId: sources[n]?.godownId ?? stock[n]?.godownId ?? null, sourceLineId: sources[n]?.id ?? null,
      })) });
      // Fill in, never overwrite, the party's ledger details.
      if (ctx.permissions.has("ACCOUNTS_MANAGE")) {
        const fill = { ...(!party.gstin && partyGstin ? { gstin: partyGstin } : {}), ...(!ledgerState && partyState ? { state: partyState } : {}), ...(!party.address && partyAddress ? { address: partyAddress } : {}) };
        if (Object.keys(fill).length) await tx.account.update({ where: { id: party.id }, data: fill });
      }
      // A GST sale to a registered customer goes straight into the GSTR-1 B2B file.
      if (sale && registration && !composition && partyGstin && place && v.gst !== "none" && ctx.workspace.defaultCurrency === "INR") {
        const gstYear = financialYearOf(v.date, 4);
        if (await tx.gstB2bInvoice.findFirst({ where: { registrationId: registration.id, financialYear: gstYear, invoiceNumber: reference } })) throw conflict(`Invoice number ${reference} is already used under ${registration.gstin} this financial year.`);
        await tx.gstB2bInvoice.create({ data: { transactionId: txn.id, workspaceId, registrationId: registration.id, recipientGstin: partyGstin, recipientName: party.name.slice(0, 160), placeOfSupply: place, invoiceNumber: reference, financialYear: gstYear } });
        await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GST_INVOICE", entityId: txn.id, transactionId: txn.id, action: "B2B_CLASSIFIED", after: { supplier: registration.gstin, recipient: partyGstin, place, automatic: true } });
      }
    }
    if (adjustment) {
      const sp = adjustment.split;
      await tx.advanceAdjustment.create({ data: { workspaceId, invoiceId: txn.id, advanceId: adjustment.advanceId, amount: money2(adjustment.amount), taxable: money2(sp ? sp.taxable : adjustment.amount),
        cgst: money2(sp?.cgst ?? 0), sgst: money2(sp?.sgst ?? 0), igst: money2(sp?.igst ?? 0), rate: sp ? adjustment.rate : "0", place: adjustment.place } });
      // The invoice is settled by that much, as if a receipt had come in on its date.
      await tx.billAllocation.create({ data: { workspaceId, accountId: party.id, transactionId: txn.id, type: "AGST_REF", refNo: reference, amount: money2(adjustment.amount), pendingAmount: "0" } });
    }
    const inForeign = fxCurrency ? { currency: fxCurrency, foreignAmount: money2(foreignOwed!) } : {};
    if (v.payment && !advance) {
      for (const b of settles) await tx.billAllocation.create({ data: { workspaceId, accountId: party.id, transactionId: txn.id, type: "AGST_REF", refNo: b.ref, amount: b.amount, pendingAmount: "0", ...inForeign } });
      if (onAccount.gt(0)) await tx.billAllocation.create({ data: { workspaceId, accountId: party.id, transactionId: txn.id, type: "ON_ACCOUNT", refNo: "On account", amount: money2(onAccount), pendingAmount: money2(onAccount) } });
    } else await tx.billAllocation.create({data:{workspaceId,accountId:party.id,transactionId:txn.id,type:advance?"ADVANCE":"NEW_REF",refNo:reference,dueDate,amount,pendingAmount:amount, ...inForeign}});
    if (tds) await saveTdsEntry(tx, { workspaceId, transactionId: txn.id, party, date, plan: tds });
    return txn;
  }
}
