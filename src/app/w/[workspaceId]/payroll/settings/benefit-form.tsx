"use client";

import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { benefitSettingsAction } from "../benefit-actions";

const num = { inputMode: "decimal" as const, className: "tabular" };
const plain = (v: string | null) => (v ?? "").replace(/\.00$/, "");

export function BenefitForm({ workspaceId, values: v }: { workspaceId: string; values: { bonusEligibility: string; bonusCeiling: string; bonusMinimumWage: string | null; gratuityCeiling: string; leaveDivisor: number } }) {
  return (
    <Card className="mb-6" id="benefits">
      <CardHeader>
        <CardTitle>Bonus, gratuity and leave pay</CardTitle>
        <CardDescription>The bonus limits are the central government&apos;s from 25 Aug 2026. States notify their own for most private businesses: check yours with your accountant.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={benefitSettingsAction.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-6">
          <FormField label="Bonus for wages up to (₹ a month)" htmlFor="bs-elig" required className="sm:col-span-2">
            <Input key={v.bonusEligibility} id="bs-elig" name="bonusEligibility" required {...num} defaultValue={plain(v.bonusEligibility)} />
          </FormField>
          <FormField label="Worked out on at most (₹ a month)" htmlFor="bs-ceil" required className="sm:col-span-2">
            <Input key={v.bonusCeiling} id="bs-ceil" name="bonusCeiling" required {...num} defaultValue={plain(v.bonusCeiling)} />
          </FormField>
          <FormField label="Minimum wage (₹ a month)" htmlFor="bs-min" hint="Used instead when it is higher. Empty if you don't need it." className="sm:col-span-2">
            <Input key={v.bonusMinimumWage} id="bs-min" name="bonusMinimumWage" {...num} defaultValue={plain(v.bonusMinimumWage)} />
          </FormField>
          <FormField label="Most gratuity payable (₹)" htmlFor="bs-grat" required className="sm:col-span-3">
            <Input key={v.gratuityCeiling} id="bs-grat" name="gratuityCeiling" required {...num} defaultValue={plain(v.gratuityCeiling)} />
          </FormField>
          <FormField label="A day's leave is the monthly wages divided by" htmlFor="bs-div" required hint="26 is usual; some use 30." className="sm:col-span-3">
            <Input key={v.leaveDivisor} id="bs-div" name="leaveDivisor" type="number" min={20} max={31} required className="tabular" defaultValue={v.leaveDivisor} />
          </FormField>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-6">
            <SubmitButton>Save</SubmitButton>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
