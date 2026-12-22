import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { asOfPresets, resolveAsOf } from "@/lib/dashboard/periods";
import { stockAgeing } from "@/lib/accounting/stock-reports";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { AsOfControls } from "@/components/reports/period-controls";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { cn } from "@/lib/utils";
import { qtyText } from "../format";

export const metadata = { title: "Stock ageing" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Search }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const sp = await searchParams;
  const today = todayInTimeZone(ws.timeZone);
  const asOf = resolveAsOf({ asOf: one(sp.asOf) }, today, ws.fyStartMonth);
  const data = await stockAgeing(ws.id, asOf.asOf);
  const money = (v: string) => formatMoney(v, ws.defaultCurrency, { decimals: true });
  const old = data.totals.slice(3).reduce((s, v) => s.plus(dec(v)), dec(0));

  const csv: CsvRows = [
    ["Stock ageing", ws.companyName || ws.name],
    ["As of", asOf.asOf],
    [],
    ["Item", "Group", "Unit", "Quantity", "Value", ...data.labels.flatMap((l) => [`${l} qty`, `${l} value`]), "Oldest stock in"],
    ...data.rows.map((r) => [r.name, r.group ?? "", r.unit, r.qty, r.value, ...r.buckets.flatMap((b) => [b.qty, b.value]), r.oldest ?? ""]),
    ["Total", "", "", "", data.total, ...data.totals.flatMap((t) => ["", t]), ""],
  ];

  return (
    <>
      <PageHeader
        title="Stock ageing"
        description="How long the stock on hand has been sitting, by when it came in. Stock is taken as going out oldest first, so what's left is the latest in. Values are at each item's closing rate."
        actions={<ReportActions filename={`stock-ageing-${asOf.asOf}.csv`} rows={csv} />}
      />
      <div className="mb-4 print:hidden">
        <Button asChild variant="outline" size="sm">
          <Link href={`/w/${ws.id}/inventory`}>
            <ArrowLeft /> Stock summary
          </Link>
        </Button>
      </div>
      <AsOfControls basePath={`/w/${ws.id}/inventory/ageing`} current={asOf} presets={asOfPresets(today, ws.fyStartMonth)} className="mb-6" />
      {data.rows.length === 0 ? (
        <Card>
          <EmptyState title="No stock on hand" description={`Nothing was in stock on ${formatDate(asOf.asOf)}.`} />
        </Card>
      ) : (
        <>
          <p className="mb-3 text-sm text-muted-foreground">
            {money(data.total)} in stock on {formatDate(asOf.asOf)}
            {old.gt(0) && (
              <>
                , of which <span className="font-semibold text-foreground">{money(old.toFixed(2))}</span> came in more than 90 days earlier
              </>
            )}
            .
          </p>
          <Card className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH>Item</TH>
                  <TH className="text-right">On hand</TH>
                  {data.labels.map((l) => (
                    <TH key={l} className="text-right whitespace-nowrap">
                      {l}
                    </TH>
                  ))}
                </TR>
              </THead>
              <TBody>
                {data.rows.map((r) => (
                  <TR key={r.id}>
                    <TD>
                      <Link href={`/w/${ws.id}/inventory/items/${r.id}`} className="font-medium hover:text-primary hover:underline">
                        {r.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {r.group ?? "No group"}
                        {r.oldest && <> · oldest in {formatDate(r.oldest)}</>}
                      </span>
                    </TD>
                    <TD className="tabular text-right">
                      <span className="block font-medium">{money(r.value)}</span>
                      <span className="block text-xs text-muted-foreground">{qtyText(r.qty, r.unit)}</span>
                    </TD>
                    {r.buckets.map((b, i) => (
                      <TD key={i} className={cn("tabular text-right", i >= 3 && dec(b.qty).gt(0) && "text-warning")}>
                        {dec(b.qty).gt(0) ? (
                          <>
                            <span className="block">{money(b.value)}</span>
                            <span className="block text-xs text-muted-foreground">{qtyText(b.qty, r.unit)}</span>
                          </>
                        ) : (
                          <span className="text-muted-foreground">–</span>
                        )}
                      </TD>
                    ))}
                  </TR>
                ))}
              </TBody>
              <TFoot>
                <TR>
                  <TD className="font-semibold">Total</TD>
                  <TD className="tabular text-right font-semibold">{money(data.total)}</TD>
                  {data.totals.map((t, i) => (
                    <TD key={i} className="tabular text-right font-semibold">
                      {money(t)}
                    </TD>
                  ))}
                </TR>
              </TFoot>
            </Table>
          </Card>
        </>
      )}
    </>
  );
}
