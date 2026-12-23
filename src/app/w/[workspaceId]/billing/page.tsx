import Link from "next/link";
import { AlarmClock, ArrowDownLeft, ArrowUpRight, FileMinus, Printer, Repeat, ScanText } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dueRecurringCount } from "@/lib/accounting/recurring";
import { waitingCount } from "@/lib/accounting/bill-scans";
import { prefillFrom } from "@/lib/accounting/trade-documents";
import { isTradeKind, TRADE } from "@/lib/accounting/trade-kinds";
import { Button } from "@/components/ui/button";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { BillingForm } from "./form";
import { billingFormProps } from "./form-data";

export const metadata = { title: "Invoices and bills" };

export default async function Billing({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string }> }) {
  const { workspaceId } = await params;
  const { from: fromId } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  // Starting from a quotation, order or note: its open lines become the invoice or bill.
  const source = canCreate && fromId ? await prisma.tradeDocument.findFirst({ where: { id: fromId, workspaceId }, select: { kind: true } }) : null;
  const from = source && fromId && isTradeKind(source.kind) ? await prefillFrom(ctx, fromId, TRADE[source.kind].sale ? "SALES" : "PURCHASE") : null;
  const props = canCreate ? await billingFormProps(ctx, today) : null;
  const [due, waiting] = canCreate ? await Promise.all([dueRecurringCount(workspaceId, today), waitingCount(ctx)]) : [0, 0];
  return (
    <>
      <PageHeader
        title="Invoices and bills"
        description="Invoice customers, enter supplier bills, and match each payment to the invoice it settles, so you always know who still owes what."
        actions={
          <div className="flex flex-wrap gap-2">
            {canCreate && (
              <Button asChild size="sm">
                <Link href={`/w/${workspaceId}/billing/scan`}>
                  <ScanText /> Bills from photos and PDFs{waiting > 0 ? ` (${waiting})` : ""}
                </Link>
              </Button>
            )}
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/billing/notes`}>
                <FileMinus /> Credit and debit notes
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/billing/recurring`}>
                <Repeat /> Recurring invoices
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/billing/print`}>
                <Printer /> Print several
              </Link>
            </Button>
            {ctx.permissions.has("REPORTS_VIEW") && (
              <>
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/reports/bills-receivable`}>
                  <ArrowDownLeft className="text-income" /> Customers owe you
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/reports/bills-payable`}>
                  <ArrowUpRight className="text-expense" /> You owe suppliers
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/reports/msme`}>
                  <AlarmClock /> MSME suppliers
                </Link>
              </Button>
              </>
            )}
          </div>
        }
      />
      {due > 0 && (
        <Alert variant="info" className="mb-6">
          {due === 1 ? "A recurring invoice is due." : `${due} recurring invoices are due.`}{" "}
          <Link href={`/w/${workspaceId}/billing/recurring`} className="font-medium underline">
            Create {due === 1 ? "it" : "them"}
          </Link>
        </Alert>
      )}
      {from && "problem" in from && (
        <Alert variant="warning" title="Can't start from that document" className="mb-6">
          {from.problem}
        </Alert>
      )}
      {props ? (
        <BillingForm
          key={fromId ?? "blank"}
          prefill={from && "prefill" in from ? from.prefill : null}
          {...props}
        />
      ) : (
        <Alert>You can view balances here. Recording invoices needs permission to create transactions.</Alert>
      )}
    </>
  );
}
