"use server";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { audit } from "@/lib/audit";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { badRequest, conflict } from "@/lib/errors";

/** `expected` is the cutoff the form was showing, so two people can't silently overwrite each other. */
export async function savePeriodLock(workspaceId: string, expected: string, _previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, "SETTINGS_MANAGE");
  const result = await actionResult(async () => {
    const reason = String(form.get("reason") ?? "").trim();
    const day = String(form.get("day") ?? "");
    let value: Date | null = null;
    try {
      value = day ? parseISODate(day) : null;
    } catch {
      throw badRequest("Choose a valid date, or clear it to reopen all periods.");
    }
    if (day > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("The period can't be closed beyond today. Choose today or an earlier date.");
    if (!reason) throw badRequest("Give a reason for this change. It is kept in the audit history.");
    if (reason.length > 500) throw badRequest("Keep the reason under 500 characters.");
    await prisma.$transaction(async (tx) => {
      const [before] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId"=${workspaceId} FOR UPDATE`;
      const current = before.closedThrough ? isoDate(before.closedThrough) : "";
      if (current !== expected) {
        throw conflict(`Someone else has just ${current ? `closed the period through ${formatDate(current)}` : "reopened all periods"}. Check the date, then save again if you still want to change it.`);
      }
      await tx.workspaceSettings.update({ where: { workspaceId }, data: { closedThrough: value } });
      await audit(tx, { workspaceId, actor: ctx.actor, entityType: "WORKSPACE", entityId: workspaceId, action: "PERIOD_LOCK_CHANGED", reason, before, after: { closedThrough: day || null } });
    });
    return day ? `Period closed through ${formatDate(day)}.` : "All periods are open.";
  });
  // Also after a conflict, so the form picks up the current cutoff before the next try.
  revalidatePath(`/w/${workspaceId}/settings`);
  return result;
}
