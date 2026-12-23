import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/dates";
import { bankPayView } from "@/lib/accounting/salary-bank";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { BankPay } from "../../bank-pay";

export const metadata = { title: "Pay the bonus through the bank" };

export default async function BonusBank({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ run?: string }> }) {
  const { workspaceId: ws } = await params;
  const { run: id } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const run = id ? await prisma.bonusRun.findFirst({ where: { id, workspaceId: ws }, include: { advance: { select: { status: true } } } }) : null;
  if (!run) notFound();
  const view = run.advance?.status === "POSTED" ? await bankPayView(ctx, { bonusRunId: run.id }) : null;
  return (
    <>
      <Link href={`/w/${ws}/payroll/bonus?year=${run.year}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Bonus
      </Link>
      <PageHeader title="Pay the bonus through the bank" description="The payment is already in the books, so marking a file as paid only keeps track of it." />
      {view ? <BankPay workspaceId={ws} view={view} source={{ bonusRunId: run.id }} currency={ctx.workspace.defaultCurrency} today={todayInTimeZone(ctx.workspace.timeZone)} bonus /> : <Alert variant="info">Pay the bonus on its own first. A bonus paid with the salaries is in that pay run&apos;s bank file.</Alert>}
    </>
  );
}
