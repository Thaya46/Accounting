import { randomUUID } from "node:crypto";
import Link from "next/link";
import { AlarmClock, ArrowDownLeft, ArrowUpRight, FileMinus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { partyBalances } from "@/lib/accounting/credit";
import { previewDocumentNumber } from "@/lib/accounting/billing";
import { registrations as listRegistrations } from "@/lib/accounting/gst-register";
import { stockOnHand } from "@/lib/accounting/stock";
import { prefillFrom } from "@/lib/accounting/trade-documents";
import { listSections, sectionView, tdsFormData } from "@/lib/accounting/tds";
import { priceData } from "@/lib/accounting/price-lists";
import { batchStock } from "@/lib/accounting/batches";
import { serialStock } from "@/lib/accounting/serials";
import { openForeignBills } from "@/lib/accounting/forex";
import { openAdvances } from "@/lib/accounting/advances";
import { CURRENCIES } from "@/lib/money";
import { isTradeKind, TRADE } from "@/lib/accounting/trade-kinds";
import { Button } from "@/components/ui/button";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { BillingForm } from "./form";

export const metadata = { title: "Invoices and bills" };

export default async function Billing({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ from?: string }> }) {
  const { workspaceId } = await params;
  const { from: fromId } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  // Starting from a quotation, order or note: its open lines become the invoice or bill.
  const source = canCreate && fromId ? await prisma.tradeDocument.findFirst({ where: { id: fromId, workspaceId }, select: { kind: true } }) : null;
  const from = source && fromId && isTradeKind(source.kind) ? await prefillFrom(ctx, fromId, TRADE[source.kind].sale ? "SALES" : "PURCHASE") : null;
  const [accounts, registrations, nextNumber, stockItems, godowns, onHand, sections, tdsData, prices, batches, foreignBills, advances, serials] = await Promise.all([
    prisma.account.findMany({
      where: { workspaceId, isActive: true },
      select: { id: true, code: true, name: true, type: true, subtype: true, partyType: true, gstin: true, pan: true, state: true, address: true, priceLevelId: true, creditLimit: true, creditDays: true, itcUse: true },
      orderBy: { name: "asc" },
    }),
    listRegistrations(workspaceId),
    previewDocumentNumber(workspaceId, "SALES", today, ctx.workspace.fyStartMonth),
    canCreate ? prisma.stockItem.findMany({ where: { workspaceId, isActive: true }, orderBy: { name: "asc" } }) : [],
    canCreate ? prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }) : [],
    canCreate ? stockOnHand(workspaceId, today) : null,
    canCreate ? listSections(workspaceId) : [],
    canCreate ? tdsFormData(workspaceId, today) : null,
    canCreate ? priceData(workspaceId) : { levels: [], entries: [] },
    canCreate ? batchStock(workspaceId, { asOf: "9999-12-31", withEmpty: true }) : [],
    canCreate ? openForeignBills(prisma, workspaceId) : [],
    canCreate ? openAdvances(workspaceId) : [],
    canCreate ? serialStock(workspaceId) : [],
  ]);
  // What customers with a credit limit owe now, so the form can warn before going past it.
  const balances = canCreate ? await partyBalances(prisma, workspaceId, accounts.filter((a) => a.creditLimit !== null).map((a) => a.id)) : new Map<string, string>();
  return (
    <>
      <PageHeader
        title="Invoices and bills"
        description="Invoice customers, enter supplier bills, and match each payment to the invoice it settles, so you always know who still owes what."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${workspaceId}/billing/notes`}>
                <FileMinus /> Credit and debit notes
              </Link>
            </Button>
            {ctx.permissions.has("REPORTS_VIEW") && (
              <>
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/reports/bills-receivable`}>
                  <ArrowDownLeft className="text-income" /> Customers owe you
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/reports/bills-payable`}>
                  <ArrowUpRight className="text-expense" /> You owe suppliers
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/reports/msme`}>
                  <AlarmClock /> MSME suppliers
                </Link>
              </Button>
              </>
            )}
          </div>
        }
      />
      {from && "problem" in from && (
        <Alert variant="warning" title="Can't start from that document" className="mb-6">
          {from.problem}
        </Alert>
      )}
      {canCreate ? (
        <BillingForm
          key={fromId ?? "blank"}
          prefill={from && "prefill" in from ? from.prefill : null}
          workspaceId={workspaceId}
          accounts={accounts.map((a) => ({ ...a, creditLimit: a.creditLimit?.toString() ?? null, balance: balances.get(a.id) ?? "0" }))}
          registrations={registrations.map((r) => ({ id: r.id, gstin: r.gstin, legalName: r.legalName, scheme: r.scheme }))}
          today={today}
          requestId={randomUUID()}
          currency={ctx.workspace.defaultCurrency}
          nextNumber={nextNumber}
          godowns={godowns}
          tdsSections={sections.filter((s) => s.isActive).map(sectionView)}
          tdsData={tdsData ?? undefined}
          priceLevels={prices.levels}
          prices={prices.entries}
          currencies={CURRENCIES.filter((c) => c !== ctx.workspace.defaultCurrency)}
          foreignBills={foreignBills}
          advances={advances}
          batches={batches.filter((b) => b.batchId).map((b) => ({ itemId: b.itemId, number: b.number, expiry: b.expiryDate, godownId: b.godownId, qty: b.qty }))}
          serials={serials}
          stockItems={stockItems.map((i) => ({
            id: i.id, name: i.name, unit: i.unit, batchWise: i.batchWise, expiryDates: i.expiryDates, serialNumbers: i.serialNumbers, altUnit: i.altUnit, altFactor: i.altFactor?.toString() ?? null, hsn: i.hsnCode, gstRate: i.gstRate.toString(), salesRate: i.salesRate?.toString() ?? null, purchaseRate: i.purchaseRate?.toString() ?? null,
            onHand: Object.fromEntries([...(onHand?.get(i.id)?.byGodown.entries() ?? [])].map(([g, q]) => [g, q.toFixed(3)])),
          }))}
        />
      ) : (
        <Alert>You can view balances here. Recording invoices needs permission to create transactions.</Alert>
      )}
    </>
  );
}
