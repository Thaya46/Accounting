"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { SegmentedControl } from "@/components/transactions/form-parts";
import { receiveAction } from "../actions";

type Out = { itemId: string; name: string; unit: string; left: string };
type Mode = "RETURN" | "PROCESSED";
const MODES = [
  { value: "RETURN" as const, label: "Back as sent" },
  { value: "PROCESSED" as const, label: "Processed goods" },
];

export function ReceiveForm({ workspaceId, challanId, today, requestId, out, godowns, items, natureOfJob }: {
  workspaceId: string; challanId: string; today: string; requestId: string; out: Out[];
  godowns: { id: string; name: string }[]; items: { id: string; name: string; unit: string }[]; natureOfJob: string;
}) {
  const [mode, setMode] = React.useState<Mode>("RETURN");
  const [made, setMade] = React.useState([{ key: 0, item: "", qty: "" }]);
  const next = React.useRef(1);
  const unitOf = (id: string) => items.find((i) => i.id === id)?.unit;
  return (
    <ActionForm customMessage action={receiveAction.bind(null, workspaceId, challanId)} className="space-y-4">
      <input type="hidden" name="requestId" value={requestId} />
      <SegmentedControl ariaLabel="What came back" value={mode} onChange={setMode} options={MODES} size="sm" />
      <p className="text-sm text-muted-foreground">
        {mode === "RETURN"
          ? "The goods came back as they were sent, e.g. unused or rejected. Enter what came back; leave the rest blank."
          : "The job worker processed the goods. Enter what you received, and which inputs from this challan were used up, with any waste."}
      </p>

      {mode === "RETURN" ? (
        <div className="space-y-2">
          {out.map((o) => (
            <div key={o.itemId} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-12">
              <input type="hidden" name="r_item" value={o.itemId} />
              <p className="col-span-2 text-sm font-medium sm:col-span-7 sm:pb-2">
                {o.name}
                <span className="block text-xs font-normal text-muted-foreground">
                  {o.left} {o.unit} still out
                </span>
              </p>
              <FormField label={`Back (${o.unit})`} htmlFor={`r-${o.itemId}`} className="col-span-2 sm:col-span-5">
                <Input id={`r-${o.itemId}`} name="r_qty" type="number" step=".001" min="0" max={o.left} inputMode="decimal" className="tabular" defaultValue={o.left} />
              </FormField>
            </div>
          ))}
        </div>
      ) : (
        <>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-semibold">Received</legend>
            {made.map((m, n) => (
              <div key={m.key} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-12">
                <FormField label="Item" htmlFor={`m-item-${m.key}`} required className="col-span-2 sm:col-span-6">
                  <NativeSelect id={`m-item-${m.key}`} name="m_item" required value={m.item} onChange={(e) => setMade((l) => l.map((x) => (x.key === m.key ? { ...x, item: e.target.value } : x)))}>
                    <option value="">Choose the item received…</option>
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <FormField label={`Quantity${unitOf(m.item) ? ` (${unitOf(m.item)})` : ""}`} htmlFor={`m-qty-${m.key}`} required className="sm:col-span-4">
                  <Input id={`m-qty-${m.key}`} name="m_qty" type="number" step=".001" min="0.001" inputMode="decimal" required className="tabular" value={m.qty} onChange={(e) => setMade((l) => l.map((x) => (x.key === m.key ? { ...x, qty: e.target.value } : x)))} />
                </FormField>
                <div className="flex justify-end sm:col-span-2">
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove received line ${n + 1}`} disabled={made.length === 1} onClick={() => setMade((l) => l.filter((x) => x.key !== m.key))}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setMade((l) => [...l, { key: next.current++, item: "", qty: "" }])}>
              <Plus /> Another item
            </Button>
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-semibold">Inputs used up</legend>
            {out.map((o) => (
              <div key={o.itemId} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-12">
                <input type="hidden" name="u_item" value={o.itemId} />
                <p className="col-span-2 text-sm font-medium sm:col-span-4 sm:pb-2">
                  {o.name}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {o.left} {o.unit} still out
                  </span>
                </p>
                <FormField label={`Used (${o.unit})`} htmlFor={`u-${o.itemId}`} className="sm:col-span-4" hint="Including waste.">
                  <Input id={`u-${o.itemId}`} name="u_qty" type="number" step=".001" min="0" max={o.left} inputMode="decimal" className="tabular" defaultValue={o.left} />
                </FormField>
                <FormField label={`Of which waste`} htmlFor={`w-${o.itemId}`} className="sm:col-span-4" hint="Lost or scrap.">
                  <Input id={`w-${o.itemId}`} name="u_waste" type="number" step=".001" min="0" inputMode="decimal" className="tabular" />
                </FormField>
              </div>
            ))}
          </fieldset>
          <FormField label="Job charges" htmlFor="rc-charges" hint="Added to the cost of what you received. Enter the job worker's bill separately under Invoices and bills.">
            <Input id="rc-charges" name="charges" type="number" step=".01" min="0" inputMode="decimal" className="tabular sm:max-w-48" />
          </FormField>
        </>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Date received" htmlFor="rc-date" required>
          <Input id="rc-date" name="date" type="date" required defaultValue={today} />
        </FormField>
        <FormField label="Into godown" htmlFor="rc-into" required>
          <NativeSelect id="rc-into" name="into" required defaultValue={godowns[0]?.id}>
            {godowns.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField label="Job worker's challan no." htmlFor="rc-wc" hint="If they sent goods back on their own challan.">
          <Input id="rc-wc" name="workerChallan" maxLength={16} pattern="[A-Za-z0-9/\-]*" title="Letters, digits, / and - only" />
        </FormField>
        <FormField label="Their challan date" htmlFor="rc-wcd">
          <Input id="rc-wcd" name="workerChallanDate" type="date" />
        </FormField>
        <FormField label="Nature of job work done" htmlFor="rc-nature" required className="sm:col-span-2" hint="Reported in ITC-04.">
          <Input id="rc-nature" name="natureOfJob" required maxLength={70} defaultValue={natureOfJob} placeholder="e.g. Machining" />
        </FormField>
        <FormField label="Narration" htmlFor="rc-narration" className="sm:col-span-2">
          <Textarea id="rc-narration" name="narration" rows={2} maxLength={400} />
        </FormField>
      </div>
      <ActionMessage />
      <SubmitButton>Record goods received</SubmitButton>
    </ActionForm>
  );
}
