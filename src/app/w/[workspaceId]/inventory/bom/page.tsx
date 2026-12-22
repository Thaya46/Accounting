import Link from "next/link";
import { ArrowLeft, Factory, Pencil, Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { listBoms, unitCosts } from "@/lib/accounting/manufacturing";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { prisma } from "@/lib/db";
import { qtyText } from "../format";

export const metadata = { title: "Bills of materials" };

export default async function Boms({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const canManage = ctx.permissions.has("ACCOUNTS_MANAGE");
  const canMake = ctx.permissions.has("TRANSACTION_CREATE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [boms, costs, items] = await Promise.all([listBoms(workspaceId), unitCosts(workspaceId, today), prisma.stockItem.findMany({ where: { workspaceId }, select: { id: true, name: true, unit: true } })]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const currency = ctx.workspace.defaultCurrency;

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Inventory
      </Link>
      <PageHeader
        title="Bills of materials"
        description="What goes into making each item. Manufacture a batch from one, and its components leave stock while the item made comes in, valued at what they cost."
        actions={
          <div className="flex flex-wrap gap-2">
            {canMake && (
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/inventory/manufacture`}>
                  <Factory /> Manufacture
                </Link>
              </Button>
            )}
            {canManage && (
              <Button asChild size="sm">
                <Link href={`/w/${workspaceId}/inventory/bom/new`}>
                  <Plus /> New bill of materials
                </Link>
              </Button>
            )}
          </div>
        }
      />
      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Bills of materials</CardTitle>
          <CardDescription>Cost per unit is an estimate at today&apos;s stock values.</CardDescription>
        </CardHeader>
        {boms.length ? (
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Item made</TH>
                <TH>Components</TH>
                <TH className="text-right">Cost per unit</TH>
                <TH className="pr-6 text-right">
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {boms.map((b) => {
                const materials = b.components.reduce((s, c) => s.plus(dec(c.qty).times(costs.get(c.item) ?? 0)), dec(0));
                const extra = b.costs.reduce((s, c) => s.plus(dec(c.amount)), dec(0));
                const shares = b.byproducts.reduce((s, x) => s.plus(dec(x.share)), dec(0));
                const perUnit = materials.plus(extra).times(dec(100).minus(shares)).div(100).div(dec(b.quantity));
                const names = b.components.map((c) => itemById.get(c.item)?.name ?? "—");
                return (
                  <TR key={b.id} className={b.isActive ? undefined : "opacity-60"}>
                    <TD className="pl-6">
                      <span className="font-medium">{b.itemName}</span>
                      <span className="block text-xs text-muted-foreground">
                        {b.name} · a batch makes {qtyText(b.quantity, b.unit)}
                        {!b.isActive && " · not in use"}
                      </span>
                    </TD>
                    <TD className="text-muted-foreground">
                      {names.slice(0, 3).join(", ")}
                      {names.length > 3 ? ` and ${names.length - 3} more` : ""}
                      {b.byproducts.length > 0 && <span className="block text-xs">Also gives {b.byproducts.map((x) => itemById.get(x.item)?.name ?? "—").join(", ")}</span>}
                    </TD>
                    <TD className="whitespace-nowrap text-right tabular">{formatMoney(perUnit.toFixed(2), currency, { decimals: true })}</TD>
                    <TD className="pr-6">
                      <div className="flex justify-end gap-1">
                        {canMake && b.isActive && (
                          <Button asChild variant="outline" size="sm">
                            <Link href={`/w/${workspaceId}/inventory/manufacture?bom=${b.id}`}>
                              <Factory /> Make
                            </Link>
                          </Button>
                        )}
                        {canManage && (
                          <Button asChild variant="ghost" size="sm">
                            <Link href={`/w/${workspaceId}/inventory/bom/${b.id}`} aria-label={`Edit ${b.itemName} ${b.name}`}>
                              <Pencil />
                            </Link>
                          </Button>
                        )}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        ) : (
          <EmptyState
            icon={Factory}
            title="No bills of materials yet"
            description="Add one for each item you make: the components a batch uses, any by-products, and costs such as labour."
            action={
              canManage ? (
                <Button asChild>
                  <Link href={`/w/${workspaceId}/inventory/bom/new`}>New bill of materials</Link>
                </Button>
              ) : undefined
            }
          />
        )}
      </Card>
    </>
  );
}
