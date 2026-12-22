/**
 * The documents that come before an invoice or bill: quotations, orders, and
 * delivery and receipt notes (Tally's order and challan vouchers). Shared by
 * the server and the forms, so nothing here touches the database.
 */
export const TRADE_KINDS = ["QUOTATION", "SALES_ORDER", "DELIVERY_NOTE", "PURCHASE_ORDER", "RECEIPT_NOTE"] as const;
export type TradeKind = (typeof TRADE_KINDS)[number];
/** What a document can turn into: another document, or an invoice (SALES) or bill (PURCHASE). */
export type TradeTarget = TradeKind | "SALES" | "PURCHASE";

type KindInfo = {
  label: string;
  plural: string;
  /** Sales documents go to customers, purchase documents to suppliers. */
  sale: boolean;
  prefix: string;
  /** +1 brings stock in, -1 sends it out, 0 leaves it alone. */
  stock: 1 | -1 | 0;
  due: string | null;
  reference: string;
  referenceHint: string;
  targets: TradeTarget[];
  /** Status words: when nothing has followed, part has, all has. */
  progress: [string, string, string];
  description: string;
};

/** The fields in Settings holding each kind's prefix (the defaults are in TRADE). */
export const TRADE_PREFIX_FIELD = { QUOTATION: "quotationPrefix", SALES_ORDER: "salesOrderPrefix", DELIVERY_NOTE: "deliveryNotePrefix", PURCHASE_ORDER: "purchaseOrderPrefix", RECEIPT_NOTE: "receiptNotePrefix" } as const satisfies Record<TradeKind, string>;

export const TRADE: Record<TradeKind, KindInfo> = {
  QUOTATION: {
    label: "Quotation", plural: "Quotations", sale: true, prefix: "QT", stock: 0, due: "Valid until",
    reference: "Enquiry reference", referenceHint: "The customer's enquiry or tender number, if any.",
    targets: ["SALES_ORDER", "DELIVERY_NOTE", "SALES"], progress: ["Open", "Partly accepted", "Accepted"],
    description: "Prices offered to a customer. Nothing is recorded in the books.",
  },
  SALES_ORDER: {
    label: "Sales order", plural: "Sales orders", sale: true, prefix: "SO", stock: 0, due: "Deliver by",
    reference: "Customer's order number", referenceHint: "Their purchase order number, printed on the invoice later.",
    targets: ["DELIVERY_NOTE", "SALES"], progress: ["Pending", "Partly delivered", "Fulfilled"],
    description: "What a customer has ordered. Track what is still to be delivered or invoiced.",
  },
  DELIVERY_NOTE: {
    label: "Delivery note", plural: "Delivery notes", sale: true, prefix: "DC", stock: -1, due: null,
    reference: "Dispatch details", referenceHint: "e.g. vehicle number, transporter or LR number.",
    targets: ["SALES"], progress: ["To invoice", "Partly invoiced", "Invoiced"],
    description: "Goods sent to a customer before the invoice (a delivery challan). Stock goes out now.",
  },
  PURCHASE_ORDER: {
    label: "Purchase order", plural: "Purchase orders", sale: false, prefix: "PO", stock: 0, due: "Expected by",
    reference: "Supplier's quotation number", referenceHint: "Optional.",
    targets: ["RECEIPT_NOTE", "PURCHASE"], progress: ["Pending", "Partly received", "Received"],
    description: "What you have ordered from a supplier. Track what is still to arrive or be billed.",
  },
  RECEIPT_NOTE: {
    label: "Receipt note", plural: "Receipt notes", sale: false, prefix: "GRN", stock: 1, due: null,
    reference: "Supplier's challan number", referenceHint: "The delivery challan that came with the goods.",
    targets: ["PURCHASE"], progress: ["To bill", "Partly billed", "Billed"],
    description: "Goods received from a supplier before their bill (a goods receipt note). Stock comes in now.",
  },
};

export const TARGET_LABEL: Record<TradeTarget, string> = {
  QUOTATION: "quotation", SALES_ORDER: "sales order", DELIVERY_NOTE: "delivery note", PURCHASE_ORDER: "purchase order", RECEIPT_NOTE: "receipt note",
  SALES: "sales invoice", PURCHASE: "supplier bill",
};

export const isTradeKind = (v: unknown): v is TradeKind => typeof v === "string" && (TRADE_KINDS as readonly string[]).includes(v);

/** Quotations only record what was offered, so what follows them may differ in quantity. */
export const capsQuantity = (kind: TradeKind) => kind !== "QUOTATION";
