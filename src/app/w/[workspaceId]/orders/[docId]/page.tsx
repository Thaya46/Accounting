import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, Printer } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { shipToOf, shipToText } from "@/lib/accounting/ship-to";
import { formatDate, formatDateTime, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { states } from "@/lib/accounting/gst-india";
import { isSendableOrder } from "@/lib/accounting/order-email";
import { loadTradeDocument } from "@/lib/accounting/trade-documents";
import { TARGET_LABEL, TRADE, type TradeKind, type TradeTarget } from "@/lib/accounting/trade-kinds";
import { EmailDocument } from "@/components/transactions/email-document";
import { WhatsAppDocument } from "@/components/transactions/whatsapp-document";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { qtyText } from "../../inventory/format";
import { cancelTradeAction, closeTradeAction } from "../actions";
import { emailOrderAction, whatsappOrderAction } from "../share-actions";

export const metadata = { title: "Document" };

const TONE = { info: "info", warning: "warning", success: "success", muted: "muted" } as const;
const COLUMNS: Record<TradeKind, [string, string]> = {
  QUOTATION: ["Taken up", "Not yet"],
  SALES_ORDER: ["Delivered or invoiced", "Pending"],
  DELIVERY_NOTE: ["Invoiced", "To invoice"],
  PURCHASE_ORDER: ["Received or billed", "Pending"],
  RECEIPT_NOTE: ["Billed", "To bill"],
};
const VOUCHER: Record<string, string> = { SALES: "Sales invoice", PURCHASE: "Supplier bill" };

export default async function OrderDocument({ params }: { params: Promise<{ workspaceId: string; docId: string }> }) {
  const { workspaceId, docId } = await params;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const doc = await loadTradeDocument(ctx, docId, today);
  if (!doc) notFound();
  const info = TRADE[doc.kind];
  const money = (v: { toString(): string }) => formatMoney(v.toString(), ctx.workspace.defaultCurrency, { decimals: true });
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const open = doc.status === "OPEN";
  const next = open && doc.progress !== "all" && canCreate ? info.targets : [];
  const targetHref = (t: TradeTarget) => (t === "SALES" || t === "PURCHASE" ? `/w/${workspaceId}/billing?from=${doc.id}` : `/w/${workspaceId}/orders/new?kind=${t}&from=${doc.id}`);
  const canCancel = doc.status !== "CANCELLED" && (ctx.permissions.has("TRANSACTION_REVERSE") || (canCreate && doc.createdById === ctx.user.id));
  const [doneLabel, leftLabel] = COLUMNS[doc.kind];
  const anyTaken = doc.lines.some((l) => l.taken.gt(0));
  const followers = [
    ...doc.followers.docs.map((d) => ({ id: d.id, href: `/w/${workspaceId}/orders/${d.id}`, label: TRADE[d.kind as TradeKind]?.label ?? d.kind, number: d.number, date: d.date, amount: d.totalAmount, gone: d.status === "CANCELLED" })),
    ...doc.followers.invoices.map((t) => ({ id: t.id, href: `/w/${workspaceId}/transactions/${t.id}`, label: VOUCHER[t.voucherType ?? ""] ?? "Transaction", number: t.invoiceNumber ?? t.reference ?? `TXN-${t.number}`, date: t.date, amount: t.amount, gone: ["REVERSED", "REJECTED"].includes(t.status) })),
  ];

  return (
    <>
      <Link href={`/w/${workspaceId}/orders?kind=${doc.kind}`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> {info.plural}
      </Link>
      <PageHeader
        title={`${info.label} ${doc.number}`}
        description={`${doc.partyName} · ${formatDate(doc.date)} · made by ${doc.createdByName}, ${formatDateTime(doc.createdAt, ctx.workspace.timeZone)}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={TONE[doc.state.tone]}>{doc.state.text}</Badge>
            {canCreate && doc.status !== "CANCELLED" && isSendableOrder(doc.kind) && (
              <>
                <EmailDocument size="sm" action={emailOrderAction.bind(null, workspaceId, doc.id)} label={info.label} party={doc.party.name} email={doc.party.email} />
                <WhatsAppDocument size="sm" action={whatsappOrderAction.bind(null, workspaceId, doc.id)} label={info.label} party={doc.party.name} phone={doc.party.phone} />
              </>
            )}
            <Button asChild variant="outline" size="sm">
              <Link href={`/print/${workspaceId}/order/${doc.id}`} target="_blank" rel="noopener">
                <Printer /> Print
              </Link>
            </Button>
          </div>
        }
      />
      {doc.status !== "OPEN" && (
        <Alert variant={doc.status === "CANCELLED" ? "warning" : "info"} title={doc.status === "CANCELLED" ? "Cancelled" : "Closed"} className="mb-6">
          {doc.closedBy} {doc.status === "CANCELLED" ? "cancelled" : "closed"} it{doc.closedAt ? ` on ${formatDateTime(doc.closedAt, ctx.workspace.timeZone)}` : ""}
          {doc.closeReason ? `: ${doc.closeReason}` : ""}.{" "}
          {doc.status === "CANCELLED" ? (info.stock !== 0 ? "Its stock no longer counts." : "") : "Nothing more is expected against it."}
        </Alert>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Items</CardTitle>
              <CardDescription>
                {info.stock !== 0
                  ? `Stock ${info.stock < 0 ? "left" : "came into"} the godown on ${formatDate(doc.date)}.`
                  : "Quantities update as you make the next documents from this one."}
              </CardDescription>
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Item</TH>
                  <TH className="text-right">Quantity</TH>
                  <TH className="text-right">Amount</TH>
                  <TH className="text-right">{doneLabel}</TH>
                  <TH className="pr-6 text-right">{leftLabel}</TH>
                </TR>
              </THead>
              <TBody>
                {doc.lines.map((l) => (
                  <TR key={l.id}>
                    <TD className="pl-6">
                      <span className="font-medium">{l.description}</span>
                      <span className="block text-xs text-muted-foreground">
                        {[
                          l.stockItemId ? (
                            <Link key="i" href={`/w/${workspaceId}/inventory/items/${l.stockItemId}`} className="hover:underline">
                              Stock item
                            </Link>
                          ) : null,
                          l.godown?.name,
                          l.hsnCode ? `HSN ${l.hsnCode}` : null,
                          `@ ${money(l.rate)}${dec(l.discountPct).gt(0) ? ` less ${dec(l.discountPct).toString()}%` : ""}`,
                          dec(l.gstRate).gt(0) ? `GST ${dec(l.gstRate).toString()}%` : null,
                        ]
                          .filter(Boolean)
                          .map((part, i) => (
                            <span key={i}>
                              {i > 0 && " · "}
                              {part}
                            </span>
                          ))}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap text-right tabular">{qtyText(l.quantity, l.unit)}</TD>
                    <TD className="whitespace-nowrap text-right tabular">{money(dec(l.taxableValue).plus(l.taxAmount))}</TD>
                    <TD className="whitespace-nowrap text-right tabular text-muted-foreground">{l.taken.gt(0) ? qtyText(l.taken, l.unit) : "—"}</TD>
                    <TD className={`whitespace-nowrap pr-6 text-right tabular ${l.left.gt(0) && open ? "font-medium" : "text-muted-foreground"}`}>{l.left.gt(0) ? qtyText(l.left, l.unit) : "—"}</TD>
                  </TR>
                ))}
                <TR className="bg-muted/40 font-medium">
                  <TD className="pl-6">Total{doc.gstMode !== "none" ? ` (taxable ${money(doc.taxableAmount)} + GST ${money(doc.taxAmount)})` : ""}</TD>
                  <TD />
                  <TD className="whitespace-nowrap text-right tabular">{money(doc.totalAmount)}</TD>
                  <TD />
                  <TD className="pr-6" />
                </TR>
              </TBody>
            </Table>
          </Card>

          {(followers.length > 0 || doc.source) && (
            <Card className="min-w-0 overflow-hidden">
              <CardHeader>
                <CardTitle>Linked documents</CardTitle>
              </CardHeader>
              <Table>
                <TBody>
                  {doc.source && (
                    <TR>
                      <TD className="pl-6 text-muted-foreground">Made from</TD>
                      <TD>
                        <Link href={`/w/${workspaceId}/orders/${doc.source.id}`} className="font-medium hover:underline">
                          {TRADE[doc.source.kind as TradeKind]?.label} {doc.source.number}
                        </Link>
                      </TD>
                      <TD className="pr-6 text-right text-muted-foreground">{formatDate(doc.source.date)}</TD>
                    </TR>
                  )}
                  {followers.map((f) => (
                    <TR key={f.id} className={f.gone ? "opacity-60" : undefined}>
                      <TD className="pl-6 text-muted-foreground">{f.gone ? "Cancelled" : "Led to"}</TD>
                      <TD>
                        <Link href={f.href} className="font-medium hover:underline">
                          {f.label} {f.number}
                        </Link>
                      </TD>
                      <TD className="whitespace-nowrap pr-6 text-right text-muted-foreground tabular">
                        {formatDate(f.date)} · {money(f.amount)}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          {next.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Next step</CardTitle>
                <CardDescription>Starts from what is left. You can change quantities there.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-2">
                {next.map((t, i) => (
                  <Button key={t} asChild variant={i === 0 ? "default" : "outline"} className="justify-between">
                    <Link href={targetHref(t)}>
                      Make a {TARGET_LABEL[t]} <ArrowRight />
                    </Link>
                  </Button>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                {doc.dueDate && info.due && <Detail label={info.due} value={formatDate(doc.dueDate)} />}
                {doc.reference && <Detail label={info.reference} value={doc.reference} />}
                {doc.partyGstin && <Detail label="GSTIN" value={doc.partyGstin} mono />}
                {doc.placeOfSupply && <Detail label="Place of supply" value={`${states[doc.placeOfSupply] ?? doc.placeOfSupply} (${doc.placeOfSupply})`} />}
                <Detail label="GST" value={doc.gstMode === "local" ? "CGST + SGST" : doc.gstMode === "interstate" ? "IGST" : "Not shown"} />
                {doc.gstRegistration && <Detail label="Your GSTIN" value={doc.gstRegistration.gstin} mono />}
                {doc.partyAddress && <Detail label={info.sale ? "Address" : "Supplier address"} value={doc.partyAddress} />}
                {doc.shipToAddress && <Detail label="Deliver to" value={shipToText(shipToOf(doc))} />}
                {doc.notes && <Detail label="Notes" value={doc.notes} />}
                {doc.emailedAt && <Detail label="Emailed" value={`To ${doc.emailedTo}, ${formatDateTime(doc.emailedAt, ctx.workspace.timeZone)}`} />}
              </dl>
            </CardContent>
          </Card>

          {canCreate && doc.status === "OPEN" && doc.progress !== "all" && anyTaken && (
            <Card>
              <CardHeader>
                <CardTitle>Close it</CardTitle>
                <CardDescription>When the rest won&apos;t follow, e.g. the customer dropped it. You can open it again later.</CardDescription>
              </CardHeader>
              <CardContent>
                <ActionForm action={closeTradeAction.bind(null, workspaceId, doc.id, true)} className="grid gap-4">
                  <FormField label="Reason" htmlFor="close-reason" required>
                    <Input id="close-reason" name="reason" required minLength={3} maxLength={400} />
                  </FormField>
                  <SubmitButton variant="outline">Close</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          )}
          {canCreate && doc.status === "CLOSED" && (
            <Card>
              <CardContent className="pt-6">
                <ActionForm action={closeTradeAction.bind(null, workspaceId, doc.id, false)} className="grid gap-3">
                  <p className="text-sm text-muted-foreground">Expecting more after all?</p>
                  <SubmitButton variant="outline">Open it again</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          )}
          {canCancel && (
            <Card>
              <CardHeader>
                <CardTitle>Cancel</CardTitle>
                <CardDescription>
                  {anyTaken ? "Cancel or reverse what was made from it first." : info.stock !== 0 ? "Its stock stops counting. Recorded in the audit log." : "Recorded in the audit log."}
                </CardDescription>
              </CardHeader>
              {!anyTaken && (
                <CardContent>
                  <ActionForm action={cancelTradeAction.bind(null, workspaceId, doc.id)} className="grid gap-4">
                    <FormField label="Reason" htmlFor="cancel-reason" required>
                      <Input id="cancel-reason" name="reason" required minLength={3} maxLength={400} placeholder="e.g. Entered twice" />
                    </FormField>
                    <SubmitButton variant="outline">Cancel {info.label.toLowerCase()}</SubmitButton>
                  </ActionForm>
                </CardContent>
              )}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? "font-mono" : "whitespace-pre-line"}>{value}</dd>
    </>
  );
}
