"use client";

import * as React from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";
import { fillPlaceholders, FREQUENCIES, FREQUENCY_LABEL, nextRecurringDate, PLACEHOLDERS, type Frequency } from "@/lib/accounting/recurring-dates";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { changeRecurringAction, createRecurringAction } from "./actions";

export type RecurringItem = { name: string; qty: string; price: string; discount: string; unit: string; gstRate: string };
export type RecurringValues = { name: string; dueDays: number; occurrences: number | null; endDate: string | null; autoCreate: boolean; emailEach: boolean; overLimit: boolean; items: RecurringItem[] };
type Props = {
  workspaceId: string; currency: string; values: RecurringValues; party: { name: string; email: string | null; limited: boolean }; taxed: boolean;
  /** A new schedule from an invoice, or changes to one. */
  mode: { from: string; firstDate: string; today: string } | { id: string; first: string; frequency: Frequency; index: number };
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Sets up or changes a recurring invoice: how often, until when, and what is on it. */
export function RecurringForm({ workspaceId, currency, values, party, taxed, mode }: Props) {
  const fresh = "from" in mode;
  const [name, setName] = React.useState(values.name);
  const [frequency, setFrequency] = React.useState<Frequency>(fresh ? "MONTHLY" : mode.frequency);
  const [firstDate, setFirstDate] = React.useState(fresh ? mode.firstDate : mode.first);
  const [ends, setEnds] = React.useState<"never" | "count" | "date">(values.occurrences !== null ? "count" : values.endDate ? "date" : "never");
  const [occurrences, setOccurrences] = React.useState(values.occurrences ? String(values.occurrences) : "12");
  const [endDate, setEndDate] = React.useState(values.endDate ?? "");
  const [dueDays, setDueDays] = React.useState(String(values.dueDays));
  const [autoCreate, setAutoCreate] = React.useState(values.autoCreate);
  const [emailEach, setEmailEach] = React.useState(values.emailEach);
  const [overLimit, setOverLimit] = React.useState(values.overLimit);
  const [items, setItems] = React.useState(values.items);
  const [busy, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const setItem = (n: number, patch: Partial<RecurringItem>) => setItems((l) => l.map((x, i) => (i === n ? { ...x, ...patch } : x)));

  const index = fresh ? 0 : mode.index;
  const schedule = { first: firstDate, frequency, occurrences: ends === "count" && /^\d+$/.test(occurrences) ? Number(occurrences) : null, end: ends === "date" && DATE.test(endDate) ? endDate : null };
  const dates: string[] = [];
  if (DATE.test(firstDate)) for (let i = index; dates.length < 4; i++) {
    const d = nextRecurringDate({ ...schedule, index: i });
    if (!d) break;
    dates.push(d);
  }
  const amount = items.reduce((s, i) => (/^\d+(\.\d+)?$/.test(i.qty) && /^\d+(\.\d+)?$/.test(i.price) ? s.plus(dec(i.qty).times(i.price).times(dec(100).minus(/^\d+(\.\d+)?$/.test(i.discount) ? i.discount : 0)).div(100)) : s), dec(0));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const input = {
      name, dueDays: /^\d+$/.test(dueDays) ? Number(dueDays) : -1, occurrences: ends === "count" ? (/^\d+$/.test(occurrences) ? Number(occurrences) : 0) : null, endDate: ends === "date" ? endDate : null,
      autoCreate, emailEach, overLimit, items: items.map((i) => ({ name: i.name, qty: i.qty.trim(), price: i.price.trim(), discount: i.discount.trim() })),
    };
    start(async () => {
      const r: ActionResult = fresh ? await createRecurringAction(workspaceId, mode.from, { ...input, frequency, firstDate }) : await changeRecurringAction(workspaceId, mode.id, input);
      if (r && !r.ok) setError(r.message);
      else if (r) toast.success(r.message);
    });
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>When</CardTitle>
          {!fresh && <CardDescription>{FREQUENCY_LABEL[mode.frequency]} from {formatDate(mode.first)}. To change how often or the day, end this one and repeat an invoice again.</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Name" htmlFor="r-name" required hint="Only you see this.">
              <Input id="r-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
            </FormField>
            <FormField label="Days allowed to pay" htmlFor="r-days" required>
              <Input id="r-days" inputMode="numeric" className="tabular" value={dueDays} onChange={(e) => setDueDays(e.target.value)} required />
            </FormField>
            {fresh && (
              <>
                <FormField label="How often" htmlFor="r-frequency" required>
                  <NativeSelect id="r-frequency" value={frequency} onChange={(e) => setFrequency(e.target.value as Frequency)}>
                    {FREQUENCIES.map((f) => (
                      <option key={f} value={f}>
                        {FREQUENCY_LABEL[f]}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <FormField label="Date of the next invoice" htmlFor="r-first" required>
                  <Input id="r-first" type="date" value={firstDate} onChange={(e) => setFirstDate(e.target.value)} required />
                </FormField>
              </>
            )}
            <FormField label="Ends" htmlFor="r-ends">
              <NativeSelect id="r-ends" value={ends} onChange={(e) => setEnds(e.target.value as typeof ends)}>
                <option value="never">When I stop it</option>
                <option value="count">After a number of invoices</option>
                <option value="date">On a date</option>
              </NativeSelect>
            </FormField>
            {ends === "count" && (
              <FormField label="Number of invoices" htmlFor="r-count" required hint={fresh ? undefined : `${mode.index} done so far, counting any you skipped`}>
                <Input id="r-count" inputMode="numeric" className="tabular" value={occurrences} onChange={(e) => setOccurrences(e.target.value)} required />
              </FormField>
            )}
            {ends === "date" && (
              <FormField label="Last day" htmlFor="r-end" required>
                <Input id="r-end" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required />
              </FormField>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            {dates.length ? <>Next: {dates.slice(0, 3).map((d) => formatDate(d)).join(", ")}{dates.length > 3 ? " and so on" : ", then it ends"}.</> : "No invoices are left on this schedule."}
            {fresh && dates.length > 0 && dates[0] <= mode.today && " Dates already past are due straight away."}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What is on it</CardTitle>
          <CardDescription>
            {PLACEHOLDERS.map((p, i) => (
              <span key={p.word}>
                {i === 0 ? "In a description, " : i === PLACEHOLDERS.length - 1 ? ", and " : ", "}
                <code className="rounded bg-muted px-1 text-foreground">{p.word}</code> becomes {p.meaning}
              </span>
            ))}
            .
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {items.map((i, n) => (
            <div key={n} className="space-y-3 rounded-lg border p-3">
              <FormField label={items.length > 1 ? `Item ${n + 1}` : "Description"} htmlFor={`r-item-${n}`} required hint={/\{/.test(i.name) && dates[0] ? `On the next invoice: ${fillPlaceholders(i.name, dates[0])}` : undefined}>
                <Input id={`r-item-${n}`} value={i.name} onChange={(e) => setItem(n, { name: e.target.value })} maxLength={120} required />
              </FormField>
              <div className="grid grid-cols-3 gap-3">
                <FormField label={`Quantity${i.unit ? ` (${i.unit})` : ""}`} htmlFor={`r-qty-${n}`} required>
                  <Input id={`r-qty-${n}`} inputMode="decimal" className="tabular" value={i.qty} onChange={(e) => setItem(n, { qty: e.target.value })} required />
                </FormField>
                <FormField label="Rate" htmlFor={`r-price-${n}`} required>
                  <Input id={`r-price-${n}`} inputMode="decimal" className="tabular" value={i.price} onChange={(e) => setItem(n, { price: e.target.value })} required />
                </FormField>
                <FormField label="Discount %" htmlFor={`r-discount-${n}`}>
                  <Input id={`r-discount-${n}`} inputMode="decimal" className="tabular" value={i.discount} onChange={(e) => setItem(n, { discount: e.target.value })} />
                </FormField>
              </div>
            </div>
          ))}
          <p className="text-right text-sm">
            <span className="text-muted-foreground">Each invoice: </span>
            <span className="font-semibold tabular">{formatMoney(amount, currency, { decimals: true })}</span>
            {taxed && <span className="text-muted-foreground"> plus GST</span>}
          </p>
          <p className="text-sm text-muted-foreground">The customer, GST, ledgers and delivery address are as on the invoice it repeats.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>How it is made</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Tick checked={autoCreate} onChange={setAutoCreate} label="Make it by itself on the day">
            {autoCreate ? "The daily run makes it in the morning, under your name." : "Otherwise it shows as due under Recurring invoices, and you press a button to make it."}
          </Tick>
          <Tick checked={emailEach} onChange={setEmailEach} label="Email each invoice to the customer">
            {party.email ? `It goes to ${party.email}.` : `${party.name} has no email address on their ledger. Add one first, or it isn't sent.`}
          </Tick>
          {(party.limited || overLimit) && (
            <Tick checked={overLimit} onChange={setOverLimit} label="Go over the credit limit">
              Make it even when it takes {party.name} past their credit limit.
            </Tick>
          )}
        </CardContent>
      </Card>

      {error && <Alert variant="danger">{error}</Alert>}
      <Button type="submit" loading={busy}>
        {fresh ? "Save recurring invoice" : "Save changes"}
      </Button>
    </form>
  );
}

function Tick({ checked, onChange, label, children }: { checked: boolean; onChange: (v: boolean) => void; label: string; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}
