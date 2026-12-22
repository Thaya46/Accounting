import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { addDays, formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { currenciesInUse, listRevaluations, revaluationLines } from "@/lib/accounting/forex-revaluation";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cancelRevaluationAction, revalueAction } from "./actions";

export const metadata = { title: "Forex revaluation" };

const RATE_RE = /^\d{1,9}(\.\d{1,6})?$/;

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const base = ctx.workspace.defaultCurrency;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  // The last month end on or before today.
  const monthEnd = addDays(`${today.slice(0, 7)}-01`, -1);
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= today ? sp.date : monthEnd;
  const currencies = await currenciesInUse(workspaceId, date);
  const rates: Record<string, string> = Object.fromEntries(currencies.map((c) => [c, (sp[`rate_${c}`] ?? "").trim()]).filter(([, r]) => RATE_RE.test(r) && Number(r) > 0));
  const ready = currencies.length > 0 && currencies.every((c) => rates[c]);
  const [lines, history, foreignAccounts] = await Promise.all([
    ready ? revaluationLines(prisma, workspaceId, date, rates) : Promise.resolve([]),
    listRevaluations(workspaceId),
    prisma.account.count({ where: { workspaceId, currency: { not: null } } }),
  ]);
  const net = lines.reduce((s, l) => s.plus(dec(l.gain)), dec(0));
  const changes = lines.some((l) => !dec(l.gain).isZero());
  const canPost = ctx.permissions.has("TRANSACTION_POST");
  const canCancel = ctx.permissions.has("TRANSACTION_REVERSE");
  const money = (v: string) => formatMoney(v, base, { decimals: true });
  const latest = history.find((h) => h.status === "POSTED");

  return (
    <>
      <PageHeader
        title="Forex revaluation"
        description={`Restates foreign-currency bank balances and open foreign invoices and bills at the closing rate, with the difference to Exchange Gain or Loss. Open bills are restated for the month end only and put back the next day, so each is still settled at the rate it was booked at.`}
      />
      {sp.posted && <Alert variant="success" className="mb-4" title="Revaluation posted">Its journals are in the books. Cancel it below if a rate was wrong.</Alert>}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Closing rates</CardTitle>
          <CardDescription>{`${base} per unit of each currency, on the date. Usually the RBI reference rate or your bank's closing rate.`}</CardDescription>
        </CardHeader>
        <CardContent>
          {currencies.length === 0 ? (
            <EmptyState
              title="Nothing in a foreign currency"
              description={foreignAccounts ? "No foreign balances or open foreign bills on this date." : "Add a bank account in a foreign currency under Chart of Accounts, or raise an invoice in a foreign currency, and it will show here."}
            />
          ) : (
            <form className="flex flex-wrap items-end gap-3" action={`/w/${workspaceId}/forex`}>
              <FormField label="As at" htmlFor="fx-date">
                <Input id="fx-date" type="date" name="date" defaultValue={date} max={today} />
              </FormField>
              {currencies.map((c) => (
                <FormField key={c} label={`${c} rate`} htmlFor={`fx-${c}`}>
                  <Input id={`fx-${c}`} name={`rate_${c}`} defaultValue={sp[`rate_${c}`] ?? ""} inputMode="decimal" placeholder="83.2150" className="w-32 tabular" required />
                </FormField>
              ))}
              <Button type="submit" variant="outline">Preview</Button>
            </form>
          )}
          {latest && latest.date >= date && (
            <p className="mt-3 text-sm text-muted-foreground">{`The books are already revalued on ${formatDate(latest.date)}. A new revaluation has to be dated after it.`}</p>
          )}
        </CardContent>
      </Card>

      {ready && (
        <Card className="mb-6 min-w-0 overflow-hidden">
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>{`What it books on ${formatDate(date)}`}</CardTitle>
              <CardDescription>{changes ? `Net ${net.gte(0) ? "gain" : "loss"} of ${money(net.abs().toFixed(2))}.` : "Nothing changes at these rates."}</CardDescription>
            </div>
            {changes && canPost && (
              <ActionForm action={revalueAction.bind(null, workspaceId)} className="flex flex-col items-end gap-2">
                <input type="hidden" name="date" value={date} />
                {Object.entries(rates).map(([c, r]) => (
                  <input key={c} type="hidden" name={`rate_${c}`} value={r} />
                ))}
                <SubmitButton>Post revaluation</SubmitButton>
              </ActionForm>
            )}
          </CardHeader>
          {lines.length > 0 && (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Account</TH>
                  <TH className="text-right">In the currency</TH>
                  <TH className="text-right">Booked at</TH>
                  <TH className="text-right">At the closing rate</TH>
                  <TH className="pr-6 text-right">Gain or loss</TH>
                </TR>
              </THead>
              <TBody>
                {lines.map((l) => (
                  <TR key={`${l.accountId}|${l.refNo ?? ""}`}>
                    <TD className="pl-6">
                      {l.accountName}
                      <span className="block text-xs text-muted-foreground">{l.kind === "BANK" ? "Balance" : `Bill ${l.refNo} · put back the next day`}</span>
                    </TD>
                    <TD className="text-right tabular">{formatMoney(l.foreign, l.currency, { decimals: true })}</TD>
                    <TD className="text-right tabular">{money(l.booked)}</TD>
                    <TD className="text-right tabular">
                      {money(l.revalued)}
                      <span className="block text-xs text-muted-foreground">at {l.rate}</span>
                    </TD>
                    <TD className={`pr-6 text-right font-medium tabular ${dec(l.gain).lt(0) ? "text-expense" : dec(l.gain).gt(0) ? "text-income" : "text-muted-foreground"}`}>
                      {dec(l.gain).isZero() ? "—" : `${dec(l.gain).gt(0) ? "+" : "−"}${money(dec(l.gain).abs().toFixed(2))}`}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      )}

      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Revaluations</CardTitle>
          <CardDescription>Only the latest can be cancelled; its journals are reversed on their own dates.</CardDescription>
        </CardHeader>
        {history.length === 0 ? (
          <CardContent>
            <p className="text-sm text-muted-foreground">None yet.</p>
          </CardContent>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">As at</TH>
                <TH>Rates</TH>
                <TH>Journals</TH>
                <TH className="text-right">Net</TH>
                <TH className="pr-6">Status</TH>
              </TR>
            </THead>
            <TBody>
              {history.map((h) => (
                <TR key={h.id}>
                  <TD className="pl-6 whitespace-nowrap">
                    {formatDate(h.date)}
                    <span className="block text-xs text-muted-foreground">{h.createdByName}</span>
                  </TD>
                  <TD className="text-xs tabular">{Object.entries(h.rates).map(([c, r]) => `${c} ${r}`).join(" · ")}</TD>
                  <TD className="text-xs">
                    {[h.journal, h.reversal].filter(Boolean).map((t, i) => (
                      <Link key={t!.id} href={`/w/${workspaceId}/transactions/${t!.id}`} className="mr-2 text-primary hover:underline">
                        {i === 0 ? "Revaluation" : "Put back"} #{t!.number}
                      </Link>
                    ))}
                  </TD>
                  <TD className={`text-right tabular ${dec(h.net).lt(0) ? "text-expense" : ""}`}>{money(h.net)}</TD>
                  <TD className="pr-6">
                    <Badge variant={h.status === "POSTED" ? "success" : "muted"}>{h.status === "POSTED" ? "Posted" : "Cancelled"}</Badge>
                    {canCancel && h.id === latest?.id && (
                      <ActionForm action={cancelRevaluationAction.bind(null, workspaceId, h.id)} className="mt-2 flex flex-wrap items-end gap-2">
                        <Input name="reason" placeholder="Reason" className="h-8 w-40" required maxLength={200} />
                        <SubmitButton variant="outline" size="sm">Cancel</SubmitButton>
                      </ActionForm>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
