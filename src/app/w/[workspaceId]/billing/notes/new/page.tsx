import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft, FileMinus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, money2 } from "@/lib/money";
import { BILL_LEDGERS, previewDocumentNumber } from "@/lib/accounting/billing";
import { NOTE_LABEL } from "@/lib/accounting/invoice-math";
import { loadNoteSource } from "@/lib/accounting/notes";
import { batchStock } from "@/lib/accounting/batches";
import { serialStock } from "@/lib/accounting/serials";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { NoteForm } from "./note-form";

export const metadata = { title: "New credit or debit note" };

export default async function NewNote({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ against?: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const { against } = await searchParams;
  const src = against ? await loadNoteSource(prisma, ctx, against) : null;
  const back = (
    <Link href={`/w/${workspaceId}/billing/notes`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" /> Credit and debit notes
    </Link>
  );

  if (!src || src.original.status !== "POSTED") {
    return (
      <>
        {back}
        <PageHeader title="New credit or debit note" />
        <Card>
          <EmptyState
            icon={FileMinus}
            title={src ? "This document isn't posted" : "Choose an invoice or bill"}
            description={src ? "Notes can only adjust posted sales invoices and supplier bills." : "Pick the sales invoice or supplier bill the note adjusts."}
            action={
              <Button asChild variant="outline">
                <Link href={`/w/${workspaceId}/billing/notes`}>Choose a document</Link>
              </Button>
            }
          />
        </Card>
      </>
    );
  }

  const credit = src.kind === "CREDIT_NOTE";
  const o = src.original;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const earliest = isoDate(src.date);
  const itemIds = [...new Set(src.lines.map((l) => l.stockItemId).filter((id): id is string => Boolean(id)))];
  const [accounts, taxAccounts, nextNumber, stockItems, batches, serialItems, serials] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, isActive: true, ...(credit ? { type: "INCOME" as const } : BILL_LEDGERS) }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.account.findMany({ where: { workspaceId, isActive: true, type: credit ? "LIABILITY" : "ASSET", id: { not: o.partyLedgerId! } }, select: { id: true, name: true, subtype: true }, orderBy: { name: "asc" } }),
    previewDocumentNumber(workspaceId, src.kind, today, ctx.workspace.fyStartMonth),
    prisma.stockItem.findMany({ where: { workspaceId, id: { in: itemIds }, batchWise: true }, select: { id: true, unit: true, expiryDates: true } }),
    itemIds.length ? batchStock(workspaceId, { asOf: "9999-12-31", itemIds, withEmpty: true }) : [],
    prisma.stockItem.findMany({ where: { workspaceId, id: { in: itemIds }, serialNumbers: true }, select: { id: true, unit: true } }),
    itemIds.length ? serialStock(workspaceId, itemIds) : [],
  ]);
  // What each original line was priced at in its own currency, and the batch it was in.
  const own = new Map(o.invoiceLines.map((l) => [l.lineNo, l]));
  const batchNumber = new Map(batches.filter((b) => b.batchId).map((b) => [b.batchId, b.number]));
  const fx = src.foreign;
  const account = src.lines.map((l) => l.accountId).find((id) => accounts.some((a) => a.id === id)) ?? "";
  const taxAccount = (src.taxLedgerId && taxAccounts.some((a) => a.id === src.taxLedgerId) ? src.taxLedgerId : taxAccounts.find((a) => a.subtype === "TAX")?.id) ?? "";
  const rates = !src.keepsRates ? ["0"] : [...new Set(src.lines.map((l) => Number(l.gstRate).toString()))];

  return (
    <>
      {back}
      <PageHeader
        title={`New ${NOTE_LABEL[src.kind].toLowerCase()}`}
        description={credit ? "For goods a customer returned, or a discount or correction after the sale." : "For goods you returned to a supplier, or a discount or correction on their bill."}
      />
      {src.prior.length > 0 && (
        <Alert className="mb-6" title={`Earlier notes against ${src.number}`}>
          {src.prior.map((n) => `${n.invoiceNumber} (${money2(n.amount)})`).join(", ")}. {money2(src.remaining)} is left to adjust.
        </Alert>
      )}
      {src.remaining.gt(0) ? (
        <NoteForm
          workspaceId={workspaceId}
          kind={src.kind}
          mode={src.mode}
          currency={fx?.currency ?? o.currency}
          baseCurrency={o.currency}
          foreignRate={fx?.rate ?? null}
          against={{ id: o.id, number: src.number, date: formatDate(src.date), total: fx?.total ?? money2(o.amount), party: o.partyName ?? o.partyLedger!.name }}
          remaining={fx?.remaining ?? money2(src.remaining)}
          batchItems={stockItems.map((s) => ({ id: s.id, unit: s.unit, expiryDates: s.expiryDates }))}
          batches={batches.filter((b) => b.batchId).map((b) => ({ itemId: b.itemId, number: b.number, expiry: b.expiryDate, godownId: b.godownId, qty: b.qty }))}
          serialItems={serialItems}
          serials={serials}
          rates={rates}
          lines={src.lines.map((l) => ({
            name: l.description,
            hsn: l.hsn ?? "",
            unit: l.unit,
            qty: Number(l.qty).toString(),
            price: fx && own.get(l.lineNo)?.foreignRate ? dec(own.get(l.lineNo)!.foreignRate!).toFixed(2) : l.rate,
            batch: (own.get(l.lineNo)?.batchId && batchNumber.get(own.get(l.lineNo)!.batchId!)) || "",
            invoiced: own.get(l.lineNo)?.serials ?? [],
            serials: (own.get(l.lineNo)?.serials ?? []).join(", "),
            discount: Number(l.discountPct) ? Number(l.discountPct).toString() : "",
            gstRate: !src.keepsRates ? "0" : Number(l.gstRate).toString(),
            stockItem: l.stockItemId ?? "",
            godown: l.godownId ?? "",
            account: l.accountId && l.accountId !== account && accounts.some((a) => a.id === l.accountId) ? l.accountId : "",
          }))}
          accounts={accounts}
          account={account}
          taxAccounts={taxAccounts.map(({ id, name }) => ({ id, name }))}
          taxAccount={taxAccount}
          nextNumber={nextNumber}
          today={today < earliest ? earliest : today}
          requestId={randomUUID()}
        />
      ) : (
        <Alert variant="warning" title="Nothing left to adjust">
          Earlier notes already cover the whole of {src.number}.
        </Alert>
      )}
    </>
  );
}
