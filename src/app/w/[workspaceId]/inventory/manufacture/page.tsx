import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft, Package } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { stockOnHand } from "@/lib/accounting/stock";
import { batchStock } from "@/lib/accounting/batches";
import { defaultGodown } from "@/lib/accounting/stock-lines";
import { listBoms, unitCosts } from "@/lib/accounting/manufacturing";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { ManufactureForm } from "./manufacture-form";

export const metadata = { title: "Manufacture" };

export default async function Manufacture({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ bom?: string }> }) {
  const { workspaceId } = await params;
  const { bom } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const items = await prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } });
  if (items.length) await defaultGodown(prisma, workspaceId);
  const [godowns, onHand, costs, boms, batches] = await Promise.all([
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" } }),
    stockOnHand(workspaceId, today),
    unitCosts(workspaceId, today),
    listBoms(workspaceId, { activeOnly: true }),
    items.some((i) => i.batchWise) ? batchStock(workspaceId, { asOf: "9999-12-31", withEmpty: true }) : [],
  ]);
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/bom`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Bills of materials
      </Link>
      <PageHeader title="Manufacture" description="Record a batch you made: the components used leave stock and the goods made come in, valued at what went into them." />
      {items.length > 1 ? (
        <ManufactureForm
          workspaceId={workspaceId}
          today={today}
          requestId={randomUUID()}
          currency={ctx.workspace.defaultCurrency}
          initialBom={bom}
          boms={boms}
          batches={batches.filter((b) => b.batchId).map((b) => ({ itemId: b.itemId, number: b.number, expiry: b.expiryDate, godownId: b.godownId, qty: b.qty }))}
          godowns={godowns.map((g) => ({ id: g.id, name: g.name }))}
          items={items.map((i) => ({
            id: i.id, name: i.name, unit: i.unit, batchWise: i.batchWise, expiryDates: i.expiryDates, rate: (costs.get(i.id) ?? 0).toString(),
            onHand: Object.fromEntries([...(onHand.get(i.id)?.byGodown.entries() ?? [])].map(([g, q]) => [g, q.toFixed(3)])),
          }))}
        />
      ) : (
        <Card>
          <EmptyState
            icon={Package}
            title="Add your stock items first"
            description="Manufacturing needs the item you make and the components it's made from, each as a stock item."
            action={
              <Button asChild>
                <Link href={`/w/${workspaceId}/inventory/items`}>Stock items</Link>
              </Button>
            }
          />
        </Card>
      )}
    </>
  );
}
