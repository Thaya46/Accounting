import Link from "next/link";
import { Download, Inbox } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, formatDateTime, todayInTimeZone } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { registrations } from "@/lib/accounting/gst-register";
import { eWayBillList } from "@/lib/accounting/e-documents";
import { TRANS_MODES } from "@/lib/accounting/e-document-json";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { GstPeriod, GstTabs } from "../tabs";

export const metadata = { title: "E-way bills" };

export default async function EWayBills({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ month?: string; registration?: string }> }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const sp = await searchParams;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? "") ? sp.month! : todayInTimeZone(ctx.workspace.timeZone).slice(0, 7);
  const regs = await registrations(ws);
  const selected = regs.find((r) => r.id === sp.registration) ?? regs[0] ?? null;
  const list = selected ? await eWayBillList(ctx, selected.id, month) : [];
  const ready = list.filter((d) => !d.ewbNo && d.doc.status === "POSTED" && !d.problems.length);
  const needed = list.filter((d) => d.needed && !d.ewbNo && d.doc.status === "POSTED").length;
  const canExport = ctx.permissions.has("DATA_EXPORT");
  const money = (v: string) => formatMoney(v, "INR", { decimals: true });
  const fileHref = (ids: string[]) => `/api/w/${ws}/gst/portal?${new URLSearchParams([["kind", "ewaybill"], ...ids.map((id) => ["id", id])])}`;
  const monthLabel = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  return (
    <>
      <PageHeader
        title="E-way bills"
        description="Goods worth more than ₹50,000 need an e-way bill before they move. Enter the transport details on the invoice, download the file for the e-way bill portal, then record the e-way bill number."
        actions={<GstPeriod month={month} registrations={regs} selected={selected?.id ?? null} />}
      />
      <GstTabs workspaceId={ws} current="EWAYBILL" month={month} registration={selected?.id} />

      {!selected ? (
        <Card>
          <EmptyState icon={Inbox} title="Add your GST registration first" description="E-way bills are made per GSTIN. Add yours on the GSTR-1 and 3B page." />
        </Card>
      ) : (
        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Invoices with goods for {monthLabel}</CardTitle>
              <CardDescription>
                {list.length
                  ? `${list.filter((d) => d.ewbNo).length} with an e-way bill${needed ? `, ${needed} over ₹50,000 still without one` : ""}.`
                  : `No sales invoices with goods under ${selected.gstin} this month.`}
              </CardDescription>
            </div>
            {canExport && ready.length > 0 && (
              <Button asChild size="sm">
                <a href={fileHref(ready.map((d) => d.doc.id))}>
                  <Download /> File for {ready.length} {ready.length === 1 ? "invoice" : "invoices"}
                </a>
              </Button>
            )}
          </CardHeader>
          {list.length > 0 && (
            <Table>
              <THead>
                <TR>
                  <TH className="pl-6">Invoice</TH>
                  <TH>Customer</TH>
                  <TH className="text-right">Goods value</TH>
                  <TH>Transport</TH>
                  <TH className="pr-6">E-way bill</TH>
                </TR>
              </THead>
              <TBody>
                {list.map(({ doc, value, needed: over, ewbNo, ewbValidUntil, transport, problems }) => (
                  <TR key={doc.id} className="align-top">
                    <TD className="pl-6">
                      <Link href={`/w/${ws}/transactions/${doc.id}`} className="font-medium text-primary hover:underline">
                        {doc.number}
                      </Link>
                      <p className="text-xs text-muted-foreground">{formatDate(doc.date)}</p>
                    </TD>
                    <TD>
                      <p className="font-medium">{doc.buyer.name}</p>
                      <p className="font-mono text-xs text-muted-foreground">{doc.buyer.gstin ?? "Unregistered"}</p>
                    </TD>
                    <TD className="text-right tabular">
                      {money(value)}
                      {!over && <p className="text-xs text-muted-foreground">Under ₹50,000</p>}
                    </TD>
                    <TD className="text-xs">
                      {transport ? (
                        <>
                          <p>
                            {TRANS_MODES[transport.transMode ?? ""]}
                            {transport.distance ? ` · ${transport.distance} km` : ""}
                          </p>
                          <p className="text-muted-foreground">{transport.vehicleNo ?? transport.transporterName ?? transport.transDocNo ?? ""}</p>
                        </>
                      ) : (
                        <span className="text-muted-foreground">Not entered</span>
                      )}
                    </TD>
                    <TD className="pr-6">
                      {doc.status === "REVERSED" ? (
                        <Badge variant="secondary">Reversed</Badge>
                      ) : ewbNo ? (
                        <div className="space-y-0.5">
                          <Badge variant="success">{ewbNo.replace(/(\d{4})(?=\d)/g, "$1 ")}</Badge>
                          {ewbValidUntil && <p className="text-xs text-muted-foreground">Valid until {formatDateTime(ewbValidUntil)}</p>}
                        </div>
                      ) : problems.length ? (
                        <div className="space-y-1">
                          <Badge variant={over ? "warning" : "muted"}>{over ? "Needed" : "Optional"}</Badge>
                          <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                            {problems.map((p) => (
                              <li key={p}>{p}</li>
                            ))}
                          </ul>
                          <Link href={`/w/${ws}/transactions/${doc.id}#e-way-bill`} className="text-xs font-medium text-primary hover:underline">
                            Enter details
                          </Link>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="info">Ready</Badge>
                          {canExport && (
                            <a href={fileHref([doc.id])} className="text-xs font-medium text-primary hover:underline">
                              File
                            </a>
                          )}
                          <Link href={`/w/${ws}/transactions/${doc.id}#e-way-bill`} className="text-xs font-medium text-primary hover:underline">
                            Record number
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
            Upload the file on ewaybillgst.gov.in under e-Waybill → Generate Bulk. Check one invoice first: the portal&apos;s format can change. If you have e-invoicing, you can
            instead give the transport details with the IRN. A bill is valid for a day per 200 km (20 km for over-dimensional cargo).
          </CardContent>
        </Card>
      )}
    </>
  );
}
