"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { saveOpeningBills } from "@/lib/accounting/opening-bills";

const LABEL: Record<string, string> = { ref: "bill number", date: "bill date", due: "due date", amount: "amount" };

export async function saveOpeningBillsAction(workspaceId: string, accountId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const all = (name: string) => data.getAll(name).map((v) => String(v).trim());
  const [refs, dates, dues, amounts] = [all("ref"), all("date"), all("due"), all("amount")];
  const rows = refs.map((ref, i) => ({ ref, date: dates[i] ?? "", due: dues[i] ?? "", amount: (amounts[i] ?? "").replace(/,/g, "") }));
  const result = await actionResult(async () => {
    try {
      const r = await saveOpeningBills(ctx, accountId, { openingDate: String(data.get("openingDate") ?? ""), setBalance: data.get("setBalance") === "1", bills: rows });
      return r.count ? `${r.count} opening ${r.count === 1 ? "bill" : "bills"} saved, ${formatMoney(r.total, ctx.workspace.defaultCurrency, { decimals: true })} in all.` : "Opening bills removed.";
    } catch (e) {
      if (e instanceof ZodError) {
        const [i] = e.issues;
        if (i.path[0] === "openingDate") throw badRequest("Enter the opening date.");
        throw badRequest(typeof i.path[1] === "number" ? `Check the ${LABEL[String(i.path[2])] ?? "details"} on line ${i.path[1] + 1}.` : "Check the bills.");
      }
      if (e instanceof Error && e.message.startsWith("Invalid date")) throw badRequest("Check the dates.");
      throw e;
    }
  });
  if (result?.ok) revalidatePath(`/w/${workspaceId}/accounts/${accountId}`, "layout");
  return result;
}
