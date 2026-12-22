import { z } from "zod";
import { apiWorkspace, json, parseBody, route } from "@/lib/api";
import { alterVoucher } from "@/lib/accounting/alter";
import { transactionInputSchema } from "@/lib/accounting/transactions";
import { assertActionable, serializeSaved } from "@/lib/transactions/access";

const alterBodySchema = z.object({
  input: transactionInputSchema,
  reason: z.string().trim().min(1, "Give a reason for the change.").max(500),
  version: z.number().int().min(0).nullish(),
});

/** POST — alter a posted voucher: its entry is cancelled on its own date and a new one posted, keeping its number and history. */
export const POST = route(async (req, { workspaceId, transactionId }) => {
  const ctx = await apiWorkspace(workspaceId, "TRANSACTION_POST");
  await assertActionable(ctx, transactionId);
  const body = await parseBody(req, alterBodySchema);
  const txn = await alterVoucher(ctx, transactionId, body.input, body.reason, body.version ?? null);
  return json({ transaction: serializeSaved(txn) });
});
