"use server";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { audit } from "@/lib/audit";
import { requireSuperAdmin } from "@/lib/auth/guards";
import { requestMeta } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { badRequest } from "@/lib/errors";
import { sendTestAlert, setProblemFixed } from "@/lib/problems/store";

export async function markProblemAction(id: string, fixed: boolean): Promise<ActionResult> {
  const { user } = await requireSuperAdmin();
  const result = await actionResult(async () => {
    if (!(await setProblemFixed(id, fixed, user.name))) return fixed ? "It was already marked as fixed." : "It is already open.";
    const meta = await requestMeta();
    await audit(prisma, { workspaceId: null, actor: { id: user.id, name: user.name, email: user.email }, entityType: "APP_PROBLEM", entityId: id, action: fixed ? "PROBLEM_FIXED" : "PROBLEM_REOPENED", ip: meta.ip, userAgent: meta.userAgent });
    return fixed ? "Marked as fixed. You'll hear about it if it comes back." : "Open again.";
  });
  revalidatePath("/admin", "layout");
  return result;
}

export async function testAlertAction(): Promise<ActionResult> {
  await requireSuperAdmin();
  return actionResult(async () => {
    const r = await sendTestAlert();
    if (!r.to.length) throw badRequest("There is nobody to send alerts to. Enter an address in Platform Settings.");
    if (r.status === "SENT") return `Test alert sent to ${r.to.join(", ")}.`;
    throw badRequest(r.status === "DEV_LOGGED" ? `The alert was only logged: ${r.note}` : `The alert couldn't be sent: ${r.note}`);
  });
}
