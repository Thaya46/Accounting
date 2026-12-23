import { ApiError, apiWorkspace, badRequest, json, route } from "@/lib/api";
import { rateLimit } from "@/lib/auth/rate-limit";
import { addScan, MAX_SCAN_BYTES } from "@/lib/accounting/bill-scans";

/** POST (multipart, field `file`): puts one photo or PDF of a supplier's bill on the list of bills to enter. */
export const POST = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_CREATE");
  if (Number(req.headers.get("content-length")) > MAX_SCAN_BYTES + 64 * 1024) throw badRequest("Each file can be up to 4 MB.");
  const limit = await rateLimit(`bill-scan:${ctx.user.id}`, 100, 600);
  if (!limit.allowed) throw new ApiError(429, `That's a lot of files at once. Try again in ${limit.retryAfter}s.`, "RATE_LIMITED");
  const file = (await req.formData()).get("file");
  if (!(file instanceof File)) throw badRequest("Choose a file.");
  return json({ scan: await addScan(ctx, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }) }, 201);
});
