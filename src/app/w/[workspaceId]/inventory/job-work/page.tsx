import Link from "next/link";
import { ArrowLeft, FileSpreadsheet, Plus, Truck } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { GOODS_LABEL, listChallans } from "@/lib/accounting/job-work";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { qtyText } from "../format";

export const metadata = { title: "Job work" };

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ show?: string }> }) {
  const { workspaceId } = await params;
  const { show: raw } = await searchParams;
  const show = raw === "all" ? "all" : "open";
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const currency = ctx.workspace.defaultCurrency;
  const rows = await listChallans(workspaceId, today, { show });
  const overdue = show === "open" ? rows.filter((r) => r.overdue) : (await listChallans(workspaceId, today, { show: "open" })).filter((r) => r.overdue);
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Inventory
      </Link>
      <PageHeader
        title="Job work"
        description="Goods sent to job workers on delivery challans, what has come back, and what is still out. Inputs must be back within a year, capital goods within three."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/inventory/job-work/itc04`}>
                <FileSpreadsheet /> ITC-04
              </Link>
            </Button>
            {canCreate && (
              <Button asChild size="sm">
                <Link href={`/w/${workspaceId}/inventory/job-work/new`}>
                  <Plus /> Send for job work
                </Link>
              </Button>
            )}
          </div>
        }
      />
      {overdue.length > 0 && (
        <Alert variant="warning" className="mb-4" title={`${overdue.length} ${overdue.length === 1 ? "challan is" : "challans are"} past the time limit`}>
          Goods not back in time count as supplied to the job worker on the day they were sent (section 143). Raise a tax invoice to the job worker for what is still out, and pay the GST with interest: {overdue.map((r) => r.number).join(", ")}.
        </Alert>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        {(["open", "all"] as const).map((k) => (
          <Button key={k} asChild size="sm" variant={k === show ? "default" : "outline"}>
            <Link href={`/w/${workspaceId}/inventory/job-work${k === "open" ? "" : "?show=all"}`}>{k === "open" ? "Still out" : "All challans"}</Link>
          </Button>
        ))}
      </div>
      {rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={Truck}
            title={show === "open" ? "Nothing is out for job work" : "No job work challans yet"}
            description="Send goods to a job worker on a challan; record them back when they return, processed or as they were."
            action={
              canCreate ? (
                <Button asChild>
                  <Link href={`/w/${workspaceId}/inventory/job-work/new`}>Send for job work</Link>
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <Card className="min-w-0 overflow-hidden">
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Challan</TH>
                <TH>Job worker</TH>
                <TH>Goods</TH>
                <TH className="text-right">Value</TH>
                <TH>Back by</TH>
                <TH className="pr-6">Status</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id} className={r.status === "CANCELLED" ? "opacity-60" : undefined}>
                  <TD className="pl-6">
                    <Link href={`/w/${workspaceId}/inventory/job-work/${r.id}`} className="font-medium text-primary hover:underline">
                      {r.number}
                    </Link>
                    <span className="block text-xs text-muted-foreground">
                      {formatDate(r.date)} · {GOODS_LABEL[r.goodsType]}
                    </span>
                  </TD>
                  <TD>{r.party}</TD>
                  <TD className="text-sm">
                    {r.items.map((i) => (
                      <span key={i.itemId} className="block">
                        {i.name}: {qtyText(i.sent.toString(), i.unit)}
                        {i.left.lt(i.sent) && <span className="text-muted-foreground"> · {i.left.gt(0) ? `${qtyText(i.left.toString(), i.unit)} still out` : "all back"}</span>}
                      </span>
                    ))}
                  </TD>
                  <TD className="text-right tabular">{formatMoney(r.value, currency, { decimals: true })}</TD>
                  <TD className="whitespace-nowrap">{r.open ? formatDate(r.due) : "—"}</TD>
                  <TD className="pr-6">
                    {r.status === "CANCELLED" ? (
                      <Badge variant="muted">Cancelled</Badge>
                    ) : r.overdue ? (
                      <Badge variant="danger">Overdue</Badge>
                    ) : r.open ? (
                      <Badge variant="warning">Out</Badge>
                    ) : (
                      <Badge variant="success">Back</Badge>
                    )}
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
