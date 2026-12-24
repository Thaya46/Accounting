"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { emailDocument, whatsappDocument } from "@/lib/accounting/document-email";
import { emailResult, whatsappResult, type WhatsAppOutcome } from "@/lib/accounting/share-result";

export async function emailDocumentAction(ws: string, transactionId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await emailResult(() => emailDocument(ctx, transactionId, { to: String(data.get("to") ?? ""), note: String(data.get("note") ?? "") }));
  if (result?.ok) revalidatePath(`/w/${ws}/transactions/${transactionId}`);
  return result;
}

/** Makes the WhatsApp link for this document; the browser opens it, and the user sends the message from their WhatsApp. */
export async function whatsappDocumentAction(ws: string, transactionId: string, phone: string, note: string): Promise<WhatsAppOutcome> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await whatsappResult(() => whatsappDocument(ctx, transactionId, { phone, note }));
  if (result.ok) revalidatePath(`/w/${ws}/transactions/${transactionId}`);
  return result;
}
