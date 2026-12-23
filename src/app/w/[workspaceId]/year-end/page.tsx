import Link from "next/link";
import { AlertTriangle, CheckCircle2, Info, Lock, LockOpen, OctagonX } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { defaultYear, yearEndView, yearList, type CheckState } from "@/lib/accounting/year-end";
import { RATE_NOTE } from "@/lib/accounting/year-end-rules";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { assetDepreciationAction, closeAction, depreciationAction, reopenAction, transferAction } from "./actions";
import { AssetDepreciationForm } from "./asset-depreciation-form";
import { DepreciationForm } from "./depreciation-form";

export const metadata = { title: "Year-end closing" };

const ICON: Record<CheckState, { icon: typeof Info; className: string }> = {
  ok: { icon: CheckCircle2, className: "text-income" },
  warn: { icon: AlertTriangle, className: "text-warning" },
  block: { icon: OctagonX, className: "text-expense" },
  info: { icon: Info, className: "text-muted-foreground" },
};

export default async function YearEnd({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ fy?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["SETTINGS_MANAGE", "TRANSACTION_POST", "REPORTS_VIEW"]);
  const sp = await searchParams;
  const years = await yearList(ctx);
  const asked = Number(sp.fy);
  const fy = years.some((y) => y.startYear === asked) ? asked : defaultYear(years);
  const v = await yearEndView(ctx, fy);
  const money = (x: string) => formatMoney(x, ctx.workspace.defaultCurrency, { decimals: true });
  const canEntries = ctx.permissions.has("TRANSACTION_CREATE");
  const canClose = ctx.permissions.has("SETTINGS_MANAGE");
  const closed = v.status.closed;
  const profit = dec(v.profit);
  const capital = v.transfer.targets.filter((t) => t.subtype === "CAPITAL");
  // Equal shares between the capital accounts to start with; partners change them to their ratio.
  const even = capital.length ? Math.floor(10000 / capital.length) / 100 : 0;
  const defaults = new Map<string, string>(capital.map((c, i) => [c.id, String(i === capital.length - 1 ? Number((100 - even * (capital.length - 1)).toFixed(2)) : even)]));
  const steps = { depreciation: !!v.depreciation.posted, transfer: !!v.transfer.posted };

  return (
    <>
      <PageHeader
        title="Year-end closing"
        description="Check the year, book depreciation, move the profit to capital, then close the year so its entries can't change."
        actions={
          <form className="flex items-center gap-2">
            <NativeSelect name="fy" defaultValue={String(fy)} aria-label="Financial year" className="w-48">
              {years.map((y) => (
                <option key={y.startYear} value={y.startYear}>
                  {y.label}
                  {y.closed ? " · closed" : y.ended ? "" : " · current"}
                </option>
              ))}
            </NativeSelect>
            <button className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted">View</button>
          </form>
        }
      />

      {closed ? (
        <Alert variant="success" title={`${v.year.label} is closed`} className="mb-6">
          Closed by {v.status.closedBy} on {v.status.closedAt ? formatDateTime(v.status.closedAt, ctx.workspace.timeZone) : ""} with a {dec(v.status.closedProfit ?? 0).lt(0) ? "loss" : "profit"} of{" "}
          {money(dec(v.status.closedProfit ?? 0).abs().toFixed(2))}. Entries up to {formatDate(v.status.lockedThrough ?? v.year.to)} can&apos;t be changed.
        </Alert>
      ) : !v.status.ended ? (
        <Alert variant="info" title={`${v.year.label} is still running`} className="mb-6">
          It ends on {formatDate(v.year.to)}. You can check it and book depreciation now; the profit transfer and closing are open from the next day.
        </Alert>
      ) : null}

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Income" value={money(v.income)} note={`${formatDate(v.year.from)} to ${formatDate(v.year.to)}`} />
        <Tile label="Expenses" value={money(v.expenses)} note={v.stock ? "Including the change in stock" : "All expense ledgers"} />
        <Tile label={profit.lt(0) ? "Loss for the year" : "Profit for the year"} value={money(profit.abs().toFixed(2))} note={closed ? "As closed" : v.status.ended ? "Year ended, not closed yet" : "So far"} tone={profit.lt(0) ? "warning" : undefined} />
        <Tile label="Closing stock" value={v.stock ? money(v.stock.closing) : "None"} note={v.stock ? `Opening ${money(v.stock.opening)}` : "No stock items"} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>1. Check the year</CardTitle>
              <CardDescription>Things to sort out before closing. Only entries that aren&apos;t posted stop you; the rest are worth a look.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y divide-border/60">
                {v.checks.map((c) => {
                  const { icon: Icon, className } = ICON[c.state];
                  return (
                    <li key={c.key} className="flex gap-3 py-3 first:pt-0 last:pb-0">
                      <Icon className={cn("mt-0.5 size-4 shrink-0", className)} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">
                          {c.label}
                          <span className="sr-only"> ({c.state === "ok" ? "done" : c.state === "block" ? "must fix" : c.state === "warn" ? "check" : "note"})</span>
                        </p>
                        <p className="text-sm text-muted-foreground">{c.detail}</p>
                      </div>
                      {c.href && c.state !== "ok" && (
                        <Link href={c.href} className="shrink-0 self-center text-sm font-medium text-primary hover:underline">
                          Open
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>

          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                2. Depreciation {steps.depreciation && <Badge variant={v.depreciation.posted!.status === "POSTED" ? "success" : "warning"}>{v.depreciation.posted!.status === "POSTED" ? "Booked" : "Awaiting approval"}</Badge>}
              </CardTitle>
              <CardDescription>
                {v.depreciation.basis === "ASSET" ? (
                  <>
                    Asset by asset, over the useful lives in the{" "}
                    <Link href={`/w/${ws}/assets`} className="font-medium text-primary hover:underline">
                      fixed asset register
                    </Link>
                    , by the days each was in use.
                  </>
                ) : (
                  <>
                    On the written-down value, at a yearly rate per ledger. Assets bought and used for less than 180 days in the year get half the rate. {RATE_NOTE} To work it out asset by asset, use the{" "}
                    <Link href={`/w/${ws}/assets`} className="font-medium text-primary hover:underline">
                      fixed asset register
                    </Link>
                    .
                  </>
                )}
              </CardDescription>
            </CardHeader>
            {v.depreciation.posted ? (
              <CardContent>
                <p className="text-sm">
                  {money(v.depreciation.posted.amount)} {v.depreciation.posted.status === "POSTED" ? "booked as" : "waiting for approval as"}{" "}
                  <Link href={`/w/${ws}/transactions/${v.depreciation.posted.id}`} className="font-medium text-primary hover:underline">
                    entry {v.depreciation.posted.number}
                  </Link>
                  . To change it, reverse that entry and book it again.
                </p>
              </CardContent>
            ) : v.depreciation.basis === "ASSET" && !v.depreciation.assets.length ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">No asset in the register has depreciation to book for this year.</p>
              </CardContent>
            ) : v.depreciation.basis === "LEDGER" && !v.depreciation.rows.length ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">No fixed asset ledgers with a balance in this year. Fixed assets are ledgers of the type Asset, subtype Fixed asset.</p>
              </CardContent>
            ) : closed || !canEntries ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">{closed ? "The year is closed, so depreciation can't be booked. Reopen it first." : "You need permission to create transactions to book depreciation."}</p>
              </CardContent>
            ) : v.depreciation.basis === "ASSET" ? (
              <AssetDepreciationForm key={v.depreciation.assets.map((r) => r.assetId + r.amount).join()} action={assetDepreciationAction.bind(null, ws, fy)} rows={v.depreciation.assets} yearEnd={formatDate(v.year.to)} workspaceId={ws} currency={ctx.workspace.defaultCurrency} />
            ) : (
              <DepreciationForm action={depreciationAction.bind(null, ws, fy)} rows={v.depreciation.rows} yearEnd={formatDate(v.year.to)} />
            )}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                3. Transfer the profit {steps.transfer && <Badge variant={v.transfer.stale ? "warning" : v.transfer.posted!.status === "POSTED" ? "success" : "warning"}>{v.transfer.stale ? "Out of date" : v.transfer.posted!.status === "POSTED" ? "Done" : "Awaiting approval"}</Badge>}
              </CardTitle>
              <CardDescription>
                For a proprietor or partners, the year&apos;s {profit.lt(0) ? "loss" : "profit"} goes to their capital accounts, and drawings close into capital. Companies usually leave it in
                Retained Earnings (surplus) or move part to a reserve. Optional.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {v.transfer.posted ? (
                <div className="space-y-2 text-sm">
                  <p>
                    {money(dec(v.transfer.posted.amount).abs().toFixed(2))} {dec(v.transfer.posted.amount).lt(0) ? "loss" : "profit"} {v.transfer.posted.status === "POSTED" ? "transferred as" : "to be transferred, waiting for approval as"}{" "}
                    <Link href={`/w/${ws}/transactions/${v.transfer.posted.id}`} className="font-medium text-primary hover:underline">
                      entry {v.transfer.posted.number}
                    </Link>
                    .
                  </p>
                  {v.transfer.stale && (
                    <Alert variant="warning">
                      The {profit.lt(0) ? "loss" : "profit"} is now {money(profit.abs().toFixed(2))}. Reverse entry {v.transfer.posted.number} and transfer it again before closing.
                    </Alert>
                  )}
                </div>
              ) : closed ? (
                <p className="text-sm text-muted-foreground">The year was closed without a transfer. The profit stays in the profit and loss account.</p>
              ) : !v.status.ended ? (
                <p className="text-sm text-muted-foreground">Open once the year has ended on {formatDate(v.year.to)}.</p>
              ) : !canEntries ? (
                <p className="text-sm text-muted-foreground">You need permission to create transactions to do this.</p>
              ) : profit.isZero() && !v.transfer.drawings.length ? (
                <p className="text-sm text-muted-foreground">There is no profit or drawings to transfer.</p>
              ) : !v.transfer.targets.length ? (
                <p className="text-sm text-muted-foreground">Add a capital or reserve ledger (type Equity) in the chart of accounts first.</p>
              ) : (
                <ActionForm action={transferAction.bind(null, ws, fy)} className="space-y-4">
                  {!profit.isZero() && (
                    <fieldset className="space-y-2">
                      <legend className="mb-1 text-sm font-medium">
                        {profit.lt(0) ? "Loss" : "Profit"} of {money(profit.abs().toFixed(2))} goes to (shares in %, adding up to 100)
                      </legend>
                      {v.transfer.targets.map((t) => (
                        <label key={t.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
                          <span className="min-w-0">
                            <span className="font-medium">{t.name}</span>
                            <span className="ml-2 text-xs text-muted-foreground">balance {money(t.balance)}</span>
                          </span>
                          <span className="flex items-center gap-1">
                            <Input name={`share:${t.id}`} inputMode="decimal" defaultValue={defaults.get(t.id) ?? ""} className="h-8 w-20 text-right" aria-label={`Share for ${t.name}`} />%
                          </span>
                        </label>
                      ))}
                    </fieldset>
                  )}
                  {v.transfer.drawings.length > 0 && (
                    <fieldset className="space-y-2">
                      <legend className="mb-1 text-sm font-medium">Close drawings into capital</legend>
                      {v.transfer.drawings.map((d) => (
                        <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
                          <span>
                            <span className="font-medium">{d.name}</span> <span className="text-muted-foreground">{money(d.amount)}</span>
                          </span>
                          <NativeSelect name={`drawings:${d.id}`} defaultValue={capital[0]?.id ?? ""} aria-label={`Capital account for ${d.name}`} className="h-8 w-56">
                            <option value="">Leave as it is</option>
                            {v.transfer.targets.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </NativeSelect>
                        </div>
                      ))}
                    </fieldset>
                  )}
                  <p className="text-xs text-muted-foreground">One journal on {formatDate(v.year.to)}: Dr Retained Earnings, Cr the capital accounts{v.transfer.drawings.length ? "; Dr capital, Cr drawings" : ""}.</p>
                  <SubmitButton>Transfer</SubmitButton>
                </ActionForm>
              )}
            </CardContent>
          </Card>
        </div>

        <Card className="lg:sticky lg:top-24">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {closed ? <Lock className="size-4 text-income" aria-hidden /> : <LockOpen className="size-4 text-muted-foreground" aria-hidden />} 4. {closed ? "Closed" : "Close the year"}
            </CardTitle>
            <CardDescription>
              {closed
                ? "Reopen the year to correct an entry. Later years must be reopened first."
                : `Locks every entry up to ${formatDate(v.year.to)}. Balances carry into the next year on their own; nothing else changes.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {closed ? (
              canClose ? (
                v.status.laterClosed ? (
                  <p className="text-sm text-muted-foreground">A later year is closed. Reopen it first.</p>
                ) : (
                  <ActionForm action={reopenAction.bind(null, ws, fy)} className="space-y-3">
                    <FormField label="Why reopen it?" htmlFor="reason" required hint="Kept in the audit history.">
                      <Input id="reason" name="reason" required maxLength={500} />
                    </FormField>
                    <SubmitButton variant="outline">
                      <LockOpen /> Reopen {v.year.label}
                    </SubmitButton>
                  </ActionForm>
                )
              ) : (
                <p className="text-sm text-muted-foreground">Ask an administrator to reopen it.</p>
              )
            ) : v.status.blockers.length ? (
              <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                {v.status.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            ) : canClose ? (
              <ActionForm action={closeAction.bind(null, ws, fy)} className="space-y-3">
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">{profit.lt(0) ? "Loss" : "Profit"}</dt>
                  <dd className="text-right tabular">{money(profit.abs().toFixed(2))}</dd>
                  <dt className="text-muted-foreground">Depreciation</dt>
                  <dd className="text-right">{steps.depreciation ? "Booked" : v.depreciation.rows.length || v.depreciation.assets.length ? "Not booked" : "None"}</dd>
                  <dt className="text-muted-foreground">Profit transfer</dt>
                  <dd className="text-right">{steps.transfer ? "Done" : "Not done"}</dd>
                </dl>
                <FormField label="Note" htmlFor="note" hint="Optional. Kept in the audit history.">
                  <Input id="note" name="note" maxLength={500} placeholder={`${v.year.label} closed after audit`} />
                </FormField>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="confirm" className="mt-0.5 size-4" required />
                  <span>I have checked {v.year.label}. Lock its entries.</span>
                </label>
                <SubmitButton>
                  <Lock /> Close {v.year.label}
                </SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-sm text-muted-foreground">Ask an administrator to close the year.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "warning" }) {
  return (
    <Card>
      <CardContent className="space-y-1 pt-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className={cn("text-xl font-semibold tracking-tight tabular", tone === "warning" && "text-expense")}>{value}</p>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </CardContent>
    </Card>
  );
}
