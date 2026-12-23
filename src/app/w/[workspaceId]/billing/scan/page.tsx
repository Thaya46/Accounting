import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { billReaderReady } from "@/lib/ai/bill-reader";
import { waitingScans } from "@/lib/accounting/bill-scans";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { ScanTray } from "./tray";

export const metadata = { title: "Bills to enter" };

export default async function Scans({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ saved?: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const canEnter = ctx.permissions.has("TRANSACTION_VIEW");
  const { saved: savedId } = await searchParams;
  const [scans, saved] = await Promise.all([
    waitingScans(ctx),
    savedId && canEnter ? prisma.transaction.findFirst({ where: { id: savedId, workspaceId }, select: { id: true, invoiceNumber: true, status: true, partyLedger: { select: { name: true } } } }) : null,
  ]);
  return (
    <>
      <Link href={`/w/${workspaceId}/billing`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Invoices and bills
      </Link>
      <PageHeader title="Bills to enter" description="Add photos or PDFs of bills from your suppliers, then turn each one into an entry with the file attached." />
      {saved && (
        <Alert variant="success" className="mb-6">
          Bill {saved.invoiceNumber} from {saved.partyLedger?.name} {saved.status === "POSTED" ? "is saved" : "is saved and waiting for approval"}, with its file attached.{" "}
          <Link href={`/w/${workspaceId}/transactions/${saved.id}`} className="font-medium underline">
            Open it
          </Link>
        </Alert>
      )}
      <ScanTray workspaceId={workspaceId} scans={scans} ready={billReaderReady()} canEnter={canEnter} currency={ctx.workspace.defaultCurrency} />
    </>
  );
}
