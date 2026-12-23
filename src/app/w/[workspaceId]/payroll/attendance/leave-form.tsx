"use client";

import * as React from "react";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { recordLeaveAction } from "../attendance-actions";

const box = "mt-0.5 size-4 accent-[var(--primary)]";

/** Leave, or absence, over a range of days. */
export function LeaveForm({ workspaceId, employees, types, defaultDate }: { workspaceId: string; employees: { id: string; name: string; code: string }[]; types: { id: string; name: string; countOffs: boolean }[]; defaultDate: string }) {
  const [what, setWhat] = React.useState(types[0]?.id ?? "ABSENT");
  const [from, setFrom] = React.useState(defaultDate);
  const [to, setTo] = React.useState("");
  const [offs, setOffs] = React.useState<boolean | null>(null);
  const type = types.find((t) => t.id === what);
  const oneDay = !to || to === from;
  return (
    <ActionForm customMessage action={recordLeaveAction.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-6">
      <FormField label="Employee" htmlFor="lv-who" required className="sm:col-span-3">
        <NativeSelect id="lv-who" name="employeeId" required>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name} ({e.code})
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="What" htmlFor="lv-what" required className="sm:col-span-3">
        <NativeSelect id="lv-what" name="what" value={what} onChange={(e) => (setWhat(e.target.value), setOffs(null))}>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
          <option value="ABSENT">Absent, without pay</option>
          <option value="PRESENT">Back at work (clears those days)</option>
        </NativeSelect>
      </FormField>
      <FormField label="First day" htmlFor="lv-from" required className="sm:col-span-2">
        <Input id="lv-from" name="from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
      </FormField>
      <FormField label="Last day" htmlFor="lv-to" hint="Empty for one day." className="sm:col-span-2">
        <Input id="lv-to" name="to" type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} />
      </FormField>
      <FormField label="Note" htmlFor="lv-note" className="sm:col-span-2">
        <Input id="lv-note" name="note" maxLength={200} />
      </FormField>
      {what !== "PRESENT" && (
        <>
          <label className={`flex items-start gap-2 text-sm sm:col-span-2 ${oneDay ? "" : "opacity-50"}`}>
            <input type="checkbox" name="half" disabled={!oneDay} className={box} />
            <span>Half a day</span>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-4">
            <input type="checkbox" name="countOffs" checked={offs ?? type?.countOffs ?? false} onChange={(e) => setOffs(e.target.checked)} className={box} />
            <span>Count weekly offs and holidays in between too</span>
          </label>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-6">
        <SubmitButton>Record</SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
