import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, UserPlus, Users } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { addDays, todayInTimeZone } from "@/lib/dates";
import { attendanceMonth, monthAfter, monthBefore } from "@/lib/accounting/attendance";
import { isMonth } from "@/lib/accounting/payroll";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { PayrollTabs } from "../tabs";
import { AttendanceNav } from "./sub-nav";
import { LeaveForm } from "./leave-form";
import { Sheet } from "./sheet";

export const metadata = { title: "Attendance" };

export default async function Attendance({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { workspaceId: ws } = await params;
  const { month: wanted } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const furthest = addDays(today, 366).slice(0, 7);
  const month = wanted && isMonth(wanted) && wanted <= furthest ? wanted : today.slice(0, 7);
  const a = await attendanceMonth(ctx, month);
  const link = (m: string) => `/w/${ws}/payroll/attendance?month=${m}`;

  return (
    <>
      <PageHeader
        title="Payroll"
        description="Mark who was away. Days without pay go into the month's pay run by themselves."
        actions={
          a.rows.length > 0 && (
            <Button asChild variant="outline" size="sm">
              <a href={`/api/w/${ws}/payroll/export?kind=attendance&month=${month}`} download>
                <Download /> Attendance (CSV)
              </a>
            </Button>
          )
        }
      />
      <PayrollTabs workspaceId={ws} current="ATTENDANCE" />
      <AttendanceNav workspaceId={ws} current="SHEET" />

      <div className="mb-4 flex items-center gap-2">
        <Button asChild variant="outline" size="icon" aria-label="Month before">
          <Link href={link(monthBefore(month))}>
            <ChevronLeft />
          </Link>
        </Button>
        <h2 className="min-w-40 text-center text-lg font-semibold">{a.label}</h2>
        {month < furthest && (
          <Button asChild variant="outline" size="icon" aria-label="Month after">
            <Link href={link(monthAfter(month))}>
              <ChevronRight />
            </Link>
          </Button>
        )}
      </div>

      {a.posted && (
        <Alert variant="info" className="mb-4">
          Salaries for {a.label} are posted. Paid leave can still be recorded late, but days without pay can&apos;t change.
        </Alert>
      )}

      {a.rows.length ? (
        <div className="space-y-6">
          <Sheet key={month} workspaceId={ws} data={a} />
          <Card>
            <CardHeader>
              <CardTitle>Record leave for several days</CardTitle>
              <CardDescription>Weekly offs and holidays in between are skipped. It can run into other months.</CardDescription>
            </CardHeader>
            <CardContent>
              <LeaveForm workspaceId={ws} employees={a.rows.map((r) => ({ id: r.id, name: r.name, code: r.code }))} types={a.types.filter((t) => t.isActive)} defaultDate={today.startsWith(month) ? today : `${month}-01`} />
            </CardContent>
          </Card>
        </div>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <EmptyState
              icon={Users}
              title="Nobody on the rolls this month"
              description="Employees appear here from the month they join."
              action={
                <Button asChild>
                  <Link href={`/w/${ws}/payroll/employees?edit=new`}>
                    <UserPlus /> Add an employee
                  </Link>
                </Button>
              }
            />
          </CardContent>
        </Card>
      )}
    </>
  );
}
