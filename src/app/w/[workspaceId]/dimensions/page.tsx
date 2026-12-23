import Link from "next/link";
import { FolderKanban } from "lucide-react";
import { canAssignCosts, costTotals, costVouchers, isCostKind, type CostKind } from "@/lib/accounting/cost-splits";
import { requireWorkspace } from "@/lib/auth/guards";
import { financialYearFor, formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { addDimension, tagVoucher } from "./actions";

export const metadata = { title: "Projects and cost centres" };

/** A date from the address bar: null when absent, undefined when it isn't a real date. */
function readDate(value: unknown) {
  if (!value) return null;
  try {
    return parseISODate(String(value));
  } catch {
    return undefined;
  }
}

export default async function Dimensions({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string; to?: string; kind?: string; show?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "REPORTS_VIEW");
  const input = await searchParams;
  const fy = financialYearFor(todayInTimeZone(ctx.workspace.timeZone), ctx.workspace.fyStartMonth);
  const askedFrom = readDate(input.from);
  const askedTo = readDate(input.to);
  const from = askedFrom ?? parseISODate(fy.from);
  const to = askedTo ?? parseISODate(fy.to);
  const dateProblem =
    askedFrom === undefined || askedTo === undefined
      ? "That date isn't valid, so this financial year is used instead."
      : from > to
        ? "The From date is after the Through date. Swap them to see results."
        : "";

  const dimensions = await prisma.$queryRaw<{ id: string; kind: string; name: string }[]>`SELECT id,kind,name FROM reporting_dimensions WHERE "workspaceId"=${ws} ORDER BY kind,name`;
  // Someone who keeps only cost centres sees those first.
  const kind: CostKind = isCostKind(input.kind) ? input.kind : dimensions.length && dimensions.every((d) => d.kind === "Cost centre") ? "Cost centre" : "Project";
  const rows = from <= to ? await costTotals(ws, kind, from, to) : [];
  const nameOf = new Map(dimensions.map((d) => [d.id, d.name]));
  const totals = [...new Set(rows.map((r) => r.dimensionId))]
    .map((id) => {
      const mine = rows.filter((r) => r.dimensionId === id);
      const sum = (type: string) => mine.filter((r) => r.type === type).reduce((s, r) => s.plus(r.amount), dec(0)).toFixed(2);
      return { id, name: id ? (nameOf.get(id) ?? null) : null, income: sum("INCOME"), expenses: sum("EXPENSE") };
    })
    .sort((a, b) => (a.name === null ? 1 : b.name === null ? -1 : a.name.localeCompare(b.name)));
  // One project or cost centre opened up: its ledgers, and the vouchers behind them.
  const shown = input.show ? totals.find((t) => (t.id ?? "none") === input.show) : undefined;
  const vouchers = shown ? await costVouchers(ws, kind, shown.id, from, to) : [];
  const href = (show?: string) => `/w/${ws}/dimensions?${new URLSearchParams({ kind, from: isoDate(from), to: isoDate(to), ...(show ? { show } : {}) })}`;
  const manage = ctx.permissions.has("SETTINGS_MANAGE");
  const assign = canAssignCosts(ctx);
  const money = (amount: ReturnType<typeof dec> | string) => formatMoney(amount, ctx.workspace.defaultCurrency);
  const profit = (amount: ReturnType<typeof dec>) => <span className={cn("font-medium tabular", amount.gt(0) ? "text-income" : amount.lt(0) ? "text-expense" : undefined)}>{money(amount)}</span>;
  const income = totals.reduce((sum, r) => sum.plus(r.income), dec(0));
  const expenses = totals.reduce((sum, r) => sum.plus(r.expenses), dec(0));
  const kinds = ["Project", "Cost centre"] as const;

  return (
    <>
      <PageHeader
        title="Projects and cost centres"
        description="Assign vouchers to a project (a job or client) or a cost centre (a branch or department), or split them over several, to see which ones make money."
      />

      <div className={cn("grid items-start gap-6", assign && "lg:grid-cols-3")}>
        <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card className="overflow-hidden">
          <CardHeader className="gap-4">
            <div className="space-y-1">
              <CardTitle>Profit by {kind.toLowerCase()}</CardTitle>
              <CardDescription>
                {formatDate(from)} to {formatDate(to)}
              </CardDescription>
            </div>
            <form className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
              <FormField label="Group by" htmlFor="d-kind">
                <NativeSelect id="d-kind" name="kind" defaultValue={kind}>
                  {kinds.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField label="From" htmlFor="d-from">
                <Input id="d-from" name="from" type="date" defaultValue={isoDate(from)} />
              </FormField>
              <FormField label="Through" htmlFor="d-to">
                <Input id="d-to" name="to" type="date" defaultValue={isoDate(to)} />
              </FormField>
              <Button variant="outline">View</Button>
            </form>
            {dateProblem && <Alert variant="warning">{dateProblem}</Alert>}
          </CardHeader>
          {totals.length ? (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">{kind}</TH>
                  <TH className="text-right">Income</TH>
                  <TH className="text-right">Expenses</TH>
                  <TH className="pr-6 text-right">Profit or loss</TH>
                </TR>
              </THead>
              <TBody>
                {totals.map((r) => (
                  <TR key={r.id ?? ""}>
                    <TD className="pl-6">
                      <Link href={href(r.id ?? "none")} scroll={false} className={cn("hover:underline", r.name ? "font-medium" : "text-muted-foreground")}>
                        {r.name ?? "Not assigned"}
                      </Link>
                    </TD>
                    <TD className="text-right tabular">{money(r.income)}</TD>
                    <TD className="text-right tabular">{money(r.expenses)}</TD>
                    <TD className="pr-6 text-right">{profit(dec(r.income).minus(r.expenses))}</TD>
                  </TR>
                ))}
              </TBody>
              <TFoot>
                <TR>
                  <TD className="pl-6">Total</TD>
                  <TD className="text-right tabular">{money(income)}</TD>
                  <TD className="text-right tabular">{money(expenses)}</TD>
                  <TD className="pr-6 text-right">{profit(income.minus(expenses))}</TD>
                </TR>
              </TFoot>
            </Table>
          ) : (
            <EmptyState icon={FolderKanban} title="No income or expenses in this period" description="Choose a wider date range, or post some transactions first." />
          )}
        </Card>

        {shown && (
          <Card className="overflow-hidden" id="detail">
            <CardHeader className="flex-row items-start justify-between gap-4">
              <div className="space-y-1">
                <CardTitle>{shown.name ?? "Not assigned"}</CardTitle>
                <CardDescription>
                  {formatDate(from)} to {formatDate(to)}
                </CardDescription>
              </div>
              <Button asChild size="sm" variant="ghost">
                <Link href={href()} scroll={false}>
                  Close
                </Link>
              </Button>
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Ledger</TH>
                  <TH className="text-right">Income</TH>
                  <TH className="pr-6 text-right">Expenses</TH>
                </TR>
              </THead>
              <TBody>
                {rows.filter((r) => r.dimensionId === shown.id).map((r) => (
                  <TR key={r.accountId}>
                    <TD className="pl-6">{r.account}</TD>
                    <TD className="text-right tabular">{r.type === "INCOME" ? money(r.amount) : ""}</TD>
                    <TD className="pr-6 text-right tabular">{r.type === "EXPENSE" ? money(r.amount) : ""}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Voucher</TH>
                  <TH>Date</TH>
                  <TH className="text-right">Income</TH>
                  <TH className="pr-6 text-right">Expenses</TH>
                </TR>
              </THead>
              <TBody>
                {vouchers.map((v) => (
                  <TR key={v.transactionId + isoDate(v.date) + v.income + v.expenses}>
                    <TD className="max-w-xs pl-6">
                      <Link href={`/w/${ws}/transactions/${v.transactionId}#cost-centres`} className="block truncate hover:underline">
                        {v.description}
                      </Link>
                    </TD>
                    <TD className="whitespace-nowrap text-muted-foreground">{formatDate(v.date)}</TD>
                    <TD className="text-right tabular">{dec(v.income).isZero() ? "" : money(v.income)}</TD>
                    <TD className="pr-6 text-right tabular">{dec(v.expenses).isZero() ? "" : money(v.expenses)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            {vouchers.length === 200 && <p className="px-6 py-3 text-xs text-muted-foreground">The latest 200 vouchers. Choose a shorter period to see the rest.</p>}
          </Card>
        )}
        </div>

        {assign && (
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Assign a transaction</CardTitle>
                <CardDescription>The whole transaction counts towards the one you choose. To split it over several, open the transaction.</CardDescription>
              </CardHeader>
              <CardContent>
                {dimensions.length ? (
                  <ActionForm action={tagVoucher.bind(null, ws)} className="grid gap-4">
                    <FormField label="Transaction number" htmlFor="d-number" required hint="For TXN-0007, enter 7.">
                      <Input id="d-number" name="number" type="number" min="1" inputMode="numeric" placeholder="7" className="tabular" required />
                    </FormField>
                    <FormField label="Project or cost centre" htmlFor="d-dimension" required>
                      <NativeSelect id="d-dimension" name="dimension" required>
                        {kinds.map((k) => {
                          const list = dimensions.filter((d) => d.kind === k);
                          return (
                            list.length > 0 && (
                              <optgroup key={k} label={`${k}s`}>
                                {list.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.name}
                                  </option>
                                ))}
                              </optgroup>
                            )
                          );
                        })}
                      </NativeSelect>
                    </FormField>
                    <SubmitButton>Assign</SubmitButton>
                  </ActionForm>
                ) : (
                  <p className="text-sm text-muted-foreground">{manage ? "Add your first project or cost centre below, then assign transactions to it here." : "Ask an administrator to add projects or cost centres first."}</p>
                )}
              </CardContent>
            </Card>

            {manage && (
            <Card>
              <CardHeader>
                <CardTitle>Add a project or cost centre</CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                <ActionForm action={addDimension.bind(null, ws)} className="grid gap-4">
                  <FormField label="Type" htmlFor="d-new-kind" required>
                    <NativeSelect id="d-new-kind" name="kind">
                      {kinds.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="Name" htmlFor="d-name" required>
                    <Input id="d-name" name="name" maxLength={120} placeholder="e.g. Website redesign, Chennai branch" required />
                  </FormField>
                  <SubmitButton variant="outline">Add</SubmitButton>
                </ActionForm>
                {kinds.map((k) => {
                  const list = dimensions.filter((d) => d.kind === k);
                  return (
                    list.length > 0 && (
                      <div key={k} className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground">{k}s</p>
                        <div className="flex flex-wrap gap-1.5">
                          {list.map((d) => (
                            <Badge key={d.id} variant={k === "Project" ? "default" : "info"}>
                              {d.name}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )
                  );
                })}
              </CardContent>
            </Card>
            )}
          </div>
        )}
      </div>
    </>
  );
}
