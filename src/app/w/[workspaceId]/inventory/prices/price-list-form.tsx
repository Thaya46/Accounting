"use client";

import * as React from "react";
import { Plus, Search, Trash2, Wand2 } from "lucide-react";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveListAction } from "./actions";

export type ListItem = { id: string; name: string; unit: string; sku: string | null; salesRate: string | null; gstRate: string };
export type ListRow = { item: string; minQty: string; rate: string; discount: string };
type Row = ListRow & { key: number };

/** Every item with its price at this level from this date, and any quantity breaks under it. */
export function PriceListForm({ workspaceId, levelId, from, includesTax, items, rows: initial, currency }: {
  workspaceId: string; levelId: string; from: string; includesTax: boolean; items: ListItem[]; rows: ListRow[]; currency: string;
}) {
  const key = React.useRef(0);
  const [rows, setRows] = React.useState<Row[]>(() =>
    items.flatMap((i) => {
      const mine = initial.filter((r) => r.item === i.id).sort((a, b) => Number(a.minQty) - Number(b.minQty));
      return (mine.length ? mine : [{ item: i.id, minQty: "", rate: "", discount: "" }]).map((r) => ({ ...r, minQty: Number(r.minQty) ? r.minQty : "", key: key.current++ }));
    }),
  );
  const [filter, setFilter] = React.useState("");
  const set = (k: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.key === k ? { ...r, ...patch } : r)));
  const itemOf = (id: string) => items.find((i) => i.id === id)!;
  const shown = (id: string) => {
    const f = filter.trim().toLowerCase();
    if (!f) return true;
    const i = itemOf(id);
    return i.name.toLowerCase().includes(f) || (i.sku ?? "").toLowerCase().includes(f);
  };
  // Blank prices take the item's own selling price, with GST added when this level's prices include it.
  const fillFromSelling = () =>
    setRows((list) =>
      list.map((r) => {
        const i = itemOf(r.item);
        if (r.rate || r.minQty || !i.salesRate) return r;
        const rate = includesTax ? dec(i.salesRate).times(dec(100).plus(dec(i.gstRate))).div(100) : dec(i.salesRate);
        return { ...r, rate: String(Number(rate.toFixed(2))) };
      }),
    );
  const priced = rows.filter((r) => r.rate).length;

  return (
    <ActionForm customMessage action={saveListAction.bind(null, workspaceId, levelId)} className="space-y-4">
      <input type="hidden" name="from" value={from} />
      <div className="flex flex-wrap items-center gap-2 px-6">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Find an item" placeholder="Find an item" className="pl-9" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={fillFromSelling}>
          <Wand2 /> Fill blanks from selling prices
        </Button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-y border-border bg-muted/40 text-left text-xs font-medium text-muted-foreground">
              <th className="py-2 pl-6 font-medium">Item</th>
              <th className="w-32 py-2 font-medium">From quantity</th>
              <th className="w-36 py-2 font-medium">{includesTax ? "Price incl. GST" : "Price before GST"}</th>
              <th className="w-28 py-2 font-medium">Discount %</th>
              <th className="w-24 py-2 pr-6 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, n) => {
              const i = itemOf(r.item);
              const first = n === 0 || rows[n - 1].item !== r.item;
              const last = n === rows.length - 1 || rows[n + 1].item !== r.item;
              return (
                <tr key={r.key} className={`${first ? "border-t border-border/60" : ""} ${shown(r.item) ? "" : "hidden"}`}>
                  <td className="py-1.5 pl-6 align-middle">
                    <input type="hidden" name="p_item" value={r.item} />
                    {first ? (
                      <>
                        <span className="font-medium">{i.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {i.unit}
                          {i.salesRate ? ` · selling price ${formatMoney(i.salesRate, currency, { decimals: true })}` : ""}
                        </span>
                      </>
                    ) : (
                      <span className="pl-4 text-xs text-muted-foreground">Quantity break</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-2">
                    {first ? (
                      <>
                        <input type="hidden" name="p_minQty" value="" />
                        <span className="text-xs text-muted-foreground">Any</span>
                      </>
                    ) : (
                      <Input name="p_minQty" aria-label={`${i.name}: from quantity`} type="number" step=".001" min=".001" inputMode="decimal" className="h-8 tabular" required value={r.minQty} onChange={(e) => set(r.key, { minQty: e.target.value })} />
                    )}
                  </td>
                  <td className="py-1.5 pr-2">
                    <Input name="p_rate" aria-label={`${i.name}: price`} type="number" step=".01" min="0" inputMode="decimal" className="h-8 tabular" placeholder="—" value={r.rate} onChange={(e) => set(r.key, { rate: e.target.value })} />
                  </td>
                  <td className="py-1.5 pr-2">
                    <Input name="p_discount" aria-label={`${i.name}: discount`} type="number" step=".01" min="0" max="100" inputMode="decimal" className="h-8 tabular" placeholder="0" value={r.discount} onChange={(e) => set(r.key, { discount: e.target.value })} />
                  </td>
                  <td className="py-1.5 pr-6 text-right whitespace-nowrap">
                    {last && (
                      <Button type="button" variant="ghost" size="icon" aria-label={`Add a quantity break for ${i.name}`} title="Add a quantity break" onClick={() => setRows((list) => { const at = list.findIndex((x) => x.key === r.key); return [...list.slice(0, at + 1), { key: key.current++, item: r.item, minQty: "", rate: "", discount: "" }, ...list.slice(at + 1)]; })}>
                        <Plus />
                      </Button>
                    )}
                    {!first && (
                      <Button type="button" variant="ghost" size="icon" aria-label={`Remove this quantity break for ${i.name}`} onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                        <Trash2 />
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pb-6">
        <p className="text-xs text-muted-foreground">{priced} price{priced === 1 ? "" : "s"} entered. Items left blank use their own selling price.</p>
        <div className="flex flex-col items-end gap-2">
          <ActionMessage />
          <SubmitButton>Save price list</SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}
