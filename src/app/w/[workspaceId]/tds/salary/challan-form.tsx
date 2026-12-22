"use client";

import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { Input } from "@/components/ui/input";
import { setSalaryChallanAction } from "../../payroll/actions";

/** BSR code and serial for a salary TDS deposit recorded without them. */
export function SalaryChallanForm({ workspaceId, paymentId }: { workspaceId: string; paymentId: string }) {
  return (
    <ActionForm action={setSalaryChallanAction.bind(null, workspaceId, paymentId)} className="flex flex-wrap items-start gap-2">
      <Input name="bsr" aria-label="BSR code" placeholder="BSR code" inputMode="numeric" pattern="\d{7}" maxLength={7} required className="w-28 font-mono" />
      <Input name="serial" aria-label="Challan serial number" placeholder="Serial no" inputMode="numeric" pattern="\d{5}" maxLength={5} required className="w-24 font-mono" />
      <SubmitButton size="sm">Save</SubmitButton>
    </ActionForm>
  );
}
