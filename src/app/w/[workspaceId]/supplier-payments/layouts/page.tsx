import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { PageHeader } from "@/components/ui/feedback";
import { BankLayouts } from "@/components/accounting/bank-layouts";
import { SupplierTabs } from "../tabs";

export const metadata = { title: "Bank file layouts" };

export default async function SupplierLayouts({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ edit?: string; copy?: string }> }) {
  const { workspaceId: ws } = await params;
  const { edit, copy } = await searchParams;
  const ctx = await requireWorkspace(ws, ["ACCOUNTS_MANAGE", "PAYROLL_MANAGE"]);
  return (
    <>
      <PageHeader title="Bank file layouts" description="Every bank wants its own columns. Open your bank's sample file or its guide for bulk payments, and copy the columns here in the same order. They serve supplier payments and salaries." />
      <SupplierTabs workspaceId={ws} current="LAYOUTS" canManage={ctx.permissions.has("ACCOUNTS_MANAGE")} />
      <BankLayouts workspaceId={ws} base={`/w/${ws}/supplier-payments/layouts`} today={todayInTimeZone(ctx.workspace.timeZone)} edit={edit} copy={copy} />
    </>
  );
}
