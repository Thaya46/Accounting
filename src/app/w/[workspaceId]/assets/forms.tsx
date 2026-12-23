"use client";

import * as React from "react";
import { Undo2 } from "lucide-react";
import { fyOf, yearCharge, type AssetTerms } from "@/lib/accounting/asset-rules";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { basisAction, disposeAssetAction, removeAssetAction, undoDisposalAction } from "./actions";

export function BasisForm({ workspaceId, basis, disabled }: { workspaceId: string; basis: "LEDGER" | "ASSET"; disabled: boolean }) {
  const [value, setValue] = React.useState(basis);
  const options = [
    { key: "LEDGER" as const, title: "Ledger by ledger", text: "One rate on each fixed asset ledger's written-down value. Usual for proprietors and firms, who often use the income tax rates." },
    { key: "ASSET" as const, title: "Asset by asset", text: "Each asset in this register over its own useful life. What companies need under Schedule II to the Companies Act." },
  ];
  return (
    <ActionForm customMessage action={basisAction.bind(null, workspaceId)} className="space-y-4">
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">How year-end depreciation is worked out</legend>
        {options.map((o) => (
          <label key={o.key} className={`flex items-start gap-3 rounded-lg border p-3 text-sm ${value === o.key ? "border-primary bg-primary/5" : ""}`}>
            <input type="radio" name="basis" value={o.key} checked={value === o.key} onChange={() => setValue(o.key)} className="mt-0.5 size-4 accent-[var(--primary)]" />
            <span>
              <span className="font-medium">{o.title}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{o.text}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {!disabled && value !== basis && <SubmitButton size="sm">Use this from now on</SubmitButton>}
      <ActionMessage />
    </ActionForm>
  );
}

const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
type Ledger = { id: string; name: string; group: "money" | "income" };

export function DisposeForm({ workspaceId, assetId, terms, bookValue, bookedFrom, byAsset, ledgers, startMonth, today, currency }: {
  workspaceId: string; assetId: string; terms: AssetTerms; bookValue: string;
  /** First day after the depreciation already booked. */ bookedFrom: string | null;
  byAsset: boolean; ledgers: Ledger[]; startMonth: number; today: string; currency: string;
}) {
  const [kind, setKind] = React.useState("SOLD");
  const [date, setDate] = React.useState(today);
  const [proceeds, setProceeds] = React.useState("");
  const [account, setAccount] = React.useState("");
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const got = AMOUNT.test(proceeds) ? dec(proceeds) : dec(0);
  const early = Boolean(bookedFrom && date < bookedFrom);
  const work = byAsset && /^\d{4}-\d{2}-\d{2}$/.test(date) && !early ? yearCharge(terms, fyOf(date, startMonth), bookValue, startMonth, date) : null;
  const left = work ? dec(bookValue).minus(work.amount) : null;
  // Nothing to say about a sale until its price is in.
  const result = left && (kind !== "SOLD" || AMOUNT.test(proceeds)) ? got.minus(left) : null;
  return (
    <ActionForm customMessage action={disposeAssetAction.bind(null, workspaceId, assetId)} className="grid gap-4 sm:grid-cols-2">
      <FormField label="What happened" htmlFor="d-kind" required>
        <NativeSelect id="d-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="SOLD">Sold or traded in</option>
          <option value="SCRAPPED">Scrapped</option>
          <option value="LOST">Lost, stolen or destroyed</option>
        </NativeSelect>
      </FormField>
      <FormField label="On" htmlFor="d-date" required>
        <Input id="d-date" name="date" type="date" required max={today} value={date} onChange={(e) => setDate(e.target.value)} />
      </FormField>
      <FormField label={kind === "SOLD" ? "Sold for" : "Money received"} htmlFor="d-amt" required={kind === "SOLD"} hint={kind === "SOLD" ? "Without GST." : kind === "LOST" ? "From insurance, if any." : "For the scrap, if any."}>
        <Input id="d-amt" name="proceeds" inputMode="decimal" autoComplete="off" className="tabular" required={kind === "SOLD"} value={proceeds} onChange={(e) => setProceeds(e.target.value.replace(/,/g, "").trim())} />
      </FormField>
      <FormField label="Where the money is" htmlFor="d-acc" required={got.gt(0)} hint="If you made a sales invoice for it (needed when GST applies), choose the income ledger on that invoice. The amount moves out of income.">
        <NativeSelect id="d-acc" name="accountId" required={got.gt(0)} disabled={!got.gt(0)} value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">Choose…</option>
          <optgroup label="Bank and cash">
            {ledgers.filter((l) => l.group === "money").map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="Booked with a sales invoice to">
            {ledgers.filter((l) => l.group === "income").map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </optgroup>
        </NativeSelect>
      </FormField>
      <FormField label="Note" htmlFor="d-note" className="sm:col-span-2">
        <Input id="d-note" name="note" maxLength={200} placeholder="Buyer, reason or approval" />
      </FormField>
      {byAsset ? (
        <dl className="grid gap-1 rounded-lg border border-border/70 bg-muted/30 p-3 text-sm sm:col-span-2" aria-live="polite">
          {early ? (
            <p>Depreciation is already booked past this day. Reverse that year&apos;s entry first, or use a later date.</p>
          ) : work && left ? (
            <>
              <Line label={`Depreciation up to that day (${work.days} ${work.days === 1 ? "day" : "days"})`} value={money(work.amount)} />
              <Line label="Book value then" value={money(left.toFixed(2))} />
              {result && <Line label={result.lt(0) ? "Loss" : "Profit"} value={money(result.abs().toFixed(2))} strong />}
            </>
          ) : (
            <p>Choose a date.</p>
          )}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground sm:col-span-2">Depreciation is worked out ledger by ledger here, so what it was sold for comes off its ledger and the rest is depreciated with it. Nothing is booked for an asset that brought in no money.</p>
      )}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <SubmitButton disabled={early}>{kind === "SOLD" ? "Record the sale" : "Take it out of the register"}</SubmitButton>
      </div>
      <ActionMessage />
    </ActionForm>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={strong ? "font-semibold tabular" : "tabular"}>{value}</dd>
    </div>
  );
}

export function RemoveForm({ workspaceId, assetId }: { workspaceId: string; assetId: string }) {
  const [sure, setSure] = React.useState(false);
  return (
    <ActionForm customMessage action={removeAssetAction.bind(null, workspaceId, assetId)} className="space-y-3">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
        <span>It was entered by mistake. Its purchase in the books stays.</span>
      </label>
      <SubmitButton variant="outline" size="sm" disabled={!sure}>
        Remove from the register
      </SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}

export function UndoDisposalForm({ workspaceId, assetId }: { workspaceId: string; assetId: string }) {
  return (
    <ActionForm customMessage action={undoDisposalAction.bind(null, workspaceId, assetId)} className="space-y-3">
      <SubmitButton variant="outline" size="sm">
        <Undo2 /> Bring it back
      </SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}
