import Link from "next/link";
import { Download, Gift, Landmark, Pencil, RotateCcw } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { bonusView, nextOpenMonth } from "@/lib/accounting/benefits";
import { monthLabel } from "@/lib/accounting/payroll";
import { cn } from "@/lib/utils";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayrollTabs } from "../tabs";
import { InlineAction } from "../inline-action";
import { undoBonusAction } from "../benefit-actions";
import { BonusLineForm, DeleteBonus, PayForm, ProvideForm, RateForm } from "./forms";

export const metadata = { title: "Bonus" };

export default async function Bonus({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ year?: string; line?: string }> }) {
  const { workspaceId: ws } = await params;
  const { year, line } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const v = await bonusView(ctx, year ? Number(year) : null);
  const money = (x: string) => formatMoney(x, ctx.workspace.defaultCurrency, { decimals: true });
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const r = v.run;
  const open = r && !r.month;
  const editing = open && line ? r.lines.find((l) => l.id === line) : null;
  const canPost = ctx.permissions.has("TRANSACTION_CREATE");
  const [accounts, month] = open
    ? await Promise.all([
        prisma.account.findMany({ where: { workspaceId: ws, isActive: true, subtype: { in: ["BANK", "CASH", "WALLET"] } }, orderBy: [{ subtype: "asc" }, { name: "asc" }], select: { id: true, name: true } }), nextOpenMonth(prisma, ws, today.slice(0, 7)),
      ])
    : [[], today.slice(0, 7)];
  const yearLink = (y: number) => `/w/${ws}/payroll/bonus?year=${y}`;

  return (
    <>
      <PageHeader
        title="Payroll"
        description="The yearly statutory bonus: worked out from the salaries posted, set aside in the books, and paid with the salaries or on its own."
        actions={
          r && (
            <Button asChild variant="outline" size="sm">
              <a href={`/api/w/${ws}/payroll/export?kind=bonus&id=${r.id}`} download>
                <Download /> Bonus register (CSV)
              </a>
            </Button>
          )
        }
      />
      <PayrollTabs workspaceId={ws} current="BONUS" />

      <nav aria-label="Accounting year" className="mb-4 flex flex-wrap gap-2">
        {v.years.map((y) => (
          <Link key={y.year} href={yearLink(y.year)} aria-current={y.year === v.year ? "page" : undefined} className={cn("rounded-lg border px-3 py-1.5 text-sm", y.year === v.year ? "border-primary bg-primary/10 font-medium" : "bg-card hover:bg-muted")}>
            {y.label}
          </Link>
        ))}
      </nav>

      <div className="mb-6 grid items-start gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Bonus for {v.label}</CardTitle>
            <CardDescription>
              For wages up to {money(v.limits.eligibility)} a month, on at most {money(v.limits.minimumWage && dec(v.limits.minimumWage).gt(v.limits.ceiling) ? v.limits.minimumWage : v.limits.ceiling)} a month, after 30 days&apos; work in the year. The law applies from 20 employees. Limits are in{" "}
              <Link href={`/w/${ws}/payroll/settings#benefits`} className="text-primary underline">
                Settings
              </Link>
              ; check them with your accountant.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <RateForm key={`${v.year}${r?.rate}`} workspaceId={ws} year={v.year} rate={r?.rate ?? null} disabled={Boolean(r?.month)} />
            <p className="text-sm text-muted-foreground">
              {v.over ? "It must reach employees' bank accounts by " : "The year isn't over yet, so the figures will change. It is due by "}
              <span className={cn("font-medium", v.over && v.dueBy < today && !r?.month ? "text-expense" : "text-foreground")}>{formatDate(v.dueBy)}</span>.
            </p>
            {v.missing.length > 0 && (
              <Alert variant="warning" title="Some months have no posted salaries here">
                {v.missing.length > 3 ? `${monthLabel(v.missing[0])} to ${monthLabel(v.missing[v.missing.length - 1])} (${v.missing.length} months)` : v.missing.map(monthLabel).join(", ")}. The bonus leaves them out. If salaries were paid in those months, enter each person&apos;s wages for the whole year by hand.
              </Alert>
            )}
          </CardContent>
        </Card>

        {r && (
          <Card>
            <CardHeader>
              <CardTitle>{money(r.totals.payable)}</CardTitle>
              <CardDescription>
                To pay {r.totals.people} {r.totals.people === 1 ? "person" : "people"}
                {dec(r.totals.paidEarlier).gt(0) && `, after ${money(r.totals.paidEarlier)} paid earlier`}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {r.provision && (
                <p className="flex flex-wrap items-center gap-2">
                  <Link href={`/w/${ws}/transactions/${r.provision.id}`} className="text-primary hover:underline">
                    Entry {r.provision.number}
                  </Link>
                  {money(r.provision.amount)} set aside on {formatDate(r.provision.date)}
                  {r.provision.status !== "POSTED" && <StatusBadge status={r.provision.status} />}
                </p>
              )}
              {open && r.provision?.live && !dec(r.provision.amount).eq(r.totals.payable) && (
                <Alert variant="warning">The bonus changed after it was set aside. Reverse that entry and book it again, so the books match.</Alert>
              )}
              {r.month && (
                <>
                  <p>
                    {r.advance ? (
                      <>
                        Paid on {formatDate(r.advance.date)} by{" "}
                        <Link href={`/w/${ws}/transactions/${r.advance.id}`} className="text-primary hover:underline">
                          entry {r.advance.number}
                        </Link>
                        {r.advance.status !== "POSTED" && (
                          <>
                            {" "}
                            <StatusBadge status={r.advance.status} />
                          </>
                        )}
                        . It shows on the {r.monthLabel} payslip, where it is also taxed.
                      </>
                    ) : (
                      `Being paid with the ${r.monthLabel} salaries${r.monthPosted ? ", which are posted" : ""}.`
                    )}
                  </p>
                  {r.advance?.live && r.advance.status === "POSTED" && (
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/w/${ws}/payroll/bonus/bank?run=${r.id}`}>
                        <Landmark /> Bank payment file
                      </Link>
                    </Button>
                  )}
                  {!r.monthPosted && (
                    <InlineAction variant="outline" action={undoBonusAction.bind(null, ws, r.id)}>
                      <RotateCcw /> Take it back
                    </InlineAction>
                  )}
                </>
              )}
              {!r.month && (r.provision?.live ? null : canPost && dec(r.totals.payable).gt(0) && <ProvideForm workspaceId={ws} id={r.id} date={v.to <= today ? v.to : today} min={v.from} max={today} />)}
              {!r.month && <DeleteBonus workspaceId={ws} id={r.id} label={v.label} />}
            </CardContent>
          </Card>
        )}
      </div>

      {editing && <BonusLineForm key={editing.id} workspaceId={ws} year={v.year} line={editing} currency={ctx.workspace.defaultCurrency} />}

      {r ? (
        <Card className="mb-6 min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Employees</CardTitle>
            <CardDescription>{open ? "Choose an employee to enter wages by hand, a bonus already paid (such as a festival bonus), or to leave them out." : "As it is being paid."}</CardDescription>
          </CardHeader>
          <div className="overflow-x-auto">
            <Table className="min-w-[720px]">
              <THead>
                <TR>
                  <TH className="min-w-48 pl-6">Employee</TH>
                  <TH className="text-right">Days worked</TH>
                  <TH className="text-right">Wages earned</TH>
                  <TH className="text-right">Wages counted</TH>
                  <TH className="text-right">Bonus at {r.rate}%</TH>
                  <TH className="text-right">Paid earlier</TH>
                  <TH className="pr-6 text-right">To pay</TH>
                </TR>
              </THead>
              <TBody>
                {r.lines.map((l) => (
                  <TR key={l.id} className={cn(l.id === editing?.id && "bg-primary/5", l.reason && "text-muted-foreground")}>
                    <TD className="pl-6">
                      {open ? (
                        <Link href={`${yearLink(v.year)}&line=${l.id}`} scroll={false} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                          {l.name} <Pencil className="h-3 w-3" />
                        </Link>
                      ) : (
                        <span className="font-medium">{l.name}</span>
                      )}
                      <span className="block text-xs text-muted-foreground">{l.reason ?? `${l.code}${l.inputs.wages || l.inputs.worked ? " · entered by hand" : ""}`}</span>
                    </TD>
                    <TD className="text-right tabular">{l.worked}</TD>
                    <TD className="text-right tabular">{money(l.earned)}</TD>
                    <TD className="text-right tabular">{l.reason ? "–" : money(l.wages)}</TD>
                    <TD className="text-right tabular">{l.reason ? "–" : money(l.bonus)}</TD>
                    <TD className="text-right tabular">{dec(l.paidEarlier).gt(0) ? money(l.paidEarlier) : "–"}</TD>
                    <TD className="pr-6 text-right font-medium tabular">{l.reason ? "–" : money(l.payable)}</TD>
                  </TR>
                ))}
                <TR className="bg-muted/50 font-semibold">
                  <TD className="pl-6">Total</TD>
                  <TD />
                  <TD />
                  <TD className="text-right tabular">{money(r.totals.wages)}</TD>
                  <TD className="text-right tabular">{money(r.totals.bonus)}</TD>
                  <TD className="text-right tabular">{money(r.totals.paidEarlier)}</TD>
                  <TD className="pr-6 text-right tabular">{money(r.totals.payable)}</TD>
                </TR>
              </TBody>
            </Table>
          </div>
        </Card>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <EmptyState icon={Gift} title={`No bonus worked out for ${v.label}`} description="Choose the rate above. Nothing goes into the books until you say so." />
          </CardContent>
        </Card>
      )}

      {open && dec(r.totals.payable).gt(0) && (
        <Card>
          <CardHeader>
            <CardTitle>Pay the bonus</CardTitle>
            <CardDescription>Either way it is on the payslip and in the year&apos;s TDS.</CardDescription>
          </CardHeader>
          <CardContent>
            <PayForm workspaceId={ws} id={r.id} accounts={accounts} month={month} today={today} canPost={canPost} total={money(r.totals.payable)} />
          </CardContent>
        </Card>
      )}
    </>
  );
}
