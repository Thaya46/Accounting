"use client";

import * as React from "react";
import type { PtRow, PtTable } from "@/lib/accounting/payroll-rules";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { saveSettingsAction } from "../actions";

type Values = {
  ptState: string | null; ptTable: PtTable | null; pfCeiling: string; wageRule50: boolean; pfAdminRate: string; edliRate: string;
  esiCeiling: string; esiEmployeeRate: string; esiEmployerRate: string; pfCode: string | null; esiCode: string | null;
  tdsSignatory: string | null; tdsSignatoryFather: string | null; tdsSignatoryRole: string | null; citTds: string | null;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ROWS = 10;
const num = { inputMode: "decimal" as const, className: "tabular" };
const plain = (v: string) => (v.endsWith(".00") ? v.slice(0, -3) : v);

export function SettingsForm({ workspaceId, values, states, defaults }: { workspaceId: string; values: Values; states: [string, string][]; defaults: Record<string, { table: PtTable; note: string }> }) {
  const [state, setState] = React.useState(values.ptState ?? "");
  const [table, setTable] = React.useState<PtTable>(values.ptTable ?? { period: "MONTH", months: [], rows: [] });
  const [version, setVersion] = React.useState(0);
  const note = defaults[state]?.note;
  const rows: (PtRow | null)[] = Array.from({ length: ROWS }, (_, i) => table.rows[i] ?? null);
  const pickState = (code: string) => {
    setState(code);
    // A state with starting slabs fills them in; others start empty for you to enter.
    setTable(defaults[code]?.table ?? { period: "MONTH", months: [], rows: [] });
    setVersion((n) => n + 1);
  };

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle>Statutory settings</CardTitle>
        <CardDescription>Limits and rates change by government notification. Check them when the law changes; pay runs use the values here.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={saveSettingsAction.bind(null, workspaceId)} className="space-y-6">
          <fieldset className="grid gap-4 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold">Provident fund</legend>
            <FormField label="PF wage ceiling (₹ a month)" htmlFor="pf-ceiling" required hint="₹25,000 from 17 Sep 2026 (was ₹15,000). EPS and EDLI never go above it." className="sm:col-span-2">
              <Input id="pf-ceiling" name="pfCeiling" required {...num} defaultValue={plain(values.pfCeiling)} />
            </FormField>
            <FormField label="Admin charges %" htmlFor="pf-admin" required hint="0.5%, at least ₹500 a month." className="sm:col-span-2">
              <Input id="pf-admin" name="pfAdminRate" required {...num} defaultValue={values.pfAdminRate} />
            </FormField>
            <FormField label="EDLI %" htmlFor="pf-edli" required className="sm:col-span-2">
              <Input id="pf-edli" name="edliRate" required {...num} defaultValue={values.edliRate} />
            </FormField>
            <FormField label="Establishment code" htmlFor="pf-code" className="sm:col-span-3">
              <Input id="pf-code" name="pfCode" maxLength={30} className="font-mono uppercase" defaultValue={values.pfCode ?? ""} />
            </FormField>
            <label className="flex items-start gap-2 text-sm sm:col-span-3 sm:mt-6">
              <input type="checkbox" name="wageRule50" defaultChecked={values.wageRule50} className="mt-0.5 size-4 accent-[var(--primary)]" />
              <span>
                Code on Wages: PF wages are at least half the pay
                <span className="block text-xs text-muted-foreground">When allowances are more than half the pay, the excess counts as wages.</span>
              </span>
            </label>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold">ESI</legend>
            <FormField label="ESI wage ceiling (₹ a month)" htmlFor="esi-ceiling" required hint="Covered when gross pay is up to this at the start of April or October." className="sm:col-span-2">
              <Input id="esi-ceiling" name="esiCeiling" required {...num} defaultValue={plain(values.esiCeiling)} />
            </FormField>
            <FormField label="Employee %" htmlFor="esi-ee" required className="sm:col-span-1">
              <Input id="esi-ee" name="esiEmployeeRate" required {...num} defaultValue={values.esiEmployeeRate} />
            </FormField>
            <FormField label="Employer %" htmlFor="esi-er" required className="sm:col-span-1">
              <Input id="esi-er" name="esiEmployerRate" required {...num} defaultValue={values.esiEmployerRate} />
            </FormField>
            <FormField label="Employer code" htmlFor="esi-code" className="sm:col-span-2">
              <Input id="esi-code" name="esiCode" maxLength={30} className="font-mono" defaultValue={values.esiCode ?? ""} />
            </FormField>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-6">
            <legend className="mb-2 text-sm font-semibold">TDS on salaries</legend>
            <FormField label="Person responsible for TDS" htmlFor="tds-signatory" hint="Named in the quarterly return (Form 138) and signs the certificates." className="sm:col-span-2">
              <Input id="tds-signatory" name="tdsSignatory" maxLength={120} defaultValue={values.tdsSignatory ?? ""} />
            </FormField>
            <FormField label="Their father's name" htmlFor="tds-father" hint="The return's declaration asks for it." className="sm:col-span-2">
              <Input id="tds-father" name="tdsSignatoryFather" maxLength={120} defaultValue={values.tdsSignatoryFather ?? ""} />
            </FormField>
            <FormField label="Designation" htmlFor="tds-role" className="sm:col-span-2">
              <Input id="tds-role" name="tdsSignatoryRole" maxLength={80} defaultValue={values.tdsSignatoryRole ?? ""} />
            </FormField>
            <FormField label="TDS officer (CIT (TDS)) address" htmlFor="tds-cit" hint="Shown on employees' tax statements. Your TAN is set in Settings with your PAN." className="sm:col-span-6">
              <Input id="tds-cit" name="citTds" maxLength={200} defaultValue={values.citTds ?? ""} placeholder="CIT (TDS), Chennai" />
            </FormField>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-semibold">Professional tax</legend>
            <div className="grid gap-4 sm:grid-cols-6">
              <FormField label="State" htmlFor="pt-state" className="sm:col-span-3" hint={state ? note ?? "Enter your state's slabs below." : "No professional tax is deducted."}>
                <NativeSelect id="pt-state" name="ptState" value={state} onChange={(e) => pickState(e.target.value)}>
                  <option value="">None</option>
                  {states.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              {state && (
                <FormField label="Worked out on" htmlFor="pt-period" className="sm:col-span-3">
                  <NativeSelect id="pt-period" name="ptPeriod" value={table.period} onChange={(e) => setTable((t) => ({ ...t, period: e.target.value === "HALF_YEAR" ? "HALF_YEAR" : "MONTH" }))}>
                    <option value="MONTH">Each month&apos;s gross pay</option>
                    <option value="HALF_YEAR">Six months&apos; gross pay, deducted twice a year</option>
                  </NativeSelect>
                </FormField>
              )}
            </div>
            {state && table.period === "HALF_YEAR" && (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Deducted in">
                <span className="text-sm text-muted-foreground">Deducted in</span>
                {MONTHS.map((m, i) => (
                  <label key={`${version}-${m}`} className="flex items-center gap-1 text-sm">
                    <input type="checkbox" name="ptMonths" value={i + 1} defaultChecked={(table.months ?? []).includes(i + 1)} className="size-4 accent-[var(--primary)]" />
                    {m}
                  </label>
                ))}
              </div>
            )}
            {state && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-2 font-medium">{table.period === "HALF_YEAR" ? "Six months' pay from ₹" : "Monthly pay from ₹"}</th>
                      <th className="py-1 pr-2 font-medium">Tax ₹</th>
                      <th className="py-1 pr-2 font-medium">February ₹ (if different)</th>
                      <th className="py-1 font-medium">Women only</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={`${version}-${i}`}>
                        <td className="py-1 pr-2">
                          <Input name={`pt-from-${i}`} aria-label={`Slab ${i + 1} from`} {...num} defaultValue={r?.from ?? ""} />
                        </td>
                        <td className="py-1 pr-2">
                          <Input name={`pt-amount-${i}`} aria-label={`Slab ${i + 1} tax`} {...num} defaultValue={r?.amount ?? ""} />
                        </td>
                        <td className="py-1 pr-2">
                          <Input name={`pt-feb-${i}`} aria-label={`Slab ${i + 1} February tax`} {...num} defaultValue={r?.feb ?? ""} />
                        </td>
                        <td className="py-1 text-center">
                          <input type="checkbox" name={`pt-women-${i}`} aria-label={`Slab ${i + 1} for women only`} defaultChecked={r?.women ?? false} className="size-4 accent-[var(--primary)]" />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-1 text-xs text-muted-foreground">Each slab applies from its amount up to the next one. Rows marked women only replace the others for women, where the state has them.</p>
              </div>
            )}
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton>Save settings</SubmitButton>
            <ActionMessage />
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
