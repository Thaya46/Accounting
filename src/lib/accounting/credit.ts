/**
 * Customer credit: what a party owes now (its ledger balance) against the
 * limit set on its ledger.
 */
import type { Tx } from "@/lib/db";
import { dec, type Decimal } from "@/lib/money";

/** Debit less credit on a ledger: what a customer owes us (negative: we owe them). */
export async function partyBalance(db: Tx, workspaceId: string, accountId: string): Promise<Decimal> {
  const agg = await db.journalLine.aggregate({ where: { workspaceId, accountId }, _sum: { debit: true, credit: true } });
  return dec(agg._sum.debit ?? 0).minus(dec(agg._sum.credit ?? 0));
}

/** Balances of many ledgers at once, for forms that warn before saving. */
export async function partyBalances(db: Tx, workspaceId: string, accountIds: string[]): Promise<Map<string, string>> {
  if (!accountIds.length) return new Map();
  const rows = await db.journalLine.groupBy({ by: ["accountId"], where: { workspaceId, accountId: { in: accountIds } }, _sum: { debit: true, credit: true } });
  return new Map(rows.map((r) => [r.accountId, dec(r._sum.debit ?? 0).minus(dec(r._sum.credit ?? 0)).toFixed(2)]));
}
