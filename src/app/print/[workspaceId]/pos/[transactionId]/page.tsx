import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec } from "@/lib/money";
import { loadInvoiceDocument } from "@/lib/accounting/invoice-document";
import { PAY_MODES, type PayMode } from "@/lib/accounting/pos-math";
import { PrintButton } from "@/components/print/print-button";
import { AutoPrint } from "./auto-print";

export const metadata = { title: "Receipt" };

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => n2.format(Number(v));
const qty = (v: string) => String(Number(v));

/** A counter receipt sized for an 80 mm roll printer. */
export default async function PosReceipt({ params, searchParams }: { params: Promise<{ workspaceId: string; transactionId: string }>; searchParams: Promise<{ auto?: string }> }) {
  const { workspaceId, transactionId } = await params;
  const { auto } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const [doc, bill, settings] = await Promise.all([
    loadInvoiceDocument(ctx, transactionId),
    prisma.posBill.findFirst({ where: { workspaceId, transactionId } }),
    prisma.posSettings.findUnique({ where: { workspaceId }, select: { receiptFooter: true, partyId: true } }),
  ]);
  if (!doc || !bill) notFound();
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: ctx.workspace.timeZone }).format(bill.createdAt);
  const payments = (bill.payments as { mode: PayMode; amount: string }[]) ?? [];
  const taxed = doc.mode !== "none";
  const named = (await prisma.transaction.findFirst({ where: { id: transactionId }, select: { partyLedgerId: true } }))?.partyLedgerId !== settings?.partyId;

  return (
    <div className="min-h-screen bg-[#f3f4f6] py-6 print:bg-white print:py-0">
      <style>{`@page { size: 80mm auto; margin: 3mm; } @media print { .no-print { display: none !important; } }`}</style>
      {auto === "1" && <AutoPrint />}
      <div className="no-print mx-auto mb-4 flex w-[80mm] justify-center">
        <PrintButton />
      </div>
      <article className="mx-auto w-[80mm] bg-white px-3 py-4 font-mono text-[11px] leading-snug text-black shadow print:w-full print:p-0 print:shadow-none">
        <header className="text-center">
          <p className="text-[13px] font-bold">{doc.supplier.name}</p>
          {doc.supplier.address && <p className="whitespace-pre-line">{doc.supplier.address}</p>}
          {doc.supplier.phone && <p>Ph: {doc.supplier.phone}</p>}
          {doc.supplier.gstin && <p>GSTIN: {doc.supplier.gstin}</p>}
          <p className="mt-1 font-bold">{doc.composition ? "BILL OF SUPPLY" : taxed ? "TAX INVOICE" : "CASH BILL"}</p>
          {doc.composition && <p className="text-[10px]">{doc.composition}</p>}
          {doc.status === "REVERSED" && <p className="font-bold">*** CANCELLED ***</p>}
        </header>
        <Rule />
        <div className="flex justify-between">
          <span>Bill: {bill.number}</span>
          <span>{formatDate(doc.date)} {time}</span>
        </div>
        {named && <p>To: {doc.buyer.name}{doc.buyer.gstin ? ` (${doc.buyer.gstin})` : ""}</p>}
        <Rule />
        <table className="w-full">
          <thead>
            <tr className="text-left">
              <th className="font-bold">Item</th>
              <th className="pl-2 text-right font-bold">Qty</th>
              <th className="pl-2 text-right font-bold">Rate</th>
              <th className="pl-2 text-right font-bold">Amt</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l) => (
              <tr key={l.lineNo} className="align-top">
                <td className="pr-1">
                  {l.description}
                  {dec(l.discountPct).gt(0) && <span className="block">  less {qty(l.discountPct)}%</span>}
                </td>
                <td className="pl-2 text-right">{qty(l.qty)}</td>
                <td className="pl-2 text-right">{num(l.rate)}</td>
                <td className="pl-2 text-right">{num(l.taxable)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Rule />
        <Line label={taxed ? "Taxable value" : "Subtotal"} value={num(doc.totals.taxable)} />
        {doc.mode === "local" &&
          doc.rates.map((r) => (
            <div key={r.rate}>
              <Line label={`CGST @ ${Number(r.rate) / 2}%`} value={num(r.cgst)} />
              <Line label={`SGST @ ${Number(r.rate) / 2}%`} value={num(r.sgst)} />
            </div>
          ))}
        {doc.mode === "interstate" && doc.rates.map((r) => <Line key={r.rate} label={`IGST @ ${Number(r.rate)}%`} value={num(r.igst)} />)}
        {doc.roundOff && <Line label="Round off" value={num(doc.roundOff)} />}
        <div className="mt-1 flex justify-between border-y border-dashed border-black py-1 text-[14px] font-bold">
          <span>TOTAL</span>
          <span>₹{num(doc.totals.total)}</span>
        </div>
        <div className="mt-1">
          {payments.map((p) => (
            <Line key={p.mode} label={`Paid by ${PAY_MODES[p.mode]}`} value={num(p.amount)} />
          ))}
          {bill.tendered && <Line label="Cash given" value={num(bill.tendered.toString())} />}
          {bill.change && dec(bill.change).gt(0) && <Line label="Change" value={num(bill.change.toString())} />}
        </div>
        <Rule />
        <p className="text-center">{doc.words}</p>
        {settings?.receiptFooter && <p className="mt-2 text-center font-bold">{settings.receiptFooter}</p>}
        <p className="mt-1 text-center">Billed by {bill.createdByName}</p>
      </article>
    </div>
  );
}

function Rule() {
  return <hr className="my-1.5 border-t border-dashed border-black" />;
}
function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}
