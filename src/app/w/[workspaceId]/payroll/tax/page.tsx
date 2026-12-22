import Link from "next/link";
import { FileText, Receipt } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { declarationFor, SALARY_TDS, taxYearLabel, taxYearOfDay, taxYearOverview } from "@/lib/accounting/salary-tds";
import { METRO_CITIES } from "@/lib/accounting/salary-tax";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayrollTabs } from "../tabs";
import { DeclarationForm } from "./declaration-form";

export const metadata = { title: "Income tax on salaries" };

export default async function SalaryTax({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ year?: string; employee?: string }> }) {
  const { workspaceId: ws } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const current = Math.max(2026, taxYearOfDay(today));
  const taxYear = /^\d{4}$/.test(sp.year ?? "") && Number(sp.year) >= 2026 && Number(sp.year) <= current ? Number(sp.year) : current;
  const [overview, editing] = await Promise.all([taxYearOverview(ctx, taxYear), sp.employee ? declarationFor(ctx, sp.employee, taxYear) : null]);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: false });
  const years = Array.from({ length: current - 2026 + 1 }, (_, i) => current - i);
  const undeclared = overview.rows.filter((r) => !r.declared && r.isActive).length;

  return (
    <>
      <PageHeader
        title="Payroll"
        description={`Each employee's tax regime and declarations (${SALARY_TDS.declaration}, was ${SALARY_TDS.oldDeclaration}), the year's tax on their salary and the TDS still to deduct, with a statement of salary and tax for each employee.`}
        actions={
          <form className="flex items-center gap-2">
            <select name="year" defaultValue={String(taxYear)} aria-label="Tax year" className="h-9 rounded-lg border border-input bg-card px-2 text-sm">
              {years.map((y) => (
                <option key={y} value={y}>
                  Tax year {taxYearLabel(y)}
                </option>
              ))}
            </select>
            <button className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted">View</button>
          </form>
        }
      />
      <PayrollTabs workspaceId={ws} current="TAX" />

      {editing && (
        <DeclarationForm
          key={`${editing.employee.id}-${taxYear}`}
          workspaceId={ws}
          employee={editing.employee}
          taxYear={taxYear}
          label={taxYearLabel(taxYear)}
          values={editing.values ? { ...editing.values, rentPaid: String(editing.values.rentPaid), homeLoanInterest: String(editing.values.homeLoanInterest), investments: String(editing.values.investments), npsOwn: String(editing.values.npsOwn), health: String(editing.values.health), otherDeductions: String(editing.values.otherDeductions), otherIncome: String(editing.values.otherIncome), previousSalary: String(editing.values.previousSalary), previousTds: String(editing.values.previousTds) } : null}
          metroCities={METRO_CITIES}
        />
      )}

      {undeclared > 0 && !editing && (
        <Alert variant="info" className="mb-4" title="New regime unless told otherwise">
          {undeclared === 1 ? "One employee hasn't" : `${undeclared} employees haven't`} declared a regime for {taxYearLabel(taxYear)}, so TDS is worked out under the new regime. An employee who wants the old regime
          (for rent, investments or a home loan) should tell you at the start of the year; enter it with their declaration.
        </Alert>
      )}

      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Tax year {overview.label}</CardTitle>
          <CardDescription>
            Pay so far from posted pay runs{overview.lastRun ? ` (to ${new Date(`${overview.lastRun}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })})` : ""}; the rest of the
            year, and months before you ran payroll in BIZACC, at today&apos;s fixed salary, as pay runs work out TDS. Tax includes cess, after any rebate.
          </CardDescription>
        </CardHeader>
        {overview.rows.length ? (
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Employee</TH>
                  <TH>Regime</TH>
                  <TH className="text-right">Paid so far</TH>
                  <TH className="text-right">Year (projected)</TH>
                  <TH className="text-right">Taxable</TH>
                  <TH className="text-right">Tax for the year</TH>
                  <TH className="text-right">TDS deducted</TH>
                  <TH className="pr-6 text-right">Still to deduct</TH>
                </TR>
              </THead>
              <TBody>
                {overview.rows.map((r) => (
                  <TR key={r.id} className={cn(sp.employee === r.id && "bg-muted/50")}>
                    <TD className="min-w-36 pl-6">
                      <span className="font-medium">{r.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        <span className="font-mono">{r.code}</span>
                        {r.pan ? <span className="font-mono"> · {r.pan}</span> : <span className="text-warning"> · no PAN</span>}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-x-3 text-xs font-medium">
                        <Link href={`/w/${ws}/payroll/tax?year=${taxYear}&employee=${r.id}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                          <FileText className="size-3.5" aria-hidden /> Declaration
                        </Link>
                        {r.months > 0 && (
                          <Link href={`/print/${ws}/form16/${r.id}?year=${taxYear}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                            <Receipt className="size-3.5" aria-hidden /> Statement
                          </Link>
                        )}
                      </span>
                    </TD>
                    <TD>
                      <Badge variant={r.regime === "OLD" ? "info" : "muted"}>{r.regime === "OLD" ? "Old" : "New"}</Badge>
                      {!r.declared && <span className="block text-xs text-muted-foreground">Not declared</span>}
                      {r.better.regime !== r.regime && dec(r.better.saving).gte(1000) && (
                        <span className="block text-xs text-muted-foreground">{r.better.regime === "OLD" ? "Old" : "New"} saves {money(r.better.saving)}</span>
                      )}
                    </TD>
                    <TD className="whitespace-nowrap text-right tabular">
                      {money(r.paid)}
                      <span className="block text-xs text-muted-foreground">{r.months} {r.months === 1 ? "month" : "months"} here</span>
                      {r.outside > 0 && <span className="block text-xs text-muted-foreground">+ {r.outside} before BIZACC, estimated</span>}
                    </TD>
                    <TD className="whitespace-nowrap text-right tabular">{money(r.projected)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">{money(r.totalIncome)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">{money(r.tax)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">
                      {money(r.deducted)}
                      {dec(r.outsideTds).gt(0) && <span className="block text-xs text-muted-foreground">+ about {money(r.outsideTds)} before</span>}
                    </TD>
                    <TD className={cn("whitespace-nowrap pr-6 text-right tabular", dec(r.left).lt(0) && "text-warning")}>
                      {dec(r.left).lt(0) ? `${money(dec(r.left).neg().toString())} over` : money(r.left)}
                      {r.remaining > 0 && dec(r.left).gt(0) && <span className="block text-xs text-muted-foreground">over {r.remaining} {r.remaining === 1 ? "month" : "months"}</span>}
                    </TD>

                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        ) : (
          <EmptyState icon={Receipt} title="No employees this year" description="Add employees and post pay runs; their tax shows up here." />
        )}
      </Card>
    </>
  );
}
