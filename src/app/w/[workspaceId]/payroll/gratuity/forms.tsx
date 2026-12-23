"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SettlementPreview } from "@/lib/accounting/benefits";
import { encashment, serviceLabel } from "@/lib/accounting/benefit-rules";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { bookGratuityAction, settleAction } from "../benefit-actions";

const num = { inputMode: "decimal" as const, className: "tabular", autoComplete: "off" };
const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/;
const DAYS = /^\d{1,3}(\.5)?$/;
const plain = (v: string) => v.replace(/\.00$/, "");

/** What someone leaving is due, ready to check and change before it is saved. */
export function SettleForm({ workspaceId, p, currency }: { workspaceId: string; p: SettlementPreview; currency: string }) {
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const [gratuity, setGratuity] = React.useState(plain(p.gratuity.suggested));
  const [leave, setLeave] = React.useState<Record<string, string>>(Object.fromEntries(p.leave.map((l) => [l.id, l.days ? String(l.days) : ""])));
  const pay = (id: string) => (DAYS.test(leave[id] ?? "") ? encashment(leave[id], p.wages, p.divisor) : "0.00");
  const g = AMOUNT.test(gratuity.replace(/,/g, "")) ? gratuity.replace(/,/g, "") : "0";
  const total = p.leave.reduce((s, l) => s.plus(pay(l.id)), dec(g));
  return (
    <ActionForm customMessage action={settleAction.bind(null, workspaceId, p.id)} className="space-y-5 rounded-lg border border-primary/40 p-4">
      <input type="hidden" name="lastDay" value={p.lastDay} />
      <input type="hidden" name="reason" value={p.reason} />
      <div>
        <p className="font-semibold">
          {p.name} <span className="font-mono text-sm font-normal text-muted-foreground">{p.code}</span>
        </p>
        <p className="text-sm text-muted-foreground">
          {formatDate(p.joined)} to {formatDate(p.lastDay)}: {serviceLabel(p.gratuity.service)} of service. Wages of {money(p.wages)} a month at today&apos;s salary.
        </p>
      </div>
      {p.reason === "DISMISSED" && (
        <Alert variant="warning">
          For damage or loss the employer can hold back gratuity up to the loss; for violence or an offence of moral turpitude, part or all of it. Take advice before holding any back. {money(p.gratuity.amount)} would otherwise be {p.gratuity.due ? "due" : "worked out for this service"}: enter what you will pay.
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Gratuity" htmlFor="st-gratuity" hint={`${p.gratuity.why} ${p.gratuity.years} ${p.gratuity.years === 1 ? "year" : "years"} × 15/26 × ${money(p.wages)}${p.gratuity.capped ? `, limited to ${money(p.ceiling)}` : ` = ${money(p.gratuity.worked)}`}.`}>
          <Input id="st-gratuity" name="gratuity" {...num} value={gratuity} onChange={(e) => setGratuity(e.target.value)} />
        </FormField>
        <FormField label="Of it, free of tax" htmlFor="st-gx" hint="What the law requires, up to ₹20 lakh over a lifetime with all employers. Anything paid on top is taxed.">
          <Input id="st-gx" name="gratuityExempt" {...num} defaultValue={plain(p.gratuity.suggested)} />
        </FormField>
        {p.leave.map((l) => (
          <FormField key={l.id} label={`${l.name}: days to pay out`} htmlFor={`st-${l.id}`} hint={`${l.days} left. ${money(pay(l.id))} at wages ÷ ${p.divisor}.`}>
            <Input id={`st-${l.id}`} name={`leave:${l.id}`} {...num} value={leave[l.id] ?? ""} onChange={(e) => setLeave((v) => ({ ...v, [l.id]: e.target.value.trim() }))} />
          </FormField>
        ))}
        {p.leave.length > 0 && (
          <FormField label="Leave pay free of tax" htmlFor="st-lx" hint={p.reason === "RETIRED" ? "On retirement: the least of the amount, ₹25 lakh, ten months' basic and DA, and 30 days a year." : "Clearly free of tax only on retirement. Ask your accountant before entering an amount here."}>
            <Input id="st-lx" name="leaveExempt" {...num} defaultValue={plain(p.leaveExempt)} />
          </FormField>
        )}
        <FormField label="Paid with the salaries of" htmlFor="st-month" required hint={`Gratuity is due by ${formatDate(p.gratuityBy)}; wages and leave within two working days of leaving.`}>
          <Input id="st-month" name="month" type="month" required min={p.lastDay.slice(0, 7)} defaultValue={p.month} />
        </FormField>
      </div>
      <p className="rounded-lg bg-muted px-3 py-2 text-sm">
        On top of the last salary: <span className="font-semibold tabular">{money(total.toFixed(2))}</span>, before any TDS
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Save the settlement</SubmitButton>
        <Button asChild variant="ghost">
          <Link href={`/w/${workspaceId}/payroll/gratuity`}>Cancel</Link>
        </Button>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}

export function BookForm({ workspaceId, asOf, today, all, vested, provided, currency, canPost }: { workspaceId: string; asOf: string; today: string; all: string; vested: string; provided: string; currency: string; canPost: boolean }) {
  const router = useRouter();
  const [scope, setScope] = React.useState("ALL");
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const change = dec(scope === "ALL" ? all : vested).minus(provided);
  return (
    // Saving clears the form, so the choice goes back to everyone with it.
    <div onReset={() => setScope("ALL")}>
      <ActionForm customMessage action={bookGratuityAction.bind(null, workspaceId)} className="space-y-3">
        <FormField label="Service up to" htmlFor="g-asof" required>
          <Input id="g-asof" name="asOf" type="date" required max={today} defaultValue={asOf} onChange={(e) => e.target.value.length === 10 && e.target.value <= today && router.replace(`/w/${workspaceId}/payroll/gratuity?asOf=${e.target.value}`, { scroll: false })} />
        </FormField>
        <FormField label="For" htmlFor="g-scope">
          <NativeSelect id="g-scope" name="scope" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="ALL">Everyone ({money(all)})</option>
            <option value="VESTED">Only those it is payable to ({money(vested)})</option>
          </NativeSelect>
        </FormField>
        {canPost ? (
          <SubmitButton disabled={change.isZero()}>{change.isZero() ? "Nothing to book" : change.gt(0) ? `Set aside ${money(change.toFixed(2))} more` : `Take back ${money(change.abs().toFixed(2))}`}</SubmitButton>
        ) : (
          <p className="text-sm text-muted-foreground">Booking also needs permission to create transactions.</p>
        )}
        <ActionMessage />
      </ActionForm>
    </div>
  );
}
