import { describe, expect, it } from "vitest";
import { descriptionFromAnswer, extractAmounts, extractDate, matchService, parseTransactionText, toTransactionDraft, wordsToNumber, type ParseContext } from "@/lib/ai/parser";
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES } from "@/lib/accounting/coa-template";

function context(extraAccounts: { code: string; name: string; subtype: string }[] = [{ code: "BANK-HDFC", name: "HDFC Bank", subtype: "BANK" }]): ParseContext {
  const accounts = [...DEFAULT_ACCOUNTS, ...extraAccounts.map((a) => ({ ...a, type: "ASSET" as const }))].map((a, i) => ({
    id: `acc-${i}-${a.code}`,
    code: a.code,
    name: a.name,
    type: a.type,
    subtype: a.subtype ?? null,
    bankName: null,
  }));
  const idByCode = new Map(accounts.map((a) => [a.code, a.id]));
  return {
    today: "2026-10-15",
    currency: "INR",
    accounts,
    categories: DEFAULT_CATEGORIES.map((c, i) => ({ id: `cat-${i}`, name: c.name, kind: c.kind, accountId: idByCode.get(c.accountCode)!, keywords: c.keywords })),
    customers: ["ABC Technologies"],
    vendors: [],
  };
}

describe("automatic workspace categories", () => {
  it.each(DEFAULT_CATEGORIES)("recognises $name from its configured vocabulary", (category) => {
    const verb = category.kind === "INCOME" ? "Received" : "Spent";
    const parsed = parseTransactionText(`${verb} 2500 for ${category.keywords[0]}`, context());
    expect(parsed.categoryName).toBe(category.name);
  });

  it.each([
    ["Spent 700 on airfare", "Travel"],
    ["Received 1500 for freelance work", "Service Revenue"],
    ["Paid 750 for xyz", "Miscellaneous Expense"],
    ["Received 750 for xyz", "Other Income"],
  ])("classifies %s", (input, category) => {
    expect(parseTransactionText(input, context()).categoryName).toBe(category);
  });
});

describe("office supplies purchases", () => {
  it.each(["2500 rupees on my stationary purchase", "two thousand five hundred rupees on my stationery purchase"])("categorizes %s", (text) => {
    expect(parseTransactionText(text, context())).toMatchObject({ type: "EXPENSE", amount: "2500.00", categoryName: "Office Supplies" });
  });

  it("keeps stationary as an adjective for equipment", () => {
    expect(parseTransactionText("Bought a stationary bike for 2500 rupees", context()).categoryName).not.toBe("Office Supplies");
  });
});

describe("descriptions keep whole words", () => {
  it.each([
    // The stop words "at", "in", "on" and "to" are inside these words.
    ["I have spent 2500 rupees for stationary expenses from office account", "Stationery Expenses"],
    ["On 10 Dec 2025 received Rs 95000 from Lotus Corp for digital marketing campaign into bank", "Digital Marketing Campaign"],
    ["Received 40000 from Lotus Corp for consulting into HDFC Bank", "Consulting"],
    ["Paid 1200 for printing at Star Press", "Printing"],
    ["Paid 900 for tomatoes and onions by cash", "Tomatoes and Onions"],
    ["Paid 3000 for maintenance yesterday from HDFC Bank", "Maintenance"],
    ["Paid 700 for on-site training on 3 Oct by cash", "On-site Training"],
    // Joined purposes stay whole; a new statement after "and" is left out.
    ["Paid ₹2,800 for internet and phone bill via UPI on 5 Oct 2026", "Internet and Phone Bill"],
    ["Spent 500 for petrol and paid by cash", "Petrol"],
    // Amounts, dates and people are not what it was for.
    ["Paid cash for petrol 1500", "Petrol"],
    ["₹7080 spent for quarterly bank charges for 3rd October 2026 from HDFC Bank", "Quarterly Bank Charges"],
    ["₹20,000 received in cash for client. For sales commission.", "Sales Commission"],
    ["Bought pens for 250 rupees by cash", "Office Supplies"],
  ])("%s → %s", (text, description) => {
    expect(parseTransactionText(text, context()).description).toBe(description);
  });

  it("cuts a very long purpose at a word", () => {
    const { description } = parseTransactionText(`Paid 500 for ${"special packing material ".repeat(6)}by cash`, context());
    expect(description.length).toBeLessThanOrEqual(80);
    expect(description).toMatch(/(?:Special|Packing|Material)$/);
  });

  it.each([
    ["for office electricity", "Office Electricity"],
    ["I paid it for stationary", "Stationery"],
    ["stationery for office", "Stationery for Office"],
    ["digital marketing campaign", "Digital Marketing Campaign"],
  ])("answer %s → %s", (text, description) => {
    expect(descriptionFromAnswer(text)).toBe(description);
  });
});

describe("services no category names", () => {
  it("takes known services sold as service revenue, sure enough to post", () => {
    const p = parseTransactionText("On 10 Dec 2025 received Rs 95000 from Lotus Corp for digital marketing campaign into HDFC Bank", context());
    expect(p).toMatchObject({ categoryName: "Service Revenue", counterparty: "Lotus Corp", missing: [] });
    expect(p.fieldConfidence.category).toBe(0.75);
  });
  it.each([
    ["Received 1500 for embroidery by cash", "Service Revenue", 0.75],
    // Only looks like a service: suggested, but below 0.5 so the user is asked.
    ["Received 1500 for tutoring by cash", "Service Revenue", 0.45],
    ["Received 1500 for clothing by cash", "Other Income", 0.3],
    ["Received 1500 from Bright Marketing by cash", "Other Income", 0.3],
    ["Paid 1500 for housekeeping by cash", "Repairs & Maintenance", 0.75],
    ["Paid 1500 for xyz by cash", "Miscellaneous Expense", 0.3],
  ])("%s → %s", (text, category, confidence) => {
    const p = parseTransactionText(text, context());
    expect([p.categoryName, p.fieldConfidence.category]).toEqual([category, confidence]);
  });
  it("leaves words a category already has to that category", () => {
    expect(parseTransactionText("Received refund 900 for marketing campaign by cash", context()).categoryName).toBe("Other Income");
    expect(parseTransactionText("Paid 900 for marketing campaign by cash", context()).categoryName).toBe("Marketing");
  });
  it("prefers an income ledger with that name", () => {
    const ctx = context();
    ctx.accounts.push({ id: "tr", code: "INC-TR", name: "Training Income", type: "INCOME", subtype: null });
    expect(parseTransactionText("Received 900 for training by cash", ctx)).toMatchObject({ categoryId: null, ledgerAccountId: "tr" });
  });
  it("needs a service category to put it in", () => {
    expect(matchService("digital marketing campaign", [], "INCOME")).toBeNull();
  });
});

describe("requirement example 1 — expense", () => {
  const p = parseTransactionText("Today I spent ₹2,500 for office electricity through HDFC Bank.", context());
  it("extracts all fields", () => {
    expect(p.type).toBe("EXPENSE");
    expect(p.amount).toBe("2500.00");
    expect(p.currency).toBe("INR");
    expect(p.categoryName).toBe("Electricity Expense");
    expect(p.paymentAccountName).toBe("HDFC Bank");
    expect(p.date).toBe("2026-10-15");
    expect(p.dateAssumed).toBe(false);
    expect(p.description).toBe("Office Electricity");
    expect(p.missing).toEqual([]);
    expect(p.confidence).toBeGreaterThanOrEqual(0.9);
  });
  it("maps to Dr expense (via category) / Cr bank", () => {
    expect(toTransactionDraft(p)).toEqual({ type: "EXPENSE", debitAccountId: null, creditAccountId: p.paymentAccountId });
  });
});

describe("requirement example 2 — income", () => {
  const p = parseTransactionText("Received ₹75,000 from ABC Technologies for website development.", context());
  it("extracts type, amount, customer, category and description", () => {
    expect(p.type).toBe("INCOME");
    expect(p.amount).toBe("75000.00");
    expect(p.counterparty).toBe("ABC Technologies");
    expect(p.counterpartyRole).toBe("customer");
    expect(p.categoryName).toBe("Service Revenue");
    expect(p.description).toBe("Website Development");
  });
  it("asks which account received the money instead of guessing", () => {
    expect(p.paymentAccountId).toBeNull();
    expect(p.missing).toContain("receiving account");
    expect(p.clarifications.join(" ")).toMatch(/which account received/i);
    expect(p.confidence).toBeLessThanOrEqual(0.6);
  });
});

describe("counterparty matching", () => {
  it("only reuses an existing contact on an exact (suffix-insensitive) name match", () => {
    const ctx = { ...context(), customers: ["ABC Technologies Client Services", "Bright Solutions Pvt Ltd"] };
    expect(parseTransactionText("Received ₹75,000 from ABC Technologies for website work", ctx).counterparty).toBe("ABC Technologies");
    expect(parseTransactionText("Received ₹10,000 from Bright Solutions for support", ctx).counterparty).toBe("Bright Solutions Pvt Ltd");
  });
});

describe("clarification instead of guessing", () => {
  it("asks for the amount when none is given", () => {
    const p = parseTransactionText("Paid the electricity bill through HDFC Bank", context());
    expect(p.amount).toBeNull();
    expect(p.missing).toContain("amount");
  });
  it("asks which bank when several banks exist and none is named", () => {
    const p = parseTransactionText("Paid 1200 for internet from the bank", context([{ code: "BANK-HDFC", name: "HDFC Bank", subtype: "BANK" }]));
    expect(p.paymentAccountId).toBeNull();
    expect(p.clarifications.join(" ")).toMatch(/which bank account/i);
  });
  it("asks about ambiguous amounts", () => {
    const p = parseTransactionText("Spent ₹500 and ₹700 on snacks in cash", context());
    expect(p.amount).toBeNull();
    expect(p.missing).toContain("amount");
  });
});

describe("transfers that say just \"bank\"", () => {
  // context([]) has one bank account (Primary Bank Account); context() adds HDFC Bank.
  const oneBank = () => context([]);

  it("uses the only bank account", () => {
    const p = parseTransactionText("transfer 10000 from bank account to cash in hand", oneBank());
    expect(p).toMatchObject({ type: "TRANSFER", amount: "10000.00", paymentAccountName: "Primary Bank Account", toAccountName: "Cash in Hand", categoryName: null, missing: [] });
    expect(p.notes.join(" ")).toContain("only bank account");
    expect(p.description).toBe("Transfer from Primary Bank Account to Cash in Hand");
  });

  it("asks which bank when there are several, and stays a transfer", () => {
    const p = parseTransactionText("transfer 10000 from bank account to cash in hand", context());
    expect(p).toMatchObject({ type: "TRANSFER", paymentAccountName: null, toAccountName: "Cash in Hand", categoryName: null, missing: ["from account"] });
    expect(p.clarifications).toEqual(["Which bank account did the money come from? (Primary Bank Account, HDFC Bank)"]);
  });

  it.each([
    ["withdrew 5000 from bank", "Primary Bank Account", "Cash in Hand"],
    ["transfer 2000 from cash to bank", "Cash in Hand", "Primary Bank Account"],
    ["deposited cash 3000 in the bank", "Cash in Hand", "Primary Bank Account"],
    ["moved 4000 from bank to petty cash", "Primary Bank Account", "Cash in Hand"],
  ])("reads %s as a transfer", (input, from, to) => {
    expect(parseTransactionText(input, oneBank())).toMatchObject({ type: "TRANSFER", paymentAccountName: from, toAccountName: to });
  });

  it("keeps a one-sided cash transfer a transfer and asks for the other side", () => {
    const p = parseTransactionText("transfer 10000 to cash in hand", context());
    expect(p).toMatchObject({ type: "TRANSFER", toAccountName: "Cash in Hand", paymentAccountName: null, missing: ["from account"] });
  });

  it.each([
    ["Paid 50 transfer fee from the bank", "Primary Bank Account"],
    ["transfer fee 50 from bank", "Primary Bank Account"],
    ["Paid 5000 for rent via bank transfer", "Primary Bank Account"],
  ])("keeps %s an expense", (input, account) => {
    expect(parseTransactionText(input, oneBank())).toMatchObject({ type: "EXPENSE", paymentAccountName: account });
  });

  it("still files bank fees under Bank Charges", () => {
    expect(parseTransactionText("Paid 50 transfer fee from HDFC Bank", context())).toMatchObject({ type: "EXPENSE", categoryName: "Bank Charges", paymentAccountName: "HDFC Bank" });
  });
});

describe("a day next to a month is a date, not an amount", () => {
  it.each([
    ["Salary paid 45000 to staff from HDFC Bank on 1 Dec", 45000],
    ["Paid 3000 rent on Dec 5", 3000],
    ["Paid 3000 rent on December 5", 3000],
    ["Received 20 on 3 March", 20],
    ["paid 3000 may 5 for cleaning", 3000],
    ["Paid 1200 on the 2 of Oct for internet", 1200],
  ])("reads %s as %d", (input, amount) => {
    expect(extractAmounts(input).map((a) => a.value)).toEqual([amount]);
  });

  it("still finds the date", () => {
    expect(parseTransactionText("Salary paid 45000 to staff from HDFC Bank on 1 Oct", context())).toMatchObject({ amount: "45000.00", date: "2026-10-01", dateAssumed: false });
  });

  it("keeps marked or larger amounts next to a month", () => {
    expect(extractAmounts("Paid ₹15 Dec charges")[0].value).toBe(15);
    expect(extractAmounts("Paid 45 Dec")).toHaveLength(1);
    expect(extractAmounts("Paid 500 in March")[0].value).toBe(500);
  });
});

describe("other patterns", () => {
  it("handles cash, yesterday and petrol", () => {
    const p = parseTransactionText("Paid 1500 for petrol yesterday by cash", context());
    expect(p).toMatchObject({ type: "EXPENSE", amount: "1500.00", date: "2026-10-14", categoryName: "Fuel", paymentAccountName: "Cash in Hand", paymentMethod: "Cash" });
  });
  it("detects transfers between own accounts", () => {
    const p = parseTransactionText("Transferred 10k from HDFC Bank to cash on 12 Oct", context());
    expect(p).toMatchObject({ type: "TRANSFER", amount: "10000.00", date: "2026-10-12", paymentAccountName: "HDFC Bank", toAccountName: "Cash in Hand" });
  });
  it("understands lakh and spelled-out numbers", () => {
    expect(extractAmounts("received 2.5 lakh")[0].value).toBe(250000);
    expect(wordsToNumber("two thousand five hundred")?.value).toBe(2500);
    const p = parseTransactionText("Paid Ramesh Electricals two thousand five hundred rupees for repairs via UPI", context());
    expect(p.amount).toBe("2500.00");
    expect(p.counterparty).toBe("Ramesh Electricals");
    expect(p.paymentMethod).toBe("UPI");
  });
  it("does not treat dates as amounts", () => {
    const amounts = extractAmounts("paid ₹900 on 15/10/2026");
    expect(amounts.map((a) => a.value)).toEqual([900]);
  });
  it("parses explicit and relative dates", () => {
    expect(extractDate("on 3rd October", "2026-10-15").date).toBe("2026-10-03");
    expect(extractDate("2026-09-30", "2026-10-15").date).toBe("2026-09-30");
    expect(extractDate("05/10/2026", "2026-10-15").date).toBe("2026-10-05");
    expect(extractDate("last monday", "2026-10-15").date).toBe("2026-10-12");
    expect(extractDate("3 days ago", "2026-10-15").date).toBe("2026-10-12");
    expect(extractDate("nothing here", "2026-10-15")).toEqual({ date: "2026-10-15", assumed: true });
  });
});
