"use client";

import * as React from "react";
import Link from "next/link";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveDeclarationAction } from "../actions";

export type DeclarationValues = {
  regime: "NEW" | "OLD"; rentPaid: string; metro: boolean; landlordPan: string | null; homeLoanInterest: string; lender: string | null;
  investments: string; npsOwn: string; health: string; otherDeductions: string; otherIncome: string; previousSalary: string; previousTds: string;
};

const box = "mt-0.5 size-4 accent-[var(--primary)]";
const blank = (v: string | undefined) => (!v || Number(v) === 0 ? "" : String(Number(v)));
const num = { inputMode: "decimal" as const, className: "tabular", maxLength: 13, placeholder: "0" };

export function DeclarationForm({ workspaceId, employee, taxYear, label, values, metroCities }: {
  workspaceId: string; employee: { id: string; code: string; name: string }; taxYear: number; label: string; values: DeclarationValues | null; metroCities: string;
}) {
  const v = values;
  const [regime, setRegime] = React.useState<"NEW" | "OLD">(v?.regime ?? "NEW");
  const old = regime === "OLD";
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>
          {employee.name} <span className="font-mono text-sm font-normal text-muted-foreground">{employee.code}</span>
        </CardTitle>
        <CardDescription>
          What {employee.name} declared for tax year {label}. TDS suggestions in pay runs from now on follow it; keep the proofs they give you (rent receipts, investment proofs).
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={saveDeclarationAction.bind(null, workspaceId, employee.id, taxYear)} className="space-y-6">
          <fieldset className="grid gap-4 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold">Tax regime</legend>
            <FormField label="Regime" htmlFor="d-regime" className="sm:col-span-3" hint={old ? "Lower slabs are traded for rent, investment and loan deductions." : "The default: lower rates, a ₹75,000 standard deduction, few deductions."}>
              {/* Uncontrolled, so the form's reset after saving shows the saved regime. */}
              <NativeSelect id="d-regime" name="regime" defaultValue={v?.regime ?? "NEW"} onChange={(e) => setRegime(e.target.value === "OLD" ? "OLD" : "NEW")}>
                <option value="NEW">New regime (default)</option>
                <option value="OLD">Old regime (employee chose it)</option>
              </NativeSelect>
            </FormField>
          </fieldset>

          {old && (
            <>
              <fieldset className="grid gap-4 sm:grid-cols-6">
                <legend className="mb-2 text-sm font-semibold">Rent (for the HRA exemption)</legend>
                <FormField label="Rent paid in the year (₹)" htmlFor="d-rent" className="sm:col-span-2">
                  <Input id="d-rent" name="rentPaid" {...num} defaultValue={blank(v?.rentPaid)} />
                </FormField>
                <FormField label="Landlord's PAN" htmlFor="d-lpan" hint="Needed when rent is over ₹1 lakh a year." className="sm:col-span-2">
                  <Input id="d-lpan" name="landlordPan" maxLength={10} className="font-mono uppercase" defaultValue={v?.landlordPan ?? ""} />
                </FormField>
                <label className="flex items-start gap-2 pt-6 text-sm sm:col-span-2">
                  <input type="checkbox" name="metro" defaultChecked={v?.metro ?? false} className={box} />
                  <span>
                    Lives in {metroCities}
                    <span className="block text-xs text-muted-foreground">Up to 50% of basic and DA is exempt there, 40% elsewhere.</span>
                  </span>
                </label>
              </fieldset>

              <fieldset className="grid gap-4 sm:grid-cols-6">
                <legend className="mb-2 text-sm font-semibold">Deductions</legend>
                <FormField label="Investments (₹)" htmlFor="d-inv" hint="Life insurance, PPF, ELSS, tuition fees, home loan principal. PF deducted in payroll is added; ₹1.5 lakh at most." className="sm:col-span-3">
                  <Input id="d-inv" name="investments" {...num} defaultValue={blank(v?.investments)} />
                </FormField>
                <FormField label="Own NPS contribution (₹)" htmlFor="d-nps" hint="Over and above investments; ₹50,000 at most." className="sm:col-span-3">
                  <Input id="d-nps" name="npsOwn" {...num} defaultValue={blank(v?.npsOwn)} />
                </FormField>
                <FormField label="Health insurance (₹)" htmlFor="d-health" hint="Premiums and check-ups, within the limits for self, family and parents." className="sm:col-span-3">
                  <Input id="d-health" name="health" {...num} defaultValue={blank(v?.health)} />
                </FormField>
                <FormField label="Other deductions (₹)" htmlFor="d-other" hint="Education loan interest, donations and the like, as allowed." className="sm:col-span-3">
                  <Input id="d-other" name="otherDeductions" {...num} defaultValue={blank(v?.otherDeductions)} />
                </FormField>
                <FormField label="Home loan interest (₹)" htmlFor="d-hl" hint="On the house they live in; ₹2 lakh at most." className="sm:col-span-3">
                  <Input id="d-hl" name="homeLoanInterest" {...num} defaultValue={blank(v?.homeLoanInterest)} />
                </FormField>
                <FormField label="Lender" htmlFor="d-lender" className="sm:col-span-3">
                  <Input id="d-lender" name="lender" maxLength={120} defaultValue={v?.lender ?? ""} />
                </FormField>
              </fieldset>
            </>
          )}

          <fieldset className="grid gap-4 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold">Other income and earlier employer</legend>
            <FormField label="Other income to tax through salary (₹)" htmlFor="d-oi" hint="Interest and the like, if the employee asks." className="sm:col-span-2">
              <Input id="d-oi" name="otherIncome" {...num} defaultValue={blank(v?.otherIncome)} />
            </FormField>
            <FormField label="Salary from an earlier employer this year (₹)" htmlFor="d-ps" className="sm:col-span-2">
              <Input id="d-ps" name="previousSalary" {...num} defaultValue={blank(v?.previousSalary)} />
            </FormField>
            <FormField label="TDS by that employer (₹)" htmlFor="d-pt" className="sm:col-span-2">
              <Input id="d-pt" name="previousTds" {...num} defaultValue={blank(v?.previousTds)} />
            </FormField>
          </fieldset>
          {!old && (
            <>
              {["rentPaid", "homeLoanInterest", "investments", "npsOwn", "health", "otherDeductions"].map((name) => (
                <input key={name} type="hidden" name={name} value={blank((v as Record<string, string> | null)?.[name]) || "0"} />
              ))}
              {v?.metro && <input type="hidden" name="metro" value="on" />}
              <input type="hidden" name="landlordPan" value={v?.landlordPan ?? ""} />
              <input type="hidden" name="lender" value={v?.lender ?? ""} />
            </>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton>Save declaration</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/payroll/tax?year=${taxYear}`}>Close</Link>
            </Button>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
