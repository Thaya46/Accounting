import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/guards";
import { financialYearFor, formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { taxSchedule } from "@/lib/accounting/fixed-assets";
import { Alert } from "@/components/ui/feedback";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { ReportFrame } from "@/components/reports/statement";
import { Chips } from "../parts";

export const metadata = { title: "Income tax blocks" };

export default async function TaxBlocks({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "ACCOUNTS_MANAGE"]);
  const now = financialYearFor(todayInTimeZone(ctx.workspace.timeZone), ctx.workspace.fyStartMonth).startYear;
  const asked = Number((await searchParams).fy);
  const v = await taxSchedule(ctx, Number.isInteger(asked) && asked > 1990 && asked <= now ? asked : now);
  const money = (x: string) => (dec(x).isZero() ? "–" : formatMoney(x, ctx.workspace.defaultCurrency, { decimals: true }));
  const company = ctx.workspace.companyName || ctx.workspace.name;
  const gains = v.blocks.filter((b) => dec(b.gain).gt(0) || dec(b.loss).gt(0));
  const csv: CsvRows = [
    ["Depreciation for income tax, by block", company],
    ["Year", v.fy.label],
    [],
    ["Rate %", "Assets", "Opening value", "Added, used 180 days or more", "Added, used under 180 days", "Sold for", "Depreciation", "Closing value", "Short-term gain", "Short-term loss"],
    ...v.blocks.map((b) => [b.rate, b.assets, b.opening, b.additionsFull, b.additionsHalf, b.sales, b.depreciation, b.closing, b.gain, b.loss]),
    ["Total", "", v.total.opening, v.total.additionsFull, v.total.additionsHalf, v.total.sales, v.total.depreciation, v.total.closing],
  ];
  return (
    <ReportFrame
      workspaceId={ws}
      title="Income tax blocks"
      description="Depreciation for the tax return, on the written-down value of each block of assets. It is separate from the books."
      companyName={company}
      periodLabel={`Tax year ${v.fy.label.replace("FY ", "")}`}
      timeZone={ctx.workspace.timeZone}
      backHref={`/w/${ws}/assets`}
      backLabel="Fixed assets"
      note="Worked out from the fixed asset register."
      actions={<ReportActions rows={csv} filename={`${ctx.workspace.code}-tax-depreciation-${v.fy.label.replace(/\s+/g, "-")}`} />}
      controls={
        <div className="space-y-3 print:hidden">
          <Chips label="Year" items={v.years.map((y) => ({ key: y.from, text: y.label, to: `/w/${ws}/assets/tax?fy=${y.startYear}`, on: y.from === v.fy.from }))} />
          {v.withoutRate.length > 0 && (
            <Alert variant="warning">
              {v.withoutRate.length === 1 ? "One asset has" : `${v.withoutRate.length} assets have`} no income tax rate, so {v.withoutRate.length === 1 ? "it is" : "they are"} left out:{" "}
              {v.withoutRate.slice(0, 6).map((a, i) => (
                <span key={a.id}>
                  {i > 0 && ", "}
                  <Link href={`/w/${ws}/assets/${a.id}/edit`} className="font-medium underline">
                    {a.name}
                  </Link>
                </span>
              ))}
              {v.withoutRate.length > 6 && " and more"}.
            </Alert>
          )}
        </div>
      }
    >
      {v.blocks.length === 0 ? (
        <p className="px-6 py-10 text-center text-sm text-muted-foreground">No assets with an income tax rate in this year.</p>
      ) : (
        <Table>
          <THead>
            <TR>
              <TH className="pl-6">Block</TH>
              <TH className="text-right">Opening value</TH>
              <TH className="text-right">Added, 180 days or more</TH>
              <TH className="text-right">Added, under 180 days</TH>
              <TH className="text-right">Sold for</TH>
              <TH className="text-right">Depreciation</TH>
              <TH className="pr-6 text-right">Closing value</TH>
            </TR>
          </THead>
          <TBody>
            {v.blocks.map((b) => (
              <TR key={b.rate}>
                <TD className="pl-6">
                  <span className="font-medium">{b.rate}%</span>
                  <p className="text-xs text-muted-foreground">
                    {b.assets} {b.assets === 1 ? "asset" : "assets"}
                  </p>
                </TD>
                {[b.opening, b.additionsFull, b.additionsHalf, b.sales, b.depreciation].map((x, i) => (
                  <TD key={i} className="text-right tabular">
                    {money(x)}
                  </TD>
                ))}
                <TD className="pr-6 text-right font-medium tabular">{money(b.closing)}</TD>
              </TR>
            ))}
          </TBody>
          <TFoot>
            <TR>
              <TD className="pl-6 font-semibold">Total</TD>
              {[v.total.opening, v.total.additionsFull, v.total.additionsHalf, v.total.sales, v.total.depreciation].map((x, i) => (
                <TD key={i} className="text-right font-semibold tabular">
                  {money(x)}
                </TD>
              ))}
              <TD className="pr-6 text-right font-semibold tabular">{money(v.total.closing)}</TD>
            </TR>
          </TFoot>
        </Table>
      )}
      <div className="space-y-1 border-t px-6 py-4 text-xs text-muted-foreground">
        {gains.map((b) => (
          <p key={b.rate} className="text-foreground">
            The {b.rate}% block {dec(b.gain).gt(0) ? `was sold for ${money(b.gain)} more than its value: a short-term capital gain.` : `has no assets left and ${money(b.loss)} of value: a short-term capital loss.`}
          </p>
        ))}
        <p>Assets bought in the year and used for less than 180 days, counted up to {formatDate(v.fy.to)}, get half the rate. Additional depreciation on new machinery and blocks under a concessional tax regime aren&apos;t worked out here.</p>
      </div>
    </ReportFrame>
  );
}
