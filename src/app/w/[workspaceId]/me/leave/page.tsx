import { CalendarDays } from "lucide-react";
import { formatDate } from "@/lib/dates";
import { dayWord, myLeave, spanText, type RequestStatus } from "@/lib/accounting/leave-requests";
import { Badge } from "@/components/ui/badge";
import { ConfirmButton } from "@/components/ui/ask-first";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { cancelLeaveAction } from "../actions";
import { loadMe, NotLinked } from "../guard";
import { AskLeave } from "./form";

export const metadata = { title: "My leave" };

const n = (v: number) => String(Math.round(v * 10) / 10);
const STATUS: Record<RequestStatus, { label: string; badge: "warning" | "success" | "danger" | "muted" }> = {
  PENDING: { label: "Waiting for approval", badge: "warning" }, APPROVED: { label: "Approved", badge: "success" }, REJECTED: { label: "Not approved", badge: "danger" }, CANCELLED: { label: "Cancelled", badge: "muted" },
};

export default async function MyLeavePage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const { ctx, me } = await loadMe(ws);
  if (!me) return <><PageHeader title="My leave" /><NotLinked company={ctx.workspace.companyName} /></>;
  const leave = await myLeave(ctx, me);
  const tracked = leave.types.filter((t) => t.tracked);
  return (
    <>
      <PageHeader title="My leave" description={`What you have left, and the leave you asked for. The leave year is ${formatDate(leave.year.from)} to ${formatDate(leave.year.to)}.`} />
      {tracked.length === 0 && <Alert variant="info" className="mb-6">Your leave balance hasn&apos;t been entered here yet. You can still ask for leave.</Alert>}
      {tracked.length > 0 && (
        <div className="mb-6 grid gap-3 grid-cols-2 lg:grid-cols-4">
          {tracked.map((t) => (
            <Card key={t.id} className="p-4">
              <p className="text-sm text-muted-foreground">{t.name}</p>
              <p className={`mt-1 text-2xl font-bold tabular ${t.balance < 0 ? "text-expense" : ""}`}>{n(t.balance)}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t.taken > 0 ? `${n(t.taken)} taken this year` : "None taken this year"}
                {t.waiting > 0 && `, ${n(t.waiting)} asked for`}
                {t.planned > 0 && `, ${n(t.planned)} booked ahead`}
              </p>
            </Card>
          ))}
        </div>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:order-2 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Ask for leave</CardTitle>
              <CardDescription>{leave.here ? "It goes to whoever runs payroll." : "You no longer work here, so leave can't be asked for."}</CardDescription>
            </CardHeader>
            {leave.here && (
              <CardContent>
                <AskLeave workspaceId={ws} leave={leave} />
              </CardContent>
            )}
          </Card>
          {leave.calendar.holidays.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Coming holidays</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5 text-sm">
                  {leave.calendar.holidays.map((h) => (
                    <li key={h.date} className="flex justify-between gap-3">
                      <span className="min-w-0">{h.name}</span>
                      <span className="shrink-0 text-muted-foreground">{formatDate(h.date)}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
        <Card className="lg:order-1 lg:col-span-3">
          <CardHeader>
            <CardTitle>Your requests</CardTitle>
          </CardHeader>
          {leave.requests.length === 0 ? (
            <EmptyState icon={CalendarDays} title="Nothing asked for yet" description="Leave you ask for shows here, with what was decided." />
          ) : (
            <CardContent>
              <ul className="divide-y">
                {leave.requests.map((r) => (
                  <li key={r.id} className="space-y-1.5 py-4 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <div className="min-w-0">
                        <p className="font-medium">{spanText(r.from, r.to)}</p>
                        <p className="text-sm text-muted-foreground">
                          {r.type}, {dayWord(r.days)}
                          {r.note && `. ${r.note}`}
                        </p>
                      </div>
                      <Badge variant={STATUS[r.status].badge}>{STATUS[r.status].label}</Badge>
                    </div>
                    {r.status !== "PENDING" && r.decidedBy && (
                      <p className="text-sm text-muted-foreground">
                        {r.decidedBy}
                        {r.reason ? `: ${r.reason}` : r.status === "APPROVED" ? " approved it." : ""}
                      </p>
                    )}
                    {r.open && (
                      <div className="-ml-3">
                        <ConfirmButton
                          action={cancelLeaveAction.bind(null, ws, r.id)} label={r.status === "APPROVED" ? "I don't need this leave" : "Cancel the request"} title="Cancel this leave?"
                          description={`${spanText(r.from, r.to)}, ${r.type.toLowerCase()}. ${r.status === "APPROVED" ? "Those days become working days again, and payroll is told." : "You can ask again later."}`} submit="Yes, cancel it"
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </CardContent>
          )}
        </Card>
      </div>
    </>
  );
}
