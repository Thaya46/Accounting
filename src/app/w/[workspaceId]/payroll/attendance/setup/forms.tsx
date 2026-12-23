"use client";

import * as React from "react";
import Link from "next/link";
import type { LeaveTypeView } from "@/lib/accounting/attendance";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { addHolidaysAction, saveCalendarAction, saveLeaveTypeAction } from "../../attendance-actions";

const box = "mt-0.5 size-4 accent-[var(--primary)]";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function CalendarForm({ workspaceId, weekdays, values, today }: { workspaceId: string; weekdays: string[]; values: { weeklyOffs: number[]; altSaturdays: boolean; leaveYearStart: number; leaveFrom: string }; today: string }) {
  const [offs, setOffs] = React.useState(values.weeklyOffs);
  return (
    <ActionForm customMessage action={saveCalendarAction.bind(null, workspaceId)} className="space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Weekly offs</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {weekdays.map((d, i) => (
            <label key={d} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="weeklyOffs" value={i} checked={offs.includes(i)} onChange={(e) => setOffs((p) => (e.target.checked ? [...p, i] : p.filter((x) => x !== i)))} className="size-4 accent-[var(--primary)]" /> {d}
            </label>
          ))}
        </div>
        <label className={`mt-3 flex items-start gap-2 text-sm ${offs.includes(6) ? "opacity-50" : ""}`}>
          <input type="checkbox" name="altSaturdays" defaultChecked={values.altSaturdays} disabled={offs.includes(6)} className={box} />
          <span>Second and fourth Saturdays are off</span>
        </label>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Leave year starts in" htmlFor="cal-year" hint="The labour code counts from January.">
          <NativeSelect key={values.leaveYearStart} id="cal-year" name="leaveYearStart" defaultValue={values.leaveYearStart}>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField label="Balances kept here from" htmlFor="cal-from" required hint="Opening balances are as on this day.">
          <Input key={values.leaveFrom} id="cal-from" name="leaveFrom" type="date" required max={today} defaultValue={values.leaveFrom} />
        </FormField>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Save</SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}

export function HolidaysForm({ workspaceId, year }: { workspaceId: string; year: number }) {
  return (
    <ActionForm customMessage action={addHolidaysAction.bind(null, workspaceId)} className="space-y-3">
      <FormField label="Add holidays" htmlFor="hol" hint="One to a line: the date, then the name. Paste a whole year's list if you have one.">
        <Textarea id="hol" name="holidays" required rows={4} placeholder={`26/01/${year} Republic Day\n15/08/${year} Independence Day`} />
      </FormField>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="outline">Add</SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}

export function LeaveTypeForm({ workspaceId, value: v }: { workspaceId: string; value: LeaveTypeView | null }) {
  const [accrual, setAccrual] = React.useState<string>(v?.accrual ?? "YEARLY");
  const [paid, setPaid] = React.useState(v?.paid ?? true);
  const keeps = accrual !== "NONE";
  const num = { inputMode: "decimal" as const, className: "tabular", autoComplete: "off" };
  return (
    <Card className="mb-6 border-primary/40">
      <CardHeader>
        <CardTitle>{v ? v.name : "Add a kind of leave"}</CardTitle>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={saveLeaveTypeAction.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-6">
          {v && <input type="hidden" name="id" value={v.id} />}
          <FormField label="Name" htmlFor="lt-name" required className="sm:col-span-3">
            <Input id="lt-name" name="name" required minLength={2} maxLength={60} defaultValue={v?.name} />
          </FormField>
          <FormField label="Code" htmlFor="lt-code" required hint="Shown on the month sheet." className="sm:col-span-1">
            <Input id="lt-code" name="code" required pattern="[A-Za-z]{1,6}" maxLength={6} className="font-mono uppercase" defaultValue={v?.code} />
          </FormField>
          <FormField label="Pay" htmlFor="lt-paid" className="sm:col-span-2">
            <NativeSelect id="lt-paid" name="paid" value={paid ? "yes" : "no"} onChange={(e) => setPaid(e.target.value === "yes")}>
              <option value="yes">Paid</option>
              <option value="no">Without pay</option>
            </NativeSelect>
          </FormField>
          <FormField label="How it is earned" htmlFor="lt-accrual" className="sm:col-span-3">
            <NativeSelect id="lt-accrual" name="accrual" value={accrual} onChange={(e) => setAccrual(e.target.value)}>
              <option value="WORKED">By days worked</option>
              <option value="YEARLY">All at the start of the year</option>
              <option value="MONTHLY">A twelfth each month</option>
              <option value="NONE">No balance: just record it</option>
            </NativeSelect>
          </FormField>
          {accrual === "WORKED" ? (
            <>
              <FormField label="One day for every" htmlFor="lt-per" required hint="Days worked." className="sm:col-span-1">
                <Input id="lt-per" name="workedPer" required inputMode="numeric" className="tabular" defaultValue={v?.workedPer ?? 20} />
              </FormField>
              <FormField label="After working" htmlFor="lt-min" required hint="Days in the year; less for joiners." className="sm:col-span-2">
                <Input id="lt-min" name="minWorked" required inputMode="numeric" className="tabular" defaultValue={v?.minWorked ?? 180} />
              </FormField>
            </>
          ) : (
            keeps && (
              <FormField label="Days a year" htmlFor="lt-days" required className="sm:col-span-3">
                <Input id="lt-days" name="days" required {...num} defaultValue={v?.days || ""} />
              </FormField>
            )
          )}
          {keeps && (
            <FormField label="Days carried into the next year" htmlFor="lt-carry" hint="0: none. Empty: all of them." className="sm:col-span-3">
              <Input id="lt-carry" name="carryLimit" {...num} defaultValue={v ? v.carryLimit ?? "" : 0} />
            </FormField>
          )}
          <div className="space-y-3 sm:col-span-6">
            {keeps && paid && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="encashable" defaultChecked={v?.encashable ?? false} className={box} />
                <span>Unused days can be paid out</span>
              </label>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="countOffs" defaultChecked={v?.countOffs ?? false} className={box} />
              <span>
                Runs across weekly offs and holidays
                <span className="block text-xs text-muted-foreground">Like maternity leave, counted in weeks.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="isActive" defaultChecked={v?.isActive ?? true} className={box} />
              <span>In use</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-6">
            <SubmitButton>Save</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/payroll/attendance/setup`}>Cancel</Link>
            </Button>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
