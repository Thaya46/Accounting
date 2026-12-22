/**
 * Point-of-sale arithmetic shared by the counter screen and the server, so the
 * total the cashier sees is the total that is posted. No database access.
 */
import { Decimal } from "@/lib/money";
import type { GstMode } from "./invoice-math";

export const PAY_MODES = { CASH: "Cash", CARD: "Card", UPI: "UPI" } as const;
export type PayMode = keyof typeof PAY_MODES;

/** The bill's GST mode: none without a registration; else by the customer's state against ours. */
export function posGstMode(ourGstin: string | null | undefined, customer: { gstin: string | null; state: string | null } | null): { mode: GstMode; place: string | null } {
  if (!ourGstin) return { mode: "none", place: null };
  const ours = ourGstin.slice(0, 2);
  const place = customer?.gstin ? customer.gstin.slice(0, 2) : customer?.state && /^\d{2}$/.test(customer.state) ? customer.state : ours;
  return { mode: place === ours ? "local" : "interstate", place };
}

/** What to add to a total (or take off, if negative) to reach the nearest rupee. */
export const roundOffFor = (total: Decimal) => total.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).minus(total);
