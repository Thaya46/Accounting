"use server";
import { revalidatePath } from "next/cache";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { requireWorkspace } from "@/lib/auth/guards";
import { requestMeta } from "@/lib/auth/session";
import { isAutoBackupMode, saveAutoBackupSettings } from "@/lib/workspaces/auto-backup";
import { badRequest } from "@/lib/errors";

/** Settings → Backup: turns automatic backups on or off and sets how many to keep. */
export async function saveAutoBackup(workspaceId: string, _previous: ActionResult, form: FormData): Promise<ActionResult> {
  const ctx = await requireWorkspace(workspaceId, ["SETTINGS_MANAGE", "DATA_BACKUP"]);
  const result = await actionResult(async () => {
    const mode = String(form.get("autoBackup") ?? "");
    if (!isAutoBackupMode(mode)) throw badRequest("Choose off, daily or weekly.");
    await saveAutoBackupSettings(workspaceId, ctx.actor, mode, Number(form.get("keep") ?? 0), await requestMeta());
    return mode === "OFF" ? "Automatic backups are off." : `Automatic backups are on: ${mode === "DAILY" ? "every day" : "every week"}.`;
  });
  if (result?.ok) revalidatePath(`/w/${workspaceId}/settings`);
  return result;
}
