import { apiWorkspace, route } from "@/lib/api";
import { backupPart, partResponse } from "@/lib/workspaces/backup-files";

/** GET /api/w/[workspaceId]/backup/[fileId]?part=0 — one part of a backup made by the caller. */
export const GET = route(async (req, { workspaceId, fileId }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_BACKUP");
  const { bytes, fileName } = await backupPart(workspaceId, fileId, ctx.user.id, Number(req.nextUrl.searchParams.get("part") ?? "0"));
  return partResponse(bytes, fileName);
});
