"use client";

import * as React from "react";
import Link from "next/link";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import type { ActionResult } from "@/lib/action-result";
import { addDays } from "@/lib/dates";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { ReasonButton } from "@/components/ui/ask-first";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { makeFileAction } from "../actions";

type Action = (previous: ActionResult, data: FormData) => Promise<ActionResult>;

/** Approve or reject every payment that waits, together. */
export function Decide({ approve, reject, approveBlocked, rejectBlocked, label }: { approve: Action; reject: Action; approveBlocked: string | null; rejectBlocked: string | null; label: string }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-start gap-2">
        {!approveBlocked && (
          <ActionForm customMessage action={approve} className="flex flex-wrap items-center gap-2">
            <SubmitButton size="sm" variant="success">
              <ThumbsUp /> {label}
            </SubmitButton>
            <ActionMessage />
          </ActionForm>
        )}
        {!rejectBlocked && <ReasonButton action={reject} name="comment" label="Reject all" variant="outline" icon={<ThumbsDown />} title="Reject these payments" description="Nothing is paid, and the bills can be put into a new payment." submit="Reject" />}
      </div>
      {approveBlocked && <p className="text-sm">{approveBlocked}</p>}
    </div>
  );
}

export function FileForm({ workspaceId, id, layouts, layout, date, today, canManage }: { workspaceId: string; id: string; layouts: { key: string; name: string; note: string }[]; layout: string | null; date: string; today: string; canManage: boolean }) {
  const [key, setKey] = React.useState(layouts.some((l) => l.key === layout) ? layout! : "general");
  return (
    <ActionForm customMessage action={makeFileAction.bind(null, workspaceId, id)} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="File layout"
          htmlFor="sf-layout"
          required
          hint={
            <>
              {layouts.find((l) => l.key === key)?.note}{" "}
              {canManage && (
                <Link href={`/w/${workspaceId}/supplier-payments/layouts`} className="text-primary underline">
                  Add your bank&apos;s layout
                </Link>
              )}
            </>
          }
        >
          <NativeSelect id="sf-layout" name="layout" value={key} onChange={(e) => setKey(e.target.value)}>
            {layouts.map((l) => (
              <option key={l.key} value={l.key}>
                {l.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField label="Payment date in the file" htmlFor="sf-date" required hint="The day the bank should pay.">
          <Input id="sf-date" name="payDate" type="date" required min={today} max={addDays(today, 60)} defaultValue={date} />
        </FormField>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>Make the file</SubmitButton>
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
