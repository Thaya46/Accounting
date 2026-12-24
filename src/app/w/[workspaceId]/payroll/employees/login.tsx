"use client";

import * as React from "react";
import Link from "next/link";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import type { LoginState } from "@/lib/accounting/staff";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { ConfirmButton } from "@/components/ui/ask-first";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/overlay";
import { giveLoginAction, removeLoginAction } from "../staff-actions";

const STATE = { ACTIVE: { label: "Signs in", badge: "success" }, INVITED: { label: "Invited", badge: "info" }, CLOSED: { label: "Closed", badge: "muted" } } as const;

/** One employee's login on the Employees list: what it is, or a button to give them one. */
export function EmployeeLogin({ workspaceId, employee, login, canInvite }: { workspaceId: string; employee: { id: string; name: string; email: string | null }; login: LoginState | null; canInvite: boolean }) {
  const [open, setOpen] = React.useState(false);
  if (login) {
    return (
      <div className="space-y-0.5">
        <Badge variant={STATE[login.state].badge}>{STATE[login.state].label}</Badge>
        <span className="block break-all text-xs text-muted-foreground">{login.email}</span>
        <div className="-ml-3">
          <ConfirmButton
            action={removeLoginAction.bind(null, workspaceId, employee.id)} label="Remove" title={`Remove ${employee.name}'s login?`}
            description={`${login.email} no longer sees ${employee.name}'s payslips, leave and claims. Nothing that was recorded is removed.`} submit="Remove the login"
          />
        </div>
      </div>
    );
  }
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <KeyRound /> Give a login
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={`A login for ${employee.name}`} description="They see only their own payslips, ask for leave and claim expenses.">
          <ActionForm
            customMessage
            action={async (previous, data) => {
              const result = await giveLoginAction(workspaceId, employee.id, previous, data);
              if (result?.ok) {
                toast.success(result.message, { duration: 8000 });
                setOpen(false);
              }
              return result;
            }}
            className="space-y-4"
          >
            <FormField
              label="Their email" htmlFor="gl-email" required
              hint={canInvite ? "They get an invitation to choose a password. If they already sign in here, that login is linked." : "Use the email they already sign in here with. To invite someone new, ask a Workspace Admin."}
            >
              <Input id="gl-email" name="email" type="email" required maxLength={160} defaultValue={employee.email ?? ""} />
            </FormField>
            <p className="text-sm text-muted-foreground">
              Check the address: whoever has it sees {employee.name}&apos;s salary. What else a person can do here is set in{" "}
              <Link href={`/w/${workspaceId}/users`} className="text-primary underline">Users &amp; Roles</Link>.
            </p>
            <ActionMessage />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Close
                </Button>
              </DialogClose>
              <SubmitButton>Give the login</SubmitButton>
            </DialogFooter>
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
