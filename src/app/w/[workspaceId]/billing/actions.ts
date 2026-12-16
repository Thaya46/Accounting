"use server";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { saveBill } from "@/lib/accounting/billing";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";

const FIELD_LABELS: Record<string, string> = {
  party: "customer or supplier",
  reference: "invoice or bill number",
  date: "voucher date",
  due: "due date",
  account: "account",
  taxAccount: "GST ledger",
  rate: "GST rate",
  gst: "GST treatment",
};
const ITEM_LABELS: Record<string, string> = { name: "description", qty: "quantity", price: "price" };

/** "items.1.price" → "price on line 2" */
function describe(path: (string | number)[]) {
  if (path[0] === "items" && typeof path[1] === "number") return `${ITEM_LABELS[String(path[2])] ?? "details"} on line ${path[1] + 1}`;
  return FIELD_LABELS[String(path[0])] ?? "form";
}

export async function recordBill(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = (name: string) => String(data.get(name) ?? "");
  const names = data.getAll("item");
  const quantities = data.getAll("qty");
  const prices = data.getAll("price");
  let id = "";
  const result = await actionResult(async () => {
    try {
      const saved = await saveBill(ctx, {
        party: field("party"),
        account: field("account"),
        reference: field("reference"),
        date: field("date"),
        due: field("due"),
        payment: field("mode") === "payment",
        items: names.map((name, i) => ({ name: String(name), qty: String(quantities[i]), price: String(prices[i]) })),
        taxAccount: field("taxAccount"),
        gst: (field("gst") as "local" | "interstate" | "none") || "none",
        rate: field("rate") || "0",
        requestId: field("requestId"),
      });
      id = saved.id;
    } catch (e) {
      if (e instanceof ZodError) throw badRequest(`Please check the ${[...new Set(e.issues.map((i) => describe(i.path)))].join(", ")}.`);
      if (e instanceof Error && e.message.startsWith("Invalid date")) throw badRequest("Please check the dates.");
      throw e;
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${workspaceId}/transactions/${id}`);
}
