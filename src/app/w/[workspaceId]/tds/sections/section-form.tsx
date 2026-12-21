"use client";

import Link from "next/link";
import type { SectionView } from "@/lib/accounting/tds";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveSectionAction } from "../actions";

const rate = { type: "number", step: ".001", min: "0", max: "99.999", inputMode: "decimal" as const, className: "tabular", required: true };
const limit = { type: "number", step: ".01", min: "0", inputMode: "decimal" as const, className: "tabular", placeholder: "No limit" };

export function SectionForm({ workspaceId, section }: { workspaceId: string; section: SectionView | null }) {
  const s = section;
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>{s ? s.name : "Add a section"}</CardTitle>
        <CardDescription>Changes apply to bills and invoices entered from now on. Past entries keep the rate they were worked out with.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={saveSectionAction.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-6">
          {s && <input type="hidden" name="id" value={s.id} />}
          <FormField label="Kind" htmlFor="s-kind" className="sm:col-span-2">
            <NativeSelect id="s-kind" name="kind" defaultValue={s?.kind ?? "TDS"}>
              <option value="TDS">TDS: deducted on bills</option>
              <option value="TCS">TCS: collected on sales</option>
            </NativeSelect>
          </FormField>
          <FormField label="Name" htmlFor="s-name" required className="sm:col-span-4">
            <Input id="s-name" name="name" required minLength={2} maxLength={120} defaultValue={s?.name} placeholder="e.g. Contractors and sub-contractors" />
          </FormField>
          <FormField label="Section" htmlFor="s-section" required className="sm:col-span-2" hint="Under the Income-tax Act, 2025.">
            <Input id="s-section" name="section" required maxLength={40} defaultValue={s?.section ?? "393(1)"} />
          </FormField>
          <FormField label="Old section" htmlFor="s-old" className="sm:col-span-2" hint="e.g. 194C">
            <Input id="s-old" name="oldSection" maxLength={12} defaultValue={s?.oldSection ?? ""} />
          </FormField>
          <FormField label="Payment code" htmlFor="s-code" className="sm:col-span-2" hint="As on the challan and return.">
            <Input id="s-code" name="paymentCode" maxLength={8} className="font-mono uppercase" defaultValue={s?.paymentCode ?? ""} />
          </FormField>
          <FormField label="Rate for individuals and HUFs %" htmlFor="s-ri" required className="sm:col-span-2">
            <Input id="s-ri" name="rateIndividual" {...rate} defaultValue={s?.rateIndividual ?? ""} />
          </FormField>
          <FormField label="Rate for others %" htmlFor="s-ro" required className="sm:col-span-2">
            <Input id="s-ro" name="rateOther" {...rate} defaultValue={s?.rateOther ?? ""} />
          </FormField>
          <FormField label="Rate without PAN %" htmlFor="s-rn" required className="sm:col-span-2">
            <Input id="s-rn" name="rateNoPan" {...rate} defaultValue={s?.rateNoPan ?? "20"} />
          </FormField>
          <FormField label="Deduct when one bill is over" htmlFor="s-ts" className="sm:col-span-3">
            <Input id="s-ts" name="thresholdSingle" {...limit} defaultValue={s?.thresholdSingle ?? ""} />
          </FormField>
          <FormField label="Or when the year's total is over" htmlFor="s-ty" className="sm:col-span-3">
            <Input id="s-ty" name="thresholdYear" {...limit} defaultValue={s?.thresholdYear ?? ""} />
          </FormField>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="onExcess" defaultChecked={s?.onExcess ?? false} className="mt-0.5 size-4 accent-[var(--primary)]" />
            <span>
              Tax only the amount above the yearly limit
              <span className="block text-xs text-muted-foreground">As for purchase of goods.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="isActive" defaultChecked={s?.isActive ?? true} className="mt-0.5 size-4 accent-[var(--primary)]" />
            <span>
              In use
              <span className="block text-xs text-muted-foreground">Sections not in use are hidden on bills and invoices.</span>
            </span>
          </label>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-6">
            <SubmitButton>{s ? "Save changes" : "Add section"}</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/tds/sections`}>Cancel</Link>
            </Button>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
