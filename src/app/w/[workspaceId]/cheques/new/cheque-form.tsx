"use client";

import * as React from "react";
import Link from "next/link";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { amountInWords } from "@/lib/accounting/invoice-math";
import { partyBillsAction, recordChequeAction } from "../actions";

type Ledger = { id: string; name: string; party: boolean; kind: string };
type Bill = { refNo: string; pending: string; dueDate: string | null; label: string };
const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;

export function ChequeForm(props: { workspaceId: string; direction: "ISSUED" | "RECEIVED"; banks: { id: string; name: string }[]; ledgers: Ledger[]; leaves: Record<string, string>; today: string; currency: string; initialParty: string; initialBill: string }) {
  const { workspaceId: ws, direction, banks, ledgers, leaves, today } = props;
  const issued = direction === "ISSUED";
  const [bank, setBank] = React.useState(banks[0]?.id ?? "");
  const [party, setParty] = React.useState(props.initialParty);
  const [bills, setBills] = React.useState<Bill[]>([]);
  const [bill, setBill] = React.useState(props.initialBill);
  const [amount, setAmount] = React.useState("");
  const [number, setNumber] = React.useState(issued ? leaves[banks[0]?.id ?? ""] ?? "" : "");
  const [chequeDate, setChequeDate] = React.useState(today);
  const [onDate, setOnDate] = React.useState(today);
  const chosen = ledgers.find((l) => l.id === party);
  const [payee, setPayee] = React.useState("");

  React.useEffect(() => {
    let live = true;
    setBills([]);
    if (!chosen?.party) return;
    partyBillsAction(ws, party, onDate).then((b) => {
      if (!live) return;
      setBills(b);
      if (props.initialBill && b.some((x) => x.refNo === props.initialBill)) {
        setBill(props.initialBill);
        setAmount((a) => a || b.find((x) => x.refNo === props.initialBill)!.pending);
      }
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [party, onDate]);

  const postDated = chequeDate > onDate;
  const groups = [
    { label: issued ? "Suppliers and parties" : "Customers and parties", list: ledgers.filter((l) => l.party) },
    { label: "Other ledgers", list: ledgers.filter((l) => !l.party) },
  ].filter((g) => g.list.length);

  return (
    <Card>
      <CardContent className="pt-6">
        <ActionForm customMessage action={recordChequeAction.bind(null, ws)} className="grid gap-4 sm:grid-cols-6">
          <input type="hidden" name="direction" value={direction} />
          <FormField label={issued ? "Paid to" : "Received from"} htmlFor="q-party" required className="sm:col-span-3">
            <NativeSelect id="q-party" name="partyAccountId" required value={party} onChange={(e) => (setParty(e.target.value), setBill(""), setPayee(""))}>
              <option value="">Choose…</option>
              {groups.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.list.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
          </FormField>
          <FormField label={issued ? "Drawn on (your bank)" : "Deposit into"} htmlFor="q-bank" required className="sm:col-span-3">
            <NativeSelect id="q-bank" name="bankAccountId" required value={bank} onChange={(e) => (setBank(e.target.value), issued && setNumber(leaves[e.target.value] ?? ""))}>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          {chosen?.party && (
            <FormField label="Against bill" htmlFor="q-bill" hint={bills.length ? "Settles this invoice or bill. Leave it as an advance or on account if none." : "No open invoices or bills."} className="sm:col-span-6">
              <NativeSelect
                id="q-bill"
                name="billRef"
                value={bill}
                onChange={(e) => {
                  setBill(e.target.value);
                  const b = bills.find((x) => x.refNo === e.target.value);
                  if (b) setAmount(b.pending);
                }}
              >
                <option value="">None (advance or on account)</option>
                {bills.map((b) => (
                  <option key={b.refNo} value={b.refNo}>
                    {b.label}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
          <FormField label="Cheque number" htmlFor="q-number" required hint={issued && leaves[bank] ? "The next unused leaf in the cheque book." : undefined} className="sm:col-span-2">
            <Input id="q-number" name="number" required inputMode="numeric" maxLength={10} pattern="\d{1,10}" className="font-mono" value={number} onChange={(e) => setNumber(e.target.value.replace(/\D/g, ""))} autoComplete="off" />
          </FormField>
          <FormField label="Cheque date" htmlFor="q-date" required hint={postDated ? "Post-dated: it waits until this date." : undefined} className="sm:col-span-2">
            <Input id="q-date" name="chequeDate" type="date" required value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} />
          </FormField>
          <FormField label={issued ? "Issued on" : "Received on"} htmlFor="q-on" required className="sm:col-span-2">
            <Input id="q-on" name="onDate" type="date" required max={today} value={onDate} onChange={(e) => setOnDate(e.target.value)} />
          </FormField>
          <FormField label="Amount" htmlFor="q-amount" required className="sm:col-span-2">
            <Input id="q-amount" name="amount" required inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value.replace(/,/g, "").trim())} aria-invalid={Boolean(amount) && !AMOUNT.test(amount)} />
          </FormField>
          <p className="self-end pb-2 text-sm text-muted-foreground sm:col-span-4">{AMOUNT.test(amount) && Number(amount) > 0 ? amountInWords(amount) : ""}</p>
          {issued ? (
            <>
              <FormField label="Payee name on the cheque" htmlFor="q-payee" hint="Left empty, the ledger name." className="sm:col-span-4">
                <Input id="q-payee" name="payee" maxLength={120} value={payee} placeholder={chosen?.name ?? ""} onChange={(e) => setPayee(e.target.value)} />
              </FormField>
              <label className="flex items-start gap-2 self-end pb-2 text-sm sm:col-span-2">
                <input type="checkbox" name="accountPayee" defaultChecked className="mt-0.5 size-4 accent-[var(--primary)]" />
                <span>Cross it &ldquo;A/C Payee&rdquo;</span>
              </label>
            </>
          ) : (
            <>
              <FormField label="Signed by" htmlFor="q-payee" hint="The drawer, if not the customer themselves." className="sm:col-span-3">
                <Input id="q-payee" name="payee" maxLength={120} value={payee} placeholder={chosen?.name ?? ""} onChange={(e) => setPayee(e.target.value)} />
              </FormField>
              <FormField label="Their bank" htmlFor="q-drawn" className="sm:col-span-3">
                <Input id="q-drawn" name="drawnOn" maxLength={80} placeholder="e.g. SBI, Anna Nagar" />
              </FormField>
              <input type="hidden" name="accountPayee" value="on" />
            </>
          )}
          <FormField label="Narration" htmlFor="q-note" className="sm:col-span-6">
            <Input id="q-note" name="narration" maxLength={200} />
          </FormField>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-6">
            <SubmitButton>{postDated ? "Save as post-dated" : issued ? "Save and record the payment" : "Save and record the receipt"}</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${ws}/cheques`}>Cancel</Link>
            </Button>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
