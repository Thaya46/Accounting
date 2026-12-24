import Link from "next/link";
import { UserPlus, Users } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { listComponents, listEmployees, payrollSettings } from "@/lib/accounting/payroll";
import { prisma } from "@/lib/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayrollTabs } from "../tabs";
import { employeeLogins } from "@/lib/accounting/staff";
import { EmployeeForm, type EmployeeFormValues } from "./employee-form";
import { EmployeeLogin } from "./login";

export const metadata = { title: "Employees" };

export default async function Employees({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string }> }) {
  const { workspaceId: ws } = await params;
  const { edit } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const [employees, components, settings, logins] = await Promise.all([listEmployees(ws), listComponents(ws), payrollSettings(prisma, ws), employeeLogins(ws)]);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const found = edit && edit !== "new" ? employees.find((e) => e.id === edit) : null;
  const values: EmployeeFormValues | null = found
    ? {
        id: found.id, code: found.code, name: found.name, designation: found.designation ?? "", department: found.department ?? "", gender: found.gender ?? "",
        dateOfBirth: found.dateOfBirth ? isoDate(found.dateOfBirth) : "", joinDate: isoDate(found.joinDate), leaveDate: found.leaveDate ? isoDate(found.leaveDate) : "",
        pan: found.pan ?? "", email: found.email ?? "", uan: found.uan ?? "", esiNumber: found.esiNumber ?? "", bankName: found.bankName ?? "", ifsc: found.ifsc ?? "", accountLast4: found.accountLast4 ?? "", hasAccount: Boolean(found.accountNumberEnc), fixedTerm: found.fixedTerm, gratuity: found.gratuity,
        pf: found.pf, pfFullWages: found.pfFullWages, eps: found.eps, esi: found.esi, pt: found.pt, isActive: found.isActive,
        salary: Object.fromEntries(found.salary.map((s) => [s.componentId, s.amount.toString()])),
      }
    : null;
  const editing = edit === "new" || values;

  return (
    <>
      <PageHeader
        title="Payroll"
        description="Employees and their monthly salary. Pay runs use the salary as it is when the month is worked out."
        actions={
          <Button asChild size="sm">
            <Link href={`/w/${ws}/payroll/employees?edit=new`}>
              <UserPlus /> Add an employee
            </Link>
          </Button>
        }
      />
      <PayrollTabs workspaceId={ws} current="EMPLOYEES" />
      {editing && (
        <EmployeeForm
          key={values?.id ?? "new"}
          workspaceId={ws}
          values={values}
          currency={ctx.workspace.defaultCurrency}
          esiCeiling={settings.esiCeiling}
          components={components.filter((c) => c.isActive || (values?.salary[c.id] ?? "") !== "").map((c) => ({ id: c.id, name: c.name, kind: c.kind === "DEDUCTION" ? "DEDUCTION" : "EARNING", variable: c.variable, isWage: c.isWage }))}
        />
      )}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Employees</CardTitle>
          <CardDescription>Monthly gross is the fixed earnings for a full month, before PF, ESI, PT and TDS. With a login, an employee sees their own payslips, asks for leave and claims expenses.</CardDescription>
        </CardHeader>
        {employees.length ? (
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Employee</TH>
                <TH>Joined</TH>
                <TH>Statutory</TH>
                <TH>Login</TH>
                <TH className="pr-6 text-right">Monthly gross</TH>
              </TR>
            </THead>
            <TBody>
              {employees.map((e) => (
                <TR key={e.id} className={e.isActive ? undefined : "opacity-60"}>
                  <TD className="pl-6">
                    <Link href={`/w/${ws}/payroll/employees?edit=${e.id}`} className="font-medium text-primary hover:underline">
                      {e.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">
                      {e.code}
                      {e.designation ? ` · ${e.designation}` : ""}
                      {e.department ? ` · ${e.department}` : ""}
                    </span>
                  </TD>
                  <TD className="whitespace-nowrap">
                    {formatDate(isoDate(e.joinDate))}
                    {e.leaveDate && <span className="block text-xs text-muted-foreground">Left {formatDate(isoDate(e.leaveDate))}</span>}
                  </TD>
                  <TD>
                    <span className="flex flex-wrap gap-1">
                      {e.pf && <Badge variant="info">PF</Badge>}
                      {e.esi && <Badge variant="info">ESI</Badge>}
                      {e.pt && <Badge variant="muted">PT</Badge>}
                      {!e.isActive && <Badge variant="muted">Inactive</Badge>}
                    </span>
                  </TD>
                  <TD>{(e.isActive || logins.has(e.id)) && <EmployeeLogin workspaceId={ws} employee={{ id: e.id, name: e.name, email: e.email }} login={logins.get(e.id) ?? null} canInvite={ctx.permissions.has("USERS_MANAGE")} />}</TD>
                  <TD className="pr-6 text-right tabular">{money(e.monthlyGross)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : (
          <CardContent>
            <EmptyState icon={Users} title="No employees yet" description="Add each employee with their joining date and monthly salary." />
          </CardContent>
        )}
      </Card>
    </>
  );
}
