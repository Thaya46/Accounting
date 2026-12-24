/**
 * A quotation, order or delivery or receipt note as it is printed: the same data for the print page
 * and for the link emailed to the customer or supplier.
 */
import { prisma } from "@/lib/db";
import { dec, money2 } from "@/lib/money";
import { states } from "./gst-india";
import { invoiceTotals, lineAmounts, type GstMode } from "./invoice-math";
import { isTradeKind, TRADE, type TradeKind } from "./trade-kinds";

type Business = { id: string; companyName: string; companyEmail: string | null; defaultCurrency: string };

async function build(ws: Business, id: string) {
  const [doc, profile] = await Promise.all([
    prisma.tradeDocument.findFirst({
      where: { id, workspaceId: ws.id },
      include: { lines: { orderBy: { lineNo: "asc" } }, source: { select: { kind: true, number: true, date: true } }, gstRegistration: true, party: { select: { state: true } } },
    }),
    prisma.invoiceProfile.findUnique({ where: { workspaceId: ws.id } }),
  ]);
  if (!doc || !isTradeKind(doc.kind)) return null;
  const kind: TradeKind = doc.kind;
  const mode = doc.gstMode as GstMode;
  const math = doc.lines.map((l) => ({ qty: l.quantity.toString(), price: l.rate.toString(), discount: l.discountPct.toString(), gstRate: l.gstRate.toString() }));
  const totals = invoiceTotals(math, mode);
  const reg = doc.gstRegistration;
  const place = (code: string | null | undefined) => (code && states[code] ? `${states[code]} (${code})` : null);
  const source = doc.source;
  return {
    id: doc.id, kind, status: doc.status, number: doc.number, date: doc.date, dueDate: doc.dueDate, reference: doc.reference, notes: doc.notes, currency: ws.defaultCurrency,
    source: source ? { label: TRADE[source.kind as TradeKind]?.label ?? "Against", number: source.number, date: source.date } : null,
    placeOfSupply: place(doc.placeOfSupply),
    company: {
      name: reg?.legalName ?? ws.companyName, address: profile?.address ?? null, logo: profile?.logo ?? null, phone: profile?.phone ?? null, email: profile?.email ?? ws.companyEmail,
      state: place(reg?.gstin.slice(0, 2) ?? profile?.stateCode), gstin: reg?.gstin ?? null, pan: profile?.pan ?? null, signatory: profile?.signatory ?? null, terms: kind === "QUOTATION" ? profile?.terms ?? null : null,
    },
    party: { name: doc.partyName, address: doc.partyAddress, state: place(doc.partyGstin ? doc.partyGstin.slice(0, 2) : doc.party.state), gstin: doc.partyGstin },
    shipTo: TRADE[kind].sale && doc.shipToAddress ? { name: doc.shipToName, address: doc.shipToAddress, state: place(doc.shipToState), gstin: doc.shipToGstin } : null,
    mode, discounted: doc.lines.some((l) => dec(l.discountPct).gt(0)),
    lines: doc.lines.map((l, i) => {
      const a = lineAmounts(math[i], mode);
      return { id: l.id, lineNo: l.lineNo, description: l.description, hsn: l.hsnCode, quantity: l.quantity.toString(), unit: l.unit, rate: l.rate.toString(), discount: l.discountPct.toString(), gstRate: l.gstRate.toString(), taxable: money2(a.taxable), total: money2(a.total) };
    }),
    totals: { taxable: money2(totals.taxable), cgst: money2(totals.cgst), sgst: money2(totals.sgst), igst: money2(totals.igst), total: money2(totals.total) },
  };
}
export type OrderSheetDoc = NonNullable<Awaited<ReturnType<typeof build>>>;

export const loadOrderDocument = (ctx: { workspace: Business }, id: string) => build(ctx.workspace, id);

/** For the emailed link: nothing once it is cancelled. */
export async function loadSharedOrder(workspaceId: string, id: string) {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, companyName: true, companyEmail: true, defaultCurrency: true } });
  const doc = ws ? await build(ws, id) : null;
  return doc && doc.status !== "CANCELLED" ? doc : null;
}
