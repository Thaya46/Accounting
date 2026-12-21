import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { amountInWords } from "@/lib/accounting/invoice-math";
import { payslips } from "@/lib/accounting/payroll";
import { PrintButton } from "../../invoice/[transactionId]/print-button";

export const metadata = { title: "Payslips" };

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => n2.format(Number(v));

export default async function Payslips({ params, searchParams }: { params: Promise<{ workspaceId: string; runId: string }>; searchParams: Promise<{ line?: string }> }) {
  const { workspaceId, runId } = await params;
  const { line } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "PAYROLL_MANAGE");
  const doc = await payslips(ctx, runId, line);
  if (!doc || !doc.slips.length) notFound();
  const stamp = doc.status === "DRAFT" ? "Draft · not posted" : null;

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/payroll/${runId}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to the pay run
        </Link>
        <span className="text-sm text-[#4b5563]">
          {doc.slips.length} {doc.slips.length === 1 ? "payslip" : "payslips"}, one to a page
        </span>
        <PrintButton />
      </div>

      {doc.slips.map((s, i) => {
        const rows = Math.max(s.earnings.length, s.deductions.length);
        return (
          <article
            key={s.id}
            className={`relative mx-auto mb-6 max-w-[210mm] bg-white p-[10mm] text-[11px] leading-snug shadow-lg print:mb-0 print:max-w-none print:p-0 print:shadow-none ${i < doc.slips.length - 1 ? "print:break-after-page" : ""}`}
          >
            {stamp && (
              <p className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded-lg border-4 border-red-600/40 px-6 py-2 text-4xl font-bold tracking-wide text-red-600/40 uppercase">
                {stamp}
              </p>
            )}
            <header className="flex items-start justify-between gap-4 border-b-2 border-[#111827] pb-3">
              <div className="flex items-start gap-3">
                {doc.logo && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={doc.logo} alt="" className="h-14 w-auto max-w-28 object-contain" />
                )}
                <div>
                  <h1 className="text-base font-bold">{doc.company}</h1>
                  {doc.address && <p className="whitespace-pre-line text-[#4b5563]">{doc.address}</p>}
                </div>
              </div>
              <div className="text-right">
                <p className="text-sm font-bold uppercase tracking-wide">Payslip</p>
                <p className="text-[#4b5563]">{doc.label}</p>
              </div>
            </header>

            <dl className="grid grid-cols-2 gap-x-8 gap-y-1 border-b py-3">
              {[
                ["Name", s.name],
                ["Employee code", s.code],
                ["Designation", s.designation],
                ["Department", s.department],
                ["Joined on", formatDate(s.joinDate)],
                ["PAN", s.pan],
                ["UAN", s.uan],
                ["ESI IP number", s.esiNumber],
                ["Bank", s.bank],
                ["Days paid", `${s.paidDays.replace(/\.0$/, "")} of ${s.days}${s.lop !== "0" ? ` (${s.lop} without pay)` : ""}`],
              ]
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3">
                    <dt className="text-[#4b5563]">{k}</dt>
                    <dd className="text-right font-medium">{v}</dd>
                  </div>
                ))}
            </dl>

            <table className="mt-3 w-full border-collapse">
              <thead>
                <tr className="bg-[#f3f4f6] text-left">
                  <th className="border px-2 py-1.5 font-semibold">Earnings</th>
                  <th className="border px-2 py-1.5 text-right font-semibold">Amount (₹)</th>
                  <th className="border px-2 py-1.5 font-semibold">Deductions</th>
                  <th className="border px-2 py-1.5 text-right font-semibold">Amount (₹)</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: rows }, (_, r) => (
                  <tr key={r}>
                    <td className="border px-2 py-1">{s.earnings[r]?.name}</td>
                    <td className="border px-2 py-1 text-right tabular-nums">{s.earnings[r] ? num(s.earnings[r].amount) : ""}</td>
                    <td className="border px-2 py-1">{s.deductions[r]?.name}</td>
                    <td className="border px-2 py-1 text-right tabular-nums">{s.deductions[r] ? num(s.deductions[r].amount) : ""}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="border px-2 py-1.5">Gross earnings</td>
                  <td className="border px-2 py-1.5 text-right tabular-nums">{num(s.gross)}</td>
                  <td className="border px-2 py-1.5">Total deductions</td>
                  <td className="border px-2 py-1.5 text-right tabular-nums">{num(s.totalDeductions)}</td>
                </tr>
              </tbody>
            </table>

            <div className="mt-3 flex items-center justify-between rounded border-2 border-[#111827] px-3 py-2">
              <span className="text-sm font-bold">Net pay</span>
              <span className="text-base font-bold tabular-nums">₹ {num(s.net)}</span>
            </div>
            <p className="mt-1 text-[#4b5563]">{amountInWords(s.net)}</p>

            {(Number(s.employer.pf) > 0 || Number(s.employer.esi) > 0) && (
              <p className="mt-3 text-[#4b5563]">
                Paid by the employer on top of this:{" "}
                {[Number(s.employer.pf) > 0 ? `PF and pension ₹ ${num(s.employer.pf)}` : "", Number(s.employer.esi) > 0 ? `ESI ₹ ${num(s.employer.esi)}` : ""].filter(Boolean).join(", ")}.
              </p>
            )}
            <p className="mt-6 text-center text-[10px] text-[#6b7280]">This is a computer-generated payslip and does not need a signature.</p>
          </article>
        );
      })}
    </div>
  );
}
