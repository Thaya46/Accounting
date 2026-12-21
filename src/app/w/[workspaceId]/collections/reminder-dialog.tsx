"use client";

import * as React from "react";
import { Send } from "lucide-react";
import type { OverdueCustomer } from "@/lib/accounting/reminders";
import { formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton, useActionResult } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, Textarea } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import { sendReminderAction } from "./actions";

export function ReminderDialog({ workspaceId, customer: c, currency }: { workspaceId: string; customer: OverdueCustomer; currency: string }) {
  const [open, setOpen] = React.useState(false);
  const recent = c.lastReminder && c.lastReminder.status !== "FAILED" && Date.now() - new Date(c.lastReminder.at).getTime() < 86_400_000;
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant={recent ? "outline" : "default"}>
          <Send /> Remind
        </Button>
      </DialogTrigger>
      <DialogContent title={`Payment reminder to ${c.name}`} description={`${c.bills.length} overdue ${c.bills.length === 1 ? "invoice" : "invoices"}, ${money(c.overdue)} in all. The email lists each one with its due date.`}>
        <ActionForm customMessage action={sendReminderAction.bind(null, workspaceId, c.accountId)} className="space-y-4">
          <FormField label="Send to" htmlFor={`rm-to-${c.accountId}`} required hint={c.email ? undefined : "Saved to their ledger once sent."}>
            <Input id={`rm-to-${c.accountId}`} name="to" type="email" required maxLength={160} defaultValue={c.email ?? ""} />
          </FormField>
          <FormField label="Note" htmlFor={`rm-note-${c.accountId}`} hint="Added above the list of bills.">
            <Textarea id={`rm-note-${c.accountId}`} name="note" maxLength={1000} rows={3} placeholder="e.g. Please arrange the payment by the end of this week." />
          </FormField>
          {recent && (
            <label className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
              <input type="checkbox" name="again" className="mt-0.5 size-4 accent-[var(--primary)]" />
              <span>Send again: they were reminded in the last 24 hours.</span>
            </label>
          )}
          <ActionMessage />
          <Footer close={() => setOpen(false)} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function Footer({ close }: { close: () => void }) {
  const { result } = useActionResult();
  return (
    <DialogFooter>
      {result?.ok ? (
        <Button type="button" onClick={close}>
          Done
        </Button>
      ) : (
        <>
          <Button type="button" variant="ghost" onClick={close}>
            Close
          </Button>
          <SubmitButton>
            <Send /> Send the reminder
          </SubmitButton>
        </>
      )}
    </DialogFooter>
  );
}
