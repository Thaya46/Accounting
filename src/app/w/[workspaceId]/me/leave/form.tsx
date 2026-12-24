"use client";

import * as React from "react";
import { daysBetween, offDay } from "@/lib/accounting/leave-rules";
import type { MyLeave } from "@/lib/accounting/leave-requests";
import { ActionForm, ActionMessage, SubmitButton, useActionResult } from "@/components/ui/action-form";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { askLeaveAction } from "../actions";

const n = (v: number) => String(Math.round(v * 10) / 10);

function Fields({ leave }: { leave: MyLeave }) {
  const { result } = useActionResult();
  const start = { type: leave.types[0]?.id ?? "", from: "", to: "", half: false };
  const [v, setV] = React.useState(start);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (result?.ok) setV({ ...start, type: v.type }); }, [result]);
  const type = leave.types.find((t) => t.id === v.type);
  const holidays = React.useMemo(() => new Map(leave.calendar.holidays.map((h) => [h.date, h.name])), [leave.calendar.holidays]);
  const to = v.to || v.from;
  const one = !v.to || v.to === v.from;
  const span = v.from && to >= v.from && to <= leave.latest ? daysBetween(v.from, to) : [];
  const counted = type?.countOffs ? span : span.filter((d) => !offDay(d, { ...leave.calendar, holidays }));
  const days = counted.length * (v.half && one ? 0.5 : 1);
  const left = type?.tracked ? type.balance - type.waiting - days : null;

  return (
    <>
      <FormField label="Kind of leave" htmlFor="al-type" required>
        <NativeSelect id="al-type" name="leaveTypeId" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })}>
          {leave.types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.tracked ? ` (${n(t.balance)} left)` : t.paid ? "" : " (not paid)"}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="First day" htmlFor="al-from" required>
          <Input id="al-from" name="from" type="date" required min={leave.earliest} max={leave.latest} value={v.from} onChange={(e) => setV({ ...v, from: e.target.value, to: v.to && v.to < e.target.value ? e.target.value : v.to })} />
        </FormField>
        <FormField label="Last day" htmlFor="al-to" hint="Leave empty for one day.">
          <Input id="al-to" name="to" type="date" min={v.from || leave.earliest} max={leave.latest} value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} />
        </FormField>
      </div>
      {one && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="half" checked={v.half} onChange={(e) => setV({ ...v, half: e.target.checked })} className="h-4 w-4 accent-[var(--primary)]" /> Only half the day
        </label>
      )}
      <FormField label="Reason" htmlFor="al-note" hint="Optional. Whoever approves it reads this.">
        <Textarea id="al-note" name="note" rows={2} maxLength={200} />
      </FormField>
      {span.length > 0 && (
        <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm" aria-live="polite">
          {days === 0 ? (
            "Those days are all weekly offs or holidays, so no leave is needed."
          ) : (
            <>
              <span className="font-semibold">{days === 0.5 ? "Half a day" : `${n(days)} ${days === 1 ? "day" : "days"}`} of leave.</span>
              {counted.length < span.length && ` ${span.length - counted.length} ${span.length - counted.length === 1 ? "day is a weekly off or holiday and doesn't" : "days are weekly offs or holidays and don't"} count.`}
              {left !== null && (left >= 0 ? ` You'd have ${n(left)} left.` : ` That is ${n(-left)} more than you have. You can still ask.`)}
              {type && !type.paid && " These days are not paid."}
            </>
          )}
        </p>
      )}
    </>
  );
}

export function AskLeave({ workspaceId, leave }: { workspaceId: string; leave: MyLeave }) {
  return (
    <ActionForm customMessage action={askLeaveAction.bind(null, workspaceId)} className="space-y-4">
      <Fields leave={leave} />
      <ActionMessage />
      <SubmitButton className="w-full sm:w-auto">Ask for this leave</SubmitButton>
    </ActionForm>
  );
}
