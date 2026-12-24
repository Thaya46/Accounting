"use client";

import * as React from "react";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { savePayingAccountAction } from "@/app/w/[workspaceId]/payroll/bank-actions";

type Details = { last4: string; ifsc: string } | null;

/** The account number and IFSC of one of your own bank accounts, for the files made for the bank. Kept encrypted; the last digits are shown. */
export function PayingAccount({ workspaceId, account, canChange = true }: { workspaceId: string; account: { id: string; name: string; details: Details }; canChange?: boolean }) {
  const [changing, setChanging] = React.useState(false);
  const d = account.details;
  if (d && !changing)
    return (
      <p className="text-sm text-muted-foreground">
        Account ending {d.last4}, {d.ifsc}.{" "}
        {canChange && (
          <button type="button" onClick={() => setChanging(true)} className="text-primary underline">
            Change
          </button>
        )}
      </p>
    );
  if (!canChange) return <p className="text-sm text-warning">The account number of {account.name} isn&apos;t saved yet. Someone who manages accounts or payroll can add it here.</p>;
  return (
    <ActionForm
      customMessage
      action={async (previous, data) => {
        const result = await savePayingAccountAction(workspaceId, account.id, previous, data);
        if (result?.ok) setChanging(false);
        return result;
      }}
      className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2"
    >
      <p className="text-sm text-muted-foreground sm:col-span-2">Your account number goes into the file. It is kept encrypted and only its last digits are shown.</p>
      <FormField label="Your account number" htmlFor="bf-number" required={!d}>
        <Input id="bf-number" name="number" required={!d} maxLength={40} className="font-mono" autoComplete="off" placeholder={d ? `•••• ${d.last4}` : undefined} />
      </FormField>
      <FormField label="IFSC" htmlFor="bf-ifsc" required>
        <Input id="bf-ifsc" name="ifsc" required maxLength={11} className="font-mono uppercase" autoComplete="off" defaultValue={d?.ifsc} />
      </FormField>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <SubmitButton variant="outline">Save the account</SubmitButton>
        {changing && (
          <Button type="button" variant="ghost" onClick={() => setChanging(false)}>
            Cancel
          </Button>
        )}
        <ActionMessage />
      </div>
    </ActionForm>
  );
}
