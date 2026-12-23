import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Printer } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, formatMoney } from "@/lib/money";
import { getCount } from "@/lib/accounting/stock-count";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { qtyText } from "../../format";
import { CountForm } from "../count-form";

export const metadata = { title: "Stock count" };

export default async function Count({ params }: { params: Promise<{ workspaceId: string; countId: string }> }) {
  const { workspaceId, countId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const c = await getCount(workspaceId, countId, ctx.workspace.fyStartMonth);
  if (!c) notFound();
  const currency = ctx.workspace.defaultCurrency;
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const editing = c.status === "OPEN" && ctx.permissions.has("TRANSACTION_CREATE");
  const onSheet = new Set(c.lines.map((l) => l.itemId));
  const items = editing ? (await prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, batchWise: true, expiryDates: true } })).filter((i) => i.batchWise || !onSheet.has(i.id)) : [];
  const rows = c.lines.map((l) => ({ ...l, diff: l.counted === null ? null : dec(l.counted).minus(l.book) }));
  const csv: CsvRows = [
    ["Stock count", c.number, c.godown.name, c.date],
    [],
    ["Group", "Item", "Code", "Batch", "Unit", "Books", "Found", "Difference", "Cost rate", "Difference at cost", "Serial numbers found", "Note"],
    ...rows.map((l) => [l.group ?? "", l.name, l.code ?? "", l.batch?.number ?? "", l.unit, l.book, l.counted ?? "", l.diff?.toFixed(3) ?? "", l.rate, l.diff ? l.diff.times(l.rate).toFixed(2) : "", l.serials.join(" "), l.note ?? ""]),
  ];
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/counts`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Stock counts
      </Link>
      <PageHeader
        title={`Stock count ${c.number}`}
        description={`${c.godown.name}, ${formatDate(c.date)} · started by ${c.by}${c.note ? ` · ${c.note}` : ""}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {c.status === "OPEN" ? <Badge variant="warning">Counting</Badge> : c.status === "BOOKED" ? <Badge variant="success">Booked</Badge> : <Badge variant="muted">Cancelled</Badge>}
            <Button asChild variant="outline" size="sm">
              <Link href={`/print/${workspaceId}/stock-count/${c.id}`}>
                <Printer /> {c.status === "OPEN" ? "Print a sheet" : "Print"}
              </Link>
            </Button>
            <ReportActions rows={csv} filename={`${ctx.workspace.code}-stock-count-${c.number.replace(/\//g, "-")}`} printable={false} />
          </div>
        }
      />
      {c.reopened && (
        <Alert variant="info" className="mb-6">
          Stock journal {c.journal!.number} from this count was cancelled, so the count is open again. Check it and book it once more, or cancel it.
        </Alert>
      )}
      {editing ? (
        <CountForm workspaceId={workspaceId} countId={c.id} godown={c.godown.name} date={c.date} lines={c.lines} items={items} currency={currency} />
      ) : (
        <div className="space-y-6">
          {c.status === "BOOKED" && (
            <Alert variant="success">
              Booked by {c.bookedBy}
              {c.bookedAt ? ` on ${formatDateTime(c.bookedAt, ctx.workspace.timeZone)}` : ""}
              {c.journal ? (
                <>
                  {" "}
                  with stock journal{" "}
                  <Link href={`/w/${workspaceId}/inventory/journal/${c.journal.id}`} className="font-medium underline">
                    {c.journal.number}
                  </Link>
                  . Cancel that journal to open the count again.
                </>
              ) : (
                ". Everything counted agreed with the books."
              )}
            </Alert>
          )}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>What was found</CardTitle>
              <CardDescription>Beside what the books said {c.status === "BOOKED" ? "when it was booked" : "then"}.</CardDescription>
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="min-w-44 pl-6">Item</TH>
                  <TH className="text-right">Books</TH>
                  <TH className="text-right">Found</TH>
                  <TH className="text-right">Difference</TH>
                  <TH className="pr-6 text-right">At cost</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((l) => (
                  <TR key={l.id} className={l.counted === null ? "text-muted-foreground" : undefined}>
                    <TD className="pl-6">
                      <Link href={`/w/${workspaceId}/inventory/items/${l.itemId}`} className="font-medium hover:underline">
                        {l.name}
                      </Link>
                      {(l.batch || l.note) && <span className="block text-xs text-muted-foreground">{[l.batch && `Batch ${l.batch.number}`, l.note].filter(Boolean).join(" · ")}</span>}
                      {l.serials.length > 0 && <span className="block font-mono text-xs break-all text-muted-foreground">{l.serials.join(", ")}</span>}
                    </TD>
                    <TD className="text-right whitespace-nowrap tabular">{l.counted === null ? "" : qtyText(l.book, l.unit)}</TD>
                    <TD className="text-right whitespace-nowrap tabular">{l.counted === null ? "Not counted" : qtyText(l.counted, l.unit)}</TD>
                    <TD className={`text-right whitespace-nowrap tabular ${l.diff?.lt(0) ? "text-expense" : l.diff?.gt(0) ? "text-income" : ""}`}>{l.diff === null ? "" : l.diff.isZero() ? "–" : `${l.diff.gt(0) ? "+" : "−"}${qtyText(l.diff.abs(), l.unit)}`}</TD>
                    <TD className="pr-6 text-right tabular">{l.diff && !l.diff.isZero() ? money(l.diff.abs().times(l.rate).toFixed(2)) : ""}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>
        </div>
      )}
    </>
  );
}
