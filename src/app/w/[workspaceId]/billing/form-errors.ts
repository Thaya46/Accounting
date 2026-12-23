import { ZodError } from "zod";
import { badRequest } from "@/lib/errors";

const FIELD_LABELS: Record<string, string> = {
  party: "customer or supplier",
  reference: "invoice or bill number",
  bills: "amounts settled of each bill",
  date: "voucher date",
  due: "due date",
  account: "account",
  taxAccount: "GST ledger",
  rate: "GST rate",
  gst: "GST treatment",
  place: "place of supply",
  partyGstin: "GSTIN",
  partyAddress: "address",
  shipToName: "delivery name",
  shipToGstin: "GSTIN at the delivery address",
  shipToAddress: "delivery address",
  shipToState: "delivery state",
  registration: "your GSTIN",
  roundOff: "round-off (less than one rupee)",
  reason: "reason",
  narration: "narration",
  against: "invoice or bill",
  tdsSection: "TDS or TCS section",
  tdsRate: "TDS or TCS rate",
  customerTds: "TDS deducted by the customer",
  customerTdsSection: "TDS section",
  currency: "currency",
  exchangeRate: "exchange rate",
  shippingBill: "shipping bill number",
  shippingBillDate: "shipping bill date",
  exportCountry: "country it goes to",
  port: "port code",
  supplyType: "kind of supply",
  advanceRate: "GST rate of the advance",
  adjustAmount: "amount of the advance to use",
};
const ITEM_LABELS: Record<string, string> = { name: "description", qty: "quantity", price: "rate", hsn: "HSN/SAC code", unit: "unit", discount: "discount", gstRate: "GST rate", stockItem: "stock item", godown: "godown", batch: "batch", serials: "serial numbers", expiry: "expiry date", mfg: "manufacturing date", account: "ledger" };

/** "items.1.price" → "price on line 2" */
function describe(path: PropertyKey[]) {
  if (path[0] === "items" && typeof path[1] === "number") return `${ITEM_LABELS[String(path[2])] ?? "details"} on line ${path[1] + 1}`;
  return FIELD_LABELS[String(path[0])] ?? "form";
}

/** Turns validation and date errors from the billing forms into one readable message. */
export function formError(e: unknown): unknown {
  if (e instanceof ZodError) return badRequest(`Please check the ${[...new Set(e.issues.map((i) => describe(i.path)))].join(", ")}.`);
  if (e instanceof Error && e.message.startsWith("Invalid date")) return badRequest("Please check the dates.");
  return e;
}

/** Each line's wording on a scanned bill, in the order of the item rows. */
export const readTexts = (data: FormData) => data.getAll("scanText").map((t) => String(t).slice(0, 120));

/** The item rows of a billing form, read from its repeated fields. */
export function readItems(data: FormData) {
  const names = data.getAll("item");
  const quantities = data.getAll("qty");
  const prices = data.getAll("price");
  const lineField = (name: string, i: number) => {
    const value = data.getAll(name)[i];
    return value === undefined ? undefined : String(value).trim();
  };
  return names.map((name, i) => ({
    name: String(name),
    qty: String(quantities[i]),
    price: String(prices[i]),
    hsn: lineField("hsn", i),
    unit: lineField("unit", i),
    discount: lineField("discount", i),
    gstRate: lineField("lineRate", i),
    stockItem: lineField("stockItem", i) || undefined,
    godown: lineField("godown", i) || undefined,
    sourceLine: lineField("sourceLine", i) || undefined,
    batch: lineField("batch", i) || undefined,
    serials: lineField("serials", i) || undefined,
    expiry: lineField("expiry", i) || undefined,
    mfg: lineField("mfg", i) || undefined,
    account: lineField("itemAccount", i) || undefined,
  }));
}
