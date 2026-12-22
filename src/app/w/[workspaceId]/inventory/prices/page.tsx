import Link from "next/link";
import { ArrowLeft, Tags, X } from "lucide-react";
import { requireWorkspace } from "@/lib/auth/guards";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { dec } from "@/lib/money";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, EmptyState, FormField, PageHeader } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { addPartyAction, removePartyAction, saveLevelAction } from "./actions";
import { PriceListForm, type ListRow } from "./price-list-form";

export const metadata = { title: "Price lists" };

type Search = Promise<{ level?: string; from?: string; saved?: string }>;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export default async function Prices({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Search }) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const ctx = await requireWorkspace(workspaceId, ["REPORTS_VIEW", "ACCOUNTS_MANAGE", "TRANSACTION_CREATE"]);
  const canManage = ctx.permissions.has("ACCOUNTS_MANAGE");
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const currency = ctx.workspace.defaultCurrency;
  const levels = await prisma.priceLevel.findMany({ where: { workspaceId }, orderBy: [{ isActive: "desc" }, { name: "asc" }], include: { _count: { select: { accounts: true } } } });
  const level = levels.find((l) => l.id === sp.level) ?? levels.find((l) => l.isActive) ?? levels[0] ?? null;

  const dates = level
    ? (await prisma.priceListEntry.groupBy({ by: ["fromDate"], where: { levelId: level.id }, _count: { _all: true }, orderBy: { fromDate: "desc" } })).map((d) => ({ from: isoDate(d.fromDate), count: d._count._all }))
    : [];
  const from = sp.from && ISO.test(sp.from) ? isoDate(parseISODate(sp.from)) : (dates.find((d) => d.from <= today)?.from ?? dates.at(-1)?.from ?? today);
  const exists = dates.some((d) => d.from === from);
  const current = dates.find((d) => d.from <= today)?.from ?? null;

  let rows: ListRow[] = [];
  let copiedFrom: string | null = null;
  if (level) {
    // A new date starts as a copy of the prices in force on it, ready to change.
    const source = exists ? from : (dates.find((d) => d.from < from)?.from ?? null);
    if (source) {
      const entries = await prisma.priceListEntry.findMany({ where: { levelId: level.id, fromDate: parseISODate(source) } });
      rows = entries.map((e) => ({ item: e.itemId, minQty: dec(e.minQty).toString(), rate: String(Number(e.rate)), discount: dec(e.discountPct).isZero() ? "" : dec(e.discountPct).toString() }));
      if (!exists) copiedFrom = source;
    }
  }
  const listed = new Set(rows.map((r) => r.item));
  const [items, customers] = await Promise.all([
    prisma.stockItem.findMany({ where: { workspaceId, OR: [{ isActive: true }, { id: { in: [...listed] } }] }, orderBy: { name: "asc" } }),
    level ? prisma.account.findMany({ where: { workspaceId, isActive: true, type: "ASSET", OR: [{ partyType: "DEBTOR" }, { subtype: "RECEIVABLE" }] }, orderBy: { name: "asc" }, select: { id: true, name: true, priceLevelId: true } }) : [],
  ]);
  const onLevel = customers.filter((c) => c.priceLevelId === level?.id);
  const others = customers.filter((c) => c.priceLevelId !== level?.id);
  const levelName = new Map(levels.map((l) => [l.id, l.name]));
  const href = (q: Record<string, string>) => `/w/${workspaceId}/inventory/prices?${new URLSearchParams(q).toString()}`;

  return (
    <>
      <Link href={`/w/${workspaceId}/inventory`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Inventory
      </Link>
      <PageHeader
        title="Price lists"
        description="Different prices for different customers: wholesale, retail, dealer. Put a customer on a price level and their invoices and orders pick prices from it. The point-of-sale counter can use one too."
      />
      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Price levels</CardTitle>
              <CardDescription>{levels.length ? "Pick one to see and change its prices." : "None yet. Add your first, e.g. Wholesale."}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {levels.length > 0 && (
                <ul className="space-y-1">
                  {levels.map((l) => (
                    <li key={l.id}>
                      <Link
                        href={href({ level: l.id })}
                        aria-current={l.id === level?.id ? "page" : undefined}
                        className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted ${l.id === level?.id ? "bg-muted font-medium" : ""} ${l.isActive ? "" : "opacity-60"}`}
                      >
                        <span>{l.name}</span>
                        <span className="flex gap-1">
                          {l.includesTax && <Badge variant="muted">Incl. GST</Badge>}
                          {!l.isActive && <Badge variant="muted">Not in use</Badge>}
                          {l._count.accounts > 0 && <Badge variant="outline">{l._count.accounts} customer{l._count.accounts === 1 ? "" : "s"}</Badge>}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              {canManage && (
                <ActionForm action={saveLevelAction.bind(null, workspaceId)} className="grid gap-3 border-t border-border pt-4">
                  <FormField label="New price level" htmlFor="l-name" required>
                    <Input id="l-name" name="name" required maxLength={60} placeholder="e.g. Wholesale" />
                  </FormField>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="includesTax" className="h-4 w-4 accent-[var(--primary)]" /> Prices include GST (like an MRP)
                  </label>
                  <SubmitButton variant="outline">Add price level</SubmitButton>
                </ActionForm>
              )}
            </CardContent>
          </Card>

          {level && (
            <Card>
              <CardHeader>
                <CardTitle>Customers on {level.name}</CardTitle>
                <CardDescription>Their invoices, quotations and orders start with these prices.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {onLevel.length ? (
                  <ul className="space-y-1">
                    {onLevel.map((c) => (
                      <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                        <span>{c.name}</span>
                        {canManage && (
                          <ActionForm action={removePartyAction.bind(null, workspaceId, c.id)}>
                            <Button type="submit" variant="ghost" size="icon" aria-label={`Take ${c.name} off ${level.name}`}>
                              <X />
                            </Button>
                          </ActionForm>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">No customers yet.</p>
                )}
                {canManage && others.length > 0 && (
                  <ActionForm action={addPartyAction.bind(null, workspaceId, level.id)} className="grid gap-3 border-t border-border pt-4">
                    <FormField label="Add a customer" htmlFor="l-party" required>
                      <NativeSelect id="l-party" name="party" required defaultValue="">
                        <option value="">Choose a customer…</option>
                        {others.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                            {c.priceLevelId ? ` (now on ${levelName.get(c.priceLevelId) ?? "another level"})` : ""}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <SubmitButton variant="outline">Add customer</SubmitButton>
                  </ActionForm>
                )}
              </CardContent>
            </Card>
          )}

          {level && canManage && (
            <Card>
              <CardHeader>
                <CardTitle>Level settings</CardTitle>
              </CardHeader>
              <CardContent>
                <ActionForm action={saveLevelAction.bind(null, workspaceId)} className="grid gap-3">
                  <input type="hidden" name="id" value={level.id} />
                  <FormField label="Name" htmlFor="s-name" required>
                    <Input id="s-name" name="name" required maxLength={60} defaultValue={level.name} />
                  </FormField>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="includesTax" defaultChecked={level.includesTax} className="h-4 w-4 accent-[var(--primary)]" /> Prices include GST
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="active" defaultChecked={level.isActive} className="h-4 w-4 accent-[var(--primary)]" /> In use
                  </label>
                  <SubmitButton variant="outline">Save</SubmitButton>
                </ActionForm>
              </CardContent>
            </Card>
          )}
        </div>

        <Card className="min-w-0 overflow-hidden lg:col-span-2">
          {level ? (
            <>
              <CardHeader className="gap-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle>
                      {level.name} prices from {formatDate(from)}
                    </CardTitle>
                    <CardDescription>
                      {level.includesTax ? "Prices include GST; invoices work out the price before tax." : "Prices are before GST."}{" "}
                      {exists ? (from === current ? "This list is in force today." : from > today ? "This list starts later." : "A later list has replaced this one.") : copiedFrom ? `Not saved yet: a copy of the list from ${formatDate(copiedFrom)}, ready to change.` : "Not saved yet."}
                    </CardDescription>
                  </div>
                  <form className="flex items-end gap-2" action={`/w/${workspaceId}/inventory/prices`}>
                    <input type="hidden" name="level" value={level.id} />
                    <FormField label="List from" htmlFor="p-from">
                      <Input id="p-from" name="from" type="date" defaultValue={from} required />
                    </FormField>
                    <Button type="submit" variant="outline" size="sm" className="mb-0.5">
                      Open
                    </Button>
                  </form>
                </div>
                {dates.length > 0 && (
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span className="text-muted-foreground">Lists:</span>
                    {dates.map((d) => (
                      <Link key={d.from} href={href({ level: level.id, from: d.from })} className={`rounded-full border px-2 py-0.5 hover:bg-muted ${d.from === from ? "border-primary font-medium" : "border-border"}`}>
                        {formatDate(d.from)} · {d.count}
                        {d.from === current ? " · now" : ""}
                      </Link>
                    ))}
                  </div>
                )}
                {sp.saved && <Alert variant="success">Price list saved.</Alert>}
              </CardHeader>
              {items.length ? (
                canManage ? (
                  <PriceListForm
                    key={`${level.id}-${from}`}
                    workspaceId={workspaceId}
                    levelId={level.id}
                    from={from}
                    includesTax={level.includesTax}
                    currency={currency}
                    rows={rows}
                    items={items.map((i) => ({ id: i.id, name: i.name, unit: i.unit, sku: i.sku, salesRate: i.salesRate?.toString() ?? null, gstRate: i.gstRate.toString() }))}
                  />
                ) : (
                  <CardContent>
                    <ul className="divide-y divide-border text-sm">
                      {rows.map((r, n) => (
                        <li key={n} className="flex justify-between gap-3 py-2">
                          <span>
                            {items.find((i) => i.id === r.item)?.name ?? "—"}
                            {Number(r.minQty) > 0 && <span className="text-muted-foreground"> · from {r.minQty}</span>}
                          </span>
                          <span className="tabular">
                            {r.rate}
                            {r.discount && ` less ${r.discount}%`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                )
              ) : (
                <EmptyState icon={Tags} title="No stock items yet" description="Price lists give prices to stock items. Add your items first." />
              )}
            </>
          ) : (
            <EmptyState icon={Tags} title="No price levels yet" description="Add a price level, such as Wholesale or Retail, then enter its prices." />
          )}
        </Card>
      </div>
    </>
  );
}
