import { apiWorkspace, route } from "@/lib/api";
import { partResponse } from "@/lib/workspaces/backup-files";
import { autoBackupPart } from "@/lib/workspaces/auto-backup";

/** GET /api/w/[workspaceId]/backup/auto/[fileId]?part=0 — one part of an automatic backup kept for the workspace. */
export const GET = route(async (req, { workspaceId, fileId }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_BACKUP");
  const { bytes, fileName } = await autoBackupPart(workspaceId, fileId, Number(req.nextUrl.searchParams.get("part") ?? "0"), ctx.actor, ctx.meta);
  return partResponse(bytes, fileName);
});
