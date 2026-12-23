"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { importGstr2b, linkGstr2bRow } from "@/lib/accounting/gstr2b";
import { saveEDocument } from "@/lib/accounting/e-documents";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";

const LABELS: Record<string, string> = {
  irn: "IRN (64 characters)", ackNo: "acknowledgement number", ackDate: "acknowledgement date", signedQr: "signed QR code",
  transMode: "mode of transport", distance: "distance (0 to 4000 km)", vehicleNo: "vehicle number", vehicleType: "vehicle type",
  transporterId: "transporter ID (15 characters)", transporterName: "transporter name", transDocNo: "transport document number", transDocDate: "transport document date",
  ewbNo: "e-way bill number (12 digits)", ewbDate: "e-way bill date", ewbValidUntil: "valid until",
};
function readable(e: unknown): unknown {
  if (e instanceof ZodError) {
    const own = e.issues.find((i) => i.code === "invalid_format" && i.message && !i.message.startsWith("Invalid"));
    if (own) return badRequest(own.message);
    return badRequest(`Please check the ${[...new Set(e.issues.map((i) => LABELS[String(i.path[0])] ?? "form"))].join(", ")}.`);
  }
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}

export async function import2bAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["DATA_IMPORT", "SETTINGS_MANAGE", "TRANSACTION_CREATE"]);
  const registration = String(data.get("registration") ?? "");
  let period = "";
  const result = await actionResult(async () => {
    const file = data.get("file");
    if (!(file instanceof File) || !file.size) throw badRequest("Choose the GSTR-2B JSON file.");
    const saved = await importGstr2b(ctx, { registrationId: registration, fileName: file.name, text: await file.text() });
    period = saved.period;
    return "Imported.";
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${ws}/gst/2b`);
  // The file says which month it is for: show that month.
  redirect(`/w/${ws}/gst/2b?${new URLSearchParams({ month: period, registration, imported: "1" })}`);
}

export async function link2bAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["DATA_IMPORT", "SETTINGS_MANAGE", "TRANSACTION_CREATE"]);
  const result = await actionResult(async () => {
    const bill = String(data.get("bill") ?? "");
    await linkGstr2bRow(ctx, String(data.get("row") ?? ""), bill || null);
    return bill ? "Matched." : "Match cleared.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst/2b`);
  return result;
}

export async function eDocumentAction(ws: string, transactionId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const raw = Object.fromEntries([...data.entries()].filter(([, v]) => typeof v === "string")) as Record<string, string>;
  const result = await actionResult(async () => {
    try {
      await saveEDocument(ctx, transactionId, raw as never);
    } catch (e) {
      throw readable(e);
    }
    return { irn: "IRN recorded.", cancelIrn: "IRN marked as cancelled.", transport: "Transport details saved.", ewb: "E-way bill recorded." }[raw.part] ?? "Saved.";
  });
  if (result?.ok) {
    revalidatePath(`/w/${ws}/transactions/${transactionId}`);
    revalidatePath(`/w/${ws}/gst/einvoice`);
    revalidatePath(`/w/${ws}/gst/ewaybill`);
  }
  return result;
}

/** Shipping bill, port and destination country of a posted export invoice: they often come after the invoice. */
export async function exportDetailsAction(ws: string, transactionId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const get = (k: string) => String(data.get(k) ?? "").trim();
  const result = await actionResult(async () => {
    const t = await prisma.transaction.findFirst({
      where: { id: transactionId, workspaceId: ws, voucherType: "SALES", placeOfSupply: "96", status: "POSTED" },
      select: { id: true, number: true, invoiceDate: true, date: true, shippingBillNumber: true, shippingBillDate: true, portCode: true, exportCountry: true },
    });
    if (!t) throw badRequest("This is for posted export invoices.");
    const bill = get("shippingBill"), day = get("shippingBillDate"), port = get("port").toUpperCase(), country = get("exportCountry").toUpperCase();
    if (bill && !/^[A-Za-z0-9/-]{1,20}$/.test(bill)) throw badRequest("Check the shipping bill number (up to 20 letters, digits, slashes or hyphens).");
    if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest("Check the shipping bill date.");
    if (day && day < isoDate(t.invoiceDate ?? t.date)) throw badRequest("The shipping bill can't be dated before the invoice.");
    if (day && day > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The shipping bill date can't be in the future.");
    if (port && !/^[A-Z0-9]{6}$/.test(port)) throw badRequest("The port code is 6 letters or digits, like INMAA1.");
    if (country && !/^[A-Z]{2}$/.test(country)) throw badRequest("Enter the country as a 2-letter code, like US.");
    const after = { shippingBillNumber: bill || null, shippingBillDate: day ? parseISODate(day) : null, portCode: port || null, exportCountry: country || null };
    await prisma.$transaction(async (tx) => {
      await tx.transaction.update({ where: { id: t.id }, data: after });
      await audit(tx, {
        workspaceId: ws, actor: ctx.actor, entityType: "TRANSACTION", entityId: t.id, transactionId: t.id, action: "EXPORT_DETAILS_UPDATED",
        before: { shippingBill: t.shippingBillNumber, shippingBillDate: t.shippingBillDate ? isoDate(t.shippingBillDate) : null, port: t.portCode, country: t.exportCountry },
        after: { shippingBill: after.shippingBillNumber, shippingBillDate: day || null, port: after.portCode, country: after.exportCountry },
      });
    });
    return "Saved. If the invoice's GSTR-1 is already filed, the next GSTR-1 reports it as an amended export (EXPA).";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/transactions/${transactionId}`);
  return result;
}
