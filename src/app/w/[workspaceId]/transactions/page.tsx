import Link from "next/link";
import { NotebookPen, PenLine, Sparkles } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { parseFilters, resolveDateRange } from "@/lib/transactions/filters";
import { listCategoryFilterOptions, listTransactions } from "@/lib/transactions/queries";
import { prisma } from "@/lib/db";
import { PageHeader } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { TransactionListSection } from "@/components/transactions/transaction-list";

export const metadata = { title: "All Transactions" };

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const filters = parseFilters(await searchParams);
  const memoView = filters.memo === "1";
  const [result, categories, memos] = await Promise.all([
    listTransactions(ctx, filters),
    listCategoryFilterOptions(ctx),
    prisma.transaction.count({ where: { workspaceId, memo: true, status: "DRAFT" } }),
  ]);
  const resolvedRange = resolveDateRange(filters, todayInTimeZone(ctx.workspace.timeZone), ctx.workspace.fyStartMonth);
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const base = `/w/${workspaceId}/transactions`;

  const actions = canCreate ? (
    <>
      {(memos > 0 || memoView) && (
        <Button asChild variant={memoView ? "secondary" : "ghost"}>
          <Link href={memoView ? base : `${base}?memo=1`}>
            <NotebookPen /> {memoView ? "All vouchers" : `Memo vouchers (${memos})`}
          </Link>
        </Button>
      )}
      <Button asChild variant="outline">
        <Link href={`${base}/new`}>
          <PenLine /> Manual entry
        </Link>
      </Button>
      <Button asChild>
        <Link href={`/w/${workspaceId}/entry`}>
          <Sparkles /> AI entry
        </Link>
      </Button>
    </>
  ) : undefined;

  return (
    <>
      <PageHeader
        title={memoView ? "Memo vouchers" : "All Transactions"}
        description={
          memoView
            ? "Vouchers kept for reference only: not posted, and left out of the Day Book, ledgers and reports. Open one to make it a regular voucher."
            : "Every income, expense, transfer and journal in this workspace, with who entered it. Memo vouchers are kept apart."
        }
        actions={actions}
      />
      <TransactionListSection
        workspaceId={workspaceId}
        basePath={base}
        result={result}
        filters={filters}
        categories={categories}
        members={result.members}
        showEnteredBy
        resolvedRange={resolvedRange}
        emptyDescription={memoView ? "Use Save as memo on a new voucher to keep it here without posting it." : "Transactions recorded by any member of this workspace will appear here."}
        emptyAction={actions}
      />
    </>
  );
}
