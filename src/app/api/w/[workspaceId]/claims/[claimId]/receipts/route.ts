import { ApiError, apiWorkspace, badRequest, json, route } from "@/lib/api";
import { rateLimit } from "@/lib/auth/rate-limit";
import { MAX_SCAN_BYTES } from "@/lib/accounting/bill-scans";
import { addReceipt } from "@/lib/accounting/expense-claims";

/** POST (multipart, field `file`): adds a photo or PDF of a bill to the signed-in employee's own claim. */
export const POST = route(async (req, { workspaceId, claimId }) => {
  const ctx = await apiWorkspace(workspaceId);
  if (Number(req.headers.get("content-length")) > MAX_SCAN_BYTES + 64 * 1024) throw badRequest("Each file can be up to 4 MB.");
  const limit = await rateLimit(`claim-receipt:${ctx.user.id}`, 100, 600);
  if (!limit.allowed) throw new ApiError(429, `That's a lot of files at once. Try again in ${limit.retryAfter}s.`, "RATE_LIMITED");
  const file = (await req.formData()).get("file");
  if (!(file instanceof File)) throw badRequest("Choose a file.");
  return json({ receipt: await addReceipt(ctx, claimId, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }) }, 201);
});
