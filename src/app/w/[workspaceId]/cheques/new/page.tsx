import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { chequeOptions, nextLeaves } from "@/lib/accounting/cheques";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { ChequeForm } from "./cheque-form";

export const metadata = { title: "Record a cheque" };

export default async function NewCheque({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ dir?: string; party?: string; bill?: string }> }) {
  const { workspaceId: ws } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const [options, leaves] = await Promise.all([chequeOptions(ws), nextLeaves(ws)]);
  const direction = sp.dir === "ISSUED" ? "ISSUED" : "RECEIVED";
  return (
    <>
      <Link href={`/w/${ws}/cheques`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Cheques
      </Link>
      <PageHeader
        title={direction === "ISSUED" ? "Record a cheque issued" : "Record a cheque received"}
        description="A cheque dated today or earlier goes into the books now. A later date makes it post-dated: it waits in the register until that day."
      />
      {options.banks.length ? (
        <ChequeForm key={direction} workspaceId={ws} direction={direction} banks={options.banks} ledgers={options.ledgers} leaves={leaves} today={todayInTimeZone(ctx.workspace.timeZone)} currency={ctx.workspace.defaultCurrency} initialParty={sp.party ?? ""} initialBill={sp.bill ?? ""} />
      ) : (
        <Alert variant="info">Add a bank account in the chart of accounts first.</Alert>
      )}
    </>
  );
}
