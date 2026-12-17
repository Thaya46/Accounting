import { Building2, Download, FileSpreadsheet } from "lucide-react";
import { states } from "@/lib/accounting/gst-india";
import { hsnRows, periodRange, registrations } from "@/lib/accounting/gst-register";
import { isService } from "@/lib/accounting/invoice-math";
import { dec } from "@/lib/money";
import { requireWorkspace } from "@/lib/auth/guards";
import { todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { addRegistration, classifyInvoice } from "./actions";

export const metadata = { title: "Indian GST exports" };

export default async function IndianGST({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "SETTINGS_MANAGE", "DATA_EXPORT"]);
  const requested = (await searchParams).month ?? "";
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : todayInTimeZone(ctx.workspace.timeZone).slice(0, 7);
  const { start, end } = periodRange(month);
  const monthLabel = start.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  const [regs, invoices, hsn] = await Promise.all([
    registrations(ws),
    prisma.$queryRaw<{ id: string; invoice: string; description: string; amount: string; currency: string; gstin: string | null; recipient: string | null }[]>`
      SELECT t.id,coalesce(t."invoiceNumber",t.number::text) AS invoice,t.description,t.amount::text AS amount,t.currency,r.gstin,i."recipientName" AS recipient FROM transactions t
      LEFT JOIN gst_b2b_invoices i ON i."transactionId"=t.id LEFT JOIN gst_registrations r ON r.id=i."registrationId"
      WHERE t."workspaceId"=${ws} AND t.status='POSTED' AND t."voucherType"='SALES'
      AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end} ORDER BY t.date,t.number`,
    hsnRows(ws, month),
  ]);
  const missingHsn = hsn.some((r) => !r.hsn);
  const manage = ctx.permissions.has("SETTINGS_MANAGE");
  const canExport = ctx.permissions.has("DATA_EXPORT");
  const waiting = invoices.filter((i) => !i.gstin).length;

  return (
    <>
      <PageHeader
        title="Indian GST exports"
        description="Prepare the B2B invoices and HSN summary of your monthly GSTR-1 return: review each sales invoice, then download the files for the GST Returns Offline Tool."
        actions={
          <form className="flex items-center gap-2">
            <Input type="month" name="month" defaultValue={month} required aria-label="Return month" className="w-44" />
            <Button variant="outline">View</Button>
          </form>
        }
      />

      <div className={cn("grid items-start gap-6", manage && "lg:grid-cols-3")}>
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Your GST registrations</CardTitle>
              <CardDescription>One for each GSTIN your business holds. Downloads are made per registration.</CardDescription>
            </CardHeader>
            {regs.length ? (
              <ul className="divide-y divide-border/60 border-t border-border/60">
                {regs.map((r) => {
                  const ready = invoices.filter((i) => i.gstin === r.gstin).length;
                  return (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                      <div className="min-w-0">
                        <p className="font-medium">{r.legalName}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          <span className="font-mono">{r.gstin}</span> · {states[r.gstin.slice(0, 2)]} · {r.constitution}
                        </p>
                      </div>
                      {canExport && ready > 0 ? (
                        <Button asChild size="sm" variant="outline">
                          <a href={`/api/w/${ws}/gst/b2b?month=${month}&registration=${r.id}`}>
                            <Download /> Download {ready} invoice{ready === 1 ? "" : "s"}
                          </a>
                        </Button>
                      ) : (
                        <Badge variant="muted">{ready ? `${ready} reviewed` : "Nothing reviewed yet"}</Badge>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon={Building2} title="No GST registration yet" description={manage ? "Add your business's GSTIN to start preparing returns." : "Ask an administrator to add your business's GSTIN."} />
            )}
          </Card>

          <Card className="overflow-hidden">
            <CardHeader className="sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <CardTitle>Sales invoices for {monthLabel}</CardTitle>
                <CardDescription>Only reviewed invoices go into the download.</CardDescription>
              </div>
              {invoices.length > 0 && <Badge variant={waiting ? "warning" : "success"} className="self-start">{waiting ? `${waiting} to review` : "All reviewed"}</Badge>}
            </CardHeader>
            {invoices.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Invoice</TH>
                    <TH>Details</TH>
                    <TH className="text-right">Amount</TH>
                    <TH className="pr-6">Status</TH>
                  </TR>
                </THead>
                <TBody>
                  {invoices.map((i) => (
                    <TR key={i.id}>
                      <TD className="whitespace-nowrap pl-6 font-medium">{i.invoice}</TD>
                      <TD className="text-muted-foreground">{i.recipient ?? i.description}</TD>
                      <TD className="whitespace-nowrap text-right tabular">{formatMoney(i.amount, i.currency)}</TD>
                      <TD className="pr-6">{i.gstin ? <Badge variant="success">Reviewed</Badge> : <Badge variant="warning">To review</Badge>}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <EmptyState icon={FileSpreadsheet} title={`No sales invoices in ${monthLabel}`} description="Invoices you post with GST in Invoices and bills appear here." />
            )}
          </Card>

          <Card className="overflow-hidden">
            <CardHeader className="sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <CardTitle>HSN summary for {monthLabel}</CardTitle>
                <CardDescription>GSTR-1 table 12: posted sales items grouped by HSN or SAC code, unit and GST rate.</CardDescription>
              </div>
              {canExport && hsn.length > 0 && !missingHsn && (
                <Button asChild size="sm" variant="outline" className="self-start">
                  <a href={`/api/w/${ws}/gst/hsn?month=${month}`}>
                    <Download /> Download HSN summary
                  </a>
                </Button>
              )}
            </CardHeader>
            {hsn.length ? (
              <>
                {missingHsn && (
                  <div className="px-6 pb-4">
                    <Alert variant="warning">Some items have no HSN or SAC code. Add the code on future invoices; the download needs every line to have one.</Alert>
                  </div>
                )}
                <Table>
                  <THead>
                    <TR>
                      <TH className="pl-6">HSN/SAC</TH>
                      <TH>Description</TH>
                      <TH className="text-right">Quantity</TH>
                      <TH className="text-right">Rate</TH>
                      <TH className="text-right">Taxable value</TH>
                      <TH className="pr-6 text-right">Tax</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {hsn.map((r) => (
                      <TR key={`${r.hsn}-${r.unit}-${r.rate}`}>
                        <TD className="pl-6 font-mono text-xs">{r.hsn || <Badge variant="warning">Missing</Badge>}</TD>
                        <TD className="text-muted-foreground">{r.description}</TD>
                        <TD className="whitespace-nowrap text-right tabular">{isService(r.hsn) ? "—" : `${Number(r.qty)} ${r.unit}`}</TD>
                        <TD className="text-right tabular">{Number(r.rate)}%</TD>
                        <TD className="whitespace-nowrap text-right tabular">{formatMoney(r.taxable, "INR")}</TD>
                        <TD className="whitespace-nowrap pr-6 text-right tabular">{formatMoney(dec(r.igst).plus(r.cgst).plus(r.sgst), "INR")}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </>
            ) : (
              <EmptyState icon={FileSpreadsheet} title="No items yet" description="Sales invoices with item lines, posted this month, are summarised here by HSN code." />
            )}
          </Card>

          <Alert title="What this covers">B2B invoices and the HSN summary. GST sales to registered customers are added to the B2B download automatically when you choose your GSTIN on the invoice. Prepare the other GSTR-1 sections (such as B2C, exports and credit notes) separately, and check the files in the offline tool before you file.</Alert>
        </div>

        {manage && (
          <div className="min-w-0 space-y-6">
            {regs.length > 0 && invoices.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Review an invoice</CardTitle>
                  <CardDescription>Add the customer&apos;s GST details.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ActionForm action={classifyInvoice.bind(null, ws, month)} className="grid gap-4">
                    <FormField label="Invoice" htmlFor="g-invoice" required>
                      <NativeSelect id="g-invoice" name="invoice" required>
                        {[...invoices].sort((a, b) => Number(Boolean(a.gstin)) - Number(Boolean(b.gstin))).map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.invoice} · {i.description}
                            {i.gstin ? " (reviewed)" : ""}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <FormField label="Your registration" htmlFor="g-registration" required>
                      <NativeSelect id="g-registration" name="registration" required>
                        {regs.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.legalName} · {r.gstin}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <FormField label="Customer GSTIN" htmlFor="g-recipient" required>
                      <Input id="g-recipient" name="recipient" maxLength={15} placeholder="15 characters" className="font-mono uppercase placeholder:font-sans placeholder:normal-case" required />
                    </FormField>
                    <FormField label="Customer legal name" htmlFor="g-name" required>
                      <Input id="g-name" name="name" maxLength={160} required />
                    </FormField>
                    <FormField label="Place of supply" htmlFor="g-place" required>
                      <NativeSelect id="g-place" name="place" required defaultValue="">
                        <option value="">Choose a state or territory…</option>
                        {Object.entries(states)
                          .sort(([a], [b]) => a.localeCompare(b))
                          .map(([code, state]) => (
                            <option key={code} value={code}>
                              {code} · {state}
                            </option>
                          ))}
                      </NativeSelect>
                    </FormField>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/70 bg-muted/30 p-3 text-xs text-muted-foreground">
                      <input type="checkbox" name="confirmed" required className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand-from)]" />
                      <span>I confirm this is a regular, single-rate domestic B2B sale with no reverse charge, cess, e-commerce operator, differential rate, SEZ or deemed export treatment.</span>
                    </label>
                    <SubmitButton>Mark as reviewed</SubmitButton>
                  </ActionForm>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle>Add a GST registration</CardTitle>
              </CardHeader>
              <CardContent>
                <ActionForm action={addRegistration.bind(null, ws)} className="grid gap-4">
                  <FormField label="GSTIN" htmlFor="g-gstin" required>
                    <Input id="g-gstin" name="gstin" maxLength={15} placeholder="15 characters" className="font-mono uppercase placeholder:font-sans placeholder:normal-case" required />
                  </FormField>
                  <FormField label="Registered legal name" htmlFor="g-legal" required>
                    <Input id="g-legal" name="legalName" maxLength={160} required />
                  </FormField>
                  <FormField label="Constitution of business" htmlFor="g-constitution" required hint="As on the registration certificate.">
                    <Input id="g-constitution" name="constitution" maxLength={120} placeholder="e.g. LLP, partnership, private limited" required />
                  </FormField>
                  <SubmitButton variant={regs.length ? "outline" : "default"}>Add registration</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
