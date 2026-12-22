import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { partyTdsStatement } from "@/lib/accounting/tds";
import { isQuarter, quarterOf } from "@/lib/accounting/tds-rules";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "TDS statement" };

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => n2.format(Number(v));

export default async function TdsStatement({ params, searchParams }: { params: Promise<{ workspaceId: string; partyId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { workspaceId, partyId } = await params;
  const { q } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const quarter = q && isQuarter(q) ? q : quarterOf(today);
  const s = await partyTdsStatement(workspaceId, partyId, quarter, today, ctx.workspace.companyName);
  if (!s) notFound();

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 12mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/tds?kind=TDS&q=${quarter}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to TDS
        </Link>
        <PrintButton />
      </div>
      <div className="mx-auto mb-4 max-w-[210mm] rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 print:hidden">
        The TDS certificate itself, Form 131 (earlier Form 16A), can only be downloaded from TRACES after the quarter&apos;s return is filed. It is due to {s.deductee.name} by{" "}
        {formatDate(s.certificateDue)}. Send this statement meanwhile, so they can match it with their Form 26AS or AIS.
      </div>

      <article className="mx-auto max-w-[210mm] bg-white p-[12mm] text-[11px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
        <header className="flex items-start justify-between gap-4 border-b-2 border-[#111827] pb-3">
          <div>
            <h1 className="text-base font-bold">{s.deductor.name}</h1>
            {s.deductor.address && <p className="whitespace-pre-line text-[#4b5563]">{s.deductor.address}</p>}
            <p className="mt-1">
              PAN <b className="font-mono">{s.deductor.pan ?? "—"}</b> · TAN <b className="font-mono">{s.deductor.tan ?? "—"}</b>
            </p>
          </div>
          <div className="text-right">
            <p className="text-sm font-bold uppercase tracking-wide">TDS statement</p>
            <p className="text-[#4b5563]">{s.range.label}</p>
          </div>
        </header>

        <section className="border-b py-3">
          <p className="text-[#4b5563]">Deducted from</p>
          <p className="font-semibold">{s.deductee.name}</p>
          {s.deductee.address && <p className="whitespace-pre-line">{s.deductee.address}</p>}
          <p>
            PAN <b className="font-mono">{s.deductee.pan ?? "Not given (tax deducted at the higher rate)"}</b>
          </p>
        </section>

        <table className="mt-3 w-full border-collapse">
          <thead>
            <tr className="bg-[#f3f4f6] text-left">
              <th className="border px-2 py-1.5 font-semibold">Date</th>
              <th className="border px-2 py-1.5 font-semibold">Bill</th>
              <th className="border px-2 py-1.5 font-semibold">Section</th>
              <th className="border px-2 py-1.5 text-right font-semibold">Amount paid or credited (₹)</th>
              <th className="border px-2 py-1.5 text-right font-semibold">Rate</th>
              <th className="border px-2 py-1.5 text-right font-semibold">TDS (₹)</th>
              <th className="border px-2 py-1.5 font-semibold">Challan (BSR / date / serial)</th>
            </tr>
          </thead>
          <tbody>
            {s.rows.map((r) => (
              <tr key={r.id}>
                <td className="border px-2 py-1">{formatDate(r.date)}</td>
                <td className="border px-2 py-1">{r.reference ?? "—"}</td>
                <td className="border px-2 py-1">{r.section}</td>
                <td className="border px-2 py-1 text-right tabular-nums">{num(r.taxable)}</td>
                <td className="border px-2 py-1 text-right tabular-nums">{r.rate}%</td>
                <td className="border px-2 py-1 text-right tabular-nums">{num(r.amount)}</td>
                <td className="border px-2 py-1 font-mono">{r.challan ? `${r.challan.bsr} / ${formatDate(r.challan.date)} / ${r.challan.serial}` : <span className="font-sans text-[#b45309]">Not deposited yet</span>}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className="border px-2 py-1.5" colSpan={3}>
                Total
              </td>
              <td className="border px-2 py-1.5 text-right tabular-nums">{num(s.totals.paid)}</td>
              <td className="border px-2 py-1.5" />
              <td className="border px-2 py-1.5 text-right tabular-nums">{num(s.totals.tds)}</td>
              <td className="border px-2 py-1.5">Deposited ₹{num(s.totals.deposited)}</td>
            </tr>
          </tbody>
        </table>
        {!s.rows.length && <p className="mt-3 text-[#4b5563]">No tax was deducted from {s.deductee.name} in this quarter.</p>}

        <p className="mt-4 text-[#4b5563]">
          For your information. The certificate under section 395(4) is Form 131, which we will download from TRACES and send you by {formatDate(s.certificateDue)}.
        </p>
        <div className="mt-10 text-right">
          <p className="mb-8">For {s.deductor.name}</p>
          <p>Authorised signatory</p>
        </div>
      </article>
    </div>
  );
}
