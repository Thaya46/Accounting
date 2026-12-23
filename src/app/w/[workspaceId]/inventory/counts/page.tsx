import Link from "next/link";
import { ArrowLeft, ClipboardCheck } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { listCounts } from "@/lib/accounting/stock-count";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { StartCount } from "./count-form";

export const metadata = { title: "Stock counts" };

export default async function Counts({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const [counts, godowns, groups] = await Promise.all([
    listCounts(workspaceId),
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    prisma.stockGroup.findMany({ where: { workspaceId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const canCount = ctx.permissions.has("TRANSACTION_CREATE");
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Inventory
      </Link>
      <PageHeader title="Stock counts" description="Count what is really there, see where it differs from the books, and correct them in one go." />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          {counts.length ? (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Count</TH>
                  <TH>Counted</TH>
                  <TH className="pr-6">Status</TH>
                </TR>
              </THead>
              <TBody>
                {counts.map((c) => (
                  <TR key={c.id} className={c.status === "CANCELLED" ? "opacity-60" : undefined}>
                    <TD className="pl-6">
                      <Link href={`/w/${workspaceId}/inventory/counts/${c.id}`} className="font-medium hover:underline">
                        {c.number}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {c.godown} · {formatDate(c.date)} · {c.by}
                      </span>
                      {c.note && <span className="block text-xs text-muted-foreground">{c.note}</span>}
                    </TD>
                    <TD className="whitespace-nowrap tabular">
                      {c.counted} of {c.lines}
                    </TD>
                    <TD className="pr-6">
                      {c.status === "OPEN" ? <Badge variant="warning">Counting</Badge> : c.status === "CANCELLED" ? <Badge variant="muted">Cancelled</Badge> : <Badge variant="success">Booked</Badge>}
                      {c.status === "BOOKED" && (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {c.journal ? (
                            <Link href={`/w/${workspaceId}/inventory/journal/${c.journal.id}`} className="hover:underline">
                              {c.journal.number}
                            </Link>
                          ) : (
                            "No differences"
                          )}
                        </span>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState icon={ClipboardCheck} title="No counts yet" description="Start one for a godown. You get a sheet of what should be there, to fill in on a phone, with a scanner, or on paper." />
          )}
        </Card>
        {canCount && (
          <Card>
            <CardHeader>
              <CardTitle>New count</CardTitle>
              <CardDescription>Best done while nothing is moving in or out.</CardDescription>
            </CardHeader>
            <CardContent>
              <StartCount workspaceId={workspaceId} godowns={godowns} groups={groups} today={todayInTimeZone(ctx.workspace.timeZone)} />
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
