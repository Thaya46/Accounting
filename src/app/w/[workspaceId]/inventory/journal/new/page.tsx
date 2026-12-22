import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft, Package } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { stockOnHand } from "@/lib/accounting/stock";
import { batchStock } from "@/lib/accounting/batches";
import { serialStock } from "@/lib/accounting/serials";
import { defaultGodown } from "@/lib/accounting/stock-lines";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { JournalForm } from "./journal-form";

export const metadata = { title: "New stock journal" };

export default async function NewJournal({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const items = await prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } });
  if (items.length) await defaultGodown(prisma, workspaceId);
  const [godowns, onHand, batches, serials] = await Promise.all([
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" } }),
    stockOnHand(workspaceId, today),
    items.some((i) => i.batchWise) ? batchStock(workspaceId, { asOf: "9999-12-31", withEmpty: true }) : [],
    items.some((i) => i.serialNumbers) ? serialStock(workspaceId) : [],
  ]);
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/journal`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Stock journal
      </Link>
      <PageHeader title="New stock journal" description="Move stock between godowns, or correct it after a count." />
      {items.length ? (
        <JournalForm
          workspaceId={workspaceId}
          today={today}
          requestId={randomUUID()}
          godowns={godowns.map((g) => ({ id: g.id, name: g.name }))}
          batches={batches.filter((b) => b.batchId).map((b) => ({ itemId: b.itemId, number: b.number, expiry: b.expiryDate, godownId: b.godownId, qty: b.qty }))}
          serials={serials}
          items={items.map((i) => ({
            id: i.id, name: i.name, unit: i.unit, batchWise: i.batchWise, expiryDates: i.expiryDates, serialNumbers: i.serialNumbers,
            onHand: Object.fromEntries([...(onHand.get(i.id)?.byGodown.entries() ?? [])].map(([g, q]) => [g, q.toFixed(3)])),
          }))}
        />
      ) : (
        <Card>
          <EmptyState
            icon={Package}
            title="No stock items yet"
            description="Add stock items first."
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
