import Link from "next/link";
import { Plus, ScrollText } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { listTradeDocuments } from "@/lib/accounting/trade-documents";
import { isTradeKind, TRADE, TRADE_KINDS, type TradeKind } from "@/lib/accounting/trade-kinds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";

export const metadata = { title: "Quotes and orders" };

const TONE = { info: "info", warning: "warning", success: "success", muted: "muted" } as const;

export default async function Orders({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ kind?: string; show?: string }> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const kind: TradeKind = isTradeKind(sp.kind) ? sp.kind : "QUOTATION";
  const show = sp.show === "all" ? "all" : "open";
  const info = TRADE[kind];
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const docs = await listTradeDocuments(workspaceId, kind, show, today);
  const money = (v: { toString(): string }) => formatMoney(v.toString(), ctx.workspace.defaultCurrency, { decimals: true });
  const href = (k: TradeKind, s = show) => `/w/${workspaceId}/orders?kind=${k}${s === "all" ? "&show=all" : ""}`;

  return (
    <>
      <PageHeader
        title="Quotes and orders"
        description="Quotations, orders and delivery or receipt notes come before an invoice or bill. Turn each into the next, and see what is still to be delivered, received or billed."
        actions={
          ctx.permissions.has("TRANSACTION_CREATE") ? (
            <Button asChild size="sm">
              <Link href={`/w/${workspaceId}/orders/new?kind=${kind}`}>
                <Plus /> New {info.label.toLowerCase()}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <nav aria-label="Kind of document" className="mb-4 flex flex-wrap gap-2">
        {TRADE_KINDS.map((k) => (
          <Link
            key={k}
            href={href(k)}
            aria-current={k === kind ? "page" : undefined}
            className={cn(
              "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
              k === kind ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted",
            )}
          >
            {TRADE[k].plural}
          </Link>
        ))}
      </nav>
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>{show === "open" ? `${info.plural} still open` : `All ${info.plural.toLowerCase()}`}</CardTitle>
            <CardDescription>{info.description}</CardDescription>
          </div>
          <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
            {(["open", "all"] as const).map((s) => (
              <Link key={s} href={href(kind, s)} aria-current={s === show ? "page" : undefined} className={cn("rounded-md px-3 py-1", s === show ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {s === "open" ? "Open" : "All"}
              </Link>
            ))}
          </div>
        </CardHeader>
        {docs.length ? (
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Number</TH>
                <TH>{info.sale ? "Customer" : "Supplier"}</TH>
                <TH className="text-right">Amount</TH>
                <TH className="pr-6">Status</TH>
              </TR>
            </THead>
            <TBody>
              {docs.map((d) => (
                <TR key={d.id} className={d.status === "CANCELLED" ? "opacity-60" : undefined}>
                  <TD className="whitespace-nowrap pl-6">
                    <Link href={`/w/${workspaceId}/orders/${d.id}`} className="font-medium hover:underline">
                      {d.number}
                    </Link>
                    <span className="block text-xs text-muted-foreground">
                      {formatDate(d.date)}
                      {d.dueDate && info.due ? ` · ${info.due.toLowerCase()} ${formatDate(d.dueDate)}` : ""}
                    </span>
                  </TD>
                  <TD>
                    {d.partyName}
                    {d.reference && <span className="block text-xs text-muted-foreground">{d.reference}</span>}
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular">{money(d.totalAmount)}</TD>
                  <TD className="pr-6">
                    <Badge variant={TONE[d.state.tone]}>{d.state.text}</Badge>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : (
          <EmptyState
            icon={ScrollText}
            title={show === "open" ? `No open ${info.plural.toLowerCase()}` : `No ${info.plural.toLowerCase()} yet`}
            description={show === "open" ? "Everything has been taken forward, closed or cancelled." : info.description}
          />
        )}
      </Card>
    </>
  );
}
