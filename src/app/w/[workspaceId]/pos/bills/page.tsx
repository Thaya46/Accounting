import Link from "next/link";
import { ArrowLeft, Printer, ReceiptText } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { posDay } from "@/lib/accounting/pos";
import { PAY_MODES, type PayMode } from "@/lib/accounting/pos-math";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CancelBill } from "./cancel-bill";

export const metadata = { title: "Counter bills" };

export default async function PosBills({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ date?: string }> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? isoDate(parseISODate(sp.date)) : today;
  const day = await posDay(workspaceId, date);
  const canCancel = ctx.permissions.has("TRANSACTION_REVERSE");
  const currency = ctx.workspace.defaultCurrency;
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: ctx.workspace.timeZone });

  return (
    <>
      <Link href={`/w/${workspaceId}/pos`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Point of sale
      </Link>
      <PageHeader title={date === today ? "Today's counter bills" : `Counter bills on ${formatDate(date)}`} description="What the counter took, by way of paying. Count the cash drawer against the cash total." />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader>
            <CardTitle>Bills</CardTitle>
            <CardDescription>Open one to see its invoice. A bill made by mistake can be cancelled: its payments and stock are put back.</CardDescription>
          </CardHeader>
          {day.rows.length ? (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Bill</TH>
                  <TH>Paid by</TH>
                  <TH className="text-right">Amount</TH>
                  <TH className="pr-6 text-right">
                    <span className="sr-only">Receipt</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {day.rows.map((b) => (
                  <TR key={b.id} className={b.status === "POSTED" ? undefined : "opacity-60"}>
                    <TD className="pl-6">
                      <Link href={`/w/${workspaceId}/transactions/${b.id}`} className="font-mono font-medium hover:underline">
                        {b.number}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {time.format(b.at)} · {b.customer} · {b.by}
                      </span>
                    </TD>
                    <TD className="text-muted-foreground">
                      {b.payments.map((p) => `${PAY_MODES[p.mode]} ${money(p.amount)}`).join(", ")}
                      {b.status !== "POSTED" && (
                        <Badge variant="muted" className="ml-2">
                          {b.status === "REVERSED" ? "Cancelled" : b.status}
                        </Badge>
                      )}
                    </TD>
                    <TD className="whitespace-nowrap text-right font-medium tabular">{money(b.total)}</TD>
                    <TD className="whitespace-nowrap pr-6 text-right">
                      {canCancel && b.status === "POSTED" && <CancelBill workspaceId={workspaceId} id={b.id} number={b.number} total={money(b.total)} />}
                      <Button asChild variant="ghost" size="icon" aria-label={`Print receipt ${b.number}`}>
                        <a href={`/print/${workspaceId}/pos/${b.id}`} target="_blank" rel="noopener">
                          <Printer />
                        </a>
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState icon={ReceiptText} title="No bills" description={date === today ? "Bills made at the counter today show here." : "The counter made no bills that day."} />
          )}
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Takings</CardTitle>
            <CardDescription>
              {day.count} bill{day.count === 1 ? "" : "s"}; cancelled bills don&apos;t count.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="space-y-2 text-sm">
              {(Object.keys(PAY_MODES) as PayMode[]).map((m) => (
                <div key={m} className="flex justify-between">
                  <dt className="text-muted-foreground">{PAY_MODES[m]}</dt>
                  <dd className="tabular">{money(day.byMode[m])}</dd>
                </div>
              ))}
              <div className="flex justify-between border-t border-border pt-2 font-semibold">
                <dt>Total</dt>
                <dd className="tabular">{money(day.total)}</dd>
              </div>
            </dl>
            <form className="flex items-end gap-2" action={`/w/${workspaceId}/pos/bills`}>
              <FormField label="Another day" htmlFor="b-date">
                <Input id="b-date" name="date" type="date" defaultValue={date} max={today} />
              </FormField>
              <Button type="submit" variant="outline" size="sm" className="mb-0.5">
                Show
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
