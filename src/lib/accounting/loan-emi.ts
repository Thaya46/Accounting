/**
 * A loan EMI split into principal and interest, recorded as one journal entry:
 *   Dr  Loan account         principal   (the loan balance goes down)
 *   Dr  Interest expense     interest    (the cost of borrowing)
 *   Cr  Paying account       total       (money leaves the bank / cash)
 * Shared by the assistant, the manual form and the sentence review so every
 * screen books an EMI the same way. Pure: safe in the browser.
 */
import { dec, money2 } from "@/lib/money";

export type LoanEmiParts = {
  loanAccountId: string;
  principal: string;
  interest: string;
  interestAccountId?: string | null;
  fromAccountId: string;
};

export type LoanEmiLine = { accountId: string; debit: string; credit: string; description: string };

/** "18,000" / "" / "0" → a non-negative amount, or null when it isn't a valid amount. */
export function emiPart(v: string | null | undefined): string | null {
  const s = (v ?? "").replace(/[,\s₹$€£]/g, "").trim();
  if (!s) return "0.00";
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return money2(s);
}

export function emiTotal(principal: string | null | undefined, interest: string | null | undefined): string | null {
  const p = emiPart(principal);
  const i = emiPart(interest);
  if (p === null || i === null) return null;
  return money2(dec(p).plus(dec(i)));
}

/** Journal lines for the EMI; a zero principal or interest part is left out. */
export function loanEmiLines(p: LoanEmiParts): LoanEmiLine[] {
  const principal = dec(emiPart(p.principal) ?? "0");
  const interest = dec(emiPart(p.interest) ?? "0");
  const lines: LoanEmiLine[] = [];
  if (principal.gt(0)) lines.push({ accountId: p.loanAccountId, debit: money2(principal), credit: "0.00", description: "Principal" });
  if (interest.gt(0)) lines.push({ accountId: p.interestAccountId ?? "", debit: money2(interest), credit: "0.00", description: "Interest" });
  lines.push({ accountId: p.fromAccountId, debit: "0.00", credit: money2(principal.plus(interest)), description: "EMI paid" });
  return lines;
}

/** What still needs filling before the EMI can be saved (empty = ready). */
export function loanEmiProblems(p: Partial<LoanEmiParts>): Partial<Record<"loanAccountId" | "principal" | "interest" | "interestAccountId" | "fromAccountId", string>> {
  const problems: ReturnType<typeof loanEmiProblems> = {};
  const principal = emiPart(p.principal);
  const interest = emiPart(p.interest);
  if (!p.loanAccountId) problems.loanAccountId = "Choose the loan this EMI is for.";
  if (principal === null) problems.principal = "Enter the principal (max 2 decimals).";
  if (interest === null) problems.interest = "Enter the interest (max 2 decimals).";
  if (principal !== null && interest !== null && dec(principal).plus(dec(interest)).lte(0)) problems.principal = "Enter the principal and/or the interest.";
  if (interest !== null && dec(interest).gt(0) && !p.interestAccountId) problems.interestAccountId = "Choose the expense account for the interest.";
  if (!p.fromAccountId) problems.fromAccountId = "Choose the account the EMI was paid from.";
  return problems;
}

/** "EMI – HDFC Car Loan (Oct 2026)" */
export function loanEmiDescription(loanName: string | null | undefined, date: string | null | undefined): string {
  const month = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }) : "";
  return `EMI${loanName ? ` – ${loanName}` : ""}${month ? ` (${month})` : ""}`;
}
