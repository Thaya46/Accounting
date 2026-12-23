import Link from "next/link";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/dates";
import { FIXED_LEDGERS, purchasesToAdd } from "@/lib/accounting/fixed-assets";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { AssetForm, type AssetFormValues } from "../asset-form";
import { addAssetAction } from "../actions";

export const metadata = { title: "Add an asset" };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function NewAsset({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const sp = await searchParams;
  const [from, account] = [one(sp.from), one(sp.account)];
  const [ledgers, purchases] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId: ws, isActive: true, ...FIXED_LEDGERS }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    from && account ? purchasesToAdd(prisma, ws, { transactionId: from, accountId: account }) : [],
  ]);
  const purchase = purchases[0];
  // One line on that ledger names the asset; several leave it to be typed.
  const lines = purchase ? await prisma.invoiceLine.findMany({ where: { transactionId: purchase.transactionId, accountId: purchase.accountId }, select: { description: true } }) : [];
  const values: Partial<AssetFormValues> = purchase
    ? { name: lines.length === 1 ? lines[0].description : "", accountId: purchase.accountId, cost: purchase.left, purchaseDate: purchase.date, putToUse: purchase.date, supplier: purchase.supplier ?? "", billNumber: purchase.billNumber ?? "" }
    : {};
  return (
    <>
      <PageHeader title="Add an asset" description="Its cost, how long it will be used, and where it is. Depreciation follows from these." />
      {!ledgers.length ? (
        <Card>
          <EmptyState
            title="No fixed asset ledgers yet"
            description="Add a ledger of the type Asset, subtype Fixed asset, like Machinery or Computers. Then add the assets in it here."
            action={
              <Button asChild>
                <Link href={`/w/${ws}/accounts`}>Open the chart of accounts</Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-6">
          {from && !purchase && <Alert variant="info">Everything on that entry is already in the register. You can add another asset below.</Alert>}
          {lines.length > 1 && (
            <Alert variant="info">
              That bill has {lines.length} items on this ledger: {lines.map((l) => l.description).join(", ")}. Add them one at a time, with the cost of each.
            </Alert>
          )}
          <AssetForm
            workspaceId={ws}
            action={addAssetAction.bind(null, ws)}
            ledgers={ledgers}
            startMonth={ctx.workspace.fyStartMonth}
            today={todayInTimeZone(ctx.workspace.timeZone)}
            currency={ctx.workspace.defaultCurrency}
            values={values}
            purchase={purchase ? { id: purchase.transactionId, number: purchase.number, left: purchase.left } : undefined}
          />
        </div>
      )}
    </>
  );
}
