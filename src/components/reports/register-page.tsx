import Link from "next/link";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { periodPresets, resolvePeriod } from "@/lib/dashboard/periods";
import { REGISTER_VOUCHER_LIMIT, registerMonths, registerVouchers, type RegisterKind } from "@/lib/accounting/registers";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { PeriodControls } from "@/components/reports/period-controls";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { cn } from "@/lib/utils";

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

const TEXT = {
  sales: { title: "Sales register", slug: "sales-register", ledgers: "sales", doc: "Invoice", note: "Credit note", group: "Sales Accounts" },
  purchase: { title: "Purchase register", slug: "purchase-register", ledgers: "purchase", doc: "Bill", note: "Debit note", group: "Purchase Accounts" },
} as const;

/** Shared by the sales and purchase register pages. */
export async function RegisterPage({ kind, workspaceId, sp }: { kind: RegisterKind; workspaceId: string; sp: Search }) {
  const ctx = await requireWorkspace(workspaceId, "REPORTS_VIEW");
  const ws = ctx.workspace;
  const text = TEXT[kind];
  const today = todayInTimeZone(ws.timeZone);
  const period = resolvePeriod({ period: one(sp.period), from: one(sp.from), to: one(sp.to) }, today, ws.fyStartMonth);
  const basePath = `/w/${ws.id}/reports/${text.slug}`;
  const keep = { period: period.preset === "custom" ? "custom" : period.preset, from: period.preset === "custom" ? period.from : null, to: period.preset === "custom" ? period.to : null };
  const withKeep = (extra: Record<string, string>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...keep, ...extra })) if (v) q.set(k, v);
    return `${basePath}?${q}`;
  };
  const money = (v: string) => formatMoney(v, ws.defaultCurrency, { decimals: true });
  const company = ws.companyName || ws.name;
  const summary = await registerMonths(ws.id, kind, period.from, period.to);

  const header = (actions: React.ReactNode) => (
    <PageHeader
      title={text.title}
      description={`Every voucher that went through the ${text.ledgers} ledgers, month by month. The total matches ${text.ledgers === "sales" ? "sales" : "purchases"} in the Trading account.`}
      actions={actions}
    />
  );

  const month = one(sp.month);
  const picked = month === "all" ? { label: period.label, from: period.from, to: period.to } : summary.months.find((m) => m.month === month);
  if (picked) {
    const list = await registerVouchers(ws.id, kind, picked.from, picked.to);
    const csv: CsvRows = [
      [text.title, company],
      ["Period", `${picked.from} to ${picked.to}`],
      [],
      ["Date", "Voucher", "Type", "Party", "Narration", "Amount", "GST", `${text.doc} value`],
      ...list.vouchers.map((v) => [v.date, v.number, typeLabel(v, text), v.party ?? "", v.narration, v.amount, v.tax ?? "", v.total ?? ""]),
      ["", "", "", "", "Total", list.total, "", ""],
    ];
    return (
      <>
        {header(<ReportActions filename={`${text.slug}-${picked.from}-to-${picked.to}.csv`} rows={csv} />)}
        <div className="mb-4 flex flex-wrap items-center gap-3 print:hidden">
          <Button asChild variant="outline" size="sm">
            <Link href={withKeep({})}>
              <ArrowLeft /> All months
            </Link>
          </Button>
          <span className="text-sm font-semibold">{picked.label}</span>
          <span className="text-sm text-muted-foreground">
            {formatDate(picked.from)} to {formatDate(picked.to)}
          </span>
        </div>
        {list.more && (
          <Alert variant="warning" className="mb-4">
            Showing the first {REGISTER_VOUCHER_LIMIT.toLocaleString("en-IN")} vouchers. Pick a single month to see the rest.
          </Alert>
        )}
        {list.vouchers.length ? (
          <Card className="overflow-hidden">
            <Table>
              <THead>
                <TR>
                  <TH>Date</TH>
                  <TH>Voucher</TH>
                  <TH>Party / narration</TH>
                  <TH className="text-right">Amount</TH>
                  <TH className="text-right">GST</TH>
                  <TH className="text-right">{text.doc} value</TH>
                </TR>
              </THead>
              <TBody>
                {list.vouchers.map((v) => (
                  <TR key={v.entryId}>
                    <TD className="whitespace-nowrap">{formatDate(v.date)}</TD>
                    <TD className="whitespace-nowrap">
                      {v.transactionId ? (
                        <Link href={`/w/${ws.id}/transactions/${v.transactionId}`} className="font-medium text-primary hover:underline">
                          {v.number}
                        </Link>
                      ) : (
                        <span className="font-medium">{v.number}</span>
                      )}
                      <span className="mt-0.5 block">
                        <Badge variant={v.reversal ? "warning" : v.kind === "note" ? "secondary" : "muted"}>{typeLabel(v, text)}</Badge>
                      </span>
                    </TD>
                    <TD className="max-w-md">
                      {v.party && <span className="block truncate font-medium">{v.party}</span>}
                      <span className="block truncate text-xs text-muted-foreground">{v.narration}</span>
                    </TD>
                    <TD className={cn("tabular text-right font-medium", dec(v.amount).lt(0) && "text-destructive")}>{money(v.amount)}</TD>
                    <TD className="tabular text-right text-muted-foreground">{v.tax === null ? "" : money(v.tax)}</TD>
                    <TD className="tabular text-right text-muted-foreground">{v.total === null ? "" : money(v.total)}</TD>
                  </TR>
                ))}
              </TBody>
              <TFoot>
                <TR>
                  <TD colSpan={3} className="font-semibold">
                    Total ({list.vouchers.length} {list.vouchers.length === 1 ? "voucher" : "vouchers"})
                  </TD>
                  <TD className="tabular text-right font-semibold">{money(list.total)}</TD>
                  <TD colSpan={2} />
                </TR>
              </TFoot>
            </Table>
          </Card>
        ) : (
          <EmptyState title="No vouchers" description={`Nothing went through the ${text.ledgers} ledgers in ${picked.label}.`} />
        )}
      </>
    );
  }

  const csv: CsvRows = [
    [text.title, company],
    ["Period", `${period.from} to ${period.to}`],
    [],
    ["Month", "Vouchers", "Amount", "Running total"],
    ...summary.months.map((m) => [m.label, m.vouchers, m.amount, m.running]),
    ["Total", summary.vouchers, summary.total, ""],
  ];
  return (
    <>
      {header(<ReportActions filename={`${text.slug}-${period.from}-to-${period.to}.csv`} rows={csv} />)}
      <PeriodControls basePath={basePath} current={period} presets={periodPresets(today, ws.fyStartMonth)} className="mb-6" />
      {!summary.ledgers.length && (
        <Alert variant="info" className="mb-4">
          There are no {text.ledgers} ledgers yet. Ledgers under {text.group} are counted here.
        </Alert>
      )}
      <Card className="overflow-hidden">
        <Table>
          <THead>
            <TR>
              <TH>Month</TH>
              <TH className="text-right">Vouchers</TH>
              <TH className="text-right">Amount</TH>
              <TH className="text-right">Running total</TH>
              <TH className="w-8 print:hidden" />
            </TR>
          </THead>
          <TBody>
            {summary.months.map((m) => (
              <TR key={m.month} className="group">
                <TD className="font-medium">
                  <Link href={withKeep({ month: m.month })} className="hover:text-primary hover:underline">
                    {m.label}
                  </Link>
                </TD>
                <TD className="tabular text-right text-muted-foreground">{m.vouchers || ""}</TD>
                <TD className={cn("tabular text-right font-medium", dec(m.amount).lt(0) && "text-destructive")}>{m.vouchers ? money(m.amount) : ""}</TD>
                <TD className="tabular text-right text-muted-foreground">{money(m.running)}</TD>
                <TD className="print:hidden">
                  <Link href={withKeep({ month: m.month })} aria-label={`Open ${m.label}`} className="text-muted-foreground group-hover:text-primary">
                    <ChevronRight className="h-4 w-4" aria-hidden />
                  </Link>
                </TD>
              </TR>
            ))}
          </TBody>
          <TFoot>
            <TR>
              <TD className="font-semibold">Total</TD>
              <TD className="tabular text-right font-semibold">{summary.vouchers}</TD>
              <TD className="tabular text-right font-semibold">{money(summary.total)}</TD>
              <TD colSpan={2} className="text-right print:hidden">
                {summary.vouchers > 0 && (
                  <Link href={withKeep({ month: "all" })} className="text-sm font-medium text-primary hover:underline">
                    All vouchers
                  </Link>
                )}
              </TD>
            </TR>
          </TFoot>
        </Table>
      </Card>
    </>
  );
}

function typeLabel(v: { kind: "document" | "note" | "other"; reversal: boolean }, text: { doc: string; note: string }) {
  const base = v.kind === "document" ? text.doc : v.kind === "note" ? text.note : "Voucher";
  return v.reversal ? `${base} reversed` : base;
}
