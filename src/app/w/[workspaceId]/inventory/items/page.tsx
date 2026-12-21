import Link from "next/link";
import { ArrowLeft, Package } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { stockOnHand } from "@/lib/accounting/stock";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ItemForm } from "../item-form";
import { qtyText } from "../format";

export const metadata = { title: "Stock items" };

export default async function Items({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const canManage = ctx.permissions.has("ACCOUNTS_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const [items, groups, onHand] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId }, include: { group: true }, orderBy: [{ isActive: "desc" }, { name: "asc" }] }),
    prisma.stockGroup.findMany({ where: { workspaceId }, orderBy: { name: "asc" } }),
    stockOnHand(workspaceId, today),
  ]);
  const currency = ctx.workspace.defaultCurrency;

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Inventory
      </Link>
      <PageHeader title="Stock items" description="The goods you buy, keep and sell by quantity. Pick them on invoices and bills, and stock moves in and out by itself." />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader>
            <CardTitle>Items</CardTitle>
            <CardDescription>{items.length ? `${items.length} item${items.length === 1 ? "" : "s"}. In stock today, across all godowns.` : "None yet."}</CardDescription>
          </CardHeader>
          {items.length ? (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Item</TH>
                  <TH>HSN · GST</TH>
                  <TH className="text-right">Selling price</TH>
                  <TH className="pr-6 text-right">In stock</TH>
                </TR>
              </THead>
              <TBody>
                {items.map((i) => {
                  const qty = onHand.get(i.id)?.total;
                  const low = i.reorderLevel && qty && qty.lte(i.reorderLevel.toString());
                  return (
                    <TR key={i.id} className={i.isActive ? undefined : "opacity-60"}>
                      <TD className="pl-6">
                        <Link href={`/w/${workspaceId}/inventory/items/${i.id}`} className="font-medium hover:underline">
                          {i.name}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {[i.sku, i.group?.name, i.isActive ? null : "Inactive"].filter(Boolean).join(" · ") || "No group"}
                        </span>
                      </TD>
                      <TD className="whitespace-nowrap text-muted-foreground">
                        <span className="font-mono">{i.hsnCode ?? "—"}</span> · {Number(i.gstRate)}%
                      </TD>
                      <TD className="whitespace-nowrap text-right tabular">{i.salesRate ? formatMoney(i.salesRate, currency, { decimals: true }) : "—"}</TD>
                      <TD className="whitespace-nowrap pr-6 text-right tabular">
                        {qtyText(qty, i.unit)}
                        {qty?.lt(0) ? (
                          <Badge variant="danger" className="ml-2">Negative</Badge>
                        ) : low ? (
                          <Badge variant="warning" className="ml-2">Reorder</Badge>
                        ) : null}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          ) : (
            <EmptyState icon={Package} title="No stock items yet" description={canManage ? "Add the first one with the form here." : "Someone who manages accounts can add them."} />
          )}
        </Card>

        {canManage && (
          <Card>
            <CardHeader>
              <CardTitle>Add an item</CardTitle>
              <CardDescription>Then set its opening stock on the item's page.</CardDescription>
            </CardHeader>
            <CardContent>
              <ItemForm workspaceId={workspaceId} groups={groups.map((g) => ({ id: g.id, name: g.name }))} />
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
