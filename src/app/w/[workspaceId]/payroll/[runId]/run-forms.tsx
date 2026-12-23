"use client";

import * as React from "react";
import Link from "next/link";
import { Calculator, Trash2 } from "lucide-react";
import { formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import { deleteRunAction, paymentAction, postRunAction, recalculateAction, updateLineAction } from "../actions";

type Line = { id: string; name: string; code: string; days: number; paidDays: string; tdsSuggested: string; inputs: { lop?: string; attendance?: string; tds?: string | null; variable?: Record<string, string> } };

/** What's entered for one employee for the month. */
export function LineForm({ workspaceId, runId, line, components, currency }: { workspaceId: string; runId: string; line: Line; components: { id: string; name: string; kind: string }[]; currency: string }) {
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  return (
    <Card className="mb-6 border-primary/40">
      <CardHeader>
        <CardTitle>
          {line.name} <span className="font-mono text-sm font-normal text-muted-foreground">{line.code}</span>
        </CardTitle>
        <CardDescription>For this month only. Fixed salary is changed on the employee.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={updateLineAction.bind(null, workspaceId, runId, line.id)} className="grid gap-4 sm:grid-cols-6">
          <FormField label="Days without pay" htmlFor="l-lop" hint={Number(line.inputs.attendance ?? 0) > 0 ? `From attendance: ${line.inputs.attendance}. Leave empty to use it.` : `Out of ${line.days}. Leave empty to go by attendance.`} className="sm:col-span-2">
            <Input id="l-lop" name="lop" inputMode="decimal" className="tabular" defaultValue={line.inputs.lop ?? ""} placeholder={line.inputs.attendance ?? "0"} />
          </FormField>
          <FormField label="TDS" htmlFor="l-tds" hint={`Suggested ${money(line.tdsSuggested)}: under the employee\u2019s regime and declaration for the year (Payroll \u2192 Income tax), on the year\u2019s projected salary (earlier months without a pay run here are taken at the same salary). Leave empty to use it.`} className="sm:col-span-4">
            <Input id="l-tds" name="tds" inputMode="decimal" className="tabular" defaultValue={line.inputs.tds ?? ""} placeholder={line.tdsSuggested} />
          </FormField>
          {components.map((c) => (
            <FormField key={c.id} label={c.name} htmlFor={`l-${c.id}`} hint={c.kind === "DEDUCTION" ? "Deducted" : undefined} className="sm:col-span-2">
              <Input id={`l-${c.id}`} name={`var:${c.id}`} inputMode="decimal" className="tabular" defaultValue={line.inputs.variable?.[c.id] ?? ""} />
            </FormField>
          ))}
          <div className="flex flex-wrap items-center gap-3 sm:col-span-6">
            <SubmitButton>Save and work out</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/payroll/${runId}`}>Cancel</Link>
            </Button>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}

export function DraftActions({ workspaceId, runId, label, defaultDate, minDate, maxDate, canPost, total }: { workspaceId: string; runId: string; label: string; defaultDate: string; minDate: string; maxDate: string; canPost: boolean; total: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Post the salaries</CardTitle>
        <CardDescription>Books {label}&apos;s salaries and employer contributions, and what is now owed to employees, EPFO, ESIC and the government.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {canPost ? (
          <ActionForm customMessage action={postRunAction.bind(null, workspaceId, runId)} className="space-y-3">
            <FormField label="Posting date" htmlFor="post-date" required hint="Usually the last day of the month.">
              <Input id="post-date" name="date" type="date" required min={minDate} max={maxDate} defaultValue={defaultDate} />
            </FormField>
            <SubmitButton>Post {total}</SubmitButton>
            <ActionMessage />
          </ActionForm>
        ) : (
          <p className="text-sm text-muted-foreground">Posting also needs permission to create transactions.</p>
        )}
        <div className="flex flex-wrap gap-2 border-t pt-4">
          <ActionForm customMessage action={recalculateAction.bind(null, workspaceId, runId)} className="flex flex-wrap items-center gap-2">
            <SubmitButton variant="outline" size="sm">
              <Calculator /> Work out again
            </SubmitButton>
            <ActionMessage />
          </ActionForm>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm" className="text-expense">
                <Trash2 /> Delete
              </Button>
            </DialogTrigger>
            <DialogContent title={`Delete the ${label} pay run?`} description="Nothing has been posted from it. What was entered for the month is lost.">
              <ActionForm customMessage action={deleteRunAction.bind(null, workspaceId, runId)}>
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
        </div>
      </CardContent>
    </Card>
  );
}

type Head = { head: string; label: string; left: string };

export function PaymentForm({ workspaceId, runId, heads, accounts, today, minDate, currency }: { workspaceId: string; runId: string; heads: Head[]; accounts: { id: string; name: string }[]; today: string; minDate: string; currency: string }) {
  const open = heads.filter((h) => Number(h.left) > 0);
  const [head, setHead] = React.useState(open[0]?.head ?? "");
  const [version, setVersion] = React.useState(0);
  const current = open.find((h) => h.head === head) ?? open[0];
  if (!current) return <p className="text-sm text-muted-foreground">Everything for this month is paid.</p>;
  return (
    <ActionForm customMessage action={paymentAction.bind(null, workspaceId, runId)} className="grid gap-3 sm:grid-cols-2">
      <FormField label="Paying" htmlFor="pay-head" required>
        <NativeSelect id="pay-head" name="head" value={current.head} onChange={(e) => (setHead(e.target.value), setVersion((n) => n + 1))}>
          {open.map((h) => (
            <option key={h.head} value={h.head}>
              {h.label} ({formatMoney(h.left, currency, { decimals: true })} left)
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="From" htmlFor="pay-account" required>
        <NativeSelect id="pay-account" name="accountId" required defaultValue={accounts[0]?.id}>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="Amount" htmlFor="pay-amount" required>
        <Input key={`${current.head}-${current.left}-${version}`} id="pay-amount" name="amount" required inputMode="decimal" className="tabular" defaultValue={current.left} />
      </FormField>
      <FormField label="Date" htmlFor="pay-date" required>
        <Input id="pay-date" name="date" type="date" required min={minDate} max={today} defaultValue={today} />
      </FormField>
      {current.head === "TDS" ? (
        <>
          <FormField label="BSR code" htmlFor="pay-bsr" required hint="7 digits, on the challan.">
            <Input id="pay-bsr" name="bsr" required inputMode="numeric" pattern="\d{7}" maxLength={7} className="font-mono" />
          </FormField>
          <FormField label="Challan serial no." htmlFor="pay-serial" required hint="5 digits. Both go into the quarterly TDS return.">
            <Input id="pay-serial" name="serial" required inputMode="numeric" pattern="\d{5}" maxLength={5} className="font-mono" />
          </FormField>
        </>
      ) : (
        <FormField label="Reference" htmlFor="pay-ref" hint="Challan or UTR number." className="sm:col-span-2">
          <Input id="pay-ref" name="reference" maxLength={60} />
        </FormField>
      )}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <SubmitButton>Record payment</SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
