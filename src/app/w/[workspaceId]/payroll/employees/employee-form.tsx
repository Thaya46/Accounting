"use client";

import * as React from "react";
import Link from "next/link";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveEmployeeAction } from "../actions";

export type EmployeeFormValues = {
  id: string; code: string; name: string; designation: string; department: string; gender: string; dateOfBirth: string; joinDate: string; leaveDate: string;
  pan: string; email: string; uan: string; esiNumber: string; bankName: string; ifsc: string; accountLast4: string; hasAccount: boolean; fixedTerm: boolean; gratuity: boolean;
  pf: boolean; pfFullWages: boolean; eps: boolean; esi: boolean; pt: boolean; isActive: boolean; salary: Record<string, string>;
};
type Component = { id: string; name: string; kind: "EARNING" | "DEDUCTION"; variable: boolean; isWage: boolean };

const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/;
const box = "mt-0.5 size-4 accent-[var(--primary)]";

export function EmployeeForm({ workspaceId, values, components, currency, esiCeiling }: { workspaceId: string; values: EmployeeFormValues | null; components: Component[]; currency: string; esiCeiling: string }) {
  const v = values;
  const [salary, setSalary] = React.useState<Record<string, string>>(v?.salary ?? {});
  const [pf, setPf] = React.useState(v?.pf ?? true);
  // ESI follows the salary entered until it is ticked or unticked by hand.
  const [esi, setEsi] = React.useState<boolean | null>(v ? v.esi : null);
  const money = (x: string) => formatMoney(x, currency, { decimals: true });
  const gross = components.filter((c) => c.kind === "EARNING" && !c.variable).reduce((s, c) => s.plus(AMOUNT.test(salary[c.id] ?? "") ? dec(salary[c.id]) : 0), dec(0));
  const wages = components.filter((c) => c.isWage).reduce((s, c) => s.plus(AMOUNT.test(salary[c.id] ?? "") ? dec(salary[c.id]) : 0), dec(0));
  const groups: { title: string; hint: string; list: Component[] }[] = [
    { title: "Fixed earnings", hint: "For a full month. Paid for the days worked.", list: components.filter((c) => c.kind === "EARNING" && !c.variable) },
    { title: "Earnings entered each month", hint: "Leave empty; enter them in the pay run. An amount here is filled in every month.", list: components.filter((c) => c.kind === "EARNING" && c.variable) },
    { title: "Deductions", hint: "Besides PF, ESI, PT and TDS, which are worked out.", list: components.filter((c) => c.kind === "DEDUCTION") },
  ].filter((g) => g.list.length);

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>{v ? v.name : "Add an employee"}</CardTitle>
        <CardDescription>Salary changes apply to pay runs worked out from now on; posted months keep their figures.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={saveEmployeeAction.bind(null, workspaceId)} className="space-y-6">
          {v && <input type="hidden" name="id" value={v.id} />}
          <fieldset className="grid gap-4 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold">Details</legend>
            <FormField label="Name" htmlFor="e-name" required className="sm:col-span-3">
              <Input id="e-name" name="name" required minLength={2} maxLength={120} defaultValue={v?.name} autoComplete="off" />
            </FormField>
            <FormField label="Employee code" htmlFor="e-code" hint="Left empty, the next EMP- number." className="sm:col-span-3">
              <Input id="e-code" name="code" maxLength={20} className="font-mono uppercase" defaultValue={v?.code} autoComplete="off" />
            </FormField>
            <FormField label="Designation" htmlFor="e-desig" className="sm:col-span-2">
              <Input id="e-desig" name="designation" maxLength={80} defaultValue={v?.designation} />
            </FormField>
            <FormField label="Department" htmlFor="e-dept" className="sm:col-span-2">
              <Input id="e-dept" name="department" maxLength={80} defaultValue={v?.department} />
            </FormField>
            <FormField label="Gender" htmlFor="e-gender" hint="Some states' professional tax differs for women." className="sm:col-span-2">
              <NativeSelect id="e-gender" name="gender" defaultValue={v?.gender ?? ""}>
                <option value="">Not given</option>
                <option value="F">Female</option>
                <option value="M">Male</option>
                <option value="O">Other</option>
              </NativeSelect>
            </FormField>
            <FormField label="Joined on" htmlFor="e-join" required className="sm:col-span-2">
              <Input id="e-join" name="joinDate" type="date" required defaultValue={v?.joinDate} />
            </FormField>
            <FormField label="Left on" htmlFor="e-leave" hint="For gratuity and unused leave, use Gratuity and leaving instead." className="sm:col-span-2">
              <Input id="e-leave" name="leaveDate" type="date" defaultValue={v?.leaveDate} />
            </FormField>
            <FormField label="Date of birth" htmlFor="e-dob" className="sm:col-span-2">
              <Input id="e-dob" name="dateOfBirth" type="date" defaultValue={v?.dateOfBirth} />
            </FormField>
            <FormField label="Email" htmlFor="e-email" hint="For payslips. The link asks for their PAN, or date of birth if no PAN is saved." className="sm:col-span-3">
              <Input id="e-email" name="email" type="email" maxLength={160} defaultValue={v?.email} autoComplete="off" />
            </FormField>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold">Statutory numbers and bank</legend>
            <FormField label="PAN" htmlFor="e-pan" className="sm:col-span-2">
              <Input id="e-pan" name="pan" maxLength={10} className="font-mono uppercase" defaultValue={v?.pan} autoComplete="off" />
            </FormField>
            <FormField label="UAN (PF)" htmlFor="e-uan" hint="12 digits." className="sm:col-span-2">
              <Input id="e-uan" name="uan" inputMode="numeric" maxLength={12} className="font-mono" defaultValue={v?.uan} autoComplete="off" />
            </FormField>
            <FormField label="ESI IP number" htmlFor="e-esi" hint="10 digits." className="sm:col-span-2">
              <Input id="e-esi" name="esiNumber" inputMode="numeric" maxLength={17} className="font-mono" defaultValue={v?.esiNumber} autoComplete="off" />
            </FormField>
            <FormField label="Bank" htmlFor="e-bank" className="sm:col-span-2">
              <Input id="e-bank" name="bankName" maxLength={80} defaultValue={v?.bankName} />
            </FormField>
            <FormField label="IFSC" htmlFor="e-ifsc" className="sm:col-span-2">
              <Input id="e-ifsc" name="ifsc" maxLength={11} className="font-mono uppercase" defaultValue={v?.ifsc} autoComplete="off" />
            </FormField>
            <FormField
              label="Account number"
              htmlFor="e-account"
              hint={v?.hasAccount ? "Leave empty to keep the one saved." : v?.accountLast4 ? `Only the last digits, ${v.accountLast4}, are known. Enter all of it to pay through the bank file.` : "For the bank payment file. Kept encrypted."}
              className="sm:col-span-2"
            >
              <Input id="e-account" name="accountNumber" maxLength={40} className="font-mono" placeholder={v?.hasAccount ? `•••• ${v.accountLast4}` : undefined} autoComplete="off" />
            </FormField>
            {v?.hasAccount && (
              <label className="flex items-start gap-2 text-sm sm:col-span-6">
                <input type="checkbox" name="removeAccount" className={box} />
                <span>Remove the saved account number</span>
              </label>
            )}
          </fieldset>

          {groups.map((g) => (
            <fieldset key={g.title} className="space-y-2">
              <legend className="text-sm font-semibold">{g.title}</legend>
              <p className="text-xs text-muted-foreground">{g.hint}</p>
              <div className="grid gap-3 sm:grid-cols-3">
                {g.list.map((c) => (
                  <FormField key={c.id} label={c.name} htmlFor={`s-${c.id}`} hint={c.isWage ? "Counts as wages for PF." : undefined}>
                    <Input
                      id={`s-${c.id}`}
                      name={`salary:${c.id}`}
                      inputMode="decimal"
                      className="tabular"
                      value={salary[c.id] ?? ""}
                      onChange={(e) => setSalary((p) => ({ ...p, [c.id]: e.target.value.replace(/,/g, "").trim() }))}
                      aria-invalid={Boolean(salary[c.id]) && !AMOUNT.test(salary[c.id])}
                    />
                  </FormField>
                ))}
              </div>
            </fieldset>
          ))}
          <p className="rounded-lg bg-muted px-3 py-2 text-sm">
            Monthly gross <span className="font-semibold tabular">{money(gross.toFixed(2))}</span>
            {gross.gt(0) && wages.lt(gross.div(2)) && <span className="text-muted-foreground"> · basic and DA are under half, so PF is worked out on half the gross</span>}
          </p>

          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-semibold">What applies</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="pf" checked={pf} onChange={(e) => setPf(e.target.checked)} className={box} />
              <span>Provident fund (PF)</span>
            </label>
            <label className={`flex items-start gap-2 text-sm ${pf ? "" : "opacity-50"}`}>
              <input type="checkbox" name="eps" defaultChecked={v?.eps ?? true} disabled={!pf} className={box} />
              <span>Pension scheme (EPS)<span className="block text-xs text-muted-foreground">Untick for members not in EPS, e.g. joined after 2014 earning above the ceiling.</span></span>
            </label>
            <label className={`flex items-start gap-2 text-sm ${pf ? "" : "opacity-50"}`}>
              <input type="checkbox" name="pfFullWages" defaultChecked={v?.pfFullWages ?? false} disabled={!pf} className={box} />
              <span>PF on full wages<span className="block text-xs text-muted-foreground">Instead of stopping at the wage ceiling.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="esi" checked={esi ?? gross.lte(esiCeiling)} onChange={(e) => setEsi(e.target.checked)} className={box} />
              <span>
                ESI
                <span className="block text-xs text-muted-foreground">
                  For gross pay up to {money(esiCeiling)} a month{gross.gt(0) ? (gross.lte(esiCeiling) ? ": this employee is within it" : ": this employee earns more") : ""}.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="pt" defaultChecked={v?.pt ?? true} className={box} />
              <span>Professional tax</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="gratuity" defaultChecked={v?.gratuity ?? true} className={box} />
              <span>Gratuity<span className="block text-xs text-muted-foreground">Untick for apprentices and others the law leaves out.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="fixedTerm" defaultChecked={v?.fixedTerm ?? false} className={box} />
              <span>Fixed-term contract<span className="block text-xs text-muted-foreground">Gratuity is due after one year instead of five.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="isActive" defaultChecked={v?.isActive ?? true} className={box} />
              <span>Active<span className="block text-xs text-muted-foreground">Inactive employees are left out of new pay runs.</span></span>
            </label>
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton>Save</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/payroll/employees`}>Cancel</Link>
            </Button>
          </div>
          <ActionMessage />
        </ActionForm>
      </CardContent>
    </Card>
  );
}
