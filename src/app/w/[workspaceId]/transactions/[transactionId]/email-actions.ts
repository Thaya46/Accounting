"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { emailDocument } from "@/lib/accounting/document-email";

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
