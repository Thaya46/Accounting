"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveOpeningBatchesAction } from "./actions";

type Row = { key: number; godownId: string; batch: string; mfg: string; expiry: string; qty: string };

/** Splits an item's opening stock into batches, per godown. */
export function OpeningBatchesForm({ workspaceId, itemId, unit, expiryDates, godowns, opening, rows: initial }: {
  workspaceId: string; itemId: string; unit: string; expiryDates: boolean;
  godowns: { id: string; name: string }[];
  /** The opening quantity per godown. */
  opening: Record<string, string>;
  rows: Omit<Row, "key">[];
}) {
  const first = godowns.find((g) => Number(opening[g.id] ?? 0) > 0)?.id ?? godowns[0]?.id ?? "";
  const blank = (key: number): Row => ({ key, godownId: first, batch: "", mfg: "", expiry: "", qty: "" });
  const [rows, setRows] = React.useState<Row[]>(() => (initial.length ? initial.map((r, key) => ({ ...r, key })) : [blank(0)]));
  const next = React.useRef(rows.length);
  const set = (key: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const split = (godownId: string) => rows.filter((r) => r.godownId === godownId).reduce((s, r) => s + (Number(r.qty) || 0), 0);
  const withStock = godowns.filter((g) => Number(opening[g.id] ?? 0) > 0);

  return (
    <ActionForm action={saveOpeningBatchesAction.bind(null, workspaceId, itemId)} className="space-y-3">
      <div className="hidden grid-cols-12 gap-2 px-1 text-xs font-medium text-muted-foreground sm:grid">
        <span className="col-span-3">Godown</span>
        <span className="col-span-3">Batch</span>
        <span className="col-span-2">Made</span>
        <span className="col-span-2">Expires</span>
        <span className="col-span-2">Quantity ({unit})</span>
      </div>
      {rows.map((r, i) => (
        <div key={r.key} className="grid grid-cols-2 items-center gap-2 rounded-xl border border-border/70 bg-muted/30 p-2 sm:grid-cols-12 sm:border-0 sm:bg-transparent sm:p-1">
          <label className="col-span-2 sm:col-span-3">
            <span className="sr-only">Godown on row {i + 1}</span>
            <NativeSelect name="godownId" value={r.godownId} onChange={(e) => set(r.key, { godownId: e.target.value })}>
              {godowns.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="col-span-2 sm:col-span-3">
            <span className="sr-only">Batch on row {i + 1}</span>
            <Input name="batch" maxLength={30} placeholder="Batch number" required={Boolean(r.qty)} value={r.batch} onChange={(e) => set(r.key, { batch: e.target.value })} />
          </label>
          <label className="sm:col-span-2">
            <span className="sr-only">Made on, row {i + 1}</span>
            <Input name="mfg" type="date" value={r.mfg} onChange={(e) => set(r.key, { mfg: e.target.value })} />
          </label>
          <label className="sm:col-span-2">
            <span className="sr-only">Expires on, row {i + 1}</span>
            <Input name="expiry" type="date" required={expiryDates && Boolean(r.qty)} value={r.expiry} onChange={(e) => set(r.key, { expiry: e.target.value })} />
          </label>
          <div className="col-span-2 flex items-center gap-1 sm:col-span-2">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Quantity on row {i + 1}</span>
              <Input name="qty" type="number" step=".001" min="0" inputMode="decimal" className="tabular" placeholder="0" value={r.qty} onChange={(e) => set(r.key, { qty: e.target.value })} />
            </label>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove row ${i + 1}`} onClick={() => setRows((list) => (list.length === 1 ? [blank(next.current++)] : list.filter((x) => x.key !== r.key)))}>
              <Trash2 />
            </Button>
          </div>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={() => setRows((list) => [...list, { ...blank(next.current++), godownId: list.at(-1)?.godownId ?? first }])}>
        <Plus /> Add a batch
      </Button>
      <ul className="space-y-0.5 text-xs text-muted-foreground">
        {withStock.map((g) => {
          const left = Number(opening[g.id]) - split(g.id);
          return (
            <li key={g.id} className={left < 0 ? "text-expense" : undefined}>
              {g.name}: {opening[g.id]} {unit} opening, {split(g.id)} in batches{left > 0 ? `, ${left} with no batch yet` : left < 0 ? ", more than the opening stock" : ""}.
            </li>
          );
        })}
      </ul>
      <div className="flex justify-end border-t pt-3">
        <SubmitButton>Save batches</SubmitButton>
      </div>
      <p className="text-xs text-muted-foreground">Stock with no batch can&apos;t go out on a voucher until it is put in one.</p>
    </ActionForm>
  );
}
