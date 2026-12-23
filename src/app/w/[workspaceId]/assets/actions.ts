"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { addAssets, disposeAsset, removeAsset, setDepreciationBasis, undoDisposal, updateAsset, type AssetInput } from "@/lib/accounting/fixed-assets";

const LABELS: Record<string, string> = {
  name: "name", code: "code (letters, digits, / . _ -)", classKey: "kind of asset", accountId: "ledger", cost: "cost", purchaseDate: "purchase date", putToUse: "date put to use", method: "method",
  lifeYears: "useful life", residual: "residual value", openingDate: "date of the depreciation so far", openingDepreciation: "depreciation so far", taxRate: "income tax rate", taxOpening: "income tax value",
  location: "location", serialNumber: "serial number", supplier: "supplier", billNumber: "bill number", note: "note", quantity: "number of assets (1 to 100)", date: "date", proceeds: "amount", kind: "what happened",
};
function friendly(e: unknown): unknown {
  if (e instanceof ZodError) return badRequest(`Please check the ${[...new Set(e.issues.map((i) => LABELS[String(i.path[0])] ?? "form"))].join(", ")}.`);
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the dates.");
  return e;
}
const fresh = (ws: string) => {
  revalidatePath(`/w/${ws}/assets`, "layout");
  revalidatePath(`/w/${ws}/year-end`);
};

/** The asset form's fields, as the register takes them. */
function fields(data: FormData): AssetInput {
  const f = (name: string) => String(data.get(name) ?? "").trim();
  const n = (name: string) => f(name).replace(/,/g, "");
  return {
    name: f("name"), code: f("code"), classKey: f("classKey"), accountId: f("accountId"), cost: n("cost"), purchaseDate: f("purchaseDate"), putToUse: f("putToUse"),
    method: f("method") as "SLM", lifeYears: n("lifeYears"), residual: n("residual"), shifts: (f("shifts") || "1") as "1",
    openingDate: f("openingDate"), openingDepreciation: n("openingDepreciation"), taxRate: n("taxRate"), taxOpening: n("taxOpening"),
    location: f("location"), serialNumber: f("serialNumber"), supplier: f("supplier"), billNumber: f("billNumber"), note: f("note"),
    purchaseTxnId: f("purchaseTxnId") || undefined, quantity: f("quantity") ? Number(f("quantity")) : undefined,
  };
}

export async function addAssetAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  let to = "";
  const result = await actionResult(async () => {
    try {
      const made = await addAssets(ctx, fields(data));
      to = made.length === 1 ? `/w/${ws}/assets/${made[0].id}` : `/w/${ws}/assets?added=${made.length}`;
    } catch (e) {
      throw friendly(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  fresh(ws);
  redirect(to);
}

export async function updateAssetAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await actionResult(async () => {
    try {
      await updateAsset(ctx, id, fields(data));
    } catch (e) {
      throw friendly(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  fresh(ws);
  redirect(`/w/${ws}/assets/${id}`);
}

export async function removeAssetAction(ws: string, id: string, _prev: ActionResult, _data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await actionResult(async () => `${(await removeAsset(ctx, id)).code} removed.`);
  if (!result?.ok) return result;
  fresh(ws);
  redirect(`/w/${ws}/assets`);
}

export async function disposeAssetAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const f = (name: string) => String(data.get(name) ?? "").trim();
  const result = await actionResult(async () => {
    try {
      const { txn, code } = await disposeAsset(ctx, id, { kind: f("kind") as "SOLD", date: f("date"), proceeds: f("proceeds").replace(/,/g, ""), accountId: f("accountId") || undefined, note: f("note") });
      return txn ? `${code}: entry ${txn.number} ${txn.status === "POSTED" ? "posted" : "is waiting for approval"}.` : `${code} is out of the register.`;
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok) fresh(ws);
  return result;
}

export async function undoDisposalAction(ws: string, id: string, _prev: ActionResult, _data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await actionResult(async () => `${(await undoDisposal(ctx, id)).code} is back in the register.`);
  if (result?.ok) fresh(ws);
  return result;
}

export async function basisAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const basis = data.get("basis") === "ASSET" ? "ASSET" : "LEDGER";
  const result = await actionResult(async () => {
    await setDepreciationBasis(ctx, basis);
    return basis === "ASSET" ? "Year-end depreciation is now worked out asset by asset, from this register." : "Year-end depreciation is now worked out ledger by ledger, at a rate for each.";
  });
  if (result?.ok) fresh(ws);
  return result;
}
