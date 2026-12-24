import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { formatDate, formatDateTime, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { CLAIM_STATE, claimCategories, claimView } from "@/lib/accounting/expense-claims";
import { ClaimReceipts } from "@/components/accounting/claim-receipts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, PageHeader } from "@/components/ui/feedback";
import { InlineAction } from "../../../payroll/inline-action";
import { takeBackClaimAction } from "../../actions";
import { loadMe, NotLinked } from "../../guard";
import { ClaimEditor } from "../editor";

export const metadata = { title: "Expense claim" };

export default async function MyClaim({ params }: { params: Promise<{ workspaceId: string; claimId: string }> }) {
  const { workspaceId: ws, claimId } = await params;
  const { ctx, me } = await loadMe(ws);
  if (!me) return <><PageHeader title="Expense claim" /><NotLinked company={ctx.workspace.companyName} /></>;
  const c = await claimView(ctx, claimId);
  if (!c?.mine) notFound();
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const editing = c.state === "DRAFT" || c.state === "REJECTED";
  const less = c.approvedTotal !== null && c.approvedTotal !== c.total;
  const settled = c.state === "TO_PAY" || c.state === "PAYING" || c.state === "PAID";
  return (
    <>
      <Link href={`/w/${ws}/me/claims`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> My expense claims
      </Link>
      <PageHeader title={c.title} description={`${c.number}${c.sentAt ? `, sent ${formatDateTime(c.sentAt, ctx.workspace.timeZone)}` : ""}`} actions={<Badge variant={CLAIM_STATE[c.state].badge}>{CLAIM_STATE[c.state].mine}</Badge>} />
      <div className="space-y-6">
        {c.state === "REJECTED" && (
          <Alert variant="danger" title={`${c.decidedBy ?? "The reviewer"} sent this back`}>
            {c.note} Change what is needed and send it again.
          </Alert>
        )}
        {settled && (
          <Alert variant={c.state === "PAID" ? "success" : "info"} title={c.state === "PAID" ? `${money(c.approvedTotal!)} paid on ${formatDate(c.payment!.date)}` : `${money(c.approvedTotal!)} approved, to be paid`}>
            {less ? `You claimed ${money(c.total)}. ` : ""}
            {c.note ?? (less ? "" : `Approved by ${c.decidedBy}.`)}
          </Alert>
        )}
        {editing ? (
          <ClaimEditor
            key={`${c.id}-${c.state}`}
            workspaceId={ws} categories={await claimCategories(ws)} today={todayInTimeZone(ctx.workspace.timeZone)} currency={ctx.workspace.defaultCurrency}
            claim={{ id: c.id, title: c.title, lines: c.lines.map((l) => ({ date: l.date, description: l.description, categoryId: l.categoryId ?? "", amount: l.amount })), receipts: c.receipts.map(({ id, name, contentType }) => ({ id, name, contentType })) }}
          />
        ) : (
          <>
            <Card>
              <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>{money(c.total)} claimed</CardTitle>
                  {c.state === "SUBMITTED" && <CardDescription className="mt-1">Need to change something? Take it back first.</CardDescription>}
                </div>
                {c.state === "SUBMITTED" && !c.voucher && <InlineAction variant="outline" action={takeBackClaimAction.bind(null, ws, c.id)}>Take it back</InlineAction>}
              </CardHeader>
              <CardContent>
                <ul className="divide-y text-sm">
                  {c.lines.map((l) => (
                    <li key={l.id} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                      <span className="min-w-0">
                        <span className="block font-medium">{l.description}</span>
                        <span className="block text-xs text-muted-foreground">
                          {formatDate(l.date)}
                          {l.category && `, ${l.category}`}
                        </span>
                      </span>
                      <span className="shrink-0 text-right font-semibold tabular">
                        {settled && l.approved !== null && l.approved !== l.amount ? (
                          <>
                            {money(l.approved)}
                            <span className="block text-xs font-normal text-muted-foreground line-through">{money(l.amount)}</span>
                          </>
                        ) : (
                          money(l.amount)
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Bills</CardTitle>
              </CardHeader>
              <CardContent>
                <ClaimReceipts workspaceId={ws} claimId={c.id} receipts={c.receipts} />
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
