"use server";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { badRequest, conflict } from "@/lib/errors";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";

/** Transaction numbers are a 32-bit integer column; anything larger can't exist. */
const MAX_NUMBER=2147483647;

export async function addDimension(ws:string,_previous:ActionResult,form:FormData):Promise<ActionResult> {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const result=await actionResult(async()=>{
    const name=String(form.get("name")??"").trim();
    if (!name || name.length>120) throw badRequest("Enter a name of up to 120 characters.");
    const kind=String(form.get("kind"));
    if (kind!=="Project" && kind!=="Cost centre") throw badRequest("Choose Project or Cost centre.");
    await prisma.$transaction(async tx=>{
      const [row]=await tx.$queryRaw<{id:string}[]>`INSERT INTO reporting_dimensions(id,"workspaceId",kind,name)
        VALUES (${randomUUID()},${ws},${kind},${name}) ON CONFLICT DO NOTHING RETURNING id`;
      if (!row) throw conflict(`A ${kind.toLowerCase()} named “${name}” already exists.`);
      await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"REPORTING_DIMENSION",entityId:row.id,action:"CREATED",after:{kind,name}});
    });
    return `${kind} “${name}” added.`;
  });
  if (result?.ok) revalidatePath(`/w/${ws}/dimensions`);
  return result;
}

export async function tagVoucher(ws:string,_previous:ActionResult,form:FormData):Promise<ActionResult> {
  const ctx=await requireWorkspace(ws,["TRANSACTION_POST","SETTINGS_MANAGE"]);
  const result=await actionResult(async()=>{
    const number=Number(form.get("number")||NaN);
    if (!Number.isInteger(number) || number<1) throw badRequest("Enter the transaction number as a whole number, for example 7 for TXN-0007.");
    const id=String(form.get("dimension")??"");
    const missing=()=>badRequest(`There is no transaction number ${number} in this workspace.`);
    if (number>MAX_NUMBER) throw missing();
    return prisma.$transaction(async tx=>{
      const [entry]=await tx.$queryRaw<{id:string}[]>`SELECT id FROM transactions WHERE "workspaceId"=${ws} AND number=${number} FOR UPDATE`;
      if (!entry) throw missing();
      const [dim]=await tx.$queryRaw<{kind:string;name:string}[]>`SELECT kind,name FROM reporting_dimensions WHERE id=${id} AND "workspaceId"=${ws}`;
      if (!dim) throw badRequest("Choose a project or cost centre from the list.");
      const [before]=await tx.$queryRaw<{dimensionId:string}[]>`SELECT "dimensionId" FROM transaction_dimensions WHERE "transactionId"=${entry.id} AND kind=${dim.kind}`;
      if (before?.dimensionId===id) return `Transaction ${number} is already assigned to ${dim.name}.`;
      await tx.$executeRaw`INSERT INTO transaction_dimensions("transactionId",kind,"dimensionId") VALUES (${entry.id},${dim.kind},${id})
        ON CONFLICT ("transactionId",kind) DO UPDATE SET "dimensionId"=EXCLUDED."dimensionId"`;
      await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"TRANSACTION",entityId:entry.id,transactionId:entry.id,action:"REPORTING_DIMENSION_ASSIGNED",before,after:dim});
      return `Transaction ${number} assigned to ${dim.name}.`;
    });
  });
  if (result?.ok) revalidatePath(`/w/${ws}/dimensions`);
  return result;
}
