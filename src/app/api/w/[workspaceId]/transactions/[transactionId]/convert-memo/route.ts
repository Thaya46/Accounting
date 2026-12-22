import { z } from "zod";
import { apiWorkspace, json, parseBody, route } from "@/lib/api";
import { convertMemo } from "@/lib/accounting/transactions";
import { assertActionable, serializeSaved } from "@/lib/transactions/access";

const body = z.object({ intent: z.enum(["draft", "submit", "post"]) }).strict();

/** POST — turn a memo voucher into a regular one: a draft, submitted for approval, or posted. */
export const POST = route(async (req, { workspaceId, transactionId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_CREATE");
  const { intent } = await parseBody(req, body);
  await assertActionable(ctx, transactionId);
  const txn = await convertMemo(ctx, transactionId, intent);
  return json({ transaction: serializeSaved(txn) });
});
