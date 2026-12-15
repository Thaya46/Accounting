import { randomUUID } from "node:crypto";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { todayInTimeZone } from "@/lib/dates";
import { BillingForm } from "./form";
import Link from "next/link";
export default async function Billing({params}:{params:Promise<{workspaceId:string}>}) {
  const {workspaceId}=await params;
  const ctx=await requireWorkspace(workspaceId,"TRANSACTION_VIEW");
  const accounts=await prisma.account.findMany({where:{workspaceId,isActive:true},select:{id:true,name:true,type:true,subtype:true,partyType:true},orderBy:{name:"asc"}});
  return <section className="space-y-4"><h1 className="text-2xl font-semibold">Invoices and bills</h1>
    {ctx.permissions.has("REPORTS_VIEW") && <p className="flex gap-4 underline"><Link href={`/w/${workspaceId}/reports/bills-receivable`}>Customer balances</Link><Link href={`/w/${workspaceId}/reports/bills-payable`}>Supplier balances</Link></p>}
    {ctx.permissions.has("TRANSACTION_CREATE") && <BillingForm workspaceId={workspaceId} accounts={accounts} today={todayInTimeZone(ctx.workspace.timeZone)} requestId={randomUUID()}/>}</section>;
}
