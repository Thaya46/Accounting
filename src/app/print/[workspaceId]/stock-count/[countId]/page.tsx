import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { getCount } from "@/lib/accounting/stock-count";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Stock count sheet" };
const QTY = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

/** The sheet to count on paper. `?books=1` prints what the books say too; once booked it shows both. */
export default async function CountSheet({ params, searchParams }: { params: Promise<{ workspaceId: string; countId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { workspaceId, countId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const c = await getCount(workspaceId, countId, ctx.workspace.fyStartMonth);
  if (!c) notFound();
  const done = c.status === "BOOKED";
  const books = done || (await searchParams).books === "1";
  const here = `/print/${workspaceId}/stock-count/${countId}`;
  const th = "px-2 py-1.5 font-semibold";
  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } tr { break-inside: avoid; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/inventory/counts/${countId}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to the count
        </Link>
        <div className="flex items-center gap-4">
          {!done && (
            <Link href={books ? here : `${here}?books=1`} className="text-sm font-medium text-[#0151ac] hover:underline">
              {books ? "Leave out what the books say" : "Show what the books say"}
            </Link>
          )}
          <PrintButton />
        </div>
      </div>
      <article className="mx-auto max-w-[210mm] bg-white p-[10mm] text-[12px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
        <header className="mb-4 flex items-start justify-between gap-6 border-b-2 border-[#0151ac] pb-3">
          <div>
            <h1 className="text-lg font-bold text-[#0151ac]">{ctx.workspace.companyName || ctx.workspace.name}</h1>
            <p>
              {c.godown.name} · {formatDate(c.date)}
            </p>
          </div>
          <div className="text-right">
            <h2 className="text-lg font-bold">Stock count</h2>
            <p>{c.number}</p>
          </div>
        </header>
        <table className="w-full border-collapse text-left">
          <thead className="bg-[#eef3fb] text-[11px]">
            <tr className="border-y border-[#d1d5db]">
              <th className={`${th} w-8`}>#</th>
              <th className={th}>Item</th>
              <th className={th}>Code</th>
              <th className={th}>Batch</th>
              {books && <th className={`${th} text-right`}>Books</th>}
              <th className={`${th} w-28 text-right`}>Found</th>
              <th className={`${th} w-14`}>Unit</th>
              <th className={`${th} w-36`}>Note</th>
            </tr>
          </thead>
          <tbody>
            {c.lines.map((l, i) => (
              <tr key={l.id} className="border-b border-[#d1d5db] align-top">
                <td className="px-2 py-2 text-[#6b7280]">{i + 1}</td>
                <td className="px-2 py-2 font-medium">
                  {l.name}
                  {l.serial && <span className="block text-[10px] font-normal text-[#6b7280]">{l.serials.length ? l.serials.join(", ") : "By serial number: write each one"}</span>}
                </td>
                <td className="px-2 py-2 font-mono text-[10px]">{l.code ?? l.barcode ?? ""}</td>
                <td className="px-2 py-2">
                  {l.batch?.number}
                  {l.batch?.expiry && <span className="block text-[10px] text-[#6b7280]">exp. {formatDate(l.batch.expiry)}</span>}
                </td>
                {books && <td className="px-2 py-2 text-right tabular-nums">{QTY.format(Number(l.book))}</td>}
                <td className="border-x border-[#d1d5db] px-2 py-2 text-right tabular-nums">{l.counted === null ? "" : QTY.format(Number(l.counted))}</td>
                <td className="px-2 py-2">{l.unit}</td>
                <td className="px-2 py-2">{l.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <footer className="mt-10 grid grid-cols-2 gap-10 text-[#374151]">
          <p className="border-t border-[#9ca3af] pt-1">Counted by</p>
          <p className="border-t border-[#9ca3af] pt-1">Checked by</p>
        </footer>
      </article>
    </div>
  );
}
