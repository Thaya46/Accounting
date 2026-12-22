import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { loadVoucher } from "@/lib/accounting/voucher-document";
import { VoucherSheet } from "@/components/print/voucher-sheet";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Print voucher" };

export default async function VoucherPrint({ params }: { params: Promise<{ workspaceId: string; transactionId: string }> }) {
  const { workspaceId, transactionId } = await params;
  const ctx = await requireWorkspace(workspaceId);
  const doc = await loadVoucher(ctx, transactionId);
  if (!doc) notFound();

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/transactions/${doc.id}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to the transaction
        </Link>
        <PrintButton />
      </div>
      <VoucherSheet doc={doc} />
    </div>
  );
}
