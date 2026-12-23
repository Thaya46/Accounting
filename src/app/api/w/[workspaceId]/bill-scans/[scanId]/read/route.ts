import { ApiError, apiWorkspace, json, route } from "@/lib/api";
import { rateLimit } from "@/lib/auth/rate-limit";
import { readScan } from "@/lib/accounting/bill-scans";

/** Reading a long bill can take a minute. */
export const maxDuration = 120;

/** POST: sends the file to the AI service and keeps what it read. */
export const POST = route(async (_req, { workspaceId, scanId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_CREATE");
  const [person, business] = await Promise.all([rateLimit(`bill-read:${ctx.user.id}`, 60, 600), rateLimit(`bill-read-day:${workspaceId}`, 500, 86_400)]);
  if (!person.allowed) throw new ApiError(429, `You're reading bills very quickly. Try again in ${person.retryAfter}s.`, "RATE_LIMITED");
  if (!business.allowed) throw new ApiError(429, "This business has read 500 bills today, the most for one day. Enter the rest yourself, or go on tomorrow.", "RATE_LIMITED");
  return json(await readScan(ctx, scanId));
});
