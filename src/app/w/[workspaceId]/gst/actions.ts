"use server";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { validGstin,validateB2b } from "@/lib/accounting/gst-india";
import { periodRange } from "@/lib/accounting/gst-register";

export async function gstAction(ws:string,month:string,data:FormData) {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const get=(k:string)=>String(data.get(k)??"").trim();
  let error="";
  try {
    await prisma.$transaction(async tx=>{
      if(get("action")==="register") {
        const gstin=get("gstin").toUpperCase(),legalName=get("legalName"),constitution=get("constitution");
        if(!validGstin(gstin)||!legalName||!constitution||legalName.length>160||constitution.length>120) throw Error("Enter a valid PAN-based GSTIN, registered legal name and constitution.");
        const id=randomUUID();
        const count=await tx.$executeRaw`INSERT INTO gst_registrations(id,"workspaceId",gstin,"legalName",constitution)
          VALUES (${id},${ws},${gstin},${legalName},${constitution}) ON CONFLICT DO NOTHING`;
        if(!count) throw Error("This GSTIN already exists in the workspace.");
        await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"GST_REGISTRATION",entityId:id,action:"CREATED",after:{gstin,legalName,constitution}});
        return;
      }
      if(get("action")!=="classify" || get("confirmed")!=="on") throw Error("Confirm the invoice meets the regular B2B criteria.");
      const {start,end}=periodRange(month);
      const [reg]=await tx.$queryRaw<{gstin:string}[]>`SELECT gstin FROM gst_registrations WHERE id=${get("registration")} AND "workspaceId"=${ws}`;
      const t=await tx.transaction.findFirst({where:{id:get("invoice"),workspaceId:ws,status:"POSTED",voucherType:"SALES",currency:"INR",invoiceDate:{gte:start,lt:end}}});
      if(!reg || !t?.invoiceDate || !t.invoiceNumber || !t.taxableAmount || !t.gstRate) throw Error("Select a posted INR sales invoice with GST captured during billing.");
      const recipient=get("recipient").toUpperCase(),name=get("name"),place=get("place");
      if(name.length>160) throw Error("Shorten recipient name to 160 characters.");
      validateB2b({supplier:reg.gstin,recipient,name,number:t.invoiceNumber,date:t.invoiceDate,place,taxable:t.taxableAmount.toString(),gross:t.amount.toString(),rate:t.gstRate.toString(),cgst:String(t.cgstAmount??0),sgst:String(t.sgstAmount??0),igst:String(t.igstAmount??0)});
      const fy=t.invoiceDate.getUTCFullYear()-(t.invoiceDate.getUTCMonth()<3?1:0);
      await tx.$executeRaw`INSERT INTO gst_b2b_invoices("transactionId","workspaceId","registrationId","recipientGstin","recipientName","placeOfSupply","invoiceNumber","financialYear")
        VALUES(${t.id},${ws},${get("registration")},${recipient},${name},${place},${t.invoiceNumber},${fy})
        ON CONFLICT ("transactionId") DO UPDATE SET "registrationId"=EXCLUDED."registrationId","recipientGstin"=EXCLUDED."recipientGstin","recipientName"=EXCLUDED."recipientName","placeOfSupply"=EXCLUDED."placeOfSupply"`;
      await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"GST_INVOICE",entityId:t.id,transactionId:t.id,action:"B2B_CLASSIFIED",after:{supplier:reg.gstin,recipient,name,place}});
    });
  } catch(e) {
    error=e instanceof Error && !("code" in e)?e.message:"Unable to save. Check for a duplicate invoice number under the same registration.";
  }
  redirect(`/w/${ws}/gst?`+new URLSearchParams({month,...(error?{error}:{})}));
}
