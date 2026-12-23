"use client";

import * as React from "react";
import Link from "next/link";
import { Printer } from "lucide-react";
import type { RegisterCheque } from "@/lib/accounting/cheques";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import { ActionForm, ActionMessage, SubmitButton, useActionResult } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import { chequeStepAction } from "./actions";

type Step = "BOOK" | "DEPOSITED" | "CLEARED" | "BOUNCED" | "CANCELLED";
const STEP_LABEL: Record<Step, string> = { BOOK: "Book it", DEPOSITED: "Deposited", CLEARED: "Cleared", BOUNCED: "Bounced", CANCELLED: "Cancel" };
const BOUNCE_REASONS = ["Funds insufficient", "Signature differs", "Payment stopped by drawer", "Account closed", "Cheque out of date", "Amount in words and figures differ", "Other"];

function stepsFor(c: RegisterCheque, can: { create: boolean; reverse: boolean }): Step[] {
  // Its entry was rejected or reversed outside the register: all that is left is to cancel it.
  if (c.entryGone) return can.create ? ["CANCELLED"] : [];
  const s: Step[] = [];
  if (c.status === "PDC") {
    if (c.dueToBook && can.create) s.push("BOOK");
    if (can.create) s.push("CANCELLED");
  }
  if (c.status === "IN_HAND" && can.create) s.push("DEPOSITED");
  if (["IN_HAND", "DEPOSITED", "ISSUED"].includes(c.status)) {
    if (can.create) s.push("CLEARED");
    if (can.reverse) s.push("BOUNCED");
  }
  if (["IN_HAND", "ISSUED"].includes(c.status) && can.reverse) s.push("CANCELLED");
  return s;
}

export function ChequeActions({ workspaceId, cheque: c, today, currency, can }: { workspaceId: string; cheque: RegisterCheque; today: string; currency: string; can: { create: boolean; reverse: boolean } }) {
  const steps = stepsFor(c, can);
  const [open, setOpen] = React.useState(false);
  // The choices as they were when the dialog opened: once a step is saved the cheque has moved on.
  const [shown, setShown] = React.useState<Step[]>(steps);
  const [step, setStep] = React.useState<Step>(steps[0] ?? "CLEARED");
  const [reason, setReason] = React.useState(BOUNCE_REASONS[0]);
  const print = c.direction === "ISSUED" && c.status !== "CANCELLED" && c.status !== "BOUNCED";
  const what = `cheque ${c.number} ${c.direction === "RECEIVED" ? "from" : "to"} ${c.party.name}, ${formatMoney(c.amount, currency, { decimals: true })}`;
  const minDate = step === "BOOK" ? c.chequeDate : c.status === "PDC" || c.entryGone ? undefined : (c.depositedOn ?? c.entry?.date ?? c.chequeDate);
  return (
    <div className="flex items-center justify-end gap-1">
      {print && (
        <Button asChild variant="ghost" size="sm" title="Print the cheque">
          <Link href={`/print/${workspaceId}/cheque/${c.id}`} target="_blank">
            <Printer />
            <span className="sr-only">Print cheque {c.number}</span>
          </Link>
        </Button>
      )}
      {(steps.length > 0 || open) && (
        <Dialog open={open} onOpenChange={(o) => (setOpen(o), o && (setShown(steps), setStep(steps[0])))}>
          <DialogTrigger asChild>
            <Button variant={c.dueToBook ? "default" : "outline"} size="sm">
              {c.dueToBook ? "Book" : "Update"}
            </Button>
          </DialogTrigger>
          <DialogContent title={`Update ${what}`}>
            <ActionForm customMessage action={chequeStepAction.bind(null, workspaceId, c.id)} className="space-y-4">
              <input type="hidden" name="step" value={step} />
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="What happened">
                {shown.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={step === s}
                    onClick={() => setStep(s)}
                    className={`rounded-full border px-3 py-1 text-sm ${step === s ? "border-primary bg-primary/10 font-medium text-primary" : "hover:bg-muted"}`}
                  >
                    {STEP_LABEL[s]}
                  </button>
                ))}
              </div>
              <p className="text-sm text-muted-foreground">
                {step === "BOOK" && `Puts the ${c.direction === "RECEIVED" ? "receipt" : "payment"} in the books${c.billRef ? ` and settles ${c.billRef}` : ""}.`}
                {step === "DEPOSITED" && "Paid into the bank; it still has to clear."}
                {step === "CLEARED" && "The money has moved. Matching a bank statement does this for you."}
                {step === "BOUNCED" && `Reverses the ${c.direction === "RECEIVED" ? "receipt" : "payment"} on this date${c.billRef ? `, so ${c.billRef} ${/, | and /.test(c.billRef) ? "are" : "is"} unpaid again` : ""}.`}
                {step === "CANCELLED" &&
                  (c.status === "PDC" ? "It never went into the books, so nothing is reversed." : c.entryGone ? "Its entry is already out of the books, so nothing more is reversed." : `Reverses the ${c.direction === "RECEIVED" ? "receipt" : "payment"} on this date.`)}
              </p>
              <FormField label="Date" htmlFor={`d-${c.id}`} required hint={minDate ? `From ${formatDate(minDate)}.` : undefined}>
                <Input key={step} id={`d-${c.id}`} name="date" type="date" required min={minDate} max={today} defaultValue={step === "BOOK" ? (c.chequeDate > today ? today : c.chequeDate) : today} />
              </FormField>
              {step === "BOUNCED" && (
                <>
                  <FormField label="Reason" htmlFor={`r-${c.id}`} required>
                    <NativeSelect id={`r-${c.id}`} value={reason} onChange={(e) => setReason(e.target.value)}>
                      {BOUNCE_REASONS.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  {reason === "Other" ? <Input name="reason" required minLength={2} maxLength={160} placeholder="What the bank's return memo says" aria-label="Reason" /> : <input type="hidden" name="reason" value={reason} />}
                  <FormField label="Bank charges" htmlFor={`c-${c.id}`} hint="What the bank debited for the return, if anything.">
                    <Input id={`c-${c.id}`} name="charges" inputMode="decimal" className="tabular" placeholder="0" />
                  </FormField>
                  {c.direction === "RECEIVED" && (
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" name="chargeParty" className="mt-0.5 size-4 accent-[var(--primary)]" />
                      <span>Recover the charges from {c.party.name}<span className="block text-xs text-muted-foreground">Adds them to what they owe, as a separate bill.</span></span>
                    </label>
                  )}
                </>
              )}
              {step === "CANCELLED" && (
                <FormField label="Reason" htmlFor={`x-${c.id}`} required>
                  <Input id={`x-${c.id}`} name="reason" required minLength={2} maxLength={160} placeholder={c.direction === "ISSUED" ? "e.g. Payment stopped, leaf spoilt" : "e.g. Returned to the customer"} />
                </FormField>
              )}
              <ActionMessage />
              <Footer step={step} close={() => setOpen(false)} />
            </ActionForm>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function Footer({ step, close }: { step: Step; close: () => void }) {
  const { result } = useActionResult();
  if (result?.ok)
    return (
      <DialogFooter>
        <Button type="button" onClick={close}>
          Done
        </Button>
      </DialogFooter>
    );
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" onClick={close}>
        Close
      </Button>
      <SubmitButton variant={step === "BOUNCED" || step === "CANCELLED" ? "destructive" : "default"}>{STEP_LABEL[step]}</SubmitButton>
    </DialogFooter>
  );
}
