import Link from "next/link";
import { Percent } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { interestHistory, interestPreview } from "@/lib/accounting/interest";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CollectionTabs } from "../tabs";
import { chargeInterestAction, saveInterestSettingsAction } from "../actions";

export const metadata = { title: "Interest on late payment" };
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export default async function Interest({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const { workspaceId: ws } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "REPORTS_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const to = sp.to && ISO.test(sp.to) && sp.to <= today ? sp.to : today;
  const from = sp.from && ISO.test(sp.from) && sp.from <= to ? sp.from : `${to.slice(0, 7)}-01`;
  const [preview, history] = await Promise.all([interestPreview(ctx, from, to), interestHistory(ws)]);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const canBook = ctx.permissions.has("TRANSACTION_CREATE");
  const canSettings = ctx.permissions.has("SETTINGS_MANAGE");
  const due = preview.rows.filter((r) => Number(r.total) > 0);

  return (
    <>
      <PageHeader title="Collections" description="Interest on invoices paid late: worked out day by day on what was still unpaid after the due date, then booked to the customer as a bill of its own." />
      <CollectionTabs workspaceId={ws} current="INTEREST" />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="gap-3">
              <div>
                <CardTitle>Interest for a period</CardTitle>
                <CardDescription>Simple interest over 365 days. A period already charged to a customer is skipped for them.</CardDescription>
              </div>
              <form className="flex flex-wrap items-end gap-2" action={`/w/${ws}/collections/interest`}>
                <label className="text-xs">
                  <span className="mb-1 block text-muted-foreground">From</span>
                  <Input type="date" name="from" defaultValue={from} max={today} className="h-9 w-auto" />
                </label>
                <label className="text-xs">
                  <span className="mb-1 block text-muted-foreground">To</span>
                  <Input type="date" name="to" defaultValue={to} max={today} className="h-9 w-auto" />
                </label>
                <Button type="submit" size="sm" variant="outline">
                  Work it out
                </Button>
              </form>
            </CardHeader>
            {!preview.settings.rate && preview.rows.length === 0 ? (
              <CardContent>
                <EmptyState icon={Percent} title="No interest rate set" description="Set a yearly rate for the workspace, or give a customer their own rate in their ledger." />
              </CardContent>
            ) : due.length ? (
              <ActionForm customMessage action={chargeInterestAction.bind(null, ws)}>
                <input type="hidden" name="from" value={from} />
                <input type="hidden" name="to" value={to} />
                <div className="overflow-x-auto">
                  <Table className="min-w-[640px]">
                    <THead>
                      <TR>
                        <TH className="w-10 pl-6">
                          <span className="sr-only">Book</span>
                        </TH>
                        <TH>Customer</TH>
                        <TH>Period</TH>
                        <TH className="text-right">Rate</TH>
                        <TH className="pr-6 text-right">Interest</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {due.map((r) => (
                        <TR key={r.accountId} className="align-top">
                          <TD className="pl-6">
                            <input type="checkbox" name="accountId" value={r.accountId} defaultChecked aria-label={`Book interest for ${r.name}`} className="mt-1 size-4 accent-[var(--primary)]" disabled={!canBook} />
                          </TD>
                          <TD>
                            <span className="font-medium">{r.name}</span>
                            <details className="mt-1 text-xs">
                              <summary className="cursor-pointer text-primary">
                                {r.bills.length} {r.bills.length === 1 ? "bill" : "bills"}
                              </summary>
                              <ul className="mt-1 space-y-1 text-muted-foreground">
                                {r.bills.map((b) => (
                                  <li key={b.refNo}>
                                    <span className="font-medium text-foreground">{b.refNo}</span> (due {formatDate(b.dueDate)}): {money(b.interest)}
                                    {b.segments.map((s) => (
                                      <span key={s.from} className="block pl-3">
                                        {formatDate(s.from)}–{formatDate(s.to)}, {s.days} {s.days === 1 ? "day" : "days"} on {money(s.balance)}
                                      </span>
                                    ))}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          </TD>
                          <TD className="text-sm whitespace-nowrap">
                            {formatDate(r.from)} – {formatDate(to)}
                            {r.chargedTo && <span className="block text-xs text-muted-foreground">Charged before up to {formatDate(r.chargedTo)}</span>}
                          </TD>
                          <TD className="text-right tabular">
                            {r.rate}%{r.ownRate && <span className="block text-xs text-muted-foreground">their rate</span>}
                          </TD>
                          <TD className="pr-6 text-right font-medium tabular">{money(r.total)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
                {canBook && (
                  <div className="flex flex-wrap items-end gap-3 border-t px-6 py-4">
                    <label className="text-xs">
                      <span className="mb-1 block text-muted-foreground">Entry date</span>
                      <Input type="date" name="date" defaultValue={to} min={to} max={today} required className="h-9 w-auto" />
                    </label>
                    <SubmitButton>Book interest for the ticked customers</SubmitButton>
                    <div className="basis-full">
                      <ActionMessage />
                    </div>
                  </div>
                )}
              </ActionForm>
            ) : (
              <CardContent>
                <EmptyState icon={Percent} title="No interest due" description={`No customer paid late between ${formatDate(from)} and ${formatDate(to)}${preview.rows.length ? ", or the period was already charged" : ""}.`} />
              </CardContent>
            )}
          </Card>
          <Alert variant="info" title="GST on interest">
            Interest charged for late payment is part of the value of the supply under GST, at the rate of what was sold. Booked here it carries no GST. If you are registered, raise these amounts as a{" "}
            <Link href={`/w/${ws}/billing`} className="font-medium underline">
              debit note with GST
            </Link>{" "}
            instead.
          </Alert>
          {history.length > 0 && (
            <Card className="min-w-0 overflow-hidden">
              <CardHeader>
                <CardTitle>Interest charged</CardTitle>
              </CardHeader>
              <div className="overflow-x-auto">
                <Table className="min-w-[560px]">
                  <THead>
                    <TR>
                      <TH className="pl-6">Customer</TH>
                      <TH>Period</TH>
                      <TH className="text-right">Amount</TH>
                      <TH className="pr-6">Entry</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {history.map((h) => (
                      <TR key={h.id}>
                        <TD className="pl-6">
                          {h.party}
                          <span className="block text-xs text-muted-foreground">by {h.by}</span>
                        </TD>
                        <TD className="text-sm whitespace-nowrap">
                          {formatDate(h.from)} – {formatDate(h.to)}
                        </TD>
                        <TD className="text-right tabular">{money(h.amount)}</TD>
                        <TD className="pr-6">
                          <Link href={`/w/${ws}/transactions/${h.entry.id}`} className="text-primary hover:underline">
                            {h.entry.number}
                          </Link>
                          {h.entry.status !== "POSTED" && (
                            <Badge variant={h.entry.status === "REVERSED" || h.entry.status === "REJECTED" ? "muted" : "warning"} className="ml-2">
                              {h.entry.status === "REVERSED" ? "Reversed" : h.entry.status === "REJECTED" ? "Rejected" : "Awaiting approval"}
                            </Badge>
                          )}
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </Card>
          )}
        </div>
        <Card className="min-w-0 self-start">
          <CardHeader>
            <CardTitle>Rate</CardTitle>
            <CardDescription>For every customer without their own rate. Set a customer&rsquo;s own rate, or 0 to exclude them, in their ledger.</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={saveInterestSettingsAction.bind(null, ws)} className="space-y-4">
              <fieldset disabled={!canSettings} className="space-y-4">
                <FormField label="Yearly rate (%)" htmlFor="i-rate" hint="Empty for no interest. 18% is common in India.">
                  <Input id="i-rate" name="rate" inputMode="decimal" defaultValue={preview.settings.rate} className="tabular" />
                </FormField>
                <FormField label="Grace days after the due date" htmlFor="i-grace">
                  <Input id="i-grace" name="graceDays" inputMode="numeric" defaultValue={String(preview.settings.graceDays)} className="tabular" />
                </FormField>
              </fieldset>
              {canSettings ? <SubmitButton>Save</SubmitButton> : <p className="text-xs text-muted-foreground">Only someone who manages workspace settings can change these.</p>}
            </ActionForm>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
