import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { listBoms, unitCosts } from "@/lib/accounting/manufacturing";
import { PageHeader } from "@/components/ui/feedback";
import { BomForm } from "../bom-form";

export const metadata = { title: "Bill of materials" };

export default async function EditBom({ params }: { params: Promise<{ workspaceId: string; bomId: string }> }) {
  const { workspaceId, bomId } = await params;
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const bom = (await listBoms(workspaceId)).find((b) => b.id === bomId);
  if (!bom) notFound();
  const used = new Set([bom.itemId, ...bom.components.map((c) => c.item), ...bom.byproducts.map((b) => b.item)]);
  const [items, costs] = await Promise.all([
    // Inactive items stay listed when this bill of materials already uses them.
    prisma.stockItem.findMany({ where: { workspaceId, OR: [{ isActive: true }, { id: { in: [...used] } }] }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
    unitCosts(workspaceId, today),
  ]);
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/bom`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Bills of materials
      </Link>
      <PageHeader title={`${bom.itemName}: ${bom.name}`} description="Changes apply to batches you make from now on. Past manufacturing journals keep what they used." />
      <BomForm workspaceId={workspaceId} currency={ctx.workspace.defaultCurrency} bom={bom} items={items.map((i) => ({ ...i, rate: (costs.get(i.id) ?? 0).toString() }))} />
    </>
  );
}
