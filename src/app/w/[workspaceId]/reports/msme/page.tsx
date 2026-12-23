import Link from "next/link";
import { AlarmClock, Building2, Percent, Wallet } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { halfOf, halfYear, MSME_ACTIVITY_LABEL, MSME_DEFAULT_DAYS, MSME_MAX_DAYS, MSME_TYPE_LABEL, msmeBills, msmeYearEnd, RBI_BANK_RATE } from "@/lib/accounting/msme";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { KpiCard } from "@/components/dashboard/kpi-card";

export const metadata = { title: "MSME payments" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^\d{1,2}(\.\d{1,2})?$/;

export default async function MsmePayments({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ asOf?: string; rate?: string; fy?: string; half?: string; show?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "REPORTS_VIEW");
  const sp = await searchParams;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const asOf = ISO.test(sp.asOf ?? "") && sp.asOf! <= today ? sp.asOf! : today;
  const rate = RATE.test(sp.rate ?? "") ? sp.rate! : RBI_BANK_RATE;
  const thisFy = Number(today.slice(5, 7)) >= 4 ? Number(today.slice(0, 4)) : Number(today.slice(0, 4)) - 1;
  const fy = /^\d{4}$/.test(sp.fy ?? "") && Number(sp.fy) <= thisFy && Number(sp.fy) >= 2023 ? Number(sp.fy) : Number(today.slice(5, 7)) >= 4 && Number(today.slice(5, 7)) <= 5 ? thisFy - 1 : thisFy;
  const lastHalf = halfOf(today) === `${thisFy}-H1` ? `${thisFy - 1}-H2` : `${thisFy}-H1`;
  const half = /^\d{4}-H[12]$/.test(sp.half ?? "") ? sp.half! : lastHalf;
  const showAll = sp.show === "all";
  const money = (v: string) => formatMoney(v, "INR", { decimals: true });

  const [suppliers, bills, year] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId: ws, type: "LIABILITY", msmeType: { not: null } }, select: { id: true, name: true, msmeType: true, msmeActivity: true, udyamNumber: true, msmeAgreedDays: true }, orderBy: { name: "asc" } }),
    msmeBills(ws, asOf, rate),
    msmeYearEnd(ws, fy, today),
  ]);
  const open = bills.filter((b) => dec(b.unpaid).gt(0));
  const overdue = open.filter((b) => b.overdueDays > 0);
  const lateOrOpen = bills.filter((b) => dec(b.unpaid).gt(0) || dec(b.paidLate).gt(0));
  const listed = (showAll ? bills : lateOrOpen).slice().sort((a, b) => b.overdueDays - a.overdueDays || a.due.localeCompare(b.due));
  const sum = (list: typeof bills, k: "unpaid" | "interest") => list.reduce((s, b) => s.plus(b[k]), dec(0)).toFixed(2);
  const h = halfYear(half);
  // The half-year running now, then the six before it.
  const halves = [halfOf(today)];
  for (let i = 0; i < 6; i++) {
    const p = halves[halves.length - 1];
    halves.push(p.endsWith("H2") ? `${p.slice(0, 4)}-H1` : `${Number(p.slice(0, 4)) - 1}-H2`);
  }
  const keep = { asOf, rate, fy: String(fy), half };
  const link = (patch: Record<string, string>) => `?${new URLSearchParams({ ...keep, ...patch })}`;

  return (
    <>
      <PageHeader
        title="MSME payments"
        description={`Micro and small suppliers must be paid within the days agreed in writing, at most ${MSME_MAX_DAYS} days after accepting the goods or services (${MSME_DEFAULT_DAYS} days with no agreement). Later, section 16 interest runs at three times the RBI bank rate, compounded monthly, and the amount is deducted for income tax only when paid (section 43B(h)).`}
        actions={
          <form className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-xs text-muted-foreground">
              As on
              <Input type="date" name="asOf" defaultValue={asOf} max={today} className="h-9 w-40" />
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              RBI bank rate %
              <Input name="rate" defaultValue={rate} inputMode="decimal" className="h-9 w-24" />
            </label>
            <input type="hidden" name="fy" value={fy} />
            <input type="hidden" name="half" value={half} />
            <Button type="submit" variant="outline" size="sm" className="h-9">
              View
            </Button>
          </form>
        }
      />

      {suppliers.length === 0 ? (
        <Card>
          <EmptyState
            icon={Building2}
            title="No supplier is marked as MSME yet"
            description="Open a supplier in Customers & Vendors and set its MSME type and Udyam registration number. Bills from it then show here."
            action={
              <Button asChild size="sm">
                <Link href={`/w/${ws}/contacts`}>Customers & Vendors</Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="MSME suppliers" value={String(suppliers.length)} plain currency="" icon={Building2} tone="blue" footnote={`${suppliers.filter((s) => (s.msmeType === "MICRO" || s.msmeType === "SMALL") && s.msmeActivity !== "TRADING").length} covered by sections 15 and 16`} />
            <KpiCard label="Owed to them" value={sum(open, "unpaid")} currency="INR" icon={Wallet} tone="teal" footnote={`${open.length} bill${open.length === 1 ? "" : "s"} on ${formatDate(asOf)}`} />
            <KpiCard label="Past the due date" value={sum(overdue, "unpaid")} currency="INR" icon={AlarmClock} tone="amber" footnote={`${overdue.length} bill${overdue.length === 1 ? "" : "s"}`} />
            <KpiCard label="Section 16 interest" value={sum(bills, "interest")} currency="INR" icon={Percent} tone="expense" footnote={`At ${dec(rate).times(3).toString()}% a year, compounded monthly; not deductible`} />
          </div>

          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Bills {showAll ? "" : "owed or paid late "}on {formatDate(asOf)}</CardTitle>
              <CardDescription>
                {showAll ? "All bills of MSME suppliers. " : "Bills still owed, and bills paid after their due date. "}
                <Link href={link({ show: showAll ? "" : "all" })} className="text-primary hover:underline">
                  {showAll ? "Show only owed or late" : "Show all bills"}
                </Link>
              </CardDescription>
            </CardHeader>
            {listed.length === 0 ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">Nothing owed or paid late.</p>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <THead>
                    <TR>
                      <TH className="pl-6">Supplier</TH>
                      <TH>Bill</TH>
                      <TH>Due</TH>
                      <TH className="text-right">Amount</TH>
                      <TH className="text-right">Paid</TH>
                      <TH className="text-right">Owed</TH>
                      <TH className="pr-6 text-right">Interest</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {listed.map((b) => (
                      <TR key={b.transactionId ?? `${b.supplierId}|${b.number}`} className="align-top">
                        <TD className="pl-6">
                          <p className="font-medium">{b.supplier}</p>
                          <p className="text-xs text-muted-foreground">
                            {MSME_TYPE_LABEL[b.type]} · {b.activity ? MSME_ACTIVITY_LABEL[b.activity] : "activity not set"}
                            {!b.covered && " · not covered by s.15–16"}
                          </p>
                        </TD>
                        <TD>
                          <Link href={b.transactionId ? `/w/${ws}/transactions/${b.transactionId}` : `/w/${ws}/accounts/${b.supplierId}`} className="text-primary hover:underline">
                            {b.number}
                          </Link>
                          <span className="block text-xs text-muted-foreground">{formatDate(b.date)}</span>
                        </TD>
                        <TD>
                          {formatDate(b.due)}
                          <span className="block text-xs text-muted-foreground">{b.agreedDays ? `${Math.min(b.agreedDays, MSME_MAX_DAYS)} days agreed` : `${MSME_DEFAULT_DAYS} days, no agreement`}</span>
                          {b.overdueDays > 0 && <Badge variant="warning" className="mt-1">{b.overdueDays} days late</Badge>}
                        </TD>
                        <TD className="text-right tabular">{money(b.amount)}</TD>
                        <TD className="text-right tabular">
                          {money(b.paid)}
                          {b.payments.map((p, i) => (
                            <span key={i} className="block text-xs text-muted-foreground">
                              {p.kind === "NOTE" ? "Debit note" : "Paid"} {formatDate(p.date)}
                              {p.daysLate > 0 ? `, ${p.daysLate} days late` : ""}
                            </span>
                          ))}
                        </TD>
                        <TD className="text-right tabular">{dec(b.unpaid).gt(0) ? money(b.unpaid) : "—"}</TD>
                        <TD className="pr-6 text-right tabular">{dec(b.interest).gt(0) ? money(b.interest) : "—"}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            )}
          </Card>

          <Card className="overflow-hidden">
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>Income tax: section 43B(h)</CardTitle>
                <CardDescription>
                  Tax year April {fy} to March {fy + 1}. What was owed on 31 March {fy + 1} to covered suppliers and not paid within its due date is added back to income this year and deducted in the year it is paid (section 37(2)(g) of the Income-tax Act 2025 from April 2026). The expense part only: GST taken as credit is left out. Capital purchases are not deducted as an expense: leave them out.
                </CardDescription>
              </div>
              <form className="flex items-end gap-2">
                {Object.entries({ ...keep, fy: undefined }).map(([k, v]) => v && <input key={k} type="hidden" name={k} value={v} />)}
                <select name="fy" defaultValue={fy} aria-label="Tax year" className="h-9 rounded-lg border border-input bg-card px-2 text-sm">
                  {Array.from({ length: Math.max(1, thisFy - 2023 + 1) }, (_, i) => thisFy - i).map((y) => (
                    <option key={y} value={y}>
                      {y}-{String(y + 1).slice(2)}
                    </option>
                  ))}
                </select>
                <Button type="submit" variant="outline" size="sm" className="h-9">
                  View
                </Button>
              </form>
            </CardHeader>
            {year.rows.length === 0 ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">Nothing owed to covered suppliers {year.running ? "now" : `on ${formatDate(year.yearEnd)}`} for bills of that year.</p>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                {year.running && (
                  <Alert variant="info" className="mx-6 mb-4">
                    The year isn't over: these are owed now. Paid by 31 March {fy + 1}, they are deducted this year after all; the last column has bills not yet due.
                  </Alert>
                )}
                <Table>
                  <THead>
                    <TR>
                      <TH className="pl-6">Supplier and bill</TH>
                      <TH>Due</TH>
                      <TH className="text-right">{year.running ? "Owed now" : "Owed on 31 March"}</TH>
                      <TH className="text-right">Paid by the due date</TH>
                      <TH className="text-right">{year.running ? "Past due: pay by 31 March" : "Not deductible this year"}</TH>
                      <TH className="pr-6 text-right">Still time to pay</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {year.rows.map((r) => (
                      <TR key={r.transactionId ?? `${r.supplierId}|${r.number}`}>
                        <TD className="pl-6">
                          <p className="font-medium">{r.supplier}</p>
                          <Link href={r.transactionId ? `/w/${ws}/transactions/${r.transactionId}` : `/w/${ws}/accounts/${r.supplierId}`} className="text-xs text-primary hover:underline">
                            {r.number} · {formatDate(r.date)}
                          </Link>
                        </TD>
                        <TD>{formatDate(r.due)}</TD>
                        <TD className="text-right tabular">{money(r.unpaidAtYearEnd)}</TD>
                        <TD className="text-right tabular">{dec(r.paidInTime).gt(0) ? money(r.paidInTime) : "—"}</TD>
                        <TD className="text-right tabular font-medium">{dec(r.disallowed).gt(0) ? money(r.disallowed) : "—"}</TD>
                        <TD className="pr-6 text-right tabular">{dec(r.pending).gt(0) ? money(r.pending) : "—"}</TD>
                      </TR>
                    ))}
                    <TR className="bg-muted/40 font-semibold">
                      <TD className="pl-6">Total</TD>
                      <TD />
                      <TD className="text-right tabular">{money(year.totals.unpaidAtYearEnd)}</TD>
                      <TD className="text-right tabular">{money(year.totals.paidInTime)}</TD>
                      <TD className="text-right tabular">{money(year.totals.disallowed)}</TD>
                      <TD className="pr-6 text-right tabular">{money(year.totals.pending)}</TD>
                    </TR>
                  </TBody>
                </Table>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>MSME Form 1</CardTitle>
                <CardDescription>
                  Companies file it half-yearly on the MCA portal: what is owed to micro and small suppliers for more than {MSME_MAX_DAYS} days after acceptance, with the reasons. {h.label}: due {formatDate(h.due)}.
                </CardDescription>
              </div>
              <form className="flex items-end gap-2">
                {Object.entries({ ...keep, half: undefined }).map(([k, v]) => v && <input key={k} type="hidden" name={k} value={v} />)}
                <select name="half" defaultValue={half} aria-label="Half-year" className="h-9 rounded-lg border border-input bg-card px-2 text-sm">
                  {halves.map((x) => (
                    <option key={x} value={x}>
                      {halfYear(x).label}
                    </option>
                  ))}
                </select>
                <Button type="submit" variant="outline" size="sm" className="h-9">
                  View
                </Button>
              </form>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              {ctx.permissions.has("DATA_EXPORT") ? (
                <Button asChild variant="outline" size="sm">
                  <a href={`/api/w/${ws}/reports/msme-form1?half=${half}`}>Download Form 1 data (CSV)</a>
                </Button>
              ) : (
                <Alert variant="info">Downloading needs permission to export data.</Alert>
              )}
              <p className="text-xs text-muted-foreground">Add the reason for each delay before filing. Medium enterprises and traders are left out.</p>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
