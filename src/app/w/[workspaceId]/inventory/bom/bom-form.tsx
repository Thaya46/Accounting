"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { dec, formatMoney } from "@/lib/money";
import type { BomView } from "@/lib/accounting/manufacturing";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { saveBomAction } from "../actions";

/** A stock item, with what one unit costs today. */
export type BomItem = { id: string; name: string; unit: string; rate: string };
type Component = { key: number; item: string; qty: string };
type ByProduct = Component & { share: string };
type Cost = { key: number; description: string; amount: string };

const num = (v: string) => (/^\d+(\.\d+)?$/.test(v.trim()) ? dec(v.trim()) : dec(0));

export function BomForm({ workspaceId, items, bom, currency, defaultItem }: { workspaceId: string; items: BomItem[]; bom?: BomView; currency: string; defaultItem?: string }) {
  const key = React.useRef(100);
  const next = () => key.current++;
  const [item, setItem] = React.useState(bom?.itemId ?? defaultItem ?? "");
  const [quantity, setQuantity] = React.useState(bom?.quantity ?? "1");
  const [components, setComponents] = React.useState<Component[]>(bom?.components.length ? bom.components.map((c, i) => ({ key: i, ...c })) : [{ key: 0, item: "", qty: "" }]);
  const [byproducts, setByproducts] = React.useState<ByProduct[]>(bom?.byproducts.map((b, i) => ({ key: i + 50, ...b })) ?? []);
  const [costs, setCosts] = React.useState<Cost[]>(bom?.costs.map((c, i) => ({ key: i + 80, ...c })) ?? []);
  const itemOf = (id: string) => items.find((i) => i.id === id);
  const made = itemOf(item);
  const money = (v: ReturnType<typeof dec>) => formatMoney(v.toFixed(2), currency, { decimals: true });

  // What a batch would cost at today's stock values.
  const materials = components.reduce((s, c) => s.plus(num(c.qty).times(num(itemOf(c.item)?.rate ?? "0"))), dec(0));
  const extra = costs.reduce((s, c) => s.plus(num(c.amount)), dec(0));
  const shares = byproducts.reduce((s, b) => s.plus(num(b.share)), dec(0));
  const batch = materials.plus(extra);
  const mainCost = batch.times(dec(100).minus(shares)).div(100);
  const perUnit = num(quantity).gt(0) ? mainCost.div(num(quantity)) : null;

  const options = (exclude: string[]) =>
    items
      .filter((i) => !exclude.includes(i.id))
      .map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ));

  return (
    <ActionForm customMessage action={saveBomAction.bind(null, workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      {bom && <input type="hidden" name="id" value={bom.id} />}
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle>What it makes</CardTitle>
            <CardDescription>One batch: the components below make this many units of the item.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField label="Item made" htmlFor="m-item" required className="sm:col-span-2">
              <NativeSelect id="m-item" name="item" required value={item} onChange={(e) => setItem(e.target.value)}>
                <option value="">Choose an item…</option>
                {options([])}
              </NativeSelect>
            </FormField>
            <FormField label="Name" htmlFor="m-name" required hint="To tell one recipe from another, e.g. Standard or Large batch.">
              <Input id="m-name" name="name" required maxLength={80} defaultValue={bom?.name ?? "Standard"} />
            </FormField>
            <FormField label={made ? `Batch makes (${made.unit})` : "Batch makes"} htmlFor="m-qty" required>
              <Input id="m-qty" name="quantity" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Components</CardTitle>
            <CardDescription>The raw materials and parts one batch uses up.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {components.map((c, n) => {
              const it = itemOf(c.item);
              return (
                <div key={c.key} className="grid grid-cols-12 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3">
                  <FormField label="Item" htmlFor={`c-item-${c.key}`} required className="col-span-12 sm:col-span-7">
                    <NativeSelect id={`c-item-${c.key}`} name="c_item" required value={c.item} onChange={(e) => setComponents((l) => l.map((x) => (x.key === c.key ? { ...x, item: e.target.value } : x)))}>
                      <option value="">Choose an item…</option>
                      {options([item])}
                    </NativeSelect>
                  </FormField>
                  <FormField label={it ? `Quantity (${it.unit})` : "Quantity"} htmlFor={`c-qty-${c.key}`} required className="col-span-9 sm:col-span-4">
                    <Input id={`c-qty-${c.key}`} name="c_qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={c.qty} onChange={(e) => setComponents((l) => l.map((x) => (x.key === c.key ? { ...x, qty: e.target.value } : x)))} />
                  </FormField>
                  <div className="col-span-3 flex justify-end sm:col-span-1 sm:pt-[26px]">
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove component ${n + 1}`} disabled={components.length === 1} onClick={() => setComponents((l) => l.filter((x) => x.key !== c.key))}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              );
            })}
            <Button type="button" variant="outline" size="sm" disabled={components.length >= 100} onClick={() => setComponents((l) => [...l, { key: next(), item: "", qty: "" }])}>
              <Plus /> Add a component
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>By-products and scrap</CardTitle>
            <CardDescription>Anything else a batch gives, with the share of the batch cost it carries. Scrap is often 0%.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {byproducts.map((b, n) => {
              const it = itemOf(b.item);
              return (
                <div key={b.key} className="grid grid-cols-12 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3">
                  <FormField label="Item" htmlFor={`b-item-${b.key}`} required className="col-span-12 sm:col-span-6">
                    <NativeSelect id={`b-item-${b.key}`} name="b_item" required value={b.item} onChange={(e) => setByproducts((l) => l.map((x) => (x.key === b.key ? { ...x, item: e.target.value } : x)))}>
                      <option value="">Choose an item…</option>
                      {options([item])}
                    </NativeSelect>
                  </FormField>
                  <FormField label={it ? `Quantity (${it.unit})` : "Quantity"} htmlFor={`b-qty-${b.key}`} required className="col-span-5 sm:col-span-3">
                    <Input id={`b-qty-${b.key}`} name="b_qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={b.qty} onChange={(e) => setByproducts((l) => l.map((x) => (x.key === b.key ? { ...x, qty: e.target.value } : x)))} />
                  </FormField>
                  <FormField label="Cost %" htmlFor={`b-share-${b.key}`} required className="col-span-4 sm:col-span-2">
                    <Input id={`b-share-${b.key}`} name="b_share" type="number" step=".01" min="0" max="99.99" inputMode="decimal" className="tabular" required value={b.share} onChange={(e) => setByproducts((l) => l.map((x) => (x.key === b.key ? { ...x, share: e.target.value } : x)))} />
                  </FormField>
                  <div className="col-span-3 flex justify-end sm:col-span-1 sm:pt-[26px]">
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove by-product ${n + 1}`} onClick={() => setByproducts((l) => l.filter((x) => x.key !== b.key))}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              );
            })}
            <Button type="button" variant="outline" size="sm" disabled={byproducts.length >= 20} onClick={() => setByproducts((l) => [...l, { key: next(), item: "", qty: "", share: "0" }])}>
              <Plus /> Add a by-product
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Other costs per batch</CardTitle>
            <CardDescription>Labour, power, job work. Added to what the item made costs; book the expense itself as usual.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {costs.map((c, n) => (
              <div key={c.key} className="grid grid-cols-12 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3">
                <FormField label="What" htmlFor={`x-desc-${c.key}`} required className="col-span-12 sm:col-span-7">
                  <Input id={`x-desc-${c.key}`} name="x_description" required maxLength={120} placeholder="e.g. Labour" value={c.description} onChange={(e) => setCosts((l) => l.map((x) => (x.key === c.key ? { ...x, description: e.target.value } : x)))} />
                </FormField>
                <FormField label="Amount" htmlFor={`x-amount-${c.key}`} required className="col-span-9 sm:col-span-4">
                  <Input id={`x-amount-${c.key}`} name="x_amount" type="number" step=".01" min="0" inputMode="decimal" className="tabular" required value={c.amount} onChange={(e) => setCosts((l) => l.map((x) => (x.key === c.key ? { ...x, amount: e.target.value } : x)))} />
                </FormField>
                <div className="col-span-3 flex justify-end sm:col-span-1 sm:pt-[26px]">
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove cost ${n + 1}`} onClick={() => setCosts((l) => l.filter((x) => x.key !== c.key))}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" disabled={costs.length >= 20} onClick={() => setCosts((l) => [...l, { key: next(), description: "", amount: "" }])}>
              <Plus /> Add a cost
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Cost at today&apos;s values</CardTitle>
          <CardDescription>An estimate from what the components cost in stock now. The real cost is worked out when you manufacture.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="space-y-2 text-sm">
            <Row label="Components" value={money(materials)} />
            <Row label="Other costs" value={money(extra)} />
            {shares.gt(0) && <Row label={`By-products carry ${shares.toString()}%`} value={`− ${money(batch.minus(mainCost))}`} />}
            <Row label={made ? `${made.name}, per batch` : "Item made, per batch"} value={money(mainCost)} strong />
            {perUnit && made && <Row label={`Per ${made.unit}`} value={money(perUnit)} />}
          </dl>
          <FormField label="Notes" htmlFor="m-notes">
            <Textarea id="m-notes" name="notes" rows={2} maxLength={400} defaultValue={bom?.notes ?? ""} />
          </FormField>
          {bom && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="active" defaultChecked={bom.isActive} className="h-4 w-4 accent-[var(--primary)]" /> In use
            </label>
          )}
          <ActionMessage />
          <SubmitButton className="w-full">{bom ? "Save changes" : "Save bill of materials"}</SubmitButton>
        </CardContent>
      </Card>
    </ActionForm>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? "border-t border-border pt-2 font-semibold" : ""}`}>
      <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}
