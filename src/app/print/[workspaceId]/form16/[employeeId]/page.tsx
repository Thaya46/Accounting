import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec } from "@/lib/money";
import { amountInWords } from "@/lib/accounting/invoice-math";
import { form16, SALARY_TDS, taxYearOfDay } from "@/lib/accounting/salary-tds";
import { PrintButton } from "@/components/print/print-button";

export const metadata = { title: "Salary and TDS statement" };

const n2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: string) => n2.format(Number(v));
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

export default async function Form16Page({ params, searchParams }: { params: Promise<{ workspaceId: string; employeeId: string }>; searchParams: Promise<{ year?: string }> }) {
  const { workspaceId, employeeId } = await params;
  const { year } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "PAYROLL_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const taxYear = /^\d{4}$/.test(year ?? "") ? Number(year) : taxYearOfDay(today) - 1;
  const f = await form16(ctx, employeeId, taxYear);
  if (!f) notFound();
  const w = f.working;
  const old = w.regime === "OLD";
  const draft = !f.yearOver ? "Draft · year not over" : null;

  // Part B, row by row: [number, label, amount, indent, bold]
  type Row = [string, string, string | null, number?, boolean?];
  const rows: Row[] = [
    ["1", "Gross salary", null, 0, true],
    ["", "(a) Salary paid by this employer (value of perquisites and profits in lieu of salary: nil)", w.salary, 1],
    ["", "(b) Salary from earlier employers this year", w.previousSalary, 1],
    ["", "Total", w.grossSalary, 1, true],
    ["2", "Less: allowances exempt", null, 0, true],
    ["", "House rent allowance (Schedule III)", w.hraExempt, 1],
    ...(Number(w.otherExempt) > 0 ? [["", "Gratuity and leave encashment on leaving", w.otherExempt, 1] as Row] : []),
    ["3", "Total salary (1 − 2)", w.netSalary, 0, true],
    ["4", "Less: deductions from salary", null, 0, true],
    ["", "(a) Standard deduction (section 19)", w.standardDeduction, 1],
    ["", "(b) Tax on employment: professional tax (section 19)", w.professionalTax, 1],
    ["5", "Income chargeable under the head \"Salaries\" (3 − 4)", w.incomeFromSalary, 0, true],
    ["6", "Add: other income reported by the employee", null, 0, true],
    ["", "(a) Income (or loss) from house property: home loan interest (section 22(1)(b))", w.houseProperty, 1],
    ["", "(b) Income from other sources", w.otherIncome, 1],
    ["7", "Gross total income (5 + 6)", w.grossTotalIncome, 0, true],
    ["8", "Deductions from total income", null, 0, true],
    ["", "(a) Investments and payments, including employee PF (section 123, was 80C)", w.investments, 1],
    ["", "(b) Own contribution to NPS (section 124(3), was 80CCD(1B))", w.npsOwn, 1],
    ["", "(c) Health insurance (section 126, was 80D)", w.health, 1],
    ["", "(d) Other deductions", w.otherDeductions, 1],
    ["9", "Total deductions", w.deductions, 0, true],
    ["10", "Total taxable income (7 − 9), rounded to ₹10", w.totalIncome, 0, true],
    ["11", "Tax on total income", w.tax.onIncome, 0],
    ["12", "Rebate (section 156)", w.tax.rebate, 0],
    ["13", "Surcharge", w.tax.surcharge, 0],
    ["14", "Health and education cess", w.tax.cess, 0],
    ["15", "Tax payable (11 − 12 + 13 + 14)", w.tax.total, 0, true],
    ["16", "Less: relief for arrears (section 157, was 89)", "0.00", 0],
    ["17", "Net tax payable", w.tax.total, 0, true],
    ["18", "Tax deducted: by this employer", f.totals.deducted, 1],
    ["", "Tax deducted: by earlier employers", f.totals.previousTds, 1],
    ["19", dec(f.totals.balance).lt(0) ? "Excess tax deducted" : "Tax still payable", dec(f.totals.balance).abs().toFixed(2), 0, true],
  ];
  const visible = rows.filter(([, , amount, , bold]) => amount === null || bold || old || !dec(amount).isZero());

  return (
    <div className="min-h-dvh bg-[#eef1f6] py-6 text-[#111827] print:bg-white print:py-0">
      <style>{`@page { size: A4; margin: 10mm; } html, body { background: #eef1f6; } @media print { html, body { background: #fff; } }`}</style>
      <div className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-3 px-4 print:hidden">
        <Link href={`/w/${workspaceId}/payroll/tax?year=${taxYear}`} className="inline-flex items-center gap-2 text-sm font-medium text-[#0151ac] hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> Back to income tax
        </Link>
        <PrintButton />
      </div>
      <div className="mx-auto mb-4 max-w-[210mm] rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 print:hidden">
        {SALARY_TDS.certificate} (earlier {SALARY_TDS.oldCertificate}) can only be downloaded from TRACES, after the Q4 {SALARY_TDS.return} return is filed; it is due to employees by 15 June. This
        statement shows the same working from your payroll, so you can check the return before filing and answer employees in the meantime.
      </div>
      {f.problems.length > 0 && (
        <div className="mx-auto mb-4 max-w-[210mm] rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 print:hidden">
          <p className="font-semibold">Before you issue it</p>
          <ul className="mt-1 list-disc pl-5">
            {f.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      <article className="relative mx-auto max-w-[210mm] bg-white p-[10mm] text-[10.5px] leading-snug shadow-lg print:max-w-none print:p-0 print:shadow-none">
        {draft && (
          <p className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -rotate-12 rounded-lg border-4 border-red-600/25 px-6 py-2 text-4xl font-bold tracking-wide whitespace-nowrap text-red-600/25 uppercase">
            {draft}
          </p>
        )}
        <header className="border-b-2 border-[#111827] pb-2 text-center">
          <p className="text-sm font-bold uppercase tracking-wide">Statement of salary and tax deducted</p>
          <p>
            Tax year {f.label} (1 April {taxYear} to 31 March {taxYear + 1}) · the working behind {SALARY_TDS.certificate} (earlier {SALARY_TDS.oldCertificate})
          </p>
        </header>

        <section className="mt-3">
          <h2 className="mb-1 font-bold">Tax deducted and deposited</h2>
          <table className="w-full border-collapse">
            <tbody>
              <tr>
                <td className="w-1/2 border px-2 py-1 align-top">
                  <p className="text-[#4b5563]">Employer</p>
                  <p className="font-semibold">{f.employer.name}</p>
                  {f.employer.address && <p className="whitespace-pre-line">{f.employer.address}</p>}
                </td>
                <td className="w-1/2 border px-2 py-1 align-top">
                  <p className="text-[#4b5563]">Employee</p>
                  <p className="font-semibold">{f.employee.name}</p>
                  {f.employee.designation && <p>{f.employee.designation}</p>}
                  <p>Employee code {f.employee.code}</p>
                </td>
              </tr>
              <tr>
                <td className="border px-2 py-1">
                  PAN of the employer <b className="font-mono">{f.employer.pan ?? "—"}</b> · TAN <b className="font-mono">{f.employer.tan ?? "—"}</b>
                </td>
                <td className="border px-2 py-1">
                  PAN of the employee <b className="font-mono">{f.employee.pan ?? "Not given"}</b>
                </td>
              </tr>
              <tr>
                <td className="border px-2 py-1">CIT (TDS): {f.employer.citTds ?? "—"}</td>
                <td className="border px-2 py-1">
                  Employed from {formatDate(f.employee.from)} to {formatDate(f.employee.to)}
                </td>
              </tr>
            </tbody>
          </table>

          <table className="mt-2 w-full border-collapse">
            <thead>
              <tr className="bg-[#f3f4f6] text-left">
                <th className="border px-2 py-1 font-semibold">Quarter</th>
                <th className="border px-2 py-1 text-right font-semibold">Amount paid or credited (₹)</th>
                <th className="border px-2 py-1 text-right font-semibold">Tax deducted (₹)</th>
                <th className="border px-2 py-1 text-right font-semibold">Tax deposited (₹)</th>
              </tr>
            </thead>
            <tbody>
              {f.quarters.map((q) => (
                <tr key={q.quarter}>
                  <td className="border px-2 py-1">{q.label}</td>
                  <td className="border px-2 py-1 text-right tabular-nums">{num(q.paid)}</td>
                  <td className="border px-2 py-1 text-right tabular-nums">{num(q.deducted)}</td>
                  <td className="border px-2 py-1 text-right tabular-nums">{num(q.deposited)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="border px-2 py-1">Total</td>
                <td className="border px-2 py-1 text-right tabular-nums">{num(f.quarters.reduce((s, q) => s.plus(q.paid), dec(0)).toFixed(2))}</td>
                <td className="border px-2 py-1 text-right tabular-nums">{num(f.totals.deducted)}</td>
                <td className="border px-2 py-1 text-right tabular-nums">{num(f.quarters.reduce((s, q) => s.plus(q.deposited), dec(0)).toFixed(2))}</td>
              </tr>
            </tbody>
          </table>

          {f.months.some((m) => dec(m.tds).gt(0)) && (
            <table className="mt-2 w-full border-collapse">
              <thead>
                <tr className="bg-[#f3f4f6] text-left">
                  <th className="border px-2 py-1 font-semibold">Month</th>
                  <th className="border px-2 py-1 text-right font-semibold">Tax deposited (₹)</th>
                  <th className="border px-2 py-1 font-semibold">BSR code</th>
                  <th className="border px-2 py-1 font-semibold">Date deposited</th>
                  <th className="border px-2 py-1 font-semibold">Challan serial no.</th>
                </tr>
              </thead>
              <tbody>
                {f.months
                  .filter((m) => dec(m.tds).gt(0))
                  .flatMap((m) => [
                    ...m.challans.map((c, i) => (
                      <tr key={`${m.month}-${i}`}>
                        <td className="border px-2 py-1">{monthName(m.month)}</td>
                        <td className="border px-2 py-1 text-right tabular-nums">{num(c.amount)}</td>
                        <td className="border px-2 py-1 font-mono">{c.bsr ?? "—"}</td>
                        <td className="border px-2 py-1">{formatDate(c.date)}</td>
                        <td className="border px-2 py-1 font-mono">{c.serial ?? "—"}</td>
                      </tr>
                    )),
                    ...(dec(m.undeposited).gt(0)
                      ? [
                          <tr key={`${m.month}-open`} className="text-[#b45309]">
                            <td className="border px-2 py-1">{monthName(m.month)}</td>
                            <td className="border px-2 py-1 text-right tabular-nums">{num(m.undeposited)}</td>
                            <td className="border px-2 py-1" colSpan={3}>
                              Not deposited yet
                            </td>
                          </tr>,
                        ]
                      : []),
                  ])}
              </tbody>
            </table>
          )}
        </section>

        <section className="mt-4">
          <h2 className="mb-1 font-bold">Salary and tax working</h2>
          <p className="mb-2">
            Tax regime: <b>{old ? "Old regime (opted out of the new regime)" : "New regime"}</b>
          </p>
          <table className="w-full border-collapse">
            <tbody>
              {visible.map(([no, label, amount, indent, bold], i) => (
                <tr key={i} className={bold ? "font-semibold" : undefined}>
                  <td className="w-8 border px-2 py-1 align-top text-[#4b5563]">{no}</td>
                  <td className="border px-2 py-1" style={{ paddingLeft: indent ? `${8 + indent * 14}px` : undefined }}>
                    {label}
                  </td>
                  <td className="w-36 border px-2 py-1 text-right tabular-nums">{amount === null ? "" : num(amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {old && f.declaration && (dec(f.declaration.rentPaid).gt(0) || dec(f.declaration.homeLoanInterest).gt(0)) && (
            <p className="mt-2 text-[#4b5563]">
              {dec(f.declaration.rentPaid).gt(0) && <>Rent paid ₹{num(f.declaration.rentPaid)}{f.declaration.landlordPan ? `, landlord's PAN ${f.declaration.landlordPan}` : ""}. </>}
              {dec(f.declaration.homeLoanInterest).gt(0) && <>Home loan interest ₹{num(f.declaration.homeLoanInterest)}{f.declaration.lender ? ` to ${f.declaration.lender}` : ""}.</>}
            </p>
          )}
        </section>

        <section className="mt-5 border-t pt-3">
          <p>
            Tax of ₹{num(f.totals.deducted)} ({amountInWords(f.totals.deducted)}) was deducted from this salary. This statement is worked out from our payroll records for your information.{" "}
            {SALARY_TDS.certificate} (earlier {SALARY_TDS.oldCertificate}), downloaded from the TRACES portal and signed by us, is the certificate to use with your return.
          </p>
          <div className="mt-8 flex items-end justify-between gap-6">
            <div>
              <p>Place: ____________</p>
              <p>Date: ____________</p>
            </div>
            <div className="text-right">
              <p className="mb-8">For {f.employer.name}</p>
              <p className="font-semibold">{f.signatory.name ?? ""}</p>
              <p>{f.signatory.role ?? ""}</p>
            </div>
          </div>
        </section>
      </article>
    </div>
  );
}
