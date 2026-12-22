"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Banknote, CheckCircle2, CreditCard, Minus, Plus, Printer, ScanBarcode, Smartphone, Trash2, X } from "lucide-react";
import { invoiceTotals, lineAmounts } from "@/lib/accounting/invoice-math";
import { pickPrice, plain, priceBeforeTax, type PriceEntry, type PriceLevelOption } from "@/lib/accounting/price-math";
import { PAY_MODES, posGstMode, roundOffFor, type PayMode } from "@/lib/accounting/pos-math";
import { dec, formatMoney, type Decimal } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { completeSale } from "./actions";

export type CounterItem = { id: string; name: string; sku: string | null; barcode: string | null; unit: string; gstRate: string; salesRate: string | null; onHand: string };
export type CounterCustomer = { id: string; name: string; gstin: string | null; state: string | null; priceLevelId: string | null };
type Line = { key: number; item: string; qty: string; rate: string; discount: string; incl: boolean; manual: boolean };
type Done = { id: string; number: string; total: string; change: string | null };

const MODE_ICON = { CASH: Banknote, CARD: CreditCard, UPI: Smartphone } as const;
const num = (v: string) => (/^\d+(\.\d+)?$/.test(v.trim()) ? dec(v.trim()) : dec(0));
const QTY = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

export function Counter(p: {
  workspaceId: string; currency: string; today: string; items: CounterItem[]; customers: CounterCustomer[]; walkIn: string;
  levels: PriceLevelOption[]; entries: PriceEntry[]; defaultLevel: string | null; ourGstin: string | null; modes: PayMode[]; roundOff: boolean;
}) {
  const router = useRouter();
  const [lines, setLines] = React.useState<Line[]>([]);
  const [party, setParty] = React.useState(p.walkIn);
  const [search, setSearch] = React.useState("");
  const [pay, setPay] = React.useState<Record<PayMode, string>>({ CASH: "", CARD: "", UPI: "" });
  const [tendered, setTendered] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<Done | null>(null);
  const [pending, start] = React.useTransition();
  const [requestId, setRequestId] = React.useState(() => crypto.randomUUID());
  const searchRef = React.useRef<HTMLInputElement>(null);
  const key = React.useRef(0);

  const customer = p.customers.find((c) => c.id === party) ?? null;
  const levelId = customer?.priceLevelId ?? p.defaultLevel ?? "";
  const level = p.levels.find((l) => l.id === levelId) ?? null;
  const { mode } = posGstMode(p.ourGstin, customer);
  const itemOf = (id: string) => p.items.find((i) => i.id === id)!;
  const money = (v: Decimal | string) => formatMoney(dec(v).toFixed(2), p.currency, { decimals: true });

  // The price from the counter's (or the customer's) price list, else the item's own price.
  const priceOf = React.useCallback(
    (item: CounterItem, qty: string, lvl: PriceLevelOption | null) => {
      const hit = lvl ? pickPrice(p.entries, lvl.id, item.id, p.today, qty) : null;
      if (lvl && hit) return { rate: plain(hit.rate), discount: dec(hit.discount).isZero() ? "" : plain(hit.discount), incl: lvl.includesTax };
      return { rate: item.salesRate ? plain(item.salesRate) : "", discount: "", incl: false };
    },
    [p.entries, p.today],
  );
  const before = (l: Line) => (l.incl ? priceBeforeTax(l.rate || "0", itemOf(l.item).gstRate) : l.rate || "0");
  const rows = lines.map((l) => ({ qty: l.qty, price: before(l), discount: l.discount || "0", gstRate: itemOf(l.item).gstRate }));
  const totals = invoiceTotals(rows, mode);
  const round = p.roundOff ? roundOffFor(totals.total) : dec(0);
  const grand = totals.total.plus(round);

  // One way of paying takes whatever the others don't: cash if the counter takes it.
  const auto: PayMode = p.modes.includes("CASH") ? "CASH" : p.modes[0];
  const others = p.modes.filter((m) => m !== auto).reduce((s, m) => s.plus(num(pay[m])), dec(0));
  const autoAmount = grand.minus(others);
  const amounts = Object.fromEntries(p.modes.map((m) => [m, m === auto ? autoAmount : num(pay[m])])) as Record<PayMode, Decimal>;
  const cash = p.modes.includes("CASH") ? amounts.CASH : dec(0);
  const change = tendered && num(tendered).gte(cash) ? num(tendered).minus(cash) : null;
  const problem = !lines.length
    ? null
    : lines.some((l) => !num(l.rate).gt(0) || !num(l.qty).gt(0))
      ? "Every line needs a quantity and a price."
      : autoAmount.lt(0)
        ? `The payments come to more than the bill.`
        : tendered && num(tendered).lt(cash)
          ? "The cash handed over is less than the cash to pay."
          : null;

  const add = (item: CounterItem) => {
    setDone(null);
    setError(null);
    setLines((list) => {
      const found = list.find((l) => l.item === item.id);
      if (found) {
        const qty = num(found.qty).plus(1).toString();
        return list.map((l) => (l.key === found.key ? { ...l, qty, ...(l.manual ? {} : priceOf(item, qty, level)) } : l));
      }
      return [...list, { key: key.current++, item: item.id, qty: "1", manual: false, ...priceOf(item, "1", level) }];
    });
    setSearch("");
    searchRef.current?.focus();
  };
  const setLine = (k: number, patch: Partial<Line>) => setLines((list) => list.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const changeQty = (l: Line, qty: string) => setLine(l.key, { qty, ...(l.manual ? {} : priceOf(itemOf(l.item), qty, level)) });
  const chooseCustomer = (id: string) => {
    setParty(id);
    const c = p.customers.find((x) => x.id === id);
    const lvl = p.levels.find((l) => l.id === (c?.priceLevelId ?? p.defaultLevel)) ?? null;
    setLines((list) => list.map((l) => (l.manual ? l : { ...l, ...priceOf(itemOf(l.item), l.qty, lvl) })));
  };

  const term = search.trim().toLowerCase();
  const matches = term
    ? p.items.filter((i) => i.name.toLowerCase().includes(term) || (i.sku ?? "").toLowerCase().includes(term) || (i.barcode ?? "").toLowerCase().startsWith(term)).slice(0, 8)
    : [];
  // A scanner types the code and presses Enter: an exact barcode or item code adds the item.
  const onEnter = () => {
    const exact = p.items.find((i) => (i.barcode && i.barcode.toLowerCase() === term) || (i.sku && i.sku.toLowerCase() === term));
    if (exact) return add(exact);
    if (matches.length === 1) return add(matches[0]);
    if (term) setError(matches.length ? "More than one item matches. Pick one from the list." : `Nothing matches "${search.trim()}".`);
  };

  const reset = () => {
    setLines([]);
    setSearch("");
    setPay({ CASH: "", CARD: "", UPI: "" });
    setTendered("");
    setParty(p.walkIn);
    setError(null);
    setRequestId(crypto.randomUUID());
    searchRef.current?.focus();
  };
  const finish = () => {
    if (pending || !lines.length || problem) return;
    setError(null);
    start(async () => {
      const r = await completeSale(p.workspaceId, {
        requestId,
        party: party === p.walkIn ? undefined : party,
        items: lines.map((l) => ({ item: l.item, qty: l.qty, price: before(l), discount: l.discount })),
        payments: p.modes.map((m) => ({ mode: m, amount: amounts[m].toFixed(2) })).filter((x) => dec(x.amount).gt(0)),
        tendered: tendered || undefined,
      });
      if (!r.ok) return setError(r.message);
      setDone(r.bill);
      reset();
      router.refresh();
    });
  };
  const print = (id: string) => window.open(`/print/${p.workspaceId}/pos/${id}?auto=1`, "_blank", "noopener,width=420,height=700");

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "F9") {
        e.preventDefault();
        finish();
      }
    };
    // Capture, so the counter's keys win over the app's Tally shortcuts (F2 date, F9 purchase).
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-4">
        <div className="relative">
          <ScanBarcode className="pointer-events-none absolute top-1/2 left-3 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            autoFocus
            aria-label="Scan a barcode or search for an item"
            placeholder="Scan a barcode, or type an item's name or code (F2)"
            className="h-12 pl-11 text-base"
            value={search}
            autoComplete="off"
            onChange={(e) => {
              setSearch(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onEnter();
              } else if (e.key === "Escape") setSearch("");
            }}
          />
          {matches.length > 0 && (
            <ul role="listbox" aria-label="Matching items" className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
              {matches.map((i) => {
                const price = priceOf(i, "1", level);
                return (
                  <li key={i.id} role="option" aria-selected={false}>
                    <button type="button" onClick={() => add(i)} className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted focus:bg-muted focus:outline-none">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{i.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {[i.sku, i.barcode].filter(Boolean).join(" · ") || i.unit} · {QTY.format(Number(i.onHand))} {i.unit} in stock
                        </span>
                      </span>
                      <span className="shrink-0 tabular">{price.rate ? money(price.rate) : "No price"}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {error && <Alert variant="danger">{error}</Alert>}
        {done && (
          <Alert variant="success" title={`Bill ${done.number} saved: ${money(done.total)}`}>
            <div className="flex flex-wrap items-center gap-3">
              {done.change !== null && dec(done.change).gt(0) && <span className="font-semibold">Give back {money(done.change)} change.</span>}
              <Button type="button" size="sm" variant="outline" onClick={() => print(done.id)}>
                <Printer /> Print receipt
              </Button>
            </div>
          </Alert>
        )}

        <Card className="min-w-0 overflow-hidden">
          {lines.length ? (
            <div className="text-sm">
              <div className="hidden grid-cols-[minmax(0,1fr)_9rem_7rem_5rem_7rem_2.5rem] gap-3 border-b border-border bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground sm:grid">
                <span>Item</span>
                <span className="text-center">Quantity</span>
                <span>Price</span>
                <span>Disc. %</span>
                <span className="text-right">Amount</span>
                <span className="sr-only">Remove</span>
              </div>
              <ul className="divide-y divide-border/60">
                {lines.map((l, n) => {
                  const i = itemOf(l.item);
                  const a = lineAmounts(rows[n], mode);
                  const short = num(l.qty).gt(num(i.onHand));
                  const remove = (
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={`Remove ${i.name}`} onClick={() => setLines((list) => list.filter((x) => x.key !== l.key))}>
                      <Trash2 />
                    </Button>
                  );
                  return (
                    <li key={l.key} className="px-4 py-3 sm:grid sm:grid-cols-[minmax(0,1fr)_9rem_7rem_5rem_7rem_2.5rem] sm:items-center sm:gap-3 sm:py-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium">{i.name}</span>
                          <span className={`block text-xs ${short ? "text-warning" : "text-muted-foreground"}`}>
                            {QTY.format(Number(i.onHand))} {i.unit} in stock{mode !== "none" ? ` · GST ${Number(i.gstRate)}%` : ""}
                          </span>
                        </div>
                        <div className="sm:hidden">{remove}</div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-start gap-2 sm:contents">
                        <div className="flex items-center justify-center gap-1">
                          <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label={`One less ${i.name}`} disabled={!num(l.qty).gt(1)} onClick={() => changeQty(l, num(l.qty).minus(1).toString())}>
                            <Minus />
                          </Button>
                          <Input aria-label={`${i.name}: quantity`} type="number" step=".001" min=".001" inputMode="decimal" className="h-8 w-16 px-1 text-center tabular" value={l.qty} onChange={(e) => changeQty(l, e.target.value)} />
                          <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label={`One more ${i.name}`} onClick={() => changeQty(l, num(l.qty).plus(1).toString())}>
                            <Plus />
                          </Button>
                        </div>
                        <div className="w-24 sm:w-auto">
                          <Input aria-label={`${i.name}: price`} type="number" step=".01" min=".01" inputMode="decimal" className="h-8 tabular" placeholder="Price" value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value, manual: true })} />
                          {mode !== "none" && <span className="block text-[11px] text-muted-foreground">{l.incl ? "incl. GST" : "+ GST"}</span>}
                        </div>
                        <div className="w-20 sm:w-auto">
                          <Input aria-label={`${i.name}: discount %`} type="number" step=".01" min="0" max="100" inputMode="decimal" className="h-8 tabular" placeholder="Disc %" value={l.discount} onChange={(e) => setLine(l.key, { discount: e.target.value, manual: true })} />
                        </div>
                        <div className="ml-auto self-center text-right font-medium tabular sm:ml-0">{money(a.total)}</div>
                        <div className="hidden text-right sm:block">{remove}</div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 px-6 py-14 text-center text-sm text-muted-foreground">
              <ScanBarcode className="h-8 w-8" />
              <p>Scan or search to add items to the bill.</p>
            </div>
          )}
        </Card>
      </div>

      <Card className="lg:sticky lg:top-20">
        <CardHeader className="pb-3">
          <CardTitle>Bill</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label="Customer" htmlFor="pos-party" hint={level ? `${level.name} prices` : "Standard selling prices"}>
            <NativeSelect id="pos-party" value={party} onChange={(e) => chooseCustomer(e.target.value)}>
              {p.customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          <dl className="space-y-1.5 text-sm">
            <Row label={`${lines.length} item${lines.length === 1 ? "" : "s"}${mode !== "none" ? ", before GST" : ""}`} value={money(totals.taxable)} />
            {totals.discount.gt(0) && <Row label="Discount given" value={money(totals.discount)} muted />}
            {mode === "local" && (
              <>
                <Row label="CGST" value={money(totals.cgst)} />
                <Row label="SGST" value={money(totals.sgst)} />
              </>
            )}
            {mode === "interstate" && <Row label="IGST" value={money(totals.igst)} />}
            {!round.isZero() && <Row label="Round off" value={`${round.lt(0) ? "− " : ""}${money(round.abs())}`} />}
          </dl>
          <div className="flex items-baseline justify-between rounded-xl bg-muted/50 px-4 py-3">
            <span className="text-sm font-medium">To pay</span>
            <span className="text-3xl font-semibold tabular">{money(grand)}</span>
          </div>

          <div className="space-y-2">
            {p.modes.map((m) => {
              const Icon = MODE_ICON[m];
              return (
                <div key={m} className="flex items-center gap-3">
                  <label htmlFor={`pay-${m}`} className="flex w-20 items-center gap-2 text-sm">
                    <Icon className="h-4 w-4 text-muted-foreground" /> {PAY_MODES[m]}
                  </label>
                  {m === auto ? (
                    <Input id={`pay-${m}`} readOnly tabIndex={-1} className="tabular bg-muted/40" value={lines.length ? autoAmount.toFixed(2) : ""} aria-describedby="pay-auto" />
                  ) : (
                    <Input id={`pay-${m}`} type="number" step=".01" min="0" inputMode="decimal" className="tabular" placeholder="0.00" value={pay[m]} onChange={(e) => setPay((x) => ({ ...x, [m]: e.target.value }))} />
                  )}
                </div>
              );
            })}
            {p.modes.length > 1 && (
              <p id="pay-auto" className="text-xs text-muted-foreground">
                {PAY_MODES[auto]} takes whatever isn&apos;t paid another way.
              </p>
            )}
          </div>
          {p.modes.includes("CASH") && cash.gt(0) && (
            <div className="grid grid-cols-2 items-end gap-3">
              <FormField label="Cash handed over" htmlFor="pos-tendered">
                <Input id="pos-tendered" type="number" step=".01" min="0" inputMode="decimal" className="tabular" placeholder={cash.toFixed(2)} value={tendered} onChange={(e) => setTendered(e.target.value)} />
              </FormField>
              <div className="pb-2 text-right">
                <span className="block text-xs text-muted-foreground">Change</span>
                <span className="text-lg font-semibold tabular">{change ? money(change) : "—"}</span>
              </div>
            </div>
          )}
          {problem && <p className="text-sm text-expense">{problem}</p>}
          <Button type="button" size="lg" className="h-12 w-full text-base" disabled={pending || !lines.length || Boolean(problem)} onClick={finish}>
            <CheckCircle2 /> {pending ? "Saving…" : `Complete sale${lines.length ? ` · ${money(grand)}` : ""}`}
          </Button>
          {lines.length > 0 && (
            <Button type="button" variant="ghost" size="sm" className="w-full" disabled={pending} onClick={reset}>
              <X /> Clear the bill
            </Button>
          )}
          <p className="text-center text-xs text-muted-foreground">F2 search · F9 complete sale</p>
        </CardContent>
      </Card>
    </div>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${muted ? "text-muted-foreground" : ""}`}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}
