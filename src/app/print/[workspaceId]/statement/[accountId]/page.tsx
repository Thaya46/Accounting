import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { generalLedger } from "@/lib/accounting/reports";
import { overdueCustomers } from "@/lib/accounting/reminders";
import { PrintButton } from "../../invoice/[transactionId]/print-button";

export const metadata = { title: "Statement of account" };

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => n2.format(Math.abs(Number(v)));
const side = (v: string, debitNormal: boolean) => (Number(v) === 0 ? "" : (Number(v) > 0) === debitNormal ? " Dr" : " Cr");
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export default async function StatementOfAccount({ params, searchParams }: { params: Promise<{ workspaceId: string; accountId: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const { workspaceId: ws, accountId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "REPORTS_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const to = sp.to && ISO.test(sp.to) ? sp.to : today;
  const from = sp.from && ISO.test(sp.from) && sp.from <= to ? sp.from : `${to.slice(0, 4)}-01-01`;
  const [ledger, account, profile, overdue] = await Promise.all([
    generalLedger(ws, accountId, from, to),
    prisma.account.findFirst({ where: { id: accountId, workspaceId: ws }, select: { name: true, address: true, gstin: true, email: true, phone: true } }),
    prisma.invoiceProfile.findUnique({ where: { workspaceId: ws } }),
    overdueCustomers(ctx),
  ]);
  if (!ledger || !account) notFound();
  const debitNormal = ledger.account.type === "ASSET" || ledger.account.type === "EXPENSE";
  const bills = overdue.customers.find((c) => c.accountId === accountId)?.bills ?? [];

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 12mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${ws}/collections`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to collections
        </Link>
        <form className="flex items-center gap-2 text-sm">
          <input type="date" name="from" defaultValue={from} aria-label="From" className="h-9 rounded-lg border px-2" />
          <input type="date" name="to" defaultValue={to} aria-label="To" className="h-9 rounded-lg border px-2" />
          <button type="submit" className="h-9 rounded-lg border bg-white px-3 font-medium hover:bg-[#f3f4f6]">
            Show
          </button>
        </form>
        <PrintButton />
      </div>
      <article className="mx-auto max-w-[210mm] bg-white p-[12mm] text-[11px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
        <header className="flex items-start justify-between gap-4 border-b-2 border-[#111827] pb-3">
          <div className="flex items-start gap-3">
            {profile?.logo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={profile.logo} alt="" className="h-14 w-auto max-w-28 object-contain" />
            )}
            <div>
              <h1 className="text-base font-bold">{ctx.workspace.companyName}</h1>
              {profile?.address && <p className="whitespace-pre-line text-[#4b5563]">{profile.address}</p>}
              {(profile?.phone || profile?.email) && <p className="text-[#4b5563]">{[profile.phone, profile.email].filter(Boolean).join(" · ")}</p>}
            </div>
          </div>
          <div className="text-right">
            <p className="text-sm font-bold tracking-wide uppercase">Statement of account</p>
            <p className="text-[#4b5563]">
              {formatDate(from)} to {formatDate(to)}
            </p>
          </div>
        </header>
        <section className="border-b py-3">
          <p className="text-[#4b5563]">To</p>
          <p className="text-sm font-semibold">{account.name}</p>
          {account.address && <p className="whitespace-pre-line text-[#4b5563]">{account.address}</p>}
          {account.gstin && <p className="text-[#4b5563]">GSTIN {account.gstin}</p>}
        </section>
        <table className="mt-3 w-full border-collapse">
          <thead>
            <tr className="bg-[#f3f4f6] text-left">
              <th className="border px-2 py-1.5 font-semibold">Date</th>
              <th className="border px-2 py-1.5 font-semibold">Particulars</th>
              <th className="border px-2 py-1.5 font-semibold">Entry</th>
              <th className="border px-2 py-1.5 text-right font-semibold">Debit (₹)</th>
              <th className="border px-2 py-1.5 text-right font-semibold">Credit (₹)</th>
              <th className="border px-2 py-1.5 text-right font-semibold">Balance (₹)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="border px-2 py-1">{formatDate(from)}</td>
              <td className="border px-2 py-1 font-medium" colSpan={4}>
                Opening balance
              </td>
              <td className="border px-2 py-1 text-right whitespace-nowrap tabular-nums">
                {num(ledger.opening)}
                {side(ledger.opening, debitNormal)}
              </td>
            </tr>
            {ledger.entries.map((e) => (
              <tr key={e.lineId}>
                <td className="border px-2 py-1 whitespace-nowrap">{formatDate(e.date)}</td>
                <td className="border px-2 py-1">{e.description}</td>
                <td className="border px-2 py-1">{e.transactionNumber ?? e.journalNumber}</td>
                <td className="border px-2 py-1 text-right tabular-nums">{Number(e.debit) ? num(e.debit) : ""}</td>
                <td className="border px-2 py-1 text-right tabular-nums">{Number(e.credit) ? num(e.credit) : ""}</td>
                <td className="border px-2 py-1 text-right whitespace-nowrap tabular-nums">
                  {num(e.balance)}
                  {side(e.balance, debitNormal)}
                </td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className="border px-2 py-1.5" colSpan={3}>
                Closing balance on {formatDate(to)}
              </td>
              <td className="border px-2 py-1.5 text-right tabular-nums">{num(ledger.totalDebit)}</td>
              <td className="border px-2 py-1.5 text-right tabular-nums">{num(ledger.totalCredit)}</td>
              <td className="border px-2 py-1.5 text-right whitespace-nowrap tabular-nums">
                {num(ledger.closing)}
                {side(ledger.closing, debitNormal)}
              </td>
            </tr>
          </tbody>
        </table>
        {to === today && bills.length > 0 && (
          <>
            <h2 className="mt-5 mb-1 text-xs font-bold tracking-wide uppercase">Overdue invoices</h2>
            <table className="w-full border-collapse">
              <thead>
                <tr className="bg-[#f3f4f6] text-left">
                  <th className="border px-2 py-1.5 font-semibold">Invoice</th>
                  <th className="border px-2 py-1.5 font-semibold">Date</th>
                  <th className="border px-2 py-1.5 font-semibold">Due</th>
                  <th className="border px-2 py-1.5 text-right font-semibold">Days late</th>
                  <th className="border px-2 py-1.5 text-right font-semibold">Amount due (₹)</th>
                </tr>
              </thead>
              <tbody>
                {bills.map((b) => (
                  <tr key={b.refNo}>
                    <td className="border px-2 py-1">{b.refNo}</td>
                    <td className="border px-2 py-1">{formatDate(b.date)}</td>
                    <td className="border px-2 py-1">{formatDate(b.dueDate)}</td>
                    <td className="border px-2 py-1 text-right tabular-nums">{b.days}</td>
                    <td className="border px-2 py-1 text-right tabular-nums">{num(b.pending)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {(profile?.bankAccount || profile?.upiId) && (
          <p className="mt-5 text-[#4b5563]">
            <span className="font-semibold text-[#111827]">Payment details: </span>
            {[profile.bankName, profile.bankAccount ? `A/c ${profile.bankAccount}` : "", profile.bankIfsc ? `IFSC ${profile.bankIfsc}` : "", profile.upiId ? `UPI ${profile.upiId}` : ""].filter(Boolean).join(" · ")}
          </p>
        )}
        <p className="mt-6 text-[#4b5563]">Please check this statement and let us know of any difference within 15 days.</p>
      </article>
    </div>
  );
}
