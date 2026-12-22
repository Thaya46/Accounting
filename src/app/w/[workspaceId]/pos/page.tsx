import Link from "next/link";
import { ReceiptText, Settings } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, formatMoney } from "@/lib/money";
import { stockOnHand } from "@/lib/accounting/stock";
import { priceData } from "@/lib/accounting/price-lists";
import { posDay, posSetup } from "@/lib/accounting/pos";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Counter } from "./counter";

export const metadata = { title: "Point of sale" };

export default async function Pos({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const canSetUp = ctx.permissions.has("SETTINGS_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const setup = await posSetup(workspaceId);
  const ready = setup.settings && !setup.problems.length;
  const canPost = ctx.permissions.has("TRANSACTION_POST");

  const actions = (
    <div className="flex flex-wrap gap-2">
      {setup.settings && ctx.permissions.has("TRANSACTION_VIEW") && (
        <Button asChild variant="outline" size="sm">
          <Link href={`/w/${workspaceId}/pos/bills`}>
            <ReceiptText /> Today&apos;s bills
          </Link>
        </Button>
      )}
      {canSetUp && (
        <Button asChild variant="outline" size="sm">
          <Link href={`/w/${workspaceId}/pos/settings`}>
            <Settings /> Counter settings
          </Link>
        </Button>
      )}
    </div>
  );

  if (!ready || !canPost) {
    return (
      <>
        <PageHeader title="Point of sale" description="Quick bills at the counter: scan, take cash, card or UPI, print a receipt." actions={actions} />
        <Card>
          <EmptyState
            icon={ReceiptText}
            title={!canPost ? "You can't bill at the counter" : setup.settings ? "The counter needs a few settings" : "Set up the counter"}
            description={
              !canPost
                ? "Counter bills are posted straight away, so billing needs permission to post transactions. Ask an administrator."
                : canSetUp
                  ? setup.problems.join(" ")
                  : `${setup.problems.join(" ")} Ask an administrator to set up the counter.`
            }
            action={
              canSetUp && canPost ? (
                <Button asChild>
                  <Link href={`/w/${workspaceId}/pos/settings`}>Counter settings</Link>
                </Button>
              ) : undefined
            }
          />
        </Card>
      </>
    );
  }

  const s = setup.settings!;
  const [items, customers, onHand, prices, day] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } }),
    prisma.account.findMany({ where: { workspaceId, isActive: true, type: "ASSET", OR: [{ partyType: "DEBTOR" }, { subtype: "RECEIVABLE" }] }, orderBy: { name: "asc" }, select: { id: true, name: true, gstin: true, state: true, priceLevelId: true } }),
    stockOnHand(workspaceId, today),
    priceData(workspaceId),
    posDay(workspaceId, today),
  ]);
  const godown = s.godownId ?? (await prisma.godown.findFirst({ where: { workspaceId, isActive: true }, orderBy: { createdAt: "asc" } }))?.id ?? null;
  const walkIn = customers.find((c) => c.id === s.partyId)!;
  const ordered = [walkIn, ...customers.filter((c) => c.id !== walkIn.id)];
  const currency = ctx.workspace.defaultCurrency;

  return (
    <>
      <PageHeader
        title="Point of sale"
        description={`Today: ${day.count} bill${day.count === 1 ? "" : "s"}, ${formatMoney(day.total, currency, { decimals: true })}.`}
        actions={actions}
      />
      {!items.length ? (
        <Alert variant="warning">Add stock items to sell first, under Inventory.</Alert>
      ) : (
        <Counter
          workspaceId={workspaceId}
          currency={currency}
          today={today}
          walkIn={walkIn.id}
          customers={ordered}
          levels={prices.levels}
          entries={prices.entries}
          defaultLevel={s.priceLevelId}
          ourGstin={setup.registration?.gstin ?? null}
          modes={setup.modes}
          roundOff={s.roundOff}
          items={items.map((i) => ({
            id: i.id, name: i.name, sku: i.sku, barcode: i.barcode, unit: i.unit, gstRate: dec(i.gstRate).toString(), salesRate: i.salesRate ? dec(i.salesRate).toFixed(2) : null,
            onHand: (godown ? onHand.get(i.id)?.byGodown.get(godown) : onHand.get(i.id)?.total)?.toFixed(3) ?? "0",
          }))}
        />
      )}
    </>
  );
}
