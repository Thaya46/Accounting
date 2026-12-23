import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { loadRecurring } from "@/lib/accounting/recurring";
import { FREQUENCY_LABEL } from "@/lib/accounting/recurring-dates";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CreateDue } from "../due-button";
import { RecurringForm } from "../recurring-form";
import { StatusButtons } from "./status-buttons";

export const metadata = { title: "Recurring invoice" };
export const maxDuration = 60;

export default async function RecurringPage({ params }: { params: Promise<{ workspaceId: string; recurringId: string }> }) {
  const { workspaceId, recurringId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const r = await loadRecurring(workspaceId, recurringId, todayInTimeZone(ctx.workspace.timeZone));
  if (!r) notFound();
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  return (
    <>
      <Link href={`/w/${workspaceId}/billing/recurring`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Recurring invoices
      </Link>
      <PageHeader
        title={r.name}
        description={
          <>
            {money(r.amount)} to {r.party.name}, {FREQUENCY_LABEL[r.frequency].toLowerCase()}
          </>
        }
        actions={canCreate && r.status !== "ENDED" ? <StatusButtons workspaceId={workspaceId} id={r.id} status={r.status} nextDate={r.nextDate} /> : undefined}
      />
      <div className="mb-6 space-y-3 empty:hidden">
        {r.status === "PAUSED" && <Alert variant="warning" title="Paused">No invoices are made until you start it again.</Alert>}
        {r.status === "ENDED" && <Alert variant="info" title="Ended">No more invoices are made. To start again, repeat one of its invoices.</Alert>}
        {r.lastError && r.status === "ACTIVE" && <Alert variant="danger" title={`The invoice for ${r.nextDate ? formatDate(r.nextDate) : "the next date"} wasn't made`}>{r.lastError}</Alert>}
        {canCreate && r.status === "ACTIVE" && <CreateDue workspaceId={workspaceId} only={r.id} due={r.due} />}
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          {canCreate && r.status !== "ENDED" ? (
            <RecurringForm
              // A new date done or details saved elsewhere start the form afresh.
              key={`${r.done}|${r.status}`}
              workspaceId={workspaceId} currency={ctx.workspace.defaultCurrency} taxed={r.template.gst !== "none" && !r.template.lut} party={r.party}
              mode={{ id: r.id, first: r.firstDate, frequency: r.frequency, index: r.done }}
              values={{
                name: r.name, dueDays: r.template.dueDays, occurrences: r.occurrences, endDate: r.endDate, autoCreate: r.autoCreate, emailEach: r.emailEach, overLimit: Boolean(r.template.overLimit),
                items: r.template.items.map((i) => ({ name: i.name, qty: i.qty, price: i.price, discount: Number(i.discount) ? i.discount! : "", unit: i.unit ?? "", gstRate: i.gstRate ?? "" })),
              }}
            />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle>What is on it</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1 text-sm">
                  {r.template.items.map((i, n) => (
                    <li key={n} className="flex justify-between gap-4">
                      <span>{i.name}</span>
                      <span className="shrink-0 tabular text-muted-foreground">
                        {i.qty} × {money(i.price)}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
        <div className="space-y-6">
          {r.upcoming.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Coming up</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <ul className="space-y-1">
                  {r.upcoming.map((d) => (
                    <li key={d}>{formatDate(d)}</li>
                  ))}
                </ul>
                <p className="text-muted-foreground">
                  {r.occurrences !== null ? `${r.done} of ${r.occurrences} done.` : r.endDate ? `Until ${formatDate(r.endDate)}.` : "Until you stop it."} {r.autoCreate ? `Made by itself, as ${r.createdByName}.` : "Made when someone presses the button."}
                </p>
              </CardContent>
            </Card>
          )}
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Done so far</CardTitle>
            </CardHeader>
            {r.runs.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-5">For</TH>
                    <TH className="pr-5">Invoice</TH>
                  </TR>
                </THead>
                <TBody>
                  {r.runs.map((x) => (
                    <TR key={x.id}>
                      <TD className="whitespace-nowrap pl-5 align-top">{formatDate(x.dueDate)}</TD>
                      <TD className="pr-5">
                        {x.invoice ? (
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <Link href={`/w/${workspaceId}/transactions/${x.invoice.id}`} className="font-medium hover:underline">
                              {x.invoice.number}
                            </Link>
                            {x.invoice.status !== "POSTED" && <StatusBadge status={x.invoice.status} />}
                          </span>
                        ) : (
                          <Badge variant="muted">{x.outcome === "SKIPPED" ? "Skipped" : "Removed"}</Badge>
                        )}
                        <span className="block text-xs text-muted-foreground">{[x.note, x.actorName].filter(Boolean).join(" · ")}</span>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <CardContent>
                <p className="text-sm text-muted-foreground">Nothing yet.</p>
              </CardContent>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
