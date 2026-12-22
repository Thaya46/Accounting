import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { periodPresets, resolvePeriod } from "@/lib/dashboard/periods";
import { ratioAnalysis, type RatioValue } from "@/lib/accounting/ratios";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PeriodControls } from "@/components/reports/period-controls";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { cn } from "@/lib/utils";

export const metadata = { title: "Ratio analysis" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

const UNIT: Record<RatioValue["unit"], (v: string) => string> = {
  ratio: (v) => `${v} : 1`,
  percent: (v) => `${v}%`,
  days: (v) => `${v} days`,
  times: (v) => `${v} times`,
};

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Search }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const sp = await searchParams;
  const today = todayInTimeZone(ws.timeZone);
  const period = resolvePeriod({ period: one(sp.period), from: one(sp.from), to: one(sp.to) }, today, ws.fyStartMonth);
  const data = await ratioAnalysis(ws.id, period.from, period.to, today);
  const money = (v: string) => formatMoney(v, ws.defaultCurrency, { decimals: true });
  const base = `/w/${ws.id}`;
  const range = `from=${period.from}&to=${period.to}`;
  const asOf = `asOf=${period.to}`;
  const b = data.balances;
  const t = data.trading;

  const balances: { label: string; value: string; note?: string; href: string }[] = [
    { label: "Working capital", value: b.workingCapital, note: `Current assets ${money(b.currentAssets)} less current liabilities ${money(b.currentLiabilities)}`, href: `${base}/reports/balance-sheet?${asOf}` },
    { label: "Cash-in-hand", value: b.cash, href: `${base}/reports/balance-sheet?${asOf}` },
    { label: "Bank accounts", value: b.bank, href: `${base}/reports/balance-sheet?${asOf}` },
    { label: "Bank OD", value: b.bankOd, href: `${base}/reports/balance-sheet?${asOf}` },
    { label: "Sundry debtors", value: b.debtors, href: `${base}/reports/bills-receivable?${asOf}` },
    { label: "Sundry creditors", value: b.creditors, href: `${base}/reports/bills-payable?${asOf}` },
    { label: "Sales", value: t.sales, href: `${base}/reports/sales-register?${range}` },
    { label: "Purchases", value: t.purchases, href: `${base}/reports/purchase-register?${range}` },
    { label: "Stock-in-hand", value: b.stock, href: `${base}/inventory?${range}` },
    { label: dec(t.grossProfit).lt(0) ? "Gross loss" : "Gross profit", value: dec(t.grossProfit).abs().toFixed(2), href: `${base}/reports/tally-pl?${range}` },
    { label: dec(t.netProfit).lt(0) ? "Net loss" : "Net profit", value: dec(t.netProfit).abs().toFixed(2), href: `${base}/reports/tally-pl?${range}` },
    { label: "Loans", value: b.loans, href: `${base}/reports/balance-sheet?${asOf}` },
    { label: "Capital, reserves and profit", value: b.equity, href: `${base}/reports/balance-sheet?${asOf}` },
  ];

  const csv: CsvRows = [
    ["Ratio analysis", ws.companyName || ws.name],
    ["Period", `${period.from} to ${period.to}`],
    [],
    ["Main balances", "Amount"],
    ...balances.map((r) => [r.label, r.value]),
    [],
    ["Ratio", "Value", "Unit", "Formula"],
    ...data.ratios.map((r) => [r.label, r.value ?? "", r.unit, r.formula]),
  ];

  return (
    <>
      <PageHeader
        title="Ratio analysis"
        description={`How ${ws.companyName || ws.name} stands: liquidity, profitability and how fast money comes in and goes out. Balances are as of ${formatDate(period.to)}; sales and profit are for ${period.label}.`}
        actions={<ReportActions filename={`ratio-analysis-${period.from}-to-${period.to}.csv`} rows={csv} />}
      />
      <PeriodControls basePath={`${base}/reports/ratios`} current={period} presets={periodPresets(today, ws.fyStartMonth)} className="mb-6" />
      {!data.balanced && (
        <Alert variant="warning" className="mb-6">
          The balance sheet on {formatDate(period.to)} doesn&apos;t balance, so some figures here may be off.
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Main balances</CardTitle>
            <CardDescription>Open one to see what makes it up.</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y">
              {balances.map((r) => (
                <li key={r.label}>
                  <Link href={r.href} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{r.label}</span>
                      {r.note && <span className="block text-xs text-muted-foreground">{r.note}</span>}
                    </span>
                    <span className={cn("tabular text-sm font-semibold", dec(r.value).lt(0) && "text-destructive")}>{money(r.value)}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground print:hidden" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Ratios</CardTitle>
            <CardDescription>
              Debtor and creditor days count {data.days} days, {formatDate(period.from)} to {formatDate(data.daysTo)}
              {data.daysTo < period.to ? " (the period so far)" : ""}.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y">
              {data.ratios.map((r) => (
                <li key={r.key} className="flex items-start gap-3 px-5 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{r.label}</span>
                    <span className="block text-xs text-muted-foreground">{r.formula}</span>
                  </span>
                  <span className="text-right">
                    {r.value === null ? (
                      <span className="block max-w-56 text-xs text-muted-foreground">{r.reason ?? "Not available"}</span>
                    ) : (
                      <span className={cn("tabular text-sm font-semibold", dec(r.value).lt(0) && "text-destructive")}>{UNIT[r.unit](r.value)}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
