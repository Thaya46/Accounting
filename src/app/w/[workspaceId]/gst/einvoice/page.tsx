import Link from "next/link";
import { Download, Inbox } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { registrations } from "@/lib/accounting/gst-register";
import { eInvoiceList } from "@/lib/accounting/e-documents";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { GstPeriod, GstTabs } from "../tabs";
import { EDocProblems } from "@/components/gst/e-doc-problems";

export const metadata = { title: "E-invoices" };

export default async function EInvoices({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ month?: string; registration?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const sp = await searchParams;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? "") ? sp.month! : todayInTimeZone(ctx.workspace.timeZone).slice(0, 7);
  const regs = await registrations(ws);
  const selected = regs.find((r) => r.id === sp.registration) ?? regs[0] ?? null;
  const list = selected ? await eInvoiceList(ctx, selected.id, month) : [];
  const ready = list.filter((d) => !d.irn && d.doc.status === "POSTED" && !d.problems.length);
  const blocked = list.filter((d) => !d.irn && d.problems.length);
  const done = list.filter((d) => d.irn).length;
  const canExport = ctx.permissions.has("DATA_EXPORT");
  const money = (v: string) => formatMoney(v, "INR", { decimals: true });
  const fileHref = (ids: string[]) => `/api/w/${ws}/gst/portal?${new URLSearchParams([["kind", "einvoice"], ...ids.map((id) => ["id", id])])}`;
  const monthLabel = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  return (
    <>
      <PageHeader
        title="E-invoices"
        description="Make the e-invoice file for your B2B sales invoices and credit notes, upload it on the e-invoice portal (IRP), then record the IRN it gives back. The IRN and its QR code then print on the invoice."
        actions={<GstPeriod month={month} registrations={regs} selected={selected?.id ?? null} />}
      />
      <GstTabs workspaceId={ws} current="EINVOICE" month={month} registration={selected?.id} />

      {!selected ? (
        <Card>
          <EmptyState icon={Inbox} title="Add your GST registration first" description="E-invoices are made per GSTIN. Add yours on the GSTR-1 and 3B page." />
        </Card>
      ) : (
        <>
          <Alert variant="info" className="mb-6" title="Who needs e-invoices">
            Businesses whose turnover crossed ₹5 crore in any year since 2017-18 must get an IRN for every B2B invoice and credit note, within 30 days of its date. The IRP rejects
            invoices without an IRN after that. Sales to unregistered customers don&apos;t need one.
          </Alert>
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
              <div className="space-y-1.5">
                <CardTitle>B2B documents for {monthLabel}</CardTitle>
                <CardDescription>
                  {list.length
                    ? `${done} with an IRN, ${ready.length} ready for the file${blocked.length ? `, ${blocked.length} to fix first` : ""}.`
                    : `No sales invoices or credit notes to registered customers or exports under ${selected.gstin} this month.`}
                </CardDescription>
              </div>
              {canExport && ready.length > 0 && (
                <Button asChild size="sm">
                  <a href={fileHref(ready.map((d) => d.doc.id))}>
                    <Download /> File for {ready.length} {ready.length === 1 ? "document" : "documents"}
                  </a>
                </Button>
              )}
            </CardHeader>
            {list.length > 0 && (
              <Table>
                <THead>
                  <TR>
                    <TH className="pl-6">Document</TH>
                    <TH>Customer</TH>
                    <TH className="text-right">Value</TH>
                    <TH className="pr-6">IRN</TH>
                  </TR>
                </THead>
                <TBody>
                  {list.map(({ doc, irn, ackNo, cancelled, problems }) => (
                    <TR key={doc.id} className="align-top">
                      <TD className="pl-6">
                        <Link href={`/w/${ws}/transactions/${doc.id}`} className="font-medium text-primary hover:underline">
                          {doc.number}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {doc.kind === "CREDIT_NOTE" ? "Credit note" : "Invoice"} · {formatDate(doc.date)}
                        </p>
                      </TD>
                      <TD>
                        <p className="font-medium">{doc.buyer.name}</p>
                        <p className="font-mono text-xs text-muted-foreground">{doc.buyer.gstin ?? (doc.exportSupply ? `Export${doc.exportSupply.country ? ` · ${doc.exportSupply.country}` : ""}` : "")}</p>
                      </TD>
                      <TD className="text-right tabular">{money(doc.totals.total)}</TD>
                      <TD className="pr-6">
                        {doc.status === "REVERSED" ? (
                          <Badge variant="secondary">Reversed</Badge>
                        ) : irn ? (
                          <div className="space-y-0.5">
                            <Badge variant="success">IRN recorded</Badge>
                            <p className="max-w-56 truncate font-mono text-xs text-muted-foreground" title={irn}>
                              {irn}
                            </p>
                            {ackNo && <p className="text-xs text-muted-foreground">Ack {ackNo}</p>}
                          </div>
                        ) : problems.length ? (
                          <div className="space-y-1">
                            <Badge variant="warning">To fix</Badge>
                            <EDocProblems workspaceId={ws} problems={problems} canOpenSettings={ctx.permissions.has("SETTINGS_MANAGE")} />
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="info">{cancelled ? "IRN cancelled" : "Ready"}</Badge>
                            {canExport && (
                              <a href={fileHref([doc.id])} className="text-xs font-medium text-primary hover:underline">
                                File
                              </a>
                            )}
                            <Link href={`/w/${ws}/transactions/${doc.id}#e-invoice`} className="text-xs font-medium text-primary hover:underline">
                              Record IRN
                            </Link>
                          </div>
                        )}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
            <CardContent className="border-t border-border/60 pt-4 text-xs text-muted-foreground">
              Upload the file on einvoice1.gst.gov.in (or your GSP&apos;s portal) under e-Invoice → Bulk upload. Check one invoice first: the portal&apos;s format can change. Copy the IRN,
              acknowledgement number and date, and the signed QR code text into each invoice.
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}
