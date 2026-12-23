import Link from "next/link";
import { ArrowLeft, BarChart3 } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { registerMonths } from "@/lib/accounting/registers";
import { isSalesView, SALES_VIEWS, saleDocuments, saleLines, salesBy, type SalesRow, type SalesView } from "@/lib/accounting/sales-analysis";
import { periodPresets, resolvePeriod } from "@/lib/dashboard/periods";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { PeriodControls } from "@/components/reports/period-controls";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";

export const metadata = { title: "Sales and profit" };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
/** What opening a row shows: an item's customers, a customer's items, a group's items. */
const INSIDE: Record<SalesView, SalesView> = { item: "customer", customer: "item", group: "item" };
const HEAD: Record<SalesView, string> = { item: "Item", group: "Stock group", customer: "Customer" };
const DOCUMENTS = 300;

export default async function SalesAnalysis({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Search> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const today = todayInTimeZone(ws.timeZone);
  const period = resolvePeriod({ period: one(sp.period), from: one(sp.from), to: one(sp.to) }, today, ws.fyStartMonth);
  const asked = one(sp.by);
  const by: SalesView = isSalesView(asked) ? asked : "item";
  const show = one(sp.show);
  const basePath = `/w/${ws.id}/reports/sales-analysis`;
  const href = (extra: Record<string, string>) => {
    const q = new URLSearchParams({ by, period: period.preset, ...(period.preset === "custom" ? { from: period.from, to: period.to } : {}), ...extra });
    return `${basePath}?${q}`;
  };
  const money = (v: string) => formatMoney(v, ws.defaultCurrency, { decimals: true });

  const [lines, register] = await Promise.all([saleLines(ws.id, period.from, period.to), registerMonths(ws.id, "sales", period.from, period.to)]);
  const all = salesBy(lines, by);
  const picked = show ? all.rows.find((r) => r.key === show) : undefined;
  const mine = picked ? lines.filter((l) => (by === "item" ? l.itemKey : by === "group" ? l.groupKey : l.customerKey) === picked.key) : lines;
  const inside = INSIDE[by];
  const shown = picked ? salesBy(mine, inside) : all;
  const view = picked ? inside : by;
  const documents = picked ? saleDocuments(mine) : [];
  const difference = dec(all.total.sales).minus(register.total);
  const title = picked ? picked.name : "Sales and profit";

  const csv: CsvRows = [
    [picked ? `Sales and profit: ${picked.name}` : `Sales and profit by ${HEAD[by].toLowerCase()}`, ws.companyName || ws.name],
    ["Period", `${period.from} to ${period.to}`],
    [],
    [HEAD[view], ...(view === "item" ? ["Quantity", "Unit"] : []), "Sales before GST", "Cost of goods", "Profit", "Margin %"],
    ...shown.rows.map((r) => [r.name, ...(view === "item" ? [r.qty ?? "", r.unit ?? ""] : []), r.sales, r.cost ?? "", r.profit, r.margin ?? ""]),
    ["Total", ...(view === "item" ? ["", ""] : []), shown.total.sales, shown.total.cost ?? "", shown.total.profit, shown.total.margin ?? ""],
  ];

  return (
    <>
      <PageHeader
        title={title}
        description={picked ? `${SALES_VIEWS[by]}, ${formatDate(period.from)} to ${formatDate(period.to)}` : "What you sold, what the goods cost, and what you made on it, before GST and less credit notes."}
        actions={<ReportActions filename={`sales-and-profit-${view}-${period.from}-to-${period.to}.csv`} rows={csv} />}
      />
      {picked ? (
        <Button asChild variant="outline" size="sm" className="mb-4 print:hidden">
          <Link href={href({})}>
            <ArrowLeft /> All {SALES_VIEWS[by].toLowerCase()}
          </Link>
        </Button>
      ) : (
        <>
          <PeriodControls basePath={basePath} current={period} presets={periodPresets(today, ws.fyStartMonth)} keep={{ by }} className="mb-4" />
          <nav aria-label="Group by" className="mb-4 inline-flex rounded-lg bg-muted p-1 print:hidden">
            {(Object.keys(SALES_VIEWS) as SalesView[]).map((v) => (
              <Link key={v} href={href({ by: v })} scroll={false} aria-current={v === by ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 text-sm font-medium", v === by ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {SALES_VIEWS[v]}
              </Link>
            ))}
          </nav>
        </>
      )}

      <Card className="overflow-hidden">
        {picked && (
          <CardHeader>
            <CardTitle>By {HEAD[view].toLowerCase()}</CardTitle>
          </CardHeader>
        )}
        {shown.rows.length ? (
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">{HEAD[view]}</TH>
                {view === "item" && <TH className="text-right">Quantity</TH>}
                <TH className="text-right">Sales before GST</TH>
                <TH className="text-right">Cost of goods</TH>
                <TH className="text-right">Profit</TH>
                <TH className="pr-6 text-right">Margin</TH>
              </TR>
            </THead>
            <TBody>
              {shown.rows.map((r) => (
                <TR key={r.key}>
                  <TD className="pl-6">
                    {picked ? (
                      r.name
                    ) : (
                      <Link href={href({ show: r.key })} className="font-medium hover:underline">
                        {r.name}
                      </Link>
                    )}
                  </TD>
                  {view === "item" && <TD className="whitespace-nowrap text-right tabular text-muted-foreground">{r.qty !== null ? `${r.qty} ${r.unit ?? ""}` : ""}</TD>}
                  <Figures r={r} money={money} />
                </TR>
              ))}
            </TBody>
            <TFoot>
              <TR>
                <TD className="pl-6 font-semibold">Total</TD>
                {view === "item" && <TD />}
                <Figures r={shown.total} money={money} />
              </TR>
            </TFoot>
          </Table>
        ) : (
          <EmptyState icon={BarChart3} title="No sales in this period" description="Choose other dates, or make some sales invoices first." />
        )}
      </Card>

      {documents.length > 0 && (
        <Card className="mt-6 overflow-hidden">
          <CardHeader>
            <CardTitle>Vouchers</CardTitle>
            {documents.length > DOCUMENTS && <CardDescription>The latest {DOCUMENTS} of {documents.length}.</CardDescription>}
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Voucher</TH>
                <TH>Customer</TH>
                <TH className="text-right">Sales before GST</TH>
                <TH className="text-right">Cost of goods</TH>
                <TH className="pr-6 text-right">Profit</TH>
              </TR>
            </THead>
            <TBody>
              {documents.slice(0, DOCUMENTS).map((d, i) => (
                <TR key={i}>
                  <TD className="whitespace-nowrap pl-6">
                    {d.transactionId ? (
                      <Link href={`/w/${ws.id}/transactions/${d.transactionId}`} className="font-medium hover:underline">
                        {d.number}
                      </Link>
                    ) : (
                      d.number
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {d.label} · {formatDate(d.date)}
                    </span>
                  </TD>
                  <TD>{d.customer}</TD>
                  <TD className="text-right tabular">{money(d.sales)}</TD>
                  <TD className="text-right tabular text-muted-foreground">{d.cost === null ? "–" : money(d.cost)}</TD>
                  <TD className={cn("pr-6 text-right tabular", dec(d.profit).lt(0) && "text-destructive")}>{money(d.profit)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}

      {!picked && shown.rows.length > 0 && (
        <div className="mt-4 max-w-3xl space-y-1 text-sm text-muted-foreground">
          <p>Goods cost what your stock valuation gives for those units. Services have no cost here, so all of their value counts as profit.</p>
          {!difference.isZero() && (
            <p>
              The <Link href={`/w/${ws.id}/reports/sales-register?period=${period.preset}${period.preset === "custom" ? `&from=${period.from}&to=${period.to}` : ""}`} className="underline">sales register</Link> shows {money(register.total)}: it counts only the ledgers under Sales Accounts, and {money(difference.abs().toFixed(2))} of what was invoiced {difference.gt(0) ? "went to other income ledgers" : "differs from the ledgers"}.
            </p>
          )}
        </div>
      )}
    </>
  );
}

function Figures({ r, money }: { r: Omit<SalesRow, "key" | "name" | "qty" | "unit">; money: (v: string) => string }) {
  return (
    <>
      <TD className="text-right tabular">{money(r.sales)}</TD>
      <TD className="text-right tabular text-muted-foreground">{r.cost === null ? "–" : money(r.cost)}</TD>
      <TD className={cn("text-right font-medium tabular", dec(r.profit).lt(0) && "text-destructive")}>{money(r.profit)}</TD>
      <TD className="pr-6 text-right tabular text-muted-foreground">{r.margin === null ? "–" : `${r.margin}%`}</TD>
    </>
  );
}
