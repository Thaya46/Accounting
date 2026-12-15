import { createHash } from "node:crypto";
import { apiWorkspace, badRequest, notFound, route } from "@/lib/api";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";

/** Vercel rejects request and response bodies over 4.5 MB, so documents stay at or below 4 MB. */
const MAX_BYTES=4*1024*1024;

async function access(workspaceId:string,id:string,write=false) {
  const ctx=await apiWorkspace(workspaceId,write?"TRANSACTION_CREATE":undefined);
  const txn=await prisma.transaction.findFirst({where:{id,workspaceId,...(!ctx.permissions.has("TRANSACTION_VIEW")?{createdById:ctx.actor.id}:{})},select:{id:true}});
  if (!txn) throw notFound("Transaction not found");
  return ctx;
}
export const GET=route(async(req,{workspaceId,transactionId})=>{
  await access(workspaceId,transactionId);
  const doc=await prisma.transactionDocument.findFirst({where:{transactionId,id:req.nextUrl.searchParams.get("id")??""}});
  if (!doc) throw notFound("Document not found");
  return new Response(new Uint8Array(doc.data),{headers:{"Content-Type":"application/octet-stream","Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(doc.name).replace(/'/g,"%27"),"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
});
export const POST=route(async(req,{workspaceId,transactionId})=>{
  const ctx=await access(workspaceId,transactionId,true);
  if(Number(req.headers.get("content-length"))>MAX_BYTES+64*1024) throw badRequest("Maximum document size is 4 MB.");
  const file=(await req.formData()).get("document");
  if (!(file instanceof File) || file.size===0 || file.size>MAX_BYTES) throw badRequest("Select a document up to 4 MB.");
  const bytes=Buffer.from(await file.arrayBuffer());
  const digest=createHash("sha256").update(bytes).digest("hex");
  const name=file.name.split(/[\\/]/).pop()?.slice(0,200) || "document";
  await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM transactions WHERE id=${transactionId} FOR UPDATE`;
    if (await tx.transactionDocument.findUnique({where:{transactionId_digest:{transactionId,digest}},select:{id:true}})) return;
    const doc=await tx.transactionDocument.create({data:{transactionId,name,digest,data:bytes},select:{id:true}});
    await audit(tx,{workspaceId,actor:ctx.actor,entityType:"TRANSACTION_DOCUMENT",entityId:doc.id,transactionId,action:"DOCUMENT_ATTACHED",after:{name,digest}});
  });
  // Relative, so the browser stays on the address it used (custom domain or LAN IP).
  return new Response(null,{status:303,headers:{Location:`/w/${workspaceId}/transactions/${transactionId}`}});
});
