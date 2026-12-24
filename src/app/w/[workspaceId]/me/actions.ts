"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { cancelRequest, dayWord, requestLeave, spanText } from "@/lib/accounting/leave-requests";
import { deleteClaim, saveClaim, sendClaim, takeBackClaim } from "@/lib/accounting/expense-claims";
import { field, on, run } from "../payroll/helpers";

const CLAIM_LABELS = { title: "what the claim is for", lines: "expenses: each needs a date, what it was for and an amount" };

export async function askLeaveAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws);
  const result = await run(async () => {
    const r = await requestLeave(ctx, { leaveTypeId: field(data, "leaveTypeId"), from: field(data, "from"), to: field(data, "to"), half: on(data, "half"), note: field(data, "note") });
    return `Sent: ${r.type.toLowerCase()} for ${spanText(r.from, r.to)}, ${dayWord(r.days)}. You'll get an email once it is decided.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/me`, "layout");
  return result;
}

export async function cancelLeaveAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws);
  const result = await run(async () => {
    const r = await cancelRequest(ctx, id);
    return r.approved ? "Cancelled. Those days are working days for you again." : "Request cancelled.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/me`, "layout");
  return result;
}

export type SavedClaim = { ok: boolean; message: string; id?: string };

/** Saves the claim's expenses; used by the editor, which adds the files and sends it afterwards. */
export async function saveClaimAction(ws: string, id: string | null, input: Parameters<typeof saveClaim>[2]): Promise<SavedClaim> {
  const ctx = await requireWorkspace(ws);
  let saved: string | undefined;
  const result = await run(async () => {
    const r = await saveClaim(ctx, id, input);
    saved = r.id;
    return `Claim ${r.number} saved.`;
  }, CLAIM_LABELS);
  if (result?.ok) revalidatePath(`/w/${ws}/me`, "layout");
  return { ...result!, id: saved };
}

export async function sendClaimAction(ws: string, id: string): Promise<SavedClaim> {
  const ctx = await requireWorkspace(ws);
  const result = await run(async () => {
    const r = await sendClaim(ctx, id);
    return `Claim ${r.number} for ${r.total} sent. You'll get an email once it is reviewed.`;
  });
  if (result?.ok) {
    revalidatePath(`/w/${ws}/me`, "layout");
    revalidatePath(`/w/${ws}/claims`, "layout");
  }
  return { ...result!, id };
}

export async function takeBackClaimAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws);
  const result = await run(async () => `Claim ${await takeBackClaim(ctx, id)} is yours to change again.`);
  if (result?.ok) {
    revalidatePath(`/w/${ws}/me`, "layout");
    revalidatePath(`/w/${ws}/claims`, "layout");
  }
  return result;
}

export async function deleteClaimAction(ws: string, id: string): Promise<SavedClaim> {
  const ctx = await requireWorkspace(ws);
  const result = await run(async () => `Claim ${await deleteClaim(ctx, id)} deleted.`);
  if (result?.ok) revalidatePath(`/w/${ws}/me`, "layout");
  return { ...result! };
}
