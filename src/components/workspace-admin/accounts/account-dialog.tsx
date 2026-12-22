"use client";

import * as React from "react";
import { Plus } from "lucide-react";
import type { AccountRow } from "@/lib/workspace-admin/accounts";
import {
  ACCOUNT_CODE_RE,
  ACCOUNT_TYPES,
  ACCOUNT_TYPE_INFO,
  BANK_DETAIL_SUBTYPES,
  SUBTYPES_BY_TYPE,
  SYSTEM_ONLY_SUBTYPES,
  subtypeLabel,
  type AccountTypeKey,
} from "@/lib/workspace-admin/constants";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Alert, FormField } from "@/components/ui/feedback";
import { Switch } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlay";
import { useMutation } from "../shared";
import { states, validGstin } from "@/lib/accounting/gst-india";
import { CURRENCIES } from "@/lib/money";
import { ITC_HINT, ITC_LABEL, ITC_USES, isItcUse } from "@/lib/accounting/gst-setoff";

/** Bank, cash and wallet accounts can be kept in a foreign currency. */
const FOREIGN_SUBTYPES = ["BANK", "CASH", "WALLET"];

const STATE_OPTIONS = Object.entries(states).sort(([a], [b]) => a.localeCompare(b));

function typeLockReason(a: AccountRow | null): string | null {
  if (!a) return null;
  if (a.isSystem) return "System accounts keep their type.";
  if (a.hasLedgerEntries) return "Locked: the account already has ledger entries.";
  if (a.usedByTransactions) return "Locked: transactions already use this account.";
  if (a.categoryCount > 0) return "Locked: categories are linked to this account.";
  return null;
}

export function AccountDialog({
  workspaceId,
  account,
  defaultType = "ASSET",
  baseCurrency,
  onClose,
}: {
  workspaceId: string;
  account: AccountRow | null;
  defaultType?: AccountTypeKey;
  baseCurrency: string;
  onClose: () => void;
}) {
  const [form, setForm] = React.useState({
    code: account?.code ?? "",
    name: account?.name ?? "",
    type: (account?.type ?? defaultType) as AccountTypeKey,
    subtype: account?.subtype ?? "",
    description: account?.description ?? "",
    bankName: account?.bankName ?? "",
    accountNumberLast4: account?.accountNumberLast4 ?? "",
    gstin: account?.gstin ?? "",
    pan: account?.pan ?? "",
    state: account?.state ?? "",
    address: account?.address ?? "",
    email: account?.email ?? "",
    phone: account?.phone ?? "",
    interestRate: account?.interestRate ?? "",
    creditLimit: account?.creditLimit ?? "",
    creditDays: account?.creditDays != null ? String(account.creditDays) : "",
    msmeType: account?.msmeType ?? "",
    udyamNumber: account?.udyamNumber ?? "",
    msmeActivity: account?.msmeActivity ?? "",
    msmeAgreedDays: account?.msmeAgreedDays != null ? String(account.msmeAgreedDays) : "",
    itcUse: account?.itcUse ?? "ELIGIBLE",
    currency: account?.currency ?? "",
    isActive: account?.isActive ?? true,
  });
  const { pending, run } = useMutation();
  const typeLock = typeLockReason(account);

  const subtypeOptions = SUBTYPES_BY_TYPE[form.type].filter((s) => !SYSTEM_ONLY_SUBTYPES.includes(s) || s === account?.subtype);
  const showBank = BANK_DETAIL_SUBTYPES.includes(form.subtype);
  const showCurrency = form.type === "ASSET" && FOREIGN_SUBTYPES.includes(form.subtype);
  const currencyLock = account && (account.hasLedgerEntries || account.usedByTransactions) ? "Locked: the account already has entries." : null;
  const codeValid = ACCOUNT_CODE_RE.test(form.code);
  const last4Valid = !showBank || form.accountNumberLast4 === "" || /^\d{4}$/.test(form.accountNumberLast4);
  // Customers and suppliers: receivable or payable ledgers, or ledgers under Sundry Debtors / Creditors.
  const showParty = Boolean(account?.partyType) || ["RECEIVABLE", "PAYABLE"].includes(form.subtype);
  const gstinValid = !showParty || form.gstin === "" || validGstin(form.gstin);
  const panValid = !showParty || form.pan === "" || /^[A-Z]{5}\d{4}[A-Z]$/.test(form.pan);
  const emailValid = !showParty || form.email === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email);
  const isCustomer = account?.partyType === "DEBTOR" || (!account?.partyType && form.subtype === "RECEIVABLE");
  const rateValid = !isCustomer || form.interestRate === "" || /^\d{1,2}(\.\d{1,2})?$/.test(form.interestRate);
  const limitValid = !isCustomer || form.creditLimit === "" || /^\d{1,15}(\.\d{1,2})?$/.test(form.creditLimit.replace(/,/g, ""));
  const daysValid = !showParty || form.creditDays === "" || (/^\d{1,3}$/.test(form.creditDays) && Number(form.creditDays) <= 365);
  const isSupplier = showParty && !isCustomer;
  const udyamValid = !isSupplier || !form.msmeType || /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(form.udyamNumber);
  const msmeDaysValid = !isSupplier || !form.msmeType || form.msmeAgreedDays === "" || (/^\d{1,2}$/.test(form.msmeAgreedDays) && Number(form.msmeAgreedDays) >= 1 && Number(form.msmeAgreedDays) <= 45);
  const deactivateBlocked = account && account.isActive && account.activeCategoryCount > 0;

  function setType(type: AccountTypeKey) {
    setForm((f) => ({ ...f, type, subtype: SUBTYPES_BY_TYPE[type].includes(f.subtype) ? f.subtype : "" }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      code: form.code,
      name: form.name,
      ...(account?.isSystem ? {} : { type: form.type, subtype: form.subtype || null }),
      description: form.description || null,
      bankName: showBank ? form.bankName || null : null,
      accountNumberLast4: showBank ? form.accountNumberLast4 || null : null,
      ...(showParty ? { gstin: form.gstin || null, pan: form.pan || null, state: form.state || null, address: form.address || null, email: form.email || null, phone: form.phone || null } : {}),
      ...(isCustomer ? { interestRate: form.interestRate || null, creditLimit: form.creditLimit || null } : {}),
      ...(showParty ? { creditDays: form.creditDays === "" ? null : Number(form.creditDays) } : {}),
      ...(isSupplier
        ? { msmeType: form.msmeType || null, udyamNumber: form.msmeType ? form.udyamNumber || null : null, msmeActivity: form.msmeType ? form.msmeActivity || null : null, msmeAgreedDays: form.msmeType && form.msmeAgreedDays !== "" ? Number(form.msmeAgreedDays) : null }
        : {}),
      ...(form.type === "EXPENSE" ? { itcUse: form.itcUse === "ELIGIBLE" ? null : form.itcUse } : {}),
      ...(account?.isSystem || currencyLock ? {} : { currency: showCurrency ? form.currency || null : null }),
      ...(account?.isSystem ? {} : { isActive: form.isActive }),
    };
    const res = account
      ? await run(`/api/w/${workspaceId}/accounts/${account.id}`, { method: "PATCH", body }, { success: `${form.name} updated` })
      : await run(`/api/w/${workspaceId}/accounts`, { method: "POST", body }, { success: `${form.name} created` });
    if (res) onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent
        title={account ? `Edit ${account.name}` : "New account"}
        description={account ? `${account.code} · ${ACCOUNT_TYPE_INFO[account.type].label}` : "Add a ledger account to the chart of accounts."}
        className="max-w-xl"
      >
        <form onSubmit={submit} className="space-y-4">
          {account?.isSystem && <Alert variant="info">This is a system account used by the accounting engine. You can rename it, but not change its type or deactivate it.</Alert>}
          <div className="grid gap-4 sm:grid-cols-[1fr_1.6fr]">
            <FormField label="Code" htmlFor="acc-code" required error={form.code && !codeValid ? "Uppercase letters, digits and single dashes" : null} hint="e.g. BANK-HDFC">
              <Input
                id="acc-code"
                value={form.code}
                onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase().replace(/\s+/g, "-") }))}
                maxLength={30}
                className="font-mono uppercase"
                aria-invalid={Boolean(form.code) && !codeValid}
                required
              />
            </FormField>
            <FormField label="Name" htmlFor="acc-name" required>
              <Input id="acc-name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} maxLength={120} required />
            </FormField>
            <FormField label="Type" htmlFor="acc-type" required hint={typeLock ?? ACCOUNT_TYPE_INFO[form.type].description}>
              <NativeSelect id="acc-type" value={form.type} onChange={(e) => setType(e.target.value as AccountTypeKey)} disabled={Boolean(typeLock)}>
                {ACCOUNT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {ACCOUNT_TYPE_INFO[t].label}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Subtype" htmlFor="acc-subtype" hint="Bank, cash and wallet accounts can pay or receive money.">
              <NativeSelect id="acc-subtype" value={form.subtype} onChange={(e) => setForm((f) => ({ ...f, subtype: e.target.value }))} disabled={account?.isSystem}>
                <option value="">None</option>
                {subtypeOptions.map((s) => (
                  <option key={s} value={s}>
                    {subtypeLabel(s)}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          </div>
          {showCurrency && !account?.isSystem && (
            <FormField
              label="Currency"
              htmlFor="acc-currency"
              hint={currencyLock ?? `For an account held in a foreign currency, such as an EEFC or a USD account. Its balance is kept in that currency too, and every voucher on it is entered in that currency.`}
            >
              <NativeSelect id="acc-currency" value={form.currency} onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))} disabled={Boolean(currencyLock)}>
                <option value="">{baseCurrency} (the books&apos; currency)</option>
                {CURRENCIES.filter((c) => c !== baseCurrency).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
          {showBank && (
            <div className="grid gap-4 rounded-lg border bg-muted/30 p-3 sm:grid-cols-[1.6fr_1fr]">
              <FormField label={form.subtype === "CREDIT_CARD" ? "Card issuer / bank" : "Bank name"} htmlFor="acc-bank">
                <Input id="acc-bank" value={form.bankName} onChange={(e) => setForm((f) => ({ ...f, bankName: e.target.value }))} maxLength={120} placeholder="e.g. HDFC Bank" />
              </FormField>
              <FormField label="Last 4 digits" htmlFor="acc-last4" error={!last4Valid ? "Enter exactly 4 digits" : null} hint="Never store full numbers.">
                <Input
                  id="acc-last4"
                  value={form.accountNumberLast4}
                  onChange={(e) => setForm((f) => ({ ...f, accountNumberLast4: e.target.value.replace(/\D/g, "").slice(0, 4) }))}
                  inputMode="numeric"
                  className="font-mono"
                  placeholder="1234"
                  aria-invalid={!last4Valid}
                />
              </FormField>
            </div>
          )}
          {showParty && (
            <div className="grid gap-4 rounded-lg border bg-muted/30 p-3 sm:grid-cols-2">
              <FormField label="GSTIN" htmlFor="acc-gstin" error={!gstinValid ? "Check all 15 characters" : null} hint="Filled in on their invoices.">
                <Input
                  id="acc-gstin"
                  value={form.gstin}
                  onChange={(e) => {
                    const gstin = e.target.value.toUpperCase().trim().slice(0, 15);
                    setForm((f) => ({ ...f, gstin, state: validGstin(gstin) ? gstin.slice(0, 2) : f.state }));
                  }}
                  className="font-mono uppercase"
                  autoComplete="off"
                  aria-invalid={!gstinValid}
                />
              </FormField>
              <FormField label="PAN" htmlFor="acc-pan" error={!panValid ? "10 characters, like ABCDE1234F" : null}>
                <Input id="acc-pan" value={form.pan} onChange={(e) => setForm((f) => ({ ...f, pan: e.target.value.toUpperCase().trim().slice(0, 10) }))} className="font-mono uppercase" autoComplete="off" aria-invalid={!panValid} />
              </FormField>
              <FormField label="State" htmlFor="acc-state">
                <NativeSelect id="acc-state" value={form.state} onChange={(e) => setForm((f) => ({ ...f, state: e.target.value }))}>
                  <option value="">Not specified</option>
                  {STATE_OPTIONS.map(([code, name]) => (
                    <option key={code} value={code}>
                      {code} · {name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField label="Address" htmlFor="acc-address" className="sm:col-span-2">
                <Textarea id="acc-address" value={form.address} onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))} maxLength={400} rows={2} className="min-h-[60px]" placeholder="Street, city, PIN code" />
              </FormField>
              <FormField label="Email" htmlFor="acc-email" error={!emailValid ? "Check the email address" : null} hint={isCustomer ? "Payment reminders go here." : undefined}>
                <Input id="acc-email" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value.trim() }))} maxLength={160} autoComplete="off" aria-invalid={!emailValid} />
              </FormField>
              <FormField label="Phone" htmlFor="acc-phone">
                <Input id="acc-phone" type="tel" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} maxLength={20} autoComplete="off" />
              </FormField>
              {isCustomer && (
                <FormField label="Credit limit" htmlFor="acc-limit" error={!limitValid ? "An amount such as 50000" : null} hint="The most they may owe. An invoice past it needs a tick to save. Empty: no limit.">
                  <Input id="acc-limit" inputMode="decimal" value={form.creditLimit} onChange={(e) => setForm((f) => ({ ...f, creditLimit: e.target.value.trim() }))} className="tabular" aria-invalid={!limitValid} />
                </FormField>
              )}
              <FormField label="Credit days" htmlFor="acc-days" error={!daysValid ? "0 to 365 days" : null} hint={isCustomer ? "Days they have to pay; sets the due date on invoices." : "Days you have to pay; sets the due date on bills."}>
                <Input id="acc-days" inputMode="numeric" value={form.creditDays} onChange={(e) => setForm((f) => ({ ...f, creditDays: e.target.value.trim() }))} className="tabular" aria-invalid={!daysValid} />
              </FormField>
              {isCustomer && (
                <FormField label="Interest on late payment (% a year)" htmlFor="acc-rate" error={!rateValid ? "A rate such as 18, or 0 for none" : null} hint="Empty uses the workspace rate; 0 charges none." className="sm:col-span-2">
                  <Input id="acc-rate" inputMode="decimal" value={form.interestRate} onChange={(e) => setForm((f) => ({ ...f, interestRate: e.target.value.trim() }))} className="tabular sm:max-w-40" aria-invalid={!rateValid} />
                </FormField>
              )}
              {isSupplier && (
                <FormField label="MSME (Udyam) registration" htmlFor="acc-msme" hint="Micro and small suppliers must be paid within 15 days, or the days agreed in writing (at most 45).">
                  <NativeSelect id="acc-msme" value={form.msmeType} onChange={(e) => setForm((f) => ({ ...f, msmeType: e.target.value }))}>
                    <option value="">Not an MSME</option>
                    <option value="MICRO">Micro enterprise</option>
                    <option value="SMALL">Small enterprise</option>
                    <option value="MEDIUM">Medium enterprise</option>
                  </NativeSelect>
                </FormField>
              )}
              {isSupplier && form.msmeType && (
                <>
                  <FormField label="Udyam number" htmlFor="acc-udyam" required error={!udyamValid ? "Like UDYAM-TN-02-0012345" : null}>
                    <Input id="acc-udyam" value={form.udyamNumber} onChange={(e) => setForm((f) => ({ ...f, udyamNumber: e.target.value.toUpperCase().replace(/\s/g, "").slice(0, 19) }))} className="font-mono uppercase" autoComplete="off" placeholder="UDYAM-TN-02-0012345" aria-invalid={!udyamValid} />
                  </FormField>
                  <FormField label="Their activity" htmlFor="acc-msme-activity" hint="Traders registered on Udyam are outside the payment-time rule.">
                    <NativeSelect id="acc-msme-activity" value={form.msmeActivity} onChange={(e) => setForm((f) => ({ ...f, msmeActivity: e.target.value }))}>
                      <option value="">Not known</option>
                      <option value="MANUFACTURING">Manufacturing</option>
                      <option value="SERVICES">Services</option>
                      <option value="TRADING">Trading (retail or wholesale)</option>
                    </NativeSelect>
                  </FormField>
                  <FormField label="Days agreed in writing" htmlFor="acc-msme-days" error={!msmeDaysValid ? "1 to 45 days" : null} hint="Empty: no written agreement, so 15 days.">
                    <Input id="acc-msme-days" inputMode="numeric" value={form.msmeAgreedDays} onChange={(e) => setForm((f) => ({ ...f, msmeAgreedDays: e.target.value.trim() }))} className="tabular sm:max-w-40" aria-invalid={!msmeDaysValid} />
                  </FormField>
                </>
              )}
            </div>
          )}
          {form.type === "EXPENSE" && (
            <FormField label="GST on bills booked here" htmlFor="acc-itc" hint={ITC_HINT[isItcUse(form.itcUse) ? form.itcUse : "ELIGIBLE"] + " Each bill can still choose."}>
              <NativeSelect id="acc-itc" value={form.itcUse} onChange={(e) => setForm((f) => ({ ...f, itcUse: e.target.value }))}>
                {ITC_USES.map((u) => (
                  <option key={u} value={u}>
                    {ITC_LABEL[u]}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
          <FormField label="Description" htmlFor="acc-desc">
            <Textarea id="acc-desc" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} maxLength={500} rows={2} className="min-h-[60px]" />
          </FormField>
          {!account?.isSystem && (
            <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Active</p>
                <p className="text-xs text-muted-foreground">
                  {deactivateBlocked
                    ? `${account?.activeCategoryCount} active categor${account?.activeCategoryCount === 1 ? "y uses" : "ies use"} this account. Deactivate or relink them first.`
                    : "Inactive accounts keep their history but cannot be used in new entries."}
                </p>
              </div>
              <Switch checked={form.isActive} onCheckedChange={(v) => setForm((f) => ({ ...f, isActive: v }))} disabled={Boolean(deactivateBlocked) && form.isActive} aria-label="Active" />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={!codeValid || form.name.trim().length < 2 || !last4Valid || !gstinValid || !panValid || !emailValid || !rateValid || !limitValid || !daysValid || !udyamValid || !msmeDaysValid}>
              {account ? "Save changes" : "Create account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewAccountButton({ workspaceId, baseCurrency }: { workspaceId: string; baseCurrency: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus /> New account
      </Button>
      {open && <AccountDialog workspaceId={workspaceId} account={null} baseCurrency={baseCurrency} onClose={() => setOpen(false)} />}
    </>
  );
}
