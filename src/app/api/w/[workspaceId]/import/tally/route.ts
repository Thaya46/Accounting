import { z } from "zod";
import { apiWorkspace, json, parseBody, route } from "@/lib/api";
import { BASE_TYPES } from "@/lib/import/tally/file";
import { tallyBalances, tallyGroups, tallyItems, tallyLedgers } from "@/lib/import/tally/masters";
import { finishTallyVouchers, MAX_BATCH, tallyVouchers } from "@/lib/import/tally/vouchers";

export const maxDuration = 60;

const name = z.string().max(300);
const short = z.string().max(120);
const money = z.string().regex(/^-?\d{1,16}(\.\d{1,2})?$/, "The file has an amount BIZACC can't read.");
const number = z.string().regex(/^-?\d{1,15}(\.\d{1,6})?$/, "The file has a quantity BIZACC can't read.");
const day = z.string().max(10);
const mode = z.enum(["check", "import"]);
const fileName = z.string().trim().min(1).max(255);

const group = z.object({ name, parent: name, revenue: z.boolean(), debit: z.boolean(), gross: z.boolean() });
const ledger = z.object({
  name, parent: name, opening: money, gstin: short.optional(), pan: short.optional(), state: short.optional(), address: z.string().max(400).optional(), email: name.optional(), phone: short.optional(),
  creditDays: short.optional(), creditLimit: short.optional(), bank: name.optional(), bills: z.array(z.object({ ref: z.string().min(1).max(100), date: day, credit: short, amount: money })).max(5000).optional(),
});
const item = z.object({
  name, parent: name, unit: short, alias: name.optional(), hsn: short.optional(), gst: short.optional(), sales: money.optional(), purchase: money.optional(), fifo: z.boolean().optional(),
  opening: z.array(z.object({ godown: name, quantity: number, value: money })).max(200), notes: z.array(z.string().max(300)).max(5).optional(),
});
const voucher = z.object({
  id: z.string().min(1).max(110), date: day, type: short, base: z.enum(BASE_TYPES), number: short, ref: short.optional(), refDate: day.optional(), narration: z.string().max(1000).optional(),
  party: name.optional(), buyer: name.optional(), gstin: short.optional(), state: short.optional(), place: short.optional(), country: short.optional(), address: z.string().max(400).optional(), company: short.optional(),
  lines: z.array(z.object({
    ledger: name, amount: money, cheque: short.optional(), chequeDate: day.optional(), cleared: day.optional(),
    bills: z.array(z.object({ type: z.enum(["NEW", "AGAINST", "ADVANCE", "ACCOUNT"]), ref: z.string().max(100), amount: money, credit: short.optional() })).max(1000).optional(),
  })).max(1000),
  items: z.array(z.object({ item: name, ledger: name, quantity: number, unit: short, value: money, rate: money, discount: short.optional(), gst: number.optional(), hsn: short.optional(), godown: name.optional() })).max(1000),
  notes: z.array(z.string().max(300)).max(5).optional(),
});

const body = z.discriminatedUnion("step", [
  z.object({ step: z.literal("groups"), mode, fileName, groups: z.array(group).max(5000) }),
  z.object({ step: z.literal("ledgers"), mode, fileName, openingDate: day, groups: z.array(group).max(5000), ledgers: z.array(ledger).max(500), profit: money.optional() }),
  z.object({ step: z.literal("items"), mode, fileName, openingDate: day, godowns: z.array(name).max(2000), items: z.array(item).max(500) }),
  z.object({ step: z.literal("vouchers"), mode, fileName, heads: z.record(name, z.enum(["CGST", "SGST", "IGST", "CESS"])), vouchers: z.array(voucher).min(1).max(MAX_BATCH), jobId: short.optional(), total: z.number().int().min(0).max(10_000_000).optional() }),
  z.object({ step: z.literal("finish"), jobId: short, skipped: z.record(short, z.number().int().min(0)) }),
  z.object({ step: z.literal("balances"), asOf: day, rows: z.array(z.object({ name, amount: money })).max(20_000) }),
]);

/**
 * POST /api/w/[workspaceId]/import/tally — one step of a Tally import: ledger groups, ledgers, stock items or a batch of
 * vouchers (each checked or imported), closing the import, or comparing balances. The browser reads the XML file itself.
 */
export const POST = route(async (req, { workspaceId }) => {
  const ctx = await apiWorkspace(workspaceId, ["DATA_IMPORT", "ACCOUNTS_MANAGE"]);
  const b = await parseBody(req, body);
  switch (b.step) {
    case "groups": return json(await tallyGroups(ctx, b));
    case "ledgers": return json(await tallyLedgers(ctx, b));
    case "items": return json(await tallyItems(ctx, b));
    case "vouchers": return json(await tallyVouchers(ctx, b));
    case "finish": return json(await finishTallyVouchers(ctx, b));
    case "balances": return json(await tallyBalances(ctx, b));
  }
});
