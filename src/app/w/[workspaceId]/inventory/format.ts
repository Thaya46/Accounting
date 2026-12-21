import { dec, type DecimalLike } from "@/lib/money";

const QTY = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

/** "12 NOS", "2.5 KGS"; a dash when there is nothing. */
export function qtyText(qty: DecimalLike | null | undefined, unit: string) {
  if (qty === null || qty === undefined) return `0 ${unit}`;
  return `${QTY.format(Number(dec(qty).toFixed(3)))} ${unit}`;
}
