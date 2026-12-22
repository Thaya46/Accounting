"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { receiveFromJobWork, sendForJobWork } from "@/lib/accounting/job-work";
import { cancelStockJournal } from "@/lib/accounting/stock";

const LABELS: Record<string, string> = {
  party: "job worker", date: "date", goodsType: "kind of goods", natureOfJob: "nature of job work", item: "item", qty: "quantity", from: "godown",
  value: "value", into: "godown", workerChallan: "job worker's challan number", workerChallanDate: "job worker's challan date", charges: "job charges", waste: "waste",
};
const PARTS: Record<string, string> = { lines: "line", returned: "returned line", made: "received line", used: "used line" };

function friendly(e: unknown): unknown {
  if (e instanceof ZodError) {
    const parts = e.issues.map(({ path }) => {
      const field = String(path.at(-1));
      const at = path.findIndex((p) => typeof p === "number");
      return `${LABELS[field] ?? "details"}${at > 0 ? ` on ${PARTS[String(path[at - 1])] ?? "line"} ${Number(path[at]) + 1}` : ""}`;
    });
    return badRequest(`Please check the ${[...new Set(parts)].join(", ")}.`);
  }
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}

const all = (data: FormData, name: string) => data.getAll(name).map((v) => String(v).trim());

export async function sendAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = (n: string) => String(data.get(n) ?? "").trim();
  const [items, qty, from, value] = ["item", "qty", "from", "value"].map((n) => all(data, n));
  let id = "";
  const result = await actionResult(async () => {
    try {
      const j = await sendForJobWork(ctx, {
        party: field("party"), date: field("date"), goodsType: field("goodsType") === "CAPITAL" ? "CAPITAL" : "INPUTS", registration: field("registration") || undefined,
        natureOfJob: field("natureOfJob"), narration: field("narration"), requestId: field("requestId"),
        lines: items.map((item, i) => ({ item, qty: qty[i] ?? "", from: from[i] ?? "", value: value[i] ?? "" })),
      });
      id = j.id;
      return "Saved.";
    } catch (e) {
      throw friendly(e);
    }
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${workspaceId}/inventory`, "layout");
  redirect(`/w/${workspaceId}/inventory/job-work/${id}?sent=1`);
}

export async function receiveAction(workspaceId: string, challanId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = (n: string) => String(data.get(n) ?? "").trim();
  const pick = (prefix: string, names: string[]) => {
    const cols = names.map((n) => all(data, `${prefix}_${n}`));
    return cols[0].map((_, i) => Object.fromEntries(names.map((n, c) => [n, cols[c][i] ?? ""]))).filter((r) => r.item && r.qty);
  };
  return actionResult(async () => {
    try {
      await receiveFromJobWork(ctx, {
        source: challanId, date: field("date"), into: field("into"), workerChallan: field("workerChallan"), workerChallanDate: field("workerChallanDate"),
        natureOfJob: field("natureOfJob"), charges: field("charges"), narration: field("narration"), requestId: field("requestId"),
        returned: pick("r", ["item", "qty"]) as { item: string; qty: string }[],
        made: pick("m", ["item", "qty"]) as { item: string; qty: string }[],
        used: pick("u", ["item", "qty", "waste"]) as { item: string; qty: string; waste: string }[],
      });
      revalidatePath(`/w/${workspaceId}/inventory`, "layout");
      return "Goods received back. The stock is in your godown again.";
    } catch (e) {
      throw friendly(e);
    }
  });
}

export async function cancelJobAction(workspaceId: string, journalId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_REVERSE");
  return actionResult(async () => {
    await cancelStockJournal(ctx, journalId, String(data.get("reason") ?? ""));
    revalidatePath(`/w/${workspaceId}/inventory`, "layout");
    return "Cancelled. Its stock no longer counts.";
  });
}
