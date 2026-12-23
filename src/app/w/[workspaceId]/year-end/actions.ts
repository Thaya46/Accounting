"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { closeYear, postAssetDepreciation, postDepreciation, postTransfer, reopenYear, yearOf } from "@/lib/accounting/year-end";

function readable(e: unknown): unknown {
  if (e instanceof ZodError) {
    const field = String(e.issues[0]?.path.at(-1) ?? "");
    return badRequest(field === "rate" ? "Rates are percentages up to 100, with at most two decimals." : field === "amount" ? "Amounts are in rupees, with at most two decimals." : field === "percent" ? "Shares are percentages, with at most two decimals." : "Please check the form.");
  }
  return e;
}
const year = (fy: number) => (Number.isInteger(fy) && fy > 1990 && fy < 2200 ? fy : NaN);
const done = (ws: string) => {
  revalidatePath(`/w/${ws}/year-end`);
  revalidatePath(`/w/${ws}/reports`);
};

export async function depreciationAction(ws: string, fy: number, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    let rows: unknown;
    try {
      rows = JSON.parse(String(data.get("rows") ?? "[]"));
    } catch {
      throw badRequest("Please check the form.");
    }
    try {
      const txn = await postDepreciation(ctx, year(fy), { rows: rows as never });
      return txn.status === "POSTED" ? `Depreciation booked as entry ${txn.number}.` : `Depreciation saved as entry ${txn.number}, waiting for approval.`;
    } catch (e) {
      throw readable(e);
    }
  });
  if (result?.ok) done(ws);
  return result;
}

export async function assetDepreciationAction(ws: string, fy: number, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    let rows: unknown;
    try {
      rows = JSON.parse(String(data.get("rows") ?? "[]"));
    } catch {
      throw badRequest("Please check the form.");
    }
    try {
      const txn = await postAssetDepreciation(ctx, year(fy), { rows: rows as never });
      return txn.status === "POSTED" ? `Depreciation booked as entry ${txn.number}.` : `Depreciation saved as entry ${txn.number}, waiting for approval.`;
    } catch (e) {
      throw readable(e);
    }
  });
  if (result?.ok) {
    done(ws);
    revalidatePath(`/w/${ws}/assets`, "layout");
  }
  return result;
}

export async function transferAction(ws: string, fy: number, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    const shares = [...data.entries()].filter(([k, v]) => k.startsWith("share:") && String(v).trim()).map(([k, v]) => ({ accountId: k.slice(6), percent: String(v).trim() }));
    const drawings = [...data.entries()].filter(([k, v]) => k.startsWith("drawings:") && String(v)).map(([k, v]) => ({ accountId: k.slice(9), capitalId: String(v) }));
    try {
      const txn = await postTransfer(ctx, year(fy), { shares, drawings });
      return txn.status === "POSTED" ? `Transferred as entry ${txn.number}.` : `Transfer saved as entry ${txn.number}, waiting for approval.`;
    } catch (e) {
      throw readable(e);
    }
  });
  if (result?.ok) done(ws);
  return result;
}

export async function closeAction(ws: string, fy: number, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const result = await actionResult(async () => {
    if (data.get("confirm") !== "on") throw badRequest("Tick the box to confirm.");
    const y = yearOf(ctx, year(fy));
    await closeYear(ctx, year(fy), String(data.get("note") ?? "").slice(0, 500));
    return `${y.label} is closed. Entries up to ${formatDate(y.to)} can no longer be changed.`;
  });
  if (result?.ok) {
    done(ws);
    revalidatePath(`/w/${ws}/settings`);
  }
  return result;
}

export async function reopenAction(ws: string, fy: number, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const result = await actionResult(async () => {
    const y = yearOf(ctx, year(fy));
    const r = await reopenYear(ctx, year(fy), String(data.get("reason") ?? ""));
    return `${y.label} is open again.${r.lockedThrough ? ` Periods stay closed through ${formatDate(r.lockedThrough)}.` : ""}`;
  });
  if (result?.ok) {
    done(ws);
    revalidatePath(`/w/${ws}/settings`);
  }
  return result;
}
