import { formatDate } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { amountInWords, UQC } from "@/lib/accounting/invoice-math";
import type { OrderSheetDoc } from "@/lib/accounting/order-document";
import { TRADE, type TradeKind } from "@/lib/accounting/trade-kinds";

const TITLE: Record<TradeKind, string> = {
  QUOTATION: "Quotation", SALES_ORDER: "Sales order", DELIVERY_NOTE: "Delivery challan", PURCHASE_ORDER: "Purchase order", RECEIPT_NOTE: "Goods receipt note",
};
const PARTY_LABEL: Record<TradeKind, string> = {
  QUOTATION: "Quotation for", SALES_ORDER: "Customer", DELIVERY_NOTE: "Customer", PURCHASE_ORDER: "Supplier", RECEIPT_NOTE: "Received from",
};

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => n2.format(Number(v));
const qty = (v: string) => String(Number(v));

/** A quotation, order, or delivery or receipt note on one A4 sheet: for printing, and for the link sent to the other side. */
export function OrderSheet({ doc }: { doc: OrderSheetDoc }) {
  const info = TRADE[doc.kind];
  const c = doc.company;
  const taxed = doc.mode !== "none";
  const money = (v: string) => formatMoney(v, doc.currency, { decimals: true });
  const stamp = doc.status === "CANCELLED" ? "Cancelled" : null;
  const th = "px-1.5 py-1.5 font-semibold";
  return (
    <article className="relative mx-auto max-w-[210mm] bg-white p-[10mm] text-[11px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
      {stamp && (
        <p className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded-lg border-4 border-red-600/40 px-6 py-2 text-4xl font-bold tracking-wide text-red-600/40 uppercase">{stamp}</p>
      )}
      <header className="flex items-start justify-between gap-6 border-b-2 border-[#0151ac] pb-4">
        <div className="flex min-w-0 items-start gap-4">
          {c.logo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.logo} alt="" className="h-16 w-auto max-w-32 object-contain" />
          )}
          <div className="min-w-0 space-y-0.5">
            <h1 className="text-lg font-bold text-[#0151ac]">{c.name}</h1>
            {c.address && <p className="whitespace-pre-line text-[#374151]">{c.address}</p>}
            <p className="text-[#374151]">
              {[c.state && `State: ${c.state}`, c.phone && `Phone: ${c.phone}`, c.email].filter(Boolean).join(" · ")}
            </p>
            {(c.gstin || c.pan) && <p className="font-semibold">{[c.gstin && `GSTIN: ${c.gstin}`, c.pan && `PAN: ${c.pan}`].filter(Boolean).join(" · ")}</p>}
          </div>
        </div>
        <h2 className="shrink-0 text-xl font-bold tracking-wide uppercase">{TITLE[doc.kind]}</h2>
      </header>

      <section className="grid grid-cols-2 border-b border-[#d1d5db]">
        <div className="space-y-0.5 border-r border-[#d1d5db] py-3 pr-4">
          <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">{PARTY_LABEL[doc.kind]}</p>
          <p className="text-[13px] font-semibold">{doc.party.name}</p>
          {doc.party.address && <p className="whitespace-pre-line text-[#374151]">{doc.party.address}</p>}
          {doc.party.state && <p className="text-[#374151]">State: {doc.party.state}</p>}
          {doc.party.gstin && <p className="font-semibold">GSTIN: {doc.party.gstin}</p>}
          {doc.shipTo && (
            <div className="space-y-0.5 pt-3">
              <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Deliver to</p>
              <p className="font-semibold">{doc.shipTo.name}</p>
              <p className="whitespace-pre-line text-[#374151]">{doc.shipTo.address}</p>
              {doc.shipTo.state && <p className="text-[#374151]">State: {doc.shipTo.state}</p>}
              {doc.shipTo.gstin && <p className="font-semibold">GSTIN: {doc.shipTo.gstin}</p>}
            </div>
          )}
        </div>
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1 py-3 pl-4">
          <Meta label="Number" value={doc.number} strong />
          <Meta label="Date" value={formatDate(doc.date)} />
          {doc.dueDate && info.due && <Meta label={info.due} value={formatDate(doc.dueDate)} />}
          {doc.reference && <Meta label={info.reference} value={doc.reference} />}
          {doc.source && <Meta label={doc.source.label} value={`${doc.source.number} of ${formatDate(doc.source.date)}`} />}
          {doc.placeOfSupply && <Meta label="Place of supply" value={doc.placeOfSupply} />}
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
            {doc.discounted && <th className={th}>Disc.</th>}
            <th className={th}>{taxed ? "Taxable value" : "Amount"}</th>
            {taxed && <th className={th}>GST</th>}
            {taxed && <th className={th}>Amount</th>}
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((l) => (
            <tr key={l.id} className="border-b border-[#e5e7eb] align-top">
              <td className="px-1.5 py-1.5 text-left text-[#6b7280]">{l.lineNo}</td>
              <td className="px-1.5 py-1.5 text-left">{l.description}</td>
              <td className="px-1.5 py-1.5 text-left font-mono text-[10px]">{l.hsn ?? ""}</td>
              <td className="px-1.5 py-1.5 whitespace-nowrap tabular-nums">
                {qty(l.quantity)} <span className="text-[#6b7280]" title={UQC[l.unit]}>{l.unit}</span>
              </td>
              <td className="px-1.5 py-1.5 tabular-nums">{num(l.rate)}</td>
              {doc.discounted && <td className="px-1.5 py-1.5 tabular-nums">{dec(l.discount).gt(0) ? `${qty(l.discount)}%` : ""}</td>}
              <td className="px-1.5 py-1.5 tabular-nums">{num(l.taxable)}</td>
              {taxed && <td className="px-1.5 py-1.5 tabular-nums">{qty(l.gstRate)}%</td>}
              {taxed && <td className="px-1.5 py-1.5 font-medium tabular-nums">{num(l.total)}</td>}
            </tr>
          ))}
        </tbody>
      </table>

      <section className="grid grid-cols-[1fr_16rem] gap-6 border-b border-[#d1d5db] py-3">
        <div className="space-y-3">
          <div>
            <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Amount in words</p>
            <p className="font-semibold">{amountInWords(doc.totals.total, doc.currency)}</p>
          </div>
          {doc.notes && <p className="whitespace-pre-line text-[#374151]">{doc.notes}</p>}
          {c.terms && <p className="whitespace-pre-line text-[#6b7280]">{c.terms}</p>}
        </div>
        <dl className="space-y-1 self-start">
          {taxed && <Total label="Taxable value" value={money(doc.totals.taxable)} />}
          {doc.mode === "local" && (
            <>
              <Total label="CGST" value={money(doc.totals.cgst)} />
              <Total label="SGST" value={money(doc.totals.sgst)} />
            </>
          )}
          {doc.mode === "interstate" && <Total label="IGST" value={money(doc.totals.igst)} />}
          <div className="flex items-baseline justify-between gap-3 border-t-2 border-[#111827] pt-1.5 text-[13px] font-bold">
            <dt>Total</dt>
            <dd className="tabular-nums">{money(doc.totals.total)}</dd>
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
          <p className="font-semibold">For {c.name}</p>
          <div className="mt-12 w-56 border-t border-[#9ca3af] pt-1">
            {c.signatory && <p className="font-medium">{c.signatory}</p>}
            <p className="text-[#6b7280]">Authorised signatory</p>
          </div>
        </div>
      </footer>
      <p className="mt-4 text-center text-[9px] text-[#9ca3af]">This is a computer-generated {TITLE[doc.kind].toLowerCase()}.</p>
    </article>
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
