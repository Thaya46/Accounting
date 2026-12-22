import { z } from "zod";
import { json, parseBody, route } from "@/lib/api";
import { adminApi } from "@/lib/admin/server";
import { startUpload } from "@/lib/workspaces/backup-files";

/** POST /api/admin/restore — starts uploading a backup file to restore. */
export const POST = route(async (req) => {
  const { actor } = await adminApi();
  const v = await parseBody(req, z.object({ fileName: z.string().min(1).max(200), size: z.number().int().positive() }));
  return json(await startUpload(actor, v.fileName, v.size));
});
