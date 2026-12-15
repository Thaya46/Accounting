"use server";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { parseISODate,todayInTimeZone } from "@/lib/dates";
import { occurrenceDate } from "@/lib/accounting/monthly";
import { createTransaction } from "@/lib/accounting/transactions";
import { dec,money2 } from "@/lib/money";

export async function saveBudget(ws:string,data:FormData) {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const month=parseISODate(String(data.get("month"))+"-01");
  const amount=z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).parse(data.get("amount"));
  await prisma.$transaction(async tx=>{
    const account=await tx.account.findFirstOrThrow({where:{id:String(data.get("account")),workspaceId:ws,type:{in:["INCOME","EXPENSE"]},isActive:true}});
    await tx.monthlyBudget.upsert({where:{accountId_month:{accountId:account.id,month}},create:{accountId:account.id,month,amount},update:{amount}});
    await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"BUDGET",entityId:account.id,action:"BUDGET_SAVED",after:{month,amount}});
  });
  revalidatePath(`/w/${ws}/planning`);
}
export async function addSchedule(ws:string,data:FormData) {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const name=z.string().trim().min(1).max(150).parse(data.get("name"));
  const amount=z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).refine(s=>dec(s).gt(0)).parse(data.get("amount"));
  const firstDate=parseISODate(String(data.get("firstDate")));
  const occurrences=z.coerce.number().int().min(1).max(600).parse(data.get("occurrences"));
  const debitId=String(data.get("debit")),creditId=String(data.get("credit"));
  await prisma.$transaction(async tx=>{
    if(await tx.account.count({where:{id:{in:[debitId,creditId]},workspaceId:ws,isActive:true}})!==2) throw new Error("Choose two different active accounts.");
    const row=await tx.monthlySchedule.create({data:{name,workspaceId:ws,debitId,creditId,amount,firstDate,occurrences}});
    await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"SCHEDULE",entityId:row.id,action:"SCHEDULE_CREATED",after:row});
  });
  revalidatePath(`/w/${ws}/planning`);
}
export async function generateDue(ws:string,id:string) {
  const ctx=await requireWorkspace(ws,"TRANSACTION_CREATE");
  const today=todayInTimeZone(ctx.workspace.timeZone);
  await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM monthly_schedules WHERE id=${id} AND "workspaceId"=${ws} FOR UPDATE`;
    const s=await tx.monthlySchedule.findFirstOrThrow({where:{id,workspaceId:ws}});
    let generated=s.generated;
    // Bound transaction duration when backfilling an old schedule.
    while(generated<s.occurrences && generated<s.generated+12) {
      const date=occurrenceDate(s.firstDate,generated);
      if(date>today) break;
      const amount=money2(s.amount);
      await createTransaction(ctx,{type:"JOURNAL",date,description:s.name,reference:s.id,lines:[{accountId:s.debitId,debit:amount,credit:"0"},{accountId:s.creditId,credit:amount,debit:"0"}]},{db:tx,source:"MANUAL",intent:"draft"});
      generated++;
    }
    await tx.monthlySchedule.update({where:{id},data:{generated}});
  },{timeout:30000});
  revalidatePath(`/w/${ws}/planning`);
}
