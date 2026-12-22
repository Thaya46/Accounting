import { json, route } from "@/lib/api";
import { adminApi } from "@/lib/admin/server";
import { prepareBackup } from "@/lib/workspaces/backup-files";

export const maxDuration = 300;

/** POST /api/admin/workspaces/[workspaceId]/backup — a Super Admin backs up any workspace (audited in the workspace). */
export const POST = route(async (_req, { workspaceId }) => {
  const { actor, meta } = await adminApi();
  return json(await prepareBackup(workspaceId, actor, meta, "SUPER_ADMIN"));
});
