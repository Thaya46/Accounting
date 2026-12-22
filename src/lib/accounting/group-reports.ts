/**
 * Group reports: the profit and loss and balance sheet of several workspaces side by side, with a
 * total. Each workspace's report is worked out as on its own, then ledgers with the same name (and
 * kind) are put on one row. Balances between the businesses are not taken out: a loan from one to
 * another stays an asset in one and a liability in the other.
 */
import { prisma } from "@/lib/db";
import { Decimal, dec, money2 } from "@/lib/money";
import { balanceSheet, profitAndLoss } from "./reports";

export type GroupWorkspace = { id: string; name: string; code: string; currency: string };
export type GroupRow = { name: string; amounts: string[]; total: string };
export type GroupSection = { key: string; label: string; rows: GroupRow[]; totals: string[]; total: string };
export type GroupReport = { columns: GroupWorkspace[]; sections: GroupSection[]; result: GroupRow };

/**
 * The workspaces a user can see reports of, in the given currency, and those left out because their
 * books are kept in another currency.
 */
export async function groupWorkspaces(userId: string, currency: string) {
  const reportsView = { some: { permission: { key: "REPORTS_VIEW" } } };
  const rows = await prisma.workspaceMembership.findMany({
    where: { userId, status: "ACTIVE", user: { status: "ACTIVE" }, workspace: { status: "ACTIVE" }, OR: [{ role: { permissions: reportsView } }, { permissions: reportsView }] },
    select: { workspace: { select: { id: true, name: true, code: true, defaultCurrency: true } } },
    orderBy: { workspace: { name: "asc" } },
  });
  const all = rows.map(({ workspace: w }) => ({ id: w.id, name: w.name, code: w.code, currency: w.defaultCurrency }));
  return { included: all.filter((w) => w.currency === currency), otherCurrency: all.filter((w) => w.currency !== currency) };
}

const key = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** Lines from each workspace, merged by name, in the order they first appear. */
function merge(columns: number, perColumn: { name: string; amount: string }[][]): GroupRow[] {
  const rows = new Map<string, { name: string; amounts: Decimal[] }>();
  perColumn.forEach((lines, c) => {
    for (const l of lines) {
      const k = key(l.name);
      let row = rows.get(k);
      if (!row) rows.set(k, (row = { name: l.name.trim(), amounts: Array.from({ length: columns }, () => new Decimal(0)) }));
      row.amounts[c] = row.amounts[c].plus(dec(l.amount));
    }
  });
  return [...rows.values()]
    .map((r) => ({ name: r.name, amounts: r.amounts.map(money2), total: money2(r.amounts.reduce((s, a) => s.plus(a), new Decimal(0))) }))
    .filter((r) => r.amounts.some((a) => !dec(a).isZero()))
    .sort((a, b) => dec(b.total).abs().cmp(dec(a.total).abs()) || a.name.localeCompare(b.name));
}

function section(key: string, label: string, columns: number, perColumn: { name: string; amount: string }[][], totals: string[]): GroupSection {
  return { key, label, rows: merge(columns, perColumn), totals, total: sum(totals) };
}

const sum = (xs: string[]) => money2(xs.reduce((s, x) => s.plus(dec(x)), new Decimal(0)));
const row = (name: string, amounts: string[]): GroupRow => ({ name, amounts, total: sum(amounts) });

/** Profit and loss for the same dates in every workspace. */
export async function groupProfitAndLoss(columns: GroupWorkspace[], from: string, to: string): Promise<GroupReport> {
  const reports = await Promise.all(columns.map((w) => profitAndLoss(w.id, from, to)));
  const n = columns.length;
  // Opening stock is an expense and closing stock takes one off, as on each workspace's own statement.
  const expenses = reports.map((r) => [
    ...r.expenses,
    ...(r.stock ? [{ name: "Opening stock", amount: r.stock.opening }, { name: "Closing stock", amount: dec(r.stock.closing).neg().toFixed(2) }] : []),
  ]);
  const spent = section("expenses", "Expenses", n, expenses, reports.map((r) => r.totalExpenses));
  // Opening stock first and closing stock last, as on a trading account.
  const at = (name: string) => (name === "Opening stock" ? -1 : name === "Closing stock" ? 1 : 0);
  spent.rows.sort((a, b) => at(a.name) - at(b.name));
  return {
    columns,
    sections: [section("income", "Income", n, reports.map((r) => r.income), reports.map((r) => r.totalIncome)), spent],
    result: row("Net profit", reports.map((r) => r.netProfit)),
  };
}

/** Balance sheet on the same date in every workspace. */
export async function groupBalanceSheet(columns: GroupWorkspace[], asOf: string): Promise<GroupReport & { balanced: boolean[] }> {
  const reports = await Promise.all(columns.map((w) => balanceSheet(w.id, asOf)));
  const n = columns.length;
  return {
    columns,
    sections: [
      section("assets", "Assets", n, reports.map((r) => r.assets), reports.map((r) => r.totalAssets)),
      section("liabilities", "Liabilities", n, reports.map((r) => r.liabilities), reports.map((r) => r.totalLiabilities)),
      section("equity", "Capital and reserves", n, reports.map((r) => [...r.equity, { name: "Profit and loss account", amount: r.currentEarnings }]), reports.map((r) => r.totalEquity)),
    ],
    result: row("Liabilities, capital and reserves", reports.map((r) => r.totalLiabilitiesAndEquity)),
    balanced: reports.map((r) => r.balanced),
  };
}
