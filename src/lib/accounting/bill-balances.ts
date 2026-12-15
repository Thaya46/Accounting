import { dec } from "@/lib/money";

type Allocation = {
  id: string; refNo: string; type: string; amount: { toString(): string }; dueDate: Date | null;
  transaction: { date: Date; status: string; reversalEntry: { date: Date } | null };
};

/** Rebuild balances from dated vouchers so later receipts and reversals do not alter earlier reports. */
export function openBills(rows: Allocation[], asOf: Date) {
  const effective = rows.filter(({ transaction: t }) =>
    ["POSTED", "REVERSED"].includes(t.status) && t.date <= asOf && (!t.reversalEntry || t.reversalEntry.date > asOf));
  const payments = new Map<string, ReturnType<typeof dec>>();
  for (const row of effective.filter(r => r.type === "AGST_REF")) {
    payments.set(row.refNo, dec(payments.get(row.refNo)).plus(row.amount.toString()));
  }
  return effective.filter(r => r.type === "NEW_REF").map(row => ({
    ...row, pending: dec(row.amount).minus(dec(payments.get(row.refNo))),
  })).filter(row => row.pending.gt(0));
}

export const billTransaction = { select: { date: true, status: true, reversalEntry: { select: { date: true } } } } as const;
