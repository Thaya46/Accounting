"use client";

import * as React from "react";
import { EXPORT_PLACE, states, validGstin } from "@/lib/accounting/gst-india";
import type { ShipTo } from "@/lib/accounting/ship-to";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";

/** "": the billing address; self: the customer at another address; other: someone else, for the customer. */
type Mode = "" | "self" | "other";
export type SavedShipTo = ShipTo & { partyId: string };

const STATE_OPTIONS = Object.entries(states).sort(([a], [b]) => a.localeCompare(b));
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const short = (s: ShipTo) => [s.name, s.address.replace(/\s*\n\s*/g, ", ").slice(0, 60), states[s.state]].filter(Boolean).join(" · ");

/**
 * Where the goods on a sales document go. Its choice sets the place of supply: the delivery state when the customer
 * gets the goods, the customer's own state when someone else gets them for the customer.
 */
export function ShipToFields({ idPrefix, partyId, customer, customerGstin, customerState, initial, saved, exportSale = false, onPlace }: {
  idPrefix: string;
  partyId: string;
  customer: string;
  customerGstin: string;
  customerState: string;
  initial: ShipTo | null;
  /** Addresses goods went to before. */
  saved: SavedShipTo[];
  exportSale?: boolean;
  onPlace: (state: string) => void;
}) {
  const [mode, setMode] = React.useState<Mode>(initial ? (same(initial.name, customer) ? "self" : "other") : "");
  const [to, setTo] = React.useState<ShipTo>(initial ?? { name: "", gstin: "", address: "", state: "" });
  const mine = saved.filter((s) => s.partyId === partyId);
  const placeFor = (m: Mode, state: string) => {
    if (exportSale) return;
    onPlace(m === "self" && state ? state : customerState);
  };
  const pick = (value: string) => {
    if (value.startsWith("saved:")) {
      const s = mine[Number(value.slice(6))];
      if (!s) return;
      const m: Mode = same(s.name, customer) ? "self" : "other";
      setMode(m);
      setTo({ name: s.name, gstin: s.gstin, address: s.address, state: s.state });
      return placeFor(m, s.state);
    }
    const m = value as Mode;
    setMode(m);
    if (m === "other" && same(to.name, customer)) setTo({ ...to, name: "", gstin: "" });
    placeFor(m, to.state);
  };
  const setState = (state: string) => {
    setTo((t) => ({ ...t, state }));
    placeFor(mode, state);
  };
  // At another address of the customer's in the same state, their GSTIN is the same one.
  const gstin = mode === "self" ? (customerGstin && customerGstin.slice(0, 2) === to.state ? customerGstin : "") : to.gstin;
  const gstinProblem = mode === "other" && to.gstin && !validGstin(to.gstin) ? "This GSTIN doesn't look right. Check all 15 characters." : null;

  return (
    <>
      <FormField
        label="Deliver to"
        htmlFor={`${idPrefix}-ship`}
        className="sm:col-span-2"
        hint={
          exportSale || !mode ? undefined
          : mode === "self" ? "The place of supply is the state the goods are delivered in."
          : "The place of supply stays the customer's state: the goods go to someone else on their word."
        }
      >
        <NativeSelect id={`${idPrefix}-ship`} value={mode} onChange={(e) => pick(e.target.value)}>
          <option value="">The billing address</option>
          {mine.length > 0 && (
            <optgroup label="Used before">
              {mine.map((s, i) => (
                <option key={i} value={`saved:${i}`}>
                  {short(s)}
                </option>
              ))}
            </optgroup>
          )}
          <option value="self">Another address of the customer&apos;s</option>
          <option value="other">Someone else, for the customer</option>
        </NativeSelect>
      </FormField>
      {mode && (
        <>
          <input type="hidden" name="shipToGstin" value={gstin} />
          {mode === "self" && <input type="hidden" name="shipToName" value={customer} />}
          {mode === "other" && (
            <>
              <FormField label="Delivered to" htmlFor={`${idPrefix}-ship-name`} required>
                <Input id={`${idPrefix}-ship-name`} name="shipToName" maxLength={160} required value={to.name} onChange={(e) => setTo({ ...to, name: e.target.value })} />
              </FormField>
              <FormField label="Their GSTIN" htmlFor={`${idPrefix}-ship-gstin`} error={gstinProblem} hint="If they have one.">
                <Input
                  id={`${idPrefix}-ship-gstin`} maxLength={15} autoComplete="off" spellCheck={false} className="font-mono uppercase" value={to.gstin}
                  onChange={(e) => {
                    const v = e.target.value.toUpperCase().trim();
                    setTo((t) => ({ ...t, gstin: v, ...(validGstin(v) ? { state: v.slice(0, 2) } : {}) }));
                  }}
                />
              </FormField>
            </>
          )}
          <FormField label="Delivery address" htmlFor={`${idPrefix}-ship-address`} required className="sm:col-span-2" hint="With the city and PIN code: e-way bills and e-invoices need them.">
            <Textarea id={`${idPrefix}-ship-address`} name="shipToAddress" rows={2} maxLength={400} required value={to.address} onChange={(e) => setTo({ ...to, address: e.target.value })} placeholder="Street, city, PIN code" />
          </FormField>
          <FormField label="Delivery state" htmlFor={`${idPrefix}-ship-state`} required>
            <NativeSelect id={`${idPrefix}-ship-state`} name="shipToState" required value={to.state} onChange={(e) => setState(e.target.value)}>
              <option value="">Choose a state…</option>
              {STATE_OPTIONS.map(([code, name]) => (
                <option key={code} value={code}>
                  {code} · {name}
                </option>
              ))}
              {exportSale && <option value={EXPORT_PLACE}>{EXPORT_PLACE} · Outside India</option>}
            </NativeSelect>
          </FormField>
        </>
      )}
    </>
  );
}
