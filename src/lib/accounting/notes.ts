/**
 * Credit notes (against a sales invoice) and debit notes (against a supplier's
 * bill). A note reverses part of the original: its items, its GST and what the
 * party owes. It can never take more off than the original still has left.
 */
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { parseISODate } from "@/lib/dates";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { BILL_LEDGERS, billingItem, checkBillBalance, lineLedgers, nextDocumentNumber, seriesPrefix } from "./billing";
import { resolveStockLines } from "./stock-lines";
import { assignBatches } from "./batches";
import { checkSerials } from "./serials";
import { convertTotals } from "./forex";
import { ensureLedger } from "./system-ledgers";
import { isComposition } from "./composition";
import { ITC_INTO_COST } from "./gst-setoff";
import { canViewTransaction, createTransaction, needsApproval, type ServiceCtx } from "./transactions";
import { documentLines, gstModeOf, ratesOf } from "./invoice-document";
import { financialYearOf, GST_DOCUMENT_NUMBER_RE, invoiceTotals, NOTE_LABEL, NOTE_REASON_CODES, noteKindFor, type NoteReason } from "./invoice-math";

/** Notes that still count against the original: everything except rejected and reversed ones. */
const LIVE = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] as const;

/** The invoice or bill a note would adjust, with what is left to adjust. Null if it can't take a note. */
export async function loadNoteSource(db: Tx, ctx: WorkspaceContext, id: string) {
  const workspaceId = ctx.workspace.id;
  const t = await db.transaction.findFirst({
    where: { id, workspaceId },
    include: {
      invoiceLines: { orderBy: { lineNo: "asc" } },
      journalEntry: { include: { lines: { orderBy: { lineNo: "asc" } } } },
      gstB2bInvoice: true,
      partyLedger: true,
    },
  });
  const kind = noteKindFor(t?.voucherType);
  if (!t || !kind || !t.partyLedger || !canViewTransaction(ctx, t)) return null;
  const lines = await documentLines(db, workspaceId, t);

  // The GST ledger the original used: the journal line that is neither the party nor an item ledger.
  const itemLedgers = new Set(lines.map((l) => l.accountId));
  const journal = t.journalEntry?.lines ?? ((t.draftLines as { accountId: string; description?: string | null }[] | null) ?? []);
  const others = journal.filter((l) => l.accountId !== t.partyLedgerId && !itemLedgers.has(l.accountId));
  const taxLedgerId = (others.find((l) => l.description === "GST") ?? others[0])?.accountId ?? null;

  const prior = await db.transaction.findMany({
    where: { workspaceId, originalTransactionId: t.id, status: { in: [...LIVE] } },
    select: { id: true, amount: true, foreignAmount: true, invoiceNumber: true, status: true, invoiceLines: { select: { gstRate: true, taxableValue: true } } },
    orderBy: { number: "asc" },
  });
  const notedByRate = new Map<string, Decimal>();
  for (const n of prior) for (const l of n.invoiceLines) notedByRate.set(dec(l.gstRate).toFixed(2), dec(notedByRate.get(dec(l.gstRate).toFixed(2))).plus(l.taxableValue));
  const noted = prior.reduce((s, n) => s.plus(n.amount), dec(0));
  const original = ratesOf(lines);
  const left = [...original.entries()].map(([key, r]) => ({ rate: r.rate, key, taxable: r.taxable.minus(dec(notedByRate.get(key))) }));

  return {
    original: t,
    kind,
    mode: gstModeOf(t),
    /** Lines keep their GST rates: taxed documents, and untaxed ones that still report a rate (under a LUT, bills of supply). */
    keepsRates: gstModeOf(t) !== "none" || lines.some((l) => dec(l.gstRate).gt(0)),
    lines,
    taxLedgerId,
    number: t.invoiceNumber ?? t.reference ?? String(t.number),
    date: t.invoiceDate ?? t.date,
    prior,
    remaining: dec(t.amount).minus(noted),
    /** A foreign-currency document: its currency, rate, and what is left in that currency. */
    foreign: t.foreignCurrency && t.foreignRate && t.foreignAmount
      ? { currency: t.foreignCurrency, rate: dec(t.foreignRate).toString(), total: money2(t.foreignAmount), remaining: money2(dec(t.foreignAmount).minus(prior.reduce((s, n) => s.plus(dec(n.foreignAmount)), dec(0)))) }
      : null,
    /** Taxable value still open per GST rate. */
    left,
  };
}
export type NoteSource = NonNullable<Awaited<ReturnType<typeof loadNoteSource>>>;

export const noteInput = z.object({
  against: z.string().min(1),
  reference: z.string().trim().max(16),
  date: z.string(),
  reason: z.enum(NOTE_REASON_CODES as [NoteReason, ...NoteReason[]]),
  account: z.string().min(1),
  taxAccount: z.string(),
  narration: z.string().trim().max(400).optional(),
  items: z.array(billingItem.extend({ gstRate: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/) })).min(1).max(100),
  requestId: z.string().uuid(),
});

const pct = (key: string) => `${Number(key)}%`;

export async function saveNote(ctx: ServiceCtx, raw: z.input<typeof noteInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE") || !ctx.permissions.has("TRANSACTION_VIEW")) throw forbidden("Notes need permission to create and view transactions.");
  const v = noteInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const date = parseISODate(v.date);
  return prisma.$transaction(async (tx) => {
    // One note at a time per original, so two can't both take the last of its balance.
    await tx.$queryRaw`SELECT id FROM transactions WHERE id=${v.against} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const existing = await tx.transaction.findFirst({ where: { workspaceId, externalRef: v.requestId, createdById: ctx.actor.id } });
    if (existing) return existing;

    const src = await loadNoteSource(tx, ctx, v.against);
    if (!src || src.original.status !== "POSTED") throw badRequest("Choose a posted sales invoice or supplier bill.");
    const { original: o, kind, mode } = src;
    const sale = kind === "CREDIT_NOTE";
    const label = NOTE_LABEL[kind];
    const doc = sale ? "invoice" : "bill";
    const party = o.partyLedger!;
    await tx.$queryRaw`SELECT id FROM accounts WHERE id=${party.id} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    if (!party.isActive) throw badRequest(`The ${sale ? "customer" : "supplier"} ledger is inactive.`);
    if (date < src.date) throw badRequest(`A ${label.toLowerCase()} can't be dated before the ${doc} it adjusts.`);

    // Items: only the GST rates the original charged.
    const flat = !src.keepsRates;
    const allowed = new Set(src.lines.map((l) => dec(flat ? 0 : l.gstRate).toFixed(2)));
    // Returned goods go back into (or out of) stock; other reasons only change money.
    const stock = await resolveStockLines(tx, workspaceId, v.items);
    const items = v.items.map((i, n) => ({ ...i, gstRate: flat ? "0" : i.gstRate, discount: i.discount || "0", unit: stock[n]?.unit ?? i.unit, unitFactor: stock[n]?.factor ?? "1" }));
    // A debit note on a reverse-charge bill takes back that GST too: the supplier only ever had the value.
    const rcm = !sale && o.reverseCharge;
    items.forEach((i, n) => {
      if (!allowed.has(dec(i.gstRate).toFixed(2))) throw badRequest(`Line ${n + 1}: use a GST rate from the ${doc} (${[...allowed].sort((a, b) => Number(a) - Number(b)).map(pct).join(", ")}).`);
    });
    const account = await tx.account.findFirst({ where: { id: v.account, workspaceId, isActive: true, ...(sale ? { type: "INCOME" as const } : BILL_LEDGERS) } });
    if (!account || account.id === party.id) throw badRequest(`Choose the ${sale ? "income" : "expense or fixed asset"} account this note reduces.`);
    const itemLedgers = await lineLedgers(tx, workspaceId, account, items);
    // A note on a foreign-currency document is priced in that currency and booked at the document's rate.
    const fxCurrency = o.foreignCurrency && o.foreignRate ? o.foreignCurrency : null;
    const fxRate = fxCurrency ? dec(o.foreignRate!) : null;
    const priced = invoiceTotals(items.map((i) => ({ qty: i.qty, price: i.price, discount: i.discount, gstRate: i.gstRate })), mode);
    const totals = fxRate ? convertTotals(priced, fxRate) : priced;
    totals.lines.forEach((l, n) => {
      if (!l.taxable.gt(0)) throw badRequest(`Line ${n + 1} must round to a positive value.`);
    });

    // Never more than the original has left, in total or at any one rate.
    const amount = rcm ? totals.taxable : totals.total;
    if (amount.gt(src.remaining)) {
      throw conflict(src.remaining.gt(0) ? `This is more than the ${doc} has left to adjust (${money2(src.remaining)}).` : `This ${doc} has already been fully adjusted by earlier notes.`);
    }
    const mine = ratesOf(items.map((i, n) => ({ gstRate: i.gstRate, taxable: money2(totals.lines[n].taxable), cgst: "0", sgst: "0", igst: "0" })));
    for (const [key, r] of mine) {
      const open = src.left.find((x) => x.key === key)?.taxable ?? dec(0);
      if (r.taxable.gt(open)) throw conflict(`At ${pct(key)} GST, only ${money2(Decimal.max(open, 0))} of taxable value is left to adjust on this ${doc}.`);
    }

    const tax = totals.tax;
    // A bill whose GST went into its cost (blocked, exempt-only or personal use, or bought under composition) takes that GST back from the expense, not from input credit.
    const originalRegistration = !sale && o.gstRegistrationId ? await tx.gstRegistration.findFirst({ where: { id: o.gstRegistrationId, workspaceId } }) : null;
    const intoCost = !sale && tax.gt(0) && (ITC_INTO_COST.has(o.itcUse) || isComposition(originalRegistration));
    let taxLedger = null;
    if (tax.gt(0) && !intoCost) {
      taxLedger = await tx.account.findFirst({ where: { id: v.taxAccount, workspaceId, isActive: true, type: sale ? "LIABILITY" : "ASSET" } });
      if (!taxLedger || taxLedger.id === party.id) throw badRequest(`Choose the ${sale ? "GST payable" : "GST credit"} ledger.`);
    }

    // Numbered per financial year, like invoices: CN/26-27/0001.
    const fy = financialYearOf(v.date, ctx.workspace.fyStartMonth);
    const fyStart = new Date(Date.UTC(fy, ctx.workspace.fyStartMonth - 1, 1));
    const fyEnd = new Date(Date.UTC(fy + 1, ctx.workspace.fyStartMonth - 1, 1));
    const taken = async (n: string) => Boolean(await tx.transaction.findFirst({ where: { workspaceId, voucherType: kind, invoiceNumber: n, invoiceDate: { gte: fyStart, lt: fyEnd } }, select: { id: true } }));
    let reference = v.reference;
    if (!reference) reference = await nextDocumentNumber(tx, workspaceId, kind, v.date, ctx.workspace.fyStartMonth, await seriesPrefix(tx, workspaceId, kind), taken);
    else if (await taken(reference)) throw conflict(`${label} number ${reference} is already used this financial year.`);
    if (!GST_DOCUMENT_NUMBER_RE.test(reference)) throw badRequest(`A ${label.toLowerCase()} number can have up to 16 letters, digits, "/" or "-".`);

    // Credit note: income and GST down, customer owes less. Debit note: the mirror for a bill.
    const line = (accountId: string, debit: boolean, value: string, description: string) => ({ accountId, debit: debit ? value : "0", credit: debit ? "0" : value, description });
    const lines = items.map((i, n) => {
      const less = dec(i.discount).gt(0) ? ", less " + i.discount + "%" : "";
      const l = totals.lines[n];
      const value = intoCost ? l.taxable.plus(l.cgst).plus(l.sgst).plus(l.igst) : l.taxable;
      return line(itemLedgers[n].id, sale, money2(value), i.name + " (" + i.qty + " × " + (fxCurrency ? fxCurrency + " " : "") + i.price + less + (intoCost ? ", GST included: it was part of the cost" : "") + ")");
    });
    if (taxLedger) lines.push(line(taxLedger.id, sale, money2(tax), "GST"));
    if ((taxLedger || intoCost) && rcm) {
      const payable = await ensureLedger(tx, ctx, "GST-RCM", { name: "GST Payable on Reverse Charge", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "GST we owe on purchases under reverse charge. Paid in cash with the GSTR-3B; the same tax comes back as input credit." });
      lines.push(line(payable.id, true, money2(tax), "GST on reverse charge"));
    }
    lines.push(line(party.id, !sale, money2(amount), reference));

    // Returned goods of items kept in batches go back into (or out of) a batch.
    const batchIds = v.reason === "RETURN"
      ? await assignBatches(tx, workspaceId, v.date, items.map((i, n) => stock[n] ? { itemId: stock[n]!.stockItemId, godownId: stock[n]!.godownId, qty: dec(i.qty).times(dec(i.unitFactor)), inward: sale, input: { batch: i.batch, expiry: i.expiry, mfg: i.mfg } } : null), { selling: false })
      : items.map(() => null);
    const serialSets = v.reason === "RETURN"
      ? await checkSerials(tx, workspaceId, v.date, items.map((i, n) => stock[n] ? { itemId: stock[n]!.stockItemId, godownId: stock[n]!.godownId, qty: dec(i.qty).times(dec(i.unitFactor)), inward: sale, serials: i.serials ?? "" } : null))
      : items.map(() => []);

    const b2b = o.gstB2bInvoice;
    const rates = [...mine.keys()];
    const hsns = [...new Set(items.map((i) => i.hsn).filter(Boolean))];
    const txn = await createTransaction(
      ctx,
      { type: "JOURNAL", date: v.date, description: `${label} ${reference} · ${party.name} · against ${src.number}`, reference, lines, notes: v.narration || null },
      {
        db: tx,
        source: "MANUAL",
        intent: ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, money2(amount)) ? "post" : "submit",
        extra: {
          externalRef: v.requestId, partyLedgerId: party.id, invoiceNumber: reference, invoiceDate: date, voucherType: kind,
          originalTransactionId: o.id, noteReason: v.reason, ...(rcm ? { reverseCharge: true, amount: money2(amount) } : {}),
          ...(!sale && o.itcUse !== "ELIGIBLE" ? { itcUse: o.itcUse } : {}),
          ...(fxCurrency ? { foreignCurrency: fxCurrency, foreignRate: fxRate!.toFixed(6), foreignAmount: money2(rcm ? priced.taxable : priced.total) } : {}),
          partyName: o.partyName ?? b2b?.recipientName ?? party.name, partyGstin: o.partyGstin ?? b2b?.recipientGstin ?? null,
          partyState: o.partyState, partyAddress: o.partyAddress, placeOfSupply: o.placeOfSupply ?? b2b?.placeOfSupply ?? null,
          gstRegistrationId: o.gstRegistrationId ?? b2b?.registrationId ?? null, hsnCode: hsns.length === 1 ? hsns[0] : null,
          ...(o.supplyType ? { supplyType: o.supplyType } : {}),
          ...(!flat ? { taxableAmount: money2(totals.taxable), gstRate: rates.length === 1 ? rates[0] : null, cgstAmount: money2(totals.cgst), sgstAmount: money2(totals.sgst), igstAmount: money2(totals.igst) } : {}),
        },
      },
    );
    await tx.invoiceLine.createMany({
      data: items.map((i, n) => ({
        workspaceId, transactionId: txn.id, lineNo: n + 1, description: i.name, hsnCode: i.hsn || null, quantity: i.qty, unit: i.unit || "NOS", unitFactor: i.unitFactor,
        rate: fxRate ? money2(dec(i.price).times(fxRate)) : i.price, ...(fxRate ? { foreignRate: i.price, foreignValue: money2(priced.lines[n].taxable) } : {}), batchId: batchIds[n], serials: serialSets[n] ?? [],
        discountPct: i.discount, taxableValue: money2(totals.lines[n].taxable), gstRate: i.gstRate,
        cgstAmount: money2(totals.lines[n].cgst), sgstAmount: money2(totals.lines[n].sgst), igstAmount: money2(totals.lines[n].igst), accountId: itemLedgers[n].id,
        stockItemId: stock[n]?.stockItemId ?? null, godownId: stock[n]?.godownId ?? null,
      })),
    });

    // Settle what is still open on the original; anything beyond that is a balance in the party's favour.
    const newRef = await tx.billAllocation.findFirst({ where: { workspaceId, transactionId: o.id, type: "NEW_REF" } });
    let settle = dec(0);
    if (newRef && newRef.accountId === party.id) {
      const used = await tx.billAllocation.aggregate({ where: { workspaceId, accountId: party.id, refNo: newRef.refNo, type: "AGST_REF", transaction: { status: { in: [...LIVE] } } }, _sum: { amount: true, foreignAmount: true } });
      settle = Decimal.min(amount, Decimal.max(dec(newRef.amount).minus(dec(used._sum.amount)), 0));
      // A foreign-currency bill: the same share of it in its own currency (all of what is left when it settles it in full).
      const baseLeft = dec(newRef.amount).minus(dec(used._sum.amount));
      const foreignShare = (base: Decimal) => newRef.foreignAmount === null ? null
        : base.gte(baseLeft) ? dec(newRef.foreignAmount).minus(dec(used._sum.foreignAmount))
        : dec(money2(base.times(dec(newRef.foreignAmount)).div(dec(newRef.amount))));
      if (settle.gt(0)) {
        try {
          const share = foreignShare(settle);
          await checkBillBalance(tx, workspaceId, party.id, newRef.refNo, money2(settle), date, share ? money2(share) : null);
        } catch {
          settle = dec(0); // e.g. a backdated note against a balance that was settled later on
        }
      }
      if (settle.gt(0)) {
        const share = foreignShare(settle);
        await tx.billAllocation.create({ data: { workspaceId, accountId: party.id, transactionId: txn.id, type: "AGST_REF", refNo: newRef.refNo, amount: money2(settle), pendingAmount: "0", ...(share ? { currency: newRef.currency, foreignAmount: money2(share) } : {}) } });
      }
    }
    const rest = amount.minus(settle);
    if (rest.gt(0)) {
      await tx.billAllocation.create({ data: { workspaceId, accountId: party.id, transactionId: txn.id, type: "ON_ACCOUNT", refNo: reference, amount: money2(rest), pendingAmount: money2(rest) } });
    }
    return txn;
  }, { timeout: 30000 });
}
