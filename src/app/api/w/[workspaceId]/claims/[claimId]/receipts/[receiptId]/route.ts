import { apiWorkspace, json, route } from "@/lib/api";
import { receiptFile, removeReceipt } from "@/lib/accounting/expense-claims";

/** GET: the file, for the employee and for people who can see the books. Its type was checked from its bytes when it was added. */
export const GET = route(async (_req, { workspaceId, claimId, receiptId }) => {
  const ctx = await apiWorkspace(workspaceId);
  const file = await receiptFile(ctx, claimId, receiptId);
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": "inline; filename*=UTF-8''" + encodeURIComponent(file.name).replace(/'/g, "%27"),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/** DELETE: takes a file off the employee's own claim, before it is sent. */
export const DELETE = route(async (_req, { workspaceId, claimId, receiptId }) => {
  const ctx = await apiWorkspace(workspaceId);
  return json({ removed: await removeReceipt(ctx, claimId, receiptId) });
});
