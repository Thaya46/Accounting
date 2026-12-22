import Link from "next/link";
import { randomUUID } from "node:crypto";
import { Ship } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { isMoneyAccount } from "@/lib/accounting/account-roles";
import { listBillsOfEntry } from "@/lib/accounting/imports";
import { MONTH_RE } from "@/lib/accounting/gst-setoff";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { GstTabs } from "../tabs";
import { cancelBillOfEntryAction } from "./actions";
import { BillOfEntryForm } from "./boe-form";

export const metadata = { title: "Imports" };

const inr = (v: string) => formatMoney(v, "INR", { decimals: true });

export default async function Imports({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ registration?: string; month?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const sp = await searchParams;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const month = MONTH_RE.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const regs = await prisma.gstRegistration.findMany({ where: { workspaceId: ws }, orderBy: { gstin: "asc" } });
  const selected = regs.find((r) => r.id === sp.registration) ?? regs.find((r) => r.scheme === "REGULAR") ?? regs[0] ?? null;
  const regular = selected?.scheme === "REGULAR" ? selected : null;
  const canCreate = ctx.permissions.has("TRANSACTION_CREATE");
  const canCancel = ctx.permissions.has("TRANSACTION_REVERSE");

  const [entries, accounts, purchases] = regular
    ? await Promise.all([
        listBillsOfEntry(ws, regular.id),
        canCreate ? prisma.account.findMany({ where: { workspaceId: ws, isActive: true }, select: { id: true, name: true, type: true, subtype: true, partyType: true, code: true }, orderBy: { name: "asc" } }) : [],
        canCreate
          ? prisma.transaction.findMany({
              where: { workspaceId: ws, voucherType: "PURCHASE", status: "POSTED", OR: [{ gstRegistrationId: regular.id }, { foreignCurrency: { not: null } }] },
              select: { id: true, invoiceNumber: true, reference: true, number: true, date: true, partyName: true, foreignCurrency: true, foreignAmount: true },
              orderBy: [{ date: "desc" }, { number: "desc" }], take: 80,
            })
          : [],
      ])
    : [[], [], []];
  const payFrom = accounts.filter((a) => isMoneyAccount(a)).map((a) => ({ id: a.id, name: a.name }));
  const brokers = accounts.filter((a) => a.type === "LIABILITY" && (a.partyType === "CREDITOR" || a.subtype === "PAYABLE")).map((a) => ({ id: a.id, name: a.name }));
  const inputLedgers = accounts.filter((a) => a.type === "ASSET" && a.subtype === "TAX").map((a) => ({ id: a.id, name: a.name }));
  const expenses = accounts.filter((a) => a.type === "EXPENSE").map((a) => ({ id: a.id, name: a.name }));
  const bills = purchases.map((p) => ({
    id: p.id, date: p.date.toISOString().slice(0, 10),
    name: `${p.invoiceNumber ?? p.reference ?? p.number} · ${p.partyName ?? ""} · ${formatDate(p.date)}${p.foreignCurrency ? ` · ${p.foreignCurrency} ${dec(p.foreignAmount ?? 0).toFixed(2)}` : ""}`,
  }));
  const live = entries.filter((e) => e.status === "POSTED");
  const totalIgst = live.reduce((s, e) => s.plus(e.igst).plus(e.cess), dec(0));

  return (
    <>
      <PageHeader
        title="Imports"
        description="Bills of entry for goods brought in from abroad or from an SEZ: customs duty goes into the cost of the goods, and the IGST paid at customs is input credit (GSTR-3B 4A(1)). For services from abroad, book the supplier's bill in a foreign currency with reverse charge: it is reported in 4A(2)."
        actions={
          regs.length > 1 && (
            <form className="flex items-center gap-2">
              <select name="registration" defaultValue={selected?.id} aria-label="Registration" className="h-9 rounded-lg border border-input bg-card px-2 font-mono text-sm">
                {regs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.gstin}
                  </option>
                ))}
              </select>
              <input type="hidden" name="month" value={month} />
              <button className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-medium hover:bg-muted">View</button>
            </form>
          )
        }
      />
      <GstTabs workspaceId={ws} current="IMPORTS" month={month} registration={selected?.id} />

      {!selected ? (
        <Card>
          <EmptyState icon={Ship} title="Add your GST registration first" description="Bills of entry are recorded under the GSTIN that imports the goods. Add yours on the GSTR-1 and 3B page." />
        </Card>
      ) : !regular ? (
        <Alert variant="info">{selected.gstin} is under the composition scheme: it can't claim the IGST paid on imports. Book the whole amount as part of the purchase cost.</Alert>
      ) : (
        <div className="grid gap-6">
          {canCreate && (
            <Card>
              <CardHeader>
                <CardTitle>Record a bill of entry</CardTitle>
                <CardDescription>
                  Booked as Dr customs duty (or the linked bill's purchase account) and Dr GST credit, Cr the bank or the customs broker. IGST is charged on the assessable value plus the duty and surcharge.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <BillOfEntryForm workspaceId={ws} registration={regular.id} today={today} requestId={randomUUID()} payFrom={payFrom} brokers={brokers} inputLedgers={inputLedgers} expenses={expenses} purchases={bills} />
              </CardContent>
            </Card>
          )}

          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Bills of entry under {regular.gstin}</CardTitle>
              <CardDescription>
                {live.length} recorded · IGST and cess {inr(totalIgst.toFixed(2))}. They are matched with the IMPG and IMPGSEZ rows of GSTR-2B on the matching page.
              </CardDescription>
            </CardHeader>
            {entries.length === 0 ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">None yet.</p>
              </CardContent>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <THead>
                    <TR>
                      <TH className="pl-6">Bill of entry</TH>
                      <TH>Supplier's bill</TH>
                      <TH className="text-right">Assessable value</TH>
                      <TH className="text-right">Customs duty</TH>
                      <TH className="text-right">IGST</TH>
                      <TH className="pr-6">Status</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {entries.map((e) => {
                      const open = e.status !== "REVERSED" && e.status !== "REJECTED";
                      return (
                        <TR key={e.id} className="align-top">
                          <TD className="pl-6">
                            <Link href={`/w/${ws}/transactions/${e.transactionId}`} className="font-mono text-primary hover:underline">
                              {e.number}
                            </Link>
                            <span className="block text-xs text-muted-foreground">
                              {formatDate(e.date)} · {e.port}
                              {e.fromSez ? ` · from SEZ ${e.supplierGstin}` : ""}
                            </span>
                          </TD>
                          <TD>{e.purchase ? <Link href={`/w/${ws}/transactions/${e.purchase.id}`} className="text-primary hover:underline">{e.purchase.number}</Link> : <span className="text-muted-foreground">—</span>}</TD>
                          <TD className="text-right tabular">{inr(e.assessable)}</TD>
                          <TD className="text-right tabular">{inr(e.duty)}</TD>
                          <TD className="text-right tabular">
                            {inr(e.igst)}
                            <span className="block text-xs text-muted-foreground">
                              {e.igstRate}%{dec(e.cess).gt(0) ? ` · cess ${inr(e.cess)}` : ""}
                            </span>
                          </TD>
                          <TD className="pr-6">
                            <Badge variant={e.status === "POSTED" ? "success" : open ? "warning" : "muted"}>{e.status === "POSTED" ? "Posted" : open ? "Waiting for approval" : "Cancelled"}</Badge>
                            {open && canCancel && (
                              <ActionForm action={cancelBillOfEntryAction.bind(null, ws, e.id)} className="mt-2 flex flex-wrap items-end gap-2">
                                <Input name="reason" placeholder="Reason" className="h-8 w-36" required maxLength={200} />
                                <SubmitButton variant="outline" size="sm">
                                  Cancel
                                </SubmitButton>
                              </ActionForm>
                            )}
                          </TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              </div>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
