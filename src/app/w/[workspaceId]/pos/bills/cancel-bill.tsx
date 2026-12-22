"use client";

import * as React from "react";
import { Ban } from "lucide-react";
import { ActionForm, ActionMessage, SubmitButton, useActionResult } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/overlay";
import { cancelBillAction } from "../actions";

/** Cancels a counter bill: its payments and its invoice are reversed together. */
export function CancelBill({ workspaceId, id, number, total }: { workspaceId: string; id: string; number: string; total: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Cancel bill ${number}`} title="Cancel this bill">
          <Ban />
        </Button>
      </DialogTrigger>
      <DialogContent title={`Cancel bill ${number}?`} description={`Its ${total} of payments are reversed out of the cash, card and UPI ledgers, the invoice is reversed, and the goods go back into stock. The bill stays on the list, marked cancelled.`}>
        <ActionForm customMessage action={cancelBillAction.bind(null, workspaceId, id)} className="space-y-4">
          <FormField label="Why" htmlFor={`cancel-${id}`} required>
            <Input id={`cancel-${id}`} name="reason" required maxLength={200} placeholder="e.g. Customer changed their mind" />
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
        Keep the bill
      </Button>
      <SubmitButton variant="destructive">Cancel the bill</SubmitButton>
    </DialogFooter>
  );
}
