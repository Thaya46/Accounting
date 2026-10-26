import { describe, expect, it } from "vitest";
import { isLoanAccount, isMoneyAccount, isPaymentAccount, pickInterestAccount } from "@/lib/accounting/account-roles";
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES } from "@/lib/accounting/coa-template";
import { emiTotal, loanEmiDescription, loanEmiLines, loanEmiProblems } from "@/lib/accounting/loan-emi";
import { validateJournalLines } from "@/lib/accounting/journal";
import { matchLedgerAccount, matchLoanAccount, matchPaymentAccount, parseLoanEmi, parseTransactionText, toTransactionDraft, type ParseContext } from "@/lib/ai/parser";
import { interpret, nextStep, question, stepsFor, summary, toTransactionInput, type AssistantContext, type Draft } from "@/components/assistant/flow";

/** The default chart of accounts plus accounts a user added later, some saved with subtype "None". */
function context(): ParseContext {
  const added = [
    { code: "BANK-HDFC", name: "HDFC Bank", type: "ASSET", subtype: "BANK" },
    { code: "ICICI", name: "ICICI Bank", type: "ASSET", subtype: null }, // added with Subtype: None
    { code: "CAR-LOAN", name: "HDFC Car Loan", type: "LIABILITY", subtype: null }, // a loan saved without the Loan subtype
    { code: "DONATIONS", name: "Donations", type: "EXPENSE", subtype: null }, // expense account without a category
    { code: "CAR-INT", name: "Car Loan Interest", type: "EXPENSE", subtype: null },
  ];
  const accounts = [...DEFAULT_ACCOUNTS.map((a) => ({ ...a, subtype: a.subtype ?? null })), ...added].map((a) => ({
    id: a.code,
    code: a.code,
    name: a.name,
    type: a.type as string,
    subtype: a.subtype,
    bankName: null,
  }));
  return {
    today: "2026-10-15",
    currency: "INR",
    accounts,
    categories: DEFAULT_CATEGORIES.map((c, i) => ({ id: `cat-${i}`, name: c.name, kind: c.kind, accountId: c.accountCode, keywords: c.keywords })),
    customers: [],
    vendors: ["Tata Power"],
  };
}

const ctx = context();
const assistant: AssistantContext = { ...ctx, workspaceName: "Test Co", customers: [], vendors: ["Tata Power"], canPost: true, approval: { required: false, threshold: null } };

function run(answers: string[], start: Draft = {}): Draft {
  let d = start;
  for (const a of answers) {
    const step = nextStep(d);
    const r = interpret(step, a, d, assistant);
    if (!r.ok) throw new Error(`${step}: ${r.retry}`);
    d = { ...d, ...r.patch };
  }
  return d;
}

describe("account roles", () => {
  it("treats an asset saved without a subtype as a place money sits", () => {
    expect(isPaymentAccount({ name: "ICICI Bank", type: "ASSET", subtype: null })).toBe(true);
    expect(isMoneyAccount({ name: "ICICI Bank", type: "ASSET", subtype: null })).toBe(true);
    expect(isPaymentAccount({ name: "Office Equipment", type: "ASSET", subtype: "FIXED_ASSET" })).toBe(false);
    expect(isPaymentAccount({ name: "Accounts Payable", type: "LIABILITY", subtype: "PAYABLE" })).toBe(true);
    expect(isMoneyAccount({ name: "Accounts Payable", type: "LIABILITY", subtype: "PAYABLE" })).toBe(false);
  });

  it("recognises loans by subtype or by name", () => {
    expect(isLoanAccount({ name: "Loans Payable", type: "LIABILITY", subtype: "LOAN" })).toBe(true);
    expect(isLoanAccount({ name: "HDFC Car Loan", type: "LIABILITY", subtype: null })).toBe(true);
    expect(isLoanAccount({ name: "Company Credit Card", type: "LIABILITY", subtype: "CREDIT_CARD" })).toBe(false);
    expect(isLoanAccount({ name: "Loan to staff", type: "ASSET", subtype: null })).toBe(false);
  });

  it("books interest to the account named after the loan", () => {
    expect(pickInterestAccount(ctx.accounts, { name: "HDFC Car Loan", type: "LIABILITY" })?.name).toBe("Car Loan Interest");
    expect(pickInterestAccount(ctx.accounts, { name: "Loans Payable", type: "LIABILITY" })?.name).toBe("Interest on Loans");
  });
});

describe("loan EMI journal", () => {
  it("splits principal to the loan and interest to expense, paid from the bank", () => {
    const lines = loanEmiLines({ loanAccountId: "CAR-LOAN", principal: "18,000", interest: "7000", interestAccountId: "CAR-INT", fromAccountId: "BANK-HDFC" });
    expect(lines).toEqual([
      { accountId: "CAR-LOAN", debit: "18000.00", credit: "0.00", description: "Principal" },
      { accountId: "CAR-INT", debit: "7000.00", credit: "0.00", description: "Interest" },
      { accountId: "BANK-HDFC", debit: "0.00", credit: "25000.00", description: "EMI paid" },
    ]);
    expect(validateJournalLines(lines).ok).toBe(true);
  });

  it("leaves out a zero part and checks what is missing", () => {
    const lines = loanEmiLines({ loanAccountId: "L", principal: "5000", interest: "0", fromAccountId: "B" });
    expect(lines).toHaveLength(2);
    expect(validateJournalLines(lines).ok).toBe(true);
    expect(emiTotal("18000", "7000.5")).toBe("25000.50");
    expect(loanEmiProblems({ principal: "0", interest: "0" })).toMatchObject({ loanAccountId: expect.any(String), principal: expect.any(String), fromAccountId: expect.any(String) });
    expect(loanEmiProblems({ loanAccountId: "L", principal: "100", interest: "50", fromAccountId: "B" })).toEqual({ interestAccountId: "Choose the expense account for the interest." });
    expect(loanEmiDescription("HDFC Car Loan", "2026-10-05")).toBe("EMI – HDFC Car Loan (Oct 2026)");
  });
});

describe("new accounts in sentence mode", () => {
  it("pays from a bank account saved without a subtype", () => {
    const p = parseTransactionText("Paid 1,500 for petrol from ICICI", ctx);
    expect(p.paymentAccountName).toBe("ICICI Bank");
    expect(matchPaymentAccount("icici", ctx.accounts)?.name).toBe("ICICI Bank");
  });

  it("uses an expense account that has no category yet", () => {
    const p = parseTransactionText("Paid 2,000 for donations by cash", ctx);
    expect(p.categoryId).toBeNull();
    expect(p.ledgerAccountName).toBe("Donations");
    expect(p.missing).not.toContain("category");
    expect(toTransactionDraft(p)).toMatchObject({ type: "EXPENSE", debitAccountId: "DONATIONS" });
    expect(matchLedgerAccount("donations", ctx.accounts, "EXPENSE")?.name).toBe("Donations");
  });

  it("reads a loan EMI with principal and interest", () => {
    const loan = parseLoanEmi("Paid HDFC car loan EMI 25,000 - principal 18,000 and interest 7,000 from ICICI", ctx);
    expect(loan).toMatchObject({
      loanAccountName: "HDFC Car Loan",
      principal: "18000.00",
      interest: "7000.00",
      total: "25000.00",
      interestAccountName: "Car Loan Interest",
      paymentAccountName: "ICICI Bank",
    });
  });

  it("derives the missing part from the EMI total", () => {
    expect(parseLoanEmi("EMI of 25000 for car loan, principal 18000, paid from HDFC Bank", ctx)).toMatchObject({ principal: "18000.00", interest: "7000.00", paymentAccountName: "HDFC Bank" });
    expect(parseLoanEmi("Received a loan of 5 lakh into HDFC Bank", ctx)).toBeNull();
    expect(parseLoanEmi("Paid 2500 for electricity", ctx)).toBeNull();
    expect(matchLoanAccount("the car loan", ctx.accounts)?.name).toBe("HDFC Car Loan");
  });
});

describe("new accounts and loans in interactive mode", () => {
  it("offers and accepts a bank account saved without a subtype", () => {
    expect(question("account", { type: "EXPENSE" }, assistant).chips.map((c) => c.label)).toContain("ICICI Bank");
    const d = run(["expense", "500", "today", "fuel", "ICICI", "skip", "skip"]);
    expect(toTransactionInput(d, assistant)).toMatchObject({ type: "EXPENSE", creditAccountId: "ICICI" });
  });

  it("offers an expense account without a category and posts straight to it", () => {
    expect(question("category", { type: "EXPENSE" }, assistant).chips.map((c) => c.label)).toContain("Donations");
    const d = run(["expense", "2000", "today", "Donations", "cash", "skip", "skip"]);
    expect(summary(d, assistant)).toContain("for Donations");
    const input = toTransactionInput(d, assistant);
    expect(input).toMatchObject({ type: "EXPENSE", debitAccountId: "DONATIONS", creditAccountId: "CASH" });
    expect(input).not.toHaveProperty("categoryId");
  });

  it("asks for principal and interest on a loan EMI and saves one balanced journal", () => {
    expect(question("type", {}, assistant).chips.map((c) => c.label)).toContain("Loan EMI");
    const asked: string[] = [];
    let d: Draft = {};
    for (const a of ["loan emi", "HDFC car loan", "18000", "7000", "yesterday", "HDFC Bank", "skip"]) {
      const step = nextStep(d);
      asked.push(step);
      const r = interpret(step, a, d, assistant);
      expect(r.ok, `${step} should accept "${a}"`).toBe(true);
      if (r.ok) d = { ...d, ...r.patch };
    }
    // The interest account is filled in automatically (Car Loan Interest), so it isn't asked.
    expect(asked).toEqual(["type", "loanAccount", "principal", "interest", "date", "account", "description"]);
    expect(nextStep(d)).toBe("confirm");
    expect(d).toMatchObject({ type: "LOAN", loanAccountId: "CAR-LOAN", principal: "18000.00", interest: "7000.00", amount: "25000.00", interestAccountId: "CAR-INT", fromAccountId: "BANK-HDFC" });
    expect(d.description).toBe("EMI – HDFC Car Loan (Oct 2026)");
    expect(summary(d, assistant)).toBe("A loan EMI of ₹25,000 on 14 Oct 2026 for HDFC Car Loan: ₹18,000 principal and ₹7,000 interest, paid from HDFC Bank.");
    const input = toTransactionInput(d, assistant);
    expect(input).toMatchObject({ type: "JOURNAL", date: "2026-10-14", amount: "25000.00" });
    expect(validateJournalLines((input as { lines: ReturnType<typeof loanEmiLines> }).lines).ok).toBe(true);
  });

  it("skips the interest account when there is no interest", () => {
    const d = run(["emi", "Loans Payable", "10000", "no interest", "today", "cash", "skip"]);
    expect(stepsFor(d)).not.toContain("interestAccount");
    const input = toTransactionInput(d, assistant);
    expect((input as { lines: unknown[] }).lines).toHaveLength(2);
  });

  it("fills a loan EMI from one full sentence", () => {
    const r = interpret("type", "Paid car loan EMI, principal 18000 and interest 7000 from ICICI yesterday", {}, assistant);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.patch).toMatchObject({ type: "LOAN", loanAccountId: "CAR-LOAN", principal: "18000.00", interest: "7000.00", fromAccountId: "ICICI", date: "2026-10-14" });
      expect(nextStep(r.patch)).toBe("description");
    }
  });

  it("refuses a zero EMI", () => {
    const r = interpret("interest", "0", { type: "LOAN", loanAccountId: "CAR-LOAN", principal: "0.00" }, assistant);
    expect(r.ok).toBe(false);
  });
});
