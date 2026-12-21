"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import {
  bookCheque, bounceCheque, cancelCheque, leaf, markPrinted, moveCheque, partyBills, recordCheque, saveChequeBook, saveChequeLayout,
} from "@/lib/accounting/cheques";

const LABELS: Record<string, string> = {
  number: "cheque number (digits only)", chequeDate: "cheque date", onDate: "date", amount: "amount", date: "date", reason: "reason",
  charges: "bank charges", firstNumber: "first leaf number", lastNumber: "last leaf number",
};
const run = (f: () => Promise<string>) =>
  actionResult(async () => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ZodError) throw badRequest(`Please check the ${[...new Set(e.issues.map((i) => LABELS[String(i.path[0])] ?? LABELS[i.message] ?? "form"))].join(", ")}.`);
      throw e;
    }
  });
const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();
const on = (data: FormData, name: string) => data.get(name) === "on";

export async function recordChequeAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await run(async () => {
    const { cheque, txn } = await recordCheque(ctx, {
      direction: field(data, "direction") === "ISSUED" ? "ISSUED" : "RECEIVED", bankAccountId: field(data, "bankAccountId"), partyAccountId: field(data, "partyAccountId"),
      number: field(data, "number"), chequeDate: field(data, "chequeDate"), onDate: field(data, "onDate"), amount: field(data, "amount").replace(/,/g, ""),
      payee: field(data, "payee"), drawnOn: field(data, "drawnOn"), billRef: field(data, "billRef"), narration: field(data, "narration"), accountPayee: on(data, "accountPayee"),
    });
    if (!txn) return `Cheque ${cheque.number} saved as post-dated. Book it on ${formatDate(field(data, "chequeDate"))}.`;
    return txn.status === "POSTED" ? `Cheque ${cheque.number} saved and posted as entry ${txn.number}.` : `Cheque ${cheque.number} saved; entry ${txn.number} is waiting for approval.`;
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${ws}/cheques`);
  redirect(`/w/${ws}/cheques?saved=${encodeURIComponent(result.message)}`);
}

/** Open bills of a party, for the cheque form. */
export async function partyBillsAction(ws: string, accountId: string, asOf: string) {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return [];
  const bills = await partyBills(ctx.workspace.id, accountId, asOf);
  return bills.map((b) => ({ ...b, label: `${b.refNo} · ${formatMoney(b.pending, ctx.workspace.defaultCurrency, { decimals: true })} due${b.dueDate ? ` ${formatDate(b.dueDate)}` : ""}` }));
}

export async function chequeStepAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  const date = field(data, "date");
  const step = field(data, "step");
  const result = await run(async () => {
    if (step === "BOOK") {
      const t = await bookCheque(ctx, id, date);
      return t.status === "POSTED" ? `Posted as entry ${t.number}.` : `Entry ${t.number} is waiting for approval.`;
    }
    if (step === "DEPOSITED" || step === "CLEARED") {
      await moveCheque(ctx, id, step, date);
      return step === "DEPOSITED" ? "Marked as deposited." : "Marked as cleared.";
    }
    if (step === "BOUNCED") {
      const t = await bounceCheque(ctx, id, { date, reason: field(data, "reason"), charges: field(data, "charges").replace(/,/g, ""), chargeParty: on(data, "chargeParty") });
      return `Marked as bounced; the entry is reversed${t ? ` and the charges are entry ${t.number}` : ""}.`;
    }
    if (step === "CANCELLED") {
      await cancelCheque(ctx, id, { date, reason: field(data, "reason") });
      return "Cancelled.";
    }
    throw badRequest("Unknown step.");
  });
  if (result?.ok) revalidatePath(`/w/${ws}/cheques`);
  return result;
}

export async function saveBookAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await run(async () => {
    const b = await saveChequeBook(ctx, { accountId: field(data, "accountId"), firstNumber: Number(field(data, "firstNumber") || NaN), lastNumber: Number(field(data, "lastNumber") || NaN), label: field(data, "label") });
    return `Cheque book ${leaf(b.firstNumber)}–${leaf(b.lastNumber)} added.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/cheques/books`);
  return result;
}

export async function saveLayoutAction(ws: string, accountId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "ACCOUNTS_MANAGE");
  const result = await run(async () => {
    await saveChequeLayout(ctx, accountId, Object.fromEntries([...data.entries()].map(([k, v]) => [k, String(v)])));
    return "Layout saved. Print a test on plain paper and hold it over a cheque leaf to check.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/cheques/books`);
  return result;
}

export async function markPrintedAction(ws: string, id: string) {
  const ctx = await requireWorkspace(ws, "TRANSACTION_VIEW");
  await markPrinted(ctx, id);
}
