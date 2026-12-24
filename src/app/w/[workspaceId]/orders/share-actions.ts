"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { emailOrder, whatsappOrder } from "@/lib/accounting/order-email";
import { emailResult, whatsappResult, type WhatsAppOutcome } from "@/lib/accounting/share-result";

export async function emailOrderAction(ws: string, docId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await emailResult(() => emailOrder(ctx, docId, { to: String(data.get("to") ?? ""), note: String(data.get("note") ?? "") }));
  if (result?.ok) revalidatePath(`/w/${ws}/orders/${docId}`);
  return result;
}

export async function whatsappOrderAction(ws: string, docId: string, phone: string, note: string): Promise<WhatsAppOutcome> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await whatsappResult(() => whatsappOrder(ctx, docId, { phone, note }));
  if (result.ok) revalidatePath(`/w/${ws}/orders/${docId}`);
  return result;
}
