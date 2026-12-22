import { Download, FileCheck2, Truck } from "lucide-react";
import { prisma } from "@/lib/db";
import { formatDate, formatDateTime, isoDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { loadInvoiceDocument } from "@/lib/accounting/invoice-document";
import { eInvoiceProblems, eWayBillProblems, goodsValue, TRANS_MODES } from "@/lib/accounting/e-document-json";
import { transportOf } from "@/lib/accounting/e-documents";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { eDocumentAction, exportDetailsAction } from "../../gst/e-actions";
import { EDocProblems } from "@/components/gst/e-doc-problems";

/** Local date and time in India for a datetime-local field. */
const local = (d: Date | null | undefined) => (d ? new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 16) : "");

/** E-invoice (IRN) and e-way bill for a posted sales invoice or credit note under a GST registration. */
export async function EDocumentCard({ ctx, transactionId }: { ctx: WorkspaceContext; transactionId: string }) {
  const doc = await loadInvoiceDocument(ctx, transactionId);
  if (!doc || doc.kind === "DEBIT_NOTE" || !doc.supplier.gstin || (doc.mode === "none" && doc.supplyType !== "SEZWOP" && !doc.exportSupply) || (doc.status !== "POSTED" && doc.status !== "REVERSED")) return null;
  const e = await prisma.gstEDocument.findUnique({ where: { transactionId } });
  const b2b = Boolean(doc.buyer.gstin);
  const goods = doc.kind === "SALES" ? goodsValue(doc) : null;
  const showEwb = goods !== null && goods.gt(0);
  if (!b2b && !doc.exportSupply && !showEwb) return null;

  const ws = ctx.workspace.id;
  const action = eDocumentAction.bind(null, ws, transactionId);
  const live = doc.status === "POSTED";
  const canEdit = live && ctx.permissions.has("TRANSACTION_CREATE");
  const canExport = live && ctx.permissions.has("DATA_EXPORT");
  const canOpenSettings = ctx.permissions.has("SETTINGS_MANAGE");
  const irn = e?.irn && !e.irnCancelled ? e : null;
  const irnProblems = (b2b || doc.exportSupply) && !irn ? eInvoiceProblems(doc) : [];
  const transport = transportOf(e);
  const ewbProblems = showEwb && !e?.ewbNo ? eWayBillProblems(doc, transport) : [];
  // With no transport details yet, the form below is the next step, not a problem to list.
  const shownEwbProblems = ewbProblems.filter((p) => transport || p !== "Enter the transport details.");
  const file = (kind: string) => `/api/w/${ws}/gst/portal?kind=${kind}&id=${transactionId}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileCheck2 className="h-4 w-4 text-primary" /> E-invoice and e-way bill
        </CardTitle>
        <CardDescription>Make the file here, upload it on the government portal, then record what it gives back.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {doc.exportSupply && live && doc.kind === "SALES" && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Export details</h3>
            <ActionForm action={exportDetailsAction.bind(null, ctx.workspace.id, transactionId)} className="grid gap-3 sm:grid-cols-4">
              <FormField label="Shipping bill number" htmlFor="x-sb">
                <Input id="x-sb" name="shippingBill" maxLength={20} defaultValue={doc.exportSupply.shippingBill ?? ""} />
              </FormField>
              <FormField label="Shipping bill date" htmlFor="x-sbd">
                <Input id="x-sbd" name="shippingBillDate" type="date" defaultValue={doc.exportSupply.shippingDate ? isoDate(doc.exportSupply.shippingDate) : ""} />
              </FormField>
              <FormField label="Port code" htmlFor="x-port">
                <Input id="x-port" name="port" maxLength={6} className="font-mono uppercase" defaultValue={doc.exportSupply.port ?? ""} />
              </FormField>
              <FormField label="Country (2 letters)" htmlFor="x-cnt">
                <Input id="x-cnt" name="exportCountry" maxLength={2} className="font-mono uppercase" defaultValue={doc.exportSupply.country ?? ""} />
              </FormField>
              <div className="flex items-center gap-3 sm:col-span-4">
                <SubmitButton size="sm" variant="outline">Save export details</SubmitButton>
                <span className="text-xs text-muted-foreground">The shipping bill often comes after the invoice. GSTR-1 reports it, as an amended export if the month is already filed.</span>
              </div>
            </ActionForm>
          </section>
        )}
        {(b2b || doc.exportSupply) && (
          <section id="e-invoice" className="scroll-mt-24 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">E-invoice (IRN)</h3>
              {irn ? <Badge variant="success">IRN recorded</Badge> : e?.irnCancelled ? <Badge variant="secondary">IRN cancelled</Badge> : irnProblems.length ? <Badge variant="warning">To fix</Badge> : <Badge variant="info">Ready</Badge>}
            </div>
            {irn ? (
              <dl className="grid gap-1 text-sm">
                <dt className="text-xs text-muted-foreground">IRN</dt>
                <dd className="break-all font-mono text-xs">{irn.irn}</dd>
                {irn.ackNo && (
                  <>
                    <dt className="mt-1 text-xs text-muted-foreground">Acknowledgement</dt>
                    <dd>
                      {irn.ackNo}
                      {irn.ackDate && ` · ${formatDateTime(irn.ackDate, "Asia/Kolkata")}`}
                    </dd>
                  </>
                )}
                <dd className="mt-1 text-xs text-muted-foreground">{irn.signedQr ? "The signed QR code prints on the invoice." : "No signed QR code recorded: the printed invoice shows the IRN only."}</dd>
              </dl>
            ) : irnProblems.length ? (
              <EDocProblems workspaceId={ws} problems={irnProblems} canOpenSettings={canOpenSettings} />
            ) : (
              canExport && (
                <a href={file("einvoice")} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
                  <Download className="h-4 w-4" /> Download e-invoice file
                </a>
              )
            )}
            {canEdit && !irnProblems.length && (
              <details className="rounded-lg border px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium">{irn ? "Change or cancel the IRN" : "Record the IRN"}</summary>
                <ActionForm action={action} className="mt-3 grid gap-3">
                  <input type="hidden" name="part" value="irn" />
                  <FormField label="IRN" htmlFor="irn" required>
                    <Input id="irn" name="irn" required minLength={64} maxLength={64} defaultValue={irn?.irn ?? ""} className="font-mono text-xs" autoComplete="off" />
                  </FormField>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField label="Ack no." htmlFor="ackNo" required>
                      <Input id="ackNo" name="ackNo" required inputMode="numeric" maxLength={20} defaultValue={irn?.ackNo ?? ""} />
                    </FormField>
                    <FormField label="Ack date" htmlFor="ackDate" required>
                      <Input id="ackDate" name="ackDate" type="datetime-local" required defaultValue={local(irn?.ackDate)} />
                    </FormField>
                  </div>
                  <FormField label="Signed QR code" htmlFor="signedQr" hint="The long text from the IRP's response. It prints as the e-invoice QR code.">
                    <Textarea id="signedQr" name="signedQr" rows={3} maxLength={4000} defaultValue={irn?.signedQr ?? ""} className="font-mono text-xs" />
                  </FormField>
                  <SubmitButton size="sm">Save IRN</SubmitButton>
                </ActionForm>
                {irn && (
                  <ActionForm action={action} className="mt-3 border-t pt-3">
                    <input type="hidden" name="part" value="cancelIrn" />
                    <p className="mb-2 text-xs text-muted-foreground">Cancelled the IRN on the portal (allowed within 24 hours)? Mark it here, then reverse this invoice.</p>
                    <SubmitButton size="sm" variant="outline">
                      Mark IRN cancelled
                    </SubmitButton>
                  </ActionForm>
                )}
              </details>
            )}
          </section>
        )}

        {showEwb && (
          <section id="e-way-bill" className={b2b || doc.exportSupply ? "scroll-mt-24 space-y-3 border-t pt-5" : "scroll-mt-24 space-y-3"}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <Truck className="h-4 w-4 text-muted-foreground" /> E-way bill
              </h3>
              {e?.ewbNo ? (
                <Badge variant="success">{e.ewbNo.replace(/(\d{4})(?=\d)/g, "$1 ")}</Badge>
              ) : goods!.gt(50000) ? (
                <Badge variant="warning">Needed</Badge>
              ) : (
                <Badge variant="muted">Optional</Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Goods on this invoice: {formatMoney(goods!.toFixed(2), "INR", { decimals: true })}
              {goods!.gt(50000) ? ". Over ₹50,000, so the goods need an e-way bill before they move." : ". Under ₹50,000, so an e-way bill is usually not needed."}
            </p>
            {e?.ewbNo && (
              <p className="text-sm">
                Generated {e.ewbDate ? formatDateTime(e.ewbDate, "Asia/Kolkata") : ""}
                {e.ewbValidUntil ? `, valid until ${formatDateTime(e.ewbValidUntil, "Asia/Kolkata")}` : ""}.
              </p>
            )}
            {transport && (
              <p className="text-sm">
                {TRANS_MODES[transport.transMode ?? ""]}
                {transport.distance ? `, ${transport.distance} km` : ""}
                {transport.vehicleNo ? `, vehicle ${transport.vehicleNo}` : ""}
                {transport.transporterName ? `, ${transport.transporterName}` : ""}
                {transport.transDocNo ? `, doc ${transport.transDocNo}${transport.transDocDate ? ` of ${formatDate(transport.transDocDate)}` : ""}` : ""}
              </p>
            )}
            {shownEwbProblems.length > 0 && (
              <EDocProblems workspaceId={ws} problems={shownEwbProblems} canOpenSettings={canOpenSettings} />
            )}
            {!e?.ewbNo && !ewbProblems.length && canExport && (
              <a href={file("ewaybill")} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
                <Download className="h-4 w-4" /> Download e-way bill file
              </a>
            )}
            {canEdit && (
              <details className="rounded-lg border px-3 py-2" open={!transport && !e?.ewbNo && !shownEwbProblems.length ? true : undefined}>
                <summary className="cursor-pointer text-sm font-medium">{transport ? "Change transport details" : "Enter transport details"}</summary>
                <ActionForm action={action} className="mt-3 grid gap-3 sm:grid-cols-2">
                  <input type="hidden" name="part" value="transport" />
                  <FormField label="Mode" htmlFor="transMode" required>
                    <NativeSelect id="transMode" name="transMode" required defaultValue={transport?.transMode ?? "1"}>
                      {Object.entries(TRANS_MODES).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="Distance (km)" htmlFor="distance" required hint="0 lets the portal work it out from the PIN codes.">
                    <Input id="distance" name="distance" type="number" min={0} max={4000} required defaultValue={transport?.distance ?? ""} />
                  </FormField>
                  <FormField label="Vehicle no." htmlFor="vehicleNo" hint="For road: e.g. TN01AB1234">
                    <Input id="vehicleNo" name="vehicleNo" maxLength={15} defaultValue={transport?.vehicleNo ?? ""} className="uppercase" autoComplete="off" />
                  </FormField>
                  <FormField label="Vehicle type" htmlFor="vehicleType">
                    <NativeSelect id="vehicleType" name="vehicleType" defaultValue={transport?.vehicleType ?? "R"}>
                      <option value="R">Regular</option>
                      <option value="O">Over-dimensional cargo</option>
                    </NativeSelect>
                  </FormField>
                  <FormField label="Transporter ID" htmlFor="transporterId" hint="Their GSTIN or TRANSIN, if a transporter carries it.">
                    <Input id="transporterId" name="transporterId" maxLength={15} defaultValue={transport?.transporterId ?? ""} className="uppercase" autoComplete="off" />
                  </FormField>
                  <FormField label="Transporter name" htmlFor="transporterName">
                    <Input id="transporterName" name="transporterName" maxLength={100} defaultValue={transport?.transporterName ?? ""} />
                  </FormField>
                  <FormField label="Transport doc no." htmlFor="transDocNo" hint="LR, RR, airway bill or bill of lading.">
                    <Input id="transDocNo" name="transDocNo" maxLength={15} defaultValue={transport?.transDocNo ?? ""} />
                  </FormField>
                  <FormField label="Transport doc date" htmlFor="transDocDate">
                    <Input id="transDocDate" name="transDocDate" type="date" defaultValue={transport?.transDocDate ?? ""} />
                  </FormField>
                  <div className="sm:col-span-2">
                    <SubmitButton size="sm">Save transport details</SubmitButton>
                  </div>
                </ActionForm>
              </details>
            )}
            {canEdit && transport && (
              <details className="rounded-lg border px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium">{e?.ewbNo ? "Change the e-way bill number" : "Record the e-way bill number"}</summary>
                <ActionForm action={action} className="mt-3 grid gap-3 sm:grid-cols-2">
                  <input type="hidden" name="part" value="ewb" />
                  <FormField label="E-way bill no." htmlFor="ewbNo" required className="sm:col-span-2">
                    <Input id="ewbNo" name="ewbNo" required inputMode="numeric" maxLength={14} defaultValue={e?.ewbNo ?? ""} autoComplete="off" />
                  </FormField>
                  <FormField label="Generated on" htmlFor="ewbDate" required>
                    <Input id="ewbDate" name="ewbDate" type="datetime-local" required defaultValue={local(e?.ewbDate)} />
                  </FormField>
                  <FormField label="Valid until" htmlFor="ewbValidUntil">
                    <Input id="ewbValidUntil" name="ewbValidUntil" type="datetime-local" defaultValue={local(e?.ewbValidUntil)} />
                  </FormField>
                  <div className="sm:col-span-2">
                    <SubmitButton size="sm">Save e-way bill</SubmitButton>
                  </div>
                </ActionForm>
              </details>
            )}
          </section>
        )}
        {e && <p className="text-xs text-muted-foreground">Last updated by {e.updatedByName} on {formatDate(isoDate(e.updatedAt))}.</p>}
      </CardContent>
    </Card>
  );
}
