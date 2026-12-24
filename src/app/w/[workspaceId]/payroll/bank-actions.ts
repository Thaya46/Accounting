"use server";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatMoney } from "@/lib/money";
import type { LayoutSpec } from "@/lib/accounting/bank-file";
import { cancelBankFile, deleteLayout, makeBankFile, markFilePaid, saveLayout, savePayingAccount, type BankSource } from "@/lib/accounting/salary-bank";
import { field, run } from "./helpers";

// The accounts you pay from and the file layouts serve supplier payments too.
const refresh = (ws: string) => {
  revalidatePath(`/w/${ws}/payroll`, "layout");
  revalidatePath(`/w/${ws}/supplier-payments`, "layout");
};

export async function savePayingAccountAction(ws: string, accountId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["PAYROLL_MANAGE", "ACCOUNTS_MANAGE"]);
  const result = await run(async () => `Saved for ${await savePayingAccount(ctx, { accountId, number: field(data, "number"), ifsc: field(data, "ifsc") })}.`);
  if (result?.ok) refresh(ws);
  return result;
}

export async function makeFileAction(ws: string, source: BankSource, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const f = await makeBankFile(ctx, source, { accountId: field(data, "accountId"), layout: field(data, "layout"), payDate: field(data, "payDate"), remarks: field(data, "remarks"), employeeIds: data.getAll("employeeIds").map(String) });
    return `${f.name} is ready: ${f.people} ${f.people === 1 ? "person" : "people"}, ${formatMoney(f.total, ctx.workspace.defaultCurrency, { decimals: true })}. Download it below and upload it to your bank.`;
  });
  if (result?.ok) refresh(ws);
  return result;
}

export async function filePaidAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => {
    const r = await markFilePaid(ctx, id, { date: field(data, "date"), reference: field(data, "reference") });
    return !r.txn ? "Marked as paid." : r.txn.status === "POSTED" ? `Recorded as entry ${r.txn.number}.` : `Saved as entry ${r.txn.number}, waiting for approval.`;
  });
  if (result?.ok) refresh(ws);
  return result;
}

export async function cancelFileAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "PAYROLL_MANAGE");
  const result = await run(async () => `${await cancelBankFile(ctx, id)} is cancelled. Everyone in it can go into a new file.`);
  if (result?.ok) refresh(ws);
  return result;
}

export async function saveLayoutAction(ws: string, layout: { id?: string; name: string; spec: LayoutSpec }): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["PAYROLL_MANAGE", "ACCOUNTS_MANAGE"]);
  const result = await run(async () => {
    await saveLayout(ctx, layout);
    return "Layout saved.";
  });
  if (result?.ok) refresh(ws);
  return result;
}

export async function deleteLayoutAction(ws: string, id: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, ["PAYROLL_MANAGE", "ACCOUNTS_MANAGE"]);
  const result = await run(async () => `${await deleteLayout(ctx, id)} deleted.`);
  if (result?.ok) refresh(ws);
  return result;
}
