"use client";

import * as React from "react";
import { toast } from "sonner";
import type { ActionResult } from "@/lib/action-result";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, Textarea } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/overlay";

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
