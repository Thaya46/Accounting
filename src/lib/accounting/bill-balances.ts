import { dec } from "@/lib/money";

type Allocation = {
  id: string; refNo: string; type: string; amount: { toString(): string }; dueDate: Date | null;
  /** Opening bills have no voucher: the day they were made, and the opening date they count from. */
  billDate?: Date | null; openingDate?: Date | null;
  transaction: { date: Date; status: string; reversalEntry: { date: Date } | null } | null;
};

/** The day a bill was made: an opening bill's own date, or its voucher's. */
export const billDay = (b: Pick<Allocation, "billDate" | "openingDate" | "transaction">) => b.billDate ?? b.transaction?.date ?? b.openingDate!;

/**
 * Rebuild balances from dated vouchers so later receipts and reversals do not alter earlier reports.
 * Takes one ledger's rows. Bills sharing a number (numbering that restarts each year) are settled oldest first.
 */
export function openBills<A extends Allocation>(rows: A[], asOf: Date) {
  const effective = rows.filter(({ transaction: t, openingDate }) => t
    ? ["POSTED", "REVERSED"].includes(t.status) && t.date <= asOf && (!t.reversalEntry || t.reversalEntry.date > asOf)
    : Boolean(openingDate && openingDate <= asOf));
  const payments = new Map<string, ReturnType<typeof dec>>();
  for (const row of effective.filter(r => r.type === "AGST_REF")) {
    payments.set(row.refNo, dec(payments.get(row.refNo)).plus(row.amount.toString()));
  }
  return effective.filter(r => r.type === "NEW_REF")
    .map(row => ({ ...row, date: billDay(row) }))
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map(row => {
      const amount = dec(row.amount.toString());
      const paid = dec(payments.get(row.refNo));
      const used = paid.lt(amount) ? paid : amount;
      payments.set(row.refNo, paid.minus(used));
      return { ...row, pending: amount.minus(used) };
    })
    .filter(row => row.pending.gt(0));
}

export const billTransaction = { select: { date: true, status: true, reversalEntry: { select: { date: true } } } } as const;

export type BillShare = { ref: string; amount: string };

/** Bill numbers as one short text for a voucher's reference: "INV-1, INV-2 and 3 more". */
export function joinRefs(refs: string[], max = 100) {
  for (let n = refs.length; n > 1; n--) {
    const rest = refs.length - n;
    const text = refs.slice(0, n).join(", ") + (rest ? ` and ${rest} more` : "");
    if (text.length <= max) return text;
  }
  return refs.length > 1 ? `${refs[0].slice(0, max - 12)} and ${refs.length - 1} more` : (refs[0] ?? "").slice(0, max);
}

/** Bills named more than once in a receipt are one share. */
export function mergeShares(bills: BillShare[]): BillShare[] {
  const out = new Map<string, ReturnType<typeof dec>>();
  for (const b of bills) out.set(b.ref, dec(out.get(b.ref)).plus(b.amount));
  return [...out].map(([ref, amount]) => ({ ref, amount: amount.toFixed(2) }));
}

/** The bills picked in a form (see BillPicker): a number and an amount each. */
export function readShares(data: FormData): BillShare[] {
  const amounts = data.getAll("billAmount").map(String);
  return data.getAll("billRef").map((ref, i) => ({ ref: String(ref).trim(), amount: (amounts[i] ?? "").replace(/,/g, "").trim() })).filter((b) => b.ref);
}
