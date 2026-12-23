import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { openingBills } from "@/lib/accounting/opening-bills";
import { todayInTimeZone } from "@/lib/dates";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { OpeningBillsForm } from "./form";

export const metadata = { title: "Opening bills" };

export default async function Page({ params }: { params: Promise<{ workspaceId: string; accountId: string }> }) {
  const { workspaceId, accountId } = await params;
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const ws = ctx.workspace;
  const view = await openingBills(ws.id, accountId);
  if (!view) notFound();
  const today = todayInTimeZone(ws.timeZone);
  const [y, m] = today.split("-").map(Number);
  const fyStart = `${m >= ws.fyStartMonth ? y : y - 1}-${String(ws.fyStartMonth).padStart(2, "0")}-01`;
  return (
    <>
      <Link href={`/w/${ws.id}/accounts/${accountId}`} className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground">
        <ChevronLeft className="h-4 w-4" aria-hidden /> {view.account.name}
      </Link>
      <PageHeader title="Opening bills" description={`The ${view.account.customer ? "invoices" : "bills"} of ${view.account.name} that were still unpaid when you started keeping books here.`} />
      {view.account.currency && view.account.currency !== ws.defaultCurrency ? (
        <Alert>This ledger is kept in {view.account.currency}. Opening bills are for ledgers in {ws.defaultCurrency}.</Alert>
      ) : (
        // A new save brings new rows and settled amounts: start the form again from them.
        <OpeningBillsForm key={JSON.stringify(view)} workspaceId={ws.id} view={view} currency={ws.defaultCurrency} defaultDate={fyStart} today={today} />
      )}
    </>
  );
}
