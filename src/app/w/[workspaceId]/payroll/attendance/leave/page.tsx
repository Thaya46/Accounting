import Link from "next/link";
import { Users } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { leaveOverview } from "@/lib/accounting/attendance";
import { encashment } from "@/lib/accounting/benefit-rules";
import { monthlyWages, nextOpenMonth } from "@/lib/accounting/benefits";
import { describeAccrual } from "@/lib/accounting/leave-rules";
import { monthLabel, payrollSettings } from "@/lib/accounting/payroll";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayrollTabs } from "../../tabs";
import { InlineAction } from "../../inline-action";
import { removeAdjustmentAction, undoEncashmentAction } from "../../attendance-actions";
import { AttendanceNav } from "../sub-nav";
import { AdjustForm, EncashForm, OpeningsForm } from "./forms";

export const metadata = { title: "Leave balances" };

const n = (v: number) => String(Math.round(v * 10) / 10);

export default async function LeaveBalances({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ employee?: string }> }) {
  const { workspaceId: ws } = await params;
  const { employee } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const view = await leaveOverview(ctx, employee);
  const d = view.detail;
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const encashable = d?.balances.filter((b) => b.type.encashable && b.balance.balance > 0) ?? [];
  // What one day's leave is worth, and the first month it could be paid with.
  const [person, settings, month] = d && encashable.length
    ? await Promise.all([
        prisma.employee.findUnique({ where: { id: d.id }, include: { salary: { include: { component: true } } } }), payrollSettings(prisma, ws), nextOpenMonth(prisma, ws, view.today.slice(0, 7)),
      ])
    : [null, null, null];
  const wages = person && settings ? monthlyWages(person, settings) : null;

  return (
    <>
      <PageHeader title="Payroll" description="What leave each employee has earned, taken and still has." />
      <PayrollTabs workspaceId={ws} current="ATTENDANCE" />
      <AttendanceNav workspaceId={ws} current="LEAVE" />

      {!d && view.unopened.length > 0 && (
        <Alert variant="info" title="Opening balances to enter" className="mb-6">
          {view.unopened.length > 4 ? `${view.unopened.length} employees were` : `${view.unopened.map((e) => e.name).join(", ")} ${view.unopened.length === 1 ? "was" : "were"}`} here before {formatDate(view.from)}. Until you enter what leave they had that day, their balances count only what came after.
        </Alert>
      )}

      {d && (
        <Card className="mb-6 border-primary/40">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>
                {d.name} <span className="font-mono text-sm font-normal text-muted-foreground">{d.code}</span>
              </CardTitle>
              <CardDescription>
                Joined {formatDate(d.joined)}
                {d.left && `, left ${formatDate(d.left)}`}. Leave year {formatDate(view.year.from)} to {formatDate(view.year.to)}.
              </CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link href={`/w/${ws}/payroll/attendance/leave`}>Close</Link>
            </Button>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="overflow-x-auto">
              <Table className="min-w-[640px]">
                <THead>
                  <TR>
                    <TH>This leave year</TH>
                    <TH className="text-right">Brought in</TH>
                    <TH className="text-right">Earned</TH>
                    <TH className="text-right">Adjusted</TH>
                    <TH className="text-right">Taken</TH>
                    <TH className="text-right">Paid out</TH>
                    <TH className="text-right">Balance</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.balances.map(({ type, balance }) => {
                    const y = balance.years[balance.years.length - 1];
                    return (
                      <TR key={type.id}>
                        <TD>
                          <span className="font-medium">{type.name}</span>
                          <span className="block text-xs text-muted-foreground">{describeAccrual(type)}</span>
                        </TD>
                        <TD className="text-right tabular">{n(y?.opening ?? balance.balance)}</TD>
                        <TD className="text-right tabular">
                          {n(y?.credited ?? 0)}
                          {balance.pending > 0 && <span className="block text-xs text-muted-foreground">{n(balance.pending)} once enough days are worked</span>}
                        </TD>
                        <TD className="text-right tabular">{y?.adjusted ? n(y.adjusted) : "–"}</TD>
                        <TD className="text-right tabular">{y?.taken ? n(y.taken) : "–"}</TD>
                        <TD className="text-right tabular">{y?.encashed ? n(y.encashed) : "–"}</TD>
                        <TD className="text-right font-semibold tabular">
                          <span className={balance.balance < 0 ? "text-expense" : undefined}>{n(balance.balance)}</span>
                          {balance.overLimit > 0 && <span className="block text-xs font-normal text-warning">{n(balance.overLimit)} lapse after {formatDate(view.year.to)} unless used</span>}
                          {balance.planned > 0 && <span className="block text-xs font-normal text-muted-foreground">{n(balance.planned)} already booked ahead</span>}
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            </div>

            <div className="grid items-start gap-6 lg:grid-cols-2">
              <section className="space-y-3">
                <h3 className="text-sm font-semibold">Opening balances on {formatDate(d.joined > view.from ? d.joined : view.from)}</h3>
                <p className="text-xs text-muted-foreground">What they had when balances started here, from your old register. Nothing earned or taken before that day is counted again.</p>
                <OpeningsForm key={d.id} workspaceId={ws} employeeId={d.id} types={d.balances.map((b) => ({ id: b.type.id, name: b.type.name }))} values={d.openings} />
              </section>
              <section className="space-y-3">
                <h3 className="text-sm font-semibold">Add or take off days</h3>
                <p className="text-xs text-muted-foreground">Compensatory leave for working on a holiday, leave that was refused, or a correction.</p>
                <AdjustForm workspaceId={ws} employeeId={d.id} types={d.balances.map((b) => ({ id: b.type.id, name: b.type.name }))} today={view.today} />
              </section>
              {encashable.length > 0 && month && settings && wages && !d.left && (
                <section className="space-y-3">
                  <h3 className="text-sm font-semibold">Pay out unused leave</h3>
                  <p className="text-xs text-muted-foreground">
                    A day is worth {money(encashment(1, wages, settings.leaveDivisor))}: monthly wages of {money(wages.toFixed(2))} ÷ {settings.leaveDivisor}. Taxed as salary. For someone leaving, use{" "}
                    <Link href={`/w/${ws}/payroll/gratuity?leaving=${d.id}`} className="text-primary underline">
                      Gratuity and leaving
                    </Link>
                    .
                  </p>
                  <EncashForm workspaceId={ws} employeeId={d.id} types={encashable.map((b) => ({ id: b.type.id, name: b.type.name, balance: b.balance.balance, over: b.balance.overLimit }))} today={view.today} month={month} minDate={view.from} />
                </section>
              )}
              <section className="space-y-3">
                <h3 className="text-sm font-semibold">Away since {formatDate(view.year.from)}</h3>
                {d.runs.length ? (
                  <ul className="max-h-72 divide-y overflow-y-auto text-sm">
                    {d.runs.map((r) => (
                      <li key={`${r.from}${r.what}`} className="flex justify-between gap-3 py-1.5">
                        <span>
                          {formatDate(r.from)}
                          {r.to !== r.from && ` to ${formatDate(r.to)}`}
                          <span className="block text-xs text-muted-foreground">
                            {r.what}
                            {r.note && `: ${r.note}`}
                          </span>
                        </span>
                        <span className="whitespace-nowrap tabular">
                          {n(r.days)} {r.days === 1 ? "day" : "days"}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">No leave or absence recorded.</p>
                )}
              </section>
              {d.entries.length > 0 && (
                <section className="space-y-3 lg:col-span-2">
                  <h3 className="text-sm font-semibold">Changes to balances</h3>
                  <ul className="divide-y text-sm">
                    {d.entries.map((e) => (
                      <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                        <span>
                          {formatDate(e.date)} · {e.type} {e.kind === "ENCASHED" ? `${n(e.days)} paid out` : `${e.days > 0 ? "+" : ""}${n(e.days)}`}
                          {e.extra && ` (${money(e.extra.amount)} with ${monthLabel(e.extra.month)})`}
                          <span className="block text-xs text-muted-foreground">
                            {e.note && `${e.note} · `}
                            {e.by}
                          </span>
                        </span>
                        {(e.kind === "ADJUST" || (e.extra && !e.extra.settlement)) && <InlineAction action={e.extra ? undoEncashmentAction.bind(null, ws, e.extra.id) : removeAdjustmentAction.bind(null, ws, e.id)}>Take back</InlineAction>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Balances today</CardTitle>
          <CardDescription>
            Kept from {formatDate(view.from)}. Choose an employee to enter opening balances, make a correction or pay out unused leave.
          </CardDescription>
        </CardHeader>
        {view.rows.length ? (
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Employee</TH>
                  {view.types.map((t) => (
                    <TH key={t.id} className="text-right last:pr-6" title={describeAccrual(t)}>
                      {t.name}
                    </TH>
                  ))}
                </TR>
              </THead>
              <TBody>
                {view.rows.map((r) => (
                  <TR key={r.id} className={r.id === d?.id ? "bg-primary/5" : undefined}>
                    <TD className="pl-6">
                      <Link href={`/w/${ws}/payroll/attendance/leave?employee=${r.id}`} className="font-medium text-primary hover:underline">
                        {r.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {r.code}
                        {r.left && ` · leaving ${formatDate(r.left)}`}
                      </span>
                    </TD>
                    {r.balances.map((b, i) => (
                      <TD key={view.types[i].id} className="text-right tabular last:pr-6">
                        <span className={b.balance < 0 ? "font-semibold text-expense" : "font-medium"}>{n(b.balance)}</span>
                        {b.pending > 0 && <span className="block text-xs text-muted-foreground">+{n(b.pending)} later</span>}
                        {b.overLimit > 0 && view.types[i].carryLimit !== 0 && (
                          <Badge variant="warning" className="ml-1">
                            {n(b.overLimit)} over limit
                          </Badge>
                        )}
                      </TD>
                    ))}
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        ) : (
          <CardContent>
            <EmptyState icon={Users} title="No employees yet" description="Add employees to keep their leave here." />
          </CardContent>
        )}
      </Card>
    </>
  );
}
