"use server";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { z } from "zod";

export async function addDimension(ws:string,form:FormData) {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const name=z.string().trim().min(1).max(120).parse(form.get("name"));
  const kind=z.enum(["Cost centre","Project"]).parse(form.get("kind"));
  await prisma.$transaction(async tx=>{
    const [row]=await tx.$queryRaw<{id:string}[]>`INSERT INTO reporting_dimensions(id,"workspaceId",kind,name)
      VALUES (${randomUUID()},${ws},${kind},${name}) ON CONFLICT DO NOTHING RETURNING id`;
    if (row) await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"REPORTING_DIMENSION",entityId:row.id,action:"CREATED",after:{kind,name}});
  });
  revalidatePath(`/w/${ws}/dimensions`);
}

export async function tagVoucher(ws:string,form:FormData) {
  const ctx=await requireWorkspace(ws,"SETTINGS_MANAGE");
  const number=z.coerce.number().int().positive().parse(form.get("number"));
  const id=z.string().min(1).parse(form.get("dimension"));
  await prisma.$transaction(async tx=>{
    const [entry]=await tx.$queryRaw<{id:string}[]>`SELECT id FROM transactions WHERE "workspaceId"=${ws} AND number=${number} FOR UPDATE`;
    const [dim]=await tx.$queryRaw<{kind:string;name:string}[]>`SELECT kind,name FROM reporting_dimensions WHERE id=${id} AND "workspaceId"=${ws}`;
    if (!entry || !dim) throw new Error("Select a workspace dimension and an existing transaction number.");
    const [before]=await tx.$queryRaw<{dimensionId:string}[]>`SELECT "dimensionId" FROM transaction_dimensions WHERE "transactionId"=${entry.id} AND kind=${dim.kind}`;
    if (before?.dimensionId===id) return;
    await tx.$executeRaw`INSERT INTO transaction_dimensions("transactionId",kind,"dimensionId") VALUES (${entry.id},${dim.kind},${id})
      ON CONFLICT ("transactionId",kind) DO UPDATE SET "dimensionId"=EXCLUDED."dimensionId"`;
    await audit(tx,{workspaceId:ws,actor:ctx.actor,entityType:"TRANSACTION",entityId:entry.id,transactionId:entry.id,action:"REPORTING_DIMENSION_ASSIGNED",before,after:dim});
  });
  revalidatePath(`/w/${ws}/dimensions`);
}
