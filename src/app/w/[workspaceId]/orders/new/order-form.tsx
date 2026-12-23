"use client";

import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { states, validGstin } from "@/lib/accounting/gst-india";
import { GST_RATES, gstModeFor, invoiceTotals, lineAmounts, UQC, UQC_CODES, type GstMode } from "@/lib/accounting/invoice-math";
import { TRADE, type TradeKind } from "@/lib/accounting/trade-kinds";
import type { Prefill } from "@/lib/accounting/trade-documents";
import { formatMoney, type Decimal } from "@/lib/money";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Separator } from "@/components/ui/misc";
import type { StockOption } from "../../billing/form";
import { plain, quotePrice, type PriceEntry, type PriceLevelOption } from "@/lib/accounting/price-math";
import { saveTradeAction } from "../actions";
import { BatchFields, knownBatch, type BatchOption } from "@/components/inventory/batch-fields";
import { SerialFields, type SerialOption } from "@/components/inventory/serial-fields";
import { ShipToFields, type SavedShipTo } from "@/components/billing/ship-to-fields";

type Party = { id: string; name: string; gstin: string | null; state: string | null; address: string | null; priceLevelId?: string | null };
type Line = { key: number; name: string; hsn: string; unit: string; qty: string; price: string; discount: string; gstRate: string; stockItem: string; godown: string; sourceLine: string; priced?: boolean; batch?: string; expiry?: string; serials?: string };

const QTY = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const STATE_OPTIONS = Object.entries(states).sort(([a], [b]) => a.localeCompare(b));
const stateOf = (gstin: string, ledgerState: string | null | undefined) => (validGstin(gstin) ? gstin.slice(0, 2) : ledgerState && Object.hasOwn(states, ledgerState) ? ledgerState : "");

export function OrderForm(p: {
  workspaceId: string;
  kind: TradeKind;
  parties: Party[];
  registrations: { id: string; gstin: string; legalName: string }[];
  stockItems: StockOption[];
  godowns: { id: string; name: string }[];
  today: string;
  requestId: string;
  currency: string;
  nextNumber: string;
  prefill: Prefill | null;
  priceLevels?: PriceLevelOption[];
  prices?: PriceEntry[];
  batches?: BatchOption[];
  /** Units of serial-numbered items in stock. */
  serials?: SerialOption[];
  /** Where customers' goods were delivered before. */
  shipAddresses?: SavedShipTo[];
}) {
  const info = TRADE[p.kind];
  const movesStock = info.stock !== 0;
  const pre = p.prefill;
  const [party, setParty] = React.useState(pre?.party ?? "");
  const [registration, setRegistration] = React.useState(pre?.registration || (p.registrations.length === 1 ? p.registrations[0].id : ""));
  const [partyGstin, setPartyGstin] = React.useState(pre?.partyGstin ?? "");
  const [place, setPlace] = React.useState(pre?.place ?? "");
  const [gst, setGst] = React.useState<GstMode>(pre?.gst ?? "none");
  const firstGodown = p.godowns[0]?.id ?? "";
  const blank = (key: number, gstRate = "18"): Line => ({ key, name: "", hsn: "", unit: "NOS", qty: "1", price: "", discount: "", gstRate, stockItem: "", godown: firstGodown, sourceLine: "" });
  const [lines, setLines] = React.useState<Line[]>(() => (pre ? pre.lines.map((l, key) => ({ ...l, key, godown: l.godown || firstGodown })) : [blank(0)]));
  const nextKey = React.useRef(lines.length);
  const priceLevels = p.priceLevels ?? [];
  const prices = p.prices ?? [];
  const [level, setLevel] = React.useState(() => (info.sale ? (p.parties.find((a) => a.id === pre?.party)?.priceLevelId ?? "") : ""));
  const [date, setDate] = React.useState(p.today);

  const selected = p.parties.find((a) => a.id === party);
  const ourState = p.registrations.find((r) => r.id === registration)?.gstin.slice(0, 2) ?? "";
  const partyState = stateOf(partyGstin, selected?.state);
  const expected = registration ? gstModeFor(info.sale ? ourState : partyState, place) : null;
  React.useEffect(() => {
    if (expected) setGst(expected);
  }, [expected]);
  const choose = (id: string) => {
    setParty(id);
    const a = p.parties.find((x) => x.id === id);
    const gstin = a?.gstin ?? "";
    setPartyGstin(gstin);
    setPlace(info.sale ? stateOf(gstin, a?.state) : ourState || stateOf(gstin, a?.state));
    const nextLevel = info.sale ? (a?.priceLevelId ?? "") : "";
    if (nextLevel !== level) reprice(nextLevel);
  };

  const taxed = gst !== "none";
  const totals = invoiceTotals(lines, gst);
  const money = (v: Decimal) => formatMoney(v, p.currency, { decimals: true });
  const set = (key: number, patch: Partial<Line>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  // A customer on a price level gets its prices, with quantity breaks; anyone else the item's own price.
  const quote = (s: StockOption, qty: string, lvl = level): Partial<Line> => {
    if (!info.sale) return s.purchaseRate ? { price: plain(s.purchaseRate), priced: false } : { priced: false };
    const q = quotePrice(priceLevels, prices, lvl, s, date, qty);
    return q ? { price: plain(q.price), discount: q.discount, priced: Boolean(q.level) } : { priced: false };
  };
  const pickStock = (line: Line, id: string) => {
    const s = p.stockItems.find((x) => x.id === id);
    if (!s) return set(line.key, { stockItem: "", priced: false });
    set(line.key, { stockItem: s.id, name: s.name, hsn: s.hsn ?? "", unit: s.unit, gstRate: String(Number(s.gstRate)), ...quote(s, line.qty) });
  };
  // Switching to an item's second unit scales the rate with it: a box of 12 costs 12 pieces.
  const factorOf = (s: StockOption, unit: string) => (s.altUnit && s.altFactor && unit === s.altUnit ? Number(s.altFactor) : 1);
  const pickUnit = (line: Line, unit: string) => {
    const s = p.stockItems.find((x) => x.id === line.stockItem);
    if (!s) return set(line.key, { unit });
    const price = /^\d+(\.\d+)?$/.test(line.price) ? ((Number(line.price) / factorOf(s, line.unit)) * factorOf(s, unit)).toFixed(2) : line.price;
    set(line.key, { unit, price, priced: false });
  };
  const reprice = (lvl: string) => {
    setLevel(lvl);
    setLines((list) =>
      list.map((l) => {
        const s = !l.sourceLine && p.stockItems.find((x) => x.id === l.stockItem);
        return s ? { ...l, ...quote(s, l.qty, lvl) } : l;
      }),
    );
  };
  const changeQty = (line: Line, qty: string) => {
    const s = line.priced && p.stockItems.find((x) => x.id === line.stockItem);
    set(line.key, { qty, ...(s ? quote(s, qty) : {}) });
  };
  const levelName = priceLevels.find((l) => l.id === level)?.name;
  const stockHint = (line: Line) => {
    if (line.sourceLine) return `From ${pre?.source.number}`;
    const s = p.stockItems.find((x) => x.id === line.stockItem);
    if (!s) return "Leave blank for services and anything not kept in stock.";
    const here = movesStock ? Number(s.onHand[line.godown] ?? 0) : Object.values(s.onHand).reduce((t, q) => t + Number(q), 0);
    const where = movesStock && p.godowns.length > 1 ? ` in ${p.godowns.find((g) => g.id === line.godown)?.name ?? "this godown"}` : "";
    return `${QTY.format(here)} ${s.unit}${where} in stock today`;
  };
  const gstinProblem = partyGstin && !validGstin(partyGstin) ? "This GSTIN doesn't look right. Check all 15 characters." : null;

  return (
    <ActionForm customMessage action={saveTradeAction.bind(null, p.workspaceId)} className="grid items-start gap-6 lg:grid-cols-3">
      <input type="hidden" name="requestId" value={p.requestId} />
      <input type="hidden" name="kind" value={p.kind} />
      <Card className="min-w-0 lg:col-span-2">
        <CardHeader>
          <CardTitle>{info.label}</CardTitle>
          <CardDescription>
            {pre ? `Made from ${TRADE[pre.source.kind].label.toLowerCase()} ${pre.source.number}. Change quantities or remove lines that aren't part of this one.` : info.description}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={info.sale ? "Customer" : "Supplier"} htmlFor="o-party" required>
              <NativeSelect id="o-party" name="party" required value={party} onChange={(e) => choose(e.target.value)} disabled={Boolean(pre)}>
                <option value="">Choose a ledger…</option>
                {p.parties.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </NativeSelect>
              {pre && <input type="hidden" name="party" value={party} />}
            </FormField>
            <FormField label="Number" htmlFor="o-number" hint="Given when you save.">
              <Input id="o-number" value={p.nextNumber} readOnly disabled className="font-mono" />
            </FormField>
            <FormField label="Date" htmlFor="o-date" required>
              <Input id="o-date" type="date" name="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </FormField>
            {info.due && (
              <FormField label={info.due} htmlFor="o-due">
                <Input id="o-due" type="date" name="due" />
              </FormField>
            )}
            <FormField label={info.reference} htmlFor="o-ref" hint={info.referenceHint} className={info.due ? "sm:col-span-2" : undefined}>
              <Input id="o-ref" name="reference" maxLength={100} defaultValue={pre?.reference ?? ""} />
            </FormField>
            {info.sale && !pre && priceLevels.length > 0 && (
              <FormField label="Price list" htmlFor="o-level" className="sm:col-span-2" hint={level ? `Stock items take ${levelName ?? "this level"}'s prices, with its quantity breaks.` : "Stock items take their own selling price."}>
                <NativeSelect id="o-level" value={level} onChange={(e) => reprice(e.target.value)}>
                  <option value="">Standard selling prices</option>
                  {priceLevels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            )}
          </div>

          {party && (
            <>
              <Separator />
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={info.sale ? "Customer GSTIN" : "Supplier GSTIN"} htmlFor="o-gstin" error={gstinProblem} hint="Leave blank if they aren't registered for GST.">
                  <Input
                    id="o-gstin"
                    name="partyGstin"
                    maxLength={15}
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono uppercase"
                    value={partyGstin}
                    onChange={(e) => {
                      const v = e.target.value.toUpperCase().trim();
                      setPartyGstin(v);
                      if (info.sale && validGstin(v)) setPlace(v.slice(0, 2));
                    }}
                  />
                </FormField>
                <FormField label="Place of supply" htmlFor="o-place">
                  <NativeSelect id="o-place" name="place" value={place} onChange={(e) => setPlace(e.target.value)}>
                    <option value="">Not specified</option>
                    {STATE_OPTIONS.map(([code, name]) => (
                      <option key={code} value={code}>
                        {code} · {name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
                <FormField label={info.sale ? "Customer address" : "Supplier address"} htmlFor="o-address" className="sm:col-span-2">
                  <Textarea key={party} id="o-address" name="partyAddress" rows={2} maxLength={400} defaultValue={selected?.address ?? ""} placeholder="Street, city, PIN code" />
                </FormField>
                {info.sale && selected && (
                  <ShipToFields
                    key={`ship-${party}`} idPrefix="o" partyId={party} customer={selected.name} customerGstin={partyGstin} customerState={partyState}
                    initial={pre && pre.party === party ? pre.shipTo : null} saved={p.shipAddresses ?? []} onPlace={(state) => { if (state) setPlace(state); }}
                  />
                )}
              </div>
            </>
          )}

          <Separator />
          <div className="space-y-3">
            <CardTitle>Items</CardTitle>
            <datalist id="o-gst-rates">
              {GST_RATES.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            {lines.map((line, i) => {
              const amounts = lineAmounts(line, gst);
              const linked = Boolean(line.sourceLine);
              const showGodown = movesStock && p.godowns.length > 1 && line.stockItem;
              return (
                <div key={line.key} className="grid grid-cols-2 items-end gap-3 rounded-xl border border-border/70 bg-muted/30 p-3 sm:grid-cols-12">
                  <input type="hidden" name="stockItem" value={line.stockItem} />
                  <input type="hidden" name="godown" value={line.stockItem ? line.godown : ""} />
                  <input type="hidden" name="sourceLine" value={line.sourceLine} />
                  {(p.stockItems.length > 0 || linked) && (
                    <>
                      <FormField label="Stock item" htmlFor={`o-stock-${line.key}`} className={showGodown ? "col-span-2 sm:col-span-7" : "col-span-2 sm:col-span-12"} hint={stockHint(line)}>
                        <NativeSelect id={`o-stock-${line.key}`} value={line.stockItem} disabled={linked} onChange={(e) => pickStock(line, e.target.value)}>
                          <option value="">Not a stock item</option>
                          {p.stockItems.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </NativeSelect>
                      </FormField>
                      {showGodown && (
                        <FormField label={info.stock < 0 ? "From godown" : "Into godown"} htmlFor={`o-godown-${line.key}`} className="col-span-2 sm:col-span-5">
                          <NativeSelect id={`o-godown-${line.key}`} value={line.godown} onChange={(e) => set(line.key, { godown: e.target.value })}>
                            {p.godowns.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </NativeSelect>
                        </FormField>
                      )}
                    </>
                  )}
                  {(() => {
                    // Delivery and receipt notes of items kept in batches name the batch.
                    const s = movesStock ? p.stockItems.find((x) => x.id === line.stockItem && x.batchWise) : undefined;
                    const sn = movesStock ? p.stockItems.find((x) => x.id === line.stockItem && x.serialNumbers) : undefined;
                    const inward = info.stock > 0;
                    return (
                      <>
                        <input type="hidden" name="serials" value={sn ? line.serials ?? "" : ""} />
                        {sn && (
                          <SerialFields
                            id={`o-serials-${line.key}`} itemId={sn.id} godownId={line.godown} unit={sn.unit} qty={line.qty} inward={inward}
                            serials={p.serials ?? []} value={line.serials ?? ""} onChange={(serials) => set(line.key, { serials })}
                          />
                        )}
                        <input type="hidden" name="batch" value={s ? line.batch ?? "" : ""} />
                        <input type="hidden" name="expiry" value={s && inward && !knownBatch(p.batches ?? [], s.id, line.batch) ? line.expiry ?? "" : ""} />
                        {s && (
                          <div className="col-span-2 grid grid-cols-2 gap-3 sm:col-span-12 sm:grid-cols-12">
                            <BatchFields
                              id={`o-batch-${line.key}`} itemId={s.id} unit={s.unit} expiryDates={s.expiryDates} godownId={line.godown}
                              inward={inward} selling={!inward} date={date} batches={p.batches ?? []} batch={line.batch ?? ""} expiry={line.expiry ?? ""} onChange={(patch) => set(line.key, patch)}
                            />
                          </div>
                        )}
                      </>
                    );
                  })()}
                  <FormField label="Description" htmlFor={`o-name-${line.key}`} className="col-span-2 sm:col-span-6">
                    <Input id={`o-name-${line.key}`} name="item" maxLength={120} required value={line.name} onChange={(e) => set(line.key, { name: e.target.value })} />
                  </FormField>
                  <FormField label="HSN / SAC" htmlFor={`o-hsn-${line.key}`} className="sm:col-span-3">
                    <Input id={`o-hsn-${line.key}`} name="hsn" inputMode="numeric" pattern="\d{4}|\d{6}|\d{8}" title="4, 6 or 8 digits" maxLength={8} className="font-mono" value={line.hsn} onChange={(e) => set(line.key, { hsn: e.target.value })} />
                  </FormField>
                  <FormField label="Unit" htmlFor={`o-unit-${line.key}`} className="sm:col-span-3">
                    {line.stockItem && <input type="hidden" name="unit" value={line.unit} />}
                    {(() => {
                      const s = line.stockItem ? p.stockItems.find((x) => x.id === line.stockItem) : undefined;
                      const choices = line.stockItem ? (s?.altUnit && !line.sourceLine ? [s.unit, s.altUnit] : [line.unit]) : UQC_CODES;
                      return (
                        <NativeSelect id={`o-unit-${line.key}`} name={line.stockItem ? undefined : "unit"} value={line.unit} disabled={choices.length === 1} onChange={(e) => pickUnit(line, e.target.value)}>
                          {choices.map((u) => (
                            <option key={u} value={u}>
                              {u} · {UQC[u as keyof typeof UQC] ?? u}
                            </option>
                          ))}
                        </NativeSelect>
                      );
                    })()}
                  </FormField>
                  <FormField label="Quantity" htmlFor={`o-qty-${line.key}`} className="sm:col-span-2">
                    <Input id={`o-qty-${line.key}`} name="qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={line.qty} onChange={(e) => changeQty(line, e.target.value)} />
                  </FormField>
                  <FormField label={line.priced && levelName ? `Rate (${levelName})` : "Rate"} htmlFor={`o-price-${line.key}`} className="sm:col-span-3">
                    <Input id={`o-price-${line.key}`} name="price" type="number" step=".01" min=".01" inputMode="decimal" placeholder="0.00" className="tabular" required value={line.price} onChange={(e) => set(line.key, { price: e.target.value, priced: false })} />
                  </FormField>
                  <FormField label="Disc. %" htmlFor={`o-disc-${line.key}`} className="sm:col-span-2">
                    <Input id={`o-disc-${line.key}`} name="discount" type="number" step=".01" min="0" max="100" inputMode="decimal" placeholder="0" className="tabular" value={line.discount} onChange={(e) => set(line.key, { discount: e.target.value, priced: false })} />
                  </FormField>
                  {taxed ? (
                    <FormField label="GST %" htmlFor={`o-gst-${line.key}`} className="sm:col-span-2">
                      <Input id={`o-gst-${line.key}`} name="lineRate" type="number" step=".01" min="0" max="99.99" list="o-gst-rates" inputMode="decimal" className="tabular" required value={line.gstRate} onChange={(e) => set(line.key, { gstRate: e.target.value })} />
                    </FormField>
                  ) : (
                    <input type="hidden" name="lineRate" value={line.gstRate || "0"} />
                  )}
                  <div className={taxed ? "flex items-center justify-end gap-1 sm:col-span-3" : "col-span-2 flex items-center justify-end gap-1 sm:col-span-5"}>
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
              onClick={() => setLines((list) => [...list, { ...blank(nextKey.current++, list.at(-1)?.gstRate ?? "18"), godown: list.at(-1)?.godown || firstGodown }])}
            >
              <Plus /> Add another item
            </Button>
          </div>

          <Separator />
          <div className="grid gap-4 sm:grid-cols-2">
            {p.registrations.length > 0 && (
              <FormField label="Your GSTIN" htmlFor="o-reg" hint={registration ? "Picks CGST + SGST or IGST from the states." : undefined}>
                <NativeSelect id="o-reg" name="registration" value={registration} onChange={(e) => setRegistration(e.target.value)}>
                  <option value="">Not a GST document</option>
                  {p.registrations.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.gstin} · {r.legalName}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            )}
            <FormField label="GST" htmlFor="o-gst">
              <NativeSelect id="o-gst" name="gst" value={gst} onChange={(e) => setGst(e.target.value as GstMode)}>
                <option value="none">No GST shown</option>
                <option value="local">CGST + SGST (same state)</option>
                <option value="interstate">IGST (another state)</option>
              </NativeSelect>
            </FormField>
            <FormField label={p.kind === "QUOTATION" ? "Terms and notes" : "Notes"} htmlFor="o-notes" className="sm:col-span-2" hint="Printed on the document.">
              <Textarea id="o-notes" name="notes" rows={2} maxLength={1000} placeholder={p.kind === "QUOTATION" ? "e.g. Prices include delivery. 50% advance with order." : undefined} />
            </FormField>
          </div>
        </CardContent>
      </Card>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Total</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="space-y-2 text-sm">
            <Row label="Subtotal" value={money(totals.gross)} />
            {totals.discount.gt(0) && <Row label="Discount" value={"− " + money(totals.discount)} />}
            {(totals.discount.gt(0) || taxed) && <Row label="Taxable value" value={money(totals.taxable)} />}
            {gst === "local" && (
              <>
                <Row label="CGST" value={money(totals.cgst)} />
                <Row label="SGST" value={money(totals.sgst)} />
              </>
            )}
            {gst === "interstate" && <Row label="IGST" value={money(totals.igst)} />}
            <div className="flex items-baseline justify-between gap-3 border-t pt-3">
              <dt className="font-medium">Total</dt>
              <dd className="text-xl font-semibold tracking-tight tabular">{money(totals.total)}</dd>
            </div>
          </dl>
          <ActionMessage />
          <SubmitButton className="w-full">Save {info.label.toLowerCase()}</SubmitButton>
          <p className="text-xs text-muted-foreground">
            {movesStock ? `Nothing goes to the ledger. Stock ${info.stock < 0 ? "goes out" : "comes in"} on this date.` : "Nothing goes to the ledger or stock."}
          </p>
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
