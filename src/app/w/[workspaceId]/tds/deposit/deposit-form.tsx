"use client";

import * as React from "react";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney, type Decimal } from "@/lib/money";
import { lateInterest, quarterOf, type TdsKind } from "@/lib/accounting/tds-rules";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { depositAction } from "../actions";

type Entry = { id: string; date: string; sectionId: string; partyName: string; pan: string | null; reference: string | null; amount: string; dueDate: string; overdue: boolean };

export function DepositForm({
  workspaceId, kind, today, requestId, currency, initialSection, sections, entries, accounts,
}: {
  workspaceId: string; kind: TdsKind; today: string; requestId: string; currency: string; initialSection: string;
  sections: { id: string; label: string; paymentCode: string | null }[]; entries: Entry[]; accounts: { id: string; name: string }[];
}) {
  const [section, setSection] = React.useState(initialSection);
  const [date, setDate] = React.useState(today);
  const [unticked, setUnticked] = React.useState<Set<string>>(new Set());
  const [interest, setInterest] = React.useState<string | null>(null);
  const [fee, setFee] = React.useState("");
  const list = entries.filter((e) => e.sectionId === section);
  const chosen = list.filter((e) => !unticked.has(e.id) && e.date <= date);
  const money = (v: Decimal) => formatMoney(v, currency, { decimals: true });
  const tax = chosen.reduce((s, e) => s.plus(e.amount), dec(0));
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const suggested = validDate ? chosen.reduce((s, e) => s.plus(lateInterest(kind, e.amount, e.date, date)), dec(0)) : dec(0);
  const interestValue = interest ?? (suggested.gt(0) ? suggested.toFixed(2) : "");
  const num = (v: string) => (/^\d{1,12}(\.\d{1,2})?$/.test(v) ? dec(v) : dec(0));
  const total = tax.plus(num(interestValue)).plus(num(fee));
  const latest = chosen.reduce((m, e) => (e.date > m ? e.date : m), "");
  const code = sections.find((s) => s.id === section)?.paymentCode;
  const toggle = (id: string) => setUnticked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <ActionForm customMessage action={depositAction.bind(null, workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="quarter" value={latest ? quarterOf(latest) : ""} />
      {chosen.map((e) => <input key={e.id} type="hidden" name="entry" value={e.id} />)}

      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle>Challan</CardTitle>
            <CardDescription>The BSR code and serial number are printed on the challan receipt from your bank or the e-pay tax site.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField label="Section" htmlFor="d-section" className="sm:col-span-2" hint={code ? `Payment code ${code}.` : undefined}>
              <NativeSelect id="d-section" name="section" value={section} onChange={(e) => { setSection(e.target.value); setUnticked(new Set()); setInterest(null); }}>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Date paid" htmlFor="d-date" required>
              <Input id="d-date" name="date" type="date" required value={date} max={today} onChange={(e) => { setDate(e.target.value); setInterest(null); }} />
            </FormField>
            <FormField label="Paid from" htmlFor="d-account" required>
              <NativeSelect id="d-account" name="account" required defaultValue={accounts.length === 1 ? accounts[0].id : ""}>
                <option value="">Choose a bank account…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="BSR code" htmlFor="d-bsr" required hint="7 digits.">
              <Input id="d-bsr" name="bsr" required inputMode="numeric" pattern="\d{7}" maxLength={7} className="font-mono" autoComplete="off" />
            </FormField>
            <FormField label="Challan serial number" htmlFor="d-serial" required hint="5 digits.">
              <Input id="d-serial" name="serial" required inputMode="numeric" pattern="\d{5}" maxLength={5} className="font-mono" autoComplete="off" />
            </FormField>
            <FormField label="Interest" htmlFor="d-interest" hint={suggested.gt(0) ? `${money(suggested)} worked out for late deposit at ${kind === "TDS" ? "1.5" : "1"}% a month.` : "Nothing is late on this date."}>
              <Input id="d-interest" name="interest" type="number" step=".01" min="0" inputMode="decimal" className="tabular" placeholder="0.00" value={interestValue} onChange={(e) => setInterest(e.target.value)} />
            </FormField>
            <FormField label="Late fee" htmlFor="d-fee" hint="Only if the challan includes a fee for a late return.">
              <Input id="d-fee" name="fee" type="number" step=".01" min="0" inputMode="decimal" className="tabular" placeholder="0.00" value={fee} onChange={(e) => setFee(e.target.value)} />
            </FormField>
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>What it covers</CardTitle>
            <CardDescription>Untick anything this challan doesn&apos;t pay. Entries dated after the challan can&apos;t be included.</CardDescription>
          </CardHeader>
          <ul className="divide-y border-t">
            {list.map((e) => {
              const after = e.date > date;
              const ticked = !unticked.has(e.id) && !after;
              return (
                <li key={e.id}>
                  <label className="flex cursor-pointer items-start gap-3 px-6 py-3 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60">
                    <input type="checkbox" className="mt-1 size-4 accent-[var(--primary)]" checked={ticked} disabled={after} onChange={() => toggle(e.id)} aria-label={`${e.partyName} ${e.reference ?? ""}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{e.partyName}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatDate(e.date)}
                        {e.reference ? ` · ${e.reference}` : ""}
                        {e.pan ? ` · ${e.pan}` : " · no PAN"}
                      </span>
                    </span>
                    <span className="text-right">
                      <span className="block tabular">{money(dec(e.amount))}</span>
                      <span className={e.overdue ? "block text-xs font-medium text-warning" : "block text-xs text-muted-foreground"}>
                        {e.overdue ? "Overdue since " : "Due "}
                        {formatDate(e.dueDate)}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Total</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="space-y-2 text-sm">
            <Row label={`${kind} (${chosen.length} ${chosen.length === 1 ? "entry" : "entries"})`} value={money(tax)} />
            {num(interestValue).gt(0) && <Row label="Interest" value={money(num(interestValue))} />}
            {num(fee).gt(0) && <Row label="Late fee" value={money(num(fee))} />}
            <div className="flex items-baseline justify-between gap-3 border-t pt-3">
              <dt className="font-medium">Paid</dt>
              <dd className="text-xl font-semibold tracking-tight tabular">{money(total)}</dd>
            </div>
          </dl>
          <ActionMessage />
          <SubmitButton className="w-full" disabled={!chosen.length}>
            Record deposit
          </SubmitButton>
          <p className="text-xs text-muted-foreground">Clears {kind} Payable, books any interest or fee as an expense, and marks these entries deposited.</p>
        </CardContent>
      </Card>
    </ActionForm>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}
