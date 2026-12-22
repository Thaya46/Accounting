import { z } from "zod";

// Kept apart from batches.ts, which imports the stock ledger: stock.ts and billing.ts build their schemas from these at load time.
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "date");
/** The batch and serial-number fields a line can carry. Blank strings count as not given. */
export const batchFields = {
  /** Serial-numbered items: the units' numbers, separated by commas, spaces or new lines. */
  serials: z.string().max(25000).optional(),
  batch: z.string().trim().max(30).regex(/^[^\r\n\t]*$/, "batch").optional(),
  expiry: z.union([day, z.literal("")]).optional(),
  mfg: z.union([day, z.literal("")]).optional(),
};
export type BatchInput = { batch?: string; expiry?: string; mfg?: string; serials?: string };
