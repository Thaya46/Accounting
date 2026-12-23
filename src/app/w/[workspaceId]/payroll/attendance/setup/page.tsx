import Link from "next/link";
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { ensureLeave, holidayList, leaveTypes } from "@/lib/accounting/attendance";
import { describeAccrual } from "@/lib/accounting/leave-rules";
import { payrollSettings } from "@/lib/accounting/payroll";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayrollTabs } from "../../tabs";
import { InlineAction } from "../../inline-action";
import { removeHolidayAction } from "../../attendance-actions";
import { AttendanceNav } from "../sub-nav";
import { CalendarForm, HolidaysForm, LeaveTypeForm } from "./forms";

export const metadata = { title: "Holidays and kinds of leave" };

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default async function LeaveSetup({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string; year?: string }> }) {
  const { workspaceId: ws } = await params;
  const { edit, year: wanted } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  await ensureLeave(prisma, ws, today);
  const thisYear = Number(today.slice(0, 4));
  const year = wanted && /^\d{4}$/.test(wanted) && Math.abs(Number(wanted) - thisYear) <= 5 ? Number(wanted) : thisYear;
  const [settings, types, holidays] = await Promise.all([payrollSettings(prisma, ws), leaveTypes(prisma, ws), holidayList(ws, year)]);
  const editing = edit && edit !== "new" ? types.find((t) => t.id === edit) : null;
  const base = `/w/${ws}/payroll/attendance/setup`;

  return (
    <>
      <PageHeader title="Payroll" description="The days nobody works, and the leave employees get." />
      <PayrollTabs workspaceId={ws} current="ATTENDANCE" />
      <AttendanceNav workspaceId={ws} current="SETUP" />

      {(edit === "new" || editing) && <LeaveTypeForm key={editing?.id ?? "new"} workspaceId={ws} value={editing ?? null} />}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Kinds of leave</CardTitle>
              <CardDescription>
                Earned leave starts at what section 32 of the Occupational Safety, Health and Working Conditions Code gives. Casual and sick leave are common starting points, not the law everywhere: set them to your state&apos;s rules and your own policy.
              </CardDescription>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link href={`${base}?edit=new`}>
                <Plus /> Add
              </Link>
            </Button>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Leave</TH>
                <TH className="pr-6">What it gives</TH>
              </TR>
            </THead>
            <TBody>
              {types.map((t) => (
                <TR key={t.id} className={t.isActive ? undefined : "opacity-60"}>
                  <TD className="pl-6">
                    <Link href={`${base}?edit=${t.id}`} className="font-medium text-primary hover:underline">
                      {t.name}
                    </Link>
                    <span className="ml-2 font-mono text-xs text-muted-foreground">{t.code}</span>
                    <span className="mt-1 flex flex-wrap gap-1">
                      <Badge variant={t.paid ? "success" : "warning"}>{t.paid ? "Paid" : "Without pay"}</Badge>
                      {t.encashable && <Badge variant="info">Can be paid out</Badge>}
                      {t.countOffs && <Badge variant="muted">Runs across offs</Badge>}
                      {!t.isActive && <Badge variant="muted">Not in use</Badge>}
                    </span>
                  </TD>
                  <TD className="pr-6 text-sm text-muted-foreground">{describeAccrual(t)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Working week and leave year</CardTitle>
          </CardHeader>
          <CardContent>
            <CalendarForm workspaceId={ws} weekdays={WEEKDAYS} values={{ weeklyOffs: settings.weeklyOffs, altSaturdays: settings.altSaturdays, leaveYearStart: settings.leaveYearStart, leaveFrom: settings.leaveFrom! }} today={today} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>Holidays in {year}</CardTitle>
              <span className="flex gap-1">
                <Button asChild variant="ghost" size="icon" aria-label="Year before">
                  <Link href={`${base}?year=${year - 1}`} scroll={false}>
                    <ChevronLeft />
                  </Link>
                </Button>
                <Button asChild variant="ghost" size="icon" aria-label="Year after">
                  <Link href={`${base}?year=${year + 1}`} scroll={false}>
                    <ChevronRight />
                  </Link>
                </Button>
              </span>
            </div>
            <CardDescription>Your own list: states and businesses differ.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {holidays.length ? (
              <ul className="divide-y text-sm">
                {holidays.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                    <span>
                      <span className="font-medium">{h.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatDate(h.date)}, {WEEKDAYS[new Date(`${h.date}T00:00:00Z`).getUTCDay()]}
                      </span>
                    </span>
                    <InlineAction action={removeHolidayAction.bind(null, ws, h.id)}>Remove</InlineAction>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={CalendarDays} title={`No holidays for ${year}`} description="Add them below, one to a line." />
            )}
            <HolidaysForm workspaceId={ws} year={year} />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
