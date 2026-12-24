import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { loadOrderDocument } from "@/lib/accounting/order-document";
import { TRADE } from "@/lib/accounting/trade-kinds";
import { OrderSheet } from "@/components/print/order-sheet";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Print" };

export default async function OrderPrint({ params }: { params: Promise<{ workspaceId: string; docId: string }> }) {
  const { workspaceId, docId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const doc = await loadOrderDocument(ctx, docId);
  if (!doc) notFound();
  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/orders/${doc.id}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to the {TRADE[doc.kind].label.toLowerCase()}
        </Link>
        <PrintButton />
      </div>
      <OrderSheet doc={doc} />
    </div>
  );
}
