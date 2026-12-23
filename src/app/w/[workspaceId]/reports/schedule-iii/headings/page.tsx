import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { headsFor } from "@/lib/accounting/schedule-iii";
import { ledgerHeads } from "@/lib/accounting/schedule-iii-report";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/feedback";
import { HeadingsForm, type HeadingSection } from "./headings-form";

export const metadata = { title: "Schedule III headings" };

const TYPES = [
  { type: "ASSET", title: "Assets" },
  { type: "LIABILITY", title: "Liabilities" },
  { type: "EQUITY", title: "Capital and reserves" },
  { type: "INCOME", title: "Income" },
  { type: "EXPENSE", title: "Expenses" },
];

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ parties?: string | string[] }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["ACCOUNTS_MANAGE", "SETTINGS_MANAGE"]);
  const parties = (await searchParams).parties === "1";
  const ws = ctx.workspace;
  const ledgers = await ledgerHeads(ws.id);
  // Customers and suppliers can run to thousands and always belong in the same place.
  const isParty = (l: (typeof ledgers)[number]) => !l.chosen && (l.usual === "TRADE_RECEIVABLES" || l.usual === "TRADE_PAYABLES");
  const hidden = ledgers.filter(isParty).length;
  const sections: HeadingSection[] = TYPES.map((t) => ({
    title: t.title,
    options: [...headsFor(t.type)],
    rows: ledgers.filter((l) => l.type === t.type && (parties || !isParty(l))).map((l) => ({ id: l.id, code: l.code, name: l.name, usual: l.usual, chosen: l.chosen ? l.head : ("" as const) })),
  })).filter((s) => s.rows.length);
  const base = `/w/${ws.id}/reports/schedule-iii`;
  return (
    <>
      <PageHeader title="Schedule III headings" description="Each ledger goes under the usual heading for its group. Choose another one where your accountant wants it elsewhere. Your books and other reports don't change." />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button asChild variant="outline" size="sm">
          <Link href={base}>
            <ArrowLeft /> Back to the statements
          </Link>
        </Button>
        {hidden > 0 && (
          <Link href={parties ? `${base}/headings` : `${base}/headings?parties=1`} className="text-sm font-medium text-primary hover:underline">
            {parties ? "Hide customers and suppliers" : `Show ${hidden} ${hidden === 1 ? "customer or supplier" : "customers and suppliers"} too`}
          </Link>
        )}
      </div>
      <HeadingsForm key={ws.settings?.shareCount?.toString() ?? "none"} workspaceId={ws.id} sections={sections} shareCount={ws.settings?.shareCount?.toString() ?? ""} />
    </>
  );
}
