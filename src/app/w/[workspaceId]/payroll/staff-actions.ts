"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { requestMeta } from "@/lib/auth/session";
import { decideLeave, undoLeave } from "@/lib/accounting/leave-requests";
import { giveLogin, removeLogin } from "@/lib/accounting/staff";
import { field, run } from "./helpers";

async function act(ws: string, f: () => Promise<string>): Promise<ActionResult> {
  const result = await run(f);
  if (result?.ok) {
    revalidatePath(`/w/${ws}/payroll`, "layout");
    revalidatePath(`/w/${ws}/me`, "layout");
    revalidatePath(`/w/${ws}/dashboard`);
  }
  return result;
}

export async function decideLeaveAction(ws: string, id: string, approve: boolean, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  return act(ws, async () => {
    const r = await decideLeave(ctx, id, approve, field(data, "reason"));
    return approve ? `${r.name}'s leave for ${r.span} is approved and on the month sheet.` : `${r.name}'s leave for ${r.span} is refused.`;
  });
}

export async function undoLeaveAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  return act(ws, async () => {
    const r = await undoLeave(ctx, id, field(data, "reason"));
    return `${r.name}'s leave for ${r.span} is taken back.`;
  });
}

export async function giveLoginAction(ws: string, employeeId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  return act(ws, async () => {
    const r = await giveLogin({ ...ctx, meta: await requestMeta() }, employeeId, { email: field(data, "email") });
    if (r.how === "LINKED") return r.waiting ? `${r.name} is linked to ${r.email}, who still has to accept their earlier invitation.` : `${r.name} is linked. They see their pages the next time they open BIZACC as ${r.email}.`;
    if (r.how === "REOPENED") return `${r.email} can sign in again, as ${r.name}.`;
    return r.delivery?.status === "SENT" ? `Invitation sent to ${r.email}. Their pages work once they accept it.`
      : r.delivery?.status === "FAILED" ? `${r.name} is linked, but the invitation email to ${r.email} failed. Send it again from Users & Roles.`
      : `${r.name} is linked. Email isn't set up on this server, so the invitation to ${r.email} was only logged.`;
  });
}

export async function removeLoginAction(ws: string, employeeId: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  return act(ws, async () => {
    const r = await removeLogin({ ...ctx, meta: await requestMeta() }, employeeId);
    return r.closed ? `${r.email} can no longer sign in here.` : `${r.email} no longer sees ${r.name}'s pages. Their other access here is unchanged.`;
  });
}
