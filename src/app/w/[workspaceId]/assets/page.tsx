import Link from "next/link";
import { FileSpreadsheet, Landmark, Plus, Wrench } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { assetClass, METHOD_LABEL } from "@/lib/accounting/asset-rules";
import { DISPOSAL_LABEL, registerView, termsText } from "@/lib/accounting/fixed-assets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TFoot, TH, THead, TR } from "@/components/ui/table";
import { ReportActions, type CsvRows } from "@/components/reports/report-actions";
import { BasisForm } from "./forms";
import { Chips } from "./parts";

export const metadata = { title: "Fixed assets" };
type Search = Promise<Record<string, string | string[] | undefined>>;
const SHOWN = 12;

export default async function Assets({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Search }) {
  const { workspaceId: ws } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "ACCOUNTS_MANAGE"]);
  const sp = await searchParams;
  const v = await registerView(ctx);
  const currency = ctx.workspace.defaultCurrency;
  const money = (x: string) => formatMoney(x, currency, { decimals: true });
  const canEdit = ctx.permissions.has("ACCOUNTS_MANAGE");
  const left = sp.show === "left";
  const list = v.assets.filter((a) => Boolean(a.disposal) === left);
  const goneCount = v.assets.length - v.totals.count;
  const base = `/w/${ws}/assets`;
  const off = v.checks.filter((c) => !dec(c.difference).isZero());
  const added = Number(sp.added);
  const csv: CsvRows = [
    ["Fixed asset register", ctx.workspace.companyName || ctx.workspace.name],
    ["As of", todayInTimeZone(ctx.workspace.timeZone)],
    [],
    ["Code", "Asset", "Kind", "Ledger", "Bought", "In use from", "Cost", "Method", "Life (years)", "Residual value", "Depreciation so far", "Book value", "Income tax rate %", "Location", "Serial number", "Supplier", "Bill", "Status", "Left on", "Sold for"],
    ...v.assets.map((a) => [
      a.code, a.name, assetClass(a.classKey).label, a.account.name, a.purchaseDate, a.putToUse, a.cost, METHOD_LABEL[a.terms.method], a.terms.lifeYears ? dec(a.terms.lifeYears).toString() : "", String(a.terms.residual), a.accumulated,
      a.disposal ? "0.00" : a.bookValue, a.taxRate ? dec(a.taxRate).toString() : "", a.location ?? "", a.serialNumber ?? "", a.supplier ?? "", a.billNumber ?? "", a.disposal ? DISPOSAL_LABEL[a.disposal.kind] : "In use", a.disposal?.date ?? "", a.disposal?.proceeds ?? "",
    ]),
  ];

  return (
    <>
      <PageHeader
        title="Fixed assets"
        description="Every asset with its cost, useful life and depreciation. Purchases and depreciation are in the books; this register says which asset they belong to."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={`${base}/schedule`}>
                <FileSpreadsheet /> Fixed asset note
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href={`${base}/tax`}>
                <Landmark /> Income tax blocks
              </Link>
            </Button>
            {canEdit && (
              <Button asChild size="sm">
                <Link href={`${base}/new`}>
                  <Plus /> Add an asset
                </Link>
              </Button>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {Number.isInteger(added) && added > 1 && <Alert variant="success">{added} assets added, each with a code of its own.</Alert>}
        {v.assets.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Stat label={`Cost of ${v.totals.count} ${v.totals.count === 1 ? "asset" : "assets"} in use`} value={money(v.totals.cost)} />
            <Stat label="Depreciation so far" value={money(v.totals.accumulated)} />
            <Stat label="Book value" value={money(v.totals.bookValue)} />
          </div>
        )}

        {v.purchases.length > 0 && (
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Bought, but not in the register</CardTitle>
              <CardDescription>
                {v.purchases.length === 1 ? "This amount is" : `These ${v.purchases.length} amounts are`} on fixed asset ledgers without an asset here.
              </CardDescription>
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="min-w-44 pl-6">Entry</TH>
                  <TH>Ledger</TH>
                  <TH className="text-right">Amount left</TH>
                  <TH className="pr-6" />
                </TR>
              </THead>
              <TBody>
                {v.purchases.slice(0, SHOWN).map((p) => (
                  <TR key={p.transactionId + p.accountId}>
                    <TD className="pl-6">
                      <Link href={`/w/${ws}/transactions/${p.transactionId}`} className="font-medium hover:underline">
                        {p.description}
                      </Link>
                      <p className="text-xs text-muted-foreground">
                        {formatDate(p.date)} · entry {p.number}
                      </p>
                    </TD>
                    <TD>{p.ledger}</TD>
                    <TD className="text-right whitespace-nowrap tabular">{money(p.left)}</TD>
                    <TD className="pr-6 text-right">
                      {canEdit && (
                        <Button asChild variant="outline" size="sm">
                          <Link href={`${base}/new?from=${p.transactionId}&account=${p.accountId}`}>Add it</Link>
                        </Button>
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
            {v.purchases.length > SHOWN && <p className="px-6 py-3 text-xs text-muted-foreground">And {v.purchases.length - SHOWN} older ones, shown as you add these.</p>}
          </Card>
        )}

        {v.assets.length === 0 ? (
          <Card>
            <EmptyState
              icon={Wrench}
              title="No assets in the register yet"
              description="Add land, buildings, machinery, vehicles, furniture and computers. For ones you already had, enter the depreciation so far."
              action={
                canEdit && (
                  <Button asChild>
                    <Link href={`${base}/new`}>Add an asset</Link>
                  </Button>
                )
              }
            />
          </Card>
        ) : (
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="gap-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <CardTitle>{left ? "Sold, scrapped or lost" : "In use"}</CardTitle>
                <ReportActions rows={csv} filename={`${ctx.workspace.code}-fixed-assets`} printable={false} />
              </div>
              {goneCount > 0 && (
                <Chips
                  label="Show"
                  items={[
                    { key: "use", text: `In use (${v.totals.count})`, to: base, on: !left },
                    { key: "left", text: `Sold or scrapped (${goneCount})`, to: `${base}?show=left`, on: left },
                  ]}
                />
              )}
            </CardHeader>
            {list.length === 0 ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">Every asset has been sold or scrapped.</p>
              </CardContent>
            ) : (
              <Table>
                <THead>
                  <TR>
                    <TH className="min-w-44 pl-6">Asset</TH>
                    <TH>Ledger</TH>
                    <TH>{left ? "Left on" : "In use from"}</TH>
                    <TH className="text-right">Cost</TH>
                    <TH className="text-right">Depreciation so far</TH>
                    <TH className="pr-6 text-right">{left ? "Sold for" : "Book value"}</TH>
                  </TR>
                </THead>
                <TBody>
                  {list.map((a) => (
                    <TR key={a.id} className="align-top">
                      <TD className="pl-6">
                        <Link href={`${base}/${a.id}`} className="font-medium hover:underline">
                          {a.name}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {a.code} · {termsText(a.terms)}
                          {a.location && ` · ${a.location}`}
                        </p>
                      </TD>
                      <TD>{a.account.name}</TD>
                      <TD className="whitespace-nowrap">
                        {formatDate(a.disposal?.date ?? a.putToUse)}
                        {a.disposal && <Badge className="ml-2">{DISPOSAL_LABEL[a.disposal.kind]}</Badge>}
                      </TD>
                      <TD className="text-right whitespace-nowrap tabular">{money(a.cost)}</TD>
                      <TD className="text-right whitespace-nowrap tabular">{money(a.accumulated)}</TD>
                      <TD className="pr-6 text-right font-medium whitespace-nowrap tabular">{money(a.disposal ? a.disposal.proceeds : a.bookValue)}</TD>
                    </TR>
                  ))}
                </TBody>
                {!left && (
                  <TFoot>
                    <TR>
                      <TD className="pl-6 font-semibold" colSpan={3}>
                        Total
                      </TD>
                      <TD className="text-right font-semibold whitespace-nowrap tabular">{money(v.totals.cost)}</TD>
                      <TD className="text-right font-semibold whitespace-nowrap tabular">{money(v.totals.accumulated)}</TD>
                      <TD className="pr-6 text-right font-semibold whitespace-nowrap tabular">{money(v.totals.bookValue)}</TD>
                    </TR>
                  </TFoot>
                )}
              </Table>
            )}
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Depreciation at the year end</CardTitle>
            <CardDescription>
              How{" "}
              <Link href={`/w/${ws}/year-end`} className="font-medium text-primary hover:underline">
                year-end closing
              </Link>{" "}
              works it out. Years already booked don&apos;t change.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <BasisForm key={v.basis} workspaceId={ws} basis={v.basis} disabled={!canEdit} />
          </CardContent>
        </Card>

        {v.checks.length > 0 && (
          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Register and books</CardTitle>
              <CardDescription>
                {off.length ? `${off.length === 1 ? "One ledger doesn't" : `${off.length} ledgers don't`} agree with the register. Add assets that are missing, or correct the depreciation so far on the ones you had.` : "Every fixed asset ledger agrees with the register."}
              </CardDescription>
            </CardHeader>
            <Table>
              <THead>
                <TR>
                  <TH className="min-w-44 pl-6">Ledger</TH>
                  <TH className="text-right">In the books</TH>
                  <TH className="text-right">In the register</TH>
                  <TH className="pr-6 text-right">Difference</TH>
                </TR>
              </THead>
              <TBody>
                {v.checks.map((c) => (
                  <TR key={c.accountId}>
                    <TD className="pl-6">
                      <Link href={`/w/${ws}/accounts/${c.accountId}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                    </TD>
                    <TD className="text-right whitespace-nowrap tabular">{money(c.books)}</TD>
                    <TD className="text-right whitespace-nowrap tabular">{money(c.register)}</TD>
                    <TD className={`pr-6 text-right whitespace-nowrap tabular ${dec(c.difference).isZero() ? "text-muted-foreground" : "font-medium text-warning"}`}>{dec(c.difference).isZero() ? "None" : money(c.difference)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight tabular">{value}</p>
    </Card>
  );
}
