"use client";

import * as React from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import type { BankPayView, BankSource } from "@/lib/accounting/salary-bank";
import { formatDate } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect } from "@/components/ui/input";
import { cancelFileAction, filePaidAction, makeFileAction, savePayingAccountAction } from "./bank-actions";
import { InlineAction } from "./inline-action";

/** Makes the bank's payment file for a pay run or a bonus, and records it once it is sent. */
export function BankPay({ workspaceId, view, source, currency, today, bonus = false }: { workspaceId: string; view: BankPayView; source: BankSource; currency: string; today: string; bonus?: boolean }) {
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const saved = view.accounts.find((a) => a.details);
  const [accountId, setAccountId] = React.useState(saved?.id ?? view.accounts[0]?.id ?? "");
  const [changing, setChanging] = React.useState(false);
  const account = view.accounts.find((a) => a.id === accountId);
  const [layout, setLayout] = React.useState(saved?.details?.layout ?? "");
  const layoutKey = view.layouts.some((l) => l.key === layout) ? layout : "general";
  const ready = view.people.filter((p) => !p.problem);
  const missing = view.people.filter((p) => p.problem);
  const [left, setLeft] = React.useState<Set<string>>(new Set());
  const chosen = ready.filter((p) => !left.has(p.employeeId));
  const total = chosen.reduce((s, p) => s.plus(p.amount), dec(0)).toFixed(2);

  if (!view.accounts.length) return <Alert variant="info">Add the bank account you pay salaries from under Accounts first.</Alert>;
  return (
    <div className="space-y-6">
      {view.files.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Files made</CardTitle>
            <CardDescription>Upload the file on your bank&apos;s website, approve it there, then mark it as paid here.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {view.files.map((f) => (
                <li key={f.id} className={`space-y-3 py-4 first:pt-0 last:pb-0 ${f.live ? "" : "opacity-70"}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 text-sm">
                      <span className="break-all font-medium">{f.name}</span>{" "}
                      <Badge variant={f.status === "PAID" ? (f.live ? "success" : "muted") : f.status === "CREATED" ? "warning" : "muted"}>{f.status === "PAID" ? "Paid" : f.status === "CREATED" ? "Not marked as paid" : "Not sent"}</Badge>
                      <span className="block text-xs text-muted-foreground">
                        {f.people} {f.people === 1 ? "person" : "people"}, {money(f.total)} from {f.account}, for {formatDate(f.payDate)}. {f.layout}. Made by {f.by}.
                      </span>
                      {f.entry && (
                        <span className="mt-1 flex items-center gap-2 text-xs">
                          <Link href={`/w/${workspaceId}/transactions/${f.entry.id}`} className="text-primary hover:underline">
                            Entry {f.entry.number}
                          </Link>
                          {f.entry.status !== "POSTED" && <StatusBadge status={f.entry.status} />}
                        </span>
                      )}
                    </div>
                    {f.status !== "CANCELLED" && (
                      <Button asChild variant="outline" size="sm">
                        <a href={`/api/w/${workspaceId}/payroll/bank-file/${f.id}`} download>
                          <Download /> Download
                        </a>
                      </Button>
                    )}
                  </div>
                  {f.status === "CREATED" && (
                    <div className="flex flex-wrap items-end gap-3">
                      <ActionForm customMessage action={filePaidAction.bind(null, workspaceId, f.id)} className="flex flex-wrap items-end gap-3">
                        <FormField label="Left the bank on" htmlFor={`fp-${f.id}`} required>
                          <Input id={`fp-${f.id}`} name="date" type="date" required max={today} defaultValue={f.payDate <= today ? f.payDate : today} />
                        </FormField>
                        {!bonus && (
                          <FormField label="Bank reference" htmlFor={`fr-${f.id}`}>
                            <Input id={`fr-${f.id}`} name="reference" maxLength={60} />
                          </FormField>
                        )}
                        <SubmitButton>Mark as paid</SubmitButton>
                        <ActionMessage />
                      </ActionForm>
                      <InlineAction action={cancelFileAction.bind(null, workspaceId, f.id)}>It wasn&apos;t sent</InlineAction>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {view.people.length === 0 ? (
        <Alert variant="success">Everyone is in a file above, or has nothing left to be paid.</Alert>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Make a payment file</CardTitle>
            <CardDescription>{view.label}. Nothing is sent to the bank from here: you upload the file yourself.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <FormField label="Pay from" htmlFor="bf-account" className="max-w-sm">
              <NativeSelect id="bf-account" value={accountId} onChange={(e) => (setAccountId(e.target.value), setChanging(false), setLayout(view.accounts.find((a) => a.id === e.target.value)?.details?.layout ?? ""))}>
                {view.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {account && (!account.details || changing) && (
              <ActionForm key={account.id} customMessage action={savePayingAccountAction.bind(null, workspaceId, account.id)} className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2">
                <p className="text-sm text-muted-foreground sm:col-span-2">Your account number goes into the file. It is kept encrypted and only its last digits are shown.</p>
                <FormField label="Your account number" htmlFor="bf-number" required={!account.details}>
                  <Input id="bf-number" name="number" required={!account.details} maxLength={40} className="font-mono" autoComplete="off" placeholder={account.details ? `•••• ${account.details.last4}` : undefined} />
                </FormField>
                <FormField label="IFSC" htmlFor="bf-ifsc" required>
                  <Input id="bf-ifsc" name="ifsc" required maxLength={11} className="font-mono uppercase" autoComplete="off" defaultValue={account.details?.ifsc} />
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
            )}
            {account?.details && !changing && (
              <p className="-mt-3 text-sm text-muted-foreground">
                Account ending {account.details.last4}, {account.details.ifsc}.{" "}
                <button type="button" onClick={() => setChanging(true)} className="text-primary underline">
                  Change
                </button>
              </p>
            )}

            {missing.length > 0 && (
              <Alert variant="warning" title={`${missing.length} can't be paid by file yet`}>
                <ul className="space-y-0.5">
                  {missing.map((p) => (
                    <li key={p.employeeId}>
                      <Link href={`/w/${workspaceId}/payroll/employees?edit=${p.employeeId}`} className="underline">
                        {p.name}
                      </Link>
                      , {money(p.amount)}: {p.problem!.toLowerCase().replace("ifsc", "IFSC")}
                    </li>
                  ))}
                </ul>
              </Alert>
            )}

            {account?.details && ready.length > 0 && (
              <ActionForm customMessage action={makeFileAction.bind(null, workspaceId, source)} className="space-y-5">
                <input type="hidden" name="accountId" value={accountId} />
                <fieldset>
                  <legend className="mb-2 text-sm font-medium">Who to pay</legend>
                  <ul className="max-h-96 divide-y overflow-y-auto rounded-lg border text-sm">
                    {ready.map((p) => (
                      <li key={p.employeeId}>
                        <label className="flex items-center gap-3 px-3 py-2">
                          <input
                            type="checkbox"
                            name="employeeIds"
                            value={p.employeeId}
                            checked={!left.has(p.employeeId)}
                            onChange={(e) =>
                              setLeft((s) => {
                                const next = new Set(s);
                                if (e.target.checked) next.delete(p.employeeId);
                                else next.add(p.employeeId);
                                return next;
                              })
                            }
                            className="size-4 shrink-0 accent-[var(--primary)]"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="font-medium">{p.name}</span>
                            <span className="block text-xs text-muted-foreground">
                              Account ending {p.last4}, {p.ifsc}
                              {p.bank && `, ${p.bank}`}
                            </span>
                            {p.twin && <span className="block text-xs font-medium text-warning">Same account number as {p.twin}. Check it before paying.</span>}
                          </span>
                          <span className="tabular">{money(p.amount)}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
                <div className="grid gap-4 sm:grid-cols-3">
                  <FormField
                    label="File layout"
                    htmlFor="bf-layout"
                    required
                    hint={
                      <>
                        {view.layouts.find((l) => l.key === layoutKey)?.note}{" "}
                        <Link href={`/w/${workspaceId}/payroll/settings/bank-files`} className="text-primary underline">
                          Add your bank&apos;s layout
                        </Link>
                      </>
                    }
                  >
                    <NativeSelect id="bf-layout" name="layout" value={layoutKey} onChange={(e) => setLayout(e.target.value)}>
                      {view.layouts.map((l) => (
                        <option key={l.key} value={l.key}>
                          {l.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="Payment date" htmlFor="bf-date" required>
                    <Input id="bf-date" name="payDate" type="date" required min={today} defaultValue={today} />
                  </FormField>
                  <FormField label="Remarks" htmlFor="bf-remarks" required hint="On the employee's bank statement. Letters and digits only.">
                    <Input id="bf-remarks" name="remarks" required maxLength={60} defaultValue={view.label} />
                  </FormField>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <SubmitButton disabled={!chosen.length}>
                    Make the file for {chosen.length} {chosen.length === 1 ? "person" : "people"}, {money(total)}
                  </SubmitButton>
                  <ActionMessage />
                </div>
              </ActionForm>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
