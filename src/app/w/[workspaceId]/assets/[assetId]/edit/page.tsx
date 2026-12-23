import { notFound, redirect } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/dates";
import { dec } from "@/lib/money";
import { FIXED_LEDGERS, getAsset } from "@/lib/accounting/fixed-assets";
import { PageHeader } from "@/components/ui/feedback";
import { AssetForm } from "../../asset-form";
import { updateAssetAction } from "../../actions";

export const metadata = { title: "Change an asset" };

export default async function EditAsset({ params }: { params: Promise<{ workspaceId: string; assetId: string }> }) {
  const { workspaceId: ws, assetId } = await params;
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const found = await getAsset(ctx, assetId);
  if (!found) notFound();
  const a = found.asset;
  if (a.disposal) redirect(`/w/${ws}/assets/${assetId}`);
  const ledgers = await prisma.account.findMany({ where: { workspaceId: ws, OR: [{ isActive: true, ...FIXED_LEDGERS }, { id: a.account.id }] }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  return (
    <>
      <PageHeader title={`Change ${a.name}`} description={a.code} />
      <AssetForm
        workspaceId={ws}
        action={updateAssetAction.bind(null, ws, assetId)}
        ledgers={ledgers}
        startMonth={ctx.workspace.fyStartMonth}
        today={todayInTimeZone(ctx.workspace.timeZone)}
        currency={ctx.workspace.defaultCurrency}
        editing={{ code: a.code, locked: a.charges.length > 0 }}
        values={{
          name: a.name, code: a.code, classKey: a.classKey, accountId: a.account.id, cost: a.cost, purchaseDate: a.purchaseDate, putToUse: a.putToUse, method: a.terms.method,
          lifeYears: a.terms.lifeYears ? dec(a.terms.lifeYears).toString() : "", residual: String(a.terms.residual), shifts: String(a.terms.shifts), openingDate: a.openingDate ?? "", openingDepreciation: a.openingDepreciation,
          taxRate: a.taxRate ? dec(a.taxRate).toString() : "", taxOpening: a.taxOpening ?? "", location: a.location ?? "", serialNumber: a.serialNumber ?? "", supplier: a.supplier ?? "", billNumber: a.billNumber ?? "", note: a.note ?? "",
        }}
      />
    </>
  );
}
