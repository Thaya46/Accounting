import type { InvoiceProfile } from "@prisma/client";
import { states } from "@/lib/accounting/gst-india";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { FILE_INPUT, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { saveInvoiceProfile } from "./invoice-actions";
import { TRADE, TRADE_KINDS, TRADE_PREFIX_FIELD, type TradeKind } from "@/lib/accounting/trade-kinds";

const STATE_OPTIONS = Object.entries(states).sort(([a], [b]) => a.localeCompare(b));

export function InvoiceProfileCard({ workspaceId, profile, nextNumbers }: { workspaceId: string; profile: InvoiceProfile | null; nextNumbers: { sales: string; credit: string; debit: string; trade: Record<TradeKind, string> } }) {
  const p = profile;
  return (
    <Card id="invoice-details" className="mb-6 scroll-mt-24">
      <CardHeader>
        <CardTitle>Invoice details</CardTitle>
        <CardDescription>What your printed invoices show: your address, bank details and terms. Your GSTIN and legal name come from Indian GST exports.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActionForm customMessage action={saveInvoiceProfile.bind(null, workspaceId)} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <FormField label="Business address" htmlFor="ip-address" className="sm:col-span-2 lg:col-span-2">
            <Textarea id="ip-address" name="address" rows={3} maxLength={400} defaultValue={p?.address ?? ""} placeholder="Street, city, PIN code" />
          </FormField>
          <FormField label="State" htmlFor="ip-state">
            <NativeSelect id="ip-state" name="stateCode" defaultValue={p?.stateCode ?? ""}>
              <option value="">Not specified</option>
              {STATE_OPTIONS.map(([code, name]) => (
                <option key={code} value={code}>
                  {code} · {name}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField label="PAN" htmlFor="ip-pan">
            <Input id="ip-pan" name="pan" maxLength={10} defaultValue={p?.pan ?? ""} className="font-mono uppercase" placeholder="ABCDE1234F" />
          </FormField>
          <FormField label="TAN" htmlFor="ip-tan" hint="For TDS certificates and returns.">
            <Input id="ip-tan" name="tan" maxLength={10} defaultValue={p?.tan ?? ""} className="font-mono uppercase" placeholder="CHEA12345B" />
          </FormField>
          <FormField label="Phone" htmlFor="ip-phone">
            <Input id="ip-phone" name="phone" type="tel" maxLength={20} defaultValue={p?.phone ?? ""} />
          </FormField>
          <FormField label="Email on invoices" htmlFor="ip-email">
            <Input id="ip-email" name="email" type="email" maxLength={200} defaultValue={p?.email ?? ""} />
          </FormField>
          <FormField label="Invoice number prefix" htmlFor="ip-prefix" hint={`Next sales invoice: ${nextNumbers.sales}`}>
            <Input id="ip-prefix" name="salesPrefix" maxLength={5} defaultValue={p?.salesPrefix ?? "INV"} className="font-mono uppercase" required />
          </FormField>
          <FormField label="Authorised signatory" htmlFor="ip-sign">
            <Input id="ip-sign" name="signatory" maxLength={120} defaultValue={p?.signatory ?? ""} placeholder="Name printed under the signature line" />
          </FormField>

          <FormField label="Bank name" htmlFor="ip-bank">
            <Input id="ip-bank" name="bankName" maxLength={120} defaultValue={p?.bankName ?? ""} />
          </FormField>
          <FormField label="Account number" htmlFor="ip-acct">
            <Input id="ip-acct" name="bankAccount" maxLength={20} defaultValue={p?.bankAccount ?? ""} className="font-mono" autoComplete="off" />
          </FormField>
          <FormField label="IFSC" htmlFor="ip-ifsc">
            <Input id="ip-ifsc" name="bankIfsc" maxLength={11} defaultValue={p?.bankIfsc ?? ""} className="font-mono uppercase" />
          </FormField>
          <FormField label="Branch" htmlFor="ip-branch">
            <Input id="ip-branch" name="bankBranch" maxLength={120} defaultValue={p?.bankBranch ?? ""} />
          </FormField>
          <FormField label="UPI ID" htmlFor="ip-upi" hint="Printed with a QR code customers can scan to pay.">
            <Input id="ip-upi" name="upiId" maxLength={200} defaultValue={p?.upiId ?? ""} placeholder="business@bank" />
          </FormField>
          <FormField label="Terms and conditions" htmlFor="ip-terms" className="sm:col-span-2 lg:col-span-3">
            <Textarea id="ip-terms" name="terms" rows={2} maxLength={1000} defaultValue={p?.terms ?? ""} placeholder="e.g. Payment due within 30 days. Goods once sold will not be taken back." />
          </FormField>
          <FormField label="Credit note prefix" htmlFor="ip-cn-prefix" hint={`Next: ${nextNumbers.credit}`}>
            <Input id="ip-cn-prefix" name="creditPrefix" maxLength={5} defaultValue={p?.creditPrefix ?? "CN"} className="font-mono uppercase" required />
          </FormField>
          <FormField label="Debit note prefix" htmlFor="ip-dn-prefix" hint={`Next: ${nextNumbers.debit}`}>
            <Input id="ip-dn-prefix" name="debitPrefix" maxLength={5} defaultValue={p?.debitPrefix ?? "DN"} className="font-mono uppercase" required />
          </FormField>
          <p className="col-span-full pt-2 text-xs font-medium text-muted-foreground">Quotations, orders and notes. A new prefix applies to the next number; ones already made keep theirs.</p>
          {TRADE_KINDS.map((k) => (
            <FormField key={k} label={`${TRADE[k].label} prefix`} htmlFor={`ip-${k}`} hint={`Next: ${nextNumbers.trade[k]}`}>
              <Input id={`ip-${k}`} name={TRADE_PREFIX_FIELD[k]} maxLength={5} defaultValue={p?.[TRADE_PREFIX_FIELD[k]] ?? TRADE[k].prefix} className="font-mono uppercase" required />
            </FormField>
          ))}
          <FormField label="Logo" htmlFor="ip-logo" hint="PNG, JPEG or WebP, under 200 KB." className="sm:col-span-2">
            <div className="flex items-center gap-3">
              {p?.logo && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.logo} alt="Current logo" className="h-10 w-auto max-w-24 rounded border bg-white object-contain p-1" />
              )}
              <Input id="ip-logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" className={FILE_INPUT} />
            </div>
          </FormField>
          {p?.logo && (
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input type="checkbox" name="removeLogo" className="size-4" /> Remove the logo
            </label>
          )}
          <div className="flex flex-col gap-3 sm:col-span-2 lg:col-span-4 sm:flex-row sm:items-center sm:justify-end">
            <ActionMessage />
            <SubmitButton>Save invoice details</SubmitButton>
          </div>
        </ActionForm>
      </CardContent>
    </Card>
  );
}
