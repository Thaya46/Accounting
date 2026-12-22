"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { badRequest } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { cancelBillOfEntry, recordBillOfEntry } from "@/lib/accounting/imports";

const read = (data: FormData) => (name: string) => String(data.get(name) ?? "").trim();

export async function recordBillOfEntryAction(ws: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_CREATE");
  const get = read(data);
  const result = await actionResult(async () => {
    try {
      const e = await recordBillOfEntry(ctx, {
        registration: get("registration"), number: get("number"), date: get("date"), port: get("port"), fromSez: get("fromSez") === "1", supplierGstin: get("supplierGstin"),
        assessable: get("assessable"), basicDuty: get("basicDuty"), welfareSurcharge: get("welfareSurcharge"), otherDuty: get("otherDuty"), igstRate: get("igstRate"), igst: get("igst"), cess: get("cess"),
        purchase: get("purchase") || undefined, dutyAccount: get("dutyAccount") || undefined, paidFrom: get("paidFrom"), inputLedger: get("inputLedger"), requestId: get("requestId"),
      });
      return `Bill of entry ${e.number} recorded: IGST ${formatMoney(e.igst.toString(), "INR", { decimals: true })} goes to input credit.`;
    } catch (e) {
      if (e instanceof ZodError) throw badRequest(e.issues[0]?.message ?? "Check the form.");
      throw e;
    }
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst/imports`);
  return result;
}

export async function cancelBillOfEntryAction(ws: string, id: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(ws, "TRANSACTION_REVERSE");
  const result = await actionResult(async () => {
    await cancelBillOfEntry(ctx, id, read(data)("reason"));
    return "Bill of entry cancelled. Its entry is reversed.";
  });
  if (result?.ok) revalidatePath(`/w/${ws}/gst/imports`);
  return result;
}
