/**
 * Where the goods on a sales document go, when that isn't the customer's billing address: another address of
 * theirs, or someone else's at their request (a "bill to, ship to" sale). Pure: safe in the browser.
 *
 * Place of supply (IGST Act s.10(1)): goods that go to the customer are supplied where they are delivered (a);
 * goods delivered to someone else on the customer's word are supplied where the customer is (b).
 */
import { z } from "zod";
import { EXPORT_PLACE, states, validGstin } from "./gst-india";

export type ShipTo = { name: string; gstin: string; address: string; state: string };

/** The delivery fields of a form; all empty when the goods go to the billing address. */
export const shipToFields = {
  shipToName: z.string().trim().max(160).optional(),
  shipToGstin: z.string().trim().toUpperCase().max(15).optional(),
  shipToAddress: z.string().trim().max(400).optional(),
  shipToState: z.string().trim().max(2).optional(),
};

type Fields = { shipToName?: string; shipToGstin?: string; shipToAddress?: string; shipToState?: string };
/** The columns of an invoice or order that hold a delivery address. */
export type ShipToColumns = { shipToName: string | null; shipToGstin: string | null; shipToAddress: string | null; shipToState: string | null };
export const NO_SHIP_TO: ShipToColumns = { shipToName: null, shipToGstin: null, shipToAddress: null, shipToState: null };

/** Checks a form's delivery address. `problem` says what is missing; null columns mean the billing address. */
export function readShipTo(v: Fields, customer: string, exportSale = false): { columns: ShipToColumns } | { problem: string } {
  const name = v.shipToName?.trim() ?? "", gstin = v.shipToGstin?.trim() ?? "", address = v.shipToAddress?.trim() ?? "";
  if (!name && !gstin && !address && !v.shipToState) return { columns: NO_SHIP_TO };
  if (!address) return { problem: "Enter the delivery address, or deliver to the billing address." };
  if (gstin && !validGstin(gstin)) return { problem: "The GSTIN at the delivery address isn't valid. Check all 15 characters." };
  const state = v.shipToState || (gstin ? gstin.slice(0, 2) : "");
  if (!state || !(Object.hasOwn(states, state) || (exportSale && state === EXPORT_PLACE))) return { problem: "Choose the state the goods are delivered in." };
  return { columns: { shipToName: (name || customer).slice(0, 160), shipToGstin: gstin || null, shipToAddress: address, shipToState: state } };
}

/** Saved columns as a delivery address, or null when the goods go to the billing address. */
export const shipToOf = (r: ShipToColumns): ShipTo | null =>
  r.shipToAddress ? { name: r.shipToName ?? "", gstin: r.shipToGstin ?? "", address: r.shipToAddress, state: r.shipToState ?? "" } : null;

/** A delivery address on one line, for lists and the voucher's history. */
export const shipToText = (s: ShipTo | null) => (s ? [s.name, s.address.replace(/\s*\n\s*/g, ", "), s.state === EXPORT_PLACE ? "Outside India" : states[s.state], s.gstin && `GSTIN ${s.gstin}`].filter(Boolean).join(", ") : "Billing address");
