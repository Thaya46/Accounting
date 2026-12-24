import Link from "next/link";
import { Sparkles } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { loadFormOptions } from "@/lib/transactions/options";
import { PageHeader } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { TransactionForm } from "@/components/transactions/transaction-form";

export const metadata = { title: "Manual Entry" };

/** What the Tally keys ask for: F4 contra, F5 payment, F6 receipt, F7 journal. */
const KINDS = { CONTRA: "TRANSFER", PAYMENT: "EXPENSE", RECEIPT: "INCOME", JOURNAL: "JOURNAL" } as const;

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ type?: string }> }) {
  const { workspaceId } = await params;
  const kind = KINDS[(await searchParams).type as keyof typeof KINDS];
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const options = await loadFormOptions(ctx);
  return (
    <>
      <PageHeader
        title="Manual Entry"
        description="Record an expense, income, transfer or a balanced multi-line journal."
        actions={
          <Button asChild variant="outline">
            <Link href={`/w/${workspaceId}/entry`}>
              <Sparkles /> Use AI or voice instead
            </Link>
          </Button>
        }
      />
      <TransactionForm options={options} mode="create" startType={kind} />
    </>
  );
}
