"use client";

import Link from "next/link";
import { isInterestExpenseAccount, isLoanAccount, pickInterestAccount } from "@/lib/accounting/account-roles";
import { emiPart, emiTotal } from "@/lib/accounting/loan-emi";
import { dec, formatMoney } from "@/lib/money";
import type { AccountOption } from "@/lib/transactions/types";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { AccountSelect } from "./form-parts";

export type LoanEmiValue = { loanAccountId: string; principal: string; interest: string; interestAccountId: string };
export type LoanEmiErrors = Partial<Record<keyof LoanEmiValue, string | undefined>>;

/**
 * Loan EMI inputs: which loan, the principal and interest parts, and the expense
 * account for the interest. Renders form fields straight into the parent grid.
 */
export function LoanEmiFields({
  workspaceId,
  accounts,
  value,
  onChange,
  currency,
  errors = {},
  idPrefix = "emi",
}: {
  workspaceId: string;
  accounts: AccountOption[];
  value: LoanEmiValue;
  onChange: (patch: Partial<LoanEmiValue>) => void;
  currency: string;
  errors?: LoanEmiErrors;
  idPrefix?: string;
}) {
  const loans = accounts.filter(isLoanAccount);
  const expense = accounts.filter((a) => a.type === "EXPENSE");
  const interestAccounts = expense.filter(isInterestExpenseAccount);
  const total = emiTotal(value.principal, value.interest);
  const interest = emiPart(value.interest);
  const needsInterestAccount = interest !== null && dec(interest).gt(0);

  const chooseLoan = (id: string) => {
    const loan = accounts.find((a) => a.id === id) ?? null;
    onChange({ loanAccountId: id, ...(value.interestAccountId ? {} : { interestAccountId: pickInterestAccount(accounts, loan)?.id ?? "" }) });
  };

  return (
    <>
      <FormField
        label="Loan"
        htmlFor={`${idPrefix}-loan`}
        required
        error={errors.loanAccountId}
        hint={
          loans.length ? (
            "The loan balance goes down by the principal."
          ) : (
            <>
              No loan account yet —{" "}
              <Link href={`/w/${workspaceId}/accounts`} className="underline">
                add one in Chart of Accounts
              </Link>{" "}
              (type Liability, subtype Loan).
            </>
          )
        }
      >
        <AccountSelect
          id={`${idPrefix}-loan`}
          groups={[{ label: "Loans", items: loans }]}
          value={value.loanAccountId}
          onChange={chooseLoan}
          placeholder="Choose the loan…"
          invalid={Boolean(errors.loanAccountId)}
        />
      </FormField>

      <FormField label="Principal" htmlFor={`${idPrefix}-principal`} required error={errors.principal} hint={total && dec(total).gt(0) ? `Total EMI ${formatMoney(total, currency, { decimals: true })}` : "Part of the EMI that repays the loan"}>
        <Input
          id={`${idPrefix}-principal`}
          inputMode="decimal"
          placeholder="0.00"
          value={value.principal}
          onChange={(e) => onChange({ principal: e.target.value })}
          className="tabular"
          aria-invalid={Boolean(errors.principal) || undefined}
        />
      </FormField>

      <FormField label="Interest" htmlFor={`${idPrefix}-interest`} required error={errors.interest} hint="Part of the EMI that is interest (0 if none)">
        <Input
          id={`${idPrefix}-interest`}
          inputMode="decimal"
          placeholder="0.00"
          value={value.interest}
          onChange={(e) => onChange({ interest: e.target.value })}
          className="tabular"
          aria-invalid={Boolean(errors.interest) || undefined}
        />
      </FormField>

      {needsInterestAccount && (
        <FormField
          label="Interest expense account"
          htmlFor={`${idPrefix}-interest-account`}
          required
          error={errors.interestAccountId}
          hint={interestAccounts.length ? "Where the interest is booked as a cost." : "Tip: add an “Interest on Loan” expense account in Chart of Accounts."}
        >
          <AccountSelect
            id={`${idPrefix}-interest-account`}
            groups={[
              { label: "Interest accounts", items: interestAccounts },
              { label: "Other expense accounts", items: expense.filter((a) => !isInterestExpenseAccount(a)) },
            ].filter((g) => g.items.length)}
            value={value.interestAccountId}
            onChange={(v) => onChange({ interestAccountId: v })}
            placeholder="Choose an expense account…"
            invalid={Boolean(errors.interestAccountId)}
          />
        </FormField>
      )}
    </>
  );
}
