"use client";

import { FormField } from "@/components/ui/feedback";

/** A unit of a serial-numbered item in stock, and the godown that holds it. */
export type SerialOption = { itemId: string; godownId: string; serial: string };

/** Splits typed serial numbers the way the server does: commas, spaces or new lines; upper case. */
export const splitSerials = (text: string) => text.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);

/**
 * The serial numbers of one line: one per unit. Going out, the units in stock in the godown are offered;
 * a click adds one. The textarea has no name: the form sends the value in its own hidden field.
 */
export function SerialFields({ id, itemId, godownId, unit, qty, inward, serials, value, onChange, wide = true, suggest }: {
  id: string; itemId: string; godownId: string; unit: string; qty: string; inward: boolean;
  serials: SerialOption[]; value: string; onChange: (value: string) => void;
  /** Numbers to offer instead of the units in stock here, e.g. the units on the invoice being returned. */
  suggest?: { label: string; serials: string[] };
  /** Take the whole row (12 columns) instead of half. */
  wide?: boolean;
}) {
  const typed = splitSerials(value);
  const want = Number(qty);
  const whole = Number.isInteger(want) && want > 0;
  const here = serials.filter((s) => s.itemId === itemId && s.godownId === godownId);
  const elsewhere = new Set(serials.filter((s) => s.itemId === itemId).map((s) => s.serial));
  const pool = suggest ? suggest.serials.map((serial) => ({ itemId, godownId, serial })) : inward ? [] : here;
  const offer = pool.filter((s) => !typed.includes(s.serial)).slice(0, 40);
  const dupes = typed.filter((s, i) => typed.indexOf(s) !== i);
  const stray = inward ? typed.filter((s) => elsewhere.has(s)) : typed.filter((s) => !here.some((h) => h.serial === s));
  const count = !whole
    ? `Serial-numbered: whole ${unit} only.`
    : typed.length === want
      ? `${typed.length} of ${want} entered.`
      : `Enter ${want} — one per unit (${typed.length} entered).`;
  const problem = dupes.length
    ? `${dupes[0]} is entered twice.`
    : stray.length
      ? inward
        ? `${stray[0]} is already in stock.`
        : `${stray[0]} isn't in stock in this godown.`
      : "";
  return (
    <FormField
      label="Serial numbers"
      htmlFor={id}
      required
      className={wide ? "col-span-2 sm:col-span-12" : "col-span-2 sm:col-span-6"}
      hint={
        <span className="flex flex-col gap-1.5">
          <span className={problem ? "text-destructive" : undefined}>{problem || count}{inward ? " Separate them with commas or new lines." : ""}</span>
          {(suggest || !inward) && (offer.length > 0 ? (
            <span className="flex flex-wrap gap-1">
              <span className="mr-1">{suggest?.label ?? "In stock here:"}</span>
              {offer.map((s) => (
                <button
                  key={s.serial}
                  type="button"
                  className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted"
                  onClick={() => onChange([...typed, s.serial].join(", "))}
                >
                  {s.serial}
                </button>
              ))}
              {pool.filter((s) => !typed.includes(s.serial)).length > offer.length && <span>…and more; type the rest.</span>}
            </span>
          ) : (
            !suggest && here.length === 0 && <span>No units of this item are in stock in this godown.</span>
          ))}
        </span>
      }
    >
      <textarea
        id={id}
        rows={Math.min(4, Math.max(1, Math.ceil(typed.length / 4)))}
        required
        autoComplete="off"
        spellCheck={false}
        placeholder={inward ? "e.g. 356938035643809, 356938035643810" : "Click a number below or type it"}
        className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-sm uppercase shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </FormField>
  );
}
