import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, FileMinus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { previewDocumentNumber } from "@/lib/accounting/billing";
import { registrations as listRegistrations } from "@/lib/accounting/gst-register";
import { Button } from "@/components/ui/button";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { BillingForm } from "./form";

export const metadata = { title: "Invoices and bills" };

export default async function Billing({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [accounts, registrations, nextNumber] = await Promise.all([
    prisma.account.findMany({
      where: { workspaceId, isActive: true },
      select: { id: true, name: true, type: true, subtype: true, partyType: true, gstin: true, state: true, address: true },
      orderBy: { name: "asc" },
    }),
    listRegistrations(workspaceId),
    previewDocumentNumber(workspaceId, "SALES", today, ctx.workspace.fyStartMonth),
  ]);
  return (
    <>
      <PageHeader
        title="Invoices and bills"
        description="Invoice customers, enter supplier bills, and match each payment to the invoice it settles, so you always know who still owes what."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/billing/notes`}>
                <FileMinus /> Credit and debit notes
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
              </>
            )}
          </div>
        }
      />
      {ctx.permissions.has("TRANSACTION_CREATE") ? (
        <BillingForm
          workspaceId={workspaceId}
          accounts={accounts}
          registrations={registrations.map((r) => ({ id: r.id, gstin: r.gstin, legalName: r.legalName }))}
          today={today}
          requestId={randomUUID()}
          currency={ctx.workspace.defaultCurrency}
          nextNumber={nextNumber}
        />
      ) : (
        <Alert>You can view balances here. Recording invoices needs permission to create transactions.</Alert>
      )}
    </>
  );
}
