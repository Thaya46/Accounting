import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { registrations as listRegistrations } from "@/lib/accounting/gst-register";
import { stockOnHand } from "@/lib/accounting/stock";
import { batchStock } from "@/lib/accounting/batches";
import { serialStock } from "@/lib/accounting/serials";
import { defaultGodown } from "@/lib/accounting/stock-lines";
import { prefillFrom, previewTradeNumber } from "@/lib/accounting/trade-documents";
import { priceData } from "@/lib/accounting/price-lists";
import { savedShipAddresses } from "@/lib/accounting/ship-addresses";
import { isTradeKind, TRADE, type TradeKind } from "@/lib/accounting/trade-kinds";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { OrderForm } from "./order-form";

export const metadata = { title: "New document" };

export default async function NewOrder({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ kind?: string; from?: string }> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const kind: TradeKind = isTradeKind(sp.kind) ? sp.kind : "QUOTATION";
  const info = TRADE[kind];
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const from = sp.from ? await prefillFrom(ctx, sp.from, kind) : null;
  const items = await prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } });
  if (items.length && info.stock !== 0) await defaultGodown(prisma, workspaceId);
  const [accounts, registrations, nextNumber, godowns, onHand, prices, batches, serials, shipAddresses] = await Promise.all([
    prisma.account.findMany({
      where: { workspaceId, isActive: true, type: info.sale ? "ASSET" : "LIABILITY", OR: [{ partyType: info.sale ? "DEBTOR" : "CREDITOR" }, { subtype: info.sale ? "RECEIVABLE" : "PAYABLE" }] },
      select: { id: true, name: true, gstin: true, state: true, address: true, priceLevelId: true },
      orderBy: { name: "asc" },
    }),
    listRegistrations(workspaceId),
    previewTradeNumber(workspaceId, kind, today, ctx.workspace.fyStartMonth),
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    items.length ? stockOnHand(workspaceId, today) : null,
    info.sale ? priceData(workspaceId) : { levels: [], entries: [] },
    info.stock !== 0 && items.some((i) => i.batchWise) ? batchStock(workspaceId, { asOf: "9999-12-31", withEmpty: true }) : [],
    info.stock !== 0 && items.some((i) => i.serialNumbers) ? serialStock(workspaceId) : [],
    info.sale ? savedShipAddresses(workspaceId) : [],
  ]);

  return (
    <>
      <Link href={`/w/${workspaceId}/orders?kind=${kind}`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> {info.plural}
      </Link>
      <PageHeader title={`New ${info.label.toLowerCase()}`} description={info.description} />
      {from && "problem" in from ? (
        <Alert variant="warning" title="Can't start from that document">
          {from.problem}
        </Alert>
      ) : (
        <OrderForm
          workspaceId={workspaceId}
          kind={kind}
          parties={accounts}
          registrations={registrations.map((r) => ({ id: r.id, gstin: r.gstin, legalName: r.legalName }))}
          today={today}
          requestId={randomUUID()}
          currency={ctx.workspace.defaultCurrency}
          nextNumber={nextNumber}
          godowns={godowns}
          prefill={from?.prefill ?? null}
          priceLevels={prices.levels}
          prices={prices.entries}
          batches={batches.filter((b) => b.batchId).map((b) => ({ itemId: b.itemId, number: b.number, expiry: b.expiryDate, godownId: b.godownId, qty: b.qty }))}
          serials={serials}
          shipAddresses={shipAddresses}
          stockItems={items.map((i) => ({
            id: i.id, name: i.name, unit: i.unit, batchWise: i.batchWise, expiryDates: i.expiryDates, serialNumbers: i.serialNumbers, altUnit: i.altUnit, altFactor: i.altFactor?.toString() ?? null, hsn: i.hsnCode, gstRate: i.gstRate.toString(), salesRate: i.salesRate?.toString() ?? null, purchaseRate: i.purchaseRate?.toString() ?? null,
            onHand: Object.fromEntries([...(onHand?.get(i.id)?.byGodown.entries() ?? [])].map(([g, q]) => [g, q.toFixed(3)])),
          }))}
        />
      )}
    </>
  );
}
