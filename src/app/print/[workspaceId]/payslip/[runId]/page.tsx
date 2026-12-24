import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { payslips } from "@/lib/accounting/payroll";
import { PayslipSheet } from "@/components/print/payslip-sheet";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Payslips" };

export default async function Payslips({ params, searchParams }: { params: Promise<{ workspaceId: string; runId: string }>; searchParams: Promise<{ line?: string }> }) {
  const { workspaceId, runId } = await params;
  const { line } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "PAYROLL_MANAGE");
  const doc = await payslips(ctx, runId, line);
  if (!doc || !doc.slips.length) notFound();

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

      {doc.slips.map((s, i) => (
        <PayslipSheet key={s.id} doc={doc} slip={s} breakAfter={i < doc.slips.length - 1} />
      ))}
    </div>
  );
}
