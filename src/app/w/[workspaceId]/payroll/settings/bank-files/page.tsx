import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { PageHeader } from "@/components/ui/feedback";
import { BankLayouts } from "@/components/accounting/bank-layouts";

export const metadata = { title: "Bank file layouts" };

export default async function BankFiles({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string; copy?: string }> }) {
  const { workspaceId: ws } = await params;
  const { edit, copy } = await searchParams;
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  return (
    <>
      <Link href={`/w/${ws}/payroll/settings`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Payroll settings
      </Link>
      <PageHeader title="Bank file layouts" description="Every bank wants its own columns. Open your bank's sample file or its guide for bulk payments, and copy the columns here in the same order. They serve salaries and supplier payments." />
      <BankLayouts workspaceId={ws} base={`/w/${ws}/payroll/settings/bank-files`} today={todayInTimeZone(ctx.workspace.timeZone)} edit={edit} copy={copy} />
    </>
  );
}
