import { apiWorkspace, json, route } from "@/lib/api";
import { prepareBackup } from "@/lib/workspaces/backup-files";

export const maxDuration = 300;

/** POST /api/w/[workspaceId]/backup — makes a backup of the workspace to download in parts (audited as BACKUP_DOWNLOADED). */
export const POST = route(async (_req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_BACKUP");
  return json(await prepareBackup(workspaceId, { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email }, ctx.meta, "MEMBER"));
});
