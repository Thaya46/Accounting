import { apiWorkspace, json, route } from "@/lib/api";
import { removeScan, scanFile } from "@/lib/accounting/bill-scans";

/** GET: the file, to show beside the form. Its type was checked from its bytes when it was added. */
export const GET = route(async (_req, { workspaceId, scanId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_CREATE");
  const file = await scanFile(ctx, scanId);
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": "inline; filename*=UTF-8''" + encodeURIComponent(file.name).replace(/'/g, "%27"),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/** DELETE: takes a file that hasn't been entered off the list. */
export const DELETE = route(async (_req, { workspaceId, scanId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_CREATE");
  return json({ removed: await removeScan(ctx, scanId) });
});
