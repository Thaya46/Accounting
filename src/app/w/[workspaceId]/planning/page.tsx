import { ArrowRight, CalendarClock, Target } from "lucide-react";
import { accountBalances } from "@/lib/accounting/reports";
import { occurrenceDate } from "@/lib/accounting/monthly";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge, TypeBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { addSchedule, generateDue, saveBudget } from "./actions";

export const metadata = { title: "Budgets and schedules" };

export default async function Planning({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "REPORTS_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const requested = (await searchParams).month;
  const month = requested && /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : today.slice(0, 7);
  const start = parseISODate(`${month}-01`);
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  const monthLabel = start.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  const [balances, budgets, schedules] = await Promise.all([
    accountBalances(ws, { from: isoDate(start), to: isoDate(end) }),
    prisma.monthlyBudget.findMany({ where: { account: { workspaceId: ws }, month: start } }),
    prisma.monthlySchedule.findMany({ where: { workspaceId: ws }, orderBy: { name: "asc" } }),
  ]);
  const budget = new Map(budgets.map((b) => [b.accountId, b.amount.toString()]));
  const active = balances.filter((a) => a.isActive);
  const profit = balances.filter((a) => ["INCOME", "EXPENSE"].includes(a.type));
  const rows = profit.filter((a) => budget.has(a.id) || !dec(a.balance).isZero());
  const nameOf = (id: string) => balances.find((a) => a.id === id)?.name ?? "Unknown account";
  const manage = ctx.permissions.has("SETTINGS_MANAGE");
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency);
  const options = (list: typeof active) =>
    list.map((a) => (
      <option value={a.id} key={a.id}>
        {a.code} · {a.name}
      </option>
    ));

  return (
    <>
      <PageHeader
        title="Budgets and schedules"
        description="Set a monthly target for any income or expense and see how the month is going. Schedule entries that repeat every month, such as rent or depreciation."
        actions={
          <form className="flex items-center gap-2">
            <Input name="month" type="month" defaultValue={month} aria-label="Budget month" className="w-44" />
            <Button variant="outline">View</Button>
          </form>
        }
      />

      <div className="space-y-6">
        <div className={cn("grid items-start gap-6", manage && "lg:grid-cols-3")}>
          <Card className="overflow-hidden lg:col-span-2">
            <CardHeader>
              <CardTitle>Budget and actual for {monthLabel}</CardTitle>
              <CardDescription>Accounts with a target or any activity this month.</CardDescription>
            </CardHeader>
            {rows.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Account</TH>
                    <TH className="text-right">Budget</TH>
                    <TH className="text-right">Actual</TH>
                    <TH className="pr-6 text-right">Difference</TH>
                  </TR>
                </THead>
                <TBody>
                  {rows.map((a) => {
                    const target = budget.get(a.id);
                    const difference = target === undefined ? null : dec(a.balance).minus(target);
                    const used = target !== undefined && dec(target).gt(0) ? dec(a.balance).div(target).times(100).toNumber() : null;
                    // Spending over target and earning under it are the unfavourable directions.
                    const behind = difference !== null && (a.type === "EXPENSE" ? difference.gt(0) : difference.lt(0));
                    return (
                      <TR key={a.id}>
                        <TD className="pl-6">
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{a.name}</span>
                            <TypeBadge type={a.type} className="hidden sm:inline-flex" />
                          </div>
                          {used !== null && (
                            <div className="mt-2 flex items-center gap-2">
                              <div className="h-1.5 w-16 sm:w-32 overflow-hidden rounded-full bg-muted" aria-hidden>
                                <div className={cn("h-full rounded-full", behind ? "bg-expense" : "bg-income")} style={{ width: `${Math.min(100, Math.max(0, used))}%` }} />
                              </div>
                              <span className="whitespace-nowrap text-xs text-muted-foreground tabular">{Math.round(used)}% of target</span>
                            </div>
                          )}
                        </TD>
                        <TD className="text-right tabular">{target === undefined ? <span className="text-muted-foreground">No target</span> : money(target)}</TD>
                        <TD className="text-right font-medium tabular">{money(a.balance)}</TD>
                        <TD className={cn("pr-6 text-right tabular", difference === null ? "text-muted-foreground" : behind ? "text-expense" : "text-income")}>
                          {difference === null ? "—" : difference.isZero() ? "On target" : `${money(difference.abs().toString())} ${difference.gt(0) ? "over" : "under"}`}
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            ) : (
              <EmptyState icon={Target} title={`Nothing to compare for ${monthLabel}`} description={manage ? "Set a target for an account, and its actual spending or income appears next to it." : "No targets are set and nothing was posted this month."} />
            )}
          </Card>

          {manage && (
            <Card>
              <CardHeader>
                <CardTitle>Set a target</CardTitle>
                <CardDescription>For {monthLabel}. Saving again replaces the old target.</CardDescription>
              </CardHeader>
              <CardContent>
                <ActionForm action={saveBudget.bind(null, ws)} className="grid gap-4">
                  <input type="hidden" name="month" value={month} />
                  <FormField label="Account" htmlFor="budget-account" required>
                    <NativeSelect id="budget-account" name="account" required>
                      <optgroup label="Expenses">{options(profit.filter((a) => a.isActive && a.type === "EXPENSE"))}</optgroup>
                      <optgroup label="Income">{options(profit.filter((a) => a.isActive && a.type === "INCOME"))}</optgroup>
                    </NativeSelect>
                  </FormField>
                  <FormField label="Monthly target" htmlFor="budget-amount" required>
                    <Input id="budget-amount" name="amount" type="number" step=".01" min="0" inputMode="decimal" placeholder="0.00" className="tabular" required />
                  </FormField>
                  <SubmitButton>Save target</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          )}
        </div>

        <div className={cn("grid items-start gap-6", manage && "lg:grid-cols-3")}>
          <Card className="overflow-hidden lg:col-span-2">
            <CardHeader>
              <CardTitle>Monthly schedules</CardTitle>
              <CardDescription>Entries that repeat every month. Drafts are created when you ask for them, then you review and post them.</CardDescription>
            </CardHeader>
            {schedules.length ? (
              <ul className="divide-y divide-border/60 border-t border-border/60">
                {schedules.map((s) => {
                  const finished = s.generated >= s.occurrences;
                  const next = finished ? null : occurrenceDate(s.firstDate, s.generated);
                  const due = next !== null && next <= today;
                  return (
                    <li key={s.id} className="space-y-3 px-5 py-4 sm:px-6">
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{s.name}</span>
                            {finished ? <Badge variant="muted">Finished</Badge> : due ? <Badge variant="warning">Due {formatDate(next)}</Badge> : <Badge variant="info">Next {formatDate(next!)}</Badge>}
                          </div>
                          <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                            {nameOf(s.debitId)} <ArrowRight className="h-3 w-3 rotate-180" aria-label="paid by" /> {nameOf(s.creditId)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-medium tabular">{money(s.amount.toString())}</p>
                          <p className="text-xs text-muted-foreground tabular">
                            {s.generated} of {s.occurrences} months created
                          </p>
                        </div>
                      </div>
                      {/* The form stays once nothing is due, so its result message remains visible. */}
                      {canCreate && (
                        <ActionForm action={generateDue.bind(null, ws, s.id)} className="space-y-3 empty:hidden">
                          {due && (
                            <SubmitButton size="sm" variant="outline">
                              <CalendarClock /> Create due drafts
                            </SubmitButton>
                          )}
                        </ActionForm>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon={CalendarClock} title="No schedules yet" description={manage ? "Add one for rent, loan interest, depreciation or anything else you enter every month." : "An administrator can add entries that repeat every month."} />
            )}
          </Card>

          {manage && (
            <Card>
              <CardHeader>
                <CardTitle>Add a schedule</CardTitle>
              </CardHeader>
              <CardContent>
                <ActionForm action={addSchedule.bind(null, ws)} className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Description" htmlFor="schedule-name" required className="sm:col-span-2">
                    <Input id="schedule-name" name="name" maxLength={150} placeholder="e.g. Office rent" required />
                  </FormField>
                  <FormField label="Debit account" htmlFor="schedule-debit" required hint="What the money is for" className="sm:col-span-2">
                    <NativeSelect id="schedule-debit" name="debit" required defaultValue="">
                      <option value="">Choose an account…</option>
                      {options(active)}
                    </NativeSelect>
                  </FormField>
                  <FormField label="Credit account" htmlFor="schedule-credit" required hint="Where it comes from" className="sm:col-span-2">
                    <NativeSelect id="schedule-credit" name="credit" required defaultValue="">
                      <option value="">Choose an account…</option>
                      {options(active)}
                    </NativeSelect>
                  </FormField>
                  <FormField label="Monthly amount" htmlFor="schedule-amount" required>
                    <Input id="schedule-amount" name="amount" type="number" step=".01" min=".01" inputMode="decimal" placeholder="0.00" className="tabular" required />
                  </FormField>
                  <FormField label="Months" htmlFor="schedule-months" required>
                    <Input id="schedule-months" name="occurrences" type="number" min="1" max="600" defaultValue="12" className="tabular" required />
                  </FormField>
                  <FormField label="First date" htmlFor="schedule-date" required className="sm:col-span-2">
                    <Input id="schedule-date" name="firstDate" type="date" defaultValue={today} required />
                  </FormField>
                  <SubmitButton className="sm:col-span-2">Add schedule</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
