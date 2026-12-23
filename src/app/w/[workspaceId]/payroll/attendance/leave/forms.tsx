"use client";

import * as React from "react";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { adjustLeaveAction, encashAction, saveOpeningsAction } from "../../attendance-actions";

type Type = { id: string; name: string };
const num = { inputMode: "decimal" as const, className: "tabular", autoComplete: "off" };

export function OpeningsForm({ workspaceId, employeeId, types, values }: { workspaceId: string; employeeId: string; types: Type[]; values: Record<string, number> }) {
  return (
    <ActionForm customMessage action={saveOpeningsAction.bind(null, workspaceId, employeeId)} className="grid gap-3 sm:grid-cols-3">
      {types.map((t) => (
        <FormField key={`${t.id}${values[t.id] ?? ""}`} label={t.name} htmlFor={`open-${t.id}`}>
          <Input id={`open-${t.id}`} name={`open:${t.id}`} {...num} placeholder="0" defaultValue={values[t.id] ?? ""} />
        </FormField>
      ))}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
        <SubmitButton size="sm" variant="outline">
          Save opening balances
        </SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}

export function AdjustForm({ workspaceId, employeeId, types, today }: { workspaceId: string; employeeId: string; types: Type[]; today: string }) {
  return (
    <ActionForm customMessage action={adjustLeaveAction.bind(null, workspaceId, employeeId)} className="grid gap-3 sm:grid-cols-3">
      <FormField label="Leave" htmlFor="adj-type" required>
        <NativeSelect id="adj-type" name="leaveTypeId">
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="Days" htmlFor="adj-days" required hint="-1 takes a day off.">
        <Input id="adj-days" name="days" required {...num} placeholder="1" />
      </FormField>
      <FormField label="On" htmlFor="adj-date" required>
        <Input id="adj-date" name="date" type="date" required defaultValue={today} />
      </FormField>
      <FormField label="Why" htmlFor="adj-note" required className="sm:col-span-3">
        <Input id="adj-note" name="note" required minLength={3} maxLength={200} />
      </FormField>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
        <SubmitButton size="sm" variant="outline">
          Save the change
        </SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}

export function EncashForm({ workspaceId, employeeId, types, today, month, minDate }: { workspaceId: string; employeeId: string; types: (Type & { balance: number; over: number })[]; today: string; month: string; minDate: string }) {
  const [id, setId] = React.useState(types[0].id);
  const type = types.find((t) => t.id === id) ?? types[0];
  return (
    <ActionForm customMessage action={encashAction.bind(null, workspaceId, employeeId)} className="grid gap-3 sm:grid-cols-2">
      <FormField label="Leave" htmlFor="enc-type" required>
        <NativeSelect id="enc-type" name="leaveTypeId" value={id} onChange={(e) => setId(e.target.value)}>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.balance} left)
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="Days to pay out" htmlFor="enc-days" required hint={type.over > 0 ? `${type.over} are over what carries forward.` : undefined}>
        <Input key={type.id} id="enc-days" name="days" required {...num} defaultValue={type.over > 0 ? type.over : ""} />
      </FormField>
      <FormField label="Taken off the balance on" htmlFor="enc-date" required>
        <Input id="enc-date" name="date" type="date" required min={minDate} max={today} defaultValue={today} />
      </FormField>
      <FormField label="Paid with the salaries of" htmlFor="enc-month" required>
        <Input id="enc-month" name="month" type="month" required min={today.slice(0, 7)} defaultValue={month} />
      </FormField>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <SubmitButton size="sm" variant="outline">
          Pay out
        </SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
