"use client";

import Link from "next/link";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveComponentAction } from "../actions";

type Value = { id: string; name: string; kind: string; isWage: boolean; taxHead: string | null; prorate: boolean; variable: boolean; ledgerId: string | null; isActive: boolean };
const box = "mt-0.5 size-4 accent-[var(--primary)]";

export function ComponentForm({ workspaceId, value, ledgers }: { workspaceId: string; value: Value | null; ledgers: { id: string; name: string; type: string }[] }) {
  const v = value;
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>{v ? v.name : "Add a pay component"}</CardTitle>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={saveComponentAction.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-6">
          {v && <input type="hidden" name="id" value={v.id} />}
          <FormField label="Name" htmlFor="c-name" required className="sm:col-span-3">
            <Input id="c-name" name="name" required minLength={2} maxLength={60} defaultValue={v?.name} />
          </FormField>
          <FormField label="Kind" htmlFor="c-kind" className="sm:col-span-3">
            <NativeSelect id="c-kind" name="kind" defaultValue={v?.kind ?? "EARNING"}>
              <option value="EARNING">Earning</option>
              <option value="DEDUCTION">Deduction</option>
            </NativeSelect>
          </FormField>
          <FormField label="Ledger" htmlFor="c-ledger" className="sm:col-span-6" hint="Earnings: the expense ledger (Salaries & Wages when empty). Deductions: the ledger credited (Salary Advances when empty).">
            <NativeSelect id="c-ledger" name="ledgerId" defaultValue={v?.ledgerId ?? ""}>
              <option value="">Default</option>
              {ledgers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.type.toLowerCase()})
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="isWage" defaultChecked={v?.isWage ?? false} className={box} />
            <span>Counts as wages<span className="block text-xs text-muted-foreground">Basic, DA and retaining allowance: the base for PF.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="hra" defaultChecked={v?.taxHead === "HRA"} className={box} />
            <span>House rent allowance<span className="block text-xs text-muted-foreground">Partly free of tax under the old regime, for employees who pay rent.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="prorate" defaultChecked={v?.prorate ?? true} className={box} />
            <span>Paid for the days worked<span className="block text-xs text-muted-foreground">Less for days without pay, joining or leaving part-way.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="variable" defaultChecked={v?.variable ?? false} className={box} />
            <span>Entered each month<span className="block text-xs text-muted-foreground">Like overtime or an advance recovery, typed in the pay run.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-3">
            <input type="checkbox" name="isActive" defaultChecked={v?.isActive ?? true} className={box} />
            <span>In use</span>
          </label>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-6">
            <SubmitButton>Save</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/payroll/settings`}>Cancel</Link>
            </Button>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
