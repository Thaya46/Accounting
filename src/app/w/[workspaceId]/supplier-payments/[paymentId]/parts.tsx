"use client";

import * as React from "react";
import Link from "next/link";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";
import { addDays } from "@/lib/dates";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/overlay";
import { makeFileAction } from "../actions";

type Action = (previous: ActionResult, data: FormData) => Promise<ActionResult>;

/** A button that asks for a reason (and a date, when it matters) before it acts. */
export function ReasonButton({ action, label, title, description, submit, date, hidden, name = "reason", variant = "ghost", icon }: {
  action: Action; label: string; title: string; description: string; submit: string; date?: { label: string; today: string }; hidden?: string; name?: string; variant?: "ghost" | "outline"; icon?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  return (
    <>
      <Button type="button" size="sm" variant={variant} className="text-expense hover:text-expense" onClick={() => setOpen(true)}>
        {icon} {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={title} description={description}>
          <ActionForm
            customMessage
            action={async (previous, data) => {
              const result = await action(previous, data);
              if (result?.ok) {
                toast.success(result.message);
                setOpen(false);
              }
              return result;
            }}
            className="space-y-4"
          >
            {hidden && <input type="hidden" name="date" value={hidden} />}
            {date && (
              <FormField label={date.label} htmlFor={`${id}-date`} required>
                <Input id={`${id}-date`} name="date" type="date" required max={date.today} defaultValue={date.today} />
              </FormField>
            )}
            <FormField label="Reason" htmlFor={`${id}-reason`} required>
              <Textarea id={`${id}-reason`} name={name} required minLength={3} maxLength={200} rows={2} />
            </FormField>
            <ActionMessage />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Close
                </Button>
              </DialogClose>
              <SubmitButton variant="destructive">{submit}</SubmitButton>
            </DialogFooter>
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** For a click that can't be taken back: says what it does and asks once more. */
export function ConfirmButton({ action, label, title, description, submit }: { action: Action; label: string; title: string; description: string; submit: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={title} description={description}>
          <ActionForm
            customMessage
            action={async (previous, data) => {
              const result = await action(previous, data);
              if (result?.ok) {
                toast.success(result.message);
                setOpen(false);
              }
              return result;
            }}
            className="space-y-4"
          >
            <ActionMessage />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Close
                </Button>
              </DialogClose>
              <SubmitButton variant="destructive">{submit}</SubmitButton>
            </DialogFooter>
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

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
