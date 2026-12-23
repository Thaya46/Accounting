"use client";

import * as React from "react";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import type { OpeningBillsView } from "@/lib/accounting/opening-bills";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney, type Decimal } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { saveOpeningBillsAction } from "./actions";

type Row = { key: number; ref: string; date: string; due: string; amount: string; settled: string };
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;

export function OpeningBillsForm({ workspaceId, view, currency, defaultDate, today }: { workspaceId: string; view: OpeningBillsView; currency: string; defaultDate: string; today: string }) {
  const next = React.useRef(view.bills.length + 1);
  const blank = (): Row => ({ key: next.current++, ref: "", date: "", due: "", amount: "", settled: "0.00" });
  const [rows, setRows] = React.useState<Row[]>(() => (view.bills.length ? view.bills.map((b, key) => ({ ...b, key })) : [{ key: 0, ref: "", date: "", due: "", amount: "", settled: "0.00" }]));
  const balanceSet = !dec(view.openingBalance).isZero();
  const [setBalance, setSetBalance] = React.useState(!balanceSet);
  const [openingDate, setOpeningDate] = React.useState(view.openingDate ?? defaultDate);
  const money = (v: Decimal | string) => formatMoney(v, currency, { decimals: true });
  const total = rows.reduce((s, r) => (AMOUNT.test(r.amount.replace(/,/g, "")) ? s.plus(r.amount.replace(/,/g, "")) : s), dec(0));
  const balance = setBalance ? total : dec(view.openingBalance);
  const rest = balance.minus(total);
  const set = (key: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const customer = view.account.customer;

  return (
    <ActionForm customMessage action={saveOpeningBillsAction.bind(null, workspaceId, view.account.id)} className="space-y-5">
      <Card>
        <CardContent className="space-y-5 pt-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Opening balance as on" htmlFor="ob-date" required hint={balanceSet && !setBalance ? "The date of the ledger's opening balance." : "Usually the first day of the financial year you start in."}>
              <Input id="ob-date" type="date" name={balanceSet && !setBalance ? undefined : "openingDate"} max={today} required value={balanceSet && !setBalance ? (view.openingDate ?? defaultDate) : openingDate} disabled={balanceSet && !setBalance} onChange={(e) => setOpeningDate(e.target.value)} />
              {balanceSet && !setBalance && <input type="hidden" name="openingDate" value={view.openingDate ?? defaultDate} />}
            </FormField>
            <label className="flex items-start gap-2 self-center text-sm sm:col-span-2">
              <input type="checkbox" name="setBalance" value="1" checked={setBalance} onChange={(e) => setSetBalance(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
              <span>
                Set the ledger&apos;s opening balance to the total of these bills
                <span className="block text-xs text-muted-foreground">{balanceSet ? `It is ${money(view.openingBalance)} now. Leave this off to keep it; the difference shows as on account.` : "The opening balance isn't set yet."}</span>
              </span>
            </label>
          </div>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  <th className="p-2 text-left font-medium">{customer ? "Invoice number" : "Bill number"}</th>
                  <th className="p-2 text-left font-medium">Date</th>
                  <th className="p-2 text-left font-medium">Due date</th>
                  <th className="p-2 text-right font-medium">Amount still owed</th>
                  <th className="w-10 p-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const locked = dec(r.settled).gt(0);
                  return (
                    <tr key={r.key} className="border-t align-top">
                      <td className="p-1.5">
                        <Input aria-label={`Bill number, line ${i + 1}`} name="ref" required maxLength={100} value={r.ref} readOnly={locked} onChange={(e) => set(r.key, { ref: e.target.value })} />
                        {locked && <p className="px-1 pt-1 text-xs text-muted-foreground">{money(r.settled)} {customer ? "received" : "paid"} since</p>}
                      </td>
                      <td className="p-1.5"><Input aria-label={`Date, line ${i + 1}`} type="date" name="date" required max={openingDate || today} value={r.date} onChange={(e) => set(r.key, { date: e.target.value })} /></td>
                      <td className="p-1.5"><Input aria-label={`Due date, line ${i + 1}`} type="date" name="due" min={r.date || undefined} value={r.due} onChange={(e) => set(r.key, { due: e.target.value })} /></td>
                      <td className="p-1.5"><Input aria-label={`Amount, line ${i + 1}`} name="amount" required inputMode="decimal" className="text-right tabular" placeholder="0.00" value={r.amount} onChange={(e) => set(r.key, { amount: e.target.value })} /></td>
                      <td className="p-1.5">
                        <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} disabled={locked} onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                          <Trash2 />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr>
                    <td colSpan={5} className="p-4 text-center text-muted-foreground">No bills. The whole opening balance is on account.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <Button type="button" variant="outline" size="sm" onClick={() => setRows((list) => [...list, blank()])}>
              <Plus /> Add a bill
            </Button>
            <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Bills</dt>
              <dd className="text-right tabular">{money(total)}</dd>
              <dt className="text-muted-foreground">Opening balance</dt>
              <dd className="text-right tabular">{money(balance)}</dd>
              <dt className="font-medium">{rest.lt(0) ? "Advance or on account" : "On account"}</dt>
              <dd className="text-right font-medium tabular">{money(rest.abs())}{rest.lt(0) ? (customer ? " Cr" : " Dr") : ""}</dd>
            </dl>
          </div>
        </CardContent>
      </Card>
      <ActionMessage />
      <div className="flex gap-3">
        <SubmitButton>Save opening bills</SubmitButton>
        <Button asChild variant="ghost">
          <Link href={`/w/${workspaceId}/accounts/${view.account.id}`}>Back to the ledger</Link>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Enter what is still unpaid of each {customer ? "invoice" : "bill"} on {openingDate ? formatDate(openingDate) : "the opening date"}, not its original total. They show in {customer ? "bills receivable, overdue customers and reminders" : "bills payable"}, and receipts and payments can be matched to them.
      </p>
    </ActionForm>
  );
}
