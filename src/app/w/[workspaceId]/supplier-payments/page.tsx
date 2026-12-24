import Link from "next/link";
import { HandCoins, Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { listSupplierPayments, RUN_STATE } from "@/lib/accounting/supplier-payments";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { SupplierTabs } from "./tabs";

export const metadata = { title: "Supplier payments" };

export default async function SupplierPayments({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const runs = await listSupplierPayments(ctx);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const start = canCreate && (
    <Button asChild size="sm">
      <Link href={`/w/${ws}/supplier-payments/new`}>
        <Plus /> Pay suppliers
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader title="Supplier payments" description="Choose the bills due, have the payments approved, and pay every supplier with one file for your bank." actions={start || undefined} />
      <SupplierTabs workspaceId={ws} current="PAYMENTS" canManage={ctx.permissions.has("ACCOUNTS_MANAGE")} />
      <Card>
        {runs.length === 0 ? (
          <EmptyState icon={HandCoins} title="No supplier payments yet" description="Pay several suppliers in one go instead of one by one on your bank's website." action={start || undefined} />
        ) : (
          <ul className="divide-y">
            {runs.map((r) => (
              <li key={r.id}>
                <Link href={`/w/${ws}/supplier-payments/${r.id}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 transition-colors hover:bg-muted/50">
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{r.number}</span>
                      <Badge variant={RUN_STATE[r.state].badge}>{RUN_STATE[r.state].label}</Badge>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {formatDate(r.date)}, {r.suppliers} {r.suppliers === 1 ? "supplier" : "suppliers"} from {r.from}. Made by {r.by}.{r.dropped > 0 && ` ${r.dropped} cancelled or returned.`}
                    </span>
                  </span>
                  <span className={`text-lg font-semibold tabular ${r.state === "STOPPED" ? "text-muted-foreground line-through" : ""}`}>{money(r.state === "STOPPED" ? r.asked : r.total)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
