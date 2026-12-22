import { route } from "@/lib/api";
import { adminApi } from "@/lib/admin/server";
import { backupPart, partResponse } from "@/lib/workspaces/backup-files";

/** GET /api/admin/workspaces/[workspaceId]/backup/[fileId]?part=0 */
export const GET = route(async (req, { workspaceId, fileId }) => {
  const { actor } = await adminApi();
  const { bytes, fileName } = await backupPart(workspaceId, fileId, actor.id, Number(req.nextUrl.searchParams.get("part") ?? "0"));
  return partResponse(bytes, fileName);
});
