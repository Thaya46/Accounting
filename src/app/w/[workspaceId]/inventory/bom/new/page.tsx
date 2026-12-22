import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { unitCosts } from "@/lib/accounting/manufacturing";
import { PageHeader } from "@/components/ui/feedback";
import { BomForm } from "../bom-form";

export const metadata = { title: "New bill of materials" };

export default async function NewBom({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ item?: string }> }) {
  const { workspaceId } = await params;
  const { item } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [items, costs] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
    unitCosts(workspaceId, today),
  ]);
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/bom`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Bills of materials
      </Link>
      <PageHeader title="New bill of materials" description="The components one batch uses, anything else it gives, and its other costs." />
      <BomForm
        workspaceId={workspaceId}
        currency={ctx.workspace.defaultCurrency}
        defaultItem={items.some((i) => i.id === item) ? item : undefined}
        items={items.map((i) => ({ ...i, rate: (costs.get(i.id) ?? 0).toString() }))}
      />
    </>
  );
}
