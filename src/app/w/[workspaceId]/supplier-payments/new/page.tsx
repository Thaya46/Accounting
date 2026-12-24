import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { money2 } from "@/lib/money";
import { MAX_SUPPLIERS, payablesView } from "@/lib/accounting/supplier-payments";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { PayForm } from "./pay-form";

export const metadata = { title: "Pay suppliers" };
export const maxDuration = 60;

export default async function PaySuppliers({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const view = await payablesView(ctx);
  const s = ctx.workspace.settings;
  return (
    <>
      <Link href={`/w/${ws}/supplier-payments`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Supplier payments
      </Link>
      <PageHeader title="Pay suppliers" description="Tick the bills to pay. Each supplier gets one payment voucher, and all of them go into one file for your bank." />
      {!view.banks.length ? (
        <Alert variant="info">Add the bank account you pay from in the chart of accounts first.</Alert>
      ) : !view.suppliers.length ? (
        <Alert variant="success">
          No supplier has an open bill to pay.{view.foreign > 0 && ` ${view.foreign} foreign-currency ${view.foreign === 1 ? "bill is" : "bills are"} paid from Invoices and bills.`}
        </Alert>
      ) : (
        <PayForm
          workspaceId={ws} view={view} currency={ctx.workspace.defaultCurrency} max={MAX_SUPPLIERS} canPost={ctx.permissions.has("TRANSACTION_POST")} canManage={ctx.permissions.has("ACCOUNTS_MANAGE")}
          rules={{ autoPostEnabled: false, autoPostMinConfidence: 1, requireApproval: Boolean(s?.requireApproval), approvalThreshold: s?.approvalThreshold ? money2(s.approvalThreshold) : null, secondApprovalThreshold: s?.secondApprovalThreshold ? money2(s.secondApprovalThreshold) : null }}
        />
      )}
    </>
  );
}
