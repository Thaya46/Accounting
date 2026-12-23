import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, formatMoney, money2 } from "@/lib/money";
import { states } from "@/lib/accounting/gst-india";
import { amountInWords, invoiceTotals, lineAmounts, UQC, type GstMode } from "@/lib/accounting/invoice-math";
import { loadTradeDocument } from "@/lib/accounting/trade-documents";
import { TRADE, type TradeKind } from "@/lib/accounting/trade-kinds";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Print" };

const TITLE: Record<TradeKind, string> = {
  QUOTATION: "Quotation", SALES_ORDER: "Sales order", DELIVERY_NOTE: "Delivery challan", PURCHASE_ORDER: "Purchase order", RECEIPT_NOTE: "Goods receipt note",
};
const PARTY_LABEL: Record<TradeKind, string> = {
  QUOTATION: "Quotation for", SALES_ORDER: "Customer", DELIVERY_NOTE: "Customer", PURCHASE_ORDER: "Supplier", RECEIPT_NOTE: "Received from",
};

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: { toString(): string }) => n2.format(Number(v.toString()));
const qty = (v: { toString(): string }) => String(Number(v.toString()));

export default async function OrderPrint({ params }: { params: Promise<{ workspaceId: string; docId: string }> }) {
  const { workspaceId, docId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const doc = await loadTradeDocument(ctx, docId, todayInTimeZone(ctx.workspace.timeZone));
  if (!doc) notFound();
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId } });
  const info = TRADE[doc.kind];
  const mode = doc.gstMode as GstMode;
  const taxed = mode !== "none";
  const each = doc.lines.map((l) => lineAmounts({ qty: l.quantity.toString(), price: l.rate.toString(), discount: l.discountPct.toString(), gstRate: l.gstRate.toString() }, mode));
  const totals = invoiceTotals(doc.lines.map((l) => ({ qty: l.quantity.toString(), price: l.rate.toString(), discount: l.discountPct.toString(), gstRate: l.gstRate.toString() })), mode);
  const discounted = doc.lines.some((l) => dec(l.discountPct).gt(0));
  const money = (v: { toString(): string }) => formatMoney(v.toString(), ctx.workspace.defaultCurrency, { decimals: true });
  const reg = doc.gstRegistration;
  const ourState = reg?.gstin.slice(0, 2) ?? profile?.stateCode ?? null;
  const partyState = doc.partyGstin ? doc.partyGstin.slice(0, 2) : doc.party.state;
  const stamp = doc.status === "CANCELLED" ? "Cancelled" : null;
  const th = "px-1.5 py-1.5 font-semibold";

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/orders/${doc.id}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to the {info.label.toLowerCase()}
        </Link>
        <PrintButton />
      </div>

      <article className="relative mx-auto max-w-[210mm] bg-white p-[10mm] text-[11px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
        {stamp && (
          <p className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded-lg border-4 border-red-600/40 px-6 py-2 text-4xl font-bold tracking-wide text-red-600/40 uppercase">{stamp}</p>
        )}
        <header className="flex items-start justify-between gap-6 border-b-2 border-[#0151ac] pb-4">
          <div className="flex min-w-0 items-start gap-4">
            {profile?.logo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={profile.logo} alt="" className="h-16 w-auto max-w-32 object-contain" />
            )}
            <div className="min-w-0 space-y-0.5">
              <h1 className="text-lg font-bold text-[#0151ac]">{reg?.legalName ?? ctx.workspace.companyName}</h1>
              {profile?.address && <p className="whitespace-pre-line text-[#374151]">{profile.address}</p>}
              <p className="text-[#374151]">
                {[ourState && states[ourState] && `State: ${states[ourState]} (${ourState})`, profile?.phone && `Phone: ${profile.phone}`, profile?.email ?? ctx.workspace.companyEmail].filter(Boolean).join(" · ")}
              </p>
              {(reg?.gstin || profile?.pan) && <p className="font-semibold">{[reg?.gstin && `GSTIN: ${reg.gstin}`, profile?.pan && `PAN: ${profile.pan}`].filter(Boolean).join(" · ")}</p>}
            </div>
          </div>
          <h2 className="shrink-0 text-xl font-bold tracking-wide uppercase">{TITLE[doc.kind]}</h2>
        </header>

        <section className="grid grid-cols-2 border-b border-[#d1d5db]">
          <div className="space-y-0.5 border-r border-[#d1d5db] py-3 pr-4">
            <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">{PARTY_LABEL[doc.kind]}</p>
            <p className="text-[13px] font-semibold">{doc.partyName}</p>
            {doc.partyAddress && <p className="whitespace-pre-line text-[#374151]">{doc.partyAddress}</p>}
            {partyState && states[partyState] && <p className="text-[#374151]">State: {states[partyState]} ({partyState})</p>}
            {doc.partyGstin && <p className="font-semibold">GSTIN: {doc.partyGstin}</p>}
            {info.sale && doc.shipToAddress && (
              <div className="space-y-0.5 pt-3">
                <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Deliver to</p>
                <p className="font-semibold">{doc.shipToName}</p>
                <p className="whitespace-pre-line text-[#374151]">{doc.shipToAddress}</p>
                {doc.shipToState && states[doc.shipToState] && <p className="text-[#374151]">State: {states[doc.shipToState]} ({doc.shipToState})</p>}
                {doc.shipToGstin && <p className="font-semibold">GSTIN: {doc.shipToGstin}</p>}
              </div>
            )}
          </div>
          <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1 py-3 pl-4">
            <Meta label="Number" value={doc.number} strong />
            <Meta label="Date" value={formatDate(doc.date)} />
            {doc.dueDate && info.due && <Meta label={info.due} value={formatDate(doc.dueDate)} />}
            {doc.reference && <Meta label={info.reference} value={doc.reference} />}
            {doc.source && <Meta label={TRADE[doc.source.kind as TradeKind]?.label ?? "Against"} value={`${doc.source.number} of ${formatDate(doc.source.date)}`} />}
            {doc.placeOfSupply && states[doc.placeOfSupply] && <Meta label="Place of supply" value={`${states[doc.placeOfSupply]} (${doc.placeOfSupply})`} />}
          </dl>
        </section>

        <table className="mt-3 w-full border-collapse text-right">
          <thead className="bg-[#eef3fb] text-[10px] text-[#374151]">
            <tr className="border-y border-[#d1d5db]">
              <th className={`${th} w-6 text-left`}>#</th>
              <th className={`${th} text-left`}>Description</th>
              <th className={`${th} text-left`}>HSN/SAC</th>
              <th className={th}>Qty</th>
              <th className={th}>Rate</th>
              {discounted && <th className={th}>Disc.</th>}
              <th className={th}>{taxed ? "Taxable value" : "Amount"}</th>
              {taxed && <th className={th}>GST</th>}
              {taxed && <th className={th}>Amount</th>}
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l, i) => (
              <tr key={l.id} className="border-b border-[#e5e7eb] align-top">
                <td className="px-1.5 py-1.5 text-left text-[#6b7280]">{l.lineNo}</td>
                <td className="px-1.5 py-1.5 text-left">{l.description}</td>
                <td className="px-1.5 py-1.5 text-left font-mono text-[10px]">{l.hsnCode ?? ""}</td>
                <td className="px-1.5 py-1.5 whitespace-nowrap tabular-nums">
                  {qty(l.quantity)} <span className="text-[#6b7280]" title={UQC[l.unit]}>{l.unit}</span>
                </td>
                <td className="px-1.5 py-1.5 tabular-nums">{num(l.rate)}</td>
                {discounted && <td className="px-1.5 py-1.5 tabular-nums">{dec(l.discountPct).gt(0) ? `${qty(l.discountPct)}%` : ""}</td>}
                <td className="px-1.5 py-1.5 tabular-nums">{num(money2(each[i].taxable))}</td>
                {taxed && <td className="px-1.5 py-1.5 tabular-nums">{qty(l.gstRate)}%</td>}
                {taxed && <td className="px-1.5 py-1.5 font-medium tabular-nums">{num(money2(each[i].total))}</td>}
              </tr>
            ))}
          </tbody>
        </table>

        <section className="grid grid-cols-[1fr_16rem] gap-6 border-b border-[#d1d5db] py-3">
          <div className="space-y-3">
            <div>
              <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Amount in words</p>
              <p className="font-semibold">{amountInWords(money2(totals.total), ctx.workspace.defaultCurrency)}</p>
            </div>
            {doc.notes && <p className="whitespace-pre-line text-[#374151]">{doc.notes}</p>}
            {doc.kind === "QUOTATION" && profile?.terms && <p className="whitespace-pre-line text-[#6b7280]">{profile.terms}</p>}
          </div>
          <dl className="space-y-1 self-start">
            {taxed && <Total label="Taxable value" value={money(money2(totals.taxable))} />}
            {mode === "local" && (
              <>
                <Total label="CGST" value={money(money2(totals.cgst))} />
                <Total label="SGST" value={money(money2(totals.sgst))} />
              </>
            )}
            {mode === "interstate" && <Total label="IGST" value={money(money2(totals.igst))} />}
            <div className="flex items-baseline justify-between gap-3 border-t-2 border-[#111827] pt-1.5 text-[13px] font-bold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(money2(totals.total))}</dd>
            </div>
          </dl>
        </section>

        <footer className="grid grid-cols-2 gap-6 pt-3">
          <div className="flex flex-col justify-end">
            {(doc.kind === "DELIVERY_NOTE" || doc.kind === "RECEIPT_NOTE") && (
              <div className="mt-12 w-56 border-t border-[#9ca3af] pt-1 text-[#6b7280]">{doc.kind === "DELIVERY_NOTE" ? "Received in good condition by" : "Checked by"}</div>
            )}
          </div>
          <div className="flex flex-col items-end text-right">
            <p className="font-semibold">For {reg?.legalName ?? ctx.workspace.companyName}</p>
            <div className="mt-12 w-56 border-t border-[#9ca3af] pt-1">
              {profile?.signatory && <p className="font-medium">{profile.signatory}</p>}
              <p className="text-[#6b7280]">Authorised signatory</p>
            </div>
          </div>
        </footer>
        <p className="mt-4 text-center text-[9px] text-[#9ca3af]">This is a computer-generated {TITLE[doc.kind].toLowerCase()}.</p>
      </article>
    </div>
  );
}

function Meta({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <>
      <dt className="text-[#6b7280]">{label}</dt>
      <dd className={strong ? "font-semibold" : undefined}>{value}</dd>
    </>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-[#374151]">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
