"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Landmark } from "lucide-react";
import type { PayablesView } from "@/lib/accounting/supplier-payments";
import type { FormOptions } from "@/lib/transactions/types";
import { addDays, formatDate } from "@/lib/dates";
import { daysBetween } from "@/lib/accounting/gst-setoff";
import { dec, formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { approvalNote, approvalRequired } from "@/components/transactions/form-utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { makePaymentsAction } from "../actions";
import { BankDialog, type BankSupplier } from "../bank-dialog";

const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;
const WHEN = { "0": "Due today or overdue", "7": "Due in the next 7 days", "15": "Due in the next 15 days", "30": "Due in the next 30 days", all: "All open bills" } as const;
const plain = (v: string) => v.replace(/[,\s]/g, "");

/** Bills to pay, supplier by supplier, and the bank account and date for all of them. */
export function PayForm({ workspaceId, view, currency, max, canPost, canManage, rules }: { workspaceId: string; view: PayablesView; currency: string; max: number; canPost: boolean; canManage: boolean; rules: FormOptions["settings"] }) {
  const router = useRouter();
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const anyDue = view.suppliers.some((s) => s.bills.some((b) => b.due <= view.today));
  const [when, setWhen] = React.useState<keyof typeof WHEN>(anyDue ? "0" : "all");
  /** Amounts to pay, by supplier and bill. */
  const [picked, setPicked] = React.useState<Record<string, string>>({});
  const [accountId, setAccountId] = React.useState(view.banks[0]!.id);
  const [payDate, setPayDate] = React.useState(view.today);
  const [remarks, setRemarks] = React.useState("");
  const [requestId] = React.useState(() => crypto.randomUUID());
  const [editing, setEditing] = React.useState<BankSupplier | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, begin] = React.useTransition();

  const until = when === "all" ? null : addDays(view.today, Number(when));
  const key = (s: string, ref: string) => `${s}|${ref}`;
  // A bill that is ticked stays in sight whatever is chosen above.
  const suppliers = view.suppliers.map((s) => ({ ...s, bills: s.bills.filter((b) => !until || b.due <= until || key(s.id, b.ref) in picked) })).filter((s) => s.bills.length);
  const payable = suppliers.filter((s) => !s.problem);
  const rows = view.suppliers.flatMap((s) => s.bills.filter((b) => key(s.id, b.ref) in picked).map((b) => ({ partyId: s.id, name: s.name, ref: b.ref, pending: b.pending, amount: plain(picked[key(s.id, b.ref)]!) })));
  const wrong = rows.filter((r) => !AMOUNT.test(r.amount) || !dec(r.amount).gt(0) || dec(r.amount).gt(r.pending));
  const total = rows.reduce((t, r) => t.plus(AMOUNT.test(r.amount) ? r.amount : 0), dec(0)).toFixed(2);
  const count = new Set(rows.map((r) => r.partyId)).size;
  const approval = approvalRequired(rules, total);
  const shownKeys = payable.flatMap((s) => s.bills.map((b) => [key(s.id, b.ref), b.pending] as const));
  const all = shownKeys.length > 0 && shownKeys.every(([k]) => k in picked);
  const set = (entries: (readonly [string, string])[], on: boolean) =>
    setPicked((p) => {
      const next = { ...p };
      for (const [k, amount] of entries) {
        if (on) next[k] ??= amount;
        else delete next[k];
      }
      return next;
    });

  const submit = () =>
    begin(async () => {
      setError(null);
      const r = await makePaymentsAction(workspaceId, { accountId, payDate, remarks, requestId, bills: rows.map(({ partyId, ref, amount }) => ({ partyId, ref, amount })) }).catch(() => null);
      if (r?.ok) {
        toast.success(r.message);
        router.push(`/w/${workspaceId}/supplier-payments/${r.id}`);
      } else setError(r?.message ?? "Nothing was saved. Please try again.");
    });

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <FormField label="Show" htmlFor="sp-when" className="w-60">
            <NativeSelect id="sp-when" value={when} onChange={(e) => setWhen(e.target.value as keyof typeof WHEN)}>
              {Object.entries(WHEN).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          {shownKeys.length > 0 && (
            <Button type="button" variant="outline" onClick={() => set(shownKeys, !all)}>
              {all ? "Untick all" : `Tick all ${shownKeys.length} shown`}
            </Button>
          )}
        </div>
        {!suppliers.length && <Alert variant="info">Nothing is due by {formatDate(until ?? view.today)}. Choose a longer time above.</Alert>}
        {suppliers.map((s) => {
          const mine = s.bills.map((b) => [key(s.id, b.ref), b.pending] as const);
          const on = mine.filter(([k]) => k in picked).length;
          return (
            <Card key={s.id}>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
                <label className="flex min-w-0 items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0 accent-[var(--primary)]"
                    checked={on > 0 && on === mine.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < mine.length;
                    }}
                    disabled={Boolean(s.problem)}
                    onChange={(e) => set(mine, e.target.checked)}
                    aria-label={`All bills of ${s.name}`}
                  />
                  <span className="min-w-0">
                    <span className="font-semibold">{s.name}</span>
                    {s.bank && (
                      <span className="block text-xs text-muted-foreground">
                        Account ending {s.bank.last4}, {s.bank.ifsc}
                        {s.bank.name && `, ${s.bank.name}`}
                      </span>
                    )}
                    {s.problem && <span className="block text-xs font-medium text-warning">{s.problem}{!canManage && ". Someone who manages accounts can add them."}</span>}
                    {s.notes.map((n) => (
                      <span key={n.text} className={cn("block text-xs", n.strong ? "font-medium text-warning" : "text-muted-foreground")}>
                        {n.text}
                      </span>
                    ))}
                    {s.advance && <span className="block text-xs font-medium text-warning">{money(s.advance)} less is owed in the ledger than these bills add up to. An advance or a payment may not be set against them.</span>}
                  </span>
                </label>
                {canManage && (
                  <Button type="button" size="sm" variant={s.problem ? "outline" : "ghost"} onClick={() => setEditing(s)}>
                    <Landmark /> {s.bank ? "Change account" : "Add bank details"}
                  </Button>
                )}
              </div>
              <ul className="divide-y text-sm">
                {s.bills.map((b) => {
                  const k = key(s.id, b.ref);
                  const ticked = k in picked;
                  const late = daysBetween(b.due, view.today);
                  const amount = plain(picked[k] ?? "");
                  const bad = ticked && (!AMOUNT.test(amount) || !dec(amount).gt(0) || dec(amount).gt(b.pending));
                  return (
                    <li key={b.ref} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                      <label className="flex min-w-0 flex-1 items-start gap-3">
                        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]" checked={ticked} disabled={Boolean(s.problem)} onChange={(e) => set([[k, b.pending]], e.target.checked)} />
                        <span className="min-w-0">
                          <span className="break-words font-medium">{b.ref}</span>
                          <span className="block text-xs text-muted-foreground">
                            Dated {formatDate(b.date)}, due {formatDate(b.due)}{" "}
                            {late > 0 && <span className="font-medium text-expense">({late} {late === 1 ? "day" : "days"} late)</span>}
                          </span>
                          {b.msme && <span className="block text-xs text-muted-foreground">Due date under the MSMED Act</span>}
                          {dec(b.held).gt(0) && <span className="block text-xs text-warning">{money(b.held)} more is in a payment or cheque not in the books yet</span>}
                        </span>
                      </label>
                      <span className="ml-auto w-36 text-right">
                        {ticked ? (
                          <Input
                            inputMode="decimal"
                            aria-label={`Amount for ${b.ref}`}
                            className="h-9 text-right tabular"
                            value={picked[k]}
                            aria-invalid={bad}
                            onChange={(e) => setPicked((p) => ({ ...p, [k]: e.target.value }))}
                          />
                        ) : (
                          <span className="tabular">{money(b.pending)}</span>
                        )}
                        {ticked && (bad || amount !== b.pending) && <span className={cn("mt-0.5 block text-xs", bad ? "text-expense" : "text-muted-foreground")}>of {money(b.pending)}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          );
        })}
        {view.foreign > 0 && <p className="text-sm text-muted-foreground">{view.foreign} foreign-currency {view.foreign === 1 ? "bill isn't" : "bills aren't"} listed. Pay {view.foreign === 1 ? "it" : "them"} from Invoices and bills, so the exchange difference is booked.</p>}
      </div>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center justify-between gap-2">
            Payment {approval && <Badge variant="warning">Needs approval</Badge>}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="text-2xl font-semibold tabular">{money(total)}</p>
            <p className="text-sm text-muted-foreground">{rows.length ? `${count} ${count === 1 ? "supplier" : "suppliers"}, ${rows.length} ${rows.length === 1 ? "bill" : "bills"}` : "No bills ticked yet"}</p>
          </div>
          <FormField label="Pay from" htmlFor="sp-from">
            <NativeSelect id="sp-from" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {view.banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField label="Payment date" htmlFor="sp-date" hint="The date of the entries in your books.">
            <Input id="sp-date" type="date" min={view.today} max={addDays(view.today, 60)} value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </FormField>
          <FormField label="Remarks" htmlFor="sp-remarks" hint="On the suppliers' bank statements. Left empty, their bill numbers.">
            <Input id="sp-remarks" value={remarks} maxLength={60} onChange={(e) => setRemarks(e.target.value)} />
          </FormField>
          {rows.length > 0 && approval && <p className="text-xs text-muted-foreground">{approvalNote(rules, total, currency)}{!rules.requireApproval && count > 1 && " The total counts, not each supplier's share."}</p>}
          {count > max && <Alert variant="warning">Pay up to {max} suppliers at a time, and the rest after that.</Alert>}
          {error && <Alert variant="danger">{error}</Alert>}
          <Button type="button" className="w-full" loading={saving} disabled={!rows.length || wrong.length > 0 || count > max || !payDate} onClick={submit}>
            {approval || !canPost ? "Send for approval" : "Make the payments"}
          </Button>
          <p className="text-xs text-muted-foreground">{approval || !canPost ? "The bank file is made after approval." : "They go into your books now. You make the bank file on the next page."} Nothing is sent to the bank from here.</p>
        </CardContent>
      </Card>
      <BankDialog workspaceId={workspaceId} supplier={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
