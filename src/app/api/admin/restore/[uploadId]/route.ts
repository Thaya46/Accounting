import { badRequest, json, parseBody, route } from "@/lib/api";
import { adminApi } from "@/lib/admin/server";
import { restoreWorkspaceSchema } from "@/lib/admin/schemas";
import { UPLOAD_PART, appendUpload, inspectUpload, runRestore } from "@/lib/workspaces/backup-files";

export const maxDuration = 300;

/** PUT /api/admin/restore/[uploadId]?offset=n — the next part of the file, as raw bytes. */
export const PUT = route(async (req, { uploadId }) => {
  const { actor } = await adminApi();
  const offset = Number(req.nextUrl.searchParams.get("offset"));
  if (!Number.isInteger(offset) || offset < 0) throw badRequest("Missing offset");
  const bytes = Buffer.from(await req.arrayBuffer());
  if (bytes.length > UPLOAD_PART) throw badRequest("The part is too large.");
  return json(await appendUpload(uploadId, actor.id, offset, bytes));
});

/** GET /api/admin/restore/[uploadId] — checks the uploaded file and says what it holds. */
export const GET = route(async (_req, { uploadId }) => {
  const { actor } = await adminApi();
  return json(await inspectUpload(uploadId, actor.id));
});

/** POST /api/admin/restore/[uploadId] — restores it as a new workspace (audited as WORKSPACE_RESTORED). */
export const POST = route(async (req, { uploadId }) => {
  const { actor, meta } = await adminApi();
  const v = await parseBody(req, restoreWorkspaceSchema);
  return json(await runRestore(uploadId, actor, meta, v));
});
