import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, Landmark, Wallet } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { certificateDue, tdsOverview, type EntryRow } from "@/lib/accounting/tds";
import { isQuarter, NOTE_LABEL, quarterOf, quarterRange, RETURN_FORM, type EntryKind } from "@/lib/accounting/tds-rules";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TdsTabs } from "./tabs";

export const metadata = { title: "TDS and TCS" };

const KIND: Record<string, EntryKind> = { TDS: "TDS", TCS: "TCS", CUSTOMER: "TDS_BY_CUSTOMER" };
const COPY = {
  TDS: { title: "TDS deducted", verb: "Deducted", tax: "TDS", party: "Supplier", empty: "Choose a TDS section on a supplier bill and the deduction shows up here." },
  TCS: { title: "TCS collected", verb: "Collected", tax: "TCS", party: "Customer", empty: "Choose a TCS section on a sales invoice and the collection shows up here." },
  TDS_BY_CUSTOMER: { title: "TDS deducted by customers", verb: "Deducted", tax: "TDS", party: "Customer", empty: "When a customer pays less because they deducted TDS, enter it on the receipt and it shows up here." },
} as const;

function shift(quarter: string, by: number) {
  const n = Number(quarter.slice(0, 4)) * 4 + Number(quarter.slice(6)) - 1 + by;
  return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`;
}

function StateBadge({ row }: { row: EntryRow }) {
  switch (row.state) {
    case "deposited": return <Badge variant="success">Deposited {formatDate(row.challan!.date)}</Badge>;
    case "due": return <Badge variant="info">Due {formatDate(row.dueDate!)}</Badge>;
    case "overdue": return <Badge variant="warning">Overdue since {formatDate(row.dueDate!)}</Badge>;
    case "below": return <Badge variant="muted">Below the limit</Badge>;
    case "waiting": return <Badge variant="muted">Awaiting approval</Badge>;
    default: return null;
  }
}

export default async function Tds({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<{ kind?: string; q?: string }> }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, "TRANSACTION_VIEW");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const tab = sp.kind === "TCS" || sp.kind === "CUSTOMER" ? sp.kind : "TDS";
  const kind = KIND[tab];
  const quarter = sp.q && isQuarter(sp.q) ? sp.q : quarterOf(today);
  const copy = COPY[kind];
  const data = await tdsOverview(workspaceId, kind, quarter, today);
  const money = (v: string) => formatMoney(v, ctx.workspace.defaultCurrency, { decimals: true });
  const href = (q: string) => `/w/${workspaceId}/tds?kind=${tab}&q=${q}`;
  const deposits = kind !== "TDS_BY_CUSTOMER";
  const canDeposit = deposits && ctx.permissions.has("TRANSACTION_CREATE");
  const canExport = ctx.permissions.has("DATA_EXPORT");
  const nextQuarter = shift(quarter, 1);
  const counted = data.rows.filter((r) => dec(r.amount).gt(0)).length;
  const noun = kind === "TDS_BY_CUSTOMER" ? "receipt" : "document";

  return (
    <>
      <PageHeader
        title="TDS and TCS"
        description="Tax deducted on supplier bills, collected on sales and deducted by your customers. See what is due for deposit, record challans and get the quarterly return data."
        actions={
          <div className="flex flex-wrap gap-2">
            {canExport && data.rows.length > 0 && (
              <Button asChild variant="outline" size="sm">
                <a href={`/api/w/${workspaceId}/tds?kind=${tab}&q=${quarter}`}>
                  <Download /> {deposits ? "Return data" : "Download list"}
                </a>
              </Button>
            )}
            {canDeposit && (
              <Button asChild size="sm">
                <Link href={`/w/${workspaceId}/tds/deposit?kind=${tab}`}>
                  <Wallet /> Deposit {copy.tax}
                </Link>
              </Button>
            )}
          </div>
        }
      />
      <TdsTabs workspaceId={workspaceId} current={tab} quarter={quarter} salary={ctx.permissions.has("PAYROLL_MANAGE")} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={href(shift(quarter, -1))} aria-label="Previous quarter">
            <ChevronLeft />
          </Link>
        </Button>
        <p className="min-w-44 text-center text-sm font-medium">{data.range.label}</p>
        <Button asChild variant="outline" size="sm">
          <Link href={href(nextQuarter)} aria-label="Next quarter" aria-disabled={quarterRange(nextQuarter).from > today}>
            <ChevronRight />
          </Link>
        </Button>
        {quarter !== quarterOf(today) && (
          <Link href={href(quarterOf(today))} className="text-sm text-primary hover:underline">
            This quarter
          </Link>
        )}
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label={`${copy.verb} this quarter`} value={money(data.totals.amount)} note={`${counted} ${noun}${counted === 1 ? "" : "s"}`} />
        {deposits ? (
          <>
            <Tile label="Deposited" value={money(data.totals.deposited)} note={`${data.challans.length} challan${data.challans.length === 1 ? "" : "s"}`} />
            <Tile label="Still to deposit" value={money(data.totals.open)} note={data.totals.overdueCount ? `${money(data.totals.overdue)} overdue` : "All quarters"} tone={data.totals.overdueCount ? "warning" : undefined} />
            <Tile label="Quarterly return" value={formatDate(data.range.returnDue[kind as "TDS" | "TCS"])} note={RETURN_FORM[kind as "TDS" | "TCS"]} />
          </>
        ) : (
          <Tile label="Customers" value={String(new Set(data.rows.map((r) => r.partyId)).size)} note="Match with Form 26AS or AIS" />
        )}
      </div>

      {data.totals.missingPan > 0 && (
        <Alert variant="warning" title="PAN missing" className="mb-6">
          {data.totals.missingPan} {data.totals.missingPan === 1 ? "entry has" : "entries have"} no PAN, so the higher rate applied and the return will show PANNOTAVBL. Add the PAN to the party&apos;s ledger.
        </Alert>
      )}

      <Card className="mb-6 min-w-0 overflow-hidden">
        <CardHeader>
          <CardTitle>{copy.title}</CardTitle>
          <CardDescription>
            {kind === "TDS" ? "Worked out on the bill value before GST. Due for deposit by the 7th of the next month (30 April for March)."
              : kind === "TCS" ? "Worked out on the invoice value including GST. Due for deposit by the 7th of the next month."
              : "Claim this in your income tax return once it appears in your Form 26AS or AIS."}
          </CardDescription>
        </CardHeader>
        {data.rows.length ? (
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Date</TH>
                <TH>{copy.party}</TH>
                <TH>Section</TH>
                <TH className="text-right">Amount</TH>
                <TH className="text-right">{copy.tax}</TH>
                {deposits && <TH className="pr-6">Status</TH>}
              </TR>
            </THead>
            <TBody>
              {data.rows.map((r) => (
                <TR key={r.id}>
                  <TD className="whitespace-nowrap pl-6">
                    {formatDate(r.date)}
                    <Link href={`/w/${workspaceId}/transactions/${r.transactionId}`} className="block text-xs text-primary hover:underline">
                      {r.reference ?? "Open"}
                    </Link>
                  </TD>
                  <TD>
                    {r.partyName}
                    <span className="block font-mono text-xs text-muted-foreground">{r.pan ?? "No PAN"}</span>
                  </TD>
                  <TD>
                    {r.section || "—"}
                    {r.sectionName && <span className="block text-xs text-muted-foreground">{r.sectionName}</span>}
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular">
                    {money(r.base)}
                    {r.taxable !== r.base && dec(r.taxable).gt(0) && <span className="block text-xs text-muted-foreground">taxed on {money(r.taxable)}</span>}
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular">
                    {money(r.amount)}
                    {deposits && dec(r.amount).gt(0) && (
                      <span className="block text-xs text-muted-foreground">
                        @ {r.rate}%{r.note && r.note !== "BELOW_THRESHOLD" ? ` · ${NOTE_LABEL[r.note]}` : ""}
                      </span>
                    )}
                  </TD>
                  {deposits && (
                    <TD className="pr-6">
                      <StateBadge row={r} />
                    </TD>
                  )}
                </TR>
              ))}
            </TBody>
          </Table>
        ) : (
          <EmptyState icon={Landmark} title={`Nothing ${copy.verb.toLowerCase()} in ${data.range.label}`} description={copy.empty} />
        )}
      </Card>

      {kind === "TDS" && data.rows.some((r) => dec(r.amount).gt(0)) && (
        <Card className="mb-6 min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Certificates to suppliers</CardTitle>
            <CardDescription>
              Form 131 (earlier Form 16A) is downloaded from TRACES once this quarter&apos;s return is filed, and is due to each supplier by {formatDate(certificateDue(quarter))}. Meanwhile you can send
              each supplier a statement of what was deducted.
            </CardDescription>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Supplier</TH>
                <TH className="text-right">TDS this quarter</TH>
                <TH className="pr-6 text-right">
                  <span className="sr-only">Statement</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {[...new Map(data.rows.filter((r) => dec(r.amount).gt(0)).map((r) => [r.partyId, r])).values()].map((p) => (
                <TR key={p.partyId}>
                  <TD className="pl-6">
                    {p.partyName}
                    <span className="block font-mono text-xs text-muted-foreground">{p.pan ?? "No PAN"}</span>
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular">
                    {money(data.rows.filter((r) => r.partyId === p.partyId).reduce((s, r) => s.plus(r.amount), dec(0)).toFixed(2))}
                  </TD>
                  <TD className="pr-6 text-right">
                    <Button asChild variant="ghost" size="sm">
                      <Link href={`/print/${workspaceId}/tds-statement/${p.partyId}?q=${quarter}`}>Statement</Link>
                    </Button>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}

      {deposits && data.challans.length > 0 && (
        <Card className="min-w-0 overflow-hidden">
          <CardHeader>
            <CardTitle>Challans for this quarter</CardTitle>
            <CardDescription>Deposits that cover the entries above. Their BSR code, date and serial number go in the return.</CardDescription>
          </CardHeader>
          <Table>
            <THead>
              <TR>
                <TH className="pl-6">Date</TH>
                <TH>Challan</TH>
                <TH className="text-right">{copy.tax}</TH>
                <TH className="pr-6 text-right">Interest and fee</TH>
              </TR>
            </THead>
            <TBody>
              {data.challans.map((c) => (
                <TR key={c.id}>
                  <TD className="whitespace-nowrap pl-6">
                    <Link href={`/w/${workspaceId}/transactions/${c.transactionId}`} className="hover:underline">
                      {formatDate(c.date)}
                    </Link>
                  </TD>
                  <TD>
                    <span className="font-mono">{c.bsr} / {c.serial}</span>
                    <span className="block text-xs text-muted-foreground">{c.section}</span>
                  </TD>
                  <TD className="whitespace-nowrap text-right tabular">{money(c.tax)}</TD>
                  <TD className="whitespace-nowrap pr-6 text-right tabular">{money(dec(c.interest).plus(c.fee).toFixed(2))}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </>
  );
}

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "warning" }) {
  return (
    <Card>
      <CardContent className="space-y-1 pt-5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="text-xl font-semibold tracking-tight tabular">{value}</p>
        {note && <p className={tone === "warning" ? "text-xs font-medium text-warning" : "text-xs text-muted-foreground"}>{note}</p>}
      </CardContent>
    </Card>
  );
}
