"use server";
import { redirect } from "next/navigation";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireAuth, requireSuperAdmin } from "@/lib/auth/guards";
import { requestMeta } from "@/lib/auth/session";
import { endSupportVisit, openSupportVisit } from "@/lib/admin/support";

/** Opens the workspace for support and goes straight in. */
export async function openSupportAction(workspaceId: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const auth = await requireSuperAdmin();
  let opened = false;
  const result = await actionResult(async () => {
    await openSupportVisit(auth, workspaceId, String(data.get("note") ?? ""), await requestMeta());
    opened = true;
    return "Opened";
  });
  if (opened) redirect(`/w/${workspaceId}/dashboard`);
  return result;
}

/** Ends the visit and returns to the workspace's page in the console. */
export async function endSupportAction(workspaceId: string) {
  const auth = await requireAuth();
  if (auth.user.platformRole === "SUPER_ADMIN") await endSupportVisit(auth, workspaceId, await requestMeta());
  redirect(`/admin/workspaces/${workspaceId}?support=ended#support`);
}
