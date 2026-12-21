"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { sendReminder } from "@/lib/accounting/reminders";
import { chargeInterest, saveInterestSettings } from "@/lib/accounting/interest";

const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();
const zod = (labels: Record<string, string>) => (e: unknown) => {
  if (e instanceof ZodError) throw badRequest(`Please check the ${[...new Set(e.issues.map((i) => labels[String(i.path[0])] ?? labels[i.message] ?? "form"))].join(", ")}.`);
  throw e;
};

export async function sendReminderAction(ws: string, accountId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await actionResult(async () => {
    const r = await sendReminder(ctx, accountId, { to: field(data, "to"), note: field(data, "note"), again: data.get("again") === "on" }).catch(zod({ to: "email address", note: "note" }));
    if (r.status === "SENT") return `Reminder for ${r.total} sent to ${r.to}.`;
    if (r.status === "DEV_LOGGED") return `Email isn't set up on this server, so the reminder to ${r.to} was only logged.`;
    throw badRequest(`The email to ${r.to} couldn't be sent: ${r.error ?? "the email service refused it"}. Check the address and try again.`);
  });
  if (result?.ok) revalidatePath(`/w/${ws}/collections`);
  return result;
}

export async function saveInterestSettingsAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "SETTINGS_MANAGE");
  const result = await actionResult(async () => {
    await saveInterestSettings(ctx, { rate: field(data, "rate"), graceDays: Number(field(data, "graceDays") || "0") }).catch(zod({ rate: "yearly rate (up to 99.99)", graceDays: "grace days (0 to 365)" }));
    return field(data, "rate") ? "Saved." : "Saved. No interest is charged unless a customer has their own rate.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/collections/interest`);
  return result;
}

export async function chargeInterestAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    const made = await chargeInterest(ctx, { from: field(data, "from"), to: field(data, "to"), date: field(data, "date"), accountIds: data.getAll("accountId").map(String) }).catch(
      zod({ from: "period", to: "period", date: "entry date", party: "customers (tick at least one)" }),
    );
    const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
    const waiting = made.filter((m) => m.status !== "POSTED").length;
    return `Interest booked for ${made.map((m) => `${m.name} (${money(m.amount)}, entry ${m.number})`).join(", ")}.${waiting ? ` ${waiting === 1 ? "It is" : "They are"} waiting for approval.` : ""}`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/collections/interest`);
  return result;
}
