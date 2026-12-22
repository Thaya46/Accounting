"use client";

import { FormField } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";

/** A batch of an item, with what it holds in one godown (no godown: it holds nothing). */
export type BatchOption = { itemId: string; number: string; expiry: string | null; godownId: string; qty: string };

const QTY = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const month = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

/** Whether `number` is already a batch of the item (so it needs no expiry date). */
export const knownBatch = (batches: BatchOption[], itemId: string, number: string | undefined) =>
  batches.some((b) => b.itemId === itemId && b.number.toLowerCase() === (number ?? "").trim().toLowerCase());

/**
 * The batch of one line. Going out: an existing batch with stock in the godown (blank takes the first to expire).
 * Coming in: a batch number, and the expiry date when it is a new batch.
 * The inputs have no names: the form sends the values in its own hidden fields.
 */
export function BatchFields({ id, itemId, unit, expiryDates, godownId, inward, selling, date, batches, batch, expiry, onChange, wide }: {
  id: string; itemId: string; unit: string; expiryDates?: boolean; godownId: string;
  inward: boolean; selling?: boolean; date: string; batches: BatchOption[];
  batch: string; expiry: string; onChange: (patch: { batch?: string; expiry?: string }) => void;
  /** Take the whole row (12 columns) instead of sharing it. */
  wide?: boolean;
}) {
  const own = batches.filter((b) => b.itemId === itemId);
  const here = own.filter((b) => b.godownId === godownId && Number(b.qty) > 0);
  const options = inward ? [...new Map(own.map((b) => [b.number, b])).values()] : here;
  const typed = batch.trim().toLowerCase();
  const known = own.find((b) => b.number.toLowerCase() === typed);
  const left = here.find((b) => b.number.toLowerCase() === typed);
  const hint = !inward
    ? !typed
      ? `Leave blank for the batch that expires first.`
      : !left
        ? "No stock of this batch in this godown."
        : selling && left.expiry && left.expiry < date
          ? `Expired ${month(left.expiry)}: it can't be sold.`
          : `${QTY.format(Number(left.qty))} ${unit} left${left.expiry ? ` · expires ${month(left.expiry)}` : ""}`
    : !typed
      ? "The batch or lot number on the goods."
      : known
        ? `Adds to batch ${known.number}${known.expiry ? ` (expires ${month(known.expiry)})` : ""}.`
        : "A new batch.";
  const listId = `${id}-list`;
  const askExpiry = inward && !known;
  return (
    <>
      <FormField label="Batch" htmlFor={id} required={inward} className={askExpiry ? "col-span-2 sm:col-span-7" : wide === false ? "col-span-2 sm:col-span-6" : "col-span-2 sm:col-span-12"} hint={hint}>
        <Input id={id} list={listId} maxLength={30} autoComplete="off" required={inward} placeholder={inward ? "Batch number" : "First to expire"} value={batch} onChange={(e) => onChange({ batch: e.target.value })} />
        <datalist id={listId}>
          {options.map((b) => (
            <option key={b.number + b.godownId} value={b.number}>
              {[b.expiry ? `exp ${month(b.expiry)}` : "", inward ? "" : `${QTY.format(Number(b.qty))} ${unit} left`].filter(Boolean).join(" · ")}
            </option>
          ))}
        </datalist>
      </FormField>
      {askExpiry && (
        <FormField label="Expiry date" htmlFor={`${id}-exp`} required={Boolean(expiryDates)} className="col-span-2 sm:col-span-5" hint={expiryDates ? undefined : "Optional."}>
          <Input id={`${id}-exp`} type="date" required={Boolean(expiryDates)} value={expiry} onChange={(e) => onChange({ expiry: e.target.value })} />
        </FormField>
      )}
    </>
  );
}
