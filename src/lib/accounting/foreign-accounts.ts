/**
 * Bank and cash accounts kept in a foreign currency (a USD account, an EUR wallet…).
 *
 * The ledger stays in the workspace's currency, like every other account. Each line on
 * such an account also carries its amount in the account's own currency, so the account
 * has a balance in both: what the bank statement says, and what it is booked at. A
 * month-end revaluation brings the booked value to the closing rate.
 */
import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { parseISODate } from "@/lib/dates";
import { dec, type Decimal } from "@/lib/money";
import { CASH_SUBTYPES } from "./coa-template";

/** Currencies an account can be kept in (ISO 4217 code). */
export const CURRENCY_RE = /^[A-Z]{3}$/;

/** Only bank, cash and wallet accounts can be kept in a foreign currency. */
export function canHoldForeignCurrency(a: { type: string; subtype: string | null }) {
  return a.type === "ASSET" && Boolean(a.subtype) && (CASH_SUBTYPES as readonly string[]).includes(a.subtype!);
}

export type ForeignBalance = { accountId: string; currency: string; foreign: Decimal; base: Decimal };

/** Each foreign-currency account's balance in its currency and in the base currency, as at a date (all dates when none). */
export async function foreignBalances(workspaceId: string, asOf?: string, db: Tx | typeof prisma = prisma): Promise<Map<string, ForeignBalance>> {
  const at = asOf ? parseISODate(asOf) : null;
  const rows = await db.$queryRaw<{ accountId: string; currency: string; foreign: Prisma.Decimal | null; base: Prisma.Decimal | null }[]>`
    SELECT a.id AS "accountId", a.currency,
      SUM(CASE WHEN l.debit > 0 THEN COALESCE(l."foreignAmount", 0) ELSE -COALESCE(l."foreignAmount", 0) END) AS foreign,
      SUM(l.debit - l.credit) AS base
    FROM accounts a
    LEFT JOIN journal_lines l ON l."accountId" = a.id
    LEFT JOIN journal_entries e ON e.id = l."journalEntryId"
    WHERE a."workspaceId" = ${workspaceId} AND a.currency IS NOT NULL
      AND (l.id IS NULL OR ${at}::date IS NULL OR e.date <= ${at}::date)
    GROUP BY a.id, a.currency`;
  return new Map(rows.map((r) => [r.accountId, { accountId: r.accountId, currency: r.currency, foreign: dec(r.foreign ?? 0), base: dec(r.base ?? 0) }]));
}
