import Link from "next/link";
import { Receipt } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { formatMoney, sumDec } from "@/lib/money";
import { CLAIM_STATE, listClaims, type ClaimRow, type ClaimState } from "@/lib/accounting/expense-claims";
import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";

export const metadata = { title: "Expense claims" };

const GROUPS: { title: string; note: string; states: ClaimState[] }[] = [
  { title: "To review", note: "Check each expense against its bill, then approve it or send it back.", states: ["SUBMITTED"] },
  { title: "Waiting for approval in the books", note: "Their entry or payment is over the approval limit.", states: ["BOOKING", "PAYING"] },
  { title: "To be paid", note: "Approved and in the books. Several claims of one person can be paid together.", states: ["TO_PAY"] },
  { title: "Finished", note: "Paid, or sent back to the employee.", states: ["PAID", "REJECTED"] },
];

export default async function Claims({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const claims = await listClaims(ctx);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const row = (c: ClaimRow) => (
    <li key={c.id}>
      <Link href={`/w/${ws}/claims/${c.id}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 py-3.5 transition-colors hover:bg-muted/50">
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{c.employee.name}</span>
            <span className="text-sm text-muted-foreground">{c.title}</span>
            {(c.state === "PAYING" || c.state === "BOOKING" || c.state === "REJECTED") && <Badge variant={CLAIM_STATE[c.state].badge}>{CLAIM_STATE[c.state].label}</Badge>}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {c.number}, {c.lines} {c.lines === 1 ? "expense" : "expenses"}, {c.receipts === 0 ? "no bills" : c.receipts === 1 ? "1 bill" : `${c.receipts} bills`}
            {c.paidOn ? `, paid on ${formatDate(c.paidOn)}` : c.sentAt ? `, sent ${formatDate(c.sentAt)}` : ""}
          </span>
        </span>
        <span className="font-semibold tabular">{money(c.total)}</span>
      </Link>
    </li>
  );
  return (
    <>
      <PageHeader title="Expense claims" description="What employees spent for the business and claim back." />
      {claims.length === 0 ? (
        <Card>
          <EmptyState
            icon={Receipt} title="No claims yet" description="Employees with a login send claims from their own page. Give them a login on Payroll, Employees."
            action={ctx.permissions.has("PAYROLL_MANAGE") && <Link href={`/w/${ws}/payroll/employees`} className="text-sm font-medium text-primary hover:underline">Go to Employees</Link>}
          />
        </Card>
      ) : (
        <div className="space-y-6">
          {GROUPS.map((g) => {
            const mine = claims.filter((c) => g.states.includes(c.state));
            if (!mine.length) return null;
            return (
              <Card key={g.title} className="overflow-hidden">
                <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle>
                      {g.title} <span className="font-normal text-muted-foreground">({mine.length})</span>
                    </CardTitle>
                    <CardDescription className="mt-1">{g.note}</CardDescription>
                  </div>
                  {g.title !== "Finished" && <span className="font-semibold tabular">{money(sumDec(mine.map((c) => c.total)).toFixed(2))}</span>}
                </CardHeader>
                <ul className="divide-y border-t">{mine.map(row)}</ul>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
