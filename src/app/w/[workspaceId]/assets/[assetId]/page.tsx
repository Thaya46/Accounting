import * as React from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, Pencil } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { prisma } from "@/lib/db";
import { addDays, financialYearFor, formatDate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { isMoneyAccount } from "@/lib/accounting/account-roles";
import { assetClass, type PlanRow } from "@/lib/accounting/asset-rules";
import { DISPOSAL_LABEL, getAsset, termsText } from "@/lib/accounting/fixed-assets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { DisposeForm, RemoveForm, UndoDisposalForm } from "../forms";

export const metadata = { title: "Fixed asset" };
const SOON = 8;

export default async function AssetPage({ params }: { params: Promise<{ workspaceId: string; assetId: string }> }) {
  const { workspaceId: ws, assetId } = await params;
  const ctx = await requireWorkspace(ws, ["REPORTS_VIEW", "ACCOUNTS_MANAGE"]);
  const found = await getAsset(ctx, assetId);
  if (!found) notFound();
  const { asset: a, basis, booked, ahead } = found;
  const startMonth = ctx.workspace.fyStartMonth;
  const canEdit = ctx.permissions.has("ACCOUNTS_MANAGE");
  const canSell = canEdit && ctx.permissions.has("TRANSACTION_CREATE") && !a.disposal;
  const accounts = canSell ? await prisma.account.findMany({ where: { workspaceId: ws, isActive: true, type: { in: ["ASSET", "LIABILITY", "INCOME"] } }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true, subtype: true } }) : [];
  const ledgers = accounts.flatMap((x): { id: string; name: string; group: "money" | "income" }[] => (x.type === "INCOME" ? [{ id: x.id, name: x.name, group: "income" }] : isMoneyAccount(x) ? [{ id: x.id, name: x.name, group: "money" }] : []));
  const currency = ctx.workspace.defaultCurrency;
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const last = a.charges.at(-1);
  const bookedFrom = last ? addDays(financialYearFor(last.fyStart, startMonth).to, 1) : a.openingDate ? addDays(a.openingDate, 1) : null;
  const facts: [string, React.ReactNode][] = [
    ["Kind", assetClass(a.classKey).label],
    ["Ledger", <Link key="l" href={`/w/${ws}/accounts/${a.account.id}`} className="hover:underline">{a.account.name}</Link>],
    ["Bought", formatDate(a.purchaseDate)],
    ["In use from", formatDate(a.putToUse)],
    ["Depreciation", termsText(a.terms)],
    ["Residual value", money(String(a.terms.residual))],
    ["Income tax rate", a.taxRate ? `${dec(a.taxRate).toString()}%` : "None"],
    ["Where it is", a.location],
    ["Serial number", a.serialNumber],
    ["Bought from", a.supplier],
    ["Bill", a.purchase ? <Link key="p" href={`/w/${ws}/transactions/${a.purchase.id}`} className="hover:underline">{a.billNumber ?? "Entry"} (entry {a.purchase.number})</Link> : a.billNumber],
    ["Note", a.note],
  ];

  return (
    <>
      <Link href={`/w/${ws}/assets`} className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground">
        <ChevronLeft className="h-4 w-4" aria-hidden /> Fixed assets
      </Link>
      <PageHeader
        title={a.name}
        description={a.code}
        actions={
          canEdit && !a.disposal ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/w/${ws}/assets/${a.id}/edit`}>
                <Pencil /> Change
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          {a.disposal && (
            <Card>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  {DISPOSAL_LABEL[a.disposal.kind]} on {formatDate(a.disposal.date)}
                  {a.disposal.transaction && !a.disposal.transaction.posted && <Badge variant="warning">Awaiting approval</Badge>}
                </CardTitle>
                <CardDescription>
                  {dec(a.disposal.proceeds).gt(0) ? `Brought in ${money(a.disposal.proceeds)}.` : "Nothing was received for it."}{" "}
                  {a.disposal.transaction && (
                    <>
                      Booked as{" "}
                      <Link href={`/w/${ws}/transactions/${a.disposal.transaction.id}`} className="font-medium text-primary hover:underline">
                        entry {a.disposal.transaction.number}
                      </Link>
                      . Reverse that entry to bring the asset back.
                    </>
                  )}
                </CardDescription>
              </CardHeader>
              {!a.disposal.transaction && canEdit && (
                <CardContent>
                  <UndoDisposalForm workspaceId={ws} assetId={a.id} />
                </CardContent>
              )}
            </Card>
          )}

          <Card className="min-w-0 overflow-hidden">
            <CardHeader>
              <CardTitle>Depreciation, year by year</CardTitle>
              {basis === "LEDGER" && a.terms.method !== "NONE" && (
                <CardDescription>
                  Year-end depreciation is worked out ledger by ledger now, so these years aren&apos;t booked from here. Change that on{" "}
                  <Link href={`/w/${ws}/assets`} className="font-medium text-primary hover:underline">
                    the register
                  </Link>
                  .
                </CardDescription>
              )}
            </CardHeader>
            {a.terms.method === "NONE" ? (
              <CardContent>
                <p className="text-sm text-muted-foreground">Not depreciated: it stays at {money(a.cost)}.</p>
              </CardContent>
            ) : (
              <Table>
                <THead>
                  <TR>
                    <TH className="min-w-32 pl-6">Year</TH>
                    <TH className="text-right">Opening</TH>
                    <TH className="text-right">Depreciation</TH>
                    <TH className="pr-6 text-right">Closing</TH>
                  </TR>
                </THead>
                <TBody>
                  {a.openingDate && (
                    <TR>
                      <TD className="pl-6">
                        Up to {formatDate(a.openingDate)}
                        <p className="text-xs text-muted-foreground">Before the register</p>
                      </TD>
                      <TD className="text-right whitespace-nowrap tabular">{money(a.cost)}</TD>
                      <TD className="text-right whitespace-nowrap tabular">{money(a.openingDepreciation)}</TD>
                      <TD className="pr-6 text-right whitespace-nowrap tabular">{money(dec(a.cost).minus(a.openingDepreciation).toFixed(2))}</TD>
                    </TR>
                  )}
                  {booked.map((r, i) => (
                    <TR key={`b${i}`}>
                      <TD className="pl-6">
                        {r.label}
                        <p className="text-xs">
                          <Link href={`/w/${ws}/transactions/${r.transaction.id}`} className="text-primary hover:underline">
                            {r.posted ? "Booked" : "Awaiting approval"}, entry {r.transaction.number}
                          </Link>
                        </p>
                      </TD>
                      <TD className="text-right whitespace-nowrap tabular">{money(r.opening)}</TD>
                      <TD className="text-right whitespace-nowrap tabular">{money(r.amount)}</TD>
                      <TD className="pr-6 text-right whitespace-nowrap tabular">{money(r.closing)}</TD>
                    </TR>
                  ))}
                  {ahead.slice(0, SOON).map((r) => (
                    <Ahead key={r.from} row={r} money={money} />
                  ))}
                  {ahead.length > SOON && (
                    <TR>
                      <TD className="pl-6 text-muted-foreground" colSpan={2}>
                        Then {ahead.length - SOON} more {ahead.length - SOON === 1 ? "year" : "years"}, to {ahead.at(-1)!.label}
                      </TD>
                      <TD className="text-right text-muted-foreground whitespace-nowrap tabular">{money(ahead.slice(SOON).reduce((s, r) => s.plus(r.amount), dec(0)).toFixed(2))}</TD>
                      <TD className="pr-6 text-right text-muted-foreground whitespace-nowrap tabular">{money(ahead.at(-1)!.closing)}</TD>
                    </TR>
                  )}
                </TBody>
              </Table>
            )}
          </Card>

          {canSell && (
            <Card>
              <CardHeader>
                <CardTitle>Sold, scrapped or lost?</CardTitle>
                <CardDescription>{basis === "ASSET" ? "Books its depreciation up to that day, takes it off the ledger, and books the profit or loss." : "Takes what it was sold for off the ledger, and the asset out of the register."}</CardDescription>
              </CardHeader>
              <CardContent>
                <DisposeForm workspaceId={ws} assetId={a.id} terms={a.terms} bookValue={a.bookValue} bookedFrom={basis === "ASSET" ? bookedFrom : null} byAsset={basis === "ASSET"} ledgers={ledgers} startMonth={startMonth} today={todayInTimeZone(ctx.workspace.timeZone)} currency={currency} />
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-6">
          <Card>
            <CardContent className="space-y-4 pt-6">
              <div>
                <p className="text-sm text-muted-foreground">{a.disposal ? "Cost" : "Book value"}</p>
                <p className="text-2xl font-semibold tracking-tight tabular">{money(a.disposal ? a.cost : a.bookValue)}</p>
                {!a.disposal && (
                  <p className="text-xs text-muted-foreground">
                    Cost {money(a.cost)}, less {money(a.accumulated)} depreciation
                  </p>
                )}
              </div>
              <dl className="space-y-2 border-t pt-4 text-sm">
                {facts.map(([label, value]) =>
                  value ? (
                    <div key={label} className="flex justify-between gap-4">
                      <dt className="shrink-0 text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 text-right break-words">{value}</dd>
                    </div>
                  ) : null,
                )}
              </dl>
            </CardContent>
          </Card>
          {canEdit && !a.disposal && !a.charges.length && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Entered by mistake?</CardTitle>
              </CardHeader>
              <CardContent>
                <RemoveForm workspaceId={ws} assetId={a.id} />
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function Ahead({ row, money }: { row: PlanRow; money: (v: string) => string }) {
  return (
    <TR className="text-muted-foreground">
      <TD className="pl-6">{row.label}</TD>
      <TD className="text-right whitespace-nowrap tabular">{money(row.opening)}</TD>
      <TD className="text-right whitespace-nowrap tabular">{money(row.amount)}</TD>
      <TD className="pr-6 text-right whitespace-nowrap tabular">{money(row.closing)}</TD>
    </TR>
  );
}
