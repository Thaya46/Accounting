import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { reorderStatus, type ReorderRow } from "@/lib/accounting/stock-reports";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { qtyText } from "../format";

export const metadata = { title: "Reorder status" };

const STATUS: Record<ReorderRow["status"], { label: string; variant: "danger" | "warning" | "success" }> = {
  order: { label: "Order now", variant: "danger" },
  "at-level": { label: "At reorder level", variant: "warning" },
  ok: { label: "Enough", variant: "success" },
};

export default async function Page({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const today = todayInTimeZone(ws.timeZone);
  const data = await reorderStatus(ws.id, today);

  const csv: CsvRows = [
    ["Reorder status", ws.companyName || ws.name],
    ["As of", today],
    [],
    ["Item", "Group", "Unit", "In stock", "On order", "Ordered by customers", "Available", "Reorder level", "Shortfall", "Status"],
    ...data.rows.map((r) => [r.name, r.group ?? "", r.unit, r.closing, r.onOrder, r.reserved, r.available, r.reorderLevel, r.shortfall, STATUS[r.status].label]),
  ];

  return (
    <>
      <PageHeader
        title="Reorder status"
        description={`Items with a reorder level, on ${formatDate(today)}. Available is what's in stock, plus what suppliers still have to send on open purchase orders, less what customers have ordered and not yet received.`}
        actions={<ReportActions filename={`reorder-status-${today}.csv`} rows={csv} />}
      />
      <div className="mb-4 print:hidden">
        <Button asChild variant="outline" size="sm">
          <Link href={`/w/${ws.id}/inventory`}>
            <ArrowLeft /> Stock summary
          </Link>
        </Button>
      </div>
      {data.unset > 0 && (
        <Alert variant="info" className="mb-4">
          {data.unset} active {data.unset === 1 ? "item has" : "items have"} no reorder level, so {data.unset === 1 ? "it isn't" : "they aren't"} listed. Set one on the item to have it watched.
        </Alert>
      )}
      {data.rows.length === 0 ? (
        <Card>
          <EmptyState
            title="No reorder levels set"
            description="Give a stock item a reorder level and it shows here, with what's on order and what to buy."
            action={
              <Button asChild>
                <Link href={`/w/${ws.id}/inventory/items`}>Open stock items</Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                <TH>Item</TH>
                <TH className="text-right">In stock</TH>
                <TH className="text-right">On order</TH>
                <TH className="text-right">Ordered by customers</TH>
                <TH className="text-right">Available</TH>
                <TH className="text-right">Reorder level</TH>
                <TH className="text-right">Shortfall</TH>
                <TH>Status</TH>
              </TR>
            </THead>
            <TBody>
              {data.rows.map((r) => (
                <TR key={r.id}>
                  <TD>
                    <Link href={`/w/${ws.id}/inventory/items/${r.id}`} className="font-medium hover:text-primary hover:underline">
                      {r.name}
                    </Link>
                    {r.group && <span className="block text-xs text-muted-foreground">{r.group}</span>}
                  </TD>
                  <TD className="tabular text-right">{qtyText(r.closing, r.unit)}</TD>
                  <TD className="tabular text-right text-muted-foreground">{qtyText(r.onOrder, r.unit)}</TD>
                  <TD className="tabular text-right text-muted-foreground">{qtyText(r.reserved, r.unit)}</TD>
                  <TD className="tabular text-right font-medium">{qtyText(r.available, r.unit)}</TD>
                  <TD className="tabular text-right">{qtyText(r.reorderLevel, r.unit)}</TD>
                  <TD className="tabular text-right font-semibold">{r.status === "order" ? qtyText(r.shortfall, r.unit) : ""}</TD>
                  <TD>
                    <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}
