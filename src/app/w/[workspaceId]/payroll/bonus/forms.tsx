"use client";

import * as React from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import { bonusLineAction, deleteBonusAction, payBonusAction, provideBonusAction, setBonusAction } from "../benefit-actions";

const num = { inputMode: "decimal" as const, className: "tabular", autoComplete: "off" };

export function RateForm({ workspaceId, year, rate, disabled }: { workspaceId: string; year: number; rate: string | null; disabled: boolean }) {
  return (
    <ActionForm customMessage action={setBonusAction.bind(null, workspaceId, year)} className="flex flex-wrap items-end gap-3">
      <FormField label="Rate, % of wages" htmlFor="b-rate" required hint="From 8.33 to 20." className="w-44">
        <Input id="b-rate" name="rate" required {...num} defaultValue={rate ?? "8.33"} disabled={disabled} />
      </FormField>
      {!disabled && <SubmitButton variant={rate ? "outline" : undefined} className="mb-5">{rate ? "Work out again" : "Work out the bonus"}</SubmitButton>}
      <ActionMessage />
    </ActionForm>
  );
}

type Line = { id: string; name: string; code: string; earned: string; worked: number; inputs: { wages?: string; worked?: string; paidEarlier?: string; excluded?: boolean; note?: string } };

export function BonusLineForm({ workspaceId, year, line, currency }: { workspaceId: string; year: number; line: Line; currency: string }) {
  const [out, setOut] = React.useState(line.inputs.excluded ?? false);
  return (
    <Card className="mb-6 border-primary/40">
      <CardHeader>
        <CardTitle>
          {line.name} <span className="font-mono text-sm font-normal text-muted-foreground">{line.code}</span>
        </CardTitle>
        <CardDescription>Wages from salaries posted here: {formatMoney(line.earned, currency, { decimals: true })}.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={bonusLineAction.bind(null, workspaceId, year, line.id)} className="grid gap-4 sm:grid-cols-3">
          <FormField label="Wages to count" htmlFor="bl-wages" hint="For the whole year, within the monthly limit. Empty: from the pay runs.">
            <Input id="bl-wages" name="wages" {...num} defaultValue={line.inputs.wages ?? ""} disabled={out} />
          </FormField>
          <FormField label="Days worked" htmlFor="bl-worked" hint="Empty: from attendance.">
            <Input id="bl-worked" name="worked" {...num} placeholder={String(line.worked)} defaultValue={line.inputs.worked ?? ""} disabled={out} />
          </FormField>
          <FormField label="Bonus already paid" htmlFor="bl-paid" hint="A festival or interim bonus for this year.">
            <Input id="bl-paid" name="paidEarlier" {...num} defaultValue={line.inputs.paidEarlier ?? ""} disabled={out} />
          </FormField>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="excluded" checked={out} onChange={(e) => setOut(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
            <span>
              Leave out of the bonus
              <span className="block text-xs text-muted-foreground">The law allows this for dismissal for fraud, violence, theft or sabotage, or a conviction for sexual harassment.</span>
            </span>
          </label>
          <FormField label={out ? "Why" : "Note"} htmlFor="bl-note" required={out} className="sm:col-span-3">
            <Input id="bl-note" name="note" maxLength={120} required={out} defaultValue={line.inputs.note ?? ""} />
          </FormField>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
            <SubmitButton>Save and work out</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/payroll/bonus?year=${year}`}>Cancel</Link>
            </Button>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}

export function ProvideForm({ workspaceId, id, date, min, max }: { workspaceId: string; id: string; date: string; min: string; max: string }) {
  return (
    <ActionForm customMessage action={provideBonusAction.bind(null, workspaceId, id)} className="space-y-3">
      <p className="text-muted-foreground">Set it aside in the books so the cost falls in the year it was earned.</p>
      <FormField label="Dated" htmlFor="bp-date" required>
        <Input id="bp-date" name="date" type="date" required min={min} max={max} defaultValue={date} />
      </FormField>
      <SubmitButton variant="outline">Book the provision</SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}

export function DeleteBonus({ workspaceId, id, label }: { workspaceId: string; id: string; label: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-expense">
          <Trash2 /> Delete
        </Button>
      </DialogTrigger>
      <DialogContent title={`Delete the bonus for ${label}?`} description="What was entered by hand is lost. It can be worked out again from the salaries.">
        <ActionForm customMessage action={deleteBonusAction.bind(null, workspaceId, id)}>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Keep it
            </Button>
            <SubmitButton variant="destructive">Delete</SubmitButton>
          </DialogFooter>
          <ActionMessage />
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function PayForm({ workspaceId, id, accounts, month, today, canPost, total }: { workspaceId: string; id: string; accounts: { id: string; name: string }[]; month: string; today: string; canPost: boolean; total: string }) {
  const [how, setHow] = React.useState<"SALARY" | "NOW">("SALARY");
  const nowAllowed = canPost && accounts.length > 0;
  const radio = "mt-1 size-4 accent-[var(--primary)]";
  return (
    <ActionForm customMessage action={payBonusAction.bind(null, workspaceId, id)} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${how === "SALARY" ? "border-primary bg-primary/5" : ""}`}>
          <input type="radio" name="how" value="SALARY" checked={how === "SALARY"} onChange={() => setHow("SALARY")} className={radio} />
          <span>
            <span className="font-medium">With a month&apos;s salaries</span>
            <span className="block text-xs text-muted-foreground">Added to each person&apos;s pay for the month you choose.</span>
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${how === "NOW" ? "border-primary bg-primary/5" : ""} ${nowAllowed ? "" : "opacity-50"}`}>
          <input type="radio" name="how" value="NOW" checked={how === "NOW"} disabled={!nowAllowed} onChange={() => setHow("NOW")} className={radio} />
          <span>
            <span className="font-medium">On its own, now</span>
            <span className="block text-xs text-muted-foreground">Paid in full on the day you give; that month&apos;s pay run then shows it as already paid and takes any TDS from the salary.</span>
          </span>
        </label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {how === "SALARY" ? (
          <FormField label="Salaries of" htmlFor="bpay-month" required>
            <Input id="bpay-month" name="month" type="month" required min={today.slice(0, 4) + "-01"} defaultValue={month} />
          </FormField>
        ) : (
          <>
            <FormField label="Paid on" htmlFor="bpay-date" required>
              <Input id="bpay-date" name="date" type="date" required max={today} defaultValue={today} />
            </FormField>
            <FormField label="From" htmlFor="bpay-account" required>
              <NativeSelect id="bpay-account" name="accountId" required>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>{how === "SALARY" ? `Add ${total} to the salaries` : `Record ${total} as paid`}</SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
