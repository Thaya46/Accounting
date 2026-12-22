"use client";

import * as React from "react";
import { ArrowRightLeft, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { SegmentedControl } from "@/components/transactions/form-parts";
import { recordStockJournal } from "../../actions";
import { qtyText } from "../../format";
import { BatchFields, knownBatch, type BatchOption } from "@/components/inventory/batch-fields";
import { SerialFields, type SerialOption } from "@/components/inventory/serial-fields";

type Kind = "TRANSFER" | "ADJUSTMENT";
export type JournalItem = { id: string; name: string; unit: string; batchWise?: boolean; expiryDates?: boolean; serialNumbers?: boolean; onHand: Record<string, string> };
type Line = { key: number; item: string; qty: string; from: string; to: string; direction: "in" | "out"; rate: string; batch: string; expiry: string; serials: string };

const KINDS = [
  { value: "TRANSFER" as const, label: "Move between godowns", icon: ArrowRightLeft },
  { value: "ADJUSTMENT" as const, label: "Stock found or written off", icon: SlidersHorizontal },
];

export function JournalForm({ workspaceId, items, godowns, today, requestId, batches = [], serials = [] }: { workspaceId: string; items: JournalItem[]; godowns: { id: string; name: string }[]; today: string; requestId: string; batches?: BatchOption[]; serials?: SerialOption[] }) {
  const [kind, setKind] = React.useState<Kind>(godowns.length > 1 ? "TRANSFER" : "ADJUSTMENT");
  const first = godowns[0]?.id ?? "";
  const second = godowns[1]?.id ?? "";
  const blank = (key: number): Line => ({ key, item: "", qty: "", from: first, to: second, direction: "out", rate: "", batch: "", expiry: "", serials: "" });
  const [date, setDate] = React.useState(today);
  const [lines, setLines] = React.useState<Line[]>([blank(0)]);
  const next = React.useRef(1);
  const set = (key: number, patch: Partial<Line>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const itemOf = (id: string) => items.find((i) => i.id === id);
  const transfer = kind === "TRANSFER";

  return (
    <ActionForm customMessage action={recordStockJournal.bind(null, workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="kind" value={kind} />
      <Card className="min-w-0 lg:col-span-2">
        <CardHeader className="gap-3">
          <SegmentedControl ariaLabel="Kind of stock journal" value={kind} onChange={setKind} options={godowns.length > 1 ? KINDS : KINDS.slice(1)} size="sm" />
          <CardDescription>
            {transfer
              ? "Stock leaves one godown and enters another. Its value doesn't change."
              : "Record stock you found in a count, or stock lost, damaged or used up. Closing stock, and so profit, changes with it; no ledger entry is made."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {lines.map((l, n) => {
            const item = itemOf(l.item);
            const here = item ? item.onHand[l.from] ?? "0" : null;
            return (
              <div key={l.key} className="grid grid-cols-2 items-start gap-3 rounded-xl border border-border/70 bg-muted/30 p-3 sm:grid-cols-12">
                <FormField label="Item" htmlFor={`j-item-${l.key}`} required className="col-span-2 sm:col-span-8">
                  <NativeSelect id={`j-item-${l.key}`} name="item" required value={l.item} onChange={(e) => set(l.key, { item: e.target.value })}>
                    <option value="">Choose an item…</option>
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <FormField label={item ? `Quantity (${item.unit})` : "Quantity"} htmlFor={`j-qty-${l.key}`} required className="col-span-2 sm:col-span-4">
                  <Input id={`j-qty-${l.key}`} name="qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} />
                </FormField>
                {transfer ? (
                  <>
                    <FormField label="From" htmlFor={`j-from-${l.key}`} required className="sm:col-span-5" hint={item && here !== null ? `${qtyText(here, item.unit)} here today` : undefined}>
                      <GodownSelect id={`j-from-${l.key}`} name="from" godowns={godowns} value={l.from} onChange={(v) => set(l.key, { from: v })} />
                    </FormField>
                    <FormField label="To" htmlFor={`j-to-${l.key}`} required className="sm:col-span-5">
                      <GodownSelect id={`j-to-${l.key}`} name="to" godowns={godowns} value={l.to} onChange={(v) => set(l.key, { to: v })} />
                    </FormField>
                    <input type="hidden" name="direction" value="" />
                    <input type="hidden" name="rate" value="" />
                  </>
                ) : (
                  <>
                    <FormField label="Godown" htmlFor={`j-from-${l.key}`} required className={l.direction === "in" ? "col-span-2 sm:col-span-3" : "col-span-2 sm:col-span-5"} hint={item && here !== null ? `${qtyText(here, item.unit)} here today` : undefined}>
                      <GodownSelect id={`j-from-${l.key}`} name="from" godowns={godowns} value={l.from} onChange={(v) => set(l.key, { from: v })} />
                    </FormField>
                    <input type="hidden" name="to" value="" />
                    <FormField label="What happened" htmlFor={`j-dir-${l.key}`} required className={l.direction === "in" ? "col-span-2 sm:col-span-4" : "col-span-2 sm:col-span-5"}>
                      <NativeSelect id={`j-dir-${l.key}`} name="direction" value={l.direction} onChange={(e) => set(l.key, { direction: e.target.value as "in" | "out" })}>
                        <option value="out">Lost or damaged: take out</option>
                        <option value="in">Found in a count: add it</option>
                      </NativeSelect>
                    </FormField>
                    {l.direction === "in" ? (
                      <FormField label="Cost per unit" htmlFor={`j-rate-${l.key}`} className="col-span-2 sm:col-span-3" hint="Blank: the item's current cost.">
                        <Input id={`j-rate-${l.key}`} name="rate" type="number" step=".01" min="0" inputMode="decimal" className="tabular" value={l.rate} onChange={(e) => set(l.key, { rate: e.target.value })} />
                      </FormField>
                    ) : (
                      <input type="hidden" name="rate" value="" />
                    )}
                  </>
                )}
                {item?.batchWise ? (
                  <>
                    <BatchFields
                      id={`j-batch-${l.key}`} itemId={item.id} unit={item.unit} expiryDates={item.expiryDates} godownId={l.from}
                      inward={!transfer && l.direction === "in"} date={date} batches={batches} batch={l.batch} expiry={l.expiry} onChange={(patch) => set(l.key, patch)}
                    />
                    <input type="hidden" name="batch" value={l.batch} />
                    <input type="hidden" name="expiry" value={!transfer && l.direction === "in" && !knownBatch(batches, item.id, l.batch) ? l.expiry : ""} />
                  </>
                ) : (
                  <>
                    <input type="hidden" name="batch" value="" />
                    <input type="hidden" name="expiry" value="" />
                  </>
                )}
                <input type="hidden" name="serials" value={item?.serialNumbers ? l.serials : ""} />
                {item?.serialNumbers && (
                  <SerialFields
                    id={`j-serials-${l.key}`} itemId={item.id} godownId={transfer ? l.from : l.from || l.to} unit={item.unit} qty={l.qty}
                    inward={!transfer && l.direction === "in"} serials={serials} value={l.serials} onChange={(serials) => set(l.key, { serials })}
                  />
                )}
                <div className="col-span-2 flex justify-end sm:col-span-2 sm:pt-[26px]">
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${n + 1}`} disabled={lines.length === 1} onClick={() => setLines((list) => list.filter((x) => x.key !== l.key))}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
            );
          })}
          <Button type="button" variant="outline" size="sm" disabled={lines.length >= 100} onClick={() => setLines((list) => [...list, blank(next.current++)])}>
            <Plus /> Add a line
          </Button>
        </CardContent>
      </Card>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Stock journal</CardTitle>
          <CardDescription>Numbered SJ/yy-yy/0001 in each financial year.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormField label="Date" htmlFor="j-date" required>
            <Input id="j-date" name="date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </FormField>
          <FormField label="Narration" htmlFor="j-narration" hint={transfer ? undefined : "Say why, e.g. the count on 31 March, or water damage."}>
            <Textarea id="j-narration" name="narration" rows={3} maxLength={400} />
          </FormField>
          <ActionMessage />
          <SubmitButton className="w-full">Save stock journal</SubmitButton>
        </CardContent>
      </Card>
    </ActionForm>
  );
}

function GodownSelect({ id, name, godowns, value, onChange }: { id: string; name: string; godowns: { id: string; name: string }[]; value: string; onChange: (v: string) => void }) {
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
