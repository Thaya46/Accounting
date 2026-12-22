"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { savePriceLevel, savePriceList, setPartyPriceLevel } from "@/lib/accounting/price-lists";

const LABELS: Record<string, string> = { name: "name", from: "date", rate: "price", minQty: "starting quantity", discount: "discount" };

function friendly(e: unknown): unknown {
  if (e instanceof ZodError) {
    const parts = e.issues.map(({ path }) => {
      const field = String(path.at(-1));
      const line = path.find((p) => typeof p === "number");
      return `${LABELS[field] ?? "details"}${typeof line === "number" ? ` on row ${line + 1}` : ""}`;
    });
    return badRequest(`Please check the ${[...new Set(parts)].join(", ")}.`);
  }
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}

export async function saveLevelAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const id = String(data.get("id") ?? "") || undefined;
  let created = "";
  const result = await actionResult(async () => {
    try {
      const level = await savePriceLevel(ctx, { id, name: String(data.get("name") ?? ""), includesTax: data.get("includesTax") === "on", active: id ? data.get("active") === "on" : true });
      if (!id) created = level.id;
      revalidatePath(`/w/${workspaceId}/inventory/prices`);
      return `${level.name} saved.`;
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok && created) redirect(`/w/${workspaceId}/inventory/prices?level=${created}`);
  return result;
}

export async function saveListAction(workspaceId: string, levelId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const col = (n: string) => data.getAll(n).map((v) => String(v).trim());
  const [items, minQty, rate, discount] = ["p_item", "p_minQty", "p_rate", "p_discount"].map(col);
  const from = String(data.get("from") ?? "");
  const result = await actionResult(async () => {
    try {
      const rows = items.map((item, i) => ({ item, minQty: minQty[i] ?? "", rate: rate[i] ?? "", discount: discount[i] ?? "" })).filter((r) => r.rate);
      const r = await savePriceList(ctx, { levelId, from, rows });
      revalidatePath(`/w/${workspaceId}/inventory/prices`);
      return r.count ? `${r.count} price${r.count === 1 ? "" : "s"} saved for ${r.level.name}.` : `The ${r.level.name} list from this date is now empty.`;
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok) redirect(`/w/${workspaceId}/inventory/prices?level=${levelId}&from=${from}&saved=1`);
  return result;
}

export async function addPartyAction(workspaceId: string, levelId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  return actionResult(async () => {
    const a = await setPartyPriceLevel(ctx, String(data.get("party") ?? ""), levelId);
    revalidatePath(`/w/${workspaceId}/inventory/prices`);
    return `${a.name} now gets these prices.`;
  });
}

export async function removePartyAction(workspaceId: string, accountId: string, _previous: ActionResult): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  return actionResult(async () => {
    const a = await setPartyPriceLevel(ctx, accountId, null);
    revalidatePath(`/w/${workspaceId}/inventory/prices`);
    return `${a.name} is back on standard selling prices.`;
  });
}
