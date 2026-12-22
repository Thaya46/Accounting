"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { money2 } from "@/lib/money";
import { cancelPosBill, posSale, savePosSettings } from "@/lib/accounting/pos";

const LABELS: Record<string, string> = { prefix: "bill number prefix (up to 5 capital letters or digits)", receiptFooter: "receipt footer", quantity: "quantity", price: "price", discount: "discount", amount: "amount" };
function friendly(e: unknown): unknown {
  if (e instanceof ZodError) {
    const parts = e.issues.map(({ path, message }) => {
      const field = String(path.at(-1));
      const line = path.find((p) => typeof p === "number");
      return `${LABELS[field] ?? LABELS[message] ?? "details"}${typeof line === "number" && path[0] === "items" ? ` on line ${line + 1}` : ""}`;
    });
    return badRequest(`Please check the ${[...new Set(parts)].join(", ")}.`);
  }
  return e;
}

export async function savePosSettingsAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "SETTINGS_MANAGE");
  const field = (n: string) => String(data.get(n) ?? "").trim() || undefined;
  const result = await actionResult(async () => {
    try {
      await savePosSettings(ctx, {
        partyId: field("partyId") ?? "", incomeAccountId: field("incomeAccountId") ?? "", taxAccountId: field("taxAccountId"), registrationId: field("registrationId"),
        godownId: field("godownId"), priceLevelId: field("priceLevelId"), cashAccountId: field("cashAccountId"), cardAccountId: field("cardAccountId"), upiAccountId: field("upiAccountId"),
        roundOff: data.get("roundOff") === "on", prefix: field("prefix") ?? "POS", receiptFooter: field("receiptFooter"),
      });
      revalidatePath(`/w/${workspaceId}/pos`, "layout");
      return "Counter settings saved.";
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok) redirect(`/w/${workspaceId}/pos`);
  return result;
}

export type SaleInput = {
  requestId: string;
  party?: string;
  items: { item: string; qty: string; price: string; discount?: string }[];
  payments: { mode: "CASH" | "CARD" | "UPI"; amount: string }[];
  tendered?: string;
};
export type SaleResult = { ok: true; bill: { id: string; number: string; total: string; change: string | null } } | { ok: false; message: string };

export async function completeSale(workspaceId: string, input: SaleInput): Promise<SaleResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  let bill: { id: string; number: string; total: string; change: string | null } | null = null;
  const result = await actionResult(async () => {
    try {
      const b = await posSale(ctx, input);
      bill = { id: b.transactionId, number: b.number, total: money2(b.total), change: b.change === null ? null : money2(b.change) };
      return "Saved.";
    } catch (e) {
      throw friendly(e);
    }
  });
  if (!result?.ok || !bill) return { ok: false, message: result?.message ?? "Something went wrong and nothing was saved." };
  revalidatePath(`/w/${workspaceId}/pos`, "layout");
  return { ok: true, bill };
}

export async function cancelBillAction(workspaceId: string, transactionId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_REVERSE");
  const result = await actionResult(async () => {
    const r = await cancelPosBill(ctx, transactionId, String(data.get("reason") ?? ""));
    return `Bill ${r.number} cancelled: its payments and stock were put back.`;
  });
  if (result?.ok) revalidatePath(`/w/${workspaceId}/pos`, "layout");
  return result;
}
