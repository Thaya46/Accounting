import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { notFound } from "next/navigation";
import { payRunView } from "@/lib/accounting/payroll";
import { bankPayView } from "@/lib/accounting/salary-bank";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { BankPay } from "../../bank-pay";

export const metadata = { title: "Pay salaries through the bank" };

export default async function PayRunBank({ params }: { params: Promise<{ workspaceId: string; runId: string }> }) {
  const { workspaceId: ws, runId } = await params;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const run = await payRunView(ctx, runId);
  if (!run) notFound();
  const posted = run.status === "POSTED";
  const view = posted ? await bankPayView(ctx, { payRunId: runId }) : null;
  return (
    <>
      <Link href={`/w/${ws}/payroll/${runId}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Salaries for {run.label}
      </Link>
      <PageHeader title={`Pay ${run.label} salaries through the bank`} description="One file for everyone, by NEFT, instead of paying each person." />
      {view ? <BankPay workspaceId={ws} view={view} source={{ payRunId: runId }} currency={ctx.workspace.defaultCurrency} today={todayInTimeZone(ctx.workspace.timeZone)} /> : <Alert variant="info">Post the pay run, and have it approved if that applies, before making the bank file.</Alert>}
    </>
  );
}
