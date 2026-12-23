"use client";

import * as React from "react";
import Link from "next/link";
import { ASSET_CLASSES, assetClass, basisFor, chargedBy, defaultResidual, fyOf, guessClass, taxValueBy, type Method } from "@/lib/accounting/asset-rules";
import { addDays, formatDate } from "@/lib/dates";
import { dec, formatMoney } from "@/lib/money";
import type { ActionResult } from "@/lib/action-result";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";

export type AssetFormValues = {
  name: string; code: string; classKey: string; accountId: string; cost: string; purchaseDate: string; putToUse: string; method: Method; lifeYears: string; residual: string; shifts: string;
  openingDate: string; openingDepreciation: string; taxRate: string; taxOpening: string; location: string; serialNumber: string; supplier: string; billNumber: string; note: string;
};
type Props = {
  workspaceId: string;
  action: (prev: ActionResult, data: FormData) => Promise<ActionResult>;
  ledgers: { id: string; name: string }[];
  startMonth: number;
  today: string;
  currency: string;
  /** What the asset holds now, or what is known from the entry it was bought with. */
  values: Partial<AssetFormValues>;
  editing?: { code: string; /** Depreciation is booked, so its cost, dates and ledger stay. */ locked: boolean };
  purchase?: { id: string; number: number; left: string };
};

const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const LIFE = /^\d{1,3}(\.\d{1,2})?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const num = { inputMode: "decimal" as const, autoComplete: "off", className: "tabular" };
const GROUPS = [...new Set(ASSET_CLASSES.map((c) => c.group))];

export function AssetForm({ workspaceId, action, ledgers, startMonth, today, currency, values, editing, purchase }: Props) {
  const ledgerName = (id: string) => ledgers.find((l) => l.id === id)?.name ?? "";
  const [name, setName] = React.useState(values.name ?? "");
  const [accountId, setAccountId] = React.useState(values.accountId ?? (ledgers.length === 1 ? ledgers[0].id : ""));
  const [cost, setCost] = React.useState(values.cost ?? "");
  const [quantity, setQuantity] = React.useState("1");
  const [bought, setBought] = React.useState(values.purchaseDate ?? "");
  const [used, setUsed] = React.useState(values.putToUse ?? values.purchaseDate ?? "");
  // Until it is chosen, the kind follows the name and the ledger; so do the life, residual value and tax rate.
  const [kindPicked, setKindPicked] = React.useState(values.classKey ?? "");
  const guess = (text: string, ledger: string) => {
    const own = guessClass(text);
    return own !== "OTHER" ? own : guessClass(ledgerName(ledger));
  };
  const classKey = kindPicked || guess(name, accountId);
  const kind = assetClass(classKey);
  const [method, setMethod] = React.useState<Method>(values.method ?? "SLM");
  const shownMethod: Method = classKey === "LAND" ? "NONE" : method === "NONE" && !editing ? "SLM" : method;
  const [life, setLife] = React.useState<string | null>(values.lifeYears ?? null);
  const lifeText = life ?? (kind.life ? String(kind.life) : "");
  const costOk = AMOUNT.test(cost) && dec(cost).gt(0);
  const [residual, setResidual] = React.useState<string | null>(values.residual ?? null);
  const residualText = residual ?? (costOk ? defaultResidual(classKey, cost) : "");
  const [shifts, setShifts] = React.useState(values.shifts ?? "1");
  const [taxRate, setTaxRate] = React.useState<string | null>(values.taxRate ?? null);
  const taxText = taxRate ?? (kind.tax === null ? "" : String(kind.tax));

  // Depreciation from before the register: up to the end of the last financial year, unless changed.
  const thisYear = fyOf(today, startMonth);
  const lastYearEnd = addDays(thisYear.from, -1);
  const older = DAY.test(used) && used <= lastYearEnd;
  const [carried, setCarried] = React.useState<boolean | null>(values.openingDate === undefined ? null : Boolean(values.openingDate));
  const hasOpening = older && (carried ?? true);
  const [openingDate, setOpeningDate] = React.useState(values.openingDate || lastYearEnd);
  const [soFar, setSoFar] = React.useState<string | null>(values.openingDepreciation ?? null);
  const [taxOpening, setTaxOpening] = React.useState<string | null>(values.taxOpening ?? null);

  const lifeOk = LIFE.test(lifeText) && dec(lifeText).gt(0);
  const residualOk = AMOUNT.test(residualText) && costOk && dec(residualText).lt(cost);
  const depreciated = shownMethod !== "NONE";
  const ready = costOk && depreciated && lifeOk && residualOk;
  const basis = ready ? basisFor(shownMethod, cost, residualText, lifeText) : null;
  const openingOk = DAY.test(openingDate) && DAY.test(used) && fyOf(openingDate, startMonth).to === openingDate && openingDate >= used;
  const worked = hasOpening && ready && openingOk ? chargedBy({ cost, residual: residualText, method: shownMethod, lifeYears: lifeText, putToUse: used, shifts: Number(kind.shift ? shifts : 1) }, openingDate, startMonth) : null;
  const soFarText = soFar ?? worked ?? "";
  const taxWorked = hasOpening && costOk && openingOk && DAY.test(bought) && /^\d{1,3}(\.\d{1,2})?$/.test(taxText) ? taxValueBy(cost, taxText, bought, used, openingDate, startMonth) : null;
  const money = (v: string) => formatMoney(v, currency, { decimals: true });
  const locked = Boolean(editing?.locked);
  const many = !editing && Number(quantity) > 1;
  const yearEnds = Array.from({ length: 30 }, (_, i) => addDays(fyOf(`${Number(thisYear.from.slice(0, 4)) - i}${thisYear.from.slice(4)}`, startMonth).from, -1)).filter((d) => !DAY.test(used) || d >= used);

  return (
    <ActionForm customMessage action={action} className="grid items-start gap-6 lg:grid-cols-3">
      {purchase && <input type="hidden" name="purchaseTxnId" value={purchase.id} />}
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle>The asset</CardTitle>
            {locked && <CardDescription>Depreciation is booked on it, so its cost, dates and ledger stay as they are.</CardDescription>}
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField label="Name" htmlFor="a-name" required className="sm:col-span-2">
              <Input id="a-name" name="name" required maxLength={160} placeholder="e.g. Dell laptop, Lathe machine" value={name} onChange={(e) => setName(e.target.value)} />
            </FormField>
            <FormField label="Ledger" htmlFor="a-ledger" required hint={purchase ? `The one entry ${purchase.number} went to.` : undefined}>
              {(locked || purchase) && <input type="hidden" name="accountId" value={accountId} />}
              <NativeSelect id="a-ledger" name={locked || purchase ? undefined : "accountId"} required disabled={locked || Boolean(purchase)} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Choose a fixed asset ledger…</option>
                {ledgers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Kind of asset" htmlFor="a-class" required hint={kind.life ? `Schedule II life: ${kind.life} years.` : classKey === "LAND" ? "Land isn't depreciated." : "Schedule II gives no life for these: enter your own."}>
              <NativeSelect
                id="a-class"
                name="classKey"
                value={classKey}
                onChange={(e) => {
                  setKindPicked(e.target.value);
                  setLife(null);
                  setResidual(null);
                  setTaxRate(null);
                }}
              >
                {GROUPS.map((g) => (
                  <optgroup key={g} label={g}>
                    {ASSET_CLASSES.filter((c) => c.group === g).map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label={many ? "Cost of all of them" : "Cost"} htmlFor="a-cost" required hint={purchase ? `${money(purchase.left)} of entry ${purchase.number} isn't in the register yet.` : "What it cost, with freight and fitting, and GST only if you couldn't claim it."}>
              <Input id="a-cost" name="cost" required readOnly={locked} {...num} value={cost} onChange={(e) => setCost(e.target.value.replace(/,/g, "").trim())} />
            </FormField>
            {!editing && (
              <FormField label="How many" htmlFor="a-qty" hint={many && costOk ? `${quantity} assets of ${money(dec(cost).div(Number(quantity)).toFixed(2))} each, with a code of their own.` : "More than one of the same thing are kept as separate assets."}>
                <Input id="a-qty" name="quantity" type="number" min={1} max={100} step={1} className="tabular" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </FormField>
            )}
            <FormField label="Bought on" htmlFor="a-bought" required className={editing ? "sm:col-start-1" : undefined}>
              <Input
                id="a-bought"
                name="purchaseDate"
                type="date"
                required
                readOnly={locked}
                max={today}
                value={bought}
                onChange={(e) => {
                  if (!used || used === bought) setUsed(e.target.value);
                  setBought(e.target.value);
                }}
              />
            </FormField>
            <FormField label="Put to use on" htmlFor="a-used" required hint="Depreciation runs from this day.">
              <Input id="a-used" name="putToUse" type="date" required readOnly={locked} min={bought || undefined} value={used} onChange={(e) => setUsed(e.target.value)} />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Depreciation in the books</CardTitle>
            <CardDescription>
              Over its useful life, by the day, as Schedule II to the Companies Act sets out.{locked && " A new life, residual value or method applies from the next year booked, to the book value left then."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {classKey === "LAND" ? (
              <>
                <input type="hidden" name="method" value="NONE" />
                <p className="text-sm text-muted-foreground sm:col-span-2">Land has no end to its life, so it stays at cost.</p>
              </>
            ) : (
              <FormField label="Method" htmlFor="a-method" required className="sm:col-span-2" hint={shownMethod === "SLM" ? "The same amount every year." : shownMethod === "WDV" ? "The same rate every year on what is left, so more in the first years." : "It stays at its cost."}>
                <NativeSelect id="a-method" name="method" value={shownMethod} onChange={(e) => setMethod(e.target.value as Method)}>
                  <option value="SLM">Straight line</option>
                  <option value="WDV">Written-down value</option>
                  {editing && <option value="NONE">Not depreciated</option>}
                </NativeSelect>
              </FormField>
            )}
            {depreciated && (
              <>
                <FormField label="Useful life, years" htmlFor="a-life" required hint={kind.life && lifeOk && !dec(lifeText).eq(kind.life) ? `Schedule II gives ${kind.life}. A different life needs a reason in the notes to the accounts.` : undefined}>
                  <Input id="a-life" name="lifeYears" required {...num} value={lifeText} onChange={(e) => setLife(e.target.value.trim())} />
                </FormField>
                <FormField label={many ? "Residual value of all of them" : "Residual value"} htmlFor="a-residual" hint={costOk && AMOUNT.test(residualText) && dec(residualText).gt(dec(cost).times("0.05").plus("0.01")) ? "Schedule II allows up to 5% of cost, unless the notes to the accounts give the reason." : "What it should still be worth at the end: up to 5% of cost."}>
                  <Input id="a-residual" name="residual" {...num} value={residualText} onChange={(e) => setResidual(e.target.value.replace(/,/g, "").trim())} />
                </FormField>
                {kind.shift && (
                  <FormField label="Shifts it runs" htmlFor="a-shifts" className="sm:col-span-2" hint="Two shifts add half as much depreciation again; three shifts double it.">
                    <NativeSelect id="a-shifts" name="shifts" value={shifts} onChange={(e) => setShifts(e.target.value)}>
                      <option value="1">One</option>
                      <option value="2">Two, all year</option>
                      <option value="3">Three, all year</option>
                    </NativeSelect>
                  </FormField>
                )}
              </>
            )}
            {!depreciated && <input type="hidden" name="residual" value="0" />}
            {older && depreciated && (
              <div className="space-y-4 rounded-lg border border-border/70 bg-muted/30 p-4 sm:col-span-2">
                {locked ? (
                  <>
                    <input type="hidden" name="openingDate" value={values.openingDate ?? ""} />
                    <input type="hidden" name="openingDepreciation" value={values.openingDepreciation ?? ""} />
                    <p className="text-sm text-muted-foreground">
                      {values.openingDate ? `Depreciation before the register: ${money(values.openingDepreciation || "0")} up to ${formatDate(values.openingDate)}.` : "No depreciation from before the register."}
                    </p>
                  </>
                ) : (
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" checked={hasOpening} onChange={(e) => setCarried(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
                    <span>
                      Earlier years&apos; depreciation is already in the books
                      <span className="block text-xs text-muted-foreground">Leave this on for an asset you already had. The register then starts with the year after.</span>
                    </span>
                  </label>
                )}
                {hasOpening && !locked && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField label="Depreciated up to" htmlFor="a-odate" required>
                      <NativeSelect id="a-odate" name="openingDate" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)}>
                        {yearEnds.map((d) => (
                          <option key={d} value={d}>
                            {formatDate(d)}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                    <FormField label={many ? "Depreciation so far, all of them" : "Depreciation so far"} htmlFor="a-odep" required hint={worked ? (soFar !== null && AMOUNT.test(soFar) && !dec(soFar).eq(worked) ? `By this method it would be ${money(worked)}. The book value is spread over the life left.` : "Worked out from the life. Change it to what your books show.") : undefined}>
                      <Input id="a-odep" name="openingDepreciation" required {...num} value={soFarText} onChange={(e) => setSoFar(e.target.value.replace(/,/g, "").trim())} />
                    </FormField>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Income tax</CardTitle>
            <CardDescription>The rate of its block of assets, for the tax depreciation statement. It doesn&apos;t change the books.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField label="Block rate, %" htmlFor="a-tax" hint={kind.tax === null ? "Land is outside the blocks: leave it empty." : "Residential buildings 5, other buildings and furniture 10, machinery and cars 15, vehicles on hire 30, computers 40."}>
              <Input id="a-tax" name="taxRate" {...num} value={taxText} onChange={(e) => setTaxRate(e.target.value.trim())} />
            </FormField>
            {hasOpening && taxText !== "" && (
              <FormField label={`Value for tax on ${DAY.test(openingDate) ? formatDate(openingDate) : "that day"}`} htmlFor="a-taxopen" hint={taxWorked ? "Worked out from the cost and rate. Use the figure in your last return if it differs." : "Its share of the block in your last return."}>
                <Input id="a-taxopen" name="taxOpening" {...num} value={taxOpening ?? taxWorked ?? ""} onChange={(e) => setTaxOpening(e.target.value.replace(/,/g, "").trim())} />
              </FormField>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>To find and identify it</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField label="Code" htmlFor="a-code" hint={editing ? undefined : "Leave blank for the next number, like FA-0001."}>
              <Input id="a-code" name="code" maxLength={20} disabled={many} defaultValue={values.code ?? ""} />
            </FormField>
            <FormField label="Where it is" htmlFor="a-loc">
              <Input id="a-loc" name="location" maxLength={120} placeholder="Branch, floor or person" defaultValue={values.location ?? ""} />
            </FormField>
            <FormField label="Serial or registration number" htmlFor="a-serial">
              <Input id="a-serial" name="serialNumber" maxLength={80} disabled={many} defaultValue={values.serialNumber ?? ""} />
            </FormField>
            <FormField label="Bought from" htmlFor="a-supplier">
              <Input id="a-supplier" name="supplier" maxLength={160} defaultValue={values.supplier ?? ""} />
            </FormField>
            <FormField label="Bill number" htmlFor="a-bill">
              <Input id="a-bill" name="billNumber" maxLength={100} defaultValue={values.billNumber ?? ""} />
            </FormField>
            <FormField label="Note" htmlFor="a-note" className="sm:col-span-2">
              <Textarea id="a-note" name="note" rows={2} maxLength={400} defaultValue={values.note ?? ""} />
            </FormField>
          </CardContent>
        </Card>
      </div>

      <Card className="lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>{!depreciated ? "Stays at cost" : "Each full year"}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="space-y-2 text-sm">
            <Row label="Cost" value={costOk ? money(cost) : "–"} />
            {depreciated && <Row label="Residual value" value={residualOk ? money(residualText) : "–"} />}
            {depreciated && <Row label={shownMethod === "SLM" ? "Depreciation a year" : "Rate a year"} strong value={!basis ? "–" : basis.slmYearly !== null ? money(basis.slmYearly) : `${dec(basis.wdvRate ?? 0).toString()}%`} />}
            {hasOpening && costOk && AMOUNT.test(soFarText) && <Row label={`Book value on ${formatDate(openingDate)}`} value={money(dec(cost).minus(soFarText).toFixed(2))} />}
          </dl>
          {shownMethod === "WDV" && residualOk && dec(residualText).isZero() && <Alert variant="warning">The written-down value method needs a residual value. 5% of cost is usual.</Alert>}
          <ActionMessage />
          <div className="flex flex-wrap gap-2">
            <SubmitButton>{editing ? "Save changes" : many ? `Add ${quantity} assets` : "Add to the register"}</SubmitButton>
            <Button asChild variant="ghost">
              <Link href={`/w/${workspaceId}/assets`}>Cancel</Link>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Adding an asset here doesn&apos;t change the books. The purchase is entered as a bill or journal, and depreciation is booked at the year end.</p>
        </CardContent>
      </Card>
    </ActionForm>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={strong ? "text-lg font-semibold tabular" : "tabular"}>{value}</dd>
    </div>
  );
}
