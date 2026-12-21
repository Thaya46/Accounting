import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { lineLedgers, statementView, type LineStatus } from "@/lib/accounting/bank-statements";
import { cn } from "@/lib/utils";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { DeleteStatement, LineActions, ReconcileForm, RematchButton } from "./statement-forms";

export const metadata = { title: "Bank statement" };

const FILTERS: { key: LineStatus | "ALL"; label: string }[] = [
  { key: "UNMATCHED", label: "To do" },
  { key: "MATCHED", label: "Matched" },
  { key: "IGNORED", label: "Ignored" },
  { key: "ALL", label: "All" },
];
const STATUS: Record<LineStatus, { label: string; variant: "success" | "warning" | "muted" | "info" }> = {
  UNMATCHED: { label: "To do", variant: "warning" },
  MATCHED: { label: "Matched", variant: "success" },
  CREATED: { label: "Entry made", variant: "success" },
  IGNORED: { label: "Ignored", variant: "muted" },
};

export default async function Statement({ params, searchParams }: { params: Promise<{ workspaceId: string; statementId: string }>; searchParams: Promise<{ show?: string; saved?: string }> }) {
  const { workspaceId: ws, statementId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const first = await statementView(ctx, statementId, "ALL");
  if (!first) notFound();
  const show = (FILTERS.find((f) => f.key === sp.show)?.key ?? (first.counts.unmatched ? "UNMATCHED" : "ALL")) as LineStatus | "ALL";
  const view = show === "ALL" ? first : (await statementView(ctx, statementId, show))!;
  const ledgers = await lineLedgers(ws, view.bank.id);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const count = { UNMATCHED: view.counts.unmatched, MATCHED: view.counts.matched, IGNORED: view.counts.ignored, ALL: view.counts.all, CREATED: 0 };
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");

  return (
    <>
      <Link href={`/w/${ws}/banking`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Bank statements
      </Link>
      <PageHeader
        title={`${view.bank.name} statement`}
        description={`${formatDate(view.fromDate)} to ${formatDate(view.toDate)} · ${view.fileName} · uploaded by ${view.createdByName}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <RematchButton workspaceId={ws} statementId={view.id} />
            <DeleteStatement workspaceId={ws} statementId={view.id} />
          </div>
        }
      />
      {sp.saved && (
        <Alert variant="success" className="mb-4">
          {sp.saved}
        </Alert>
      )}
      <div className="mb-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="grid grid-cols-2 gap-3 self-start sm:grid-cols-4">
          {[
            { label: "Lines", v: view.counts.all },
            { label: "Matched", v: view.counts.matched },
            { label: "To do", v: view.counts.unmatched },
            { label: "Ignored", v: view.counts.ignored },
          ].map((t) => (
            <div key={t.label} className="rounded-2xl border bg-card p-4 shadow-xs">
              <p className="text-xs text-muted-foreground">{t.label}</p>
              <p className="mt-1 text-xl font-semibold tabular">{t.v}</p>
            </div>
          ))}
          <p className="col-span-full text-sm text-muted-foreground">
            Lines match an entry of the same amount within a week, preferring one with the same cheque or reference number. Matching a cheque&rsquo;s line marks the cheque cleared.
          </p>
        </div>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Reconcile</CardTitle>
            <CardDescription>
              {view.counts.toReconcile
                ? `${view.counts.toReconcile} matched ${view.counts.toReconcile === 1 ? "line is" : "lines are"} ready, up to ${formatDate(view.toDate)}.`
                : "Nothing to reconcile yet: match lines first."}
              {view.lastReconciled ? ` Last reconciled to ${formatDate(view.lastReconciled)}.` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ReconcileForm workspaceId={ws} statementId={view.id} closing={view.closingBalance ?? ""} disabled={!view.counts.toReconcile} />
          </CardContent>
        </Card>
      </div>

      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <nav aria-label="Show" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <Link
                key={f.key}
                href={`/w/${ws}/banking/${view.id}?show=${f.key}`}
                aria-current={f.key === show ? "page" : undefined}
                className={cn("rounded-full border px-3 py-1 text-sm", f.key === show ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted")}
              >
                {f.label} <span className="tabular text-muted-foreground">{count[f.key]}</span>
              </Link>
            ))}
          </nav>
        </CardHeader>
        <div className="overflow-x-auto">
          <Table className="min-w-[920px]">
            <THead>
              <TR>
                <TH className="pl-6">Date</TH>
                <TH>Narration</TH>
                <TH className="text-right">Money in</TH>
                <TH className="text-right">Money out</TH>
                <TH className="text-right">Balance</TH>
                <TH>Status</TH>
                <TH className="pr-6 text-right">
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {view.lines.length ? (
                view.lines.map((l) => (
                  <TR key={l.id} className="align-top">
                    <TD className="pl-6 text-sm whitespace-nowrap">{formatDate(l.date)}</TD>
                    <TD className="max-w-[22rem]">
                      <span className="block text-sm break-words">{l.description}</span>
                      {l.reference && <span className="block text-xs text-muted-foreground">Ref {l.reference}</span>}
                    </TD>
                    <TD className="text-right tabular text-income">{Number(l.amount) > 0 ? money(l.amount) : ""}</TD>
                    <TD className="text-right tabular text-expense">{Number(l.amount) < 0 ? money(l.amount.slice(1)) : ""}</TD>
                    <TD className="text-right tabular text-sm text-muted-foreground">{l.balance ? money(l.balance) : ""}</TD>
                    <TD className="whitespace-nowrap">
                      <Badge variant={STATUS[l.status].variant}>{l.reconciled ? "Reconciled" : STATUS[l.status].label}</Badge>
                      {l.entry && (
                        <Link href={`/w/${ws}/transactions/${l.entry.id}`} className="block text-xs text-primary hover:underline">
                          {l.entry.reversal ? "Reversal of " : "Entry "}
                          {l.entry.number}
                          {l.entry.date && l.entry.date !== l.date ? ` · ${formatDate(l.entry.date)}` : ""}
                        </Link>
                      )}
                      {l.waiting && <span className="block text-xs text-warning">Waiting for approval</span>}
                    </TD>
                    <TD className="pr-6 text-right">
                      <LineActions workspaceId={ws} statementId={view.id} line={l} ledgers={ledgers} canCreate={canCreate} currency={ctx.workspace.defaultCurrency} />
                    </TD>
                  </TR>
                ))
              ) : (
                <TR>
                  <TD colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                    {show === "UNMATCHED" ? "Every line is matched or ignored." : "No lines here."}
                  </TD>
                </TR>
              )}
            </TBody>
          </Table>
        </div>
      </Card>
    </>
  );
}
