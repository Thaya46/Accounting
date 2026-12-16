"use server";
import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { badRequest, notFound } from "@/lib/errors";
import { formatDate,isoDate,parseISODate,todayInTimeZone } from "@/lib/dates";
import { occurrenceDate } from "@/lib/accounting/monthly";
import { createTransaction } from "@/lib/accounting/transactions";
import { dec,formatMoney,money2 } from "@/lib/money";

const AMOUNT=/^\d{1,16}(\.\d{1,2})?$/;

function readDate(value:string,message:string) {
  try { return parseISODate(value); } catch { throw badRequest(message); }
}

export async function saveBudget(ws:string,_previous:ActionResult,data:FormData):Promise<ActionResult> {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const result=await actionResult(async()=>{
    const month=readDate(String(data.get("month"))+"-01","Choose a budget month.");
    const amount=String(data.get("amount")??"").trim();
    if(!AMOUNT.test(amount)) throw badRequest("Enter a monthly target of 0 or more, with at most 2 decimals.");
    const name=await prisma.$transaction(async tx=>{
      const account=await tx.account.findFirst({where:{id:String(data.get("account")),workspaceId:ws,type:{in:["INCOME","EXPENSE"]},isActive:true}});
      if(!account) throw badRequest("Choose an active income or expense account.");
      await tx.monthlyBudget.upsert({where:{accountId_month:{accountId:account.id,month}},create:{accountId:account.id,month,amount},update:{amount}});
      await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"BUDGET",entityId:account.id,action:"BUDGET_SAVED",after:{month,amount}});
      return account.name;
    });
    return `Budget for ${name} saved: ${formatMoney(amount,ctx.workspace.defaultCurrency)}.`;
  });
  if(result?.ok) revalidatePath(`/w/${ws}/planning`);
  return result;
}
export async function addSchedule(ws:string,_previous:ActionResult,data:FormData):Promise<ActionResult> {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const result=await actionResult(async()=>{
    const name=String(data.get("name")??"").trim();
    if(!name || name.length>150) throw badRequest("Enter a description of up to 150 characters.");
    const debitId=String(data.get("debit")),creditId=String(data.get("credit"));
    if(debitId===creditId) throw badRequest("Debit and credit must be two different accounts.");
    const amount=String(data.get("amount")??"").trim();
    if(!AMOUNT.test(amount) || !dec(amount).gt(0)) throw badRequest("Enter a monthly amount greater than zero, with at most 2 decimals.");
    const firstDate=readDate(String(data.get("firstDate")),"Choose a valid first date.");
    const occurrences=Number(data.get("occurrences")||NaN);
    if(!Number.isInteger(occurrences) || occurrences<1 || occurrences>600) throw badRequest("Enter a whole number of months between 1 and 600.");
    await prisma.$transaction(async tx=>{
      if(await tx.account.count({where:{id:{in:[debitId,creditId]},workspaceId:ws,isActive:true}})!==2) throw badRequest("Choose active accounts from this workspace.");
      const row=await tx.monthlySchedule.create({data:{name,workspaceId:ws,debitId,creditId,amount,firstDate,occurrences}});
      await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"SCHEDULE",entityId:row.id,action:"SCHEDULE_CREATED",after:row});
    });
    return `Schedule “${name}” added, starting ${formatDate(firstDate)}.`;
  });
  if(result?.ok) revalidatePath(`/w/${ws}/planning`);
  return result;
}
export async function generateDue(ws:string,id:string):Promise<ActionResult> {
  const ctx=await requireWorkspace(ws,"TRANSACTION_CREATE");
  const today=todayInTimeZone(ctx.workspace.timeZone);
  const cutoff=ctx.workspace.settings?.closedThrough ? isoDate(ctx.workspace.settings.closedThrough) : "";
  const result=await actionResult(async()=>{
    const dates:string[]=[];
    await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM monthly_schedules WHERE id=${id} AND "workspaceId"=${ws} FOR UPDATE`;
      const s=await tx.monthlySchedule.findFirst({where:{id,workspaceId:ws}});
      if(!s) throw notFound("This schedule no longer exists. Refresh the page.");
      let generated=s.generated;
      // Bound transaction duration when backfilling an old schedule.
      while(generated<s.occurrences && generated<s.generated+12) {
        const date=occurrenceDate(s.firstDate,generated);
        if(date>today) break;
        const amount=money2(s.amount);
        await createTransaction(ctx,{type:"JOURNAL",date,description:s.name,reference:s.id,lines:[{accountId:s.debitId,debit:amount,credit:"0"},{accountId:s.creditId,credit:amount,debit:"0"}]},{db:tx,source:"MANUAL",intent:"draft"});
        dates.push(date);
        generated++;
      }
      await tx.monthlySchedule.update({where:{id},data:{generated}});
    },{timeout:30000});
    if(!dates.length) return "Nothing is due yet.";
    const locked=dates.filter(d=>d<=cutoff).length;
    return `${dates.length} draft${dates.length===1?"":"s"} created. Review and post ${dates.length===1?"it":"them"} in Transactions.`
      +(locked?` Note: ${locked} ${locked===1?"is":"are"} dated in the closed period (through ${formatDate(cutoff)}) and can't be posted until it is reopened.`:"");
  });
  if(result?.ok) revalidatePath(`/w/${ws}/planning`);
  return result;
}
