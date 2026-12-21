import Link from "next/link";
import { CalendarPlus, Users } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatMoney } from "@/lib/money";
import { monthLabel, payRunList } from "@/lib/accounting/payroll";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { startRunAction } from "./actions";
import { PayrollTabs, RUN_STATUS } from "./tabs";

export const metadata = { title: "Payroll" };

export default async function Payroll({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const list = await payRunList(ctx);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });

  return (
    <>
      <PageHeader title="Payroll" description="Monthly salaries with PF, ESI, professional tax and TDS: work them out, post them to the books, pay them, and print payslips." />
      <PayrollTabs workspaceId={ws} current="RUNS" />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader>
            <CardTitle>Pay runs</CardTitle>
            <CardDescription>One a month. A draft can be changed; posting books the salaries and what is owed for PF, ESI, PT and TDS.</CardDescription>
          </CardHeader>
          {list.runs.length ? (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Month</TH>
                  <TH>Status</TH>
                  <TH className="text-right">Employees</TH>
                  <TH className="text-right">Gross</TH>
                  <TH className="pr-6 text-right">Net pay</TH>
                </TR>
              </THead>
              <TBody>
                {list.runs.map((r) => (
                  <TR key={r.id}>
                    <TD className="pl-6">
                      <Link href={`/w/${ws}/payroll/${r.id}`} className="font-medium text-primary hover:underline">
                        {monthLabel(r.month)}
                      </Link>
                      {r.entry && r.status !== "DRAFT" && <span className="block text-xs text-muted-foreground">Entry {r.entry.number}</span>}
                    </TD>
                    <TD>
                      <Badge variant={RUN_STATUS[r.status].variant}>{RUN_STATUS[r.status].label}</Badge>
                    </TD>
                    <TD className="text-right tabular">{r.people}</TD>
                    <TD className="text-right tabular">{money(r.gross)}</TD>
                    <TD className="pr-6 text-right tabular">{money(r.net)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <CardContent>
              <EmptyState icon={CalendarPlus} title="No pay runs yet" description="Add your employees and their salaries, then start a pay run for the month." />
            </CardContent>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Start a pay run</CardTitle>
            <CardDescription>
              {list.employees} active {list.employees === 1 ? "employee" : "employees"}. Everyone on the rolls during the month is included, with pay for the days they were there.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {list.employees ? (
              <ActionForm action={startRunAction.bind(null, ws)} className="space-y-3">
                <FormField label="Month" htmlFor="month" required>
                  <Input id="month" name="month" type="month" required max={list.thisMonth} defaultValue={list.suggested ?? list.thisMonth} />
                </FormField>
                <SubmitButton>
                  <CalendarPlus /> Start
                </SubmitButton>
              </ActionForm>
            ) : (
              <Button asChild>
                <Link href={`/w/${ws}/payroll/employees?edit=new`}>
                  <Users /> Add an employee
                </Link>
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
