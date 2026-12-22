"use client";

import * as React from "react";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { SerialFields } from "@/components/inventory/serial-fields";
import { saveOpeningAction } from "./actions";

type Row = { godownId: string; name: string; qty: string; rate: string; serials?: string };

/** Opening quantity and rate per godown; the value is worked out. */
export function OpeningForm({ workspaceId, itemId, unit, currency, date, sharedDate, rows: initial, serialNumbers }: {
  workspaceId: string; itemId: string; unit: string; currency: string; date: string; sharedDate: boolean; rows: Row[];
  /** Kept by serial number: each godown lists the numbers of the units it holds. */
  serialNumbers?: boolean;
}) {
  const [rows, setRows] = React.useState(initial);
  const value = (r: Row) => dec(Number(r.qty) || 0).times(dec(Number(r.rate) || 0));
  const total = rows.reduce((s, r) => s.plus(value(r)), dec(0));
  const set = (i: number, patch: Partial<Row>) => setRows((list) => list.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  return (
    <ActionForm action={saveOpeningAction.bind(null, workspaceId, itemId)} className="space-y-4">
      <FormField
        label="As of"
        htmlFor="o-date"
        required
        hint={sharedDate ? "Every item's opening stock counts from this one date. Changing it moves them all." : "Usually the day your books start in BIZACC."}
      >
        <Input id="o-date" name="date" type="date" required defaultValue={date} className="sm:max-w-48" />
      </FormField>
      <div className="space-y-2">
        <div className="hidden grid-cols-12 gap-3 px-1 text-xs font-medium text-muted-foreground sm:grid">
          <span className="col-span-4">Godown</span>
          <span className="col-span-3">Quantity ({unit})</span>
          <span className="col-span-2">Rate</span>
          <span className="col-span-3 text-right">Value</span>
        </div>
        {rows.map((r, i) => (
          <div key={r.godownId} className="grid grid-cols-2 items-center gap-3 rounded-xl border border-border/70 bg-muted/30 p-3 sm:grid-cols-12 sm:border-0 sm:bg-transparent sm:p-1">
            <input type="hidden" name="godownId" value={r.godownId} />
            <span className="col-span-2 text-sm font-medium sm:col-span-4">{r.name}</span>
            <label className="sm:col-span-3">
              <span className="sr-only">Quantity in {r.name}</span>
              <Input name="qty" type="number" step=".001" min="0" inputMode="decimal" className="tabular" placeholder="0" value={r.qty} onChange={(e) => set(i, { qty: e.target.value })} />
            </label>
            <label className="sm:col-span-2">
              <span className="sr-only">Rate in {r.name}</span>
              <Input name="rate" type="number" step=".01" min="0" inputMode="decimal" className="tabular" placeholder="0.00" value={r.rate} onChange={(e) => set(i, { rate: e.target.value })} />
            </label>
            <span className="col-span-2 text-right text-sm tabular sm:col-span-3">{formatMoney(value(r), currency, { decimals: true })}</span>
            <input type="hidden" name="serials" value={serialNumbers ? r.serials ?? "" : ""} />
            {serialNumbers && Number(r.qty) > 0 && (
              <SerialFields id={`o-serials-${r.godownId}`} itemId={itemId} godownId={r.godownId} unit={unit} qty={r.qty} inward serials={[]} value={r.serials ?? ""} onChange={(serials) => set(i, { serials })} />
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <p className="text-sm">
          Opening value <span className="ml-2 font-semibold tabular">{formatMoney(total, currency, { decimals: true })}</span>
        </p>
        <SubmitButton>Save opening stock</SubmitButton>
      </div>
      <p className="text-xs text-muted-foreground">The Stock-in-Hand ledger&apos;s opening balance is kept equal to all items&apos; opening stock, against Opening Balance Equity.</p>
    </ActionForm>
  );
}
