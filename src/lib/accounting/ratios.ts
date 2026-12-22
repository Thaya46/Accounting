/**
 * Ratio analysis, as in Tally: the main balances (working capital, cash, bank,
 * debtors, creditors, stock, sales, purchases, profit) and the ratios built on
 * them. The balance-sheet side comes from the balance sheet on the last day,
 * and the trading side from the Trading and Profit & Loss account for the
 * period, so the figures here always agree with those two statements.
 */
import { prisma } from "@/lib/db";
import { addDays, parseISODate } from "@/lib/dates";
import { Decimal, dec, money2 } from "@/lib/money";
import { balanceSheet } from "./reports";
import { CLOSING_STOCK_ID } from "./stock-ids";
import { tallyTradingAndPnL } from "./tally-reports";

/** Where a balance-sheet ledger counts. */
export type Head = "cash" | "bank" | "debtors" | "stock" | "otherCurrentAssets" | "creditors" | "otherCurrentLiabilities" | "bankOd" | "loans" | "other";

const GROUP_HEADS: [string, Head][] = [
  ["sundry debtors", "debtors"],
  ["bank accounts", "bank"],
  ["cash-in-hand", "cash"],
  ["stock-in-hand", "stock"],
  ["sundry creditors", "creditors"],
  ["bank od a/c", "bankOd"],
  ["current assets", "otherCurrentAssets"],
  ["current liabilities", "otherCurrentLiabilities"],
  ["loans (liability)", "loans"],
];

/** For ledgers outside the Tally groups. */
function headBySubtype(type: string, subtype: string | null): Head {
  if (type === "ASSET") {
    if (subtype === "BANK") return "bank";
    if (subtype === "CASH" || subtype === "WALLET") return "cash";
    if (subtype === "RECEIVABLE") return "debtors";
    if (subtype === "INVENTORY") return "stock";
    if (subtype === "FIXED_ASSET" || subtype === "INVESTMENT") return "other";
    return "otherCurrentAssets";
  }
  if (type === "LIABILITY") {
    if (subtype === "PAYABLE") return "creditors";
    if (subtype === "LOAN") return "loans";
    return "otherCurrentLiabilities";
  }
  return "other";
}

/** Walks up from the ledger's group to the first group that decides where it counts. */
export function headFor(
  account: { type: string; subtype: string | null; groupId: string | null },
  groups: Map<string, { name: string; parentGroupId: string | null }>,
): Head {
  const seen = new Set<string>();
  for (let id = account.groupId; id && !seen.has(id); ) {
    seen.add(id);
    const g = groups.get(id);
    if (!g) break;
    const hit = GROUP_HEADS.find(([name]) => name === g.name.trim().toLowerCase());
    if (hit) return hit[1];
    id = g.parentGroupId;
  }
  // A ledger in a group of its own making (Fixed Assets, Investments, Suspense...) isn't current.
  return account.groupId && groups.has(account.groupId) ? "other" : headBySubtype(account.type, account.subtype);
}

export type RatioValue = {
  key: string;
  label: string;
  /** The figure, or null when it can't be worked out (nothing to divide by). */
  value: string | null;
  unit: "ratio" | "percent" | "days" | "times";
  formula: string;
  /** Why there's no figure. */
  reason?: string;
};

const ratio = (a: Decimal, b: Decimal, scale = 1) => (b.isZero() ? null : a.div(b).times(scale));
const fixed = (v: Decimal | null, places = 2) => (v === null ? null : v.toDecimalPlaces(places).toFixed(places));

/**
 * `today` stops the day count for a period still running, so debtor and
 * creditor days compare balances with the sales and purchases made so far.
 */
export async function ratioAnalysis(workspaceId: string, from: string, to: string, today: string = to) {
  const [sheet, trading, accounts, groups] = await Promise.all([
    balanceSheet(workspaceId, to),
    tallyTradingAndPnL(workspaceId, from, to),
    prisma.account.findMany({ where: { workspaceId }, select: { id: true, type: true, subtype: true, groupId: true } }),
    prisma.accountGroup.findMany({ where: { workspaceId }, select: { id: true, name: true, parentGroupId: true } }),
  ]);
  const groupMap = new Map(groups.map((g) => [g.id, g]));
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const heads = new Map<Head, Decimal>();
  const put = (h: Head, v: Decimal) => heads.set(h, (heads.get(h) ?? new Decimal(0)).plus(v));
  for (const r of sheet.assets) {
    const a = accountMap.get(r.id);
    put(r.id === CLOSING_STOCK_ID ? "stock" : a ? headFor(a, groupMap) : "otherCurrentAssets", dec(r.amount));
  }
  for (const r of sheet.liabilities) {
    const a = accountMap.get(r.id);
    put(a ? headFor(a, groupMap) : "otherCurrentLiabilities", dec(r.amount));
  }
  const h = (k: Head) => heads.get(k) ?? new Decimal(0);

  const currentAssets = h("cash").plus(h("bank")).plus(h("debtors")).plus(h("stock")).plus(h("otherCurrentAssets"));
  const currentLiabilities = h("creditors").plus(h("otherCurrentLiabilities"));
  const workingCapital = currentAssets.minus(currentLiabilities);
  const debt = h("loans").plus(h("bankOd"));
  const equity = dec(sheet.totalEquity);

  const t = trading.trading;
  const sales = dec(t.totalSales);
  const purchases = dec(t.totalPurchases);
  const grossProfit = t.isGrossProfit ? dec(t.grossProfit) : dec(t.grossProfit).neg();
  const netProfit = trading.pl.isNetProfit ? dec(trading.pl.netProfit) : dec(trading.pl.netProfit).neg();
  const openingStock = dec(t.openingStock);
  const closingStock = dec(t.closingStock);
  const costOfSales = openingStock.plus(purchases).plus(dec(t.totalDirectExpenses)).minus(closingStock);
  const operatingCost = costOfSales.plus(dec(trading.pl.totalIndirectExpenses));
  const averageStock = openingStock.plus(closingStock).div(2);
  const daysTo = today >= from && today < to ? today : to;
  const days = Math.round((parseISODate(addDays(daysTo, 1)).getTime() - parseISODate(from).getTime()) / 86_400_000);

  const noSales = "There are no sales in this period.";
  const ratios: RatioValue[] = [
    { key: "current", label: "Current ratio", value: fixed(ratio(currentAssets, currentLiabilities)), unit: "ratio", formula: "Current assets ÷ current liabilities", reason: "There are no current liabilities." },
    { key: "quick", label: "Quick ratio", value: fixed(ratio(currentAssets.minus(h("stock")), currentLiabilities)), unit: "ratio", formula: "(Current assets − stock) ÷ current liabilities", reason: "There are no current liabilities." },
    {
      key: "debt-equity", label: "Debt / equity", value: equity.gt(0) ? fixed(ratio(debt, equity)) : null, unit: "ratio", formula: "Loans and bank OD ÷ capital, reserves and profit",
      reason: equity.gt(0) ? undefined : "Capital and profit add up to nothing or less.",
    },
    { key: "gross-profit", label: "Gross profit %", value: fixed(ratio(grossProfit, sales, 100)), unit: "percent", formula: "Gross profit ÷ sales × 100", reason: noSales },
    { key: "net-profit", label: "Net profit %", value: fixed(ratio(netProfit, sales, 100)), unit: "percent", formula: "Net profit ÷ sales × 100", reason: noSales },
    { key: "operating-cost", label: "Operating cost %", value: fixed(ratio(operatingCost, sales, 100)), unit: "percent", formula: "(Cost of sales + indirect expenses) ÷ sales × 100", reason: noSales },
    { key: "receivable-days", label: "Receivables in days", value: fixed(ratio(h("debtors").times(days), sales), 0), unit: "days", formula: `Sundry debtors ÷ sales × ${days} days`, reason: noSales },
    { key: "payable-days", label: "Payables in days", value: fixed(ratio(h("creditors").times(days), purchases), 0), unit: "days", formula: `Sundry creditors ÷ purchases × ${days} days`, reason: "There are no purchases in this period." },
    { key: "inventory-turnover", label: "Inventory turnover", value: averageStock.gt(0) ? fixed(ratio(costOfSales, averageStock)) : null, unit: "times", formula: "Cost of sales ÷ average stock", reason: "There's no stock at either end of the period." },
    {
      key: "return-on-equity", label: "Return on investment %", value: equity.gt(0) ? fixed(ratio(netProfit, equity, 100)) : null, unit: "percent", formula: "Net profit ÷ capital, reserves and profit × 100",
      reason: equity.gt(0) ? undefined : "Capital and profit add up to nothing or less.",
    },
    {
      key: "return-on-working-capital", label: "Return on working capital %", value: workingCapital.gt(0) ? fixed(ratio(netProfit, workingCapital, 100)) : null, unit: "percent", formula: "Net profit ÷ working capital × 100",
      reason: workingCapital.gt(0) ? undefined : "Working capital is nothing or less.",
    },
    {
      key: "working-capital-turnover", label: "Working capital turnover", value: workingCapital.gt(0) ? fixed(ratio(sales, workingCapital)) : null, unit: "times", formula: "Sales ÷ working capital",
      reason: workingCapital.gt(0) ? undefined : "Working capital is nothing or less.",
    },
  ].map((r) => (r.value === null ? r : { ...r, reason: undefined })) as RatioValue[];

  return {
    from,
    to,
    days,
    daysTo,
    balances: {
      workingCapital: money2(workingCapital),
      currentAssets: money2(currentAssets),
      currentLiabilities: money2(currentLiabilities),
      cash: money2(h("cash")),
      bank: money2(h("bank")),
      bankOd: money2(h("bankOd")),
      debtors: money2(h("debtors")),
      creditors: money2(h("creditors")),
      stock: money2(h("stock")),
      loans: money2(h("loans")),
      equity: money2(equity),
    },
    trading: {
      sales: money2(sales),
      purchases: money2(purchases),
      costOfSales: money2(costOfSales),
      grossProfit: money2(grossProfit),
      netProfit: money2(netProfit),
    },
    ratios,
    balanced: sheet.balanced,
  };
}

export type RatioAnalysis = Awaited<ReturnType<typeof ratioAnalysis>>;
