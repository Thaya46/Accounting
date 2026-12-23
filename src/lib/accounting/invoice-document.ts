/**
 * Everything a printed sales invoice, credit note or debit note shows, gathered
 * in one place. Invoices and bills saved before item lines existed are rebuilt
 * from their journal lines, with any rounding put on the last line so the totals
 * match what was posted.
 */
import type { InvoiceLine, Prisma, Transaction } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { dec, money2 } from "@/lib/money";
import { isoDate } from "@/lib/dates";
import { EXPORT_PLACE, states } from "./gst-india";
import { COMPOSITION_DECLARATION, isComposition } from "./composition";
import { amountInWords, lineAmounts, NOTE_REASONS, type GstMode, type NoteReason } from "./invoice-math";
import { canViewTransaction } from "./transactions";
import { TRADE, isTradeKind } from "./trade-kinds";
import { shipToOf } from "./ship-to";

/** The quotations, orders and notes an invoice or bill was made from. */
export async function sourceDocumentsOf(db: Tx, lines: { sourceLineId: string | null }[]) {
  const ids = lines.map((l) => l.sourceLineId).filter((x): x is string => Boolean(x));
  if (!ids.length) return [];
  const docs = await db.tradeDocument.findMany({ where: { lines: { some: { id: { in: ids } } } }, select: { id: true, kind: true, number: true, date: true, reference: true }, orderBy: { date: "asc" } });
  return docs.filter((d) => isTradeKind(d.kind)).map((d) => ({ ...d, label: TRADE[d.kind as keyof typeof TRADE].label }));
}

export type InvoiceDocLine = {
  lineNo: number; description: string; hsn: string | null; qty: string; unit: string; rate: string; discountPct: string;
  taxable: string; gstRate: string; cgst: string; sgst: string; igst: string; total: string;
  /** The income or expense ledger the line was posted to. */
  accountId: string | null;
  /** The stock item and godown, for goods kept in stock. */
  stockItemId?: string | null;
  godownId?: string | null;
  /** Foreign-currency documents: the price and value in that currency. */
  foreignRate?: string | null;
  foreignValue?: string | null;
  /** Items kept in batches. */
  batch?: { number: string; expiry: string | null; mfg: string | null } | null;
  /** Serial-numbered items: the units' numbers. */
  serials?: string[];
};

type Amount = Prisma.Decimal | null;
type JournalSource = { accountId: string; debit: { toString(): string }; credit: { toString(): string }; description: string | null };
/** What `documentLines` needs from a transaction. */
export type LineSource = {
  voucherType: string | null; hsnCode: string | null; gstRate: Amount; cgstAmount: Amount; sgstAmount: Amount; igstAmount: Amount;
  draftLines: Prisma.JsonValue; invoiceLines: InvoiceLine[]; journalEntry: { lines: JournalSource[] } | null;
};

const ITEM_TEXT = /^(.*) \(([\d.]+) × ([\d.]+)(?:, less ([\d.]+)%)?\)$/;

export const gstModeOf = (t: { igstAmount: Amount; cgstAmount: Amount; sgstAmount: Amount }): GstMode =>
  dec(t.igstAmount).gt(0) ? "interstate" : dec(t.cgstAmount).plus(dec(t.sgstAmount)).gt(0) ? "local" : "none";

/** The item lines of an invoice, bill or note: stored ones, or rebuilt from the journal for older documents. */
export async function documentLines(db: Tx, workspaceId: string, t: LineSource): Promise<InvoiceDocLine[]> {
  if (t.invoiceLines.length) {
    return t.invoiceLines.map((l) => ({
      lineNo: l.lineNo, description: l.description, hsn: l.hsnCode, qty: l.quantity.toString(), unit: l.unit, rate: money2(l.rate),
      discountPct: l.discountPct.toString(), taxable: money2(l.taxableValue), gstRate: l.gstRate.toString(),
      cgst: money2(l.cgstAmount), sgst: money2(l.sgstAmount), igst: money2(l.igstAmount),
      total: money2(dec(l.taxableValue).plus(l.cgstAmount).plus(l.sgstAmount).plus(l.igstAmount)), accountId: l.accountId,
      stockItemId: l.stockItemId, godownId: l.godownId,
    }));
  }
  // Older documents: sales credit an income ledger, bills debit an expense ledger, one journal line per item.
  const sale = t.voucherType !== "PURCHASE";
  const mode = gstModeOf(t);
  const source: JournalSource[] = t.journalEntry?.lines ?? ((t.draftLines as JournalSource[] | null) ?? []);
  const ledgerIds = new Set(
    (await db.account.findMany({ where: { workspaceId, ...(sale ? { type: "INCOME" as const } : { OR: [{ type: "EXPENSE" as const }, { type: "ASSET" as const, subtype: "FIXED_ASSET" }] }), id: { in: source.map((l) => l.accountId) } }, select: { id: true } })).map((a) => a.id),
  );
  const rate = t.gstRate?.toString() ?? "0";
  const lines: InvoiceDocLine[] = source
    .filter((l) => ledgerIds.has(l.accountId) && dec(String((sale ? l.credit : l.debit) ?? 0)).gt(0))
    .map((l, i) => {
      const value = dec(String(sale ? l.credit : l.debit));
      const m = ITEM_TEXT.exec(l.description ?? "");
      const [description, qty, price, discount] = m ? [m[1], m[2], m[3], m[4] ?? "0"] : [l.description || "Item", "1", money2(value), "0"];
      const a = lineAmounts({ qty, price, discount, gstRate: rate }, mode);
      const scale = (v: ReturnType<typeof dec>) => (a.taxable.gt(0) ? dec(money2(v.times(value).div(a.taxable))) : dec(0));
      return { lineNo: i + 1, description, hsn: t.hsnCode, qty, unit: "NOS", rate: money2(price), discountPct: discount, taxable: money2(value), gstRate: mode === "none" ? "0" : rate,
        cgst: money2(scale(a.cgst)), sgst: money2(scale(a.sgst)), igst: money2(scale(a.igst)), total: "0", accountId: l.accountId };
    });
  // Put any rounding difference on the last line so the lines add up to what was posted.
  const last = lines.at(-1);
  if (last) {
    for (const k of ["cgst", "sgst", "igst"] as const) {
      const posted = dec(t[`${k}Amount`] ?? 0);
      const sum = lines.reduce((s, l) => s.plus(l[k]), dec(0));
      last[k] = money2(dec(last[k]).plus(posted.minus(sum)));
    }
  }
  for (const l of lines) l.total = money2(dec(l.taxable).plus(l.cgst).plus(l.sgst).plus(l.igst));
  return lines;
}

type RateTotals = { rate: string; taxable: ReturnType<typeof dec>; cgst: ReturnType<typeof dec>; sgst: ReturnType<typeof dec>; igst: ReturnType<typeof dec> };

/** Taxable value and tax per GST rate, keyed by the rate to two decimals. */
export function ratesOf(lines: Pick<InvoiceDocLine, "gstRate" | "taxable" | "cgst" | "sgst" | "igst">[]) {
  const byRate = new Map<string, RateTotals>();
  for (const l of lines) {
    const key = dec(l.gstRate).toFixed(2);
    const r = byRate.get(key) ?? { rate: dec(l.gstRate).toString(), taxable: dec(0), cgst: dec(0), sgst: dec(0), igst: dec(0) };
    byRate.set(key, { ...r, taxable: r.taxable.plus(l.taxable), cgst: r.cgst.plus(l.cgst), sgst: r.sgst.plus(l.sgst), igst: r.igst.plus(l.igst) });
  }
  return byRate;
}

const PRINTABLE = ["SALES", "CREDIT_NOTE", "DEBIT_NOTE"] as const;
export type PrintableKind = (typeof PRINTABLE)[number];

export function loadInvoiceDocument(ctx: WorkspaceContext, id: string) {
  return buildInvoiceDocument(ctx.workspace, id, (t) => canViewTransaction(ctx, t));
}

/** For a share link: posted documents only, with no signed-in person. */
export async function loadSharedInvoice(workspaceId: string, id: string) {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, companyName: true, companyEmail: true } });
  return ws ? buildInvoiceDocument(ws, id, (t) => t.status === "POSTED") : null;
}

async function buildInvoiceDocument(ws: { id: string; companyName: string; companyEmail: string | null }, id: string, allowed: (t: Transaction) => boolean) {
  const workspaceId = ws.id;
  const t = await prisma.transaction.findFirst({
    where: { id, workspaceId },
    include: {
      invoiceLines: { orderBy: { lineNo: "asc" }, include: { batch: { select: { number: true, expiryDate: true, mfgDate: true } } } },
      gstRegistration: true,
      partyLedger: { select: { name: true, gstin: true, state: true, address: true } },
      journalEntry: { include: { lines: { orderBy: { lineNo: "asc" } } } },
      billAllocations: { where: { type: "NEW_REF" }, select: { dueDate: true } },
      originalTransaction: { select: { id: true, invoiceNumber: true, reference: true, number: true, invoiceDate: true, date: true, exportCountry: true } },
      eDocument: { select: { irn: true, ackNo: true, ackDate: true, signedQr: true, irnCancelled: true, ewbNo: true, ewbDate: true } },
    },
  });
  if (!t || !allowed(t) || !PRINTABLE.includes(t.voucherType as PrintableKind)) return null;
  const kind = t.voucherType as PrintableKind;
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId } });

  const mode = gstModeOf(t);
  const stored = new Map(t.invoiceLines.map((l) => [l.lineNo, l]));
  const lines: InvoiceDocLine[] = (await documentLines(prisma, workspaceId, t)).map((l) => {
    const s = stored.get(l.lineNo);
    return {
      ...l,
      foreignRate: s?.foreignRate ? s.foreignRate.toString() : null,
      foreignValue: s?.foreignValue ? money2(s.foreignValue) : null,
      batch: s?.batch ? { number: s.batch.number, expiry: s.batch.expiryDate ? isoDate(s.batch.expiryDate) : null, mfg: s.batch.mfgDate ? isoDate(s.batch.mfgDate) : null } : null,
      serials: s?.serials ?? [],
    };
  });
  const sources = await sourceDocumentsOf(prisma, t.invoiceLines);
  // TCS collected on the invoice is added to what the customer pays.
  const tcs = kind === "SALES" ? await prisma.tdsEntry.findFirst({ where: { transactionId: t.id, kind: "TCS", amount: { gt: 0 } }, include: { section: { select: { oldSection: true, section: true } } } }) : null;
  const sum = (k: "taxable" | "cgst" | "sgst" | "igst") => lines.reduce((s, l) => s.plus(l[k]), dec(0));
  // A bill rounded to the rupee: what was added or taken off the lines' total.
  const roundOff = dec(t.amount).minus(sum("taxable")).minus(sum("cgst")).minus(sum("sgst")).minus(sum("igst")).minus(dec(tcs?.amount ?? 0));
  const rounded = kind === "SALES" && !roundOff.isZero() && roundOff.abs().lt(1) ? money2(roundOff) : null;
  const byRate = ratesOf(lines);

  const supplierState = t.gstRegistration?.gstin.slice(0, 2) ?? profile?.stateCode ?? null;
  const buyerState = t.partyState ?? (t.partyGstin ? t.partyGstin.slice(0, 2) : null);
  const o = t.originalTransaction;
  return {
    id: t.id,
    kind,
    status: t.status,
    currency: t.currency,
    number: t.invoiceNumber ?? t.reference ?? String(t.number),
    date: t.invoiceDate ?? t.date,
    dueDate: t.billAllocations[0]?.dueDate ?? null,
    against: o ? { id: o.id, number: o.invoiceNumber ?? o.reference ?? String(o.number), date: o.invoiceDate ?? o.date } : null,
    reason: t.noteReason && Object.hasOwn(NOTE_REASONS, t.noteReason) ? NOTE_REASONS[t.noteReason as NoteReason] : null,
    mode,
    supplier: {
      name: t.gstRegistration?.legalName ?? ws.companyName,
      gstin: t.gstRegistration?.gstin ?? null,
      state: supplierState ? { code: supplierState, name: states[supplierState] } : null,
      address: profile?.address ?? null, phone: profile?.phone ?? null, email: profile?.email ?? ws.companyEmail, pan: profile?.pan ?? null,
      logo: profile?.logo ?? null, signatory: profile?.signatory ?? null, terms: profile?.terms ?? null,
      bank: profile?.bankName || profile?.bankAccount ? { name: profile.bankName, account: profile.bankAccount, ifsc: profile.bankIfsc, branch: profile.bankBranch } : null,
      upiId: profile?.upiId ?? null,
    },
    /** The other party: the customer on an invoice or credit note, the supplier on a debit note. */
    buyer: {
      name: t.partyName ?? t.partyLedger?.name ?? t.description,
      gstin: t.partyGstin ?? null,
      address: t.partyAddress ?? t.partyLedger?.address ?? null,
      state: buyerState && states[buyerState] ? { code: buyerState, name: states[buyerState] } : null,
    },
    /** Where the goods go, when not to the billing address. */
    shipTo: (() => {
      const s = kind === "SALES" ? shipToOf(t) : null;
      return s ? { name: s.name, gstin: s.gstin || null, address: s.address, state: s.state === EXPORT_PLACE ? { code: EXPORT_PLACE, name: "Outside India" } : states[s.state] ? { code: s.state, name: states[s.state] } : null } : null;
    })(),
    placeOfSupply: t.placeOfSupply === EXPORT_PLACE ? { code: EXPORT_PLACE, name: "Outside India" } : t.placeOfSupply && states[t.placeOfSupply] ? { code: t.placeOfSupply, name: states[t.placeOfSupply] } : null,
    /** Priced in a foreign currency: its totals there, and the rate the rupee amounts were booked at. */
    foreign: t.foreignCurrency && t.foreignAmount && t.foreignRate ? {
      currency: t.foreignCurrency, rate: dec(t.foreignRate).toString(), total: money2(t.foreignAmount),
      taxable: money2(lines.reduce((s, l) => s.plus(dec(l.foreignValue ?? 0)), dec(0))),
      words: amountInWords(t.foreignAmount.toString(), t.foreignCurrency),
    } : null,
    /** Exports: with IGST paid, or under a LUT or bond; and the shipping bill, when entered. */
    exportSupply: t.placeOfSupply === EXPORT_PLACE ? {
      withTax: dec(t.igstAmount).gt(0), shippingBill: t.shippingBillNumber, shippingDate: t.shippingBillDate, port: t.portCode,
      /** The destination country (ISO code); a credit note takes its invoice's. */
      country: t.exportCountry ?? o?.exportCountry ?? null,
    } : null,
    /** Supplies to an SEZ (SEZWP, SEZWOP) and deemed exports (DEXP). */
    supplyType: t.supplyType,
    /** Issued under the composition scheme: a bill of supply, with the declaration the law asks for. */
    composition: isComposition(t.gstRegistration) ? COMPOSITION_DECLARATION : null,
    lines,
    rates: [...byRate.values()].filter((r) => dec(r.rate).gt(0)).map((r) => ({ rate: r.rate, taxable: money2(r.taxable), cgst: money2(r.cgst), sgst: money2(r.sgst), igst: money2(r.igst) })),
    totals: { taxable: money2(sum("taxable")), cgst: money2(sum("cgst")), sgst: money2(sum("sgst")), igst: money2(sum("igst")), total: money2(t.amount) },
    words: amountInWords(t.amount.toString(), t.currency),
    notes: t.notes,
    sources,
    /** The IRN and e-way bill recorded from the government portals. */
    eDocument: t.eDocument,
    roundOff: rounded,
    tcs: tcs ? { rate: dec(tcs.rate).toString(), amount: money2(tcs.amount), section: tcs.section ? (tcs.section.oldSection ?? tcs.section.section) : "" } : null,
  };
}

export type InvoiceDocument = NonNullable<Awaited<ReturnType<typeof loadInvoiceDocument>>>;
