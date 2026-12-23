import { randomUUID } from "node:crypto";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { prisma } from "@/lib/db";
import { partyBalances } from "@/lib/accounting/credit";
import { previewDocumentNumber } from "@/lib/accounting/billing";
import { registrations as listRegistrations } from "@/lib/accounting/gst-register";
import { stockOnHand } from "@/lib/accounting/stock";
import { listSections, sectionView, tdsFormData } from "@/lib/accounting/tds";
import { priceData } from "@/lib/accounting/price-lists";
import { batchStock } from "@/lib/accounting/batches";
import { serialStock } from "@/lib/accounting/serials";
import { openForeignBills } from "@/lib/accounting/forex";
import { openAdvances } from "@/lib/accounting/advances";
import { savedShipAddresses } from "@/lib/accounting/ship-addresses";
import { CURRENCIES } from "@/lib/money";

/** What the billing form needs: ledgers, GSTINs, stock, TDS sections, price lists and open bills. */
export async function billingFormProps(ctx: WorkspaceContext, today: string) {
  const workspaceId = ctx.workspace.id;
  const [accounts, registrations, nextNumber, stockItems, godowns, onHand, sections, tdsData, prices, batches, foreignBills, advances, serials, shipAddresses] = await Promise.all([
    prisma.account.findMany({
      where: { workspaceId, isActive: true },
      select: { id: true, code: true, name: true, type: true, subtype: true, partyType: true, gstin: true, pan: true, state: true, address: true, priceLevelId: true, creditLimit: true, creditDays: true, itcUse: true },
      orderBy: { name: "asc" },
    }),
    listRegistrations(workspaceId),
    previewDocumentNumber(workspaceId, "SALES", today, ctx.workspace.fyStartMonth),
    prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } }),
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    stockOnHand(workspaceId, today),
    listSections(workspaceId),
    tdsFormData(workspaceId, today),
    priceData(workspaceId),
    batchStock(workspaceId, { asOf: "9999-12-31", withEmpty: true }),
    openForeignBills(prisma, workspaceId),
    openAdvances(workspaceId),
    serialStock(workspaceId),
    savedShipAddresses(workspaceId),
  ]);
  // What customers with a credit limit owe now, so the form can warn before going past it.
  const balances = await partyBalances(prisma, workspaceId, accounts.filter((a) => a.creditLimit !== null).map((a) => a.id));
  return {
    workspaceId,
    accounts: accounts.map((a) => ({ ...a, creditLimit: a.creditLimit?.toString() ?? null, balance: balances.get(a.id) ?? "0" })),
    registrations: registrations.map((r) => ({ id: r.id, gstin: r.gstin, legalName: r.legalName, scheme: r.scheme })),
    today,
    requestId: randomUUID(),
    currency: ctx.workspace.defaultCurrency,
    nextNumber,
    godowns,
    tdsSections: sections.filter((s) => s.isActive).map(sectionView),
    tdsData: tdsData ?? undefined,
    priceLevels: prices.levels,
    prices: prices.entries,
    currencies: CURRENCIES.filter((c) => c !== ctx.workspace.defaultCurrency),
    foreignBills,
    advances,
    shipAddresses,
    batches: batches.filter((b) => b.batchId).map((b) => ({ itemId: b.itemId, number: b.number, expiry: b.expiryDate, godownId: b.godownId, qty: b.qty })),
    serials,
    stockItems: stockItems.map((i) => ({
      id: i.id, name: i.name, unit: i.unit, batchWise: i.batchWise, expiryDates: i.expiryDates, serialNumbers: i.serialNumbers, altUnit: i.altUnit, altFactor: i.altFactor?.toString() ?? null, hsn: i.hsnCode, gstRate: i.gstRate.toString(), salesRate: i.salesRate?.toString() ?? null, purchaseRate: i.purchaseRate?.toString() ?? null,
      onHand: Object.fromEntries([...(onHand?.get(i.id)?.byGodown.entries() ?? [])].map(([g, q]) => [g, q.toFixed(3)])),
    })),
  };
}
