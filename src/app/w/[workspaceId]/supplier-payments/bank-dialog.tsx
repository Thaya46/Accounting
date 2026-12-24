"use client";

import * as React from "react";
import { toast } from "sonner";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/overlay";
import { saveBankAction } from "./actions";

export type BankSupplier = { id: string; name: string; bank: { last4: string; ifsc: string; name: string | null; holder: string } | null };

/** A supplier's bank account: added or changed without leaving the page. */
export function BankDialog({ workspaceId, supplier, onClose }: { workspaceId: string; supplier: BankSupplier | null; onClose: () => void }) {
  const b = supplier?.bank;
  return (
    <Dialog open={Boolean(supplier)} onOpenChange={(o) => !o && onClose()}>
      {supplier && (
        <DialogContent title={`Bank account of ${supplier.name}`} description="Copy it from the supplier's invoice or a cancelled cheque. If they asked for a change by email or message, call them first on a number you already know.">
          <ActionForm
            customMessage
            action={async (previous, data) => {
              const result = await saveBankAction(workspaceId, supplier.id, previous, data);
              if (result?.ok) {
                toast.success(result.message);
                onClose();
              }
              return result;
            }}
            className="grid gap-4 sm:grid-cols-2"
          >
            <FormField label="Name on the account" htmlFor="sb-holder" required className="sm:col-span-2">
              <Input id="sb-holder" name="holderName" required minLength={2} maxLength={120} defaultValue={b?.holder ?? supplier.name} autoComplete="off" />
            </FormField>
            <FormField label="Account number" htmlFor="sb-number" required={!b} hint={b ? "Leave empty to keep the one saved." : "Kept encrypted. Only the last digits are shown."} className="sm:col-span-2">
              <Input id="sb-number" name="number" required={!b} maxLength={40} className="font-mono" autoComplete="off" placeholder={b ? `•••• ${b.last4}` : undefined} />
            </FormField>
            <FormField label="IFSC" htmlFor="sb-ifsc" required>
              <Input id="sb-ifsc" name="ifsc" required maxLength={11} className="font-mono uppercase" defaultValue={b?.ifsc} autoComplete="off" />
            </FormField>
            <FormField label="Bank" htmlFor="sb-bank">
              <Input id="sb-bank" name="bankName" maxLength={80} defaultValue={b?.name ?? ""} autoComplete="off" />
            </FormField>
            <ActionMessage />
            <DialogFooter className="sm:col-span-2">
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancel
                </Button>
              </DialogClose>
              <SubmitButton>Save</SubmitButton>
            </DialogFooter>
          </ActionForm>
        </DialogContent>
      )}
    </Dialog>
  );
}
