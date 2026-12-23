import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { copiesOf, loadForPrint, MAX_PRINT } from "@/lib/accounting/print-many";
import { InvoiceSheet } from "@/components/print/invoice-sheet";
import { VoucherSheet } from "@/components/print/voucher-sheet";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Print" };
export const maxDuration = 60;

/** Several invoices, notes, receipts or payments on one page, each starting on a new sheet. */
export default async function PrintMany({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ id?: string | string[]; copies?: string }> }) {
  const { workspaceId } = await params;
  const { id, copies } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const asked = [id ?? []].flat();
  const items = await loadForPrint(ctx, asked);
  const sheets = items.flatMap((i) =>
    "voucher" in i
      ? [<VoucherSheet key={i.id} doc={i.voucher} />]
      : copiesOf(i.invoice, copies === "all").map((copy) => <InvoiceSheet key={i.id + copy} doc={i.invoice} copy={copy} />),
  );
  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } .sheet + .sheet { break-before: page; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/billing/print`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Print several
        </Link>
        <p className="text-sm text-[#374151]">
          {items.length} {items.length === 1 ? "document" : "documents"}
          {sheets.length !== items.length && `, ${sheets.length} copies`}
          {asked.length > MAX_PRINT && ` (the first ${MAX_PRINT} chosen)`}
        </p>
        {sheets.length > 0 && <PrintButton />}
      </div>
      {sheets.length ? (
        <div className="space-y-6 print:space-y-0">
          {sheets.map((s) => (
            <div key={s.key} className="sheet">
              {s}
            </div>
          ))}
        </div>
      ) : (
        <p className="py-20 text-center text-sm text-[#374151]">Nothing to print. Go back and tick some documents.</p>
      )}
    </div>
  );
}
