import { Prisma } from "@prisma/client";

/**
 * Lists of ledger entries show an altered voucher as it is now. The entry of an earlier version and the
 * entry that cancelled it are on the same date and net to nothing, so totals and balances are the same
 * either way; the voucher's history shows them.
 */
export const CURRENT_ENTRY = { supersededIn: { is: null }, cancelledIn: { is: null } } satisfies Prisma.JournalEntryWhereInput;

/** The same, for raw SQL over journal_entries under the given alias. */
export const currentEntrySql = (alias: string) =>
  Prisma.sql`NOT EXISTS (SELECT 1 FROM transaction_versions tv WHERE tv."journalEntryId" = ${Prisma.raw(alias)}."id" OR tv."cancelEntryId" = ${Prisma.raw(alias)}."id")`;
