"use client";

import * as React from "react";
import { FilePlus2, HandCoins, Plus, Trash2 } from "lucide-react";
import { isMoneyAccount } from "@/lib/accounting/account-roles";
import { dec, formatMoney, money2 } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Separator } from "@/components/ui/misc";
import { SegmentedControl } from "@/components/transactions/form-parts";
import { recordBill } from "./actions";

type Account = { id: string; name: string; type: string; subtype: string | null; partyType: string | null };
type Mode = "issue" | "payment";
type Item = { key: number; qty: string; price: string };

const MODES = [
  { value: "issue" as const, label: "New invoice or bill", icon: FilePlus2 },
  { value: "payment" as const, label: "Receipt or payment", icon: HandCoins },
];

/** Amounts still being typed count as zero in the running total. */
const amount = (v: string) => (/^\d{1,12}(\.\d{1,2})?$/.test(v) ? dec(v) : dec(0));

function Options({ accounts }: { accounts: Account[] }) {
  return accounts.map((a) => (
    <option key={a.id} value={a.id}>
      {a.name}
    </option>
  ));
}

export function BillingForm({ workspaceId, accounts, today, requestId, currency }: { workspaceId: string; accounts: Account[]; today: string; requestId: string; currency: string }) {
  const [party, setParty] = React.useState("");
  const [mode, setMode] = React.useState<Mode>("issue");
  const [gst, setGst] = React.useState("none");
  const [rate, setRate] = React.useState("18");
  const [items, setItems] = React.useState<Item[]>([{ key: 0, qty: "1", price: "" }]);
  const nextKey = React.useRef(1);

  const isParty = (a: Account, type: "ASSET" | "LIABILITY") =>
    a.type === type && (["DEBTOR", "CREDITOR"].includes(a.partyType ?? "") || ["RECEIVABLE", "PAYABLE"].includes(a.subtype ?? ""));
  const customers = accounts.filter((a) => isParty(a, "ASSET"));
  const suppliers = accounts.filter((a) => isParty(a, "LIABILITY"));
  const sale = customers.some((a) => a.id === party);
  const payment = mode === "payment";
  const taxed = !payment && gst !== "none";
  const accountLabel = !party ? (payment ? "Cash or bank account" : "Income or expense account") : payment ? (sale ? "Received into" : "Paid from") : sale ? "Sales income account" : "Purchase expense account";
  const submitLabel = !party ? "Save" : payment ? (sale ? "Record receipt" : "Record payment") : sale ? "Save invoice" : "Save bill";
  const lines = payment ? items.slice(0, 1) : items;

  // Same rounding as the server: each line to 2 decimals, then the tax on their sum.
  const taxable = lines.reduce((sum, i) => sum.plus(money2((payment ? dec(1) : amount(i.qty)).times(amount(i.price)))), dec(0));
  const tax = taxed ? dec(money2(taxable.times(amount(rate)).div(100))) : dec(0);
  const cgst = dec(money2(tax.div(2)));
  const money = (v: ReturnType<typeof dec>) => formatMoney(v, currency, { decimals: true });

  const setItem = (key: number, patch: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  return (
    <ActionForm customMessage action={recordBill.bind(null, workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="mode" value={mode} />

      <Card className="lg:col-span-2">
        <CardHeader className="gap-3">
          <SegmentedControl ariaLabel="What to record" value={mode} onChange={setMode} options={MODES} size="sm" />
          <CardDescription>
            {payment ? "Record money received from a customer or paid to a supplier, and match it to the invoice it settles." : "Pick a customer to issue a sales invoice, or a supplier to enter a bill you received."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Customer or supplier" htmlFor="b-party" required hint={party ? (sale ? "Customer: this is a sale." : "Supplier: this is a purchase.") : undefined}>
              <NativeSelect id="b-party" name="party" required value={party} onChange={(e) => setParty(e.target.value)}>
                <option value="">Choose a ledger…</option>
                {customers.length > 0 && (
                  <optgroup label="Customers">
                    <Options accounts={customers} />
                  </optgroup>
                )}
                {suppliers.length > 0 && (
                  <optgroup label="Suppliers">
                    <Options accounts={suppliers} />
                  </optgroup>
                )}
              </NativeSelect>
            </FormField>
            <FormField label={payment ? "Invoice or bill being settled" : "Invoice or bill number"} htmlFor="b-ref" required hint={payment ? "Exactly as it was entered, e.g. INV-001." : undefined}>
              <Input id="b-ref" name="reference" required maxLength={100} placeholder="e.g. INV-001" />
            </FormField>
            <FormField label={payment ? "Payment date" : "Invoice date"} htmlFor="b-date" required>
              <Input id="b-date" type="date" name="date" defaultValue={today} required />
            </FormField>
            {!payment && (
              <FormField label="Due date" htmlFor="b-due" required>
                <Input id="b-due" type="date" name="due" defaultValue={today} required />
              </FormField>
            )}
            <FormField label={accountLabel} htmlFor="b-account" required className={payment ? undefined : "sm:col-span-2"}>
              <NativeSelect key={party + mode} id="b-account" name="account" required disabled={!party}>
                <option value="">{party ? "Choose an account…" : "Choose a customer or supplier first"}</option>
                <Options accounts={accounts.filter((a) => a.id !== party && (payment ? isMoneyAccount(a) : a.type === (sale ? "INCOME" : "EXPENSE")))} />
              </NativeSelect>
            </FormField>
          </div>

          <Separator />

          {payment ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Amount" htmlFor="b-amount" required>
                <Input id="b-amount" name="price" type="number" step=".01" min=".01" inputMode="decimal" placeholder="0.00" className="tabular" required value={items[0].price} onChange={(e) => setItem(items[0].key, { price: e.target.value })} />
              </FormField>
              <FormField label="Note" htmlFor="b-note" required>
                <Input id="b-note" name="item" maxLength={120} defaultValue="Payment" required />
              </FormField>
              <input type="hidden" name="qty" value="1" />
            </div>
          ) : (
            <div className="space-y-3">
              <CardTitle>Items</CardTitle>
              {items.map((item, i) => (
                <div key={item.key} className="grid grid-cols-[1fr_1fr_auto] items-end gap-3 rounded-xl border border-border/70 bg-muted/30 p-3 sm:grid-cols-[minmax(0,1fr)_5rem_7rem_auto_auto]">
                  <FormField label="Description" htmlFor={`b-name-${item.key}`} className="col-span-3 sm:col-span-1">
                    <Input id={`b-name-${item.key}`} name="item" maxLength={120} placeholder="What was sold or bought" required />
                  </FormField>
                  <FormField label="Quantity" htmlFor={`b-qty-${item.key}`}>
                    <Input id={`b-qty-${item.key}`} name="qty" type="number" step=".01" min=".01" inputMode="decimal" className="tabular" required value={item.qty} onChange={(e) => setItem(item.key, { qty: e.target.value })} />
                  </FormField>
                  <FormField label="Unit price" htmlFor={`b-price-${item.key}`}>
                    <Input id={`b-price-${item.key}`} name="price" type="number" step=".01" min=".01" inputMode="decimal" placeholder="0.00" className="tabular" required value={item.price} onChange={(e) => setItem(item.key, { price: e.target.value })} />
                  </FormField>
                  <p className="hidden h-9 min-w-20 items-center justify-end text-sm font-medium tabular sm:flex" aria-label={`Line ${i + 1} total`}>
                    {money(dec(money2(amount(item.qty).times(amount(item.price)))))}
                  </p>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} disabled={items.length === 1} onClick={() => setItems((list) => list.filter((x) => x.key !== item.key))}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" disabled={items.length >= 100} onClick={() => setItems((list) => [...list, { key: nextKey.current++, qty: "1", price: "" }])}>
                <Plus /> Add another item
              </Button>
            </div>
          )}

          {!payment && (
            <>
              <Separator />
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField label="GST" htmlFor="b-gst" className={taxed ? undefined : "sm:col-span-3"} hint={gst === "local" ? "Same state: tax is split in half." : gst === "interstate" ? "Different state." : undefined}>
                  <NativeSelect id="b-gst" name="gst" value={gst} onChange={(e) => setGst(e.target.value)}>
                    <option value="none">No GST on this document</option>
                    <option value="local">CGST + SGST (same state)</option>
                    <option value="interstate">IGST (another state)</option>
                  </NativeSelect>
                </FormField>
                {taxed && (
                  <>
                    <FormField label="GST rate (%)" htmlFor="b-rate" required>
                      <Input id="b-rate" name="rate" type="number" step=".01" min="0" max="99.99" inputMode="decimal" className="tabular" required value={rate} onChange={(e) => setRate(e.target.value)} />
                    </FormField>
                    <FormField label={sale ? "GST payable ledger" : "GST credit ledger"} htmlFor="b-tax" required>
                      <NativeSelect key={String(sale)} id="b-tax" name="taxAccount" required defaultValue={accounts.find((a) => a.subtype === "TAX" && a.type === (sale ? "LIABILITY" : "ASSET"))?.id}>
                        <Options accounts={accounts.filter((a) => a.type === (sale ? "LIABILITY" : "ASSET") && a.id !== party)} />
                      </NativeSelect>
                    </FormField>
                  </>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>{payment ? "Payment" : "Total"}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="space-y-2 text-sm">
            {!payment && (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Subtotal</dt>
                <dd className="tabular">{money(taxable)}</dd>
              </div>
            )}
            {taxed &&
              (gst === "local"
                ? [
                    ["CGST", cgst],
                    ["SGST", tax.minus(cgst)],
                  ]
                : [["IGST", tax]]
              ).map(([label, value]) => (
                <div key={String(label)} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{String(label)}</dt>
                  <dd className="tabular">{money(value as ReturnType<typeof dec>)}</dd>
                </div>
              ))}
            <div className={payment ? "flex items-baseline justify-between gap-3" : "flex items-baseline justify-between gap-3 border-t pt-3"}>
              <dt className="font-medium">{payment ? "Amount" : "Total"}</dt>
              <dd className="text-xl font-semibold tracking-tight tabular">{money(taxable.plus(tax))}</dd>
            </div>
          </dl>
          <ActionMessage />
          <SubmitButton className="w-full">{submitLabel}</SubmitButton>
          <p className="text-xs text-muted-foreground">Saved straight to the ledger, or sent for approval if your workspace requires it.</p>
        </CardContent>
      </Card>
    </ActionForm>
  );
}
