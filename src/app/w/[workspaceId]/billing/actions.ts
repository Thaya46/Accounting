"use server";
import { redirect } from "next/navigation";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { saveBill } from "@/lib/accounting/billing";
import { alterBill } from "@/lib/accounting/alter";
import { readShares } from "@/lib/accounting/bill-balances";
import { partyBills } from "@/lib/accounting/cheques";
import { isItcUse, type ItcUse } from "@/lib/accounting/gst-setoff";
import { requireWorkspace } from "@/lib/auth/guards";
import { saveScannedBill } from "@/lib/accounting/bill-scans";
import { formError, readItems, readTexts } from "./form-errors";

/** The billing form's fields, as the bill save takes them. */
function billFields(data: FormData) {
  const field = (name: string) => String(data.get(name) ?? "");
  return {
    party: field("party"),
    account: field("account"),
    reference: field("reference"),
    date: field("date"),
    due: field("due"),
    payment: field("mode") === "payment",
    // The form sends `matched` when it shows the party's open bills, even with none ticked (all on account).
    ...(field("matched") === "1" ? { bills: readShares(data) } : {}),
    items: readItems(data),
    registration: field("registration") || undefined,
    place: field("place"),
    partyGstin: field("partyGstin"),
    partyAddress: field("partyAddress"),
    shipToName: field("shipToName"),
    shipToGstin: field("shipToGstin"),
    shipToAddress: field("shipToAddress"),
    shipToState: field("shipToState"),
    taxAccount: field("taxAccount"),
    gst: (field("gst") as "local" | "interstate" | "none") || "none",
    rate: field("rate") || "0",
    tdsSection: field("tdsSection") || undefined,
    tdsRate: field("tdsRate"),
    customerTds: field("customerTds"),
    customerTdsSection: field("customerTdsSection") || undefined,
    reverseCharge: field("reverseCharge") === "1",
    itcUse: isItcUse(field("itcUse")) ? (field("itcUse") as ItcUse) : undefined,
    roundOff: field("roundOff"),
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
  };
}

export async function recordBill(workspaceId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  let id = "";
  // Entered from a photo or PDF: the file goes with the bill.
  const scan = String(data.get("scan") ?? "");
  const result = await actionResult(async () => {
    try {
      const saved = scan ? await saveScannedBill(ctx, billFields(data), scan, readTexts(data)) : await saveBill(ctx, billFields(data));
      id = saved.id;
    } catch (e) {
      throw formError(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(scan ? `/w/${workspaceId}/billing/scan?saved=${id}` : `/w/${workspaceId}/transactions/${id}`);
}

/** A party's open bills on a day, for the receipt or payment form (`except`: the voucher being altered). */
export async function openBillsAction(workspaceId: string, party: string, date: string, except?: string) {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_CREATE");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  return partyBills(ctx.workspace.id, party, date, except);
}

/** Saves changes to a posted invoice, bill, receipt or payment. */
export async function alterBillAction(workspaceId: string, transactionId: string, _previous: ActionResult, data: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_POST");
  const result = await actionResult(async () => {
    try {
      const version = Number(data.get("version"));
      await alterBill(ctx, transactionId, billFields(data), String(data.get("reason") ?? ""), Number.isInteger(version) ? version : null);
    } catch (e) {
      throw formError(e);
    }
    return "Saved.";
  });
  if (!result?.ok) return result;
  redirect(`/w/${workspaceId}/transactions/${transactionId}`);
}
