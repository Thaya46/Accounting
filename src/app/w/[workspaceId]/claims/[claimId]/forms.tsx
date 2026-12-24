"use client";

import * as React from "react";
import { ThumbsUp } from "lucide-react";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { approveClaimAction, payClaimsAction } from "../actions";

type Line = { id: string; date: string; description: string; category: string | null; amount: string; accountId: string | null };
const cents = (v: string) => (/^\d+(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v) * 100) : 0);

export function ReviewForm({ workspaceId, claimId, lines, ledgers, date, today, closed, currency }: {
  workspaceId: string; claimId: string; lines: Line[]; ledgers: { id: string; name: string; type: string }[]; date: string; today: string; closed: string | null; currency: string;
}) {
  const [amounts, setAmounts] = React.useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, l.amount])));
  const [note, setNote] = React.useState("");
  const total = lines.reduce((s, l) => s + cents(amounts[l.id]), 0);
  const asked = lines.reduce((s, l) => s + cents(l.amount), 0);
  const money = (c: number) => formatMoney((c / 100).toFixed(2), currency, { decimals: true });
  return (
    <ActionForm customMessage action={approveClaimAction.bind(null, workspaceId, claimId, lines.map((l) => l.id))} className="space-y-5">
      <ul className="space-y-3">
        {lines.map((l) => (
          <li key={l.id} className="grid gap-3 rounded-xl border p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,16rem)_9rem] md:items-start">
            <div className="min-w-0 text-sm">
              <p className="font-medium">{l.description}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {formatDate(l.date)}, {l.category ?? "no kind chosen"}, {money(cents(l.amount))}
              </p>
            </div>
            <FormField label="Book to" htmlFor={`cl-acc-${l.id}`}>
              <NativeSelect id={`cl-acc-${l.id}`} name={`account-${l.id}`} defaultValue={ledgers.some((a) => a.id === l.accountId) ? l.accountId! : ""}>
                <option value="">Choose a ledger</option>
                {ledgers.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.type === "ASSET" ? " (fixed asset)" : ""}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Approve" htmlFor={`cl-amt-${l.id}`}>
              <Input id={`cl-amt-${l.id}`} name={`amount-${l.id}`} inputMode="decimal" className="text-right tabular" required value={amounts[l.id]} onChange={(e) => setAmounts({ ...amounts, [l.id]: e.target.value })} />
            </FormField>
          </li>
        ))}
      </ul>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Date in the books" htmlFor="cl-date" required hint={closed ? `The books are closed up to ${formatDate(closed)}.` : "Usually the day of the last expense."}>
          <Input id="cl-date" name="date" type="date" required max={today} defaultValue={date} />
        </FormField>
        <FormField label="Note to the employee" htmlFor="cl-note" required={total < asked} hint={total < asked ? "You are approving less than was claimed, so say why." : "Optional."}>
          <Textarea id="cl-note" name="note" rows={2} maxLength={500} required={total < asked} minLength={total < asked ? 3 : undefined} value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <SubmitButton variant="success" disabled={total <= 0}>
          <ThumbsUp /> Approve {money(total)}
        </SubmitButton>
        {total !== asked && <span className="text-sm text-muted-foreground">of {money(asked)} claimed</span>}
      </div>
      <ActionMessage />
    </ActionForm>
  );
}

export function PayForm({ workspaceId, claims, current, accounts, today, earliest, currency }: {
  workspaceId: string; claims: { id: string; number: string; title: string; total: string }[]; current: string; accounts: { id: string; name: string }[]; today: string; earliest: string; currency: string;
}) {
  const [chosen, setChosen] = React.useState<ReadonlySet<string>>(new Set([current]));
  const total = claims.filter((c) => chosen.has(c.id)).reduce((s, c) => s + cents(c.total), 0);
  const money = (c: number) => formatMoney((c / 100).toFixed(2), currency, { decimals: true });
  return (
    <ActionForm customMessage action={payClaimsAction.bind(null, workspaceId)} className="space-y-4">
      {claims.length === 1 ? (
        <input type="hidden" name="claim" value={current} />
      ) : (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">Claims to pay together</legend>
          {claims.map((c) => (
            <label key={c.id} className="flex items-center gap-3 text-sm">
              <input
                type="checkbox" name="claim" value={c.id} checked={chosen.has(c.id)} className="h-4 w-4 accent-[var(--primary)]"
                onChange={(e) => setChosen((s) => { const next = new Set(s); if (e.target.checked) next.add(c.id); else next.delete(c.id); return next; })}
              />
              <span className="min-w-0 flex-1">
                {c.title} <span className="text-muted-foreground">({c.number})</span>
              </span>
              <span className="tabular">{money(cents(c.total))}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField label="Paid from" htmlFor="cp-account" required>
          <NativeSelect id="cp-account" name="accountId" required defaultValue={accounts.length === 1 ? accounts[0].id : ""}>
            <option value="">Choose an account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField label="Paid on" htmlFor="cp-date" required>
          <Input id="cp-date" name="date" type="date" required min={earliest} max={today} defaultValue={today} />
        </FormField>
        <FormField label="Reference" htmlFor="cp-ref" hint="Optional, e.g. the UTR.">
          <Input id="cp-ref" name="reference" maxLength={120} />
        </FormField>
      </div>
      <SubmitButton disabled={!total}>Record {money(total)} as paid</SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}
