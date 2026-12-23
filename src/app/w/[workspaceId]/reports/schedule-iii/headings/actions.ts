"use server";
import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/guards";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { saveHeadings } from "@/lib/accounting/schedule-iii-report";

/** Saves the headings that were changed. The form sends only those, so a long list of ledgers stays small. */
export async function saveHeadingsAction(ws: string, heads: Record<string, string>, shareCount: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["ACCOUNTS_MANAGE", "SETTINGS_MANAGE"]);
  const result = await actionResult(async () => {
    await saveHeadings(ctx, { heads, shareCount });
    return "Headings saved.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/reports/schedule-iii`, "layout");
  return result;
}
