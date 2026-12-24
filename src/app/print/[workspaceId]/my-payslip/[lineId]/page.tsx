import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { myPayslip } from "@/lib/accounting/my-pay";
import { employeeOf } from "@/lib/accounting/staff";
import { PayslipSheet } from "@/components/print/payslip-sheet";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "My payslip" };

/** The signed-in employee's own payslip; anyone else's is not found. */
export default async function MyPayslip({ params }: { params: Promise<{ workspaceId: string; lineId: string }> }) {
  const { workspaceId, lineId } = await params;
  const ctx = await requireWorkspace(workspaceId);
  const me = ctx.support ? null : await employeeOf(workspaceId, ctx.user.id);
  const doc = me && (await myPayslip(ctx, me, lineId));
  if (!doc?.slips.length) notFound();

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/me/payslips`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to my payslips
        </Link>
        <PrintButton />
      </div>
      <PayslipSheet doc={doc} slip={doc.slips[0]} />
    </div>
  );
}
