"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { cancelRevaluation, postRevaluation } from "@/lib/accounting/forex-revaluation";

/** Posts the revaluation previewed on the page: the date and a rate_XXX field per currency. */
export async function revalueAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_POST");
  const rates: Record<string, string> = {};
  for (const [k, v] of data.entries()) {
    const m = /^rate_([A-Z]{3})$/.exec(k);
    if (m && String(v).trim()) rates[m[1]] = String(v).trim();
  }
  const result = await actionResult(async () => {
    try {
      await postRevaluation(ctx, { date: String(data.get("date") ?? ""), rates });
      return "Revaluation posted.";
    } catch (e) {
      if (e instanceof ZodError) throw badRequest(e.issues[0]?.path.includes("date") ? "Please check the date." : "Enter each closing rate as a number, e.g. 83.2150.");
      throw e;
    }
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${workspaceId}`, "layout");
  redirect(`/w/${workspaceId}/forex?posted=1`);
}

export async function cancelRevaluationAction(workspaceId: string, id: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_REVERSE");
  return actionResult(async () => {
    await cancelRevaluation(ctx, id, String(data.get("reason") ?? ""));
    revalidatePath(`/w/${workspaceId}`, "layout");
    return "Cancelled. Its journals are reversed.";
  });
}
