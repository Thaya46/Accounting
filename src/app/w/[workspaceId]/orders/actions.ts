"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { cancelTradeDocument, saveTradeDocument, setTradeDocumentClosed } from "@/lib/accounting/trade-documents";
import { isTradeKind } from "@/lib/accounting/trade-kinds";
import { formError, readItems } from "../billing/form-errors";

export async function saveTradeAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = (name: string) => String(data.get(name) ?? "").trim();
  let id = "";
  const result = await actionResult(async () => {
    const kind = field("kind");
    if (!isTradeKind(kind)) throw badRequest("Choose what to make: a quotation, order or note.");
    try {
      const doc = await saveTradeDocument(ctx, {
        kind,
        party: field("party"),
        date: field("date"),
        due: field("due") || undefined,
        reference: field("reference"),
        notes: field("notes"),
        gst: (field("gst") as "local" | "interstate" | "none") || "none",
        registration: field("registration") || undefined,
        place: field("place"),
        partyGstin: field("partyGstin"),
        partyAddress: field("partyAddress"),
        shipToName: field("shipToName"),
        shipToGstin: field("shipToGstin"),
        shipToAddress: field("shipToAddress"),
        shipToState: field("shipToState"),
        items: readItems(data),
        requestId: field("requestId"),
      });
      id = doc.id;
    } catch (e) {
      throw formError(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${workspaceId}/orders/${id}`);
}

export async function closeTradeAction(workspaceId: string, id: string, close: boolean, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    await setTradeDocumentClosed(ctx, id, close, String(data.get("reason") ?? ""));
    return close ? "Closed." : "Opened again.";
  });
  if (result?.ok) revalidatePath(`/w/${workspaceId}/orders/${id}`);
  return result;
}

export async function cancelTradeAction(workspaceId: string, id: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, ["TRANSACTION_CREATE", "TRANSACTION_REVERSE"]);
  const result = await actionResult(async () => {
    await cancelTradeDocument(ctx, id, String(data.get("reason") ?? ""));
    return "Cancelled.";
  });
  if (result?.ok) revalidatePath(`/w/${workspaceId}/orders/${id}`);
  return result;
}
