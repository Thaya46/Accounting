import Link from "next/link";
import { Plus, Receipt } from "lucide-react";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { CLAIM_STATE, myClaims } from "@/lib/accounting/expense-claims";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { loadMe, NotLinked } from "../guard";

export const metadata = { title: "My expense claims" };

export default async function MyClaims({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId: ws } = await params;
  const { ctx, me } = await loadMe(ws);
  if (!me) return <><PageHeader title="My expense claims" /><NotLinked company={ctx.workspace.companyName} /></>;
  const claims = await myClaims(ctx, me);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const add = (
    <Button asChild>
      <Link href={`/w/${ws}/me/claims/new`}>
        <Plus /> New claim
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader title="My expense claims" description="What you spent for work and want paid back." actions={claims.length > 0 && add} />
      <Card>
        {claims.length === 0 ? (
          <EmptyState icon={Receipt} title="No claims yet" description="Add what you spent, take a photo of each bill, and send it to be paid back." action={add} />
        ) : (
          <ul className="divide-y">
            {claims.map((c) => (
              <li key={c.id}>
                <Link href={`/w/${ws}/me/claims/${c.id}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 py-4 transition-colors hover:bg-muted/50">
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.title}</span>
                      <Badge variant={CLAIM_STATE[c.state].badge}>{CLAIM_STATE[c.state].mine}</Badge>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {c.number}, {c.lines} {c.lines === 1 ? "expense" : "expenses"}
                      {c.paidOn ? `, paid on ${formatDate(c.paidOn)}` : c.sentAt ? `, sent ${formatDate(c.sentAt)}` : `, started ${formatDate(c.createdAt)}`}
                    </span>
                  </span>
                  <span className="text-lg font-semibold tabular">{money(c.total)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
