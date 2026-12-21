import Link from "next/link";
import { BellRing, FileText } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { overdueCustomers, reminderHistory } from "@/lib/accounting/reminders";
import { emailStatus } from "@/lib/email/send";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CollectionTabs } from "./tabs";
import { ReminderDialog } from "./reminder-dialog";

export const metadata = { title: "Collections" };

export default async function Collections({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "REPORTS_VIEW");
  const canSend = ctx.permissions.has("ACCOUNTS_MANAGE");
  const [{ today, customers }, history] = await Promise.all([overdueCustomers(ctx), canSend ? reminderHistory(ws) : Promise.resolve([])]);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const total = customers.reduce((s, c) => s + Number(c.overdue), 0);
  const email = emailStatus();
  const yearStart = `${Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < ctx.workspace.fyStartMonth ? 1 : 0)}-${String(ctx.workspace.fyStartMonth).padStart(2, "0")}-01`;

  return (
    <>
      <PageHeader title="Collections" description="Customers with invoices past their due date. Send them a reminder with the list of bills, or print a statement of their account." />
      <CollectionTabs workspaceId={ws} current="OVERDUE" />
      {canSend && email.transport === "none" && (
        <Alert variant="warning" className="mb-4">
          Email isn&rsquo;t set up on this server, so reminders are only logged, not delivered.
        </Alert>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <div className="rounded-2xl border bg-card p-4 shadow-xs">
          <p className="text-xs text-muted-foreground">Overdue in all</p>
          <p className="mt-1 text-lg font-semibold tabular">{money(total.toFixed(2))}</p>
        </div>
        <div className="rounded-2xl border bg-card p-4 shadow-xs">
          <p className="text-xs text-muted-foreground">Customers overdue</p>
          <p className="mt-1 text-lg font-semibold tabular">{customers.length}</p>
        </div>
      </div>
      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Overdue customers</CardTitle>
          <CardDescription>As on {formatDate(today)}, longest overdue first.</CardDescription>
        </CardHeader>
        {customers.length ? (
          <div className="overflow-x-auto">
            <Table className="min-w-[900px]">
              <THead>
                <TR>
                  <TH className="pl-6">Customer</TH>
                  <TH className="text-right">Overdue</TH>
                  <TH className="text-right">Oldest</TH>
                  <TH className="text-right">Not yet due</TH>
                  <TH>Last reminder</TH>
                  <TH className="pr-6 text-right">
                    <span className="sr-only">Actions</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {customers.map((c) => (
                  <TR key={c.accountId} className="align-top">
                    <TD className="pl-6">
                      <Link href={`/w/${ws}/accounts/${c.accountId}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">{[c.email, c.phone].filter(Boolean).join(" · ") || "No email on the ledger"}</span>
                      <details className="mt-1 text-xs">
                        <summary className="cursor-pointer text-primary">
                          {c.bills.length} overdue {c.bills.length === 1 ? "bill" : "bills"}
                        </summary>
                        <ul className="mt-1 space-y-0.5 text-muted-foreground">
                          {c.bills.map((b) => (
                            <li key={b.refNo}>
                              {b.refNo} · due {formatDate(b.dueDate)} · {b.days} days · <span className="tabular">{money(b.pending)}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </TD>
                    <TD className="text-right font-medium tabular text-expense">{money(c.overdue)}</TD>
                    <TD className="text-right tabular">{c.oldestDays} days</TD>
                    <TD className="text-right tabular text-muted-foreground">{Number(c.notDue) ? money(c.notDue) : "—"}</TD>
                    <TD className="text-sm">
                      {c.lastReminder ? (
                        <>
                          {formatDateTime(c.lastReminder.at, ctx.workspace.timeZone)}
                          {c.lastReminder.status === "FAILED" && <Badge variant="danger" className="ml-1">Failed</Badge>}
                        </>
                      ) : (
                        <span className="text-muted-foreground">Never</span>
                      )}
                    </TD>
                    <TD className="pr-6">
                      <div className="flex flex-wrap justify-end gap-1">
                        {canSend && <ReminderDialog workspaceId={ws} customer={c} currency={ctx.workspace.defaultCurrency} />}
                        <Button asChild size="sm" variant="ghost" title="Statement of account">
                          <Link href={`/print/${ws}/statement/${c.accountId}?from=${yearStart}&to=${today}`} target="_blank">
                            <FileText /> Statement
                          </Link>
                        </Button>
                      </div>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        ) : (
          <CardContent>
            <EmptyState icon={BellRing} title="Nothing overdue" description="No customer has an invoice past its due date." />
          </CardContent>
        )}
      </Card>
      {history.length > 0 && (
        <Card className="mt-6 min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Reminders sent</CardTitle>
            <CardDescription>The latest 50.</CardDescription>
          </CardHeader>
          <div className="overflow-x-auto">
            <Table className="min-w-[700px]">
              <THead>
                <TR>
                  <TH className="pl-6">When</TH>
                  <TH>Customer</TH>
                  <TH>To</TH>
                  <TH className="text-right">Overdue then</TH>
                  <TH className="pr-6">Result</TH>
                </TR>
              </THead>
              <TBody>
                {history.map((h) => (
                  <TR key={h.id}>
                    <TD className="pl-6 text-sm whitespace-nowrap">{formatDateTime(h.at, ctx.workspace.timeZone)}</TD>
                    <TD>
                      {h.party}
                      <span className="block text-xs text-muted-foreground">by {h.by}</span>
                    </TD>
                    <TD className="text-sm">{h.to}</TD>
                    <TD className="text-right tabular">{money(h.overdue)}</TD>
                    <TD className="pr-6">
                      <Badge variant={h.status === "SENT" ? "success" : h.status === "FAILED" ? "danger" : "muted"}>{h.status === "SENT" ? "Sent" : h.status === "FAILED" ? "Failed" : "Logged only"}</Badge>
                      {h.error && h.status === "FAILED" && <span className="block max-w-64 truncate text-xs text-muted-foreground" title={h.error}>{h.error}</span>}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        </Card>
      )}
    </>
  );
}
