"use server";
import { redirect } from "next/navigation";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { saveNote } from "@/lib/accounting/notes";
import type { NoteReason } from "@/lib/accounting/invoice-math";
import { requireWorkspace } from "@/lib/auth/guards";
import { formError, readItems } from "../form-errors";

export async function recordNote(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = (name: string) => String(data.get(name) ?? "");
  let id = "";
  const result = await actionResult(async () => {
    try {
      const saved = await saveNote(ctx, {
        against: field("against"),
        reference: field("reference").trim(),
        date: field("date"),
        reason: field("reason") as NoteReason,
        account: field("account"),
        taxAccount: field("taxAccount"),
        narration: field("narration"),
        items: readItems(data).map((i) => ({ ...i, gstRate: i.gstRate ?? "0" })),
        requestId: field("requestId"),
      });
      id = saved.id;
    } catch (e) {
      throw formError(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${workspaceId}/transactions/${id}`);
}
