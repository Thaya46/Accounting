import { apiWorkspace, route } from "@/lib/api";
import { notFound } from "@/lib/errors";
import { bankFileDownload } from "@/lib/accounting/salary-bank";

/** The payment file for the bank. It holds account numbers: only payroll managers, never cached, every download recorded. */
export const GET = route(async (_req, { workspaceId, fileId }) => {
  const ctx = await apiWorkspace(workspaceId, "PAYROLL_MANAGE");
  const file = await bankFileDownload(ctx, fileId);
  if (!file) throw notFound("That bank file isn't in this workspace.");
  return new Response(new Uint8Array(file.body), { headers: { "content-type": file.type, "content-disposition": `attachment; filename="${file.name}"`, "cache-control": "private, no-store" } });
});
