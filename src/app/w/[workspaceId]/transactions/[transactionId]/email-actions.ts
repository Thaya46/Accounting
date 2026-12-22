"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { emailDocument, whatsappDocument } from "@/lib/accounting/document-email";
import { ApiError } from "@/lib/errors";

export async function emailDocumentAction(ws: string, transactionId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    const r = await emailDocument(ctx, transactionId, { to: String(data.get("to") ?? ""), note: String(data.get("note") ?? "") }).catch((e) => {
      if (e instanceof ZodError) throw badRequest(e.issues.some((i) => i.path[0] === "to") ? "Please check the email address." : "Please keep the note under 1,000 characters.");
      throw e;
    });
    if (r.status === "SENT") return `${r.label} ${r.number} sent to ${r.to}.`;
    if (r.status === "DEV_LOGGED") return `Email isn't set up on this server, so the ${r.label.toLowerCase()} to ${r.to} was only logged.`;
    throw badRequest(`The email to ${r.to} couldn't be sent: ${r.error ?? "the email service refused it"}. Check the address and try again.`);
  });
  if (result?.ok) revalidatePath(`/w/${ws}/transactions/${transactionId}`);
  return result;
}

/** Makes the WhatsApp link for this document; the browser opens it, and the user sends the message from their WhatsApp. */
export async function whatsappDocumentAction(ws: string, transactionId: string, phone: string, note: string): Promise<{ ok: true; link: string; to: string } | { ok: false; message: string }> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  try {
    const r = await whatsappDocument(ctx, transactionId, { phone, note });
    revalidatePath(`/w/${ws}/transactions/${transactionId}`);
    return { ok: true, link: r.link, to: r.to };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, message: "Check the phone number, and keep the message under 500 characters." };
    if (e instanceof ApiError) return { ok: false, message: e.message };
    console.error("[whatsapp] Unhandled error", e);
    return { ok: false, message: "Something went wrong. Please try again." };
  }
}
