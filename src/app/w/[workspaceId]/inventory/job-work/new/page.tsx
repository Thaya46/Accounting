import Link from "next/link";
import { randomUUID } from "node:crypto";
import { ArrowLeft, Package } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { stockOnHand } from "@/lib/accounting/stock";
import { unitCosts } from "@/lib/accounting/manufacturing";
import { defaultGodown } from "@/lib/accounting/stock-lines";
import { registrations as listRegistrations } from "@/lib/accounting/gst-register";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { SendForm } from "./send-form";

export const metadata = { title: "Send for job work" };

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ party?: string }> }) {
  const { workspaceId } = await params;
  const { party } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const items = await prisma.stockItem.findMany({ where: { workspaceId, isActive: true, batchWise: false, serialNumbers: false }, orderBy: { name: "asc" } });
  if (items.length) await defaultGodown(prisma, workspaceId);
  const [parties, godowns, onHand, costs, regs] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, isActive: true, partyType: { not: null } }, select: { id: true, name: true, gstin: true, partyType: true }, orderBy: { name: "asc" } }),
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    stockOnHand(workspaceId, today),
    unitCosts(workspaceId, today),
    listRegistrations(workspaceId),
  ]);
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/job-work`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Job work
      </Link>
      <PageHeader title="Send for job work" description="Goods sent to a job worker on a delivery challan, without GST. They stay in your stock, in a godown kept for the job worker, until they come back." />
      {items.length ? (
        <SendForm
          workspaceId={workspaceId}
          today={today}
          requestId={randomUUID()}
          party={parties.some((p) => p.id === party) ? party! : ""}
          parties={parties.map((p) => ({ id: p.id, name: p.name, gstin: p.gstin, supplier: p.partyType === "CREDITOR" }))}
          godowns={godowns}
          registrations={regs.map((r) => ({ id: r.id, label: `${r.gstin} · ${r.legalName}` }))}
          items={items.map((i) => ({
            id: i.id, name: i.name, unit: i.unit, rate: (costs.get(i.id) ?? 0).toString(),
            onHand: Object.fromEntries([...(onHand.get(i.id)?.byGodown.entries() ?? [])].map(([g, q]) => [g, q.toFixed(3)])),
          }))}
        />
      ) : (
        <Card>
          <EmptyState
            icon={Package}
            title="No stock items to send"
            description="Job work takes stock items that aren't kept in batches or by serial number."
            action={
              <Button asChild>
                <Link href={`/w/${workspaceId}/inventory/items`}>Open stock items</Link>
              </Button>
            }
          />
        </Card>
      )}
    </>
  );
}
