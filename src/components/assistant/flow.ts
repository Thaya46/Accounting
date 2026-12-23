/**
 * Interactive-mode conversation logic (pure, runs in the browser): which
 * question comes next, what to ask, and how to understand each answer. Answers
 * that can't be understood produce a gentle retry — never a guess.
 */
import { isLoanAccount, isMoneyAccount, isPaymentAccount, isInterestExpenseAccount, pickInterestAccount } from "@/lib/accounting/account-roles";
import { loanEmiDescription, loanEmiLines } from "@/lib/accounting/loan-emi";
import {
  descriptionFromAnswer,
  extractAmounts,
  extractDate,
  isLoanRepaymentText,
  isSkipAnswer,
  matchCategory,
  generalCategory,
  matchService,
  matchLedgerAccount,
  matchLoanAccount,
  matchPaymentAccount,
  parseLoanEmi,
  parseSpokenAmount,
  parseTransactionText,
  parseTypeAnswer,
  wordsToNumber,
  type ParseContextAccount,
  type ParseContextCategory,
  type ParsedType,
} from "@/lib/ai/parser";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney, money2 } from "@/lib/money";

export type AssistantContext = {
  today: string;
  currency: string;
  workspaceName: string;
  /** All active accounts; each question picks the ones that fit. */
  accounts: ParseContextAccount[];
  categories: ParseContextCategory[];
  customers: string[];
  vendors: string[];
  canPost: boolean;
  approval: { required: boolean; threshold: string | null };
};

/** "LOAN" is an EMI split into principal and interest, saved as one journal. */
export type EntryType = ParsedType | "LOAN";

export type Draft = {
  type?: EntryType;
  /** Income / expense / transfer amount; for a loan EMI, principal + interest. */
  amount?: string;
  date?: string;
  categoryId?: string;
  /** An expense / income ledger account chosen directly (e.g. one without a category). */
  ledgerAccountId?: string;
  fromAccountId?: string;
  toAccountId?: string;
  /** undefined = not asked yet, null = skipped */
  counterparty?: string | null;
  description?: string;
  suggestedDescription?: string;
  loanAccountId?: string;
  principal?: string;
  interest?: string;
  interestAccountId?: string;
};

export type StepId =
  | "type"
  | "loanAccount"
  | "principal"
  | "interest"
  | "interestAccount"
  | "amount"
  | "date"
  | "category"
  | "account"
  | "toAccount"
  | "counterparty"
  | "description"
  | "confirm";

export type Chip = { label: string; value: string };

export const EDITABLE_FIELDS: { step: Exclude<StepId, "confirm">; label: string }[] = [
  { step: "type", label: "Type" },
  { step: "loanAccount", label: "Loan" },
  { step: "principal", label: "Principal" },
  { step: "interest", label: "Interest" },
  { step: "interestAccount", label: "Interest account" },
  { step: "amount", label: "Amount" },
  { step: "date", label: "Date" },
  { step: "category", label: "Category" },
  { step: "account", label: "Account" },
  { step: "toAccount", label: "To account" },
  { step: "counterparty", label: "Customer / vendor" },
  { step: "description", label: "Description" },
];

const hasInterest = (d: Draft) => d.interest === undefined || dec(d.interest).gt(0);

export function stepsFor(d: Draft): StepId[] {
  if (d.type === "TRANSFER") return ["type", "amount", "date", "account", "toAccount", "description", "confirm"];
  if (d.type === "LOAN") {
    return ["type", "loanAccount", "principal", "interest", ...(hasInterest(d) ? (["interestAccount"] as const) : []), "date", "account", "description", "confirm"];
  }
  return ["type", "amount", "date", "category", "account", "counterparty", "description", "confirm"];
}

function isAnswered(step: StepId, d: Draft): boolean {
  switch (step) {
    case "type":
      return Boolean(d.type);
    case "loanAccount":
      return Boolean(d.loanAccountId);
    case "principal":
      return d.principal !== undefined;
    case "interest":
      return d.interest !== undefined;
    case "interestAccount":
      return Boolean(d.interestAccountId) || !hasInterest(d);
    case "amount":
      return Boolean(d.amount);
    case "date":
      return Boolean(d.date);
    case "category":
      return Boolean(d.categoryId || d.ledgerAccountId);
    case "account":
      return Boolean(d.fromAccountId);
    case "toAccount":
      return Boolean(d.toAccountId);
    case "counterparty":
      return d.counterparty !== undefined;
    case "description":
      return Boolean(d.description);
    case "confirm":
      return false;
  }
}

export function nextStep(d: Draft): StepId {
  return stepsFor(d).find((s) => !isAnswered(s, d)) ?? "confirm";
}

export function progress(d: Draft) {
  const steps = stepsFor(d).filter((s) => s !== "confirm");
  const done = steps.filter((s) => isAnswered(s, d)).length;
  return { done, total: steps.length };
}

/** Clears a field (and anything that depends on it) so it is asked again. */
export function clearField(d: Draft, step: StepId): Draft {
  const next = { ...d };
  switch (step) {
    case "type":
      return { date: d.date, description: d.description, ...(d.type === "LOAN" ? {} : { amount: d.amount }) };
    case "loanAccount":
      delete next.loanAccountId;
      break;
    case "principal":
      delete next.principal;
      delete next.amount;
      break;
    case "interest":
      delete next.interest;
      delete next.amount;
      break;
    case "interestAccount":
      delete next.interestAccountId;
      break;
    case "amount":
      delete next.amount;
      break;
    case "date":
      delete next.date;
      break;
    case "category":
      delete next.categoryId;
      delete next.ledgerAccountId;
      break;
    case "account":
      delete next.fromAccountId;
      if (d.type === "TRANSFER") delete next.toAccountId;
      break;
    case "toAccount":
      delete next.toAccountId;
      break;
    case "counterparty":
      delete next.counterparty;
      break;
    case "description":
      delete next.description;
      break;
  }
  return next;
}

function accountsFor(step: "account" | "toAccount", d: Draft, ctx: AssistantContext) {
  return ctx.accounts.filter((a) => {
    if (step === "toAccount") return a.id !== d.fromAccountId && isMoneyAccount(a);
    if (!isPaymentAccount(a)) return false;
    if (d.type === "INCOME") return !["CREDIT_CARD", "PAYABLE"].includes(a.subtype ?? "");
    if (d.type === "EXPENSE") return a.subtype !== "RECEIVABLE";
    if (d.type === "LOAN") return !["RECEIVABLE", "PAYABLE"].includes(a.subtype ?? "");
    return isMoneyAccount(a);
  });
}

/** Expense / income ledger accounts for "what for": accounts without a category first (e.g. just added). */
function ledgerAccountsFor(kind: "INCOME" | "EXPENSE", ctx: AssistantContext) {
  const pool = ctx.accounts.filter((a) => a.type === kind);
  const uncategorised = pool.filter((a) => !ctx.categories.some((c) => c.accountId === a.id));
  return { pool, uncategorised };
}

/** Expense accounts for the interest part of an EMI, interest accounts first. */
function interestAccountsFor(ctx: AssistantContext) {
  const expense = ctx.accounts.filter((a) => a.type === "EXPENSE");
  return [...expense.filter(isInterestExpenseAccount), ...expense.filter((a) => !isInterestExpenseAccount(a))];
}

const accountName = (ctx: AssistantContext, id?: string) => ctx.accounts.find((a) => a.id === id)?.name ?? "";
const categoryName = (ctx: AssistantContext, id?: string) => ctx.categories.find((c) => c.id === id)?.name ?? "";
const purposeName = (ctx: AssistantContext, d: Draft) => categoryName(ctx, d.categoryId) || accountName(ctx, d.ledgerAccountId);
const money = (ctx: AssistantContext, v?: string) => (v ? formatMoney(v, ctx.currency) : "");

function suggestedDescription(d: Draft, ctx: AssistantContext) {
  if (d.type === "LOAN") return loanEmiDescription(accountName(ctx, d.loanAccountId), d.date);
  return d.suggestedDescription || purposeName(ctx, d) || (d.type === "TRANSFER" ? `Transfer to ${accountName(ctx, d.toAccountId)}` : "");
}

/** principal + interest once both are known. */
function loanTotal(principal?: string, interest?: string): string | undefined {
  if (principal === undefined || interest === undefined) return undefined;
  return money2(dec(principal).plus(dec(interest)));
}

export function question(step: StepId, d: Draft, ctx: AssistantContext): { text: string; chips: Chip[] } {
  const t = d.type;
  switch (step) {
    case "type":
      return {
        text: "Is this an income, an expense, a transfer between your accounts, or a loan EMI?",
        chips: [
          { label: "Expense", value: "expense" },
          { label: "Income", value: "income" },
          { label: "Transfer", value: "transfer" },
          { label: "Loan EMI", value: "loan emi" },
        ],
      };
    case "loanAccount": {
      const loans = ctx.accounts.filter(isLoanAccount);
      return { text: "Which loan is this EMI for?", chips: loans.map((a) => ({ label: a.name, value: a.name })) };
    }
    case "principal":
      return { text: "How much of this EMI is principal?", chips: [] };
    case "interest":
      return { text: "And how much is the interest?", chips: [{ label: "No interest", value: "no interest" }] };
    case "interestAccount": {
      const hasInterestAccount = ctx.accounts.some(isInterestExpenseAccount);
      return {
        text: hasInterestAccount
          ? "Which expense account should the interest go to?"
          : "Which expense account should the interest go to? Tip: add an “Interest on Loan” expense account in Chart of Accounts to use it every time.",
        chips: interestAccountsFor(ctx)
          .slice(0, 12)
          .map((a) => ({ label: a.name, value: a.name })),
      };
    }
    case "amount":
      return {
        text: t === "INCOME" ? "How much did you receive?" : t === "TRANSFER" ? "How much did you move?" : "How much did you spend?",
        chips: [],
      };
    case "date":
      return {
        text: t === "LOAN" ? "When was the EMI paid? You can say today, yesterday, or a date." : "When did it happen? You can say today, yesterday, or a date.",
        chips: [
          { label: "Today", value: "today" },
          { label: "Yesterday", value: "yesterday" },
          { label: "2 days ago", value: "2 days ago" },
        ],
      };
    case "category": {
      const kind = t === "INCOME" ? "INCOME" : "EXPENSE";
      const { uncategorised } = ledgerAccountsFor(kind, ctx);
      const options = [...uncategorised.map((a) => a.name), ...ctx.categories.filter((c) => c.kind === kind).map((c) => c.name)];
      return {
        text:
          kind === "INCOME"
            ? "What was this income for? For example services, sales or interest."
            : "What was it for? For example rent, electricity, fuel or salaries.",
        chips: [...new Set(options)].slice(0, 16).map((name) => ({ label: name, value: name })),
      };
    }
    case "account":
      return {
        text:
          t === "INCOME"
            ? "Which account received the money?"
            : t === "TRANSFER"
              ? "Which account did the money come from?"
              : t === "LOAN"
                ? "Which account did you pay the EMI from?"
                : "Which account did you pay from?",
        chips: accountsFor("account", d, ctx).map((a) => ({ label: a.name, value: a.name })),
      };
    case "toAccount":
      return { text: "And which account did it go to?", chips: accountsFor("toAccount", d, ctx).map((a) => ({ label: a.name, value: a.name })) };
    case "counterparty": {
      const known = (t === "INCOME" ? ctx.customers : ctx.vendors).slice(0, 4);
      return {
        text: t === "INCOME" ? "Who paid you? Say skip if you don't want to add a customer." : "Who did you pay? Say skip if you don't want to add a vendor.",
        chips: [{ label: "Skip", value: "skip" }, ...known.map((n) => ({ label: n, value: n }))],
      };
    }
    case "description": {
      const suggestion = suggestedDescription(d, ctx);
      return {
        text: suggestion ? `Last one: a short description. Say skip and I'll use "${suggestion}".` : "Last one: please give a short description.",
        chips: suggestion ? [{ label: `Use "${suggestion}"`, value: "skip" }] : [],
      };
    }
    case "confirm":
      return { text: `${summary(d, ctx)} Shall I save it?`, chips: [] };
  }
}

export type Interpretation = { ok: true; patch: Partial<Draft>; ack?: string } | { ok: false; retry: string };

const TYPE_ACK: Record<EntryType, string> = { EXPENSE: "Got it, an expense.", INCOME: "Great, an income.", TRANSFER: "Okay, a transfer.", LOAN: "Okay, a loan EMI." };

function titleCase(s: string) {
  return s
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/** One amount from a spoken or typed answer. `allowZero` accepts "zero" / "no interest". */
function readAmount(text: string, allowZero = false): { value: number } | { retry: string } {
  if (allowZero && /^\s*(0+(\.0+)?|zero|nil|none|no|nothing|no interest|no principal|not applicable)\s*[.!]?\s*$/i.test(text)) return { value: 0 };
  const spoken = parseSpokenAmount(text);
  if (spoken && "ambiguous" in spoken) return { retry: `I only heard “${spoken.text}”. Please say the full amount, for example fifteen thousand five hundred.` };
  if (spoken && "multiple" in spoken) return { retry: `I heard more than one number: ${spoken.multiple.join(" and ")}. Which one is the amount?` };
  if (spoken && "value" in spoken) {
    if (spoken.value > 1e11) return { retry: "That amount looks too large. Could you say it again?" };
    return { value: spoken.value };
  }
  const hits = extractAmounts(text);
  const marked = hits.filter((h) => h.marked);
  const pool = marked.length ? marked : hits;
  const values = [...new Set(pool.map((h) => h.value))];
  if (values.length > 1) return { retry: `I heard more than one amount: ${pool.map((h) => h.raw).join(" and ")}. Which one is it?` };
  const value = values[0] ?? wordsToNumber(text)?.value;
  if (!value || value <= 0) return { retry: "Sorry, I didn't catch the amount. Please say a number, like 2,500." };
  if (value > 1e11) return { retry: "That amount looks too large. Could you say it again?" };
  return { value };
}

/** "What for": a category, or an expense / income ledger account named directly. */
function matchPurpose(text: string, kind: "INCOME" | "EXPENSE", ctx: AssistantContext): { categoryId: string; name: string } | { ledgerAccountId: string; name: string } | null {
  const t = text.toLowerCase().trim();
  const categories = ctx.categories.filter((c) => c.kind === kind);
  const { pool } = ledgerAccountsFor(kind, ctx);
  const exactCategory = categories.find((c) => c.name.toLowerCase() === t);
  if (exactCategory) return { categoryId: exactCategory.id, name: exactCategory.name };
  const namedAccount = pool.find((a) => a.name.toLowerCase() === t) ?? pool.find((a) => t.includes(a.name.toLowerCase()));
  if (namedAccount) return { ledgerAccountId: namedAccount.id, name: namedAccount.name };
  const c = matchCategory(text, ctx.categories, kind);
  if (c) return { categoryId: c.id, name: c.name };
  const a = matchLedgerAccount(text, pool, kind);
  if (a) return { ledgerAccountId: a.id, name: a.name };
  const fallback = matchService(text, ctx.categories, kind)?.category ?? generalCategory(ctx.categories, kind);
  return fallback ? { categoryId: fallback.id, name: fallback.name } : null;
}

export function interpret(step: StepId, answer: string, d: Draft, ctx: AssistantContext): Interpretation {
  const text = answer.trim();
  if (!text) return { ok: false, retry: "Sorry, I didn't hear anything. Could you say that again?" };

  switch (step) {
    case "type": {
      if (isLoanRepaymentText(text)) {
        const loans = ctx.accounts.filter(isLoanAccount);
        if (!loans.length) {
          return { ok: false, retry: "I don't see a loan account yet. Add one in Chart of Accounts — type Liability, subtype Loan — then try again." };
        }
        const loan = parseLoanEmi(text, ctx);
        const patch: Partial<Draft> = { type: "LOAN" };
        const loanAccount = (loan?.loanAccountId ? ctx.accounts.find((a) => a.id === loan.loanAccountId) : null) ?? (loans.length === 1 ? loans[0] : null);
        if (loan?.principal) patch.principal = loan.principal;
        if (loan?.interest) patch.interest = loan.interest;
        if (loanAccount) {
          patch.loanAccountId = loanAccount.id;
          // Chosen with the loan, so "Car Loan Interest" wins for the car loan.
          const interestAccount = pickInterestAccount(ctx.accounts, loanAccount);
          if (interestAccount) patch.interestAccountId = interestAccount.id;
        }
        if (loan?.paymentAccountId) patch.fromAccountId = loan.paymentAccountId;
        const date = extractDate(text, ctx.today);
        if (!date.assumed && date.date <= ctx.today) patch.date = date.date;
        const total = loanTotal(patch.principal, patch.interest);
        if (total) patch.amount = total;
        return { ok: true, patch, ack: loanAccount ? `Okay, a loan EMI for ${loanAccount.name}.` : TYPE_ACK.LOAN };
      }
      const parsed = parseTransactionText(text, ctx);
      const type = parsed.type ?? parseTypeAnswer(text);
      if (!type) return { ok: false, retry: "Sorry, was that an income, an expense, a transfer or a loan EMI?" };
      const patch: Partial<Draft> = { type };
      // A full sentence ("I spent 500 on petrol yesterday") can answer several questions at once.
      if (text.split(/\s+/).length >= 2) {
        const p = parsed;
        if (p.type === type) {
          if (p.amount) patch.amount = p.amount;
          if (!p.dateAssumed) patch.date = p.date;
          if (p.categoryId) patch.categoryId = p.categoryId;
          else if (p.ledgerAccountId) patch.ledgerAccountId = p.ledgerAccountId;
          if (p.paymentAccountId) patch.fromAccountId = p.paymentAccountId;
          if (p.toAccountId) patch.toAccountId = p.toAccountId;
          if (p.counterparty) patch.counterparty = p.counterparty;
          if (p.description && (p.categoryId || p.ledgerAccountId)) patch.suggestedDescription = p.description;
        }
      }
      return { ok: true, patch, ack: TYPE_ACK[type] };
    }
    case "loanAccount": {
      const a = matchLoanAccount(text, ctx.accounts, false);
      if (!a) return { ok: false, retry: "I couldn't find that loan. Please choose one of the options below." };
      // The interest account follows the loan ("Car Loan Interest" for the car loan).
      const interestAccount = pickInterestAccount(ctx.accounts, a);
      return { ok: true, patch: { loanAccountId: a.id, ...(interestAccount ? { interestAccountId: interestAccount.id } : {}) }, ack: `${a.name}.` };
    }
    case "principal":
    case "interest": {
      const r = readAmount(text, true);
      if ("retry" in r) return { ok: false, retry: r.retry };
      const value = money2(r.value);
      const principal = step === "principal" ? value : d.principal;
      const interest = step === "interest" ? value : d.interest;
      if (step === "interest" && principal !== undefined && dec(principal).plus(dec(value)).lte(0)) {
        return { ok: false, retry: "The principal and the interest can't both be zero. How much was the interest?" };
      }
      const total = loanTotal(principal, interest);
      const patch: Partial<Draft> = { [step]: value, ...(total ? { amount: total } : {}) };
      const ack = r.value === 0 ? (step === "interest" ? "No interest." : "No principal.") : `${formatMoney(value, ctx.currency)} ${step}.`;
      return { ok: true, patch, ack: total && step === "interest" ? `${ack} That's ${formatMoney(total, ctx.currency)} in total.` : ack };
    }
    case "interestAccount": {
      const pool = interestAccountsFor(ctx);
      const category = matchCategory(text, ctx.categories, "EXPENSE");
      const a = pool.find((x) => x.name.toLowerCase() === text.toLowerCase()) ?? matchLedgerAccount(text, pool, "EXPENSE") ?? (category ? pool.find((x) => x.id === category.accountId) : undefined);
      if (!a) return { ok: false, retry: "I couldn't find that expense account. Please choose one of the options below." };
      return { ok: true, patch: { interestAccountId: a.id }, ack: `${a.name}.` };
    }
    case "amount": {
      const r = readAmount(text);
      if ("retry" in r) return { ok: false, retry: r.retry };
      return { ok: true, patch: { amount: r.value.toFixed(2) }, ack: `${formatMoney(r.value.toFixed(2), ctx.currency)}.` };
    }
    case "date": {
      const r = extractDate(text, ctx.today);
      if (r.assumed) return { ok: false, retry: "I didn't understand the date. Say today, yesterday, or a date like 12 October." };
      if (r.date > ctx.today) return { ok: false, retry: "That date is in the future. When did it actually happen?" };
      return { ok: true, patch: { date: r.date }, ack: r.date === ctx.today ? "Today." : `${formatDate(r.date)}.` };
    }
    case "category": {
      const kind = d.type === "INCOME" ? "INCOME" : "EXPENSE";
      const m = matchPurpose(text, kind, ctx);
      if (!m) return { ok: false, retry: "I couldn't match that to a category or account. Please pick one of the options below." };
      const isJustTheName = text.toLowerCase() === m.name.toLowerCase();
      const suggestion = isJustTheName ? m.name : descriptionFromAnswer(text) || m.name;
      const patch: Partial<Draft> =
        "categoryId" in m ? { categoryId: m.categoryId, ledgerAccountId: undefined } : { ledgerAccountId: m.ledgerAccountId, categoryId: undefined };
      return { ok: true, patch: { ...patch, suggestedDescription: suggestion }, ack: `${m.name}.` };
    }
    case "account":
    case "toAccount": {
      const options = accountsFor(step, d, ctx);
      const a = matchPaymentAccount(text, options);
      if (!a) return { ok: false, retry: "I couldn't find that account. Please choose one of the options below." };
      return { ok: true, patch: step === "account" ? { fromAccountId: a.id } : { toAccountId: a.id }, ack: `${a.name}.` };
    }
    case "counterparty": {
      if (isSkipAnswer(text)) return { ok: true, patch: { counterparty: null }, ack: "No problem." };
      const known = d.type === "INCOME" ? ctx.customers : ctx.vendors;
      const norm = (s: string) => s.toLowerCase().replace(/[.,]/g, "").replace(/\b(pvt|private|ltd|limited|llp|inc)\b/g, "").replace(/\s+/g, " ").trim();
      const name = known.find((k) => norm(k) === norm(text)) ?? titleCase(text.replace(/^(to|from|paid|it was)\s+/i, "")).slice(0, 120);
      return { ok: true, patch: { counterparty: name }, ack: `${name}.` };
    }
    case "description": {
      const suggestion = suggestedDescription(d, ctx);
      if (isSkipAnswer(text) || /^use\b/i.test(text)) {
        if (!suggestion) return { ok: false, retry: "Please give a short description." };
        return { ok: true, patch: { description: suggestion } };
      }
      const desc = text.replace(/[.!?]+$/, "").slice(0, 200);
      return { ok: true, patch: { description: desc[0].toUpperCase() + desc.slice(1) } };
    }
    case "confirm":
      return { ok: false, retry: "" };
  }
}

export function summary(d: Draft, ctx: AssistantContext): string {
  const when = d.date ? (d.date === ctx.today ? "today" : `on ${formatDate(d.date)}`) : "";
  if (d.type === "LOAN") {
    const parts = [
      d.principal && dec(d.principal).gt(0) ? `${money(ctx, d.principal)} principal` : "",
      d.interest && dec(d.interest).gt(0) ? `${money(ctx, d.interest)} interest` : "",
    ].filter(Boolean);
    const from = accountName(ctx, d.fromAccountId);
    return `A loan EMI of ${money(ctx, d.amount)} ${when} for ${accountName(ctx, d.loanAccountId)}: ${parts.join(" and ")}${from ? `, paid from ${from}` : ""}.`;
  }
  const kind = d.type === "INCOME" ? "An income" : d.type === "TRANSFER" ? "A transfer" : "An expense";
  const purpose = purposeName(ctx, d);
  const cat = purpose ? ` for ${purpose}` : "";
  const acct =
    d.type === "TRANSFER"
      ? ` from ${accountName(ctx, d.fromAccountId)} to ${accountName(ctx, d.toAccountId)}`
      : d.type === "INCOME"
        ? `, received in ${accountName(ctx, d.fromAccountId)}`
        : `, paid from ${accountName(ctx, d.fromAccountId)}`;
  const cp = d.counterparty ? (d.type === "INCOME" ? `, from ${d.counterparty}` : `, to ${d.counterparty}`) : "";
  return `${kind} of ${money(ctx, d.amount)} ${when}${cat}${acct}${cp}.`;
}

export function summaryRows(d: Draft, ctx: AssistantContext): { label: string; value: string; step: StepId }[] {
  const amountText = (v?: string) => (v ? formatMoney(v, ctx.currency, { decimals: true }) : "—");
  if (d.type === "LOAN") {
    const rows: { label: string; value: string; step: StepId }[] = [
      { label: "Type", value: "Loan EMI", step: "type" },
      { label: "Loan", value: accountName(ctx, d.loanAccountId) || "—", step: "loanAccount" },
      { label: "Principal", value: amountText(d.principal), step: "principal" },
      { label: "Interest", value: amountText(d.interest), step: "interest" },
    ];
    if (hasInterest(d)) rows.push({ label: "Interest to", value: accountName(ctx, d.interestAccountId) || "—", step: "interestAccount" });
    rows.push(
      { label: "Total EMI", value: amountText(d.amount), step: "principal" },
      { label: "Date", value: d.date ? formatDate(d.date) : "—", step: "date" },
      { label: "Paid from", value: accountName(ctx, d.fromAccountId) || "—", step: "account" },
      { label: "Description", value: d.description || "—", step: "description" },
    );
    return rows;
  }
  const rows: { label: string; value: string; step: StepId }[] = [
    { label: "Type", value: d.type === "INCOME" ? "Income" : d.type === "TRANSFER" ? "Transfer" : "Expense", step: "type" },
    { label: "Amount", value: amountText(d.amount), step: "amount" },
    { label: "Date", value: d.date ? formatDate(d.date) : "—", step: "date" },
  ];
  if (d.type !== "TRANSFER") rows.push({ label: d.ledgerAccountId ? "Account" : "Category", value: purposeName(ctx, d) || "—", step: "category" });
  rows.push({ label: d.type === "INCOME" ? "Received in" : d.type === "TRANSFER" ? "From" : "Paid from", value: accountName(ctx, d.fromAccountId) || "—", step: "account" });
  if (d.type === "TRANSFER") rows.push({ label: "To", value: accountName(ctx, d.toAccountId) || "—", step: "toAccount" });
  if (d.type !== "TRANSFER") rows.push({ label: d.type === "INCOME" ? "Customer" : "Vendor", value: d.counterparty || "—", step: "counterparty" });
  rows.push({ label: "Description", value: d.description || "—", step: "description" });
  return rows;
}

export function needsApproval(d: Draft, ctx: AssistantContext) {
  if (ctx.approval.required) return true;
  return Boolean(ctx.approval.threshold && d.amount && dec(d.amount).gte(dec(ctx.approval.threshold)));
}

const METHOD: Record<string, string> = { BANK: "Bank Transfer", CASH: "Cash", WALLET: "UPI", CREDIT_CARD: "Card" };

/** The API payload for the confirmed draft (attribution is added by the server from the session). */
export function toTransactionInput(d: Draft, ctx: AssistantContext) {
  const from = ctx.accounts.find((a) => a.id === d.fromAccountId);
  if (d.type === "LOAN") {
    return {
      type: "JOURNAL" as const,
      date: d.date!,
      amount: d.amount!,
      description: d.description!,
      paymentMethod: METHOD[from?.subtype ?? ""] ?? null,
      lines: loanEmiLines({ loanAccountId: d.loanAccountId!, principal: d.principal!, interest: d.interest!, interestAccountId: d.interestAccountId, fromAccountId: d.fromAccountId! }),
    };
  }
  const base = { type: d.type!, date: d.date!, amount: d.amount!, description: d.description! };
  if (d.type === "TRANSFER") return { ...base, debitAccountId: d.toAccountId, creditAccountId: d.fromAccountId, paymentMethod: "Transfer" };
  const common = { ...base, ...(d.categoryId ? { categoryId: d.categoryId } : {}), paymentMethod: METHOD[from?.subtype ?? ""] ?? null };
  if (d.type === "INCOME") {
    return { ...common, debitAccountId: d.fromAccountId, ...(d.categoryId ? {} : { creditAccountId: d.ledgerAccountId }), ...(d.counterparty ? { customerName: d.counterparty } : {}) };
  }
  return { ...common, creditAccountId: d.fromAccountId, ...(d.categoryId ? {} : { debitAccountId: d.ledgerAccountId }), ...(d.counterparty ? { vendorName: d.counterparty } : {}) };
}
