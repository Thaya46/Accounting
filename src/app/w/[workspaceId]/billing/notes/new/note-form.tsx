"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { invoiceTotals, lineAmounts, NOTE_REASON_CODES, NOTE_REASONS, UQC, UQC_CODES, type GstMode, type NoteKind } from "@/lib/accounting/invoice-math";
import { dec, formatMoney, type Decimal } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Alert, FormField } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Separator } from "@/components/ui/misc";
import { recordNote } from "../actions";
import { BatchFields, knownBatch, type BatchOption } from "@/components/inventory/batch-fields";
import { SerialFields, type SerialOption } from "@/components/inventory/serial-fields";

type Option = { id: string; name: string };
type Line = { key: number; name: string; hsn: string; unit: string; qty: string; price: string; discount: string; gstRate: string; stockItem: string; godown: string; batch?: string; expiry?: string;
  /** Serial-numbered items: the units returned, and the units on the original invoice or bill. */ serials?: string; invoiced?: string[];
  /** The ledger this line was booked to, when not the note's. */ account?: string };

export type NoteFormProps = {
  workspaceId: string;
  kind: NoteKind;
  mode: GstMode;
  /** The currency the note is priced in: the original document's. */
  currency: string;
  /** The books' currency, and the original's rate when it was in a foreign currency. */
  baseCurrency?: string;
  foreignRate?: string | null;
  /** Stock items kept in batches, and their batches. */
  batchItems?: { id: string; unit: string; expiryDates: boolean }[];
  batches?: BatchOption[];
  /** Stock items kept by serial number, and the units in stock. */
  serialItems?: { id: string; unit: string }[];
  serials?: SerialOption[];
  against: { id: string; number: string; date: string; total: string; party: string };
  remaining: string;
  rates: string[];
  lines: Omit<Line, "key">[];
  accounts: Option[];
  account: string;
  taxAccounts: Option[];
  taxAccount: string;
  nextNumber: string;
  today: string;
  requestId: string;
};

export function NoteForm(p: NoteFormProps) {
  const credit = p.kind === "CREDIT_NOTE";
  const taxed = p.mode !== "none";
  // Untaxed documents that still report a rate (under a LUT, bills of supply) keep it on their notes.
  const showRates = taxed || p.rates.some((r) => Number(r) > 0);
  const [lines, setLines] = React.useState<Line[]>(() => p.lines.map((l, key) => ({ ...l, key })));
  const nextKey = React.useRef(p.lines.length);
  const totals = invoiceTotals(lines.map((l) => ({ qty: l.qty, price: l.price, discount: l.discount, gstRate: l.gstRate })), p.mode);
  const money = (v: Decimal | string) => formatMoney(v, p.currency, { decimals: true });
  const over = totals.total.gt(p.remaining);
  const [reason, setReason] = React.useState("RETURN");
  const setLine = (key: number, patch: Partial<Line>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const doc = credit ? "invoice" : "bill";
  const [date, setDate] = React.useState(p.today);
  const batchItem = (line: Line) => (reason === "RETURN" ? p.batchItems?.find((s) => s.id === line.stockItem) : undefined);
  const serialItem = (line: Line) => (reason === "RETURN" ? p.serialItems?.find((s) => s.id === line.stockItem) : undefined);
  // The original had items on several ledgers: each line shows, and can change, its own.
  const splitLedgers = p.lines.some((l) => l.account);
  const inBase = p.foreignRate ? formatMoney(dec(totals.total.times(dec(p.foreignRate)).toFixed(2)), p.baseCurrency ?? "INR", { decimals: true }) : null;

  return (
    <ActionForm customMessage action={recordNote.bind(null, p.workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      <input type="hidden" name="requestId" value={p.requestId} />
      <input type="hidden" name="against" value={p.against.id} />

      <Card className="min-w-0 lg:col-span-2">
        <CardHeader>
          <CardTitle>
            {credit ? "Credit note" : "Debit note"} against {p.against.number}
          </CardTitle>
          <CardDescription>
            {credit ? "Reduces what" : "Reduces what you owe"} {p.against.party}
            {credit ? " owes you" : ""}, and the {credit ? "income and output GST" : "expense and input GST"} of the {doc} dated {p.against.date} ({money(p.against.total)}). Remove the lines that
            aren&apos;t affected and change the quantities or rates of the rest.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={credit ? "Credit note number" : "Debit note number"} htmlFor="n-ref" hint="Leave blank to use the next number.">
              <Input id="n-ref" name="reference" maxLength={16} placeholder={`Next: ${p.nextNumber}`} />
            </FormField>
            <FormField label="Date" htmlFor="n-date" required>
              <Input id="n-date" type="date" name="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </FormField>
            <FormField
              label="Reason"
              htmlFor="n-reason"
              required
              hint={
                reason === "RETURN" && lines.some((l) => l.stockItem)
                  ? `Returned stock items go ${credit ? "back into" : "out of"} the godown they ${credit ? "left" : "came into"}.`
                  : "Only returned goods take quantities off the HSN summary and move stock."
              }
            >
              <NativeSelect id="n-reason" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} required>
                {NOTE_REASON_CODES.map((r) => (
                  <option key={r} value={r}>
                    {NOTE_REASONS[r]}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label={credit ? "Income account reduced" : "Expense account reduced"} htmlFor="n-account" required>
              <NativeSelect id="n-account" name="account" defaultValue={p.account} required>
                <option value="">Choose an account…</option>
                {p.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {taxed && (
              <FormField label={credit ? "GST payable ledger" : "GST credit ledger"} htmlFor="n-tax" required className="sm:col-span-2">
                <NativeSelect id="n-tax" name="taxAccount" defaultValue={p.taxAccount} required>
                  <option value="">Choose a ledger…</option>
                  {p.taxAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            )}
          </div>
          {!taxed && <input type="hidden" name="taxAccount" value="" />}

          <Separator />

          <div className="space-y-3">
            <CardTitle>Items</CardTitle>
            {lines.map((line, i) => {
              const amounts = lineAmounts(line, p.mode);
              return (
                <div key={line.key} className="grid grid-cols-2 items-end gap-3 rounded-xl border border-border/70 bg-muted/30 p-3 sm:grid-cols-12">
                  <input type="hidden" name="stockItem" value={line.stockItem} />
                  <input type="hidden" name="godown" value={line.godown} />
                  <input type="hidden" name="batch" value={batchItem(line) ? line.batch ?? "" : ""} />
                  <input type="hidden" name="serials" value={serialItem(line) ? line.serials ?? "" : ""} />
                  <input type="hidden" name="expiry" value={batchItem(line) && credit && !knownBatch(p.batches ?? [], line.stockItem, line.batch) ? line.expiry ?? "" : ""} />
                  <input type="hidden" name="itemAccount" value={line.account ?? ""} />
                  {splitLedgers && (
                    <FormField label={credit ? "Income ledger" : "Expense ledger"} htmlFor={`n-ledger-${line.key}`} className="col-span-2 sm:col-span-12">
                      <NativeSelect id={`n-ledger-${line.key}`} value={line.account ?? ""} onChange={(e) => setLine(line.key, { account: e.target.value })}>
                        <option value="">The account above</option>
                        {p.accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                  )}
                  <FormField label="Description" htmlFor={`n-name-${line.key}`} className="col-span-2 sm:col-span-6" hint={line.stockItem ? "Stock item" : undefined}>
                    <Input id={`n-name-${line.key}`} name="item" maxLength={120} required value={line.name} onChange={(e) => setLine(line.key, { name: e.target.value })} />
                  </FormField>
                  <FormField label="HSN / SAC" htmlFor={`n-hsn-${line.key}`} className="sm:col-span-3">
                    <Input id={`n-hsn-${line.key}`} name="hsn" inputMode="numeric" pattern="\d{4}|\d{6}|\d{8}" title="4, 6 or 8 digits" maxLength={8} className="font-mono" value={line.hsn} onChange={(e) => setLine(line.key, { hsn: e.target.value })} />
                  </FormField>
                  <FormField label="Unit" htmlFor={`n-unit-${line.key}`} className="sm:col-span-3">
                    {line.stockItem && <input type="hidden" name="unit" value={line.unit} />}
                    <NativeSelect id={`n-unit-${line.key}`} name={line.stockItem ? undefined : "unit"} value={line.unit} disabled={Boolean(line.stockItem)} onChange={(e) => setLine(line.key, { unit: e.target.value })}>
                      {UQC_CODES.map((u) => (
                        <option key={u} value={u}>
                          {u} · {UQC[u]}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="Quantity" htmlFor={`n-qty-${line.key}`} className="sm:col-span-2">
                    <Input id={`n-qty-${line.key}`} name="qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={line.qty} onChange={(e) => setLine(line.key, { qty: e.target.value })} />
                  </FormField>
                  <FormField label={p.foreignRate ? `Rate (${p.currency})` : "Rate"} htmlFor={`n-price-${line.key}`} className="sm:col-span-3">
                    <Input id={`n-price-${line.key}`} name="price" type="number" step=".01" min=".01" inputMode="decimal" className="tabular" required value={line.price} onChange={(e) => setLine(line.key, { price: e.target.value })} />
                  </FormField>
                  <FormField label="Disc. %" htmlFor={`n-disc-${line.key}`} className="sm:col-span-2">
                    <Input id={`n-disc-${line.key}`} name="discount" type="number" step=".01" min="0" max="100" inputMode="decimal" placeholder="0" className="tabular" value={line.discount} onChange={(e) => setLine(line.key, { discount: e.target.value })} />
                  </FormField>
                  {showRates ? (
                    <FormField label={taxed ? "GST %" : "GST % (not charged)"} htmlFor={`n-gst-${line.key}`} className="sm:col-span-2">
                      <NativeSelect id={`n-gst-${line.key}`} name="lineRate" value={line.gstRate} onChange={(e) => setLine(line.key, { gstRate: e.target.value })}>
                        {p.rates.map((r) => (
                          <option key={r} value={r}>
                            {Number(r)}%
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                  ) : (
                    <input type="hidden" name="lineRate" value="0" />
                  )}
                  {batchItem(line) && (
                    <div className="col-span-2 grid grid-cols-2 gap-3 sm:col-span-12 sm:grid-cols-12">
                      <BatchFields
                        id={`n-batch-${line.key}`} itemId={line.stockItem} unit={batchItem(line)!.unit} expiryDates={batchItem(line)!.expiryDates} godownId={line.godown}
                        inward={credit} date={date} batches={p.batches ?? []} batch={line.batch ?? ""} expiry={line.expiry ?? ""} onChange={(patch) => setLine(line.key, patch)}
                      />
                    </div>
                  )}
                  {serialItem(line) && (
                    <SerialFields
                      id={`n-serials-${line.key}`} itemId={line.stockItem} godownId={line.godown} unit={serialItem(line)!.unit} qty={line.qty} inward={credit}
                      serials={p.serials ?? []} value={line.serials ?? ""} onChange={(serials) => setLine(line.key, { serials })}
                      suggest={line.invoiced?.length ? { label: credit ? "On the invoice:" : "On the bill:", serials: line.invoiced } : undefined}
                    />
                  )}
                  <div className={showRates ? "flex items-center justify-end gap-1 sm:col-span-3" : "col-span-2 flex items-center justify-end gap-1 sm:col-span-5"}>
                    <p className="min-w-20 text-right text-sm font-medium tabular" aria-label={`Line ${i + 1} total`}>
                      {money(amounts.total)}
                    </p>
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((list) => list.filter((x) => x.key !== line.key))}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              );
            })}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={lines.length >= 100}
              onClick={() => setLines((list) => [...list, { key: nextKey.current++, name: "", hsn: list.at(-1)?.hsn ?? "", unit: "NOS", qty: "1", price: "", discount: "", gstRate: p.rates[0] ?? "0", stockItem: "", godown: "" }])}
            >
              <Plus /> Add a line
            </Button>
          </div>

          <FormField label="Narration" htmlFor="n-narration" hint="Printed on the note.">
            <Textarea id="n-narration" name="narration" rows={2} maxLength={400} placeholder={credit ? "e.g. 2 units returned damaged" : "e.g. Short supply on delivery"} />
          </FormField>
        </CardContent>
      </Card>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Total</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="space-y-2 text-sm">
            <Row label="Taxable value" value={money(totals.taxable)} />
            {p.mode === "local" && (
              <>
                <Row label="CGST" value={money(totals.cgst)} />
                <Row label="SGST" value={money(totals.sgst)} />
              </>
            )}
            {p.mode === "interstate" && <Row label="IGST" value={money(totals.igst)} />}
            <div className="flex items-baseline justify-between gap-3 border-t pt-3">
              <dt className="font-medium">{credit ? "Credit" : "Debit"}</dt>
              <dd className="text-xl font-semibold tracking-tight tabular">{money(totals.total)}</dd>
            </div>
            {inBase && <Row label={`In ${p.baseCurrency} at ${p.foreignRate}`} value={inBase} />}
            <Row label={`Left on ${p.against.number}`} value={money(p.remaining)} />
          </dl>
          {over && <Alert variant="warning">This is more than is left to adjust on the {doc}.</Alert>}
          <ActionMessage />
          <SubmitButton className="w-full" disabled={over || !dec(totals.total).gt(0)}>
            {credit ? "Save credit note" : "Save debit note"}
          </SubmitButton>
          <p className="text-xs text-muted-foreground">Saved straight to the ledger, or sent for approval if your workspace requires it. You can print it once it&apos;s saved.</p>
        </CardContent>
      </Card>
    </ActionForm>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}
