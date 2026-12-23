import Link from "next/link";
import { ArrowLeft, Repeat } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { listRecurring } from "@/lib/accounting/recurring";
import { FREQUENCY_LABEL } from "@/lib/accounting/recurring-dates";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CreateDue } from "./due-button";

export const metadata = { title: "Recurring invoices" };
/** Making a batch of invoices, each with its email, can take a while. */
export const maxDuration = 60;

export default async function Recurring({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const [rows, invoices] = await Promise.all([
    listRecurring(workspaceId, today),
    canCreate
      ? prisma.transaction.findMany({
          where: { workspaceId, status: "POSTED", voucherType: "SALES", partyLedgerId: { not: null }, foreignCurrency: null, posBill: { is: null }, invoiceLines: { some: {} } },
          select: { id: true, invoiceNumber: true, number: true, date: true, amount: true, currency: true, partyName: true },
          orderBy: [{ date: "desc" }, { number: "desc" }],
          take: 200,
        })
      : [],
  ]);
  const due = rows.reduce((s, r) => s + r.due, 0);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });

  return (
    <>
      <Link href={`/w/${workspaceId}/billing`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Invoices and bills
      </Link>
      <PageHeader title="Recurring invoices" description="Rent, retainers, maintenance: set one up from an invoice you've already made, and the next ones are made for you." />
      <div className="space-y-6">
        {canCreate && <CreateDue workspaceId={workspaceId} due={due} />}
        <div className="grid items-start gap-6 lg:grid-cols-3">
          <Card className="min-w-0 overflow-hidden lg:col-span-2">
            {rows.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Name</TH>
                    <TH>How often</TH>
                    <TH>Next</TH>
                    <TH className="pr-6 text-right">Amount</TH>
                  </TR>
                </THead>
                <TBody>
                  {rows.map((r) => (
                    <TR key={r.id}>
                      <TD className="pl-6">
                        <Link href={`/w/${workspaceId}/billing/recurring/${r.id}`} className="font-medium hover:underline">
                          {r.name}
                        </Link>
                        {r.name !== r.party && <span className="block text-xs text-muted-foreground">{r.party}</span>}
                        {r.lastError && r.status === "ACTIVE" && <span className="mt-0.5 block max-w-sm text-xs text-destructive">{r.lastError}</span>}
                      </TD>
                      <TD>
                        {FREQUENCY_LABEL[r.frequency]}
                        <span className="block text-xs text-muted-foreground">{r.autoCreate ? "Made by itself" : "Made when you ask"}</span>
                      </TD>
                      <TD className="whitespace-nowrap">
                        {r.status === "ENDED" ? (
                          <Badge variant="muted">Ended</Badge>
                        ) : (
                          <>
                            {r.nextDate && formatDate(r.nextDate)}
                            {r.status === "PAUSED" ? (
                              <Badge variant="warning" className="ml-2">
                                Paused
                              </Badge>
                            ) : (
                              r.due > 0 && (
                                <Badge variant="info" className="ml-2">
                                  {r.due} due
                                </Badge>
                              )
                            )}
                          </>
                        )}
                      </TD>
                      <TD className="whitespace-nowrap pr-6 text-right tabular">{money(r.amount)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <EmptyState icon={Repeat} title="No recurring invoices yet" description="Pick an invoice to repeat. You choose how often and until when." />
            )}
          </Card>
          {canCreate && (
            <Card>
              <CardHeader>
                <CardTitle>Repeat an invoice</CardTitle>
                <CardDescription>You can also start from the invoice itself.</CardDescription>
              </CardHeader>
              <CardContent>
                {invoices.length ? (
                  <form action={`/w/${workspaceId}/billing/recurring/new`} className="grid gap-4">
                    <FormField label="Invoice" htmlFor="r-from" required>
                      <NativeSelect id="r-from" name="from" required defaultValue="">
                        <option value="">Choose one…</option>
                        {invoices.map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.invoiceNumber ?? `#${i.number}`} · {i.partyName} · {formatMoney(i.amount, i.currency, { decimals: true })} · {formatDate(i.date)}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <Button type="submit">Continue</Button>
                  </form>
                ) : (
                  <p className="text-sm text-muted-foreground">There are no posted sales invoices yet. Make one in Invoices and bills first.</p>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
