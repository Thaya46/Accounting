/**
 * Any voucher as a printable page: receipt, payment, contra, journal, purchase
 * and the rest. Shows its ledger lines, the bills it settles, any cheque, and
 * who entered and posted it.
 */
import type { Transaction } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { dec, money2 } from "@/lib/money";
import { txnRef } from "@/lib/ids";
import { MONEY_SUBTYPES } from "./account-roles";
import { states } from "./gst-india";
import { amountInWords } from "./invoice-math";
import { canViewTransaction } from "./transactions";

export const VOUCHER_TITLE: Record<string, string> = {
  RECEIPT: "Receipt voucher",
  PAYMENT: "Payment voucher",
  CONTRA: "Contra voucher",
  JOURNAL: "Journal voucher",
  PURCHASE: "Purchase voucher",
  SALES: "Sales voucher",
  CREDIT_NOTE: "Credit note",
  DEBIT_NOTE: "Debit note",
};

const MONEY = new Set<string>(MONEY_SUBTYPES);
const BY_TYPE: Record<string, string> = { INCOME: "RECEIPT", EXPENSE: "PAYMENT", TRANSFER: "CONTRA", JOURNAL: "JOURNAL" };
const ALLOCATION: Record<string, string> = { NEW_REF: "New bill", AGST_REF: "Against bill", ADVANCE: "Advance", ON_ACCOUNT: "On account" };

type DraftLine = { accountId: string; debit?: string | number | null; credit?: string | number | null; description?: string | null };
type Company = { id: string; companyName: string; companyEmail: string | null };

/** The voucher, if the person may see it. */
export function loadVoucher(ctx: WorkspaceContext, id: string) {
  return buildVoucher(ctx.workspace, id, (t) => canViewTransaction(ctx, t));
}

/** For a share link: posted vouchers only, with no signed-in person. */
export async function loadSharedVoucher(workspaceId: string, id: string) {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, companyName: true, companyEmail: true } });
  return ws ? buildVoucher(ws, id, (t) => t.status === "POSTED") : null;
}

async function buildVoucher(ws: Company, id: string, allowed: (t: Transaction) => boolean) {
  const t = await prisma.transaction.findFirst({
    where: { id, workspaceId: ws.id },
    include: {
      journalEntry: { include: { lines: { orderBy: { lineNo: "asc" }, include: { account: { select: { name: true, code: true, subtype: true } } } } } },
      partyLedger: { select: { name: true, gstin: true, address: true, state: true } },
      billAllocations: { include: { account: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
      gstRegistration: { select: { gstin: true, legalName: true } },
      cheque: { select: { number: true, chequeDate: true, drawnOn: true, direction: true } },
      postedBy: { select: { name: true } },
      approvedBy: { select: { name: true } },
    },
  });
  if (!t || !allowed(t)) return null;
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId: ws.id } });

  // Posted vouchers print their journal; drafts print the lines waiting to post.
  let lines: { account: string; code: string; debit: string; credit: string; description: string | null; money: boolean }[];
  if (t.journalEntry) {
    lines = t.journalEntry.lines.map((l) => ({
      account: l.account.name, code: l.account.code, debit: money2(l.debit), credit: money2(l.credit), description: l.description,
      money: MONEY.has(l.account.subtype ?? ""),
    }));
  } else {
    const draft = (Array.isArray(t.draftLines) ? t.draftLines : []) as DraftLine[];
    const accounts = await prisma.account.findMany({ where: { workspaceId: ws.id, id: { in: draft.map((l) => l.accountId) } }, select: { id: true, name: true, code: true, subtype: true } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    lines = draft.map((l) => {
      const a = byId.get(l.accountId);
      return { account: a?.name ?? "Unknown account", code: a?.code ?? "", debit: money2(dec(l.debit ?? 0)), credit: money2(dec(l.credit ?? 0)), description: l.description ?? null, money: MONEY.has(a?.subtype ?? "") };
    });
  }
  const debit = lines.reduce((s, l) => s.plus(l.debit), dec(0));
  const credit = lines.reduce((s, l) => s.plus(l.credit), dec(0));
  const kind = t.voucherType ?? BY_TYPE[t.type] ?? "JOURNAL";
  const party = t.partyLedger;
  const partyState = t.partyState ?? party?.state ?? null;
  const taxed = dec(t.cgstAmount ?? 0).plus(dec(t.sgstAmount ?? 0)).plus(dec(t.igstAmount ?? 0));

  return {
    id: t.id,
    kind,
    title: VOUCHER_TITLE[kind] ?? "Voucher",
    status: t.status,
    currency: t.currency,
    number: txnRef(t.number),
    /** The supplier's bill number, an invoice number, or the reference typed in. */
    reference: t.invoiceNumber ?? t.reference ?? null,
    date: t.invoiceDate ?? t.date,
    company: {
      name: t.gstRegistration?.legalName ?? ws.companyName,
      gstin: t.gstRegistration?.gstin ?? null,
      address: profile?.address ?? null, phone: profile?.phone ?? null, email: profile?.email ?? ws.companyEmail,
      logo: profile?.logo ?? null, signatory: profile?.signatory ?? null,
    },
    party: party || t.partyName
      ? { name: t.partyName ?? party?.name ?? "", gstin: t.partyGstin ?? party?.gstin ?? null, address: t.partyAddress ?? party?.address ?? null, state: partyState && states[partyState] ? `${states[partyState]} (${partyState})` : null }
      : null,
    lines,
    totals: { debit: money2(debit), credit: money2(credit) },
    amount: money2(t.amount),
    words: amountInWords(t.amount.toString(), t.currency),
    /** How the money moved, for receipts and payments. */
    through: lines.filter((l) => l.money).map((l) => l.account),
    allocations: t.billAllocations.map((b) => ({ type: ALLOCATION[b.type] ?? b.type, refNo: b.refNo, amount: money2(b.amount), party: b.account.name })),
    cheque: t.cheque ? { number: t.cheque.number, date: t.cheque.chequeDate, drawnOn: t.cheque.drawnOn } : null,
    gst: taxed.gt(0)
      ? { taxable: money2(dec(t.taxableAmount ?? 0)), cgst: money2(dec(t.cgstAmount ?? 0)), sgst: money2(dec(t.sgstAmount ?? 0)), igst: money2(dec(t.igstAmount ?? 0)), reverseCharge: t.reverseCharge, selfInvoice: t.selfInvoiceNumber,
          /** A receipt voucher for an advance: the rate and place of supply the GST was paid at. */
          advance: t.gstAdvance ? { rate: dec(t.gstRate ?? 0).toString(), place: t.placeOfSupply && states[t.placeOfSupply] ? `${states[t.placeOfSupply]} (${t.placeOfSupply})` : null } : null }
      : null,
    narration: t.notes || t.description,
    people: { entered: t.createdByName, posted: t.postedBy?.name ?? null, approved: t.approvedBy?.name ?? null },
    reversal: t.status === "REVERSED" ? t.reversalReason : null,
  };
}
export type VoucherDocument = NonNullable<Awaited<ReturnType<typeof buildVoucher>>>;
