import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { RUN_STATE, supplierPaymentView, type LineState } from "@/lib/accounting/supplier-payments";
import { PayingAccount } from "@/components/accounting/paying-account";
import { BulkEmail } from "@/components/accounting/bulk-email";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";
import { InlineAction } from "../../payroll/inline-action";
import { adviceAction, cancelAction, decideAction, fileSentAction, postAction, stopAction } from "../actions";
import { ConfirmButton, ReasonButton } from "@/components/ui/ask-first";
import { Decide, FileForm } from "./parts";

export const metadata = { title: "Supplier payment" };
export const maxDuration = 60;

const LINE: Record<LineState, { label: string; badge: "warning" | "info" | "success" | "muted" | "danger" }> = {
  PENDING: { label: "Waiting for approval", badge: "warning" }, APPROVED: { label: "Approved", badge: "info" }, READY: { label: "In the books", badge: "info" }, IN_FILE: { label: "In a bank file", badge: "info" },
  SENT: { label: "Sent", badge: "success" }, STOPPED: { label: "Cancelled", badge: "muted" }, REVERSED: { label: "Taken back", badge: "muted" },
};

export default async function SupplierPaymentPage({ params }: { params: Promise<{ workspaceId: string; paymentId: string }> }) {
  const { workspaceId: ws, paymentId } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const p = await supplierPaymentView(ctx, paymentId);
  if (!p) notFound();
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const can = (k: Parameters<typeof ctx.permissions.has>[0]) => ctx.permissions.has(k);
  const n = (s: LineState) => p.lines.filter((l) => l.state === s).length;
  const ready = p.lines.filter((l) => l.state === "READY" && !l.problem);
  const readyTotal = ready.reduce((s, l) => s + Number(l.amount), 0).toFixed(2);
  const waiting = n("PENDING"), approved = n("APPROVED");
  const open = waiting + approved + n("READY");
  const mayStop = (s: LineState) => (s === "PENDING" || s === "APPROVED" ? can("TRANSACTION_CREATE") || can("TRANSACTION_EDIT_DRAFT") : (s === "READY" || s === "SENT") && can("TRANSACTION_REVERSE"));
  const sent = p.lines.filter((l) => l.state === "SENT");

  return (
    <>
      <Link href={`/w/${ws}/supplier-payments`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Supplier payments
      </Link>
      <PageHeader
        title={`Supplier payment ${p.number}`}
        description={`${money(p.state === "STOPPED" ? p.asked : p.total)} from ${p.from.name}, dated ${formatDate(p.date)}. Made by ${p.by} on ${formatDateTime(p.createdAt, ctx.workspace.timeZone)}.`}
        actions={<Badge variant={RUN_STATE[p.state].badge}>{RUN_STATE[p.state].label}</Badge>}
      />

      <div className="space-y-6">
        {p.approval && (
          <Alert variant="warning" title={p.approval.firstBy ? "Waiting for the second approval" : p.approval.needed === 2 ? "Waiting for approval by two people" : "Waiting for approval"}>
            <p>
              {p.approval.firstBy ? `Approved by ${p.approval.firstBy}. Someone else must approve it too. ` : ""}
              The bank file can be made once {waiting === 1 ? "this payment is" : `these ${waiting} payments are`} approved.
            </p>
            {can("TRANSACTION_APPROVE") && (
              <div className="mt-3">
                <Decide
                  approve={decideAction.bind(null, ws, p.id, true)} reject={decideAction.bind(null, ws, p.id, false)}
                  approveBlocked={p.approval.approveBlocked} rejectBlocked={p.approval.rejectBlocked}
                  label={p.approval.first ? "Approve all (1 of 2)" : can("TRANSACTION_POST") ? "Approve and post all" : "Approve all"}
                />
              </div>
            )}
          </Alert>
        )}
        {approved > 0 && (
          <Alert variant="info" title={`${approved} approved ${approved === 1 ? "payment isn't" : "payments aren't"} in the books yet`}>
            {can("TRANSACTION_POST") ? <div className="mt-2"><InlineAction variant="default" action={postAction.bind(null, ws, p.id)}>Post {approved === 1 ? "it" : "them"}</InlineAction></div> : "Someone who can post transactions does that next."}
          </Alert>
        )}

        <Card>
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
            <div>
              <CardTitle>Suppliers</CardTitle>
              <CardDescription className="mt-1.5">{p.remarks ? `Remarks on their bank statements: ${p.remarks}` : "Their bill numbers go on their bank statements."}</CardDescription>
            </div>
            {open > 1 && (mayStop("PENDING") || mayStop("READY")) && (
              <ReasonButton action={cancelAction.bind(null, ws, p.id)} label={`Cancel all ${open}`} title={`Cancel ${open} payments`} description="They leave the books, or never enter them, and their bills are open again. Payments already in a bank file stay." submit="Cancel the payments" />
            )}
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {p.lines.map((l) => {
                const gone = l.state === "STOPPED" || l.state === "REVERSED";
                return (
                  <li key={l.id} className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-2 py-3 first:pt-0 last:pb-0", gone && "opacity-70")}>
                    <span className="min-w-0 max-w-xl">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{l.party.name}</span>
                        <Badge variant={LINE[l.state].badge}>{LINE[l.state].label}</Badge>
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {l.bills.map((b) => (l.bills.length > 1 ? `${b.ref} (${money(b.amount)})` : b.ref)).join(", ")}
                        {" · "}account ending {l.last4}
                        {l.bank && !gone && l.bank.last4 === l.last4 && `, ${l.bank.ifsc}`}
                        {" · "}
                        <Link href={`/w/${ws}/transactions/${l.txn.id}`} className="text-primary hover:underline">
                          entry {l.txn.number}
                        </Link>
                      </span>
                      {l.txn.reason && <span className="block text-xs text-muted-foreground">{l.txn.reason}</span>}
                      {l.problem && <span className="block text-xs font-medium text-expense">{l.problem}.</span>}
                      {l.notes.map((x) => (
                        <span key={x.text} className={cn("block text-xs", x.strong ? "font-medium text-warning" : "text-muted-foreground")}>
                          {x.text}
                        </span>
                      ))}
                    </span>
                    <span className="flex w-full items-center justify-between gap-1 sm:w-auto sm:flex-col sm:items-end">
                      <span className={cn("font-semibold tabular", gone && "line-through")}>{money(l.amount)}</span>
                      {mayStop(l.state) && (
                        <ReasonButton
                          action={stopAction.bind(null, ws, p.id, l.id)} label={l.state === "SENT" ? "Bank returned it" : "Cancel"}
                          title={l.state === "SENT" ? `The bank returned the payment to ${l.party.name}` : `Cancel the payment to ${l.party.name}`}
                          description={l.state === "SENT" ? "The payment is reversed in your books, and the bills are open again. Put the bank details right before paying again." : "The bills are open again."}
                          date={l.state === "SENT" ? { label: "Returned on", today } : undefined} hidden={l.state === "SENT" ? undefined : today}
                          submit={l.state === "SENT" ? "Record the return" : "Cancel the payment"}
                        />
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>

        {ready.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Make the bank file</CardTitle>
              <CardDescription>
                {ready.length} {ready.length === 1 ? "payment" : "payments"}, {money(readyTotal)} from {p.from.name}. Nothing is sent to the bank from here: you upload the file yourself.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <PayingAccount workspaceId={ws} account={{ id: p.from.id, name: p.from.name, details: p.paying }} canChange={can("ACCOUNTS_MANAGE") || can("PAYROLL_MANAGE")} />
              {p.paying && (can("TRANSACTION_POST") ? <FileForm workspaceId={ws} id={p.id} layouts={p.layouts} layout={p.paying.layout} date={p.date > today ? p.date : today} today={today} canManage={can("ACCOUNTS_MANAGE")} /> : <p className="text-sm text-muted-foreground">Someone who can post transactions makes the file.</p>)}
            </CardContent>
          </Card>
        )}

        {p.files.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Bank files</CardTitle>
              <CardDescription>Upload the file on your bank&apos;s website and approve it there, then mark it as sent here.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {p.files.map((f) => (
                  <li key={f.id} className={cn("space-y-3 py-4 first:pt-0 last:pb-0", f.status === "CANCELLED" && "opacity-70")}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 text-sm">
                        <span className="break-all font-medium">{f.name}</span>{" "}
                        <Badge variant={f.status === "SENT" ? "success" : f.status === "CREATED" ? "warning" : "muted"}>{f.status === "SENT" ? "Sent" : f.status === "CREATED" ? "Not marked as sent" : "Not sent"}</Badge>
                        <span className="block text-xs text-muted-foreground">
                          {f.payees} {f.payees === 1 ? "supplier" : "suppliers"}, {money(f.total)}, for {formatDate(f.date)}. {f.layout}. Made by {f.by}.
                        </span>
                      </div>
                      {f.status !== "CANCELLED" && !f.stale && can("TRANSACTION_POST") && (
                        <Button asChild variant="outline" size="sm">
                          <a href={`/api/w/${ws}/supplier-payments/file/${f.id}`} download>
                            <Download /> Download
                          </a>
                        </Button>
                      )}
                    </div>
                    {f.stale > 0 && <Alert variant="danger">{f.stale === 1 ? "A payment in this file was" : `${f.stale} payments in this file were`} cancelled in the books after the file was made. Don&apos;t send it: mark it as not sent and make a new one.</Alert>}
                    {f.status !== "CANCELLED" && can("TRANSACTION_POST") && (
                      <div className="flex flex-wrap items-center gap-2">
                        {f.status === "CREATED" && !f.stale && (
                          <InlineAction variant="default" action={fileSentAction.bind(null, ws, p.id, f.id, true)}>
                            It was sent
                          </InlineAction>
                        )}
                        <ConfirmButton
                          action={fileSentAction.bind(null, ws, p.id, f.id, false)} label={f.status === "SENT" ? "The bank refused the whole file" : "It wasn't sent"}
                          title={f.status === "SENT" ? "Did the bank refuse the whole file?" : "Was this file never sent?"}
                          description="Its payments can then go into a new file. Check on your bank's website first that none of them was paid, or the suppliers are paid twice."
                          submit={f.status === "SENT" ? "Yes, all of it was refused" : "Yes, it wasn't sent"}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        {sent.length > 0 && can("TRANSACTION_CREATE") && (
          <Card>
            <CardHeader>
              <CardTitle>Tell the suppliers</CardTitle>
              <CardDescription>Each one gets a payment advice by email, with the bills it covers.</CardDescription>
            </CardHeader>
            <CardContent>
              <BulkEmail
                one="payment advice" many="payment advices" send={adviceAction.bind(null, ws)}
                items={sent.map((l) => ({ id: l.id, name: `${l.party.name}, ${money(l.amount)}`, email: l.emailedTo ?? l.party.email ?? "", sent: l.emailedAt ? `Emailed to ${l.emailedTo} on ${formatDateTime(l.emailedAt, ctx.workspace.timeZone)}` : null }))}
              />
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
