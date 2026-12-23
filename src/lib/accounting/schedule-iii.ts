/**
 * Schedule III to the Companies Act 2013, Division I (companies on Accounting Standards), with the headings as
 * amended from April 2021. Each ledger goes under one heading: the usual one for its Tally group and kind, or the
 * one chosen for it. Pure rules, no database: schedule-iii-report.ts puts the figures in.
 */
import { Decimal } from "@/lib/money";
import { isPurchaseLedger, isSalesLedger } from "./ledger-kinds";

export const HEADS = {
  // Equity and liabilities
  SHARE_CAPITAL: "Share capital",
  RESERVES: "Reserves and surplus",
  SHARE_WARRANTS: "Money received against share warrants",
  SHARE_APPLICATION: "Share application money pending allotment",
  LT_BORROWINGS: "Long-term borrowings",
  DEFERRED_TAX_LIAB: "Deferred tax liabilities (net)",
  OTHER_LT_LIAB: "Other long-term liabilities",
  LT_PROVISIONS: "Long-term provisions",
  ST_BORROWINGS: "Short-term borrowings",
  TRADE_PAYABLES: "Trade payables",
  OTHER_CURRENT_LIAB: "Other current liabilities",
  ST_PROVISIONS: "Short-term provisions",
  // Assets
  PPE: "Property, plant and equipment",
  INTANGIBLES: "Intangible assets",
  CWIP: "Capital work-in-progress",
  INTANGIBLES_WIP: "Intangible assets under development",
  NC_INVESTMENTS: "Non-current investments",
  DEFERRED_TAX_ASSETS: "Deferred tax assets (net)",
  LT_LOANS_ADVANCES: "Long-term loans and advances",
  OTHER_NC_ASSETS: "Other non-current assets",
  CURRENT_INVESTMENTS: "Current investments",
  INVENTORIES: "Inventories",
  TRADE_RECEIVABLES: "Trade receivables",
  CASH: "Cash and cash equivalents",
  ST_LOANS_ADVANCES: "Short-term loans and advances",
  OTHER_CURRENT_ASSETS: "Other current assets",
  // Profit and loss
  REVENUE: "Revenue from operations",
  OTHER_INCOME: "Other income",
  MATERIALS: "Cost of materials consumed",
  PURCHASES: "Purchases of stock-in-trade",
  INVENTORY_CHANGE: "Changes in inventories of finished goods, work-in-progress and stock-in-trade",
  EMPLOYEE: "Employee benefits expense",
  FINANCE: "Finance costs",
  DEPRECIATION: "Depreciation and amortisation expense",
  OTHER_EXPENSES: "Other expenses",
  EXCEPTIONAL: "Exceptional items",
  EXTRAORDINARY: "Extraordinary items",
  CURRENT_TAX: "Current tax",
  DEFERRED_TAX: "Deferred tax",
} as const;
export type Head = keyof typeof HEADS;
export const isHead = (h: unknown): h is Head => typeof h === "string" && Object.hasOwn(HEADS, h);

const EQUITY_AND_LIABILITIES = ["SHARE_CAPITAL", "RESERVES", "SHARE_WARRANTS", "SHARE_APPLICATION", "LT_BORROWINGS", "DEFERRED_TAX_LIAB", "OTHER_LT_LIAB", "LT_PROVISIONS", "ST_BORROWINGS", "TRADE_PAYABLES", "OTHER_CURRENT_LIAB", "ST_PROVISIONS"] as const satisfies readonly Head[];
const ASSETS = ["PPE", "INTANGIBLES", "CWIP", "INTANGIBLES_WIP", "NC_INVESTMENTS", "DEFERRED_TAX_ASSETS", "LT_LOANS_ADVANCES", "OTHER_NC_ASSETS", "CURRENT_INVESTMENTS", "INVENTORIES", "TRADE_RECEIVABLES", "CASH", "ST_LOANS_ADVANCES", "OTHER_CURRENT_ASSETS"] as const satisfies readonly Head[];

/** The headings a ledger may be put under: those on its own side of the statements. */
export function headsFor(type: string): readonly Head[] {
  if (type === "ASSET") return ASSETS;
  if (type === "LIABILITY" || type === "EQUITY") return EQUITY_AND_LIABILITIES;
  if (type === "INCOME") return ["REVENUE", "OTHER_INCOME", "EXCEPTIONAL", "EXTRAORDINARY"];
  return ["MATERIALS", "PURCHASES", "EMPLOYEE", "FINANCE", "DEPRECIATION", "OTHER_EXPENSES", "EXCEPTIONAL", "EXTRAORDINARY", "CURRENT_TAX", "DEFERRED_TAX"];
}

export type HeadLedger = { type: string; subtype: string | null; code: string; name: string; partyType: string | null; /** Its group, then that group's parents. */ groups: string[] };

/** The usual heading for a ledger. */
export function defaultHead(a: HeadLedger): Head {
  const under = (...names: string[]) => names.some((n) => a.groups.includes(n));
  const named = (re: RegExp) => re.test(a.name);
  const kind = { type: a.type, code: a.code, group: a.groups[0] ? { name: a.groups[0] } : null };
  switch (a.type) {
    case "ASSET":
      if (a.partyType === "DEBTOR" || a.subtype === "RECEIVABLE" || under("Sundry Debtors")) return "TRADE_RECEIVABLES";
      if (["BANK", "CASH", "WALLET"].includes(a.subtype ?? "") || under("Bank Accounts", "Cash-in-Hand")) return "CASH";
      if (a.subtype === "INVENTORY" || under("Stock-in-Hand")) return "INVENTORIES";
      if (named(/deferred tax/i)) return "DEFERRED_TAX_ASSETS";
      if (a.subtype === "FIXED_ASSET" || under("Fixed Assets")) {
        if (named(/under development/i)) return "INTANGIBLES_WIP";
        if (named(/work.?in.?progress|\bcwip\b/i)) return "CWIP";
        return named(/software|goodwill|patent|trade.?mark|copyright|licen[cs]e|intangible/i) ? "INTANGIBLES" : "PPE";
      }
      if (under("Investments")) return "NC_INVESTMENTS";
      if (under("Deposits (Asset)", "Misc. Expenses (ASSET)") || named(/security deposit/i)) return "OTHER_NC_ASSETS";
      // Tax paid ahead, GST credit, prepaid costs and advances to staff.
      if (under("Loans & Advances (Asset)") || a.subtype === "TAX" || named(/prepaid|advance|\btds\b|\bgst\b|input (tax )?credit/i)) return "ST_LOANS_ADVANCES";
      return "OTHER_CURRENT_ASSETS";
    case "LIABILITY":
      if (a.partyType === "CREDITOR" || a.subtype === "PAYABLE" || under("Sundry Creditors")) return "TRADE_PAYABLES";
      if (named(/deferred tax/i)) return "DEFERRED_TAX_LIAB";
      if (under("Bank OD A/c")) return "ST_BORROWINGS";
      if (a.subtype === "LOAN" || under("Secured Loans", "Unsecured Loans", "Loans (Liability)")) return named(/overdraft|\bod\b|cash credit|short.?term|working capital|current maturit/i) ? "ST_BORROWINGS" : "LT_BORROWINGS";
      if (named(/gratuity|leave encashment|compensated absence/i) && !named(/payable/i)) return "LT_PROVISIONS";
      if ((under("Provisions") && !named(/payable/i)) || named(/provision for/i)) return "ST_PROVISIONS";
      return "OTHER_CURRENT_LIAB";
    case "EQUITY":
      if (named(/application money/i)) return "SHARE_APPLICATION";
      if (named(/warrant/i)) return "SHARE_WARRANTS";
      if (["RETAINED_EARNINGS", "OPENING_EQUITY"].includes(a.subtype ?? "") || under("Reserves & Surplus") || named(/reserve|surplus|premium|retained|profit (and|&) loss|drawing/i)) return "RESERVES";
      return "SHARE_CAPITAL";
    case "INCOME":
      if (named(/exceptional/i)) return "EXCEPTIONAL";
      return isSalesLedger(kind) || under("Sales Accounts", "Direct Incomes") || a.code === "INC-SERVICE" || named(/(sales|service) (revenue|income)|^sales\b/i) ? "REVENUE" : "OTHER_INCOME";
    default:
      if (named(/exceptional/i)) return "EXCEPTIONAL";
      if (named(/deferred tax/i)) return "DEFERRED_TAX";
      if (named(/income.?tax|current tax|corporate tax|provision for tax/i) && !named(/interest|penalty|late|fee/i)) return "CURRENT_TAX";
      if (named(/raw material|materials? consumed/i)) return "MATERIALS";
      if (isPurchaseLedger(kind) || under("Purchase Accounts")) return "PURCHASES";
      if (named(/depreciation|amorti[sz]/i)) return "DEPRECIATION";
      if (named(/salar|\bwages?\b|bonus|gratuity|provident fund|\bpf\b|\besi\b|staff|employee|leave encash|stipend|remuneration/i)) return "EMPLOYEE";
      if (a.code === "EXP-INTEREST" || (named(/interest|finance (cost|charge)|loan processing/i) && !named(/gst|tds|tcs|late|income.?tax/i))) return "FINANCE";
      return "OTHER_EXPENSES";
  }
}

/** Heads whose ledgers move across when their balance is on the other side: an overpaid supplier is an advance, an overdrawn bank a borrowing. */
const OTHER_SIDE: Partial<Record<Head, { head: Head; as: string }>> = {
  TRADE_RECEIVABLES: { head: "OTHER_CURRENT_LIAB", as: "advance from customer" },
  TRADE_PAYABLES: { head: "ST_LOANS_ADVANCES", as: "advance to supplier" },
  CASH: { head: "ST_BORROWINGS", as: "overdrawn" },
  ST_BORROWINGS: { head: "CASH", as: "in credit" },
  ST_LOANS_ADVANCES: { head: "OTHER_CURRENT_LIAB", as: "payable" },
  OTHER_CURRENT_ASSETS: { head: "OTHER_CURRENT_LIAB", as: "payable" },
  OTHER_CURRENT_LIAB: { head: "ST_LOANS_ADVANCES", as: "receivable" },
};

/** Where a balance is shown. `amount` is positive on the ledger's own side. */
export function placeBalance(head: Head, amount: Decimal): { head: Head; amount: Decimal; as: string | null } {
  const other = amount.lt(0) ? OTHER_SIDE[head] : undefined;
  return other ? { head: other.head, amount: amount.neg(), as: other.as } : { head, amount, as: null };
}

// ───────────────────────────── The face of the statements ─────────────────────────────

export type FaceLine =
  | { kind: "heading"; label: string; level: 0 | 1 }
  /** `optional`: left out when nil in both years. */
  | { kind: "head"; head: Head; mark: string; optional?: boolean }
  | { kind: "total"; label: string; heads: readonly Head[]; grand?: boolean };

export const BALANCE_SHEET_FACE: FaceLine[] = [
  { kind: "heading", label: "I. Equity and liabilities", level: 0 },
  { kind: "heading", label: "1. Shareholders' funds", level: 1 },
  { kind: "head", head: "SHARE_CAPITAL", mark: "(a)" },
  { kind: "head", head: "RESERVES", mark: "(b)" },
  { kind: "head", head: "SHARE_WARRANTS", mark: "(c)", optional: true },
  { kind: "total", label: "Shareholders' funds", heads: ["SHARE_CAPITAL", "RESERVES", "SHARE_WARRANTS"] },
  { kind: "head", head: "SHARE_APPLICATION", mark: "2.", optional: true },
  { kind: "heading", label: "3. Non-current liabilities", level: 1 },
  { kind: "head", head: "LT_BORROWINGS", mark: "(a)" },
  { kind: "head", head: "DEFERRED_TAX_LIAB", mark: "(b)", optional: true },
  { kind: "head", head: "OTHER_LT_LIAB", mark: "(c)", optional: true },
  { kind: "head", head: "LT_PROVISIONS", mark: "(d)", optional: true },
  { kind: "total", label: "Non-current liabilities", heads: ["LT_BORROWINGS", "DEFERRED_TAX_LIAB", "OTHER_LT_LIAB", "LT_PROVISIONS"] },
  { kind: "heading", label: "4. Current liabilities", level: 1 },
  { kind: "head", head: "ST_BORROWINGS", mark: "(a)" },
  { kind: "head", head: "TRADE_PAYABLES", mark: "(b)" },
  { kind: "head", head: "OTHER_CURRENT_LIAB", mark: "(c)" },
  { kind: "head", head: "ST_PROVISIONS", mark: "(d)" },
  { kind: "total", label: "Current liabilities", heads: ["ST_BORROWINGS", "TRADE_PAYABLES", "OTHER_CURRENT_LIAB", "ST_PROVISIONS"] },
  { kind: "total", label: "Total equity and liabilities", heads: EQUITY_AND_LIABILITIES, grand: true },
  { kind: "heading", label: "II. Assets", level: 0 },
  { kind: "heading", label: "1. Non-current assets", level: 1 },
  { kind: "head", head: "PPE", mark: "(a)(i)" },
  { kind: "head", head: "INTANGIBLES", mark: "(a)(ii)", optional: true },
  { kind: "head", head: "CWIP", mark: "(a)(iii)", optional: true },
  { kind: "head", head: "INTANGIBLES_WIP", mark: "(a)(iv)", optional: true },
  { kind: "head", head: "NC_INVESTMENTS", mark: "(b)", optional: true },
  { kind: "head", head: "DEFERRED_TAX_ASSETS", mark: "(c)", optional: true },
  { kind: "head", head: "LT_LOANS_ADVANCES", mark: "(d)", optional: true },
  { kind: "head", head: "OTHER_NC_ASSETS", mark: "(e)", optional: true },
  { kind: "total", label: "Non-current assets", heads: ["PPE", "INTANGIBLES", "CWIP", "INTANGIBLES_WIP", "NC_INVESTMENTS", "DEFERRED_TAX_ASSETS", "LT_LOANS_ADVANCES", "OTHER_NC_ASSETS"] },
  { kind: "heading", label: "2. Current assets", level: 1 },
  { kind: "head", head: "CURRENT_INVESTMENTS", mark: "(a)", optional: true },
  { kind: "head", head: "INVENTORIES", mark: "(b)" },
  { kind: "head", head: "TRADE_RECEIVABLES", mark: "(c)" },
  { kind: "head", head: "CASH", mark: "(d)" },
  { kind: "head", head: "ST_LOANS_ADVANCES", mark: "(e)" },
  { kind: "head", head: "OTHER_CURRENT_ASSETS", mark: "(f)" },
  { kind: "total", label: "Current assets", heads: ["CURRENT_INVESTMENTS", "INVENTORIES", "TRADE_RECEIVABLES", "CASH", "ST_LOANS_ADVANCES", "OTHER_CURRENT_ASSETS"] },
  { kind: "total", label: "Total assets", heads: ASSETS, grand: true },
];

export const EXPENSE_HEADS = ["MATERIALS", "PURCHASES", "INVENTORY_CHANGE", "EMPLOYEE", "FINANCE", "DEPRECIATION", "OTHER_EXPENSES"] as const satisfies readonly Head[];

export type HeadTotals = Partial<Record<Head, Decimal>>;
export const headTotal = (t: HeadTotals, heads: readonly Head[]) => heads.reduce((s, h) => s.plus(t[h] ?? 0), new Decimal(0));

/** The results a profit and loss works down to. Exceptional and extraordinary items are what they cost (income is negative). */
export function profitSteps(t: HeadTotals) {
  const income = headTotal(t, ["REVENUE", "OTHER_INCOME"]);
  const expenses = headTotal(t, EXPENSE_HEADS);
  const beforeExceptional = income.minus(expenses);
  const beforeExtraordinary = beforeExceptional.minus(t.EXCEPTIONAL ?? 0);
  const beforeTax = beforeExtraordinary.minus(t.EXTRAORDINARY ?? 0);
  const profit = beforeTax.minus(headTotal(t, ["CURRENT_TAX", "DEFERRED_TAX"]));
  return { income, expenses, beforeExceptional, beforeExtraordinary, beforeTax, profit };
}

// ───────────────────────────── Rounding and ageing ─────────────────────────────

/** Schedule III wants figures rounded: hundreds to millions below ₹100 crore of total income, lakhs to crores from there. */
export const UNITS = {
  rupees: { label: "Rupees, to check the figures", short: "₹", divide: 1 },
  hundreds: { label: "₹ in hundreds", short: "₹ in hundreds", divide: 100 },
  thousands: { label: "₹ in thousands", short: "₹ in thousands", divide: 1000 },
  lakhs: { label: "₹ in lakhs", short: "₹ in lakhs", divide: 100_000 },
  millions: { label: "₹ in millions", short: "₹ in millions", divide: 1_000_000 },
  crores: { label: "₹ in crores", short: "₹ in crores", divide: 10_000_000 },
} as const;
export type Unit = keyof typeof UNITS;
export const isUnit = (u: unknown): u is Unit => typeof u === "string" && Object.hasOwn(UNITS, u);
const HUNDRED_CRORE = 1_000_000_000;
export const unitAllowed = (unit: Unit, totalIncome: Decimal) => (totalIncome.lt(HUNDRED_CRORE) ? ["hundreds", "thousands", "lakhs", "millions"] : ["lakhs", "millions", "crores"]).includes(unit);
export const usualUnit = (totalIncome: Decimal): Unit => (totalIncome.lt(HUNDRED_CRORE) ? "hundreds" : "lakhs");

export const RECEIVABLE_AGES = ["Not due", "Less than 6 months", "6 months to 1 year", "1 to 2 years", "2 to 3 years", "More than 3 years"] as const;
export const PAYABLE_AGES = ["Not due", "Less than 1 year", "1 to 2 years", "2 to 3 years", "More than 3 years"] as const;

/** Which age column a bill goes in, counted from the day it was due (or made, when it has no due date). */
export function ageColumn(kind: "receivable" | "payable", from: string, asOf: string): number {
  if (from > asOf) return 0;
  const months = (Number(asOf.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(asOf.slice(5, 7)) - Number(from.slice(5, 7)) - (asOf.slice(8) < from.slice(8) ? 1 : 0);
  const limits = kind === "receivable" ? [6, 12, 24, 36] : [12, 24, 36];
  const i = limits.findIndex((l) => months < l);
  return i < 0 ? limits.length + 1 : i + 1;
}

const grouped = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A figure in the chosen unit, to two decimals: brackets when negative, a dash when nil. */
export function figure(value: Decimal, unit: Unit): string {
  const v = value.div(UNITS[unit].divide).toDecimalPlaces(2);
  if (v.isZero()) return "–";
  const text = grouped.format(v.abs().toNumber());
  return v.lt(0) ? `(${text})` : text;
}
/** The same for a CSV file, as a plain number. */
export const plainFigure = (value: Decimal, unit: Unit) => value.div(UNITS[unit].divide).toFixed(2);

/** The profit and loss lines, numbered as in Part II. The numbers for discontinuing operations (XI to XIV) aren't used: the books don't mark any. */
export type ProfitLine = { label: string; level: 0 | 1; head?: Head; step?: keyof ReturnType<typeof profitSteps>; heading?: boolean; optional?: boolean; strong?: boolean };
export const PROFIT_FACE: ProfitLine[] = [
  { label: "I. Revenue from operations", level: 0, head: "REVENUE" },
  { label: "II. Other income", level: 0, head: "OTHER_INCOME" },
  { label: "III. Total income (I + II)", level: 0, step: "income", strong: true },
  { label: "IV. Expenses", level: 0, heading: true },
  { label: HEADS.MATERIALS, level: 1, head: "MATERIALS", optional: true },
  { label: HEADS.PURCHASES, level: 1, head: "PURCHASES", optional: true },
  { label: HEADS.INVENTORY_CHANGE, level: 1, head: "INVENTORY_CHANGE", optional: true },
  { label: HEADS.EMPLOYEE, level: 1, head: "EMPLOYEE" },
  { label: HEADS.FINANCE, level: 1, head: "FINANCE" },
  { label: HEADS.DEPRECIATION, level: 1, head: "DEPRECIATION" },
  { label: HEADS.OTHER_EXPENSES, level: 1, head: "OTHER_EXPENSES" },
  { label: "Total expenses", level: 0, step: "expenses", strong: true },
  { label: "V. Profit before exceptional and extraordinary items and tax (III - IV)", level: 0, step: "beforeExceptional", strong: true },
  { label: "VI. Exceptional items", level: 0, head: "EXCEPTIONAL" },
  { label: "VII. Profit before extraordinary items and tax (V - VI)", level: 0, step: "beforeExtraordinary", strong: true },
  { label: "VIII. Extraordinary items", level: 0, head: "EXTRAORDINARY" },
  { label: "IX. Profit before tax (VII - VIII)", level: 0, step: "beforeTax", strong: true },
  { label: "X. Tax expense", level: 0, heading: true },
  { label: "(1) Current tax", level: 1, head: "CURRENT_TAX" },
  { label: "(2) Deferred tax", level: 1, head: "DEFERRED_TAX" },
  { label: "XV. Profit or loss for the period", level: 0, step: "profit", strong: true },
];

/** Whose ledger a line of a note is, and the other name it goes by when its balance is on the other side. */
export type Party = { who: "customer" | "supplier"; as: string | null };
type NoteRow = { key: string; name: string; party?: Party; ledger?: boolean; now: Decimal; before: Decimal };
const PARTY_LINES = 8;

function partiesName({ who, as }: Party, count: number): string {
  if (as === "advance from customer") return `Advances from ${count} customers`;
  if (as === "advance to supplier") return `Advances to ${count} suppliers`;
  return `${count} ${who}s${as ? ` (${as})` : ""}`;
}

/** Puts a long list of customers or suppliers on one line, so the notes stay short enough to print. */
export function foldParties(lines: NoteRow[]): NoteRow[] {
  const kind = (l: NoteRow) => (l.party ? `${l.party.who}|${l.party.as ?? ""}` : null);
  const groups = new Map<string, NoteRow[]>();
  for (const l of lines) if (l.party) groups.set(kind(l)!, [...(groups.get(kind(l)!) ?? []), l]);
  const done = new Set<string>();
  return lines.flatMap((l) => {
    const k = kind(l);
    const all = k === null ? [] : groups.get(k)!;
    if (k === null || all.length <= PARTY_LINES) return [l];
    if (done.has(k)) return [];
    done.add(k);
    const sum = (pick: (x: NoteRow) => Decimal) => all.reduce((s, x) => s.plus(pick(x)), new Decimal(0));
    return [{ key: k, name: partiesName(l.party!, all.length), party: l.party, now: sum((x) => x.now), before: sum((x) => x.before) }];
  });
}

/** The notes in the order their headings appear, numbered from 1, for headings with something in either year. */
export function noteNumbers(...years: ReadonlyMap<Head, unknown[]>[]): Map<Head, number> {
  const order: Head[] = [...BALANCE_SHEET_FACE.flatMap((l) => (l.kind === "head" ? [l.head] : [])), ...PROFIT_FACE.flatMap((l) => (l.head ? [l.head] : []))];
  return new Map(order.filter((h) => years.some((y) => y.get(h)?.length)).map((h, i) => [h, i + 1]));
}
