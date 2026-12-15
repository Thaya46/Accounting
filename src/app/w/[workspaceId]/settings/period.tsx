import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { revalidatePath } from "next/cache";

export function PeriodLock({workspaceId,closedThrough,today}:{workspaceId:string;closedThrough:string;today:string}) {
  async function update(form: FormData) {
    "use server";
    const ctx=await requireWorkspace(workspaceId,"SETTINGS_MANAGE");
    const reason=String(form.get("reason")??"").trim();
    const day=String(form.get("day")??"");
    if (!reason || reason.length>500 || day>todayInTimeZone(ctx.workspace.timeZone)) throw new Error("Enter a valid cutoff date and a reason.");
    const value=day ? parseISODate(day):null;
    await prisma.$transaction(async tx=>{
      const [before]=await tx.$queryRaw<{closedThrough:Date|null}[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId"=${workspaceId} FOR UPDATE`;
      if ((before.closedThrough ? isoDate(before.closedThrough):"")!==closedThrough) throw new Error("The cutoff changed. Refresh and retry.");
      await tx.workspaceSettings.update({where:{workspaceId},data:{closedThrough:value}});
      await audit(tx,{workspaceId,actor:ctx.actor,entityType:"WORKSPACE",entityId:workspaceId,action:"PERIOD_LOCK_CHANGED",reason,before,after:{closedThrough:day||null}});
    });
    revalidatePath(`/w/${workspaceId}/settings`);
  }
  return <form action={update} className="my-5 grid max-w-xl gap-3 rounded border p-4"><h2 className="font-semibold">Accounting period lock</h2>
    <p>Posting and reversals are blocked through the selected date. Clear the date to reopen all periods.</p>
    <label>Closed through <input type="date" className="border p-1" max={today} name="day" defaultValue={closedThrough}/></label>
    <label>Reason <input required maxLength={500} className="border p-1" name="reason"/></label>
    <button className="w-fit rounded bg-primary px-3 py-2 text-primary-foreground">Save period lock</button></form>;
}
