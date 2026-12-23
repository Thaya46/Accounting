"use client";

import * as React from "react";
import type { OpenBill } from "@/lib/accounting/cheques";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney, type Decimal } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;
/** The bills ticked, and how much of each. */
export type Picked = Record<string, string>;
export type ForeignOpen = { refNo: string; currency: string; open: string };

export const pickedTotal = (picked: Picked) => Object.values(picked).reduce((s, v) => (AMOUNT.test(v) ? s.plus(v) : s), dec(0));

/** Shares `available` over the bills, oldest first. */
export function oldestFirst(bills: OpenBill[], available: Decimal): Picked {
  const out: Picked = {};
  let left = available;
  for (const b of bills.filter((x) => !x.currency)) {
    if (!left.gt(0)) break;
    const part = left.lt(b.pending) ? left : dec(b.pending);
    out[b.refNo] = part.toFixed(2);
    left = left.minus(part);
  }
  return out;
}

/** Fetches a party's open bills whenever the party or date changes. Null while loading. */
export function useOpenBills(load: ((party: string, date: string) => Promise<OpenBill[]>) | null, party: string, date: string) {
  const [state, setState] = React.useState<{ key: string; bills: OpenBill[] } | null>(null);
  const key = `${party}|${date}`;
  const run = React.useRef(load);
  run.current = load;
  const on = Boolean(load && party && /^\d{4}-\d{2}-\d{2}$/.test(date));
  React.useEffect(() => {
    if (!on) return;
    let live = true;
    run.current!(party, date)
      .then((bills) => live && setState({ key, bills }))
      .catch(() => live && setState({ key, bills: [] }));
    return () => {
      live = false;
    };
  }, [on, key, party, date]);
  return !on ? [] : state?.key === key ? state.bills : null;
}

/**
 * The bills a receipt, payment or cheque settles, as Tally's bill-wise details: tick them and say how much
 * of each. What is left of the amount stays on account. A foreign-currency bill is settled on its own.
 */
export function BillPicker({
  bills,
  picked,
  onChange,
  available,
  currency,
  foreign = [],
  foreignRef = null,
  onForeign,
  idPrefix,
}: {
  bills: OpenBill[] | null;
  picked: Picked;
  onChange: (next: Picked) => void;
  /** What there is to settle with: the amount, plus TDS the customer deducted. Null when not entered yet. */
  available: Decimal | null;
  currency: string;
  foreign?: ForeignOpen[];
  /** The foreign-currency bill chosen, if one is. */
  foreignRef?: string | null;
  onForeign?: (refNo: string | null) => void;
  idPrefix: string;
}) {
  const money = (v: Decimal | string) => formatMoney(v, currency, { decimals: true });
  // Foreign-currency bills only where they can be settled (Billing).
  const shown = (bills ?? []).filter((b) => !b.currency || onForeign);
  const hidden = (bills ?? []).length - shown.length;
  const total = pickedTotal(picked);
  const rest = available ? available.minus(total) : null;
  // Ticked before the party's bills changed (another date), so not in the list any more.
  const gone = bills ? Object.keys(picked).filter((ref) => !bills.some((b) => b.refNo === ref)) : [];
  const set = (ref: string, value: string | null) => {
    const next = { ...picked };
    if (value === null) delete next[ref];
    else next[ref] = value;
    onChange(next);
  };
  const tick = (b: OpenBill, on: boolean) => {
    if (b.currency) return onForeign?.(on ? b.refNo : null);
    if (!on) return set(b.refNo, null);
    // With an amount entered, take what is left of it; otherwise the whole bill.
    const left = rest && rest.gt(0) ? rest : null;
    set(b.refNo, (left && left.lt(b.pending) ? left : dec(b.pending)).toFixed(2));
  };

  if (bills === null) return <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">Looking up open bills…</p>;
  return (
    <div className="space-y-2">
      {Object.entries(picked).map(([ref, amount]) => (
        <React.Fragment key={ref}>
          <input type="hidden" name="billRef" value={ref} />
          <input type="hidden" name="billAmount" value={amount} />
        </React.Fragment>
      ))}
      {shown.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">No open invoices or bills on this date. The amount stays on account.</p>
      ) : (
        <div className="max-h-80 overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted/60 text-xs text-muted-foreground backdrop-blur">
              <tr>
                <th className="w-9 p-2" />
                <th className="p-2 text-left font-medium">Bill</th>
                <th className="hidden p-2 text-left font-medium sm:table-cell">Due</th>
                <th className="p-2 text-right font-medium">Open</th>
                <th className="w-32 p-2 text-right font-medium">Settle</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => {
                const fx = b.currency ? foreign.find((f) => f.refNo === b.refNo) : undefined;
                const on = b.currency ? foreignRef === b.refNo : b.refNo in picked;
                const value = picked[b.refNo] ?? "";
                const bad = on && !b.currency && (!AMOUNT.test(value) || !dec(value).gt(0) || dec(value).gt(b.pending));
                const id = `${idPrefix}-${b.refNo}`;
                return (
                  <tr key={b.refNo} className={cn("border-t", on && "bg-primary/5")}>
                    <td className="p-2 align-middle">
                      <input id={id} type="checkbox" checked={on} disabled={!on && Boolean(foreignRef)} onChange={(e) => tick(b, e.target.checked)} className="block size-4 accent-[var(--primary)]" />
                    </td>
                    <td className="p-2">
                      <label htmlFor={id} className="cursor-pointer">
                        <span className="font-medium">{b.refNo}</span>
                        <span className="block text-xs text-muted-foreground">{formatDate(b.date)}</span>
                      </label>
                    </td>
                    <td className="hidden whitespace-nowrap p-2 text-muted-foreground sm:table-cell">{b.dueDate ? formatDate(b.dueDate) : "—"}</td>
                    <td className="whitespace-nowrap p-2 text-right tabular">{fx ? `${fx.currency} ${fx.open}` : money(b.pending)}</td>
                    <td className="p-1.5">
                      {on && !b.currency && (
                        <Input
                          aria-label={`Settle of ${b.refNo}`}
                          inputMode="decimal"
                          className="h-8 text-right tabular"
                          value={value}
                          aria-invalid={bad}
                          onChange={(e) => set(b.refNo, e.target.value.replace(/,/g, "").trim())}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {gone.length > 0 && (
        <p className="text-xs text-expense">
          {gone.join(", ")} {gone.length === 1 ? "isn't" : "aren't"} open on this date.{" "}
          <button type="button" className="font-medium underline underline-offset-2" onClick={() => onChange(Object.fromEntries(Object.entries(picked).filter(([ref]) => !gone.includes(ref))))}>
            Remove
          </button>
        </p>
      )}
      {shown.length > 0 && !foreignRef && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p aria-live="polite">
            {total.gt(0) && <>Settling {money(total)}. </>}
            {rest && rest.gt(0) && <>{money(rest)} stays on account.</>}
            {rest && rest.lt(0) && <span className="text-expense">That is {money(rest.abs())} more than the amount.</span>}
          </p>
          <div className="flex gap-1">
            {available?.gt(0) && shown.some((b) => !b.currency) && (
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onChange(oldestFirst(shown, available))}>
                Settle oldest first
              </Button>
            )}
            {Object.keys(picked).length > 0 && (
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onChange({})}>
                Clear
              </Button>
            )}
          </div>
        </div>
      )}
      {hidden > 0 && <p className="text-xs text-muted-foreground">Foreign-currency bills are settled from Billing, so the exchange difference is booked.</p>}
    </div>
  );
}
