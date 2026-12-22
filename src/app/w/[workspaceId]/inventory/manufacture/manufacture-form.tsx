"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { dec, formatMoney, type Decimal } from "@/lib/money";
import type { BomView } from "@/lib/accounting/manufacturing";
import { BatchFields, knownBatch, type BatchOption } from "@/components/inventory/batch-fields";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { recordManufacture } from "../actions";
import { qtyText } from "../format";

/** An active stock item: what one unit costs now, and what each godown holds today. */
export type MakeItem = { id: string; name: string; unit: string; batchWise?: boolean; expiryDates?: boolean; rate: string; onHand: Record<string, string> };
type Line = { key: number; item: string; qty: string; batch?: string };
type ByProduct = Line & { share: string; expiry?: string };
type Cost = { key: number; description: string; amount: string };

const num = (v: string) => (/^\d+(\.\d+)?$/.test(v.trim()) ? dec(v.trim()) : dec(0));
const q3 = (v: Decimal) => v.toDecimalPlaces(3).toString();

export function ManufactureForm({
  workspaceId, items, godowns, boms, today, requestId, currency, initialBom, batches = [],
}: {
  workspaceId: string; items: MakeItem[]; godowns: { id: string; name: string }[]; boms: BomView[]; today: string; requestId: string; currency: string; initialBom?: string; batches?: BatchOption[];
}) {
  const key = React.useRef(1000);
  const next = () => key.current++;
  const first = boms.find((b) => b.id === initialBom);
  const [bomId, setBomId] = React.useState(first?.id ?? "");
  const [item, setItem] = React.useState(first?.itemId ?? "");
  const [qty, setQty] = React.useState(first?.quantity ?? "");
  const [from, setFrom] = React.useState(godowns[0]?.id ?? "");
  const [into, setInto] = React.useState(godowns[0]?.id ?? "");
  const [components, setComponents] = React.useState<Line[]>([{ key: 0, item: "", qty: "" }]);
  const [byproducts, setByproducts] = React.useState<ByProduct[]>([]);
  const [costs, setCosts] = React.useState<Cost[]>([]);
  const [madeBatch, setMadeBatch] = React.useState({ batch: "", expiry: "" });
  const itemOf = (id: string) => items.find((i) => i.id === id);
  const made = itemOf(item);
  const bom = boms.find((b) => b.id === bomId);
  const money = (v: Decimal) => formatMoney(v.toFixed(2), currency, { decimals: true });

  // Lines come from the bill of materials, scaled to the quantity being made.
  const fill = React.useCallback((b: BomView | undefined, making: string) => {
    if (!b) return;
    const factor = num(making).gt(0) ? num(making).div(dec(b.quantity)) : dec(1);
    setComponents(b.components.map((c) => ({ key: next(), item: c.item, qty: q3(dec(c.qty).times(factor)) })));
    setByproducts(b.byproducts.map((x) => ({ key: next(), item: x.item, qty: q3(dec(x.qty).times(factor)), share: x.share })));
    setCosts(b.costs.map((c) => ({ key: next(), description: c.description, amount: dec(c.amount).times(factor).toFixed(2) })));
  }, []);
  React.useEffect(() => {
    if (first) fill(first, first.quantity);
  }, [first, fill]);

  const chooseBom = (id: string) => {
    setBomId(id);
    const b = boms.find((x) => x.id === id);
    if (!b) return;
    setItem(b.itemId);
    const making = num(qty).gt(0) ? qty : b.quantity;
    setQty(making);
    fill(b, making);
  };
  const changeQty = (v: string) => {
    setQty(v);
    if (bom && num(v).gt(0)) fill(bom, v);
  };

  const materials = components.reduce((s, c) => s.plus(num(c.qty).times(num(itemOf(c.item)?.rate ?? "0"))), dec(0));
  const extra = costs.reduce((s, c) => s.plus(num(c.amount)), dec(0));
  const shares = byproducts.reduce((s, b) => s.plus(num(b.share)), dec(0));
  const mainCost = materials.plus(extra).times(dec(100).minus(shares)).div(100);
  const short = components.filter((c) => {
    const it = itemOf(c.item);
    return it && num(c.qty).gt(num(it.onHand[from] ?? "0"));
  });
  const fromName = godowns.length > 1 ? ` in ${godowns.find((g) => g.id === from)?.name ?? "this godown"}` : "";

  const itemOptions = (exclude: string[]) =>
    items
      .filter((i) => !exclude.includes(i.id))
      .map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ));

  return (
    <ActionForm customMessage action={recordManufacture.bind(null, workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      <input type="hidden" name="requestId" value={requestId} />
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle>What you made</CardTitle>
            <CardDescription>
              {boms.length ? "Pick a bill of materials to fill in the components. Changing the quantity scales them again." : "Enter the components used. Add bills of materials to fill these in for you."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {boms.length > 0 && (
              <FormField label="Bill of materials" htmlFor="f-bom" className="sm:col-span-2">
                <NativeSelect id="f-bom" name="bom" value={bomId} onChange={(e) => chooseBom(e.target.value)}>
                  <option value="">None: enter the components myself</option>
                  {boms.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.itemName} · {b.name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            )}
            <FormField label="Item made" htmlFor="f-item" required>
              <NativeSelect
                id="f-item"
                name="item"
                required
                value={item}
                onChange={(e) => {
                  setItem(e.target.value);
                  if (bom && bom.itemId !== e.target.value) setBomId("");
                }}
              >
                <option value="">Choose an item…</option>
                {itemOptions([])}
              </NativeSelect>
            </FormField>
            <FormField label={made ? `Quantity made (${made.unit})` : "Quantity made"} htmlFor="f-qty" required>
              <Input id="f-qty" name="qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={qty} onChange={(e) => changeQty(e.target.value)} />
            </FormField>
            {(() => {
              const m = items.find((i) => i.id === item && i.batchWise);
              return (
                <>
                  <input type="hidden" name="batch" value={m ? madeBatch.batch : ""} />
                  <input type="hidden" name="expiry" value={m && !knownBatch(batches, m.id, madeBatch.batch) ? madeBatch.expiry : ""} />
                  {m && (
                    <div className="grid grid-cols-2 gap-3 sm:col-span-2 sm:grid-cols-12">
                      <BatchFields id="f-batch" itemId={m.id} unit={m.unit} expiryDates={m.expiryDates} godownId={into} inward date={today} batches={batches} batch={madeBatch.batch} expiry={madeBatch.expiry} onChange={(patch) => setMadeBatch((b) => ({ ...b, ...patch }))} />
                    </div>
                  )}
                </>
              );
            })()}
            {godowns.length > 1 ? (
              <>
                <FormField label="Components taken from" htmlFor="f-from" required>
                  <GodownSelect id="f-from" godowns={godowns} value={from} onChange={setFrom} />
                </FormField>
                <FormField label="Goods made go to" htmlFor="f-into" required>
                  <GodownSelect id="f-into" name="godown" godowns={godowns} value={into} onChange={setInto} />
                </FormField>
              </>
            ) : (
              <input type="hidden" name="godown" value={into} />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Components used</CardTitle>
            <CardDescription>These leave stock{fromName} at what they cost.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {components.map((c, n) => {
              const it = itemOf(c.item);
              const here = it ? num(it.onHand[from] ?? "0") : null;
              const over = it && here !== null && num(c.qty).gt(here);
              return (
                <div key={c.key} className="grid grid-cols-12 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3">
                  <input type="hidden" name="c_godown" value={from} />
                  <FormField label="Item" htmlFor={`c-item-${c.key}`} required className="col-span-12 sm:col-span-7">
                    <NativeSelect id={`c-item-${c.key}`} name="c_item" required value={c.item} onChange={(e) => setComponents((l) => l.map((x) => (x.key === c.key ? { ...x, item: e.target.value } : x)))}>
                      <option value="">Choose an item…</option>
                      {itemOptions([item])}
                    </NativeSelect>
                  </FormField>
                  <FormField
                    label={it ? `Quantity (${it.unit})` : "Quantity"}
                    htmlFor={`c-qty-${c.key}`}
                    required
                    className="col-span-9 sm:col-span-4"
                    hint={it && here !== null ? <span className={over ? "text-expense" : undefined}>{qtyText(here.toString(), it.unit)}{fromName} today</span> : undefined}
                  >
                    <Input id={`c-qty-${c.key}`} name="c_qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={c.qty} onChange={(e) => setComponents((l) => l.map((x) => (x.key === c.key ? { ...x, qty: e.target.value } : x)))} />
                  </FormField>
                  <input type="hidden" name="c_batch" value={it?.batchWise ? c.batch ?? "" : ""} />
                  {it?.batchWise && (
                    <div className="col-span-12 grid grid-cols-2 gap-3 sm:col-span-11 sm:grid-cols-12">
                      <BatchFields id={`c-batch-${c.key}`} itemId={it.id} unit={it.unit} godownId={from} inward={false} date={today} batches={batches} batch={c.batch ?? ""} expiry="" onChange={(patch) => setComponents((l) => l.map((x) => (x.key === c.key ? { ...x, ...patch } : x)))} />
                    </div>
                  )}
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
            <CardDescription>Anything else the batch gave, with the share of its cost each carries.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {byproducts.map((b, n) => {
              const it = itemOf(b.item);
              return (
                <div key={b.key} className="grid grid-cols-12 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3">
                  <input type="hidden" name="b_godown" value={into} />
                  <FormField label="Item" htmlFor={`b-item-${b.key}`} required className="col-span-12 sm:col-span-6">
                    <NativeSelect id={`b-item-${b.key}`} name="b_item" required value={b.item} onChange={(e) => setByproducts((l) => l.map((x) => (x.key === b.key ? { ...x, item: e.target.value } : x)))}>
                      <option value="">Choose an item…</option>
                      {itemOptions([item])}
                    </NativeSelect>
                  </FormField>
                  <FormField label={it ? `Quantity (${it.unit})` : "Quantity"} htmlFor={`b-qty-${b.key}`} required className="col-span-5 sm:col-span-3">
                    <Input id={`b-qty-${b.key}`} name="b_qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={b.qty} onChange={(e) => setByproducts((l) => l.map((x) => (x.key === b.key ? { ...x, qty: e.target.value } : x)))} />
                  </FormField>
                  <FormField label="Cost %" htmlFor={`b-share-${b.key}`} required className="col-span-4 sm:col-span-2">
                    <Input id={`b-share-${b.key}`} name="b_share" type="number" step=".01" min="0" max="99.99" inputMode="decimal" className="tabular" required value={b.share} onChange={(e) => setByproducts((l) => l.map((x) => (x.key === b.key ? { ...x, share: e.target.value } : x)))} />
                  </FormField>
                  <input type="hidden" name="b_batch" value={it?.batchWise ? b.batch ?? "" : ""} />
                  <input type="hidden" name="b_expiry" value={it?.batchWise && !knownBatch(batches, it.id, b.batch) ? b.expiry ?? "" : ""} />
                  {it?.batchWise && (
                    <div className="col-span-12 grid grid-cols-2 gap-3 sm:col-span-11 sm:grid-cols-12">
                      <BatchFields id={`b-batch-${b.key}`} itemId={it.id} unit={it.unit} expiryDates={it.expiryDates} godownId={into} inward date={today} batches={batches} batch={b.batch ?? ""} expiry={b.expiry ?? ""} onChange={(patch) => setByproducts((l) => l.map((x) => (x.key === b.key ? { ...x, ...patch } : x)))} />
                    </div>
                  )}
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
            <CardTitle>Other costs</CardTitle>
            <CardDescription>Labour, power or job work for this batch. They go into what the goods made cost; record the expense itself as usual.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {costs.map((c, n) => (
              <div key={c.key} className="grid grid-cols-12 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3">
                <FormField label="What" htmlFor={`x-desc-${c.key}`} required className="col-span-12 sm:col-span-7">
                  <Input id={`x-desc-${c.key}`} name="x_description" required maxLength={120} value={c.description} onChange={(e) => setCosts((l) => l.map((x) => (x.key === c.key ? { ...x, description: e.target.value } : x)))} />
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
          <CardTitle>Manufacturing journal</CardTitle>
          <CardDescription>Numbered MJ/yy-yy/0001 in each financial year. No ledger entry is made; closing stock changes with it.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label="Date" htmlFor="f-date" required>
            <Input id="f-date" name="date" type="date" required defaultValue={today} max={today} />
          </FormField>
          <dl className="space-y-2 text-sm">
            <Row label="Components, at today's cost" value={money(materials)} />
            <Row label="Other costs" value={money(extra)} />
            {shares.gt(0) && <Row label={`By-products carry ${shares.toString()}%`} value={`− ${money(materials.plus(extra).minus(mainCost))}`} />}
            <Row label={made ? `${made.name} costs about` : "Goods made cost about"} value={money(mainCost)} strong />
            {made && num(qty).gt(0) && <Row label={`Per ${made.unit}`} value={money(mainCost.div(num(qty)))} />}
          </dl>
          {short.length > 0 && (
            <p className="text-sm text-expense">
              Not enough {short.map((c) => itemOf(c.item)!.name).join(", ")}
              {fromName} today. Buy or move it in first, or pick an earlier date if you had it then.
            </p>
          )}
          <FormField label="Narration" htmlFor="f-narration">
            <Textarea id="f-narration" name="narration" rows={2} maxLength={400} placeholder="e.g. Batch 14, night shift" />
          </FormField>
          <ActionMessage />
          <SubmitButton className="w-full">Save manufacturing journal</SubmitButton>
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

function GodownSelect({ id, name, godowns, value, onChange }: { id: string; name?: string; godowns: { id: string; name: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <NativeSelect id={id} name={name} required value={value} onChange={(e) => onChange(e.target.value)}>
      {godowns.map((g) => (
        <option key={g.id} value={g.id}>
          {g.name}
        </option>
      ))}
    </NativeSelect>
  );
}
