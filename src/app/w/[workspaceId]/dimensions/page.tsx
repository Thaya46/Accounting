import { FolderKanban } from "lucide-react";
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

export default async function Dimensions({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string; to?: string; kind?: string }> }) {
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
  const kind = input.kind === "Cost centre" ? "Cost centre" : "Project";

  const [dimensions, totals] = await Promise.all([
    prisma.$queryRaw<{ id: string; kind: string; name: string }[]>`SELECT id,kind,name FROM reporting_dimensions WHERE "workspaceId"=${ws} ORDER BY kind,name`,
    prisma.$queryRaw<{ name: string | null; income: string; expenses: string }[]>`SELECT d.name,
      sum(CASE WHEN a.type='INCOME' THEN l.credit-l.debit ELSE 0 END)::text AS income,
      sum(CASE WHEN a.type='EXPENSE' THEN l.debit-l.credit ELSE 0 END)::text AS expenses
      FROM journal_lines l JOIN journal_entries j ON j.id=l."journalEntryId" JOIN accounts a ON a.id=l."accountId"
      LEFT JOIN transactions t ON t."workspaceId"=j."workspaceId" AND (t."journalEntryId"=j.id OR t."reversalEntryId"=j.id)
      LEFT JOIN transaction_dimensions td ON td."transactionId"=t.id AND td.kind=${kind}
      LEFT JOIN reporting_dimensions d ON d.id=td."dimensionId"
      WHERE j."workspaceId"=${ws} AND j.date BETWEEN ${from} AND ${to} AND a.type IN ('INCOME','EXPENSE')
      GROUP BY d.id,d.name ORDER BY d.name`,
  ]);
  const manage = ctx.permissions.has("SETTINGS_MANAGE");
  const money = (amount: ReturnType<typeof dec> | string) => formatMoney(amount, ctx.workspace.defaultCurrency);
  const profit = (amount: ReturnType<typeof dec>) => <span className={cn("font-medium tabular", amount.gt(0) ? "text-income" : amount.lt(0) ? "text-expense" : undefined)}>{money(amount)}</span>;
  const income = totals.reduce((sum, r) => sum.plus(r.income), dec(0));
  const expenses = totals.reduce((sum, r) => sum.plus(r.expenses), dec(0));
  const kinds = ["Project", "Cost centre"] as const;

  return (
    <>
      <PageHeader
        title="Projects and cost centres"
        description="Tag transactions with a project (a job or client) or a cost centre (a branch or department) to see which ones make money."
      />

      <div className={cn("grid items-start gap-6", manage && "lg:grid-cols-3")}>
        <Card className="overflow-hidden lg:col-span-2">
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
                  <TR key={r.name ?? ""}>
                    <TD className="pl-6">{r.name ? <span className="font-medium">{r.name}</span> : <span className="text-muted-foreground">Not assigned</span>}</TD>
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

        {manage && (
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Assign a transaction</CardTitle>
                <CardDescription>The whole transaction counts towards the one you choose.</CardDescription>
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
                  <p className="text-sm text-muted-foreground">Add your first project or cost centre below, then assign transactions to it here.</p>
                )}
              </CardContent>
            </Card>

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
          </div>
        )}
      </div>
    </>
  );
}
