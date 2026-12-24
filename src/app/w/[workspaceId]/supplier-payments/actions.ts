"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import {
  cancelSupplierPayment, decideSupplierPayment, emailAdvice, makeSupplierFile, makeSupplierPayments, postSupplierPayment, removeSupplierBank, saveSupplierBank, settleSupplierFile, stopSupplierPayment,
} from "@/lib/accounting/supplier-payments";
import { field, run } from "../payroll/helpers";

const LABELS = { holderName: "name on the account", bankName: "bank", accountId: "bank account to pay from", bills: "amounts", reason: "reason (a few words)", date: "date" };
const refresh = (ws: string) => {
  revalidatePath(`/w/${ws}/supplier-payments`, "layout");
  revalidatePath(`/w/${ws}/approvals`);
};
async function act(ws: string, f: () => Promise<string>): Promise<ActionResult> {
  const result = await run(f, LABELS);
  if (result?.ok) refresh(ws);
  return result;
}

export async function saveBankAction(ws: string, accountId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  return act(ws, async () => `Bank details saved for ${await saveSupplierBank(ctx, { accountId, holderName: field(data, "holderName"), number: field(data, "number"), ifsc: field(data, "ifsc"), bankName: field(data, "bankName") })}.`);
}

export async function removeBankAction(ws: string, accountId: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  return act(ws, async () => `Bank details removed for ${await removeSupplierBank(ctx, accountId)}.`);
}

export async function makePaymentsAction(ws: string, input: Parameters<typeof makeSupplierPayments>[1]): Promise<{ ok: boolean; message: string; id?: string }> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  let id: string | undefined;
  const result = await act(ws, async () => {
    const r = await makeSupplierPayments(ctx, input);
    id = r.id;
    return `Payment ${r.number} made.`;
  });
  return { ...result!, id };
}

export async function decideAction(ws: string, id: string, approve: boolean, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_APPROVE");
  return act(ws, async () => {
    const comment = field(data, "comment");
    if (!approve && !comment) throw badRequest("Say why, so whoever made the payment can put it right.");
    const r = await decideSupplierPayment(ctx, id, approve ? "APPROVED" : "REJECTED", comment || null);
    const what = r.count === 1 ? "1 payment" : `${r.count} payments`;
    if (!approve) return `${what} rejected. Their bills can be paid again.`;
    return r.first ? `First approval recorded for ${what}. Someone else must give the second.` : r.posted ? `${what} approved and posted. The bank file can be made now.` : `${what} approved. Someone who can post them does that next.`;
  });
}

export async function postAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_POST");
  return act(ws, async () => { const n = await postSupplierPayment(ctx, id); return `${n} ${n === 1 ? "payment" : "payments"} posted. The bank file can be made now.`; });
}

export async function stopAction(ws: string, id: string, lineId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["TRANSACTION_REVERSE", "TRANSACTION_CREATE", "TRANSACTION_EDIT_DRAFT"]);
  return act(ws, async () => {
    const r = await stopSupplierPayment(ctx, id, lineId, { date: field(data, "date"), reason: field(data, "reason") });
    return `${r.returned ? "Recorded as returned" : "Cancelled"}. The bills of ${r.name} are open again.`;
  });
}

export async function cancelAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["TRANSACTION_REVERSE", "TRANSACTION_CREATE", "TRANSACTION_EDIT_DRAFT"]);
  return act(ws, async () => { const n = await cancelSupplierPayment(ctx, id, field(data, "reason")); return `${n} ${n === 1 ? "payment" : "payments"} cancelled. The bills are open again.`; });
}

export async function makeFileAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_POST");
  return act(ws, async () => {
    const f = await makeSupplierFile(ctx, id, { layout: field(data, "layout"), payDate: field(data, "payDate") });
    return `${f.name} is ready: ${f.payees} ${f.payees === 1 ? "supplier" : "suppliers"}, ${formatMoney(f.total, ctx.workspace.defaultCurrency, { decimals: true })}. Download it and upload it to your bank.`;
  });
}

export async function fileSentAction(ws: string, id: string, fileId: string, sent: boolean): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_POST");
  return act(ws, async () => { const name = await settleSupplierFile(ctx, id, fileId, sent); return sent ? `${name} is marked as sent.` : `${name} is cancelled. Its payments can go into a new file.`; });
}

/** Called for one supplier at a time by the bulk sender, which refreshes the page once at the end. */
export async function adviceAction(ws: string, lineId: string, to: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  return run(async () => {
    const r = await emailAdvice(ctx, lineId, to);
    if (r.status === "FAILED") throw badRequest(r.error ?? "The email service refused it.");
    return r.status === "SENT" ? `Sent to ${r.to}` : "Only logged: email isn't set up on this server";
  }, { to: "email address" });
}
