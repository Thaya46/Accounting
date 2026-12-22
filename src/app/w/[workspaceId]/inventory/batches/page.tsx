import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { batchStock } from "@/lib/accounting/batches";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { qtyText } from "../format";
import { daysToExpiry, expiryStatus } from "./expiry-badge";

export const metadata = { title: "Batches and expiry" };

const SHOW = { all: "All batches", expiring: "Expiring in 90 days", expired: "Expired" } as const;
type Show = keyof typeof SHOW;

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ show?: string }> }) {
  const { workspaceId } = await params;
  const { show: raw } = await searchParams;
  const show: Show = raw && Object.hasOwn(SHOW, raw) ? (raw as Show) : "all";
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const today = todayInTimeZone(ws.timeZone);
  const all = (await batchStock(ws.id, { asOf: today })).filter((r) => Number(r.qty) !== 0);
  const rows = all.filter((r) => {
    if (show === "all") return true;
    if (!r.expiryDate) return false;
    const days = daysToExpiry(r.expiryDate, today);
    return show === "expired" ? days < 0 : days >= 0 && days <= 90;
  });
  const expired = all.filter((r) => r.expiryDate && daysToExpiry(r.expiryDate, today) < 0).length;
  const soon = all.filter((r) => r.expiryDate && daysToExpiry(r.expiryDate, today) >= 0 && daysToExpiry(r.expiryDate, today) <= 90).length;

  const csv: CsvRows = [
    ["Batches and expiry", ws.companyName || ws.name],
    ["As of", today],
    [],
    ["Item", "Batch", "Godown", "Quantity", "Unit", "Made", "Expires", "Status"],
    ...rows.map((r) => [r.itemName, r.number || "No batch", r.godownName, r.qty, r.unit, r.mfgDate ?? "", r.expiryDate ?? "", r.batchId ? expiryStatus(r.expiryDate, today).label : "Not in a batch"]),
  ];

  return (
    <>
      <PageHeader
        title="Batches and expiry"
        description={`Stock of items kept in batches, by batch and godown, on ${formatDate(today)}. Sell or return what expires first.`}
        actions={<ReportActions filename={`batches-${today}.csv`} rows={csv} />}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Button asChild variant="outline" size="sm">
          <Link href={`/w/${ws.id}/inventory`}>
            <ArrowLeft /> Stock summary
          </Link>
        </Button>
        {(Object.keys(SHOW) as Show[]).map((k) => (
          <Button key={k} asChild size="sm" variant={k === show ? "default" : "outline"}>
            <Link href={`/w/${ws.id}/inventory/batches${k === "all" ? "" : `?show=${k}`}`}>
              {SHOW[k]}
              {k === "expired" && expired > 0 ? ` (${expired})` : k === "expiring" && soon > 0 ? ` (${soon})` : ""}
            </Link>
          </Button>
        ))}
      </div>
      {rows.length === 0 ? (
        <Card>
          <EmptyState
            title={show === "all" ? "No batch-wise stock" : show === "expired" ? "Nothing has expired" : "Nothing expires in the next 90 days"}
            description={show === "all" ? "Switch on “Keep in batches” for an item, then enter the batch on its bills and invoices." : "Batches with stock show here as their expiry date comes near."}
            action={
              show === "all" ? (
                <Button asChild>
                  <Link href={`/w/${ws.id}/inventory/items`}>Open stock items</Link>
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Item</TH>
                <TH>Batch</TH>
                <TH>Godown</TH>
                <TH className="text-right">Quantity</TH>
                <TH>Made</TH>
                <TH>Expires</TH>
                <TH className="pr-6">Status</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => {
                const status = r.batchId ? expiryStatus(r.expiryDate, today) : { label: "Not in a batch", variant: "warning" as const };
                return (
                  <TR key={r.itemId + r.batchId + r.godownId}>
                    <TD className="pl-6">
                      <Link href={`/w/${ws.id}/inventory/items/${r.itemId}`} className="font-medium hover:underline">
                        {r.itemName}
                      </Link>
                    </TD>
                    <TD className="font-mono text-sm">{r.number || "—"}</TD>
                    <TD>{r.godownName}</TD>
                    <TD className={Number(r.qty) < 0 ? "whitespace-nowrap text-right tabular text-expense" : "whitespace-nowrap text-right tabular"}>{qtyText(r.qty, r.unit)}</TD>
                    <TD className="whitespace-nowrap">{r.mfgDate ? formatDate(r.mfgDate) : ""}</TD>
                    <TD className="whitespace-nowrap">{r.expiryDate ? formatDate(r.expiryDate) : ""}</TD>
                    <TD className="pr-6">
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}
