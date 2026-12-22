"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { cancelStockJournal, saveGodown, saveOpeningBatches, saveOpeningStock, saveStockItem, saveStockJournal } from "@/lib/accounting/stock";
import { saveBom, saveManufacture } from "@/lib/accounting/manufacturing";

const LABELS: Record<string, string> = {
  name: "name", sku: "item code", unit: "unit", hsn: "HSN/SAC code", gstRate: "GST rate", salesRate: "selling price", purchaseRate: "purchase price",
  reorderLevel: "reorder level", valuation: "valuation method", newGroup: "new group name", address: "address", date: "date", narration: "narration",
  kind: "kind of journal", qty: "quantity", rate: "rate", item: "item", from: "godown", to: "godown", direction: "in or out",
  barcode: "barcode", quantity: "batch quantity", share: "cost share", description: "cost description", amount: "amount", godown: "godown",
  components: "components", notes: "notes", altUnit: "second unit", altFactor: "units in the second unit",
  batch: "batch number", expiry: "expiry date", mfg: "manufacturing date",
};

/** "lines.1.qty" → "quantity on line 2" */
function friendly(e: unknown): unknown {
  if (e instanceof ZodError) {
    const parts = e.issues.map(({ path }) => {
      const field = String(path.at(-1));
      const line = path.find((p) => typeof p === "number");
      return `${LABELS[field] ?? "details"}${typeof line === "number" ? ` on line ${line + 1}` : ""}`;
    });
    return badRequest(`Please check the ${[...new Set(parts)].join(", ")}.`);
  }
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}

const fieldOf = (data: FormData) => (name: string) => String(data.get(name) ?? "").trim();

export async function saveItemAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const field = fieldOf(data);
  const id = field("id") || undefined;
  let created = "";
  const result = await actionResult(async () => {
    try {
      const item = await saveStockItem(ctx, {
        id, name: field("name"), sku: field("sku"), barcode: field("barcode"), group: field("group"), newGroup: field("newGroup"), unit: field("unit"), altUnit: field("altUnit"), altFactor: field("altFactor"), hsn: field("hsn"),
        gstRate: field("gstRate") || "0", salesRate: field("salesRate"), purchaseRate: field("purchaseRate"), reorderLevel: field("reorderLevel"),
        valuation: field("valuation") === "FIFO" ? "FIFO" : "AVERAGE",
        ...(data.get("batchSettings") ? { batchWise: data.get("batchWise") === "on", expiryDates: data.get("expiryDates") === "on", serialNumbers: data.get("serialNumbers") === "on" } : {}), active: id ? data.get("active") === "on" : true,
      });
      if (!id) created = item.id;
      revalidatePath(`/w/${workspaceId}/inventory`, "layout");
      return `${item.name} saved.`;
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok && created) redirect(`/w/${workspaceId}/inventory/items/${created}?new=1`);
  return result;
}

export async function saveOpeningAction(workspaceId: string, itemId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const godowns = data.getAll("godownId").map(String);
  const qty = data.getAll("qty").map(String);
  const rate = data.getAll("rate").map(String);
  const serials = data.getAll("serials").map(String);
  return actionResult(async () => {
    try {
      const r = await saveOpeningStock(ctx, { itemId, date: String(data.get("date") ?? ""), rows: godowns.map((godownId, i) => ({ godownId, qty: qty[i]?.trim(), rate: rate[i]?.trim(), serials: serials[i] || undefined })) });
      revalidatePath(`/w/${workspaceId}/inventory`, "layout");
      return r.moved ? "Opening stock saved. Every item's opening stock now counts from this date." : "Opening stock saved, and Stock-in-Hand's opening balance updated to match.";
    } catch (e) {
      throw friendly(e);
    }
  });
}

export async function saveOpeningBatchesAction(workspaceId: string, itemId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const all = (name: string) => data.getAll(name).map((v) => String(v).trim());
  const [godowns, batch, mfg, expiry, qty] = [all("godownId"), all("batch"), all("mfg"), all("expiry"), all("qty")];
  return actionResult(async () => {
    try {
      const r = await saveOpeningBatches(ctx, {
        itemId,
        rows: godowns.map((godownId, i) => ({ godownId, batch: batch[i], mfg: mfg[i], expiry: expiry[i], qty: qty[i] || "0" })).filter((r) => r.batch || Number(r.qty) > 0),
      });
      revalidatePath(`/w/${workspaceId}/inventory`, "layout");
      return r.batches ? `Opening stock split into ${r.batches} batch${r.batches === 1 ? "" : "es"}.` : "Opening stock has no batches now.";
    } catch (e) {
      throw friendly(e);
    }
  });
}

export async function saveGodownAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const field = fieldOf(data);
  const id = field("id") || undefined;
  const result = await actionResult(async () => {
    try {
      const g = await saveGodown(ctx, { id, name: field("name"), address: field("address"), active: id ? data.get("active") === "on" : true });
      revalidatePath(`/w/${workspaceId}/inventory`, "layout");
      return `${g.name} saved.`;
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok && id) redirect(`/w/${workspaceId}/inventory/godowns`);
  return result;
}

export async function recordStockJournal(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = fieldOf(data);
  const all = (name: string) => data.getAll(name).map((v) => String(v).trim());
  const [items, qty, from, to, direction, rate, batch, expiry, serials] = ["item", "qty", "from", "to", "direction", "rate", "batch", "expiry", "serials"].map(all);
  let id = "";
  const result = await actionResult(async () => {
    try {
      const j = await saveStockJournal(ctx, {
        kind: field("kind") === "ADJUSTMENT" ? "ADJUSTMENT" : "TRANSFER", date: field("date"), narration: field("narration"), requestId: field("requestId"),
        lines: items.map((item, i) => ({ item, qty: qty[i] ?? "", from: from[i] || undefined, to: to[i] || undefined, direction: (direction[i] || undefined) as "in" | "out" | undefined, rate: rate[i] ?? "", batch: batch[i] || undefined, expiry: expiry[i] ?? "", serials: serials[i] || undefined })),
      });
      id = j.id;
      return "Saved.";
    } catch (e) {
      throw friendly(e);
    }
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${workspaceId}/inventory`, "layout");
  redirect(`/w/${workspaceId}/inventory/journal/${id}`);
}

export async function cancelJournalAction(workspaceId: string, journalId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_REVERSE");
  return actionResult(async () => {
    await cancelStockJournal(ctx, journalId, String(data.get("reason") ?? ""));
    revalidatePath(`/w/${workspaceId}/inventory`, "layout");
    return "Stock journal cancelled. Its stock no longer counts.";
  });
}

const rows = (data: FormData, prefix: string, fields: string[]) => {
  const cols = fields.map((f) => data.getAll(`${prefix}_${f}`).map((v) => String(v).trim()));
  return cols[0].map((_, i) => Object.fromEntries(fields.map((f, n) => [f, cols[n][i] ?? ""]))).filter((r) => Object.entries(r).some(([k, v]) => k !== "godown" && v));
};

export async function saveBomAction(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "ACCOUNTS_MANAGE");
  const field = fieldOf(data);
  const id = field("id") || undefined;
  const result = await actionResult(async () => {
    try {
      const bom = await saveBom(ctx, {
        id, item: field("item"), name: field("name"), quantity: field("quantity"), notes: field("notes"), active: id ? data.get("active") === "on" : true,
        components: rows(data, "c", ["item", "qty"]) as { item: string; qty: string }[],
        byproducts: rows(data, "b", ["item", "qty", "share"]) as { item: string; qty: string; share: string }[],
        costs: rows(data, "x", ["description", "amount"]) as { description: string; amount: string }[],
      });
      revalidatePath(`/w/${workspaceId}/inventory`, "layout");
      return `${bom.name} saved.`;
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok) redirect(`/w/${workspaceId}/inventory/bom`);
  return result;
}

export async function recordManufacture(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = fieldOf(data);
  let id = "";
  const result = await actionResult(async () => {
    try {
      const j = await saveManufacture(ctx, {
        date: field("date"), narration: field("narration"), bom: field("bom") || undefined, requestId: field("requestId"),
        item: field("item"), qty: field("qty"), godown: field("godown"), batch: field("batch") || undefined, expiry: field("expiry"),
        components: (rows(data, "c", ["item", "qty", "godown", "batch"]) as { item: string; qty: string; godown: string; batch: string }[]).map((r) => ({ ...r, batch: r.batch || undefined })),
        byproducts: (rows(data, "b", ["item", "qty", "godown", "share", "batch", "expiry"]) as { item: string; qty: string; godown: string; share: string; batch: string; expiry: string }[]).map((r) => ({ ...r, batch: r.batch || undefined })),
        costs: rows(data, "x", ["description", "amount"]) as { description: string; amount: string }[],
      });
      id = j.id;
      return "Saved.";
    } catch (e) {
      throw friendly(e);
    }
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${workspaceId}/inventory`, "layout");
  redirect(`/w/${workspaceId}/inventory/journal/${id}`);
}
