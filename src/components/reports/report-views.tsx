import Link from "next/link";
import { BookOpen } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/feedback";
import { formatDate } from "@/lib/dates";
import { journalRef, txnRef } from "@/lib/ids";
import { Decimal, dec, money2 } from "@/lib/money";
import { cn, titleCaseEnum } from "@/lib/utils";
import { CLOSING_STOCK_ID } from "@/lib/accounting/stock-ids";
import type { LoadedReport } from "@/lib/dashboard/report-data";
import { beside, yearCells } from "@/lib/dashboard/compare";
import { shortRange } from "@/lib/dashboard/periods";
import { subtypeLabel } from "@/lib/dashboard/format";
import type { CsvRows } from "./report-actions";
import { EntryTypeBadge } from "./entry-type-badge";
import { LedgerTable, ledgerCsv } from "./ledger-table";
import {
  AccountRow,
  amt,
  BalancedBadge,
  EmptyRow,
  GrandTotalRow,
  SectionHeading,
  StatementColumnsHeader,
  StatementTable,
  SubtotalRow,
} from "./statement";

type Of<S extends LoadedReport["slug"]> = Extract<LoadedReport, { slug: S }>;

type ViewProps<S extends LoadedReport["slug"]> = { report: Of<S>; workspaceId: string; companyName: string };

const accountHref = (workspaceId: string, id: string, from?: string, to?: string) => {
  const q = from && to ? `?from=${from}&to=${to}` : "";
  return `/w/${workspaceId}/accounts/${id}${q}`;
};

/** The CSV headings of the figures: one column, or this year, last year and the change. */
const yearHeads = (years: [string, string] | null | undefined) => (years ? [...years, "Change"] : ["Amount"]);

function meta(title: string, companyName: string, period: string): CsvRows {
  return [[title, companyName], ["Period", period], ["Generated from posted journal entries only"], []];
}

// ───────────────────────────── Profit & Loss ─────────────────────────────

export function ProfitAndLossView({ report, workspaceId }: ViewProps<"profit-and-loss">) {
  const { data, previous: last, currency } = report;
  const net = dec(data.netProfit);
  const href = (id: string) => accountHref(workspaceId, id, data.from, data.to);
  const compared = last !== null;
  const cols = compared ? 3 : 1;
  const columns = compared ? [shortRange(data.from, data.to), shortRange(last.from, last.to), "Change"] : ["Amount"];
  const cells = (now: string, before?: string) => yearCells(compared, now, before);
  const income = beside(data.income, last?.income);
  const expenses = beside(data.expenses, last?.expenses);
  const stock = data.stock || last?.stock ? { opening: data.stock?.opening ?? "0.00", closing: data.stock?.closing ?? "0.00" } : null;
  const closing = (v: string | undefined) => money2(dec(v ?? 0).neg());
  return (
    <StatementTable columns={columns} className={compared ? "min-w-[640px]" : undefined}>
      <tbody>
        <StatementColumnsHeader columns={columns} />
        <SectionHeading cols={cols}>Income</SectionHeading>
        {income.length === 0 && <EmptyRow cols={cols}>No income posted in this period</EmptyRow>}
        {income.map(({ row: r, now, before }) => (
          <AccountRow key={r.id} code={r.code} name={r.name} amounts={cells(now, before)} currency={currency} href={href(r.id)} />
        ))}
        <SubtotalRow label="Total income" amounts={cells(data.totalIncome, last?.totalIncome)} currency={currency} />
        <SectionHeading cols={cols}>Expenses</SectionHeading>
        {expenses.length === 0 && <EmptyRow cols={cols}>No expenses posted in this period</EmptyRow>}
        {expenses.map(({ row: r, now, before }) => (
          <AccountRow key={r.id} code={r.code} name={r.name} amounts={cells(now, before)} currency={currency} href={href(r.id)} />
        ))}
        {stock && (
          <>
            <AccountRow name="Opening stock" amounts={cells(stock.opening, last?.stock?.opening)} currency={currency} href={`/w/${workspaceId}/inventory?to=${data.from}`} />
            <AccountRow
              name={
                <>
                  Less: closing stock <span className="text-xs text-muted-foreground">(goods still on hand)</span>
                </>
              }
              amounts={cells(closing(stock.closing), closing(last?.stock?.closing))}
              currency={currency}
              href={`/w/${workspaceId}/inventory?from=${data.from}&to=${data.to}`}
            />
          </>
        )}
        <SubtotalRow label="Total expenses" amounts={cells(data.totalExpenses, last?.totalExpenses)} currency={currency} />
        <tr aria-hidden>
          <td colSpan={cols + 1} className="h-3" />
        </tr>
        <GrandTotalRow label={compared ? "Net profit or loss" : net.isNegative() ? "Net loss" : "Net profit"} amounts={cells(data.netProfit, last?.netProfit)} currency={currency} tone={net.gt(0) ? "income" : net.lt(0) ? "expense" : null} />
      </tbody>
    </StatementTable>
  );
}

export function profitAndLossCsv(report: Of<"profit-and-loss">, companyName: string): CsvRows {
  const { data, previous: last } = report;
  const cells = (now: string, before?: string) => yearCells(last !== null, now, before);
  const less = (v: string | undefined) => money2(dec(v ?? 0).neg());
  return [
    ...meta("Profit and Loss", companyName, `${data.from} to ${data.to}`),
    ["Section", "Code", "Account", ...yearHeads(last && [`${data.from} to ${data.to}`, `${last.from} to ${last.to}`])],
    ...beside(data.income, last?.income).map((x) => ["Income", x.row.code, x.row.name, ...cells(x.now, x.before)]),
    ["Income", "", "Total income", ...cells(data.totalIncome, last?.totalIncome)],
    ...beside(data.expenses, last?.expenses).map((x) => ["Expenses", x.row.code, x.row.name, ...cells(x.now, x.before)]),
    ...(data.stock || last?.stock ? [["Expenses", "", "Opening stock", ...cells(data.stock?.opening ?? "0.00", last?.stock?.opening)], ["Expenses", "", "Less: closing stock", ...cells(less(data.stock?.closing), less(last?.stock?.closing))]] : []),
    ["Expenses", "", "Total expenses", ...cells(data.totalExpenses, last?.totalExpenses)],
    ["", "", last ? "Net profit or loss" : dec(data.netProfit).isNegative() ? "Net loss" : "Net profit", ...cells(data.netProfit, last?.netProfit)],
  ];
}

// ───────────────────────────── Balance sheet ─────────────────────────────

export function balanceSheetDifference(report: Of<"balance-sheet">) {
  return money2(dec(report.data.totalAssets).minus(dec(report.data.totalLiabilitiesAndEquity)));
}

export function BalanceSheetView({ report, workspaceId }: ViewProps<"balance-sheet">) {
  const { data, previous: last, currency } = report;
  const href = (id: string) => (id === CLOSING_STOCK_ID ? `/w/${workspaceId}/inventory?to=${data.asOf}` : accountHref(workspaceId, id));
  const compared = last !== null;
  const cols = compared ? 3 : 1;
  const columns = compared ? [formatDate(data.asOf), formatDate(last.asOf), "Change"] : ["Amount"];
  const cells = (now: string, before?: string) => yearCells(compared, now, before);
  const [assets, liabilities, equity] = [beside(data.assets, last?.assets), beside(data.liabilities, last?.liabilities), beside(data.equity, last?.equity)];
  const either = (now: string, before?: string) => !dec(now).isZero() || !dec(before ?? 0).isZero();
  return (
    <StatementTable columns={columns} className={compared ? "min-w-[640px]" : undefined}>
      <tbody>
        <StatementColumnsHeader columns={columns} />
        <SectionHeading cols={cols}>Assets</SectionHeading>
        {assets.length === 0 && <EmptyRow cols={cols}>No asset balances</EmptyRow>}
        {assets.map(({ row: r, now, before }) => (
          <AccountRow
            key={r.id}
            code={r.code}
            name={
              <>
                {r.name}
                {r.subtype && <span className="ml-2 text-xs text-muted-foreground">{subtypeLabel(r.subtype)}</span>}
              </>
            }
            amounts={cells(now, before)}
            currency={currency}
            href={href(r.id)}
          />
        ))}
        <GrandTotalRow label="Total assets" amounts={cells(data.totalAssets, last?.totalAssets)} currency={currency} />

        <SectionHeading cols={cols}>Liabilities</SectionHeading>
        {liabilities.length === 0 && <EmptyRow cols={cols}>No liability balances</EmptyRow>}
        {liabilities.map(({ row: r, now, before }) => (
          <AccountRow key={r.id} code={r.code} name={r.name} amounts={cells(now, before)} currency={currency} href={href(r.id)} />
        ))}
        <SubtotalRow label="Total liabilities" amounts={cells(data.totalLiabilities, last?.totalLiabilities)} currency={currency} />

        <SectionHeading cols={cols}>Equity</SectionHeading>
        {equity.map(({ row: r, now, before }) => (
          <AccountRow key={r.id} code={r.code} name={r.name} amounts={cells(now, before)} currency={currency} href={href(r.id)} />
        ))}
        <AccountRow name="Profit and loss account" amounts={cells(data.currentEarnings, last?.currentEarnings)} currency={currency} />
        {either(data.earnings.broughtForward, last?.earnings.broughtForward) && <AccountRow name="Brought forward from earlier years" amounts={cells(data.earnings.broughtForward, last?.earnings.broughtForward)} currency={currency} indent={2} muted />}
        <AccountRow name={compared ? "Profit for the year" : `Profit for ${data.earnings.year}${data.earnings.wholeYear ? "" : " to date"}`} amounts={cells(data.earnings.profit, last?.earnings.profit)} currency={currency} indent={2} muted />
        {either(data.earnings.transferred, last?.earnings.transferred) && <AccountRow name="Transferred to capital or reserves" amounts={cells(data.earnings.transferred, last?.earnings.transferred)} currency={currency} indent={2} muted />}
        {equity.length === 0 && !either(data.currentEarnings, last?.currentEarnings) && <EmptyRow cols={cols}>No equity balances</EmptyRow>}
        <SubtotalRow label="Total equity" amounts={cells(data.totalEquity, last?.totalEquity)} currency={currency} />
        <tr aria-hidden>
          <td colSpan={cols + 1} className="h-3" />
        </tr>
        <GrandTotalRow label="Total liabilities & equity" amounts={cells(data.totalLiabilitiesAndEquity, last?.totalLiabilitiesAndEquity)} currency={currency} />
      </tbody>
    </StatementTable>
  );
}

export function balanceSheetCsv(report: Of<"balance-sheet">, companyName: string): CsvRows {
  const { data, previous: last } = report;
  const cells = (now: string, before?: string) => yearCells(last !== null, now, before);
  const section = (name: string, now: typeof data.assets, before: typeof data.assets | undefined) => beside(now, before).map((x) => [name, x.row.code, x.row.name, ...cells(x.now, x.before)]);
  return [
    ...meta("Balance Sheet", companyName, `As of ${data.asOf}`),
    ["Section", "Code", "Account", ...yearHeads(last && [data.asOf, last.asOf])],
    ...section("Assets", data.assets, last?.assets),
    ["Assets", "", "Total assets", ...cells(data.totalAssets, last?.totalAssets)],
    ...section("Liabilities", data.liabilities, last?.liabilities),
    ["Liabilities", "", "Total liabilities", ...cells(data.totalLiabilities, last?.totalLiabilities)],
    ...section("Equity", data.equity, last?.equity),
    ["Equity", "", "Profit and loss account", ...cells(data.currentEarnings, last?.currentEarnings)],
    ["Equity", "", "  Brought forward from earlier years", ...cells(data.earnings.broughtForward, last?.earnings.broughtForward)],
    ["Equity", "", last ? "  Profit for the year" : `  Profit for ${data.earnings.year}`, ...cells(data.earnings.profit, last?.earnings.profit)],
    ["Equity", "", "  Transferred to capital or reserves", ...cells(data.earnings.transferred, last?.earnings.transferred)],
    ["Equity", "", "Total equity", ...cells(data.totalEquity, last?.totalEquity)],
    ["", "", "Total liabilities & equity", ...cells(data.totalLiabilitiesAndEquity, last?.totalLiabilitiesAndEquity)],
    ["", "", "Balanced", data.balanced ? "Yes" : `No (difference ${balanceSheetDifference(report)})`],
  ];
}

// ───────────────────────────── Trial balance ─────────────────────────────

const TYPE_HEADINGS: Record<string, string> = { ASSET: "Assets", LIABILITY: "Liabilities", EQUITY: "Equity", INCOME: "Income", EXPENSE: "Expenses" };

export function TrialBalanceView({ report, workspaceId }: ViewProps<"trial-balance">) {
  const { data, previous: last, currency } = report;
  const all = trialLines(report);
  const groups = Object.keys(TYPE_HEADINGS)
    .map((type) => ({ type, lines: all.filter((l) => l.type === type) }))
    .filter((g) => g.lines.length);
  const shown = (v: string) => (dec(v).isZero() ? null : v);
  const columns = last ? [data.asOf, last.asOf].flatMap((d) => [`Debit ${formatDate(d)}`, `Credit ${formatDate(d)}`]) : ["Debit", "Credit"];
  return (
    <StatementTable columns={columns} className={last ? "min-w-[760px]" : undefined}>
      <tbody>
        <StatementColumnsHeader columns={columns} />
        {groups.length === 0 && (
          <tr>
            <td colSpan={columns.length + 1} className="px-5 py-10 text-center text-sm text-muted-foreground">
              No posted balances as of {formatDate(data.asOf)}.
            </td>
          </tr>
        )}
        {groups.map((g) => (
          <TrialGroup key={g.type} heading={TYPE_HEADINGS[g.type]!} cols={columns.length}>
            {g.lines.map((l) => (
              <AccountRow
                key={l.id}
                code={l.code}
                name={l.name}
                amounts={l.figures.map(shown)}
                currency={currency}
                href={accountHref(workspaceId, l.id)}
              />
            ))}
          </TrialGroup>
        ))}
        <tr aria-hidden>
          <td colSpan={columns.length + 1} className="h-3" />
        </tr>
        <GrandTotalRow label="Total" amounts={[data.totalDebit, data.totalCredit, ...(last ? [last.totalDebit, last.totalCredit] : [])]} currency={currency} />
      </tbody>
    </StatementTable>
  );
}

/** Every ledger in either year, with this year's debit and credit, then last year's when compared. */
function trialLines(report: Of<"trial-balance">) {
  const { data, previous: last } = report;
  const old = new Map((last?.lines ?? []).map((l) => [l.id, l]));
  const now = new Set(data.lines.map((l) => l.id));
  const rows = [
    ...data.lines.map((l) => ({ ...l, figures: [l.debit, l.credit, ...(last ? [old.get(l.id)?.debit ?? "0.00", old.get(l.id)?.credit ?? "0.00"] : [])] })),
    ...(last?.lines ?? []).filter((l) => !now.has(l.id)).map((l) => ({ ...l, figures: ["0.00", "0.00", l.debit, l.credit] })),
  ];
  return last ? rows.sort((a, b) => a.code.localeCompare(b.code)) : rows;
}

function TrialGroup({ heading, cols, children }: { heading: string; cols: number; children: React.ReactNode }) {
  return (
    <>
      <SectionHeading cols={cols}>{heading}</SectionHeading>
      {children}
    </>
  );
}

export function trialBalanceCsv(report: Of<"trial-balance">, companyName: string): CsvRows {
  const { data, previous: last } = report;
  const order = Object.keys(TYPE_HEADINGS);
  return [
    ...meta("Trial Balance", companyName, `As of ${data.asOf}`),
    ["Type", "Code", "Account", ...(last ? [`Debit ${data.asOf}`, `Credit ${data.asOf}`, `Debit ${last.asOf}`, `Credit ${last.asOf}`] : ["Debit", "Credit"])],
    ...trialLines(report).sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)).map((l) => [titleCaseEnum(l.type), l.code, l.name, ...l.figures]),
    ["", "", "Total", data.totalDebit, data.totalCredit, ...(last ? [last.totalDebit, last.totalCredit] : [])],
    ["", "", "Balanced", data.balanced ? "Yes" : "No"],
  ];
}

// ───────────────────────────── Cash flow ─────────────────────────────

const ACTIVITIES = [
  { key: "operating", heading: "Operating activities", total: "Net cash from operating activities" },
  { key: "investing", heading: "Investing activities", total: "Net cash from investing activities" },
  { key: "financing", heading: "Financing activities", total: "Net cash from financing activities" },
] as const;

export function CashFlowView({ report, workspaceId }: ViewProps<"cash-flow">) {
  const { data, previous: last, currency } = report;
  const change = dec(data.netChange);
  const compared = last !== null;
  const cols = compared ? 3 : 1;
  const columns = compared ? [shortRange(data.from, data.to), shortRange(last.from, last.to), "Change"] : ["Amount"];
  const cells = (now: string, before?: string) => yearCells(compared, now, before);
  return (
    <StatementTable columns={columns} className={compared ? "min-w-[640px]" : undefined}>
      <tbody>
        <StatementColumnsHeader columns={columns} />
        <AccountRow name={<span className="font-medium">Opening cash balance</span>} amounts={cells(data.openingCash, last?.openingCash)} currency={currency} indent={0} />
        {ACTIVITIES.map((a) => {
          const section = data[a.key];
          const items = beside(section.items, last?.[a.key].items);
          return (
            <Activity key={a.key} heading={a.heading} cols={cols}>
              {items.length === 0 && <EmptyRow cols={cols}>No cash movements</EmptyRow>}
              {items.map(({ row: i, now, before }) => (
                <AccountRow
                  key={i.id}
                  code={i.code}
                  name={
                    <>
                      {i.name}
                      <span className="ml-2 text-xs text-muted-foreground">{dec(i.amount).isNegative() ? "paid" : "received"}</span>
                    </>
                  }
                  amounts={cells(now, before)}
                  currency={currency}
                  href={accountHref(workspaceId, i.id, data.from, data.to)}
                />
              ))}
              <SubtotalRow label={a.total} amounts={cells(section.total, last?.[a.key].total)} currency={currency} />
            </Activity>
          );
        })}
        <tr aria-hidden>
          <td colSpan={cols + 1} className="h-3" />
        </tr>
        <SubtotalRow
          label={compared ? "Net change in cash" : change.isNegative() ? "Net decrease in cash" : "Net increase in cash"}
          amounts={cells(data.netChange, last?.netChange)}
          currency={currency}
          className={cn(change.gt(0) && "text-income", change.lt(0) && "text-expense")}
        />
        <GrandTotalRow label="Closing cash balance" amounts={cells(data.closingCash, last?.closingCash)} currency={currency} />
      </tbody>
    </StatementTable>
  );
}

function Activity({ heading, cols, children }: { heading: string; cols: number; children: React.ReactNode }) {
  return (
    <>
      <SectionHeading cols={cols}>{heading}</SectionHeading>
      {children}
    </>
  );
}

export function CashCheckBadge({ report }: { report: Of<"cash-flow"> }) {
  return report.reconciles ? (
    <Badge variant="success">Agrees with bank, cash &amp; wallet balances ✓</Badge>
  ) : (
    <Badge variant="warning">Ledger cash balance is {amt(report.ledgerCash, report.currency)}</Badge>
  );
}

export function cashFlowCsv(report: Of<"cash-flow">, companyName: string): CsvRows {
  const { data, previous: last } = report;
  const cells = (now: string, before?: string) => yearCells(last !== null, now, before);
  const rows: CsvRows = [...meta("Cash Flow Statement", companyName, `${data.from} to ${data.to}`), ["Section", "Code", "Account", ...yearHeads(last && [`${data.from} to ${data.to}`, `${last.from} to ${last.to}`])]];
  rows.push(["", "", "Opening cash balance", ...cells(data.openingCash, last?.openingCash)]);
  for (const a of ACTIVITIES) {
    for (const x of beside(data[a.key].items, last?.[a.key].items)) rows.push([a.heading, x.row.code, x.row.name, ...cells(x.now, x.before)]);
    rows.push([a.heading, "", a.total, ...cells(data[a.key].total, last?.[a.key].total)]);
  }
  rows.push(["", "", "Net change in cash", ...cells(data.netChange, last?.netChange)], ["", "", "Closing cash balance", ...cells(data.closingCash, last?.closingCash)]);
  return rows;
}

// ───────────────────────────── General ledger ─────────────────────────────

export function GeneralLedgerView({ report, workspaceId }: ViewProps<"general-ledger">) {
  const { data, currency } = report;
  if (!data) {
    return (
      <EmptyState
        icon={BookOpen}
        title={report.accountId === null && report.accounts.length ? "Choose an account" : "No accounts"}
        description="Pick an account above to see every posting with its running balance."
        className="py-14"
      />
    );
  }
  return <LedgerTable workspaceId={workspaceId} data={data} currency={currency} />;
}

export function AccountPicker({
  basePath,
  workspaceId,
  report,
}: {
  basePath: string;
  workspaceId: string;
  report: Of<"general-ledger">;
}) {
  const { period } = report;
  const groups = Object.keys(TYPE_HEADINGS).map((type) => ({ type, accounts: report.accounts.filter((a) => a.type === type) }));
  return (
    <form method="get" action={basePath} className="flex flex-wrap items-end gap-2 print:hidden">
      {period.preset === "custom" ? (
        <>
          <input type="hidden" name="period" value="custom" />
          <input type="hidden" name="from" value={period.from} />
          <input type="hidden" name="to" value={period.to} />
        </>
      ) : (
        <input type="hidden" name="period" value={period.preset} />
      )}
      <label className="grid min-w-0 flex-1 gap-1 text-xs font-medium text-muted-foreground sm:max-w-md">
        Account
        <NativeSelect name="accountId" defaultValue={report.accountId ?? ""} required className="text-foreground">
          <option value="" disabled>
            Select an account…
          </option>
          {groups.map((g) =>
            g.accounts.length ? (
              <optgroup key={g.type} label={TYPE_HEADINGS[g.type]}>
                {g.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name}
                    {a.isActive ? "" : " (inactive)"}
                  </option>
                ))}
              </optgroup>
            ) : null,
          )}
        </NativeSelect>
      </label>
      <Button type="submit" size="sm">
        View ledger
      </Button>
      {report.data && (
        <Button asChild size="sm" variant="ghost">
          <Link href={accountHref(workspaceId, report.data.account.id, period.from, period.to)}>Open account page</Link>
        </Button>
      )}
    </form>
  );
}

// ───────────────────────────── Journal register ─────────────────────────────

export function JournalView({ report, workspaceId }: ViewProps<"journal">) {
  const { data, currency } = report;
  if (data.length === 0) {
    return <EmptyState icon={BookOpen} title="No journal entries in this period" className="py-14" />;
  }
  const totalDebit = data.reduce((s, e) => s.plus(dec(e.totalDebit)), new Decimal(0));
  const totalCredit = data.reduce((s, e) => s.plus(dec(e.totalCredit)), new Decimal(0));
  const zero = (v: string) => dec(v).isZero();
  return (
    <div className="relative overflow-x-auto scrollbar-thin">
      <table className="w-full min-w-[760px] text-sm">
        <thead className="border-b bg-muted/50">
          <tr className="text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <th scope="col" className="h-10 w-[120px] px-3 pl-5">Date</th>
            <th scope="col" className="px-3">Entry / account</th>
            <th scope="col" className="w-[150px] px-3 text-right">Debit</th>
            <th scope="col" className="w-[150px] px-3 pr-5 text-right">Credit</th>
          </tr>
        </thead>
        {data.map((e) => (
          <tbody key={e.id} id={`je-${e.number}`} className="print-avoid-break border-b">
            <tr className="bg-muted/25">
              <td className="whitespace-nowrap px-3 py-2 pl-5 align-top text-muted-foreground">{formatDate(e.date)}</td>
              <td className="px-3 py-2" colSpan={3}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-mono text-xs font-semibold">{journalRef(e.number)}</span>
                  {e.type !== "STANDARD" && <EntryTypeBadge type={e.type} />}
                  <span className="font-medium">{e.description}</span>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Posted by {e.postedByName}
                  {e.transaction && (
                    <>
                      {" · "}
                      <Link href={`/w/${workspaceId}/transactions/${e.transaction.id}`} className="font-medium text-primary hover:underline">
                        {txnRef(e.transaction.number)}
                      </Link>
                      {" · entered by "}
                      {e.transaction.createdByName}
                    </>
                  )}
                </div>
              </td>
            </tr>
            {e.lines.map((l, i) => (
              <tr key={i}>
                <td />
                <td className={cn("px-3 py-1", zero(l.debit) ? "pl-10" : "pl-5")}>
                  <span className="mr-2 font-mono text-xs text-muted-foreground">{l.code}</span>
                  {l.name}
                  {l.description && l.description !== e.description && <span className="ml-2 text-xs text-muted-foreground">— {l.description}</span>}
                </td>
                <td className="tabular whitespace-nowrap px-3 py-1 text-right">{zero(l.debit) ? "" : amt(l.debit, currency)}</td>
                <td className="tabular whitespace-nowrap px-3 py-1 pr-5 text-right">{zero(l.credit) ? "" : amt(l.credit, currency)}</td>
              </tr>
            ))}
            <tr className="text-xs text-muted-foreground">
              <td />
              <td className="px-3 pb-2 pt-1 text-right">Entry total</td>
              <td className="tabular whitespace-nowrap border-t px-3 pb-2 pt-1 text-right">{amt(e.totalDebit, currency)}</td>
              <td className="tabular whitespace-nowrap border-t px-3 pb-2 pt-1 pr-5 text-right">{amt(e.totalCredit, currency)}</td>
            </tr>
          </tbody>
        ))}
        <tfoot>
          <tr className="bg-muted/50 font-semibold">
            <td className="border-t border-b-[3px] border-double px-3 py-3 pl-5" colSpan={2}>
              Total · {data.length} {data.length === 1 ? "entry" : "entries"}
            </td>
            <td className="tabular whitespace-nowrap border-t border-b-[3px] border-double px-3 py-3 text-right">{amt(money2(totalDebit), currency)}</td>
            <td className="tabular whitespace-nowrap border-t border-b-[3px] border-double px-3 py-3 pr-5 text-right">{amt(money2(totalCredit), currency)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function journalTotalsBalanced(report: Of<"journal">) {
  const d = report.data.reduce((s, e) => s.plus(dec(e.totalDebit)), new Decimal(0));
  const c = report.data.reduce((s, e) => s.plus(dec(e.totalCredit)), new Decimal(0));
  return d.eq(c);
}

export function journalCsv(report: Of<"journal">, companyName: string): CsvRows {
  const { period } = report;
  const rows: CsvRows = [
    ...meta("Journal Register", companyName, `${period.from} to ${period.to}`),
    ["Date", "JE", "Entry type", "Entry description", "Posted by", "Transaction", "Entered by", "Account code", "Account", "Line description", "Debit", "Credit"],
  ];
  for (const e of report.data) {
    for (const l of e.lines) {
      rows.push([
        e.date,
        journalRef(e.number),
        e.type,
        e.description,
        e.postedByName,
        e.transaction ? txnRef(e.transaction.number) : "",
        e.transaction?.createdByName ?? "",
        l.code,
        l.name,
        l.description ?? "",
        l.debit,
        l.credit,
      ]);
    }
  }
  return rows;
}

export { ledgerCsv };
