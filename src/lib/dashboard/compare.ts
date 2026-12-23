/** Setting last year's figures beside this year's. Pure functions, used by the report tables and their CSV files. */
import { dec, money2 } from "@/lib/money";

export type Beside<T> = { row: T; now: string; before: string };

/** One row for every ledger in either year: this year's order first, then those only in last year's. */
export function beside<T extends { id: string; amount: string }>(now: T[], before: T[] | null | undefined): Beside<T>[] {
  const old = new Map((before ?? []).map((r) => [r.id, r]));
  const current = new Set(now.map((r) => r.id));
  return [
    ...now.map((row) => ({ row, now: row.amount, before: old.get(row.id)?.amount ?? "0.00" })),
    ...(before ?? []).filter((r) => !current.has(r.id)).map((row) => ({ row, now: "0.00", before: row.amount })),
  ];
}

/** The figures of a row: this year alone, or this year, last year and the change. */
export const yearCells = (compared: boolean, now: string, before: string | null | undefined): string[] =>
  compared ? [now, before ?? "0.00", money2(dec(now).minus(before ?? 0))] : [now];
