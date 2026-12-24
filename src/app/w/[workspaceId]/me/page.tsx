import Link from "next/link";
import { CalendarDays, ChevronRight, FileText, Receipt, type LucideIcon } from "lucide-react";
import { prisma } from "@/lib/db";
import { formatDate, isoDate } from "@/lib/dates";
import { formatMoney, sumDec } from "@/lib/money";
import { myClaims } from "@/lib/accounting/expense-claims";
import { dayWord, myLeave, spanText } from "@/lib/accounting/leave-requests";
import { myPayslips } from "@/lib/accounting/my-pay";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/feedback";
import { loadMe, NotLinked } from "./guard";

export const metadata = { title: "My page" };

const n = (v: number) => String(Math.round(v * 10) / 10);

function Tile({ href, icon: Icon, title, main, sub }: { href: string; icon: LucideIcon; title: string; main: React.ReactNode; sub: React.ReactNode }) {
  return (
    <Link href={href} className="group flex items-start gap-4 rounded-2xl border border-border/80 bg-card p-5 shadow-card transition-colors hover:border-primary/40">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent text-primary">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-muted-foreground">{title}</span>
        <span className="mt-0.5 block text-xl font-bold tabular">{main}</span>
        <span className="mt-1 block text-sm text-muted-foreground">{sub}</span>
      </span>
      <ChevronRight className="mt-3 h-5 w-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

export default async function MyPage({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const { ctx, me } = await loadMe(ws);
  if (!me) return <><PageHeader title="My page" /><NotLinked company={ctx.workspace.companyName} /></>;
  const [pay, leave, claims, account] = await Promise.all([myPayslips(ctx, me, 1), myLeave(ctx, me), myClaims(ctx, me), prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id }, select: { email: true } })]);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const slip = pay.slips[0];
  const tracked = leave.types.filter((t) => t.tracked);
  const waiting = leave.requests.filter((r) => r.status === "PENDING");
  const next = leave.requests.filter((r) => r.status === "APPROVED" && r.to >= leave.today).at(-1);
  const due = claims.filter((c) => c.state === "TO_PAY" || c.state === "PAYING");
  const reviewing = claims.filter((c) => c.state === "SUBMITTED" || c.state === "BOOKING").length;
  const toFix = claims.filter((c) => c.state === "REJECTED").length;
  const drafts = claims.filter((c) => c.state === "DRAFT").length;
  const details: [string, string | null][] = [
    ["Employee code", me.code], ["Designation", me.designation], ["Department", me.department], ["Joined", formatDate(isoDate(me.joinDate))], ["Last day", me.leaveDate && formatDate(isoDate(me.leaveDate))],
    ["PAN", me.pan && `${me.pan.slice(0, 2)}•••••${me.pan.slice(-3)}`], ["UAN", me.uan], ["ESI number", me.esiNumber],
    ["Salary goes to", me.accountLast4 ? `${me.bankName ? `${me.bankName}, ` : ""}account ending ${me.accountLast4}` : null], ["You sign in as", account.email],
  ];

  return (
    <>
      <PageHeader title={`Hello, ${me.name.split(" ")[0]}`} description={`Your payslips, leave and expense claims at ${ctx.workspace.companyName}.`} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Tile href={`/w/${ws}/me/payslips`} icon={FileText} title="Latest payslip" main={slip ? money(slip.net) : "None yet"} sub={slip ? `${slip.month}, after deductions` : "They show here once salaries are posted"} />
        <Tile
          href={`/w/${ws}/me/leave`} icon={CalendarDays} title="Leave left"
          main={tracked.length ? tracked.map((t) => `${n(t.balance)} ${t.code}`).join(" · ") : "Not entered yet"}
          sub={waiting.length ? `${waiting.length === 1 ? "1 request is" : `${waiting.length} requests are`} waiting for approval` : next ? `Next: ${spanText(next.from, next.to)} (${dayWord(next.days)})` : "Ask for leave here"}
        />
        <Tile
          href={`/w/${ws}/me/claims`} icon={Receipt} title="Expense claims" main={due.length ? `${money(sumDec(due.map((c) => c.total)).toFixed(2))} to come` : "Nothing due"}
          sub={toFix ? `${toFix === 1 ? "1 claim was" : `${toFix} claims were`} sent back to you` : reviewing ? `${reviewing === 1 ? "1 claim is" : `${reviewing} claims are`} being reviewed` : drafts ? `${drafts === 1 ? "1 claim isn't" : `${drafts} claims aren't`} sent yet` : "Claim what you spent for work"}
        />
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Your details</CardTitle>
            <CardDescription>What payroll holds about you. If something is wrong, tell whoever runs payroll.</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
              {details.filter(([, v]) => v).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="break-words font-medium">{v}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Coming holidays</CardTitle>
          </CardHeader>
          <CardContent>
            {leave.calendar.holidays.length ? (
              <ul className="space-y-2 text-sm">
                {leave.calendar.holidays.slice(0, 5).map((h) => (
                  <li key={h.date} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0">{h.name}</span>
                    <Badge variant="muted">{formatDate(h.date)}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No holidays are entered yet.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
