"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { approveClaim, payClaims, refuseClaim } from "@/lib/accounting/expense-claims";
import { field, run } from "../payroll/helpers";

const LABELS = { lines: "amounts approved", date: "date", note: "note", accountId: "bank or cash account", claimIds: "claims to pay", reference: "reference" };
async function act(ws: string, f: () => Promise<string>): Promise<ActionResult> {
  const result = await run(f, LABELS);
  if (result?.ok) {
    for (const path of ["claims", "me", "approvals"]) revalidatePath(`/w/${ws}/${path}`, "layout");
    revalidatePath(`/w/${ws}/dashboard`);
  }
  return result;
}

export async function approveClaimAction(ws: string, id: string, lineIds: string[], _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  return act(ws, async () => {
    const r = await approveClaim(ctx, id, { date: field(data, "date"), note: field(data, "note"), lines: lineIds.map((l) => ({ id: l, accountId: field(data, `account-${l}`), amount: field(data, `amount-${l}`).replace(/,/g, "") || "0" })) });
    return r.posted ? `${r.total} approved for ${r.name} and in the books. Pay it when you are ready.` : `${r.total} approved for ${r.name}. The entry now waits for approval, then it can be paid.`;
  });
}

export async function refuseClaimAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  return act(ws, async () => {
    const r = await refuseClaim(ctx, id, field(data, "reason"));
    return `Claim ${r.number} sent back to ${r.name}.`;
  });
}

export async function payClaimsAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  return act(ws, async () => {
    const r = await payClaims(ctx, { claimIds: data.getAll("claim").map(String), accountId: field(data, "accountId"), date: field(data, "date"), reference: field(data, "reference") });
    return r.posted ? `${r.total} recorded as paid to ${r.name} from ${r.from}.` : `The payment of ${r.total} to ${r.name} now waits for approval.`;
  });
}
