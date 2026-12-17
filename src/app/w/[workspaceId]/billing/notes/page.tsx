import Link from "next/link";
import { ArrowLeft, FileMinus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { NOTE_LABEL, type NoteKind } from "@/lib/accounting/invoice-math";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata = { title: "Credit and debit notes" };

export default async function Notes({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const [notes, documents] = await Promise.all([
    prisma.transaction.findMany({
      where: { workspaceId, voucherType: { in: ["CREDIT_NOTE", "DEBIT_NOTE"] } },
      select: {
        id: true, voucherType: true, invoiceNumber: true, number: true, date: true, amount: true, currency: true, status: true, partyName: true,
        partyLedger: { select: { name: true } }, originalTransaction: { select: { id: true, invoiceNumber: true, number: true } },
      },
      orderBy: [{ date: "desc" }, { number: "desc" }],
      take: 100,
    }),
    canCreate
      ? prisma.transaction.findMany({
          where: { workspaceId, status: "POSTED", voucherType: { in: ["SALES", "PURCHASE"] }, partyLedgerId: { not: null } },
          select: { id: true, voucherType: true, invoiceNumber: true, reference: true, number: true, date: true, amount: true, currency: true, partyName: true, partyLedger: { select: { name: true } } },
          orderBy: [{ date: "desc" }, { number: "desc" }],
          take: 300,
        })
      : [],
  ]);
  const label = (d: (typeof documents)[number]) =>
    `${d.invoiceNumber ?? d.reference ?? `#${d.number}`} · ${d.partyName ?? d.partyLedger?.name ?? ""} · ${formatMoney(d.amount, d.currency, { decimals: true })} · ${formatDate(d.date)}`;
  const sales = documents.filter((d) => d.voucherType === "SALES");
  const bills = documents.filter((d) => d.voucherType === "PURCHASE");

  return (
    <>
      <Link href={`/w/${workspaceId}/billing`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Invoices and bills
      </Link>
      <PageHeader
        title="Credit and debit notes"
        description="A credit note takes goods back from a customer or gives them money off an invoice. A debit note does the same for a bill from a supplier."
      />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader>
            <CardTitle>Notes</CardTitle>
            <CardDescription>The latest 100, newest first.</CardDescription>
          </CardHeader>
          {notes.length ? (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Number</TH>
                  <TH>Party</TH>
                  <TH>Against</TH>
                  <TH className="text-right">Amount</TH>
                  <TH className="pr-6">Status</TH>
                </TR>
              </THead>
              <TBody>
                {notes.map((n) => (
                  <TR key={n.id}>
                    <TD className="whitespace-nowrap pl-6">
                      <Link href={`/w/${workspaceId}/transactions/${n.id}`} className="font-medium hover:underline">
                        {n.invoiceNumber ?? `#${n.number}`}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {NOTE_LABEL[n.voucherType as NoteKind]} · {formatDate(n.date)}
                      </span>
                    </TD>
                    <TD className="text-muted-foreground">{n.partyName ?? n.partyLedger?.name}</TD>
                    <TD className="whitespace-nowrap">
                      {n.originalTransaction ? (
                        <Link href={`/w/${workspaceId}/transactions/${n.originalTransaction.id}`} className="hover:underline">
                          {n.originalTransaction.invoiceNumber ?? `#${n.originalTransaction.number}`}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </TD>
                    <TD className="whitespace-nowrap text-right tabular">{formatMoney(n.amount, n.currency, { decimals: true })}</TD>
                    <TD className="pr-6">{n.status === "POSTED" ? <Badge variant={n.voucherType === "CREDIT_NOTE" ? "info" : "secondary"}>Posted</Badge> : <StatusBadge status={n.status} />}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState icon={FileMinus} title="No notes yet" description="Raise one from a posted invoice or bill." />
          )}
        </Card>

        {canCreate && (
          <Card>
            <CardHeader>
              <CardTitle>Raise a note</CardTitle>
              <CardDescription>Pick the invoice or bill it adjusts. You can also start from the invoice itself.</CardDescription>
            </CardHeader>
            <CardContent>
              {documents.length ? (
                <form action={`/w/${workspaceId}/billing/notes/new`} className="grid gap-4">
                  <FormField label="Invoice or bill" htmlFor="n-against" required>
                    <NativeSelect id="n-against" name="against" required defaultValue="">
                      <option value="">Choose one…</option>
                      {sales.length > 0 && (
                        <optgroup label="Sales invoices: credit note">
                          {sales.map((d) => (
                            <option key={d.id} value={d.id}>
                              {label(d)}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {bills.length > 0 && (
                        <optgroup label="Supplier bills: debit note">
                          {bills.map((d) => (
                            <option key={d.id} value={d.id}>
                              {label(d)}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </NativeSelect>
                  </FormField>
                  <Button type="submit">Continue</Button>
                </form>
              ) : (
                <p className="text-sm text-muted-foreground">There are no posted invoices or bills yet. Make one in Invoices and bills first.</p>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
