import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRightLeft, Boxes, ClipboardCheck, Factory, Hourglass, CalendarClock, Package, ScanBarcode, ShoppingCart, Tags, Truck, Warehouse } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { periodPresets, rangeLabel, resolvePeriod } from "@/lib/dashboard/periods";
import { stockSummary, type StockSummaryRow } from "@/lib/accounting/stock";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { PeriodControls } from "@/components/reports/period-controls";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { qtyText } from "./format";

export const metadata = { title: "Inventory" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export default async function Inventory({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Search }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  if (!ctx.permissions.has("REPORTS_VIEW")) redirect(`/w/${workspaceId}/inventory/items`);
  const ws = ctx.workspace;
  const sp = await searchParams;
  const today = todayInTimeZone(ws.timeZone);
  const period = resolvePeriod({ period: one(sp.period), from: one(sp.from), to: one(sp.to) }, today, ws.fyStartMonth);
  const data = await stockSummary(workspaceId, period.from, period.to);
  const currency = ws.defaultCurrency;
  const money = (v: string) => formatMoney(v, currency, { decimals: true });

  // Items grouped as in Tally's stock summary; ungrouped items last.
  const groups = new Map<string, StockSummaryRow[]>();
  for (const r of data.rows) {
    if (!r.isActive && dec(r.closing.qty).isZero() && dec(r.inward.qty).isZero() && dec(r.outward.qty).isZero() && dec(r.opening.qty).isZero()) continue;
    const key = r.group ?? "";
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
  const shown = ordered.flatMap(([, rows]) => rows);
  const low = shown.filter((r) => r.low && !r.negative);
  const negative = shown.filter((r) => r.negative);
  const godowns = data.godowns.filter((g) => g.isActive || shown.some((r) => r.godowns[g.id] && !dec(r.godowns[g.id]).isZero()));

  const csv: CsvRows = [
    ["Stock summary", ws.companyName || ws.name],
    ["Period", `${period.from} to ${period.to}`],
    [],
    ["Group", "Item", "Unit", "Opening qty", "Opening value", "Inward qty", "Inward value", "Outward qty", "Outward value", "Closing qty", "Rate", "Closing value"],
    ...shown.map((r) => [r.group ?? "", r.name, r.unit, r.opening.qty, r.opening.value, r.inward.qty, r.inward.value, r.outward.qty, r.outward.value, r.closing.qty, r.closing.rate, r.closing.value]),
    ["", "Total", "", "", data.totals.opening, "", data.totals.inward, "", data.totals.outward, "", "", data.totals.closing],
  ];

  return (
    <>
      <PageHeader
        title="Inventory"
        description="What you hold, what came in and what went out, valued at cost. Closing stock here is what the balance sheet and profit and loss use."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/items`}>
                <Package /> Stock items
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/godowns`}>
                <Warehouse /> Godowns
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/journal`}>
                <ArrowRightLeft /> Stock journal
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/counts`}>
                <ClipboardCheck /> Stock counts
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/bom`}>
                <Factory /> Manufacturing
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/prices`}>
                <Tags /> Price lists
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/batches`}>
                <CalendarClock /> Batches
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/serials`}>
                <ScanBarcode /> Serial numbers
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/job-work`}>
                <Truck /> Job work
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/ageing`}>
                <Hourglass /> Ageing
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/reorder`}>
                <ShoppingCart /> Reorder
              </Link>
            </Button>
          </div>
        }
      />

      {data.rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={Boxes}
            title="No stock items yet"
            description="Add the goods you keep in stock, with their opening quantities. Then pick them on invoices and bills and stock moves by itself."
            action={
              <Button asChild>
                <Link href={`/w/${workspaceId}/inventory/items`}>Add stock items</Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={`Closing stock on ${formatDate(period.to)}`} value={money(data.totals.closing)} />
            <Stat label="Cost of goods out in the period" value={money(data.totals.outward)} />
            <Stat label="At or below reorder level" value={String(low.length)} tone={low.length ? "text-warning" : undefined} />
            <Stat label="Negative stock" value={String(negative.length)} tone={negative.length ? "text-expense" : undefined} />
          </div>

          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="gap-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>Stock summary</CardTitle>
                  <CardDescription>{rangeLabel(period.from, period.to)}. Each item is valued by its own method: weighted average or FIFO.</CardDescription>
                </div>
                <ReportActions rows={csv} filename={`${ws.code}-stock-summary-${period.from}-to-${period.to}`} />
              </div>
              <PeriodControls basePath={`/w/${workspaceId}/inventory`} current={period} presets={periodPresets(today, ws.fyStartMonth)} />
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Item</TH>
                  <TH className="text-right">Opening</TH>
                  <TH className="text-right">Inward</TH>
                  <TH className="text-right">Outward</TH>
                  <TH className="text-right">Closing</TH>
                  <TH className="pr-6 text-right">Value</TH>
                </TR>
              </THead>
              <TBody>
                {ordered.map(([group, rows]) => (
                  <GroupRows key={group} group={group} rows={rows} workspaceId={workspaceId} money={money} showGroup={ordered.length > 1 || group !== ""} />
                ))}
              </TBody>
              <TFoot>
                <TR>
                  <TD className="pl-6 font-semibold">Total</TD>
                  <TD className="text-right tabular">{money(data.totals.opening)}</TD>
                  <TD className="text-right tabular">{money(data.totals.inward)}</TD>
                  <TD className="text-right tabular">{money(data.totals.outward)}</TD>
                  <TD />
                  <TD className="pr-6 text-right font-semibold tabular">{money(data.totals.closing)}</TD>
                </TR>
              </TFoot>
            </Table>
          </Card>

          {godowns.length > 1 && (
            <Card className="min-w-0 overflow-hidden">
              <CardHeader>
                <CardTitle>By godown</CardTitle>
                <CardDescription>Quantities on {formatDate(period.to)}.</CardDescription>
              </CardHeader>
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Item</TH>
                    {godowns.map((g, i) => (
                      <TH key={g.id} className={i === godowns.length - 1 ? "pr-6 text-right" : "text-right"}>
                        {g.name}
                      </TH>
                    ))}
                  </TR>
                </THead>
                <TBody>
                  {shown.map((r) => (
                    <TR key={r.id}>
                      <TD className="pl-6">{r.name}</TD>
                      {godowns.map((g, i) => {
                        const q = r.godowns[g.id];
                        return (
                          <TD key={g.id} className={`whitespace-nowrap text-right tabular ${i === godowns.length - 1 ? "pr-6" : ""} ${q && dec(q).lt(0) ? "text-expense" : q && !dec(q).isZero() ? "" : "text-muted-foreground"}`}>
                            {q && !dec(q).isZero() ? qtyText(q, r.unit) : "—"}
                          </TD>
                        );
                      })}
                    </TR>
                  ))}
                </TBody>
              </Table>
            </Card>
          )}
        </div>
      )}
    </>
  );
}

function GroupRows({ group, rows, workspaceId, money, showGroup }: { group: string; rows: StockSummaryRow[]; workspaceId: string; money: (v: string) => string; showGroup: boolean }) {
  const total = rows.reduce((s, r) => s.plus(dec(r.closing.value)), dec(0));
  return (
    <>
      {showGroup && (
        <TR className="bg-muted/40">
          <TD className="pl-6 text-xs font-semibold uppercase tracking-wide text-muted-foreground" colSpan={5}>
            {group || "Not grouped"}
          </TD>
          <TD className="pr-6 text-right text-xs font-semibold tabular text-muted-foreground">{money(total.toFixed(2))}</TD>
        </TR>
      )}
      {rows.map((r) => (
        <TR key={r.id}>
          <TD className="pl-6">
            <Link href={`/w/${workspaceId}/inventory/items/${r.id}`} className="font-medium hover:underline">
              {r.name}
            </Link>
            {r.negative ? (
              <Badge variant="danger" className="ml-2">Negative</Badge>
            ) : r.low ? (
              <Badge variant="warning" className="ml-2">Reorder</Badge>
            ) : null}
            {r.valuation === "FIFO" && <span className="block text-xs text-muted-foreground">FIFO</span>}
          </TD>
          <Cell qty={r.opening.qty} value={r.opening.value} unit={r.unit} money={money} />
          <Cell qty={r.inward.qty} value={r.inward.value} unit={r.unit} money={money} />
          <Cell qty={r.outward.qty} value={r.outward.value} unit={r.unit} money={money} />
          <TD className={`whitespace-nowrap text-right tabular ${dec(r.closing.qty).lt(0) ? "text-expense" : ""}`}>
            {qtyText(r.closing.qty, r.unit)}
            {dec(r.closing.qty).gt(0) && <span className="block text-xs text-muted-foreground">@ {money(r.closing.rate)}</span>}
          </TD>
          <TD className="whitespace-nowrap pr-6 text-right font-medium tabular">{money(r.closing.value)}</TD>
        </TR>
      ))}
    </>
  );
}

function Cell({ qty, value, unit, money }: { qty: string; value: string; unit: string; money: (v: string) => string }) {
  if (dec(qty).isZero() && dec(value).isZero()) return <TD className="text-right text-muted-foreground">—</TD>;
  return (
    <TD className="whitespace-nowrap text-right tabular">
      {qtyText(qty, unit)}
      <span className="block text-xs text-muted-foreground">{money(value)}</span>
    </TD>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <Card>
      <CardContent className="py-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={`mt-1 text-xl font-semibold tabular ${tone ?? ""}`}>{value}</p>
      </CardContent>
    </Card>
  );
}
