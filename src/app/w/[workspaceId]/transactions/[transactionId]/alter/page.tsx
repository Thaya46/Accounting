import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/dates";
import { alterStatus, billAlterValues } from "@/lib/accounting/alter";
import { loadTransactionDetail } from "@/lib/transactions/detail";
import { loadFormOptions } from "@/lib/transactions/options";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { TransactionForm } from "@/components/transactions/transaction-form";
import { BillingForm } from "../../../billing/form";
import { billingFormProps } from "../../../billing/form-data";

export const metadata = { title: "Alter voucher" };

export default async function Page({ params }: { params: Promise<{ workspaceId: string; transactionId: string }> }) {
  const { workspaceId, transactionId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_POST");
  const detail = await loadTransactionDetail(ctx, transactionId);
  const txn = await prisma.transaction.findFirst({ where: { id: transactionId, workspaceId } });
  if (!detail || !txn) notFound();
  const detailUrl = `/w/${workspaceId}/transactions/${transactionId}`;
  const back = (
    <Button asChild variant="outline">
      <Link href={detailUrl}>
        <ArrowLeft /> Back to voucher
      </Link>
    </Button>
  );
  const allowed = ctx.permissions.has("TRANSACTION_REVERSE") && ctx.permissions.has("TRANSACTION_CREATE");
  const status = allowed ? await alterStatus(prisma, ctx, txn) : { blocked: "Altering a posted voucher needs the permissions to create, post and reverse vouchers." };
  const versions = await prisma.transactionVersion.count({ where: { transactionId } });
  const header = (
    <PageHeader
      title={`Alter ${detail.view.ref}`}
      description={`Entered by ${detail.view.createdBy.nameSnapshot}. It keeps its number${versions ? `; altered ${versions === 1 ? "once" : `${versions} times`} before` : ""}.`}
      actions={back}
    />
  );
  if ("blocked" in status) {
    return (
      <>
        {header}
        <Alert variant="warning" title="This voucher can't be altered">
          {status.blocked}
        </Alert>
      </>
    );
  }
  if (status.kind === "bill") {
    const [values, props] = await Promise.all([billAlterValues(ctx, transactionId), billingFormProps(ctx, todayInTimeZone(ctx.workspace.timeZone))]);
    if (!values) notFound();
    return (
      <>
        {header}
        <BillingForm {...props} alter={values} />
      </>
    );
  }
  const options = await loadFormOptions(ctx);
  return (
    <>
      {header}
      <TransactionForm
        options={options}
        mode="alter"
        version={versions}
        transactionId={detail.view.id}
        transactionRef={detail.view.ref}
        initial={detail.initial}
        creator={{ name: detail.view.createdBy.nameSnapshot, ref: detail.view.createdBy.ref }}
      />
    </>
  );
}
