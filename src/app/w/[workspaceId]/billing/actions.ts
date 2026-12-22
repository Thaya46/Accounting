"use server";
import { redirect } from "next/navigation";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { saveBill } from "@/lib/accounting/billing";
import { isItcUse, type ItcUse } from "@/lib/accounting/gst-setoff";
import { requireWorkspace } from "@/lib/auth/guards";
import { formError, readItems } from "./form-errors";

export async function recordBill(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  const field = (name: string) => String(data.get(name) ?? "");
  let id = "";
  const result = await actionResult(async () => {
    try {
      const saved = await saveBill(ctx, {
        party: field("party"),
        account: field("account"),
        reference: field("reference"),
        date: field("date"),
        due: field("due"),
        payment: field("mode") === "payment",
        items: readItems(data),
        registration: field("registration") || undefined,
        place: field("place"),
        partyGstin: field("partyGstin"),
        partyAddress: field("partyAddress"),
        taxAccount: field("taxAccount"),
        gst: (field("gst") as "local" | "interstate" | "none") || "none",
        rate: field("rate") || "0",
        tdsSection: field("tdsSection") || undefined,
        tdsRate: field("tdsRate"),
        customerTds: field("customerTds"),
        customerTdsSection: field("customerTdsSection") || undefined,
        reverseCharge: field("reverseCharge") === "1",
        itcUse: isItcUse(field("itcUse")) ? (field("itcUse") as ItcUse) : undefined,
        overLimit: field("overLimit") === "1",
        currency: field("currency"),
        exchangeRate: field("exchangeRate"),
        shippingBill: field("shippingBill") || undefined,
        shippingBillDate: field("shippingBillDate"),
        port: field("port"),
        exportCountry: field("exportCountry"),
        supplyType: (field("supplyType") as "SEZ" | "DEXP" | "") || undefined,
        lut: field("lut") === "1",
        advance: field("advance") === "1",
        advanceGst: field("advanceGst") === "1",
        advanceRate: field("advanceRate"),
        adjustAdvance: field("adjustAdvance") || undefined,
        adjustAmount: field("adjustAmount"),
        requestId: field("requestId"),
      });
      id = saved.id;
    } catch (e) {
      throw formError(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${workspaceId}/transactions/${id}`);
}
