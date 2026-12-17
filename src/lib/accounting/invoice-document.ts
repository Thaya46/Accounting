/**
 * Everything a printed sales invoice shows, gathered in one place. Invoices saved
 * before item lines existed are rebuilt from their journal lines, with any
 * rounding put on the last line so the totals match what was posted.
 */
import { prisma } from "@/lib/db";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { dec, money2 } from "@/lib/money";
import { states } from "./gst-india";
import { amountInWords, lineAmounts, type GstMode } from "./invoice-math";
import { canViewTransaction } from "./transactions";

export type InvoiceDocLine = {
  lineNo: number; description: string; hsn: string | null; qty: string; unit: string; rate: string; discountPct: string;
  taxable: string; gstRate: string; cgst: string; sgst: string; igst: string; total: string;
};

type SourceLine = { accountId: string; credit: string; description: string | null };

const ITEM_TEXT = /^(.*) \(([\d.]+) × ([\d.]+)(?:, less ([\d.]+)%)?\)$/;

export async function loadInvoiceDocument(ctx: WorkspaceContext, id: string) {
  const workspaceId = ctx.workspace.id;
  const t = await prisma.transaction.findFirst({
    where: { id, workspaceId },
    include: {
      invoiceLines: { orderBy: { lineNo: "asc" } },
      gstRegistration: true,
      partyLedger: { select: { name: true, gstin: true, state: true, address: true } },
      journalEntry: { include: { lines: { orderBy: { lineNo: "asc" } } } },
      billAllocations: { where: { type: "NEW_REF" }, select: { dueDate: true } },
    },
  });
  if (!t || !canViewTransaction(ctx, t) || t.voucherType !== "SALES") return null;
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId } });

  const mode: GstMode = dec(t.igstAmount).gt(0) ? "interstate" : dec(t.cgstAmount).plus(dec(t.sgstAmount)).gt(0) ? "local" : "none";
  let lines: InvoiceDocLine[];
  if (t.invoiceLines.length) {
    lines = t.invoiceLines.map((l) => ({
      lineNo: l.lineNo, description: l.description, hsn: l.hsnCode, qty: l.quantity.toString(), unit: l.unit, rate: money2(l.rate),
      discountPct: l.discountPct.toString(), taxable: money2(l.taxableValue), gstRate: l.gstRate.toString(),
      cgst: money2(l.cgstAmount), sgst: money2(l.sgstAmount), igst: money2(l.igstAmount),
      total: money2(dec(l.taxableValue).plus(l.cgstAmount).plus(l.sgstAmount).plus(l.igstAmount)),
    }));
  } else {
    const source: SourceLine[] = t.journalEntry
      ? t.journalEntry.lines.map((l) => ({ accountId: l.accountId, credit: l.credit.toString(), description: l.description }))
      : ((t.draftLines as SourceLine[] | null) ?? []);
    const incomeIds = new Set((await prisma.account.findMany({ where: { workspaceId, type: "INCOME", id: { in: source.map((l) => l.accountId) } }, select: { id: true } })).map((a) => a.id));
    const rate = t.gstRate?.toString() ?? "0";
    lines = source.filter((l) => incomeIds.has(l.accountId) && dec(l.credit).gt(0)).map((l, i) => {
      const m = ITEM_TEXT.exec(l.description ?? "");
      const [description, qty, price, discount] = m ? [m[1], m[2], m[3], m[4] ?? "0"] : [l.description || "Item", "1", money2(l.credit), "0"];
      const a = lineAmounts({ qty, price, discount, gstRate: rate }, mode);
      const taxable = dec(l.credit);
      const scale = (v: ReturnType<typeof dec>) => (a.taxable.gt(0) ? dec(money2(v.times(taxable).div(a.taxable))) : dec(0));
      return { lineNo: i + 1, description, hsn: t.hsnCode, qty, unit: "NOS", rate: money2(price), discountPct: discount, taxable: money2(taxable), gstRate: mode === "none" ? "0" : rate,
        cgst: money2(scale(a.cgst)), sgst: money2(scale(a.sgst)), igst: money2(scale(a.igst)), total: "0" };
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
  }

  const sum = (k: "taxable" | "cgst" | "sgst" | "igst") => lines.reduce((s, l) => s.plus(l[k]), dec(0));
  const byRate = new Map<string, { rate: string; taxable: ReturnType<typeof dec>; cgst: ReturnType<typeof dec>; sgst: ReturnType<typeof dec>; igst: ReturnType<typeof dec> }>();
  for (const l of lines) {
    const key = dec(l.gstRate).toFixed(2);
    const r = byRate.get(key) ?? { rate: dec(l.gstRate).toString(), taxable: dec(0), cgst: dec(0), sgst: dec(0), igst: dec(0) };
    byRate.set(key, { ...r, taxable: r.taxable.plus(l.taxable), cgst: r.cgst.plus(l.cgst), sgst: r.sgst.plus(l.sgst), igst: r.igst.plus(l.igst) });
  }

  const supplierState = t.gstRegistration?.gstin.slice(0, 2) ?? profile?.stateCode ?? null;
  const buyerState = t.partyState ?? (t.partyGstin ? t.partyGstin.slice(0, 2) : null);
  return {
    id: t.id,
    status: t.status,
    currency: t.currency,
    number: t.invoiceNumber ?? t.reference ?? String(t.number),
    date: t.invoiceDate ?? t.date,
    dueDate: t.billAllocations[0]?.dueDate ?? null,
    mode,
    supplier: {
      name: t.gstRegistration?.legalName ?? ctx.workspace.companyName,
      gstin: t.gstRegistration?.gstin ?? null,
      state: supplierState ? { code: supplierState, name: states[supplierState] } : null,
      address: profile?.address ?? null, phone: profile?.phone ?? null, email: profile?.email ?? ctx.workspace.companyEmail, pan: profile?.pan ?? null,
      logo: profile?.logo ?? null, signatory: profile?.signatory ?? null, terms: profile?.terms ?? null,
      bank: profile?.bankName || profile?.bankAccount ? { name: profile.bankName, account: profile.bankAccount, ifsc: profile.bankIfsc, branch: profile.bankBranch } : null,
      upiId: profile?.upiId ?? null,
    },
    buyer: {
      name: t.partyName ?? t.partyLedger?.name ?? t.description,
      gstin: t.partyGstin ?? null,
      address: t.partyAddress ?? t.partyLedger?.address ?? null,
      state: buyerState && states[buyerState] ? { code: buyerState, name: states[buyerState] } : null,
    },
    placeOfSupply: t.placeOfSupply && states[t.placeOfSupply] ? { code: t.placeOfSupply, name: states[t.placeOfSupply] } : null,
    lines,
    rates: [...byRate.values()].filter((r) => dec(r.rate).gt(0)).map((r) => ({ rate: r.rate, taxable: money2(r.taxable), cgst: money2(r.cgst), sgst: money2(r.sgst), igst: money2(r.igst) })),
    totals: { taxable: money2(sum("taxable")), cgst: money2(sum("cgst")), sgst: money2(sum("sgst")), igst: money2(sum("igst")), total: money2(t.amount) },
    words: amountInWords(t.amount.toString(), t.currency),
    notes: t.notes,
  };
}

export type InvoiceDocument = NonNullable<Awaited<ReturnType<typeof loadInvoiceDocument>>>;
