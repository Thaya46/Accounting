"use client";

import type { ActionResult } from "@/lib/action-result";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import type { ButtonProps } from "@/components/ui/button";

/** One small button that runs an action, with its message beside it. */
export function InlineAction({ action, children, variant = "ghost", className }: { action: (previous: ActionResult, data: FormData) => Promise<ActionResult>; children: React.ReactNode; variant?: ButtonProps["variant"]; className?: string }) {
  return (
    <ActionForm customMessage action={action} className="flex flex-wrap items-center gap-2">
      <SubmitButton variant={variant} size="sm" className={className}>
        {children}
      </SubmitButton>
      <ActionMessage />
    </ActionForm>
  );
}
