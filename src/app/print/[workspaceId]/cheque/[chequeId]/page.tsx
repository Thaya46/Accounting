import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { amountInWords } from "@/lib/accounting/invoice-math";
import { chequeForPrint, chequeLayout, chequeOptions } from "@/lib/accounting/cheques";
import { ChequeFace, chequeFigures, LEAF } from "@/components/cheques/cheque-face";
import { PrintChequeButton } from "./print-cheque-button";

export const metadata = { title: "Print cheque" };

export default async function PrintCheque({ params, searchParams }: { params: Promise<{ workspaceId: string; chequeId: string }>; searchParams: Promise<{ bank?: string }> }) {
  const { workspaceId: ws, chequeId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const test = chequeId === "test";
  let view;
  if (test) {
    const bank = (await chequeOptions(ws)).banks.find((b) => b.id === sp.bank);
    if (!bank) notFound();
    view = {
      title: `Test print for ${bank.name}`,
      bankId: bank.id,
      layout: await chequeLayout(ws, bank.id),
      data: { date: todayInTimeZone(ctx.workspace.timeZone), payee: "Sample Supplier Private Limited", words: amountInWords("123456.50", ctx.workspace.defaultCurrency), figures: chequeFigures("123456.50"), accountPayee: true, company: ctx.workspace.companyName },
      warning: null as string | null,
    };
  } else {
    const c = await chequeForPrint(ctx, chequeId);
    if (!c) notFound();
    view = {
      title: `Cheque ${c.number} on ${c.bank.name}`,
      bankId: c.bank.id,
      layout: c.layout,
      data: { date: c.chequeDate, payee: c.payee, words: amountInWords(c.amount, ctx.workspace.defaultCurrency), figures: chequeFigures(c.amount), accountPayee: c.accountPayee, company: c.company },
      warning:
        c.status === "CANCELLED" || c.status === "BOUNCED"
          ? `This cheque is ${c.status === "CANCELLED" ? "cancelled" : "bounced"}.`
          : c.printedAt
            ? `It was printed on ${formatDate(c.printedAt.toISOString().slice(0, 10))}. Check you are not filling a second leaf for the same payment.`
            : null,
    };
  }

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: ${LEAF.width}mm ${LEAF.height}mm; margin: 0; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[203.2mm] flex-wrap items-center justify-between gap-3 px-4 print:hidden">
        <Link href={test ? `/w/${ws}/cheques/books?bank=${view.bankId}` : `/w/${ws}/cheques`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> {test ? "Back to the layout" : "Back to cheques"}
        </Link>
        <span className="text-sm font-medium">{view.title}</span>
        <PrintChequeButton workspaceId={ws} chequeId={test ? null : chequeId} />
      </div>
      <div className="mx-auto mb-4 max-w-[203.2mm] space-y-1 px-4 text-sm text-[#4b5563] print:hidden">
        {view.warning && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">{view.warning}</p>}
        <p>
          In the print dialog choose a {LEAF.width} × {LEAF.height} mm paper size (or feed the leaf in your printer&rsquo;s manual tray), with margins set to none and scaling at 100%.
          {test ? " The dashed edge and date boxes are only on test prints." : ""}{" "}
          <Link href={`/w/${ws}/cheques/books?bank=${view.bankId}`} className="text-[#0151ac] hover:underline">
            Adjust the layout
          </Link>
        </p>
      </div>
      <div className="mx-auto w-fit shadow-lg print:shadow-none">
        <ChequeFace layout={view.layout} data={view.data} outline={test} />
      </div>
    </div>
  );
}
