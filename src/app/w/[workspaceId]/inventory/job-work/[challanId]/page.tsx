import Link from "next/link";
import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { ArrowLeft, Printer } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { GOODS_LABEL, challanBalances, dueBack, type GoodsType } from "@/lib/accounting/job-work";
import { Alert, FormField, PageHeader } from "@/components/ui/feedback";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { qtyText } from "../../format";
import { cancelJobAction } from "../actions";
import { ReceiveForm } from "./receive-form";

export const metadata = { title: "Job work challan" };

export default async function Page({ params, searchParams }: { params: Promise<{ workspaceId: string; challanId: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { workspaceId, challanId } = await params;
  const { sent } = await searchParams;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const currency = ctx.workspace.defaultCurrency;
  const c = await prisma.stockJournal.findFirst({
    where: { id: challanId, workspaceId, kind: "JOB_OUT" },
    include: { party: true, lines: { where: { quantity: { lt: 0 } }, include: { item: true, godown: true }, orderBy: { lineNo: "asc" } } },
  });
  if (!c) notFound();
  const [balances, receipts, godowns, items] = await Promise.all([
    challanBalances(prisma, workspaceId, [c.id]),
    prisma.stockJournal.findMany({ where: { workspaceId, sourceId: c.id }, include: { lines: { include: { item: true, godown: true }, orderBy: { lineNo: "asc" } } }, orderBy: [{ date: "asc" }, { createdAt: "asc" }] }),
    prisma.godown.findMany({ where: { workspaceId, isActive: true, jobWorkerId: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } }),
    prisma.stockItem.findMany({ where: { workspaceId, isActive: true, batchWise: false, serialNumbers: false }, orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } }),
  ]);
  const rows = [...(balances.get(c.id)?.values() ?? [])];
  const posted = c.status === "POSTED";
  const goodsType = (c.goodsType === "CAPITAL" ? "CAPITAL" : "INPUTS") as GoodsType;
  const due = dueBack(isoDate(c.date), goodsType);
  const open = posted && rows.some((r) => r.left.gt(0));
  const overdue = open && due < today;
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const canCancel = ctx.permissions.has("TRANSACTION_REVERSE");
  const livePosted = receipts.filter((r) => r.status === "POSTED");
  const value = rows.reduce((s, r) => s.plus(r.value), dec(0));

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory/job-work`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Job work
      </Link>
      <PageHeader
        title={`Challan ${c.number}`}
        description={`${GOODS_LABEL[goodsType]} sent to ${c.party?.name ?? "the job worker"} on ${formatDate(isoDate(c.date))}${c.natureOfJob ? ` for ${c.natureOfJob.toLowerCase()}` : ""}.`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={`/print/${workspaceId}/job-challan/${c.id}`} target="_blank">
              <Printer /> Print challan
            </Link>
          </Button>
        }
      />
      {sent && posted && <Alert variant="success" className="mb-4">Challan saved. Print it in triplicate: two copies go with the goods, and one comes back with them.</Alert>}
      {!posted && <Alert variant="warning" className="mb-4" title="Cancelled">{`${c.cancelledBy ?? ""}: ${c.cancelReason ?? ""}`}</Alert>}
      {overdue && (
        <Alert variant="danger" className="mb-4" title={`Past the time limit (${formatDate(due)})`}>
          What is still with the job worker counts as supplied to them on {formatDate(isoDate(c.date))}. Raise a tax invoice to the job worker for it, and pay the GST with interest from that date.
        </Alert>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Goods</CardTitle>
              <CardDescription>
                {open ? `To be back by ${formatDate(due)}.` : posted ? "Everything is accounted for." : "This challan no longer counts."} Value on the challan {formatMoney(value, currency, { decimals: true })}.
              </CardDescription>
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Item</TH>
                  <TH className="text-right">Sent</TH>
                  <TH className="text-right">Back as sent</TH>
                  <TH className="text-right">Used up</TH>
                  <TH className="pr-6 text-right">Still out</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((r) => (
                  <TR key={r.itemId}>
                    <TD className="pl-6">
                      <span className="font-medium">{r.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {r.hsn ? `HSN ${r.hsn} · ` : ""}from {c.lines.find((l) => l.itemId === r.itemId)?.godown.name}
                      </span>
                    </TD>
                    <TD className="text-right tabular">{qtyText(r.sent, r.unit)}</TD>
                    <TD className="text-right tabular">{r.back.gt(0) ? qtyText(r.back, r.unit) : "—"}</TD>
                    <TD className="text-right tabular">
                      {r.used.gt(0) ? qtyText(r.used, r.unit) : "—"}
                      {r.waste.gt(0) && <span className="block text-xs text-muted-foreground">{qtyText(r.waste, r.unit)} waste</span>}
                    </TD>
                    <TD className="pr-6 text-right font-medium tabular">{qtyText(r.left, r.unit)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>

          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Received back</CardTitle>
              <CardDescription>{receipts.length ? "Each entry, oldest first." : "Nothing yet."}</CardDescription>
            </CardHeader>
            {receipts.length > 0 && (
              <CardContent className="space-y-4">
                {receipts.map((r) => (
                  <div key={r.id} className={`rounded-xl border border-border/70 p-4 ${r.status === "POSTED" ? "" : "opacity-60"}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-medium">
                          {r.number} · {formatDate(isoDate(r.date))}
                          {r.status !== "POSTED" && <Badge variant="muted" className="ml-2">Cancelled</Badge>}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {r.natureOfJob}
                          {r.workerChallan ? ` · their challan ${r.workerChallan}${r.workerChallanDate ? ` of ${formatDate(isoDate(r.workerChallanDate))}` : ""}` : ""}
                          {r.additionalCost ? ` · job charges ${formatMoney(r.additionalCost, currency, { decimals: true })}` : ""}
                        </p>
                      </div>
                    </div>
                    <ul className="mt-2 space-y-0.5 text-sm">
                      {r.lines.filter((l) => !(l.role === "RETURN" && dec(l.quantity).lt(0))).map((l) => (
                        <li key={l.id}>
                          {l.role === "CONSUME" ? "Used up: " : l.role === "PRODUCE" ? "Received: " : "Back as sent: "}
                          {l.item.name} {qtyText(dec(l.quantity).abs(), l.item.unit)}
                          {l.waste && dec(l.waste).gt(0) ? `, of which ${qtyText(l.waste, l.item.unit)} waste` : ""}
                          {dec(l.quantity).gt(0) ? ` into ${l.godown.name}` : ""}
                        </li>
                      ))}
                    </ul>
                    {r.status === "POSTED" && canCancel && (
                      <ActionForm action={cancelJobAction.bind(null, workspaceId, r.id)} className="mt-3 flex flex-wrap items-end gap-2">
                        <FormField label="Reason to cancel" htmlFor={`cr-${r.id}`} className="min-w-56 flex-1">
                          <Input id={`cr-${r.id}`} name="reason" required minLength={3} maxLength={400} placeholder="e.g. Entered twice" />
                        </FormField>
                        <SubmitButton variant="outline" size="sm">Cancel this entry</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                ))}
              </CardContent>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          {open && canCreate && (
            <Card>
              <CardHeader>
                <CardTitle>Receive back</CardTitle>
                <CardDescription>Goods returning from {c.party?.name}.</CardDescription>
              </CardHeader>
              <CardContent>
                <ReceiveForm
                  workspaceId={workspaceId}
                  challanId={c.id}
                  today={today < isoDate(c.date) ? isoDate(c.date) : today}
                  requestId={randomUUID()}
                  out={rows.filter((r) => r.left.gt(0)).map((r) => ({ itemId: r.itemId, name: r.name, unit: r.unit, left: r.left.toString() }))}
                  godowns={godowns}
                  items={items}
                  natureOfJob={c.natureOfJob ?? ""}
                />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Job worker</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p className="font-medium">{c.party?.name}</p>
              {c.party?.gstin ? <p className="font-mono text-xs">{c.party.gstin}</p> : <p className="text-muted-foreground">Unregistered</p>}
              {c.party?.address && <p className="whitespace-pre-line text-muted-foreground">{c.party.address}</p>}
            </CardContent>
          </Card>
          {posted && canCancel && livePosted.length === 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Cancel challan</CardTitle>
                <CardDescription>The goods count as never sent. Recorded in the audit log.</CardDescription>
              </CardHeader>
              <CardContent>
                <ActionForm action={cancelJobAction.bind(null, workspaceId, c.id)} className="grid gap-4">
                  <FormField label="Reason" htmlFor="cc-reason" required>
                    <Input id="cc-reason" name="reason" required minLength={3} maxLength={400} placeholder="e.g. Entered twice" />
                  </FormField>
                  <SubmitButton variant="outline">Cancel challan</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
