"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { importGstr2b, linkGstr2bRow } from "@/lib/accounting/gstr2b";
import { saveEDocument } from "@/lib/accounting/e-documents";

const LABELS: Record<string, string> = {
  irn: "IRN (64 characters)", ackNo: "acknowledgement number", ackDate: "acknowledgement date", signedQr: "signed QR code",
  transMode: "mode of transport", distance: "distance (0 to 4000 km)", vehicleNo: "vehicle number", vehicleType: "vehicle type",
  transporterId: "transporter ID (15 characters)", transporterName: "transporter name", transDocNo: "transport document number", transDocDate: "transport document date",
  ewbNo: "e-way bill number (12 digits)", ewbDate: "e-way bill date", ewbValidUntil: "valid until",
};
function readable(e: unknown): unknown {
  if (e instanceof ZodError) {
    const own = e.issues.find((i) => i.code === "invalid_string" && i.message && !i.message.startsWith("Invalid"));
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
