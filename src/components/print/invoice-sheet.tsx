/**
 * An invoice, credit note or debit note on A4: the print page and the page a
 * customer opens from an emailed link both show this.
 */
import QRCode from "qrcode";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { UQC } from "@/lib/accounting/invoice-math";
import type { InvoiceDocument } from "@/lib/accounting/invoice-document";

const NAMES = { SALES: "invoice", CREDIT_NOTE: "credit note", DEBIT_NOTE: "debit note" } as const;

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => n2.format(Number(v));
const qty = (v: string) => String(Number(v));

export async function InvoiceSheet({ doc, copy = "Original for recipient" }: { doc: InvoiceDocument; /** Which copy this is, as rule 48 asks. */ copy?: string }) {
  const taxed = doc.mode !== "none";
  const invoice = doc.kind === "SALES";
  const name = NAMES[doc.kind];
  // Zero-rated supplies (exports, SEZ) are on a tax invoice even when no tax is charged (rule 46).
  const zeroRated = doc.supplyType === "SEZWOP" || Boolean(doc.exportSupply && doc.supplier.gstin);
  const title = invoice ? (doc.composition ? "Bill of supply" : taxed || zeroRated ? "Tax invoice" : "Invoice") : name;
  // The endorsement the GST rules ask for on exports and supplies to an SEZ.
  const endorsement = !invoice ? null
    : doc.exportSupply ? (doc.exportSupply.withTax ? "Supply meant for export on payment of integrated tax" : "Supply meant for export under bond or letter of undertaking without payment of integrated tax")
    : doc.supplyType === "SEZWP" ? "Supply meant for SEZ unit or SEZ developer for authorised operations on payment of integrated tax"
    : doc.supplyType === "SEZWOP" ? "Supply meant for SEZ unit or SEZ developer for authorised operations under bond or letter of undertaking without payment of integrated tax"
    : doc.supplyType === "DEXP" ? "Deemed export"
    : null;
  const numberLabel = invoice ? "Invoice no." : doc.kind === "CREDIT_NOTE" ? "Credit note no." : "Debit note no.";
  const upi =
    invoice && doc.supplier.upiId && doc.currency === "INR" && !doc.foreign && doc.status !== "REVERSED"
      ? await QRCode.toString(
          `upi://pay?${new URLSearchParams({ pa: doc.supplier.upiId, pn: doc.supplier.name.slice(0, 50), am: doc.totals.total, cu: "INR", tn: `Invoice ${doc.number}` })}`,
          { type: "svg", margin: 0, errorCorrectionLevel: "M" },
        )
      : null;
  const irn = doc.eDocument?.irn && !doc.eDocument.irnCancelled ? doc.eDocument : null;
  // The IRP's signed QR code is a long token: the lowest error correction keeps the code small enough to scan.
  const irnQr = irn?.signedQr ? await QRCode.toString(irn.signedQr, { type: "svg", margin: 0, errorCorrectionLevel: "L" }).catch(() => null) : null;
  const ackDate = irn?.ackDate ? irn.ackDate.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : null;
  const stamp = doc.status === "REVERSED" ? "Cancelled" : doc.status === "POSTED" ? null : "Draft · not posted";
  const money = (v: string) => formatMoney(v, doc.currency, { decimals: true });
  const fx = doc.foreign;
  const foreignMoney = (v: string) => (fx ? formatMoney(v, fx.currency, { decimals: true }) : money(v));
  const exp = doc.exportSupply;

  return (
  <article className="relative mx-auto max-w-[210mm] bg-white p-[10mm] text-[11px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
    {stamp && (
      <p className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded-lg border-4 border-red-600/40 px-6 py-2 text-4xl font-bold tracking-wide text-red-600/40 uppercase">
        {stamp}
      </p>
    )}

    <header className="flex items-start justify-between gap-6 border-b-2 border-[#0151ac] pb-4">
      <div className="flex min-w-0 items-start gap-4">
        {doc.supplier.logo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={doc.supplier.logo} alt="" className="h-16 w-auto max-w-32 object-contain" />
        )}
        <div className="min-w-0 space-y-0.5">
          <h1 className="text-lg font-bold text-[#0151ac]">{doc.supplier.name}</h1>
          {doc.supplier.address && <p className="whitespace-pre-line text-[#374151]">{doc.supplier.address}</p>}
          <p className="text-[#374151]">
            {[doc.supplier.state && `State: ${doc.supplier.state.name} (${doc.supplier.state.code})`, doc.supplier.phone && `Phone: ${doc.supplier.phone}`, doc.supplier.email].filter(Boolean).join(" · ")}
          </p>
          {(doc.supplier.gstin || doc.supplier.pan) && (
            <p className="font-semibold">
              {[doc.supplier.gstin && `GSTIN: ${doc.supplier.gstin}`, doc.supplier.pan && `PAN: ${doc.supplier.pan}`].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <h2 className="text-xl font-bold tracking-wide uppercase">{title}</h2>
        <p className="text-[#6b7280]">{copy}</p>
        {doc.composition && <p className="mt-1 max-w-56 text-[10px] font-semibold">{doc.composition}</p>}
      </div>
    </header>

    {irn && (
      <section className="flex items-center justify-between gap-4 border-b border-[#d1d5db] py-2">
        <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <dt className="text-[#6b7280]">IRN</dt>
          <dd className="break-all font-mono text-[10px]">{irn.irn}</dd>
          {irn.ackNo && (
            <>
              <dt className="text-[#6b7280]">Ack no.</dt>
              <dd>
                {irn.ackNo}
                {ackDate && <span className="text-[#6b7280]"> · Ack date {ackDate}</span>}
              </dd>
            </>
          )}
        </dl>
        {irnQr && <div className="size-24 shrink-0 [&>svg]:size-full" role="img" aria-label="E-invoice QR code" dangerouslySetInnerHTML={{ __html: irnQr }} />}
      </section>
    )}

    <section className="grid grid-cols-2 border-b border-[#d1d5db]">
      <div className="space-y-0.5 border-r border-[#d1d5db] py-3 pr-4">
        <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">{doc.kind === "DEBIT_NOTE" ? "Issued to" : "Bill to"}</p>
        <p className="text-[13px] font-semibold">{doc.buyer.name}</p>
        {doc.buyer.address && <p className="whitespace-pre-line text-[#374151]">{doc.buyer.address}</p>}
        {doc.buyer.state && <p className="text-[#374151]">State: {doc.buyer.state.name} ({doc.buyer.state.code})</p>}
        <p className="font-semibold">{doc.buyer.gstin ? `GSTIN: ${doc.buyer.gstin}` : exp ? "Overseas buyer" : taxed ? "Unregistered" : ""}</p>
        {doc.shipTo && (
          <div className="space-y-0.5 pt-3">
            <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Ship to</p>
            <p className="font-semibold">{doc.shipTo.name}</p>
            <p className="whitespace-pre-line text-[#374151]">{doc.shipTo.address}</p>
            {doc.shipTo.state && <p className="text-[#374151]">{doc.shipTo.state.code === "96" ? doc.shipTo.state.name : `State: ${doc.shipTo.state.name} (${doc.shipTo.state.code})`}</p>}
            {doc.shipTo.gstin && <p className="font-semibold">GSTIN: {doc.shipTo.gstin}</p>}
          </div>
        )}
      </div>
      <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1 py-3 pl-4">
        <Meta label={numberLabel} value={doc.number} strong />
        <Meta label={invoice ? "Invoice date" : "Date"} value={formatDate(doc.date)} />
        {invoice && doc.dueDate && <Meta label="Due date" value={formatDate(doc.dueDate)} />}
        {doc.against && <Meta label={doc.kind === "DEBIT_NOTE" ? "Against bill" : "Against invoice"} value={`${doc.against.number} of ${formatDate(doc.against.date)}`} />}
        {doc.reason && <Meta label="Reason" value={doc.reason} />}
        {doc.sources.map((s) => (
          <Meta
            key={s.id}
            label={s.kind === "SALES_ORDER" ? "Buyer's order" : s.label}
            value={s.kind === "SALES_ORDER" && s.reference ? `${s.reference} (our ${s.number})` : `${s.number} of ${formatDate(s.date)}`}
          />
        ))}
        {doc.eDocument?.ewbNo && <Meta label="E-way bill no." value={doc.eDocument.ewbNo.replace(/(\d{4})(?=\d)/g, "$1 ")} />}
        {doc.placeOfSupply && <Meta label="Place of supply" value={`${doc.placeOfSupply.name} (${doc.placeOfSupply.code})`} />}
        {taxed && <Meta label="Reverse charge" value="No" />}
        {fx && <Meta label="Currency" value={`${fx.currency} (1 ${fx.currency} = ${fx.rate} ${doc.currency})`} />}
        {exp?.shippingBill && <Meta label="Shipping bill" value={`${exp.shippingBill}${exp.shippingDate ? ` of ${formatDate(exp.shippingDate)}` : ""}`} />}
        {exp?.port && <Meta label="Port code" value={exp.port} />}
      </dl>
    </section>

    <Items doc={doc} />
    {endorsement && (
      <p className="border-b border-[#d1d5db] py-2 text-center text-[10px] font-semibold tracking-wide uppercase">{endorsement}</p>
    )}

    <section className="grid grid-cols-[1fr_16rem] gap-6 border-b border-[#d1d5db] py-3">
      <div className="space-y-3">
        <div>
          <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Amount in words</p>
          <p className="font-semibold">{fx ? fx.words : doc.words}</p>
        </div>
        {taxed && doc.rates.length > 0 && (
          <table className="w-full border-collapse text-right text-[10px]">
            <thead className="text-[#6b7280]">
              <tr className="border-b border-[#d1d5db]">
                <th className="py-1 text-left font-semibold">GST rate</th>
                <th className="py-1 font-semibold">Taxable value</th>
                {doc.mode === "local" ? (
                  <>
                    <th className="py-1 font-semibold">CGST</th>
                    <th className="py-1 font-semibold">SGST</th>
                  </>
                ) : (
                  <th className="py-1 font-semibold">IGST</th>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.rates.map((r) => (
                <tr key={r.rate} className="border-b border-[#f3f4f6]">
                  <td className="py-1 text-left">{qty(r.rate)}%</td>
                  <td className="py-1 tabular-nums">{num(r.taxable)}</td>
                  {doc.mode === "local" ? (
                    <>
                      <td className="py-1 tabular-nums">{num(r.cgst)}</td>
                      <td className="py-1 tabular-nums">{num(r.sgst)}</td>
                    </>
                  ) : (
                    <td className="py-1 tabular-nums">{num(r.igst)}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {doc.notes && <p className="text-[#374151]">{doc.notes}</p>}
      </div>
      {fx ? (
        <dl className="space-y-1 self-start">
          <Total label="Taxable value" value={foreignMoney(fx.taxable)} />
          {taxed && <Total label={doc.mode === "local" ? "CGST + SGST" : "IGST"} value={foreignMoney(String(dec(fx.total).minus(fx.taxable)))} />}
          <div className="flex items-baseline justify-between gap-3 border-t-2 border-[#111827] pt-1.5 text-[13px] font-bold">
            <dt>Total</dt>
            <dd className="tabular-nums">{foreignMoney(fx.total)}</dd>
          </div>
          <div className="mt-2 space-y-0.5 border-t border-[#e5e7eb] pt-1.5 text-[10px] text-[#374151]">
            <p className="text-[#6b7280]">In {doc.currency} at {fx.rate}</p>
            <Total label="Taxable value" value={money(doc.totals.taxable)} />
            {doc.mode === "local" && (
              <>
                <Total label="CGST" value={money(doc.totals.cgst)} />
                <Total label="SGST" value={money(doc.totals.sgst)} />
              </>
            )}
            {doc.mode === "interstate" && <Total label="IGST" value={money(doc.totals.igst)} />}
            <Total label="Total" value={money(doc.totals.total)} />
          </div>
        </dl>
      ) : (
      <dl className="space-y-1 self-start">
        <Total label="Taxable value" value={money(doc.totals.taxable)} />
        {doc.mode === "local" && (
          <>
            <Total label="CGST" value={money(doc.totals.cgst)} />
            <Total label="SGST" value={money(doc.totals.sgst)} />
          </>
        )}
        {doc.mode === "interstate" && <Total label="IGST" value={money(doc.totals.igst)} />}
        {doc.tcs && <Total label={`TCS @ ${doc.tcs.rate}%${doc.tcs.section ? ` (${doc.tcs.section})` : ""}`} value={money(doc.tcs.amount)} />}
        {doc.roundOff && <Total label="Round off" value={(dec(doc.roundOff).lt(0) ? "− " : "") + money(dec(doc.roundOff).abs().toFixed(2))} />}
        <div className="flex items-baseline justify-between gap-3 border-t-2 border-[#111827] pt-1.5 text-[13px] font-bold">
          <dt>Total</dt>
          <dd className="tabular-nums">{money(doc.totals.total)}</dd>
        </div>
      </dl>
      )}
    </section>

    <footer className="grid grid-cols-[1fr_1fr_14rem] gap-6 pt-3">
      <div className="space-y-1">
        {invoice && doc.supplier.bank && (
          <>
            <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Bank details</p>
            {doc.supplier.bank.name && <p>{doc.supplier.bank.name}{doc.supplier.bank.branch ? `, ${doc.supplier.bank.branch}` : ""}</p>}
            {doc.supplier.bank.account && <p>A/c no. <span className="font-mono">{doc.supplier.bank.account}</span></p>}
            {doc.supplier.bank.ifsc && <p>IFSC <span className="font-mono">{doc.supplier.bank.ifsc}</span></p>}
          </>
        )}
        {upi && (
          <div className="flex items-center gap-2 pt-1">
            <span className="block size-20 [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: upi }} />
            <p className="text-[10px] text-[#374151]">
              Scan to pay {money(doc.totals.total)} by UPI
              <br />
              <span className="font-mono">{doc.supplier.upiId}</span>
            </p>
          </div>
        )}
      </div>
      <div className="space-y-1">
        {invoice && doc.supplier.terms && (
          <>
            <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Terms</p>
            <p className="whitespace-pre-line text-[#374151]">{doc.supplier.terms}</p>
          </>
        )}
      </div>
      <div className="flex flex-col items-end justify-between text-right">
        <p className="font-semibold">For {doc.supplier.name}</p>
        <div className="mt-12 w-full border-t border-[#9ca3af] pt-1">
          {doc.supplier.signatory && <p className="font-medium">{doc.supplier.signatory}</p>}
          <p className="text-[#6b7280]">Authorised signatory</p>
        </div>
      </div>
    </footer>
    <p className="mt-4 text-center text-[9px] text-[#9ca3af]">This is a computer-generated {name}.</p>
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

function Items({ doc }: { doc: InvoiceDocument }) {
  const taxed = doc.mode !== "none";
  // Foreign-currency documents show prices and values in that currency; the tax, in rupees, is in the totals.
  const fx = doc.foreign;
  const discounted = doc.lines.some((l) => dec(l.discountPct).gt(0));
  const th = "px-1.5 py-1.5 font-semibold";
  return (
    <table className="mt-3 w-full border-collapse text-right">
      <thead className="bg-[#eef3fb] text-[10px] text-[#374151]">
        <tr className="border-y border-[#d1d5db]">
          <th className={`${th} w-6 text-left`}>#</th>
          <th className={`${th} text-left`}>Description</th>
          <th className={`${th} text-left`}>HSN/SAC</th>
          <th className={th}>Qty</th>
          <th className={th}>{fx ? `Rate (${fx.currency})` : "Rate"}</th>
          {discounted && <th className={th}>Disc.</th>}
          <th className={th}>{fx ? `Amount (${fx.currency})` : "Taxable value"}</th>
          {taxed && <th className={th}>GST</th>}
          {taxed && !fx && <th className={th}>Tax</th>}
          {!fx && <th className={th}>Amount</th>}
        </tr>
      </thead>
      <tbody>
        {doc.lines.map((l) => (
          <tr key={l.lineNo} className="border-b border-[#e5e7eb] align-top">
            <td className="px-1.5 py-1.5 text-left text-[#6b7280]">{l.lineNo}</td>
            <td className="px-1.5 py-1.5 text-left">
              {l.description}
              {l.batch && (
                <span className="block text-[9px] text-[#6b7280]">
                  Batch {l.batch.number}
                  {l.batch.mfg ? ` · Mfg ${formatDate(l.batch.mfg)}` : ""}
                  {l.batch.expiry ? ` · Exp ${formatDate(l.batch.expiry)}` : ""}
                </span>
              )}
              {l.serials && l.serials.length > 0 && (
                <span className="block font-mono text-[9px] break-all text-[#6b7280]">
                  {l.serials.length === 1 ? "Serial no." : "Serial nos."} {l.serials.join(", ")}
                </span>
              )}
            </td>
            <td className="px-1.5 py-1.5 text-left font-mono text-[10px]">{l.hsn ?? ""}</td>
            <td className="px-1.5 py-1.5 whitespace-nowrap tabular-nums">
              {qty(l.qty)} <span className="text-[#6b7280]" title={UQC[l.unit]}>{l.unit}</span>
            </td>
            <td className="px-1.5 py-1.5 tabular-nums">{num(fx ? l.foreignRate ?? l.rate : l.rate)}</td>
            {discounted && <td className="px-1.5 py-1.5 tabular-nums">{dec(l.discountPct).gt(0) ? `${qty(l.discountPct)}%` : ""}</td>}
            <td className={`px-1.5 py-1.5 tabular-nums${fx ? " font-medium" : ""}`}>{num(fx ? l.foreignValue ?? l.taxable : l.taxable)}</td>
            {taxed && <td className="px-1.5 py-1.5 tabular-nums">{qty(l.gstRate)}%</td>}
            {taxed && !fx && <td className="px-1.5 py-1.5 tabular-nums">{num(String(dec(l.cgst).plus(l.sgst).plus(l.igst)))}</td>}
            {!fx && <td className="px-1.5 py-1.5 font-medium tabular-nums">{num(l.total)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
