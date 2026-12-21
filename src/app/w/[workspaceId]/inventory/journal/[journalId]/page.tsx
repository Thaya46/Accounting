import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cancelJournalAction } from "../../actions";
import { qtyText } from "../../format";

export const metadata = { title: "Stock journal" };

export default async function Journal({ params }: { params: Promise<{ workspaceId: string; journalId: string }> }) {
  const { workspaceId, journalId } = await params;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const j = await prisma.stockJournal.findFirst({
    where: { id: journalId, workspaceId },
    include: { lines: { include: { item: true, godown: true }, orderBy: { lineNo: "asc" } } },
  });
  if (!j) notFound();
  const posted = j.status === "POSTED";
  const currency = ctx.workspace.defaultCurrency;
  const transfer = j.kind === "TRANSFER";
  // A transfer is stored as an out line and an in line; show them as one move.
  const moves = transfer
    ? j.lines.filter((l) => dec(l.quantity).lt(0)).map((out) => ({ out, into: j.lines.find((l) => l.lineNo === out.lineNo + 1)! }))
    : [];

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/journal`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Stock journal
      </Link>
      <PageHeader
        title={`Stock journal ${j.number}`}
        description={`${transfer ? "Moved between godowns" : "Stock found or written off"} on ${formatDate(j.date)} · entered by ${j.createdByName}, ${formatDateTime(j.createdAt, ctx.workspace.timeZone)}`}
        actions={posted ? <Badge variant="success">Posted</Badge> : <Badge variant="muted">Cancelled</Badge>}
      />
      {!posted && (
        <Alert variant="warning" title="Cancelled" className="mb-6">
          {j.cancelledBy} cancelled it{j.cancelledAt ? ` on ${formatDateTime(j.cancelledAt, ctx.workspace.timeZone)}` : ""}: {j.cancelReason}. Its stock no longer counts.
        </Alert>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          <CardHeader>
            <CardTitle>Lines</CardTitle>
            {j.narration && <CardDescription>{j.narration}</CardDescription>}
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Item</TH>
                <TH>{transfer ? "From → to" : "Godown"}</TH>
                <TH className="pr-6 text-right">Quantity</TH>
              </TR>
            </THead>
            <TBody>
              {transfer
                ? moves.map(({ out, into }) => (
                    <TR key={out.id}>
                      <TD className="pl-6">
                        <Link href={`/w/${workspaceId}/inventory/items/${out.itemId}`} className="font-medium hover:underline">
                          {out.item.name}
                        </Link>
                      </TD>
                      <TD>
                        {out.godown.name} → {into?.godown.name}
                      </TD>
                      <TD className="whitespace-nowrap pr-6 text-right tabular">{qtyText(dec(out.quantity).neg(), out.item.unit)}</TD>
                    </TR>
                  ))
                : j.lines.map((l) => (
                    <TR key={l.id}>
                      <TD className="pl-6">
                        <Link href={`/w/${workspaceId}/inventory/items/${l.itemId}`} className="font-medium hover:underline">
                          {l.item.name}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {dec(l.quantity).gt(0) ? `Found${l.value ? `, at ${formatMoney(l.value, currency, { decimals: true })}` : ", at current cost"}` : "Written off"}
                        </span>
                      </TD>
                      <TD>{l.godown.name}</TD>
                      <TD className={`whitespace-nowrap pr-6 text-right tabular ${dec(l.quantity).lt(0) ? "text-expense" : "text-income"}`}>
                        {dec(l.quantity).gt(0) ? "+" : "−"}
                        {qtyText(dec(l.quantity).abs(), l.item.unit)}
                      </TD>
                    </TR>
                  ))}
            </TBody>
          </Table>
        </Card>
        {posted && ctx.permissions.has("TRANSACTION_REVERSE") && (
          <Card>
            <CardHeader>
              <CardTitle>Cancel this journal</CardTitle>
              <CardDescription>Its stock stops counting from the start. Recorded in the audit log.</CardDescription>
            </CardHeader>
            <CardContent>
              <ActionForm action={cancelJournalAction.bind(null, workspaceId, j.id)} className="grid gap-4">
                <FormField label="Reason" htmlFor="c-reason" required>
                  <Input id="c-reason" name="reason" required minLength={3} maxLength={400} placeholder="e.g. Entered twice" />
                </FormField>
                <SubmitButton variant="outline">Cancel journal</SubmitButton>
              </ActionForm>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
