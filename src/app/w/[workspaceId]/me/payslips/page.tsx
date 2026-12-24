import Link from "next/link";
import { ChevronRight, FileText } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { myPayslips } from "@/lib/accounting/my-pay";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { loadMe, NotLinked } from "../guard";

export const metadata = { title: "My payslips" };

export default async function MyPayslips({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const { ctx, me } = await loadMe(ws);
  if (!me) return <><PageHeader title="My payslips" /><NotLinked company={ctx.workspace.companyName} /></>;
  const { years } = await myPayslips(ctx, me);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  return (
    <>
      <PageHeader title="My payslips" description="Open a month to see the whole payslip, and to print it or save it as a PDF." />
      {years.length === 0 && (
        <Card>
          <EmptyState icon={FileText} title="No payslips yet" description="Each month's payslip shows here once salaries for the month are posted." />
        </Card>
      )}
      <div className="space-y-6">
        {years.map((y) => (
          <Card key={y.year}>
            <CardHeader>
              <CardTitle>{y.year}</CardTitle>
              <CardDescription>
                Earned {money(y.gross)} before deductions{Number(y.tds) > 0 && `, income tax ${money(y.tds)}`}{Number(y.pf) > 0 && `, provident fund ${money(y.pf)}`}.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {y.slips.map((s) => (
                  <li key={s.id}>
                    <Link href={`/print/${ws}/my-payslip/${s.id}`} className="flex items-center justify-between gap-4 py-3 transition-colors hover:text-primary">
                      <span className="min-w-0">
                        <span className="block font-medium">{s.month}</span>
                        <span className="block text-xs text-muted-foreground">
                          {money(s.gross)} less {money(s.deductions)} deductions
                          {Number(s.paidDays) < s.days && `, paid for ${s.paidDays} of ${s.days} days`}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 font-semibold tabular">
                        {money(s.net)} <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))}
      </div>
    </>
  );
}
