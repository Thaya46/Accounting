import Link from "next/link";
import { ArrowLeft, ArrowRightLeft, Factory, Plus } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata = { title: "Stock journal" };

export default async function Journals({ params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const journals = await prisma.stockJournal.findMany({
    // Job work has its own page.
    where: { workspaceId, kind: { notIn: ["JOB_OUT", "JOB_IN"] } },
    include: { lines: { include: { item: { select: { name: true } } }, orderBy: { lineNo: "asc" } } },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: 100,
  });
  return (
    <>
      <Link href={`/w/${workspaceId}/inventory`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Inventory
      </Link>
      <PageHeader
        title="Stock journal"
        description="Stock moved between godowns, stock found or written off after a count, and batches manufactured. These change stock, not the ledger."
        actions={
          ctx.permissions.has("TRANSACTION_CREATE") ? (
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" size="sm">
                <Link href={`/w/${workspaceId}/inventory/manufacture`}>
                  <Factory /> Manufacture
                </Link>
              </Button>
              <Button asChild size="sm">
                <Link href={`/w/${workspaceId}/inventory/journal/new`}>
                  <Plus /> New stock journal
                </Link>
              </Button>
            </div>
          ) : undefined
        }
      />
      <Card className="min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Journals</CardTitle>
          <CardDescription>The latest 100, newest first.</CardDescription>
        </CardHeader>
        {journals.length ? (
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Number</TH>
                <TH>Items</TH>
                <TH className="pr-6">Status</TH>
              </TR>
            </THead>
            <TBody>
              {journals.map((j) => {
                const names = [...new Set((j.kind === "MANUFACTURE" ? j.lines.filter((l) => l.role !== "CONSUME") : j.lines).map((l) => l.item.name))];
                return (
                  <TR key={j.id} className={j.status === "CANCELLED" ? "opacity-60" : undefined}>
                    <TD className="whitespace-nowrap pl-6">
                      <Link href={`/w/${workspaceId}/inventory/journal/${j.id}`} className="font-medium hover:underline">
                        {j.number}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {j.kind === "TRANSFER" ? "Transfer" : j.kind === "MANUFACTURE" ? "Manufacture" : "Adjustment"} · {formatDate(j.date)}
                      </span>
                    </TD>
                    <TD className="text-muted-foreground">
                      {names.slice(0, 3).join(", ")}
                      {names.length > 3 ? ` and ${names.length - 3} more` : ""}
                      {j.narration && <span className="block text-xs">{j.narration}</span>}
                    </TD>
                    <TD className="pr-6">{j.status === "CANCELLED" ? <Badge variant="muted">Cancelled</Badge> : <Badge variant="success">Posted</Badge>}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        ) : (
          <EmptyState icon={ArrowRightLeft} title="No stock journals yet" description="Use one to move stock between godowns or to correct it after a count." />
        )}
      </Card>
    </>
  );
}
