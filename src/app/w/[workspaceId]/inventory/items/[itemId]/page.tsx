import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { financialYearFor, formatDate, isoDate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { periodPresets, rangeLabel, resolvePeriod } from "@/lib/dashboard/periods";
import { itemLedger } from "@/lib/accounting/stock";
import { VALUATIONS, type Valuation } from "@/lib/accounting/stock-valuation";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { PeriodControls } from "@/components/reports/period-controls";
import { ItemForm } from "../../item-form";
import { OpeningForm } from "../../opening-form";
import { OpeningBatchesForm } from "../../opening-batches-form";
import { batchStock } from "@/lib/accounting/batches";
import { ExpiryBadge } from "../../batches/expiry-badge";
import { qtyText } from "../../format";

export const metadata = { title: "Stock item" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export default async function Item({ params, searchParams }: { params: Promise<{ workspaceId: string; itemId: string }>; searchParams: Search }) {
  const { workspaceId, itemId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const ws = ctx.workspace;
  const today = todayInTimeZone(ws.timeZone);
  const period = resolvePeriod({ period: one(sp.period), from: one(sp.from), to: one(sp.to) }, today, ws.fyStartMonth);
  const data = await itemLedger(workspaceId, itemId, period.from, period.to);
  if (!data) notFound();
  const { item } = data;
  const canManage = ctx.permissions.has("ACCOUNTS_MANAGE");
  const canReport = ctx.permissions.has("REPORTS_VIEW");
  const currency = ws.defaultCurrency;
  const money = (v: string | null) => (v === null ? "" : formatMoney(v, currency, { decimals: true }));

  const [groups, openings, settings, used] = await Promise.all([
    prisma.stockGroup.findMany({ where: { workspaceId }, orderBy: { name: "asc" } }),
    prisma.stockOpening.findMany({ where: { itemId } }),
    prisma.workspaceSettings.findUnique({ where: { workspaceId }, select: { stockOpeningDate: true } }),
    Promise.all([
      prisma.invoiceLine.findFirst({ where: { stockItemId: itemId }, select: { id: true } }),
      prisma.stockJournalLine.findFirst({ where: { itemId }, select: { id: true } }),
    ]).then(([a, b]) => Boolean(a || b)),
  ]);
  const openingDate = settings?.stockOpeningDate ? isoDate(settings.stockOpeningDate) : financialYearFor(today, ws.fyStartMonth).from;
  const openingRows = data.godowns
    .filter((g) => g.isActive || openings.some((o) => o.godownId === g.id))
    .map((g) => {
      const o = openings.find((x) => x.godownId === g.id);
      return { godownId: g.id, name: g.name, qty: o ? String(Number(o.quantity)) : "", rate: o && Number(o.quantity) ? (Number(o.value) / Number(o.quantity)).toFixed(2) : "", serials: o?.serials.join(", ") ?? "" };
    });
  const kindLabel = (r: (typeof data.rows)[number]) => r.ref?.label ?? r.kind;
  // Batch-wise items: what each batch holds, and how the opening stock splits into batches.
  const [batchRows, openingSplits] = item.batchWise
    ? await Promise.all([
        batchStock(workspaceId, { asOf: period.to, itemIds: [itemId] }),
        prisma.stockOpeningBatch.findMany({ where: { itemId }, include: { batch: true } }),
      ])
    : [[], []];

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/items`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Stock items
      </Link>
      <PageHeader
        title={item.name}
        description={[item.sku, item.group?.name, `${VALUATIONS[item.valuation as Valuation]}`, item.hsnCode ? `HSN ${item.hsnCode}` : null, `GST ${Number(item.gstRate)}%`].filter(Boolean).join(" · ")}
        actions={!item.isActive ? <Badge variant="muted">Inactive</Badge> : undefined}
      />
      {one(sp.new) && canManage && (
        <Alert variant="success" title="Item added" className="mb-6">
          Enter its opening stock below if you already hold some. Otherwise it fills up as you enter supplier bills.
        </Alert>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label={`In stock on ${formatDate(period.to)}`} value={qtyText(data.closing.qty, item.unit)} tone={Number(data.closing.qty) < 0 ? "text-expense" : undefined} />
        <Stat label="Value" value={money(data.closing.value)} />
        <Stat label="Average cost" value={Number(data.closing.qty) > 0 ? money((Number(data.closing.value) / Number(data.closing.qty)).toFixed(2)) : "—"} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          {canReport && (
            <Card className="min-w-0 overflow-hidden">
              <CardHeader className="gap-3">
                <div>
                  <CardTitle>Movements</CardTitle>
                  <CardDescription>{rangeLabel(period.from, period.to)}. Values are at cost.</CardDescription>
                </div>
                <PeriodControls basePath={`/w/${workspaceId}/inventory/items/${itemId}`} current={period} presets={periodPresets(today, ws.fyStartMonth)} />
              </CardHeader>
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Date</TH>
                    <TH>Voucher</TH>
                    <TH className="text-right">In</TH>
                    <TH className="text-right">Out</TH>
                    <TH className="pr-6 text-right">Balance</TH>
                  </TR>
                </THead>
                <TBody>
                  <TR>
                    <TD className="pl-6 text-muted-foreground" colSpan={4}>
                      Opening balance
                    </TD>
                    <TD className="whitespace-nowrap pr-6 text-right tabular">
                      {qtyText(data.opening.qty, item.unit)}
                      <span className="block text-xs text-muted-foreground">{money(data.opening.value)}</span>
                    </TD>
                  </TR>
                  {data.rows.map((r, i) => (
                    <TR key={i} className={r.kind === "TRANSFER" ? "text-muted-foreground" : undefined}>
                      <TD className="whitespace-nowrap pl-6">{formatDate(r.date)}</TD>
                      <TD>
                        {r.ref?.href ? (
                          <Link href={`/w/${workspaceId}${r.ref.href}`} className="font-medium hover:underline">
                            {kindLabel(r)} <span className="whitespace-nowrap">{r.ref.number}</span>
                          </Link>
                        ) : (
                          <span className="font-medium">{kindLabel(r)}</span>
                        )}
                        <span className="block text-xs text-muted-foreground">{[r.ref?.party, r.godown].filter(Boolean).join(" · ")}</span>
                      </TD>
                      <TD className="whitespace-nowrap text-right tabular">
                        {r.inQty && qtyText(r.inQty, item.unit)}
                        {r.inValue && <span className="block text-xs text-muted-foreground">{money(r.inValue)}</span>}
                      </TD>
                      <TD className="whitespace-nowrap text-right tabular">
                        {r.outQty && qtyText(r.outQty, item.unit)}
                        {r.outValue && <span className="block text-xs text-muted-foreground">{money(r.outValue)}</span>}
                      </TD>
                      <TD className="whitespace-nowrap pr-6 text-right tabular">
                        {r.kind === "TRANSFER" ? (
                          <span className="text-xs">Moved between godowns</span>
                        ) : (
                          <>
                            {qtyText(r.balance.qty, item.unit)}
                            <span className="block text-xs text-muted-foreground">{money(r.balance.value)}</span>
                          </>
                        )}
                      </TD>
                    </TR>
                  ))}
                  {!data.rows.length && (
                    <TR>
                      <TD colSpan={5} className="py-8 text-center text-muted-foreground">
                        Nothing moved in this period.
                      </TD>
                    </TR>
                  )}
                </TBody>
                <TFoot>
                  <TR>
                    <TD className="pl-6 font-medium" colSpan={4}>
                      Closing balance
                    </TD>
                    <TD className="whitespace-nowrap pr-6 text-right font-semibold tabular">
                      {qtyText(data.closing.qty, item.unit)}
                      <span className="block text-xs font-normal text-muted-foreground">{money(data.closing.value)}</span>
                    </TD>
                  </TR>
                </TFoot>
              </Table>
            </Card>
          )}

          {canManage && item.batchWise && openings.some((o) => Number(o.quantity) > 0) && (
            <Card>
              <CardHeader>
                <CardTitle>Opening stock by batch</CardTitle>
                <CardDescription>Which batches the opening stock was in, so it can be sold or moved.</CardDescription>
              </CardHeader>
              <CardContent>
                <OpeningBatchesForm
                  workspaceId={workspaceId}
                  itemId={itemId}
                  unit={item.unit}
                  expiryDates={item.expiryDates}
                  godowns={data.godowns.filter((g) => openings.some((o) => o.godownId === g.id)).map((g) => ({ id: g.id, name: g.name }))}
                  opening={Object.fromEntries(openings.map((o) => [o.godownId, String(Number(o.quantity))]))}
                  rows={openingSplits.map((o) => ({
                    godownId: o.godownId, batch: o.batch.number, mfg: o.batch.mfgDate ? isoDate(o.batch.mfgDate) : "", expiry: o.batch.expiryDate ? isoDate(o.batch.expiryDate) : "", qty: String(Number(o.quantity)),
                  }))}
                />
              </CardContent>
            </Card>
          )}

          {canManage && (
            <Card>
              <CardHeader>
                <CardTitle>Opening stock</CardTitle>
                <CardDescription>What you held in each godown when your books started in BIZACC.</CardDescription>
              </CardHeader>
              <CardContent>
                <OpeningForm
                  workspaceId={workspaceId}
                  itemId={itemId}
                  unit={item.unit}
                  currency={currency}
                  date={openingDate}
                  sharedDate={Boolean(settings?.stockOpeningDate)}
                  serialNumbers={item.serialNumbers}
                  rows={openingRows}
                />
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>By godown</CardTitle>
              <CardDescription>On {formatDate(period.to)}.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="space-y-2 text-sm">
                {data.godowns.map((g) => (
                  <div key={g.id} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{g.name}</dt>
                    <dd className={Number(g.qty) < 0 ? "tabular text-expense" : "tabular"}>{qtyText(g.qty, item.unit)}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
          {item.batchWise && (
            <Card>
              <CardHeader>
                <CardTitle>Batches</CardTitle>
                <CardDescription>On {formatDate(period.to)}, first to expire first.</CardDescription>
              </CardHeader>
              <CardContent>
                {batchRows.length ? (
                  <ul className="space-y-2 text-sm">
                    {batchRows.map((b) => (
                      <li key={b.batchId + b.godownId} className="flex items-start justify-between gap-3">
                        <span className="min-w-0">
                          <span className="font-medium">{b.number || "No batch"}</span>
                          <span className="block text-xs text-muted-foreground">
                            {[data.godowns.length > 1 ? b.godownName : null, b.expiryDate ? `Expires ${formatDate(b.expiryDate)}` : null].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className={Number(b.qty) < 0 ? "tabular text-expense" : "tabular"}>{qtyText(b.qty, item.unit)}</span>
                          {b.expiryDate && <ExpiryBadge expiry={b.expiryDate} today={today} />}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">No stock in any batch.</p>
                )}
              </CardContent>
            </Card>
          )}
          {canManage && (
            <Card>
              <CardHeader>
                <CardTitle>Item details</CardTitle>
              </CardHeader>
              <CardContent>
                <ItemForm
                  workspaceId={workspaceId}
                  groups={groups.map((g) => ({ id: g.id, name: g.name }))}
                  unitLocked={used || openings.length > 0}
                  item={{
                    id: item.id, name: item.name, sku: item.sku, barcode: item.barcode, groupId: item.groupId, unit: item.unit, altUnit: item.altUnit, altFactor: item.altFactor?.toString() ?? null, hsnCode: item.hsnCode, gstRate: item.gstRate.toString(),
                    salesRate: item.salesRate?.toString() ?? null, purchaseRate: item.purchaseRate?.toString() ?? null, reorderLevel: item.reorderLevel ? String(Number(item.reorderLevel)) : null,
                    valuation: item.valuation, isActive: item.isActive, batchWise: item.batchWise, expiryDates: item.expiryDates, serialNumbers: item.serialNumbers,
                  }}
                />
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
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
