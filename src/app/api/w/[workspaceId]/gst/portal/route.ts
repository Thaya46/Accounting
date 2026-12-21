import { apiWorkspace, badRequest, route } from "@/lib/api";
import { portalFile } from "@/lib/accounting/e-documents";

/** The upload file for the IRP (e-invoice) or the e-way bill portal, for the chosen invoices. */
export const GET = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "DATA_EXPORT");
  const params = req.nextUrl.searchParams;
  const kind = params.get("kind");
  if (kind !== "einvoice" && kind !== "ewaybill") throw badRequest("Unknown file.");
  const ids = params.getAll("id").filter(Boolean);
  const file = await portalFile(ctx, kind, [...new Set(ids)]);
  return new Response(JSON.stringify(file.body, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${file.name}"`,
      "cache-control": "private, no-store",
    },
  });
});
