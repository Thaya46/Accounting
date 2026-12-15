"use server";
import { requireWorkspace } from "@/lib/auth/guards";
import { saveBill } from "@/lib/accounting/billing";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/errors";
import { ZodError } from "zod";

export async function recordBill(workspaceId:string, previous:string, data: FormData) {
  const ctx = await requireWorkspace(workspaceId,"TRANSACTION_CREATE");
  const field = (name:string) => String(data.get(name) ?? "");
  const names = data.getAll("item");
  const quantities = data.getAll("qty"), prices = data.getAll("price");
  let id: string;
  try {
    const result = await saveBill(ctx,{party:field("party"),account:field("account"),reference:field("reference"),date:field("date"),due:field("due"),payment:field("mode")==="payment",
      items:names.map((name,i)=>({name:String(name),qty:String(quantities[i]),price:String(prices[i])})),
      taxAccount:field("taxAccount"),gst:field("gst") as "local"|"interstate"|"none" || "none",rate:field("rate")||"0",requestId:field("requestId")});
    id = result.id;
  } catch(e) {
    if (e instanceof ApiError) return e.message;
    if (e instanceof ZodError) return e.issues.map(i=>i.path.join(".")+" — "+i.message).join(", ");
    return "Could not save the voucher. Check the dates, period lock and selected accounts.";
  }
  redirect(`/w/${workspaceId}/transactions/${id}`);
}
