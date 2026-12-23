import { requireWorkspace } from "@/lib/auth/guards";
import { financialYearFor, formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { assetSchedule, type ScheduleRow } from "@/lib/accounting/fixed-assets";
import { Alert } from "@/components/ui/feedback";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { ReportFrame } from "@/components/reports/statement";
import { Chips } from "../parts";

export const metadata = { title: "Fixed asset note" };

export default async function AssetNote({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "ACCOUNTS_MANAGE"]);
  const now = financialYearFor(todayInTimeZone(ctx.workspace.timeZone), ctx.workspace.fyStartMonth).startYear;
  const asked = Number((await searchParams).fy);
  const v = await assetSchedule(ctx, Number.isInteger(asked) && asked > 1990 && asked <= now ? asked : now);
  const base = `/w/${ws}/assets/schedule`;
  const n = (x: string) => (dec(x).isZero() ? "–" : formatMoney(x, ctx.workspace.defaultCurrency, { decimals: true }).replace(/^[^\d-]+/, ""));
  const cells = (r: ScheduleRow) => [r.gross.opening, r.gross.additions, r.gross.disposals, r.gross.closing, r.depreciation.opening, r.depreciation.year, r.depreciation.disposals, r.depreciation.closing, r.net.closing, r.net.opening];
  const company = ctx.workspace.companyName || ctx.workspace.name;
  const csv: CsvRows = [
    ["Property, plant and equipment", company],
    ["Year", v.fy.label],
    [],
    ["Ledger", "Cost: opening", "Additions", "Disposals", "Cost: closing", "Depreciation: opening", "For the year", "On disposals", "Depreciation: closing", `Net, ${v.fy.to}`, "Net, opening"],
    ...[...v.rows, v.total].map((r) => [r.name, ...cells(r)]),
  ];
  return (
    <ReportFrame
      workspaceId={ws}
      title="Fixed asset note"
      description="Property, plant and equipment for the notes to the balance sheet: cost, depreciation and net value of each ledger."
      companyName={company}
      periodLabel={`${formatDate(v.fy.from)} to ${formatDate(v.fy.to)}`}
      timeZone={ctx.workspace.timeZone}
      backHref={`/w/${ws}/assets`}
      backLabel="Fixed assets"
      note="Worked out from the fixed asset register."
      actions={<ReportActions rows={csv} filename={`${ctx.workspace.code}-fixed-asset-note-${v.fy.label.replace(/\s+/g, "-")}`} />}
      controls={
        <div className="space-y-3 print:hidden">
          <Chips label="Year" items={v.years.map((y) => ({ key: y.from, text: y.label, to: `${base}?fy=${y.startYear}`, on: y.from === v.fy.from }))} />
          {v.basis === "LEDGER" && <Alert variant="info">Year-end depreciation is booked ledger by ledger now, so the figures here are what the register works out, not what is in the books.</Alert>}
          {v.basis === "ASSET" && v.estimated > 0 && (
            <Alert variant="info">
              Depreciation for {v.fy.label} isn&apos;t booked yet on {v.estimated} {v.estimated === 1 ? "asset" : "assets"}: this shows what a full year will carry.
            </Alert>
          )}
        </div>
      }
    >
      {v.rows.length === 0 ? (
        <p className="px-6 py-10 text-center text-sm text-muted-foreground">No assets in the register for this year.</p>
      ) : (
        <>
          <Table className="text-xs">
            <THead>
              <TR>
                <TH className="pl-6" rowSpan={2}>
                  Ledger
                </TH>
                <TH className="border-l text-center" colSpan={4}>
                  Cost
                </TH>
                <TH className="border-l text-center" colSpan={4}>
                  Depreciation
                </TH>
                <TH className="border-l pr-6 text-center" colSpan={2}>
                  Net value
                </TH>
              </TR>
              <TR>
                {["Opening", "Added", "Sold", "Closing", "Opening", "For the year", "On sales", "Closing", formatDate(v.fy.to), "Opening"].map((h, i) => (
                  <TH key={i} className={`text-right ${[0, 4, 8].includes(i) ? "border-l" : ""} ${i === 9 ? "pr-6" : ""}`}>
                    {h}
                  </TH>
                ))}
              </TR>
            </THead>
            <TBody>
              {v.rows.map((r) => (
                <TR key={r.name}>
                  <TD className="pl-6 font-medium">{r.name}</TD>
                  {cells(r).map((c, i) => (
                    <TD key={i} className={`text-right tabular ${[0, 4, 8].includes(i) ? "border-l" : ""} ${i === 9 ? "pr-6" : ""} ${i === 8 ? "font-medium" : ""}`}>
                      {n(c)}
                    </TD>
                  ))}
                </TR>
              ))}
            </TBody>
            <TFoot>
              <TR>
                <TD className="pl-6 font-semibold">Total</TD>
                {cells(v.total).map((c, i) => (
                  <TD key={i} className={`text-right font-semibold tabular ${[0, 4, 8].includes(i) ? "border-l" : ""} ${i === 9 ? "pr-6" : ""}`}>
                    {n(c)}
                  </TD>
                ))}
              </TR>
            </TFoot>
          </Table>
          {v.differing.length > 0 && (
            <div className="space-y-1 border-t px-6 py-4 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">To explain in the notes: these differ from Schedule II</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {v.differing.map((d) => (
                  <li key={d.code}>
                    {d.name} ({d.code}): {[d.schedule !== null && `useful life ${d.life} years, against ${d.schedule}`, d.residual && "residual value above 5% of cost"].filter(Boolean).join("; ")}.
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </ReportFrame>
  );
}
