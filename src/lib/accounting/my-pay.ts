/** An employee's own payslips. Only posted salaries show, the same ones payroll can email. */
import { prisma } from "@/lib/db";
import { financialYearFor, isoDate } from "@/lib/dates";
import { dec, money2, sumDec } from "@/lib/money";
import { loadPayslips, payRunMonth } from "./payroll";
import type { StaffMember } from "./staff";
import type { ServiceCtx } from "./transactions";

const POSTED = { status: "POSTED", transaction: { status: "POSTED" as const } };

export async function myPayslips(ctx: ServiceCtx, me: StaffMember, take = 60) {
  const lines = await prisma.payRunLine.findMany({
    where: { employeeId: me.id, payRun: { workspaceId: ctx.workspace.id, ...POSTED } }, orderBy: { payRun: { month: "desc" } }, take,
    select: { id: true, gross: true, net: true, tds: true, pfEmployee: true, paidDays: true, days: true, payRun: { select: { month: true } } },
  });
  const slips = lines.map((l) => ({
    id: l.id, month: payRunMonth(l.payRun.month), gross: money2(l.gross), deductions: money2(dec(l.gross).minus(l.net)), net: money2(l.net), tds: money2(l.tds), pf: money2(l.pfEmployee), paidDays: l.paidDays.toString(), days: l.days,
    // Salaries are taxed by the April to March year, whatever year the books follow.
    year: financialYearFor(isoDate(l.payRun.month), 4).label,
  }));
  const years = [...new Set(slips.map((s) => s.year))].map((year) => {
    const mine = slips.filter((s) => s.year === year);
    const sum = (f: (s: (typeof mine)[number]) => string) => money2(sumDec(mine.map(f)));
    return { year, slips: mine, gross: sum((s) => s.gross), tds: sum((s) => s.tds), pf: sum((s) => s.pf), net: sum((s) => s.net) };
  });
  return { slips, years };
}

/** One payslip, only if it is theirs. */
export async function myPayslip(ctx: ServiceCtx, me: StaffMember, lineId: string) {
  const line = await prisma.payRunLine.findFirst({ where: { id: lineId, employeeId: me.id, payRun: { workspaceId: ctx.workspace.id, ...POSTED } }, select: { payRunId: true } });
  return line && loadPayslips(ctx.workspace, line.payRunId, lineId);
}
