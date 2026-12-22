import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, money2 } from "@/lib/money";
import { states } from "@/lib/accounting/gst-india";
import { amountInWords, UQC } from "@/lib/accounting/invoice-math";
import { dueBack, GOODS_LABEL, type GoodsType } from "@/lib/accounting/job-work";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Job work challan" };

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: { toString(): string }) => n2.format(Number(v.toString()));
const qty = (v: { toString(): string }) => String(Number(v.toString()));
const COPIES = ["Original for the job worker", "Duplicate for the job worker — to come back with the goods", "Triplicate for the sender"];

/** Delivery challan for goods sent for job work (rules 45 and 55): not a tax invoice, as no supply takes place. */
export default async function JobChallanPrint({ params }: { params: Promise<{ workspaceId: string; challanId: string }> }) {
  const { workspaceId, challanId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const c = await prisma.stockJournal.findFirst({
    where: { id: challanId, workspaceId, kind: "JOB_OUT" },
    include: { party: true, lines: { where: { quantity: { gt: 0 } }, include: { item: true }, orderBy: { lineNo: "asc" } } },
  });
  if (!c || !c.party) notFound();
  const party = c.party;
  const [profile, reg] = await Promise.all([
    prisma.invoiceProfile.findUnique({ where: { workspaceId } }),
    c.gstRegistrationId
      ? prisma.gstRegistration.findFirst({ where: { id: c.gstRegistrationId, workspaceId } })
      : prisma.gstRegistration.findFirst({ where: { workspaceId }, orderBy: { legalName: "asc" } }),
  ]);
  const ourState = reg?.gstin.slice(0, 2) ?? profile?.stateCode ?? null;
  const theirState = party.gstin?.slice(0, 2) ?? party.state ?? null;
  const interstate = Boolean(ourState && theirState && ourState !== theirState);
  const total = c.lines.reduce((s, l) => s.plus(dec(l.value)), dec(0));
  const goodsType = (c.goodsType === "CAPITAL" ? "CAPITAL" : "INPUTS") as GoodsType;
  const date = isoDate(c.date);
  const name = reg?.legalName ?? ctx.workspace.companyName;
  const th = "px-1.5 py-1.5 font-semibold";

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/inventory/job-work/${c.id}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to the challan
        </Link>
        <PrintButton />
      </div>

      {COPIES.map((copy, n) => (
        <article key={copy} className={`relative mx-auto max-w-[210mm] bg-white p-[10mm] text-[11px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none ${n ? "mt-6 break-before-page print:mt-0" : ""}`}>
          {c.status !== "POSTED" && (
            <p className="pointer-events-none absolute top-1/3 left-1/2 -translate-x-1/2 -rotate-12 rounded-lg border-4 border-red-600/40 px-6 py-2 text-4xl font-bold tracking-wide text-red-600/40 uppercase">Cancelled</p>
          )}
          <p className="mb-2 text-right text-[9px] font-semibold tracking-wider text-[#6b7280] uppercase">{copy}</p>
          <header className="flex items-start justify-between gap-6 border-b-2 border-[#0151ac] pb-4">
            <div className="min-w-0 space-y-0.5">
              <h1 className="text-lg font-bold text-[#0151ac]">{name}</h1>
              {profile?.address && <p className="whitespace-pre-line text-[#374151]">{profile.address}</p>}
              <p className="text-[#374151]">{[ourState && states[ourState] && `State: ${states[ourState]} (${ourState})`, profile?.phone && `Phone: ${profile.phone}`].filter(Boolean).join(" · ")}</p>
              {reg?.gstin && <p className="font-semibold">GSTIN: {reg.gstin}</p>}
            </div>
            <div className="shrink-0 text-right">
              <h2 className="text-xl font-bold tracking-wide uppercase">Delivery challan</h2>
              <p className="text-[#374151]">For job work · Rule 55 of the CGST Rules</p>
            </div>
          </header>

          <section className="grid grid-cols-2 border-b border-[#d1d5db]">
            <div className="space-y-0.5 border-r border-[#d1d5db] py-3 pr-4">
              <p className="text-[10px] font-semibold tracking-wider text-[#6b7280] uppercase">Job worker (consignee)</p>
              <p className="text-[13px] font-semibold">{party.name}</p>
              {party.address && <p className="whitespace-pre-line text-[#374151]">{party.address}</p>}
              {theirState && states[theirState] && <p className="text-[#374151]">State: {states[theirState]} ({theirState})</p>}
              <p className="font-semibold">{party.gstin ? `GSTIN: ${party.gstin}` : "Unregistered"}</p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1 py-3 pl-4">
              <Meta label="Challan no." value={c.number} strong />
              <Meta label="Date" value={formatDate(date)} />
              <Meta label="Goods" value={GOODS_LABEL[goodsType]} />
              {c.natureOfJob && <Meta label="Job work" value={c.natureOfJob} />}
              <Meta label="To come back by" value={formatDate(dueBack(date, goodsType))} />
              {interstate && theirState && states[theirState] && <Meta label="Place of supply" value={`${states[theirState]} (${theirState})`} />}
            </dl>
          </section>

          <table className="mt-3 w-full border-collapse text-right">
            <thead className="bg-[#eef3fb] text-[10px] text-[#374151]">
              <tr className="border-y border-[#d1d5db]">
                <th className={`${th} w-6 text-left`}>#</th>
                <th className={`${th} text-left`}>Description of goods</th>
                <th className={`${th} text-left`}>HSN</th>
                <th className={th}>Quantity</th>
                <th className={th}>Taxable value</th>
                <th className={th}>GST rate</th>
              </tr>
            </thead>
            <tbody>
              {c.lines.map((l, i) => (
                <tr key={l.id} className="border-b border-[#e5e7eb] align-top">
                  <td className="px-1.5 py-1.5 text-left text-[#6b7280]">{i + 1}</td>
                  <td className="px-1.5 py-1.5 text-left">{l.item.name}</td>
                  <td className="px-1.5 py-1.5 text-left font-mono text-[10px]">{l.item.hsnCode ?? ""}</td>
                  <td className="px-1.5 py-1.5 whitespace-nowrap tabular-nums">
                    {qty(l.quantity)} <span className="text-[#6b7280]" title={UQC[l.item.unit]}>{l.item.unit}</span>
                  </td>
                  <td className="px-1.5 py-1.5 tabular-nums">{num(money2(l.value ?? 0))}</td>
                  <td className="px-1.5 py-1.5 tabular-nums">{qty(l.item.gstRate)}%</td>
                </tr>
              ))}
              <tr className="border-b-2 border-[#111827] font-bold">
                <td colSpan={4} className="px-1.5 py-1.5 text-left">Total value</td>
                <td className="px-1.5 py-1.5 tabular-nums">{num(money2(total))}</td>
                <td />
              </tr>
            </tbody>
          </table>

          <section className="space-y-2 border-b border-[#d1d5db] py-3">
            <p>
              <span className="font-semibold">Value in words: </span>
              {amountInWords(money2(total), ctx.workspace.defaultCurrency)}
            </p>
            <p className="text-[#374151]">
              Goods sent for job work under section 143 of the CGST Act, 2017. This is not a supply, so no tax is charged. The {goodsType === "CAPITAL" ? "capital goods are" : "inputs are"} to be returned, or supplied from the job worker&apos;s premises, by {formatDate(dueBack(date, goodsType))}.
            </p>
            {c.narration && <p className="whitespace-pre-line text-[#374151]">{c.narration}</p>}
          </section>

          <footer className="grid grid-cols-2 gap-6 pt-3">
            <div className="flex flex-col justify-end">
              <div className="mt-12 w-56 border-t border-[#9ca3af] pt-1 text-[#6b7280]">Received in good condition by the job worker</div>
            </div>
            <div className="flex flex-col items-end text-right">
              <p className="font-semibold">For {name}</p>
              <div className="mt-12 w-56 border-t border-[#9ca3af] pt-1">
                {profile?.signatory && <p className="font-medium">{profile.signatory}</p>}
                <p className="text-[#6b7280]">Authorised signatory</p>
              </div>
            </div>
          </footer>
        </article>
      ))}
    </div>
  );
}

function Meta({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <>
      <dt className="text-[#6b7280]">{label}</dt>
      <dd className={strong ? "font-semibold" : undefined}>{value}</dd>
    </>
  );
}
