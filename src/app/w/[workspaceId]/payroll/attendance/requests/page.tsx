import Link from "next/link";
import { CalendarCheck, ThumbsDown, ThumbsUp } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime } from "@/lib/dates";
import { dayWord, leaveRequests, spanText, type RequestStatus } from "@/lib/accounting/leave-requests";
import { ReasonButton } from "@/components/ui/ask-first";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";
import { decideLeaveAction, undoLeaveAction } from "../../staff-actions";
import { InlineAction } from "../../inline-action";
import { PayrollTabs } from "../../tabs";
import { AttendanceNav } from "../sub-nav";

export const metadata = { title: "Leave requests" };

const n = (v: number) => String(Math.round(v * 10) / 10);
const STATUS: Record<RequestStatus, { label: string; badge: "warning" | "success" | "danger" | "muted" }> = {
  PENDING: { label: "Waiting", badge: "warning" }, APPROVED: { label: "Approved", badge: "success" }, REJECTED: { label: "Refused", badge: "danger" }, CANCELLED: { label: "Taken back", badge: "muted" },
};

export default async function LeaveRequests({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const { pending, decided } = await leaveRequests(ctx);
  return (
    <>
      <PageHeader title="Payroll" description="Leave employees ask for. Approving it marks the days on the month sheet." />
      <PayrollTabs workspaceId={ws} current="ATTENDANCE" />
      <AttendanceNav workspaceId={ws} current="REQUESTS" />
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Waiting for you</CardTitle>
          </CardHeader>
          {pending.length === 0 ? (
            <EmptyState icon={CalendarCheck} title="Nothing waiting" description="Employees with a login ask for leave from their own page." action={<Link href={`/w/${ws}/payroll/employees`} className="text-sm font-medium text-primary hover:underline">Give employees a login</Link>} />
          ) : (
            <CardContent>
              <ul className="divide-y">
                {pending.map((r) => (
                  <li key={r.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0 space-y-1 text-sm">
                      <p>
                        <Link href={`/w/${ws}/payroll/attendance/leave?employee=${r.employee.id}`} className="font-semibold text-primary hover:underline">{r.employee.name}</Link>
                        {r.employee.department && <span className="text-muted-foreground">, {r.employee.department}</span>}
                      </p>
                      <p>
                        <span className="font-medium">{r.type}</span>, {spanText(r.from, r.to)} ({dayWord(r.days)})
                      </p>
                      {r.note && <p className="text-muted-foreground">“{r.note}”</p>}
                      <p className="text-xs text-muted-foreground">
                        {r.unopened && "Their opening leave balance isn't entered yet. "}
                        {r.left !== null && <span className={cn(r.left < 0 && "font-medium text-warning")}>{r.left < 0 ? `${n(-r.left)} more than they have. ` : `${n(r.left)} left after this. `}</span>}
                        {r.away.length > 0 && `Also away then: ${r.away.slice(0, 5).join(", ")}${r.away.length > 5 ? ` and ${r.away.length - 5} more` : ""}. `}
                        Asked on {formatDate(r.at)}.
                      </p>
                    </div>
                    {r.own ? (
                      <p className="max-w-56 text-sm text-muted-foreground">This is your own request, so someone else has to decide.</p>
                    ) : (
                      <div className="flex shrink-0 flex-wrap items-start gap-2">
                        <InlineAction variant="success" action={decideLeaveAction.bind(null, ws, r.id, true)}>
                          <ThumbsUp /> Approve
                        </InlineAction>
                        <ReasonButton action={decideLeaveAction.bind(null, ws, r.id, false)} variant="outline" icon={<ThumbsDown />} label="Refuse" title={`Refuse ${r.employee.name}'s leave`} description={`${r.type}, ${spanText(r.from, r.to)}. They are told the reason.`} submit="Refuse it" />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </CardContent>
          )}
        </Card>
        {decided.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Decided</CardTitle>
              <CardDescription>The latest 50.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y text-sm">
                {decided.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 py-3 first:pt-0 last:pb-0">
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{r.employee.name}</span>
                        <Badge variant={STATUS[r.status].badge}>{STATUS[r.status].label}</Badge>
                      </span>
                      <span className="block text-muted-foreground">
                        {r.type}, {spanText(r.from, r.to)} ({dayWord(r.days)})
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {r.decidedBy && r.decidedAt ? `${r.decidedBy}, ${formatDateTime(r.decidedAt, ctx.workspace.timeZone)}` : r.status === "CANCELLED" ? "Cancelled by the employee" : ""}
                        {r.reason && `: ${r.reason}`}
                      </span>
                    </span>
                    {r.status === "APPROVED" && (
                      <ReasonButton action={undoLeaveAction.bind(null, ws, r.id)} label="Take back" title={`Take back ${r.employee.name}'s leave`} description={`${r.type}, ${spanText(r.from, r.to)}. The days are cleared on the month sheet, and they are told.`} submit="Take it back" />
                    )}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
