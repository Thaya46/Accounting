import { prisma } from "@/lib/db";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { badRequest, forbidden } from "@/lib/errors";
import { isoDate, parseISODate } from "@/lib/dates";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { ServiceCtx } from "./transactions";
import { loadInvoiceDocument, type InvoiceDocument } from "./invoice-document";
import { eInvoiceJson, eInvoiceProblems, eWayBillFile, eWayBillJson, eWayBillProblems, goodsValue, type Transport } from "./e-document-json";
import { periodRange } from "./gst-register";

const optional = <T extends z.ZodTypeAny>(s: T) => z.union([z.literal(""), s]).optional();
const dateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/);

export const eDocumentInput = z.discriminatedUnion("part", [
  z.object({
    part: z.literal("irn"),
    irn: z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/, "The IRN is 64 letters and digits."),
    ackNo: z.string().trim().regex(/^\d{1,20}$/),
    ackDate: dateTime,
    signedQr: optional(z.string().trim().max(4000)),
  }),
  z.object({ part: z.literal("cancelIrn") }),
  z.object({
    part: z.literal("transport"),
    transMode: z.enum(["1", "2", "3", "4"]),
    distance: z.coerce.number().int().min(0).max(4000),
    vehicleNo: optional(z.string().trim().toUpperCase().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^[A-Z0-9]{4,15}$/))),
    vehicleType: z.enum(["R", "O"]).default("R"),
    transporterId: optional(z.string().trim().toUpperCase().regex(/^[0-9A-Z]{15}$/)),
    transporterName: optional(z.string().trim().max(100)),
    transDocNo: optional(z.string().trim().max(15)),
    transDocDate: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  }),
  z.object({
    part: z.literal("ewb"),
    ewbNo: z.string().trim().transform((v) => v.replace(/\s/g, "")).pipe(z.string().regex(/^\d{12}$/, "The e-way bill number is 12 digits.")),
    ewbDate: dateTime,
    ewbValidUntil: optional(dateTime),
  }),
]);

const AUDIT_ACTION = { irn: "IRN_RECORDED", cancelIrn: "IRN_CANCELLED", transport: "TRANSPORT_SAVED", ewb: "EWAY_BILL_RECORDED" } as const;

const when = (v: string) => (v.length === 10 ? parseISODate(v) : new Date(`${v}${v.length === 16 ? ":00" : ""}+05:30`));

/** Records what a portal gave back for a sales invoice, or the transport details for its e-way bill. */
export async function saveEDocument(ctx: ServiceCtx, transactionId: string, raw: z.input<typeof eDocumentInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Recording e-invoice and e-way bill details needs permission to create transactions.");
  const v = eDocumentInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const t = await prisma.transaction.findFirst({ where: { id: transactionId, workspaceId, voucherType: { in: ["SALES", "CREDIT_NOTE"] } } });
  if (!t) throw badRequest("That isn't one of your sales invoices or credit notes.");
  const data =
    v.part === "irn" ? { irn: v.irn, ackNo: v.ackNo, ackDate: when(v.ackDate), signedQr: v.signedQr || null, irnCancelled: false }
    : v.part === "cancelIrn" ? { irnCancelled: true }
    : v.part === "transport" ? {
        transMode: v.transMode, distance: v.distance, vehicleNo: v.vehicleNo || null, vehicleType: v.vehicleType, transporterId: v.transporterId || null,
        transporterName: v.transporterName || null, transDocNo: v.transDocNo || null, transDocDate: v.transDocDate ? parseISODate(v.transDocDate) : null,
      }
    : { ewbNo: v.ewbNo, ewbDate: when(v.ewbDate), ewbValidUntil: v.ewbValidUntil ? when(v.ewbValidUntil) : null };
  if (v.part === "transport" && v.transMode === "1" && !v.vehicleNo && !v.transporterId) throw badRequest("Enter the vehicle number or the transporter's ID.");
  if (v.part === "irn") {
    const clash = await prisma.gstEDocument.findFirst({ where: { workspaceId, irn: v.irn, NOT: { transactionId } }, include: { transaction: { select: { invoiceNumber: true } } } });
    if (clash) throw badRequest(`That IRN is already recorded on ${clash.transaction.invoiceNumber ?? "another invoice"}.`);
  }
  const before = await prisma.gstEDocument.findUnique({ where: { transactionId } });
  const who = { updatedById: ctx.actor.id, updatedByName: ctx.actor.name };
  const saved = await prisma.gstEDocument.upsert({ where: { transactionId }, create: { transactionId, workspaceId, ...data, ...who }, update: { ...data, ...who } });
  // The signed QR code is a long token: the audit notes that it changed, not the token itself.
  const brief = (e: typeof saved | null) => {
    if (!e) return null;
    const { signedQr, workspaceId: _w, transactionId: _t, updatedAt: _u, updatedById: _b, updatedByName: _n, ...rest } = e;
    const shown: Record<string, unknown> = { ...rest, signedQr: signedQr ? `Recorded (${signedQr.length} characters)` : null };
    for (const k of ["ackDate", "ewbDate", "ewbValidUntil"]) {
      const d = shown[k];
      if (d instanceof Date) shown[k] = `${d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} IST`;
    }
    if (shown.transDocDate instanceof Date) shown.transDocDate = isoDate(shown.transDocDate);
    if (shown.irnCancelled === false) delete shown.irnCancelled;
    return Object.fromEntries(Object.entries(shown).filter(([, v]) => v !== null && v !== undefined));
  };
  await audit(prisma, { workspaceId, actor: ctx.actor, entityType: "GST_E_DOCUMENT", entityId: transactionId, transactionId, action: AUDIT_ACTION[v.part], before: brief(before), after: brief(saved), ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  return saved;
}

export type EDocumentRow = NonNullable<Awaited<ReturnType<typeof prisma.gstEDocument.findUnique>>>;

export function transportOf(e: EDocumentRow | null): Transport | null {
  if (!e?.transMode) return null;
  return {
    transMode: e.transMode, distance: e.distance, vehicleNo: e.vehicleNo, vehicleType: e.vehicleType, transporterId: e.transporterId,
    transporterName: e.transporterName, transDocNo: e.transDocNo, transDocDate: e.transDocDate ? isoDate(e.transDocDate) : null,
  };
}

type Listed = { doc: InvoiceDocument; e: EDocumentRow | null };

/** The month's sales invoices and credit notes under one registration, loaded for printing or a portal file. */
async function monthDocuments(ctx: WorkspaceContext, registrationId: string, month: string, kinds: ("SALES" | "CREDIT_NOTE")[]): Promise<Listed[]> {
  const { start, end } = periodRange(month);
  const rows = await prisma.transaction.findMany({
    where: { workspaceId: ctx.workspace.id, voucherType: { in: kinds }, status: { in: ["POSTED", "REVERSED"] }, gstRegistrationId: registrationId, OR: [{ invoiceDate: { gte: start, lt: end } }, { invoiceDate: null, date: { gte: start, lt: end } }] },
    select: { id: true },
    orderBy: [{ invoiceDate: "asc" }, { number: "asc" }],
    take: 300,
  });
  const [docs, edocs] = await Promise.all([
    Promise.all(rows.map((r) => loadInvoiceDocument(ctx, r.id))),
    prisma.gstEDocument.findMany({ where: { transactionId: { in: rows.map((r) => r.id) } } }),
  ]);
  const byId = new Map(edocs.map((e) => [e.transactionId, e]));
  return docs.filter((d): d is InvoiceDocument => Boolean(d)).map((doc) => ({ doc, e: byId.get(doc.id) ?? null }));
}

/** B2B invoices and credit notes for the month, with their IRN or what stops them getting one. */
export async function eInvoiceList(ctx: WorkspaceContext, registrationId: string, month: string) {
  const all = await monthDocuments(ctx, registrationId, month, ["SALES", "CREDIT_NOTE"]);
  return all
    // B2B sales and exports (SEZ supplies are B2B: their buyer has a GSTIN).
    .filter(({ doc }) => doc.buyer.gstin || doc.exportSupply)
    .map(({ doc, e }) => {
      const irn = e?.irn && !e.irnCancelled ? e.irn : null;
      return { doc, irn, ackNo: e?.ackNo ?? null, cancelled: Boolean(e?.irnCancelled), problems: irn || doc.status === "REVERSED" ? [] : eInvoiceProblems(doc) };
    });
}

/** Sales invoices with goods for the month, with their e-way bill or what is still needed for one. */
export async function eWayBillList(ctx: WorkspaceContext, registrationId: string, month: string) {
  const all = await monthDocuments(ctx, registrationId, month, ["SALES"]);
  return all
    .map(({ doc, e }) => ({ doc, value: goodsValue(doc), e }))
    .filter(({ value }) => value.gt(0))
    .map(({ doc, value, e }) => ({
      doc, value: value.toFixed(2), needed: value.gt(50000), ewbNo: e?.ewbNo ?? null, ewbValidUntil: e?.ewbValidUntil ?? null,
      transport: transportOf(e), problems: e?.ewbNo || doc.status === "REVERSED" ? [] : eWayBillProblems(doc, transportOf(e)),
    }));
}

/** The upload file for the chosen invoices. Fails, naming the first problem, if any of them isn't ready. */
export async function portalFile(ctx: WorkspaceContext, kind: "einvoice" | "ewaybill", ids: string[]) {
  if (!ids.length) throw badRequest("Choose at least one invoice.");
  if (ids.length > 200) throw badRequest("Upload at most 200 invoices at a time.");
  const docs = await Promise.all(ids.map((id) => loadInvoiceDocument(ctx, id)));
  const edocs = await prisma.gstEDocument.findMany({ where: { workspaceId: ctx.workspace.id, transactionId: { in: ids } } });
  const byId = new Map(edocs.map((e) => [e.transactionId, e]));
  const ready = docs.map((doc, i) => {
    if (!doc) throw badRequest("One of the chosen invoices isn't available.");
    const transport = transportOf(byId.get(ids[i]) ?? null);
    const problems = kind === "einvoice" ? eInvoiceProblems(doc) : eWayBillProblems(doc, transport);
    if (problems.length) throw badRequest(`${doc.number}: ${problems[0]}`);
    return { doc, transport };
  });
  const gstin = ready[0].doc.supplier.gstin ?? "gst";
  if (kind === "einvoice") return { name: `e-invoice-${gstin}-${ready.length === 1 ? ready[0].doc.number.replace(/[^\w-]/g, "-") : `${ready.length}-invoices`}.json`, body: ready.map((r) => eInvoiceJson(r.doc)) };
  return { name: `e-way-bill-${gstin}-${ready.length === 1 ? ready[0].doc.number.replace(/[^\w-]/g, "-") : `${ready.length}-invoices`}.json`, body: eWayBillFile(ready.map((r) => eWayBillJson(r.doc, r.transport!))) };
}
