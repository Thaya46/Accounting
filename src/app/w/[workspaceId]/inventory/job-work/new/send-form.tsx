"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { SegmentedControl } from "@/components/transactions/form-parts";
import { qtyText } from "../../format";
import { sendAction } from "../actions";

type Item = { id: string; name: string; unit: string; rate: string; onHand: Record<string, string> };
type Line = { key: number; item: string; qty: string; from: string; value: string; edited: boolean };
type GoodsType = "INPUTS" | "CAPITAL";
const TYPES = [
  { value: "INPUTS" as const, label: "Inputs" },
  { value: "CAPITAL" as const, label: "Capital goods" },
];

export function SendForm({ workspaceId, today, requestId, party: initialParty, parties, godowns, registrations, items }: {
  workspaceId: string; today: string; requestId: string; party: string;
  parties: { id: string; name: string; gstin: string | null; supplier: boolean }[];
  godowns: { id: string; name: string }[]; registrations: { id: string; label: string }[]; items: Item[];
}) {
  const first = godowns[0]?.id ?? "";
  const blank = (key: number): Line => ({ key, item: "", qty: "", from: first, value: "", edited: false });
  const [lines, setLines] = React.useState<Line[]>([blank(0)]);
  const [goodsType, setGoodsType] = React.useState<GoodsType>("INPUTS");
  const [party, setParty] = React.useState(initialParty);
  const next = React.useRef(1);
  const itemOf = (id: string) => items.find((i) => i.id === id);
  // The challan value defaults to what the goods cost; it can be changed (rule 55 asks for the taxable value).
  const worth = (item: string, qty: string) => {
    const i = itemOf(item);
    const n = Number(qty);
    return i && n > 0 && Number(i.rate) > 0 ? (Number(i.rate) * n).toFixed(2) : "";
  };
  const set = (key: number, patch: Partial<Line>) =>
    setLines((list) => list.map((l) => {
      if (l.key !== key) return l;
      const merged = { ...l, ...patch };
      return merged.edited || "value" in patch ? merged : { ...merged, value: worth(merged.item, merged.qty) };
    }));
  const total = lines.reduce((s, l) => s + (Number(l.value) || 0), 0);
  const suppliers = parties.filter((p) => p.supplier);
  const others = parties.filter((p) => !p.supplier);

  return (
    <ActionForm customMessage action={sendAction.bind(null, workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="goodsType" value={goodsType} />
      <Card className="min-w-0 lg:col-span-2">
        <CardHeader className="gap-3">
          <SegmentedControl ariaLabel="Kind of goods" value={goodsType} onChange={setGoodsType} options={TYPES} size="sm" />
          <CardDescription>
            {goodsType === "INPUTS"
              ? "Inputs (raw materials, parts, semi-finished goods) must come back, or be supplied from the job worker's premises, within one year."
              : "Capital goods (machines, equipment) must come back within three years. Moulds, dies, jigs, fixtures and tools need not come back."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {lines.map((l, n) => {
            const item = itemOf(l.item);
            const here = item ? item.onHand[l.from] ?? "0" : null;
            return (
              <div key={l.key} className="grid grid-cols-2 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3 sm:grid-cols-12">
                <FormField label="Item" htmlFor={`s-item-${l.key}`} required className="col-span-2 sm:col-span-6">
                  <NativeSelect id={`s-item-${l.key}`} name="item" required value={l.item} onChange={(e) => set(l.key, { item: e.target.value })}>
                    <option value="">Choose an item…</option>
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <FormField label="From godown" htmlFor={`s-from-${l.key}`} required className="col-span-2 sm:col-span-6" hint={item && here !== null ? `${qtyText(here, item.unit)} here today` : undefined}>
                  <NativeSelect id={`s-from-${l.key}`} name="from" required value={l.from} onChange={(e) => set(l.key, { from: e.target.value })}>
                    {godowns.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <FormField label={`Quantity${item ? ` (${item.unit})` : ""}`} htmlFor={`s-qty-${l.key}`} required className="sm:col-span-5">
                  <Input id={`s-qty-${l.key}`} name="qty" type="number" step=".001" min="0.001" inputMode="decimal" required className="tabular" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} />
                </FormField>
                <FormField label="Value" htmlFor={`s-value-${l.key}`} required className="sm:col-span-5" hint={l.edited ? undefined : "What it cost; change it if needed."}>
                  <Input id={`s-value-${l.key}`} name="value" type="number" step=".01" min="0.01" inputMode="decimal" required className="tabular" value={l.value} onChange={(e) => set(l.key, { value: e.target.value, edited: true })} />
                </FormField>
                <div className="col-span-2 flex justify-end sm:col-span-2 sm:pt-[26px]">
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${n + 1}`} disabled={lines.length === 1} onClick={() => setLines((list) => list.filter((x) => x.key !== l.key))}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button type="button" variant="outline" size="sm" disabled={lines.length >= 100} onClick={() => setLines((list) => [...list, blank(next.current++)])}>
              <Plus /> Add a line
            </Button>
            <p className="text-sm">
              Challan value <span className="ml-2 font-semibold tabular">{total.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Delivery challan</CardTitle>
          <CardDescription>Numbered JW/yy-yy/0001 in each financial year. Print it in triplicate: two copies go with the goods.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label="Job worker" htmlFor="s-party" required hint="A supplier or customer ledger. Its GSTIN and state go on the challan and in ITC-04.">
            <NativeSelect id="s-party" name="party" required value={party} onChange={(e) => setParty(e.target.value)}>
              <option value="">Choose…</option>
              {suppliers.length > 0 && (
                <optgroup label="Suppliers">
                  {suppliers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.gstin ? ` · ${p.gstin}` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
              {others.length > 0 && (
                <optgroup label="Customers">
                  {others.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.gstin ? ` · ${p.gstin}` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
            </NativeSelect>
          </FormField>
          {registrations.length > 1 && (
            <FormField label="Your GST registration" htmlFor="s-reg" required>
              <NativeSelect id="s-reg" name="registration" required defaultValue="">
                <option value="">Choose…</option>
                {registrations.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
          <FormField label="Date sent" htmlFor="s-date" required>
            <Input id="s-date" name="date" type="date" required defaultValue={today} />
          </FormField>
          <FormField label="Work to be done" htmlFor="s-job" hint="e.g. Machining, Painting, Stitching.">
            <Input id="s-job" name="natureOfJob" maxLength={70} />
          </FormField>
          <FormField label="Narration" htmlFor="s-narration">
            <Textarea id="s-narration" name="narration" rows={2} maxLength={400} />
          </FormField>
          <ActionMessage />
          <SubmitButton className="w-full">Save challan</SubmitButton>
        </CardContent>
      </Card>
    </ActionForm>
  );
}
