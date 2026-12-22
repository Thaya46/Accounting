/**
 * A voucher on A4: receipt, payment, contra, journal or purchase. The print
 * page and the page a customer opens from an emailed receipt both show this.
 */
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { VoucherDocument } from "@/lib/accounting/voucher-document";

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => (Number(v) ? n2.format(Number(v)) : "");

export function VoucherSheet({ doc, shared = false }: { doc: VoucherDocument; shared?: boolean }) {
  const money = (v: string) => formatMoney(v, doc.currency, { decimals: true });
  const stamp = doc.status === "REVERSED" ? "Cancelled" : doc.status === "POSTED" ? null : "Draft · not posted";
  const receipt = doc.kind === "RECEIPT";
  const payment = doc.kind === "PAYMENT";
  const partyLabel = receipt ? "Received from" : payment ? "Paid to" : doc.kind === "PURCHASE" || doc.kind === "DEBIT_NOTE" ? "Supplier" : "Party";

  return (
    <article className="relative mx-auto max-w-[210mm] bg-white p-[10mm] text-[11px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
      {stamp && (
        <p className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded-lg border-4 border-red-600/40 px-6 py-2 text-4xl font-bold tracking-wide text-red-600/40 uppercase">
          {stamp}
        </p>
      )}

      <header className="flex items-start justify-between gap-6 border-b-2 border-[#0151ac] pb-4">
        <div className="flex min-w-0 items-start gap-4">
          {doc.company.logo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={doc.company.logo} alt="" className="h-14 w-auto max-w-28 object-contain" />
          )}
          <div className="min-w-0 space-y-0.5">
            <h1 className="text-lg font-bold text-[#0151ac]">{doc.company.name}</h1>
            {doc.company.address && <p className="whitespace-pre-line text-[#374151]">{doc.company.address}</p>}
            <p className="text-[#374151]">{[doc.company.phone && `Phone: ${doc.company.phone}`, doc.company.email].filter(Boolean).join(" · ")}</p>
            {doc.company.gstin && <p className="font-semibold">GSTIN: {doc.company.gstin}</p>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <h2 className="text-xl font-bold tracking-wide uppercase">{doc.title}</h2>
          <dl className="mt-1 grid grid-cols-[auto_auto] justify-end gap-x-3 gap-y-0.5 text-left">
            <dt className="text-[#6b7280]">Voucher no.</dt>
            <dd className="font-semibold">{doc.number}</dd>
            <dt className="text-[#6b7280]">Date</dt>
            <dd>{formatDate(doc.date)}</dd>
            {doc.reference && (
              <>
                <dt className="text-[#6b7280]">{doc.kind === "PURCHASE" ? "Supplier bill no." : "Reference"}</dt>
                <dd>{doc.reference}</dd>
              </>
            )}
          </dl>
        </div>
      </header>

      {doc.party && (
        <section className="space-y-0.5 border-b border-[#d1d5db] py-3">
          <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">{partyLabel}</p>
          <p className="text-[13px] font-semibold">{doc.party.name}</p>
          {doc.party.address && <p className="whitespace-pre-line text-[#374151]">{doc.party.address}</p>}
          <p className="text-[#374151]">{[doc.party.state && `State: ${doc.party.state}`, doc.party.gstin && `GSTIN: ${doc.party.gstin}`].filter(Boolean).join(" · ")}</p>
        </section>
      )}

      {(receipt || payment) && (
        <p className="border-b border-[#d1d5db] py-3 text-[12px]">
          {receipt ? "Received with thanks the sum of " : "Paid the sum of "}
          <span className="font-semibold">{money(doc.amount)}</span> ({doc.words})
          {doc.through.length > 0 && <> by {doc.cheque ? `cheque no. ${doc.cheque.number} dated ${formatDate(doc.cheque.date)}${doc.cheque.drawnOn ? ` on ${doc.cheque.drawnOn}` : ""}` : doc.through.join(", ")}</>}.
        </p>
      )}

      {/* The customer sees the money and the bills; the ledger lines are for the books. */}
      {!shared && (
        <table className="mt-3 w-full border-collapse text-right">
          <thead className="bg-[#eef3fb] text-[10px] text-[#374151]">
            <tr className="border-y border-[#d1d5db]">
              <th className="px-1.5 py-1.5 text-left font-semibold">Particulars</th>
              <th className="w-28 px-1.5 py-1.5 font-semibold">Debit</th>
              <th className="w-28 px-1.5 py-1.5 font-semibold">Credit</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l, i) => (
              <tr key={i} className="border-b border-[#e5e7eb] align-top">
                <td className="px-1.5 py-1.5 text-left">
                  <span className="font-medium">{Number(l.debit) ? "Dr" : "Cr"}</span> {l.account}
                  {l.code && <span className="text-[#6b7280]"> ({l.code})</span>}
                  {l.description && <span className="block text-[10px] text-[#6b7280]">{l.description}</span>}
                </td>
                <td className="px-1.5 py-1.5 tabular-nums">{num(l.debit)}</td>
                <td className="px-1.5 py-1.5 tabular-nums">{num(l.credit)}</td>
              </tr>
            ))}
            <tr className="border-b-2 border-[#111827] font-semibold">
              <td className="px-1.5 py-1.5 text-left">Total</td>
              <td className="px-1.5 py-1.5 tabular-nums">{num(doc.totals.debit)}</td>
              <td className="px-1.5 py-1.5 tabular-nums">{num(doc.totals.credit)}</td>
            </tr>
          </tbody>
        </table>
      )}

      <section className="grid grid-cols-2 gap-6 border-b border-[#d1d5db] py-3">
        <div className="space-y-3">
          {!(receipt || payment) && (
            <div>
              <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Amount in words</p>
              <p className="font-semibold">{doc.words}</p>
            </div>
          )}
          {doc.narration && (
            <div>
              <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Narration</p>
              <p className="whitespace-pre-line text-[#374151]">{doc.narration}</p>
            </div>
          )}
          {doc.reversal && <p className="text-red-700">Cancelled: {doc.reversal}</p>}
        </div>
        <div className="space-y-3">
          {doc.allocations.length > 0 && (
            <div>
              <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Bill-wise details</p>
              <table className="w-full border-collapse text-[10px]">
                <tbody>
                  {doc.allocations.map((a, i) => (
                    <tr key={i} className="border-b border-[#f3f4f6]">
                      <td className="py-0.5 text-[#6b7280]">{a.type}</td>
                      <td className="py-0.5">{a.refNo}</td>
                      <td className="py-0.5 text-right tabular-nums">{money(a.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {doc.gst && (
            <div>
              <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">{doc.gst.advance ? `GST on advance @ ${doc.gst.advance.rate}%` : "GST"}</p>
              {doc.gst.advance?.place && <p className="text-[#374151]">Place of supply: {doc.gst.advance.place}</p>}
              <p className="text-[#374151]">
                Taxable {money(doc.gst.taxable)}
                {Number(doc.gst.igst) ? ` · IGST ${money(doc.gst.igst)}` : ` · CGST ${money(doc.gst.cgst)} · SGST ${money(doc.gst.sgst)}`}
              </p>
              {doc.gst.reverseCharge && (
                <p className="font-semibold">
                  Reverse charge: Yes — GST payable by us
                  {doc.gst.selfInvoice && (
                    <>
                      {" · "}
                      <span className="whitespace-nowrap">Self invoice {doc.gst.selfInvoice}</span>
                    </>
                  )}
                </p>
              )}
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3 border-t-2 border-[#111827] pt-1.5 text-[13px] font-bold">
            <span>Amount</span>
            <span className="tabular-nums">{money(doc.amount)}</span>
          </div>
        </div>
      </section>

      <footer className="grid grid-cols-3 gap-6 pt-3">
        <Sign label="Prepared by" name={shared ? null : doc.people.entered} />
        <Sign label={receipt ? "Received by" : payment ? "Receiver's signature" : "Checked by"} name={shared || payment ? null : (doc.people.approved ?? doc.people.posted)} />
        <div className="flex flex-col items-end justify-between text-right">
          <p className="font-semibold">For {doc.company.name}</p>
          <div className="mt-10 w-full border-t border-[#9ca3af] pt-1">
            {doc.company.signatory && <p className="font-medium">{doc.company.signatory}</p>}
            <p className="text-[#6b7280]">Authorised signatory</p>
          </div>
        </div>
      </footer>
      <p className="mt-4 text-center text-[9px] text-[#9ca3af]">This is a computer-generated voucher.</p>
    </article>
  );
}

function Sign({ label, name }: { label: string; name: string | null }) {
  return (
    <div className="flex flex-col justify-end">
      <div className="mt-10 border-t border-[#9ca3af] pt-1">
        {name && <p className="font-medium">{name}</p>}
        <p className="text-[#6b7280]">{label}</p>
      </div>
    </div>
  );
}
