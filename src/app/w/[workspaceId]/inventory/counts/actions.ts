"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { addToCount, bookCount, cancelCount, saveFound, startCount } from "@/lib/accounting/stock-count";

function friendly(e: unknown): unknown {
  if (e instanceof ZodError) {
    const field = String(e.issues[0]?.path.at(-1) ?? "");
    return badRequest(field === "counted" ? "Quantities can have up to three decimals." : field === "note" ? "Notes can have up to 120 letters." : field === "date" || field === "expiry" ? "Please check the date." : "Please check the form.");
  }
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the date.");
  return e;
}
const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();
const linesOf = (data: FormData) => {
  try {
    return { lines: JSON.parse(field(data, "lines") || "[]") as never };
  } catch {
    throw badRequest("Please check the form.");
  }
};

export async function startCountAction(ws: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  let id = "";
  const result = await actionResult(async () => {
    try {
      id = (await startCount(ctx, { date: field(data, "date"), godown: field(data, "godown"), group: field(data, "group") || undefined, everything: data.get("everything") === "on", note: field(data, "note") })).id;
    } catch (e) {
      throw friendly(e);
    }
    return "Started.";
  });
  if (!result?.ok) return result;
  revalidatePath(`/w/${ws}/inventory/counts`);
  redirect(`/w/${ws}/inventory/counts/${id}`);
}

/** The count form's two buttons: keep what is entered, or book the differences. */
export async function countAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const book = field(data, "step") === "book";
  const result = await actionResult(async () => {
    try {
      const v = linesOf(data);
      if (!book) {
        await saveFound(ctx, id, v);
        return "Saved.";
      }
      const r = await bookCount(ctx, id, v);
      return r.journal ? `Booked with stock journal ${r.journal.number}.` : "Everything counted agrees with the books, so nothing had to change.";
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok) revalidatePath(`/w/${ws}/inventory`, "layout");
  return result;
}

export async function addToCountAction(ws: string, id: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => {
    try {
      return `${await addToCount(ctx, id, { item: field(data, "item"), batch: field(data, "batch"), expiry: field(data, "expiry") })} added at the end of the sheet.`;
    } catch (e) {
      throw friendly(e);
    }
  });
  if (result?.ok) revalidatePath(`/w/${ws}/inventory/counts/${id}`);
  return result;
}

export async function cancelCountAction(ws: string, id: string, _prev: ActionResult, _data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const result = await actionResult(async () => `Count ${(await cancelCount(ctx, id)).number} cancelled.`);
  if (result?.ok) revalidatePath(`/w/${ws}/inventory/counts`, "layout");
  return result;
}
