"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { changeRecurring, createDueInvoices, createRecurring, setRecurringStatus, skipRecurring, type recurringChange, type recurringInput, type RecurringResult } from "@/lib/accounting/recurring";
import { formatDate } from "@/lib/dates";

const refresh = (ws: string) => revalidatePath(`/w/${ws}/billing`, "layout");

export async function createRecurringAction(ws: string, transactionId: string, input: z.input<typeof recurringInput>): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  let id = "";
  const result = await actionResult(async () => {
    id = (await createRecurring(ctx, transactionId, input)).id;
    return "Saved.";
  });
  if (!result?.ok) return result;
  refresh(ws);
  redirect(`/w/${ws}/billing/recurring/${id}`);
}

export async function changeRecurringAction(ws: string, id: string, input: z.input<typeof recurringChange>): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    await changeRecurring(ctx, id, input);
    return "Saved. The next invoices use these details.";
  });
  if (result?.ok) refresh(ws);
  return result;
}

const STATUS_DONE = { ACTIVE: "Started again.", PAUSED: "Paused. No invoices are made until you start it again.", ENDED: "Ended. The invoices already made stay." } as const;
export async function recurringStatusAction(ws: string, id: string, status: keyof typeof STATUS_DONE): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    if (!Object.hasOwn(STATUS_DONE, status)) return "Nothing was changed.";
    await setRecurringStatus(ctx, id, status);
    return STATUS_DONE[status];
  });
  if (result?.ok) refresh(ws);
  return result;
}

export async function skipRecurringAction(ws: string, id: string, date: string): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    await skipRecurring(ctx, id, date);
    return `Skipped ${formatDate(date)}.`;
  });
  if (result?.ok) refresh(ws);
  return result;
}

/** Makes the invoices that are due: every schedule's, or one's. */
export async function createDueAction(ws: string, only?: string): Promise<{ error: string } | RecurringResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  let made: RecurringResult | null = null;
  const result = await actionResult(async () => {
    made = await createDueInvoices(ctx, only);
    return "";
  });
  refresh(ws);
  return made ?? { error: result?.message ?? "Something went wrong. Try again." };
}
