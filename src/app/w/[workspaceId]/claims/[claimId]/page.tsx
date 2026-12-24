import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Undo2 } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime } from "@/lib/dates";
import { txnRef } from "@/lib/ids";
import { formatMoney } from "@/lib/money";
import { CLAIM_STATE, claimView, listClaims, mayReview, moneyAccounts, reviewHelp } from "@/lib/accounting/expense-claims";
import { ClaimReceipts } from "@/components/accounting/claim-receipts";
import { ReasonButton } from "@/components/ui/ask-first";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { refuseClaimAction } from "../actions";
import { PayForm, ReviewForm } from "./forms";

export const metadata = { title: "Expense claim" };

export default async function ClaimPage({ params }: { params: Promise<{ workspaceId: string; claimId: string }> }) {
  const { workspaceId: ws, claimId } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const c = await claimView(ctx, claimId);
  if (!c || c.state === "DRAFT") notFound();
  const help = await reviewHelp(ctx, c);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const reviewer = mayReview(ctx);
  const own = c.mine && !ctx.membership.isAdmin;
  const reviewing = c.state === "SUBMITTED" && reviewer && !own;
  const paying = c.state === "TO_PAY" && reviewer;
  const [accounts, others] = paying ? await Promise.all([moneyAccounts(ws), listClaims(ctx).then((l) => l.filter((x) => x.state === "TO_PAY" && x.employee.id === c.employee.id))]) : [[], []];
  const fell = c.state === "SUBMITTED" && c.voucher;
  const paymentFell = c.state === "TO_PAY" && c.payment;

  return (
    <>
      <Link href={`/w/${ws}/claims`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Expense claims
      </Link>
      <PageHeader
        title={c.title} description={`${c.employee.name} (${c.employee.code}), ${c.number}${c.sentAt ? `, sent ${formatDateTime(c.sentAt, ctx.workspace.timeZone)}` : ""}`}
        actions={<Badge variant={CLAIM_STATE[c.state].badge}>{CLAIM_STATE[c.state].label}</Badge>}
      />
      <div className="space-y-6">
        {fell && (
          <Alert variant="warning" title={`Its entry was ${c.voucher!.status === "REVERSED" ? "reversed" : "rejected"}`}>
            <Link href={`/w/${ws}/transactions/${c.voucher!.id}`} className="font-medium underline">{txnRef(c.voucher!.number)}</Link> no longer counts, so the claim needs a review again. Approve it to book it afresh, or send it back.
          </Alert>
        )}
        {paymentFell && (
          <Alert variant="warning" title={`Its payment was ${c.payment!.status === "REVERSED" ? "reversed" : "rejected"}`}>
            <Link href={`/w/${ws}/transactions/${c.payment!.id}`} className="font-medium underline">{txnRef(c.payment!.number)}</Link> no longer counts. The claim can be paid again.
          </Alert>
        )}
        {help.used.length > 0 && c.state !== "PAID" && (
          <Alert variant="warning" title="A bill here was used before">
            <ul className="space-y-0.5">
              {help.used.map((u) => (
                <li key={u.id}>
                  {u.name} is also on {u.claimId ? <Link href={`/w/${ws}/claims/${u.claimId}`} className="font-medium underline">{u.where}</Link> : u.where}.
                </li>
              ))}
            </ul>
          </Alert>
        )}
        {c.state === "SUBMITTED" && own && <Alert variant="info">This is your own claim, so someone else has to review it.</Alert>}
        {(c.voucher || c.payment) && !fell && (
          <Alert variant="info" title={`${money(c.approvedTotal!)} approved by ${c.decidedBy}`}>
            Booked as <Link href={`/w/${ws}/transactions/${c.voucher!.id}`} className="font-medium underline">{txnRef(c.voucher!.number)}</Link> on {formatDate(c.voucher!.date)}
            {c.state === "BOOKING" && ", waiting for approval"}
            {c.payment && !paymentFell && <>, paid with <Link href={`/w/${ws}/transactions/${c.payment.id}`} className="font-medium underline">{txnRef(c.payment.number)}</Link> on {formatDate(c.payment.date)}{c.state === "PAYING" && ", waiting for approval"}</>}.
            {c.note && ` Note: ${c.note}`}
          </Alert>
        )}
        {c.state === "REJECTED" && <Alert variant="danger" title={`Sent back by ${c.decidedBy}`}>{c.note}</Alert>}

        <Card>
          <CardHeader>
            <CardTitle>Bills</CardTitle>
          </CardHeader>
          <CardContent>
            <ClaimReceipts workspaceId={ws} claimId={c.id} receipts={c.receipts} />
          </CardContent>
        </Card>

        {reviewing ? (
          <Card>
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>{money(c.total)} claimed</CardTitle>
                <CardDescription className="mt-1">Approving books it as owed to {c.employee.name}. To claim the GST on a bill, enter that bill as a purchase instead and approve 0 for it here.</CardDescription>
              </div>
              <ReasonButton action={refuseClaimAction.bind(null, ws, c.id)} variant="outline" icon={<Undo2 />} label="Send it back" title="Send this claim back" description={`${c.employee.name} can change it and send it again.`} submit="Send it back" />
            </CardHeader>
            <CardContent>
              <ReviewForm key={c.lines.map((l) => l.id).join()} workspaceId={ws} claimId={c.id} lines={c.lines} ledgers={help.ledgers} date={help.date} today={help.today} closed={help.closed} currency={ctx.workspace.defaultCurrency} />
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>{money(c.total)} claimed</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y text-sm">
                {c.lines.map((l) => (
                  <li key={l.id} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                    <span className="min-w-0">
                      <span className="block font-medium">{l.description}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatDate(l.date)}
                        {(l.account ?? l.category) && `, ${l.account ?? l.category}`}
                      </span>
                    </span>
                    <span className="shrink-0 text-right font-semibold tabular">
                      {money(l.approved ?? l.amount)}
                      {l.approved !== null && l.approved !== l.amount && <span className="block text-xs font-normal text-muted-foreground line-through">{money(l.amount)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        {paying && (
          <Card>
            <CardHeader>
              <CardTitle>Pay {c.employee.name}</CardTitle>
              <CardDescription>Pay them from your bank or in cash, then record it here.</CardDescription>
            </CardHeader>
            <CardContent>
              <PayForm workspaceId={ws} claims={others.map(({ id, number, title, total }) => ({ id, number, title, total }))} current={c.id} accounts={accounts} today={help.today} earliest={c.voucher!.date} currency={ctx.workspace.defaultCurrency} />
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
