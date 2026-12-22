import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, Landmark } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { salaryQuarter, SALARY_TDS } from "@/lib/accounting/salary-tds";
import { isQuarter, quarterOf, quarterRange } from "@/lib/accounting/tds-rules";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TdsTabs } from "../tabs";
import { SalaryChallanForm } from "./challan-form";

export const metadata = { title: "TDS on salaries" };

function shift(quarter: string, by: number) {
  const n = Number(quarter.slice(0, 4)) * 4 + Number(quarter.slice(6)) - 1 + by;
  return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`;
}
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

export default async function SalaryTds({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { workspaceId: ws } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const quarter = sp.q && isQuarter(sp.q) ? sp.q : quarterOf(today);
  const q = await salaryQuarter(ctx, quarter);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const href = (to: string) => `/w/${ws}/tds/salary?q=${to}`;
  const next = shift(quarter, 1);
  const q4 = quarter.endsWith("Q4");
  const due = q.range.returnDue.TDS;
  const file = (name: string) => `/api/w/${ws}/tds/salary?q=${quarter}&file=${name}`;

  return (
    <>
      <PageHeader
        title="TDS and TCS"
        description={`Tax deducted from salaries in each quarter, the challans it was deposited with, and the data for the quarterly return, ${SALARY_TDS.return} (was ${SALARY_TDS.oldReturn}).`}
        actions={
          q.rows.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" size="sm">
                <a href={file("challans")}>
                  <Download /> Challans
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={file("deductees")}>
                  <Download /> Annexure I
                </a>
              </Button>
              {q4 && (
                <Button asChild variant="outline" size="sm">
                  <a href={file("annexure")}>
                    <Download /> Annexure II (salary for the year)
                  </a>
                </Button>
              )}
            </div>
          )
        }
      />
      <TdsTabs workspaceId={ws} current="SALARY" quarter={quarter} salary />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={href(shift(quarter, -1))} aria-label="Previous quarter">
            <ChevronLeft />
          </Link>
        </Button>
        <p className="min-w-44 text-center text-sm font-medium">{q.range.label}</p>
        <Button asChild variant="outline" size="sm">
          <Link href={href(next)} aria-label="Next quarter" aria-disabled={quarterRange(next).from > today}>
            <ChevronRight />
          </Link>
        </Button>
        {quarter !== quarterOf(today) && (
          <Link href={href(quarterOf(today))} className="text-sm text-primary hover:underline">
            This quarter
          </Link>
        )}
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Deducted this quarter" value={money(q.totals.deducted)} note={`${q.totals.employees} ${q.totals.employees === 1 ? "employee" : "employees"} · ${q.months.length} pay ${q.months.length === 1 ? "run" : "runs"}`} />
        <Tile label="Deposited" value={money(dec(q.totals.deducted).minus(q.totals.undeposited).toFixed(2))} note={`${q.challans.length} ${q.challans.length === 1 ? "challan" : "challans"}`} />
        <Tile label="Still to deposit" value={money(q.totals.undeposited)} note="Due by the 7th of the next month (30 April for March)" tone={dec(q.totals.undeposited).gt(0) ? "warning" : undefined} />
        <Tile label="Quarterly return" value={formatDate(due)} note={`${SALARY_TDS.return} (was ${SALARY_TDS.oldReturn})`} />
      </div>

      {q.missingPan.length > 0 && (
        <Alert variant="warning" title="PAN missing" className="mb-4">
          {q.missingPan.join(", ")} {q.missingPan.length === 1 ? "has" : "have"} no PAN. The return will show PANNOTAVBL, and TDS should be at least 20% (section 397(2)). Add the PAN on the employee.
        </Alert>
      )}
      {dec(q.totals.undeposited).gt(0) && (
        <Alert variant="warning" title="TDS not deposited yet" className="mb-4">
          {money(q.totals.undeposited)} deducted in this quarter has no deposit. Record the TDS payment on the pay run, with the challan&apos;s BSR code and serial number.
        </Alert>
      )}
      <Alert variant="info" className="mb-6" title="Filing the return">
        Enter these files in the return preparation utility (RPU) for {SALARY_TDS.return}, check them with the file validation utility (FVU) and upload the result on the e-filing portal.
        {q4 && " The Q4 return also carries each employee's salary and tax for the whole year (Annexure II); the certificates to employees, Form 130 (was Form 16), are downloaded from TRACES after it is filed and are due by 15 June."}
      </Alert>

      {q.missingChallan.length > 0 && (
        <Card className="mb-6 min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Deposits without challan details</CardTitle>
            <CardDescription>The return needs the BSR code and serial number printed on each challan. Add them here for deposits recorded before these were asked for.</CardDescription>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Pay run</TH>
                <TH className="text-right">Amount</TH>
                <TH className="pr-6">Challan</TH>
              </TR>
            </THead>
            <TBody>
              {q.missingChallan.map((p) => (
                <TR key={p.id}>
                  <TD className="pl-6">
                    {monthName(p.month)}
                    <span className="block text-xs text-muted-foreground">Entry {p.entry}</span>
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular">{money(p.amount)}</TD>
                  <TD className="pr-6">
                    <SalaryChallanForm workspaceId={ws} paymentId={p.id} />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}

      <Card className="mb-6 min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Deducted from employees</CardTitle>
          <CardDescription>From posted pay runs, one row per employee, month and challan (Annexure I). A month&apos;s TDS paid with two challans shows as two rows.</CardDescription>
        </CardHeader>
        {q.rows.length ? (
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Month</TH>
                  <TH>Employee</TH>
                  <TH className="text-right">Salary paid</TH>
                  <TH className="text-right">TDS</TH>
                  <TH className="pr-6">Deposited</TH>
                </TR>
              </THead>
              <TBody>
                {q.rows.map((r, i) => (
                  <TR key={`${r.employeeId}-${r.month}-${i}`}>
                    <TD className="whitespace-nowrap pl-6">
                      {monthName(r.month)}
                      <span className="block text-xs text-muted-foreground">Paid {formatDate(r.paidOn)}</span>
                    </TD>
                    <TD>
                      {r.name}
                      <span className="block text-xs text-muted-foreground">
                        <span className="font-mono">{r.code}</span> · {r.pan ? <span className="font-mono">{r.pan}</span> : <span className="text-warning">no PAN</span>}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap text-right tabular">{money(r.gross)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">{money(r.tds)}</TD>
                    <TD className="pr-6">
                      {r.challan ? (
                        <>
                          <Badge variant="success">{formatDate(r.challan.date)}</Badge>
                          <span className="block font-mono text-xs text-muted-foreground">{r.challan.bsr && r.challan.serial ? `${r.challan.bsr} / ${r.challan.serial}` : "No challan details"}</span>
                        </>
                      ) : (
                        <Badge variant="warning">Not deposited</Badge>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        ) : (
          <EmptyState icon={Landmark} title={`No TDS on salaries in ${q.range.label}`} description="TDS from posted pay runs shows up here, with the challans it was deposited with." />
        )}
      </Card>

      {q.challans.length > 0 && (
        <Card className="min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Challans</CardTitle>
            <CardDescription>TDS payments from pay runs in this quarter. Deposits with the same BSR code, serial number and date are one challan.</CardDescription>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Date</TH>
                <TH>BSR code / serial</TH>
                <TH>For</TH>
                <TH className="pr-6 text-right">Amount</TH>
              </TR>
            </THead>
            <TBody>
              {q.challans.map((c) => (
                <TR key={c.key}>
                  <TD className="whitespace-nowrap pl-6">{formatDate(c.date)}</TD>
                  <TD className="font-mono">{c.bsr && c.serial ? `${c.bsr} / ${c.serial}` : <span className="font-sans text-warning">Missing</span>}</TD>
                  <TD>{[...new Set(c.payments.map((p) => monthName(p.month)))].join(", ")}</TD>
                  <TD className="whitespace-nowrap pr-6 text-right tabular">{money(c.amount)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "warning" }) {
  return (
    <Card>
      <CardContent className="space-y-1 pt-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="text-xl font-semibold tracking-tight tabular">{value}</p>
        {note && <p className={tone === "warning" ? "text-xs font-medium text-warning" : "text-xs text-muted-foreground"}>{note}</p>}
      </CardContent>
    </Card>
  );
}
