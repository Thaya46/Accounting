"use client";

import * as React from "react";
import { Mail } from "lucide-react";
import { ActionForm, ActionMessage, SubmitButton, useActionResult } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input, Textarea } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import type { ActionResult } from "@/lib/action-result";

/** Emails the party a link to view and print this invoice, note, receipt, payment advice, quotation or order. */
export function EmailDocument({ action, label, party, email, size }: { action: (previous: ActionResult, data: FormData) => Promise<ActionResult>; label: string; party: string; email: string | null; size?: "sm" }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size={size}>
          <Mail /> Email {label.toLowerCase()}
        </Button>
      </DialogTrigger>
      <DialogContent title={`Email the ${label.toLowerCase()} to ${party}`} description={`They get a link to view, print or save it as a PDF. The link works for 90 days, and stops working if this ${label.toLowerCase()} is cancelled.`}>
        <ActionForm customMessage action={action} className="space-y-4">
          <FormField label="To" htmlFor="doc-to" required hint={email ? undefined : `Saved on ${party}'s ledger for next time.`}>
            <Input id="doc-to" name="to" type="email" required maxLength={160} defaultValue={email ?? ""} autoComplete="off" />
          </FormField>
          <FormField label="Message" htmlFor="doc-note" hint="Optional. Added above the link.">
            <Textarea id="doc-note" name="note" maxLength={1000} rows={3} />
          </FormField>
          <ActionMessage />
          <Footer close={() => setOpen(false)} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function Footer({ close }: { close: () => void }) {
  const { result } = useActionResult();
  if (result?.ok)
    return (
      <DialogFooter>
        <Button type="button" onClick={close}>
          Done
        </Button>
      </DialogFooter>
    );
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" onClick={close}>
        Cancel
      </Button>
      <SubmitButton>
        <Mail /> Send
      </SubmitButton>
    </DialogFooter>
  );
}
