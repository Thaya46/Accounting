"use client";

import * as React from "react";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { GST_RATES } from "@/lib/accounting/invoice-math";
import { importIgst, SWS_RATE } from "@/lib/accounting/gst-setoff";
import { dec, formatMoney } from "@/lib/money";
import { recordBillOfEntryAction } from "./actions";

type Option = { id: string; name: string };
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const num = (v: string) => (AMOUNT.test(v.replace(/,/g, "")) ? dec(v.replace(/,/g, "")) : dec(0));

export function BillOfEntryForm(p: {
  workspaceId: string; registration: string; today: string; requestId: string;
  payFrom: Option[]; brokers: Option[]; inputLedgers: Option[]; expenses: Option[]; purchases: (Option & { date: string })[];
}) {
  const [assessable, setAssessable] = React.useState("");
  const [bcd, setBcd] = React.useState("");
  const [sws, setSws] = React.useState("");
  const [other, setOther] = React.useState("");
  const [rate, setRate] = React.useState("18");
  const [fromSez, setFromSez] = React.useState(false);
  const swsAuto = num(bcd).times(SWS_RATE).div(100).toDecimalPlaces(0);
  const work = importIgst({ assessable: num(assessable), basicDuty: num(bcd), welfareSurcharge: sws ? num(sws) : swsAuto, otherDuty: num(other), igstRate: dec(rate || "0") });
  const inr = (v: ReturnType<typeof dec>) => formatMoney(v.toFixed(2), "INR", { decimals: true });

  return (
    <ActionForm action={recordBillOfEntryAction.bind(null, p.workspaceId)} className="grid gap-4 sm:grid-cols-4">
      <input type="hidden" name="registration" value={p.registration} />
      <input type="hidden" name="requestId" value={p.requestId} />
      <FormField label="Bill of entry number" htmlFor="b-number" required>
        <Input id="b-number" name="number" required inputMode="numeric" maxLength={7} className="font-mono" autoComplete="off" />
      </FormField>
      <FormField label="Date" htmlFor="b-date" required>
        <Input id="b-date" type="date" name="date" required defaultValue={p.today} max={p.today} />
      </FormField>
      <FormField label="Port code" htmlFor="b-port" required hint="6 characters, like INMAA1.">
        <Input id="b-port" name="port" required maxLength={6} className="font-mono uppercase" autoComplete="off" />
      </FormField>
      <FormField label="Supplier's bill" htmlFor="b-purchase" hint="Its goods carry the duty in their cost.">
        <NativeSelect id="b-purchase" name="purchase">
          <option value="">Not linked</option>
          {p.purchases.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="fromSez" value="1" checked={fromSez} onChange={(e) => setFromSez(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
        <span>
          From a unit in an SEZ
          <span className="block text-xs text-muted-foreground">GSTR-2B lists these under IMPGSEZ, with the unit's GSTIN.</span>
        </span>
      </label>
      {fromSez ? (
        <FormField label="SEZ unit's GSTIN" htmlFor="b-gstin" required className="sm:col-span-2">
          <Input id="b-gstin" name="supplierGstin" required maxLength={15} className="font-mono uppercase" autoComplete="off" />
        </FormField>
      ) : (
        <div className="hidden sm:col-span-2 sm:block" />
      )}
      <FormField label="Assessable value" htmlFor="b-assessable" required>
        <Input id="b-assessable" name="assessable" required inputMode="decimal" value={assessable} onChange={(e) => setAssessable(e.target.value)} className="tabular" />
      </FormField>
      <FormField label="Basic customs duty" htmlFor="b-bcd">
        <Input id="b-bcd" name="basicDuty" inputMode="decimal" value={bcd} onChange={(e) => setBcd(e.target.value)} className="tabular" />
      </FormField>
      <FormField label="Social welfare surcharge" htmlFor="b-sws" hint={`Empty: ${SWS_RATE}% of the duty, ${inr(swsAuto)}.`}>
        <Input id="b-sws" name="welfareSurcharge" inputMode="decimal" value={sws} onChange={(e) => setSws(e.target.value)} className="tabular" />
      </FormField>
      <FormField label="Other customs levies" htmlFor="b-other" hint="Cess, anti-dumping or safeguard duty.">
        <Input id="b-other" name="otherDuty" inputMode="decimal" value={other} onChange={(e) => setOther(e.target.value)} className="tabular" />
      </FormField>
      <FormField label="IGST rate" htmlFor="b-rate" required>
        <NativeSelect id="b-rate" name="igstRate" value={rate} onChange={(e) => setRate(e.target.value)}>
          {GST_RATES.filter((r) => Number(r) > 0).map((r) => (
            <option key={r} value={r}>
              {r}%
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="IGST paid" htmlFor="b-igst" hint={`On ${inr(work.value)}: ${inr(work.igst)}. Leave empty to use it.`}>
        <Input id="b-igst" name="igst" inputMode="decimal" className="tabular" />
      </FormField>
      <FormField label="Compensation cess" htmlFor="b-cess">
        <Input id="b-cess" name="cess" inputMode="decimal" className="tabular" />
      </FormField>
      <div />
      <FormField label="Paid by" htmlFor="b-paid" required hint="The bank, or the customs broker who paid it for you.">
        <NativeSelect id="b-paid" name="paidFrom" required>
          <option value="">Choose…</option>
          <optgroup label="Bank or cash">
            {p.payFrom.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </optgroup>
          {p.brokers.length > 0 && (
            <optgroup label="Customs broker (supplier)">
              {p.brokers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </optgroup>
          )}
        </NativeSelect>
      </FormField>
      <FormField label="GST credit ledger" htmlFor="b-input" required>
        <NativeSelect id="b-input" name="inputLedger" required>
          {p.inputLedgers.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="Customs duty account" htmlFor="b-duty" hint="Empty: the linked bill's account, else Customs Duty.">
        <NativeSelect id="b-duty" name="dutyAccount">
          <option value="">Automatic</option>
          {p.expenses.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <div className="flex items-end">
        <SubmitButton>Record bill of entry</SubmitButton>
      </div>
    </ActionForm>
  );
}
