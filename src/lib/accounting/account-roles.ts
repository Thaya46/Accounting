/**
 * What an account can be used for when recording money movements. One rule set
 * shared by server validation, the AI parser, the assistant and the forms, so an
 * account added in the chart of accounts shows up everywhere the same way.
 * Pure and dependency-free: safe to import in the browser.
 */
export type AccountLike = { name?: string; type: string; subtype?: string | null };

/** Subtypes that pay or receive money directly (including "on credit"). */
export const PAYMENT_SUBTYPES = ["BANK", "CASH", "CREDIT_CARD", "RECEIVABLE", "PAYABLE", "WALLET"] as const;
/** Subtypes where money actually sits; transfers move money between these. */
export const MONEY_SUBTYPES = ["BANK", "CASH", "WALLET", "CREDIT_CARD"] as const;

const has = (list: readonly string[], v: string | null | undefined) => Boolean(v) && list.includes(v!);

/**
 * Can be the paying / receiving side of an entry: a payment subtype, or an asset
 * account saved without a subtype (a new bank or wallet added with "None").
 */
export function isPaymentAccount(a: AccountLike): boolean {
  return a.subtype ? has(PAYMENT_SUBTYPES, a.subtype) : a.type === "ASSET";
}

/** Bank, cash, wallet or card — or an asset saved without a subtype. */
export function isMoneyAccount(a: AccountLike): boolean {
  return a.subtype ? has(MONEY_SUBTYPES, a.subtype) : a.type === "ASSET";
}

/** A fixed asset ledger: land, buildings, plant, vehicles, computers. */
export const isFixedAsset = (a: AccountLike) => a.type === "ASSET" && a.subtype === "FIXED_ASSET";

/** What a document's lines can be booked to: income on a sale; an expense, or a fixed asset, on a supplier's bill. */
export const isBillLedger = (a: AccountLike, sale: boolean) => (sale ? a.type === "INCOME" : a.type === "EXPENSE" || isFixedAsset(a));

/** Looks like a bank account: the Bank subtype, or an untyped asset named "… bank". */
export function isBankLike(a: AccountLike): boolean {
  return a.subtype === "BANK" || (!a.subtype && a.type === "ASSET" && /\bbank\b/i.test(a.name ?? ""));
}

/** A loan the business repays in EMIs: a liability with the Loan subtype, or one named "… loan". */
export function isLoanAccount(a: AccountLike): boolean {
  if (a.type !== "LIABILITY") return false;
  if (a.subtype === "LOAN") return true;
  return !has(PAYMENT_SUBTYPES, a.subtype) && a.subtype !== "TAX" && /\bloans?\b/i.test(a.name ?? "");
}

/** An expense account meant for interest or finance costs. */
export function isInterestExpenseAccount(a: AccountLike): boolean {
  return a.type === "EXPENSE" && /\binterest\b|finance (cost|charge)/i.test(a.name ?? "");
}

/**
 * The expense account an EMI's interest should go to: an interest account named
 * after the loan ("Car Loan Interest"), else the only/first interest account.
 */
export function pickInterestAccount<T extends AccountLike>(accounts: T[], loan?: AccountLike | null): T | null {
  const interest = accounts.filter(isInterestExpenseAccount);
  if (!interest.length) return null;
  const loanWords = (loan?.name ?? "")
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2 && !["loan", "loans", "payable", "account"].includes(w));
  return interest.find((a) => loanWords.some((w) => (a.name ?? "").toLowerCase().includes(w))) ?? interest[0];
}
