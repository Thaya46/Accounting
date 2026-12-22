import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { asOfPresets, periodPresets, rangeLabel, resolveAsOf, resolvePeriod } from "@/lib/dashboard/periods";
import { groupBalanceSheet, groupProfitAndLoss, groupWorkspaces, type GroupReport } from "@/lib/accounting/group-reports";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { AsOfControls, PeriodControls } from "@/components/reports/period-controls";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const metadata = { title: "Group reports" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

function csvOf(report: GroupReport, title: string, when: string): CsvRows {
  const head = ["", ...report.columns.map((c) => c.name), "Total"];
  return [
    [title],
    [when],
    [],
    head,
    ...report.sections.flatMap((s) => [[s.label], ...s.rows.map((r) => [r.name, ...r.amounts, r.total]), [`Total ${s.label.toLowerCase()}`, ...s.totals, s.total], []]),
    [report.result.name, ...report.result.amounts, report.result.total],
  ];
}

function GroupTable({ report, money }: { report: GroupReport; money: (v: string) => string }) {
  const cell = (v: string, strong = false, key?: number) => (
    <TD key={key} className={cn("tabular whitespace-nowrap text-right", strong && "font-semibold", dec(v).lt(0) && "text-destructive")}>{dec(v).isZero() ? "—" : money(v)}</TD>
  );
  return (
    <div className="overflow-x-auto">
      <Table>
        <THead>
          <TR>
            <TH className="min-w-56">Ledger</TH>
            {report.columns.map((c) => (
              <TH key={c.id} className="text-right">
                <span className="block">{c.name}</span>
                <span className="block font-mono text-[11px] font-normal text-muted-foreground">{c.code}</span>
              </TH>
            ))}
            <TH className="text-right">Total</TH>
          </TR>
        </THead>
        <TBody>
          {report.sections.map((s) => (
            <SectionRows key={s.key} label={s.label} columns={report.columns.length}>
              {s.rows.map((r) => (
                <TR key={r.name}>
                  <TD className="pl-6">{r.name}</TD>
                  {r.amounts.map((a, i) => cell(a, false, i))}
                  {cell(r.total, true)}
                </TR>
              ))}
              {s.rows.length === 0 && (
                <TR>
                  <TD className="pl-6 text-muted-foreground" colSpan={report.columns.length + 2}>
                    Nothing here.
                  </TD>
                </TR>
              )}
              <TR className="bg-muted/30">
                <TD className="font-medium">Total {s.label.toLowerCase()}</TD>
                {s.totals.map((a, i) => cell(a, true, i))}
                {cell(s.total, true)}
              </TR>
            </SectionRows>
          ))}
          <TR className="border-t-2">
            <TD className="font-semibold">{report.result.name}</TD>
            {report.result.amounts.map((a, i) => cell(a, true, i))}
            {cell(report.result.total, true)}
          </TR>
        </TBody>
      </Table>
    </div>
  );
}

function SectionRows({ label, columns, children }: { label: string; columns: number; children: React.ReactNode }) {
  return (
    <>
      <TR>
        <TD colSpan={columns + 2} className="pt-5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </TD>
      </TR>
      {children}
    </>
  );
}

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Search }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const sp = await searchParams;
  const view = one(sp.view) === "balance-sheet" ? "balance-sheet" : "profit-and-loss";
  const today = todayInTimeZone(ws.timeZone);
  const base = `/w/${ws.id}/reports/group`;
  const money = (v: string) => formatMoney(v, ws.defaultCurrency, { decimals: true });
  const { included, otherCurrency } = await groupWorkspaces(ctx.user.id, ws.defaultCurrency);

  const tabs = (
    <div className="mb-4 flex flex-wrap gap-2 print:hidden">
      {(
        [
          ["profit-and-loss", "Profit and loss"],
          ["balance-sheet", "Balance sheet"],
        ] as const
      ).map(([key, label]) => (
        <Link key={key} href={key === "profit-and-loss" ? base : `${base}?view=${key}`} className={buttonVariants({ variant: view === key ? "default" : "outline", size: "sm" })} aria-current={view === key ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </div>
  );

  const notes = (
    <div className="mt-4 space-y-1 text-xs text-muted-foreground">
      <p>
        Ledgers with the same name are added together on one row. Amounts between these businesses aren&apos;t taken out: a loan from one to another shows as an asset in one and a
        liability in the other, and a sale between them is income in one and an expense in the other.
      </p>
      {otherCurrency.length > 0 && (
        <p>
          Left out because their books are in another currency: {otherCurrency.map((w) => `${w.name} (${w.currency})`).join(", ")}. Open the group report from one of them to see those
          together.
        </p>
      )}
    </div>
  );

  const header = (actions?: React.ReactNode) => (
    <PageHeader
      title="Group reports"
      description={`Every business you can see reports of, side by side with a total: ${included.length} workspace${included.length === 1 ? "" : "s"} in ${ws.defaultCurrency}.`}
      actions={actions}
    />
  );

  if (included.length < 2) {
    return (
      <>
        {header()}
        <Alert variant="info">
          You can see the reports of only {included.length === 1 ? "this workspace" : "no workspace"} in {ws.defaultCurrency}. A group report needs two or more: ask an administrator of
          each business to give you a role with View Reports.
        </Alert>
        {notes}
      </>
    );
  }

  if (view === "balance-sheet") {
    const asOf = resolveAsOf({ asOf: one(sp.asOf) }, today, ws.fyStartMonth);
    const report = await groupBalanceSheet(included, asOf.asOf);
    const when = `As of ${formatDate(asOf.asOf)}`;
    const unbalanced = included.filter((_, i) => !report.balanced[i]);
    return (
      <>
        {header(<ReportActions filename={`group-balance-sheet-${asOf.asOf}.csv`} rows={csvOf(report, "Group balance sheet", when)} />)}
        {tabs}
        <AsOfControls basePath={base} current={asOf} presets={asOfPresets(today, ws.fyStartMonth)} keep={{ view }} className="mb-6" />
        {unbalanced.length > 0 && (
          <Alert variant="warning" className="mb-6">
            The balance sheet of {unbalanced.map((w) => w.name).join(", ")} doesn&apos;t balance on {formatDate(asOf.asOf)}, so the total may be off.
          </Alert>
        )}
        <Card>
          <CardHeader>
            <CardTitle>Balance sheet</CardTitle>
            <CardDescription>{when}. Each business&apos;s profit and loss account is shown under capital and reserves, as on its own balance sheet.</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <GroupTable report={report} money={money} />
          </CardContent>
        </Card>
        {notes}
      </>
    );
  }

  const period = resolvePeriod({ period: one(sp.period), from: one(sp.from), to: one(sp.to) }, today, ws.fyStartMonth);
  const report = await groupProfitAndLoss(included, period.from, period.to);
  const when = `For the period ${rangeLabel(period.from, period.to)}`;
  return (
    <>
      {header(<ReportActions filename={`group-profit-and-loss-${period.from}-to-${period.to}.csv`} rows={csvOf(report, "Group profit and loss", when)} />)}
      {tabs}
      <PeriodControls basePath={base} current={period} presets={periodPresets(today, ws.fyStartMonth)} className="mb-6" />
      <Card>
        <CardHeader>
          <CardTitle>Profit and loss</CardTitle>
          <CardDescription>{when}. With stock items, opening stock is an expense and closing stock is taken off, as on each business&apos;s own statement.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <GroupTable report={report} money={money} />
        </CardContent>
      </Card>
      {notes}
    </>
  );
}
