"use server";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { saveCostAssignment, type CostKind } from "@/lib/accounting/cost-splits";
import { requireWorkspace } from "@/lib/auth/guards";

/** Saves what a voucher belongs to: one project or cost centre, or its ledgers split over several. */
export async function saveCostAction(workspaceId: string, transactionId: string, input: { kind: CostKind; whole: string | null; splits: { accountId: string; dimensionId: string; amount: string }[] }): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, ["TRANSACTION_POST", "SETTINGS_MANAGE"]);
  const result = await actionResult(async () => {
    await saveCostAssignment(ctx, transactionId, input);
    return "Saved.";
  });
  if (result?.ok) {
    revalidatePath(`/w/${workspaceId}/transactions/${transactionId}`);
    revalidatePath(`/w/${workspaceId}/dimensions`);
  }
  return result;
}
