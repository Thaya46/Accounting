/**
 * The JSON files the government portals take: an e-invoice (schema 1.1, FORM GST INV-01) for the IRP,
 * and an e-way bill for the e-way bill portal's bulk upload. Pure functions over a loaded invoice.
 */
import { dec, money2 } from "@/lib/money";
import { isService } from "./invoice-math";
import type { InvoiceDocument } from "./invoice-document";

export type Transport = {
  transMode: string | null; distance: number | null; vehicleNo: string | null; vehicleType: string | null;
  transporterId: string | null; transporterName: string | null; transDocNo: string | null; transDocDate: string | null;
};
export const TRANS_MODES: Record<string, string> = { "1": "Road", "2": "Rail", "3": "Air", "4": "Ship" };

/** Splits a free-text address into the lines, place and PIN code the portals ask for. */
export function splitAddress(address: string | null | undefined): { addr1: string; addr2: string; place: string; pin: string | null } {
  const text = (address ?? "").trim();
  if (!text) return { addr1: "", addr2: "", place: "", pin: null };
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pin = /(?:^|\D)([1-9]\d{5})(?!\d)/.exec(text)?.[1] ?? null;
  let at = pin ? lines.findIndex((l) => l.includes(pin)) : -1;
  if (at < 0) at = lines.length - 1;
  const parts = lines[at].split(",").map((p) => p.trim()).filter(Boolean);
  let place = (parts.pop() ?? "").replace(pin ?? "\u0000", "").replace(/^[\s\-–:]+|[\s\-–:,]+$/g, "").trim();
  if (!place && parts.length) place = parts.pop()!;
  const rest = [...lines.slice(0, at), ...(parts.length ? [parts.join(", ")] : []), ...lines.slice(at + 1)];
  return { addr1: (rest[0] ?? place).slice(0, 100), addr2: rest.slice(1).join(", ").slice(0, 100), place: place.slice(0, 50), pin };
}

/** "2026-12-21" → "21/12/2026" */
const dmy = (d: Date | string) => {
  const iso = typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10);
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
};
const n = (v: string | number) => Number(money2(v));
const phone = (v: string | null) => {
  const digits = (v ?? "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  return digits.length >= 6 && digits.length <= 12 ? digits : undefined;
};

/** Your own address can't be read for the portal: it is fixed in Settings → Invoice details (see EDocProblems). */
export const SELLER_ADDRESS_PROBLEM = "Your business address needs the city and a 6-digit PIN code, e.g. \"12 Main Road, Chennai 600001\". Add them in Settings → Invoice details.";

/** Things that stop the IRP accepting this invoice. Empty when it is ready. */
export function eInvoiceProblems(doc: InvoiceDocument): string[] {
  const problems: string[] = [];
  if (doc.kind === "DEBIT_NOTE") problems.push("Debit notes to suppliers don't get an IRN.");
  if (doc.status === "REVERSED") problems.push("The invoice was reversed.");
  else if (doc.status !== "POSTED") problems.push("Post the invoice first.");
  if (doc.currency !== "INR") problems.push("E-invoices are in rupees only.");
  if (!doc.supplier.gstin) problems.push("Choose your GSTIN on the invoice.");
  if (doc.composition) problems.push("Composition dealers don't issue e-invoices.");
  if (doc.exportSupply) {
    if (!doc.exportSupply.country) problems.push("Add the country the export goes to (a 2-letter code, like US) on the invoice: export e-invoices need it.");
    if (doc.exportSupply.shippingDate && (doc.exportSupply.shippingDate.getUTCFullYear() < 2010 || doc.exportSupply.shippingDate.getUTCFullYear() > 2029)) problems.push("Check the shipping bill date.");
  } else if (!doc.buyer.gstin) problems.push("The customer has no GSTIN: e-invoices are only for B2B sales.");
  if (doc.number.length > 16) problems.push("The invoice number is longer than 16 characters.");
  const seller = splitAddress(doc.supplier.address);
  if (!seller.pin || seller.place.length < 3) problems.push(SELLER_ADDRESS_PROBLEM);
  const buyer = splitAddress(doc.buyer.address);
  if (!buyer.addr1 || buyer.place.length < 3) problems.push(doc.exportSupply ? "Add the customer's address abroad, with their city." : "Add the customer's address with their city.");
  if (!doc.placeOfSupply) problems.push("Choose the place of supply.");
  if (doc.shipTo) {
    const ship = splitAddress(doc.shipTo.address);
    if (!ship.addr1 || ship.place.length < 3 || (!ship.pin && doc.shipTo.state?.code !== "96")) problems.push("Add the city and PIN code to the delivery address.");
    if (doc.shipTo.name.trim().length < 3) problems.push("The name at the delivery address must be at least 3 characters.");
  }
  if (doc.buyer.name.trim().length < 3 || doc.supplier.name.trim().length < 3) problems.push("Names must be at least 3 characters.");
  doc.lines.forEach((l, i) => {
    if (!l.hsn || !/^(\d{4}|\d{6}|\d{8})$/.test(l.hsn)) problems.push(`Line ${i + 1} needs a 4, 6 or 8 digit HSN/SAC code.`);
  });
  return problems;
}

/** Where the goods go, when not to the buyer's address; state 96 and PIN 999999 outside India. */
function shipDetails(s: NonNullable<InvoiceDocument["shipTo"]>) {
  const a = splitAddress(s.address);
  const abroad = s.state?.code === "96";
  return {
    ...(s.gstin && !abroad ? { Gstin: s.gstin } : {}), LglNm: s.name.slice(0, 100), Addr1: a.addr1, ...(a.addr2.length >= 3 ? { Addr2: a.addr2 } : {}),
    Loc: a.place, Pin: abroad ? 999999 : Number(a.pin ?? 0), Stcd: s.state?.code ?? "",
  };
}

/** The e-invoice for one sales invoice or credit note. */
export function eInvoiceJson(doc: InvoiceDocument) {
  const exp = doc.exportSupply;
  const seller = splitAddress(doc.supplier.address);
  const buyer = splitAddress(doc.buyer.address);
  const items = doc.lines.map((l, i) => {
    const qty = dec(l.qty);
    const gross = qty.times(l.rate).toDecimalPlaces(2);
    const assessable = dec(l.taxable);
    const tax = dec(l.cgst).plus(l.sgst).plus(l.igst);
    return {
      SlNo: String(i + 1),
      PrdDesc: l.description.length >= 3 ? l.description : l.description.padEnd(3, "."),
      IsServc: isService(l.hsn) ? "Y" : "N",
      HsnCd: l.hsn ?? "",
      Qty: Number(qty.toFixed(3)),
      Unit: l.unit || "OTH",
      UnitPrice: n(l.rate),
      TotAmt: n(gross.toString()),
      Discount: n(gross.minus(assessable).gt(0) ? gross.minus(assessable).toString() : "0"),
      AssAmt: n(l.taxable),
      GstRt: Number(dec(l.gstRate).toString()),
      IgstAmt: n(l.igst),
      CgstAmt: n(l.cgst),
      SgstAmt: n(l.sgst),
      CesAmt: 0,
      TotItemVal: n(assessable.plus(tax).toString()),
    };
  });
  const assessable = items.reduce((s, i) => s.plus(i.AssAmt), dec(0));
  const cgst = dec(doc.totals.cgst), sgst = dec(doc.totals.sgst), igst = dec(doc.totals.igst);
  const other = dec(doc.tcs?.amount ?? 0);
  const total = dec(doc.totals.total);
  const roundOff = total.minus(assessable).minus(cgst).minus(sgst).minus(igst).minus(other);
  const stateOf = (gstin: string | null, fallback: string | null | undefined) => (gstin ? gstin.slice(0, 2) : fallback ?? "");
  return {
    Version: "1.1",
    // Exports: with IGST paid (EXPWP) or under a LUT or bond (EXPWOP); the buyer is "URP" in state 96 with PIN 999999.
    TranDtls: { TaxSch: "GST", SupTyp: exp ? (exp.withTax ? "EXPWP" : "EXPWOP") : doc.supplyType ?? "B2B", RegRev: "N", ...(exp || doc.supplyType?.startsWith("SEZ") ? {} : { IgstOnIntra: "N" }) },
    DocDtls: { Typ: doc.kind === "CREDIT_NOTE" ? "CRN" : "INV", No: doc.number, Dt: dmy(doc.date) },
    SellerDtls: {
      Gstin: doc.supplier.gstin ?? "", LglNm: doc.supplier.name.slice(0, 100), Addr1: seller.addr1, ...(seller.addr2.length >= 3 ? { Addr2: seller.addr2 } : {}),
      Loc: seller.place, Pin: Number(seller.pin ?? 0), Stcd: stateOf(doc.supplier.gstin, doc.supplier.state?.code),
      ...(phone(doc.supplier.phone) ? { Ph: phone(doc.supplier.phone) } : {}), ...(doc.supplier.email ? { Em: doc.supplier.email.slice(0, 100) } : {}),
    },
    BuyerDtls: exp
      ? { Gstin: "URP", LglNm: doc.buyer.name.slice(0, 100), Pos: "96", Addr1: buyer.addr1, ...(buyer.addr2.length >= 3 ? { Addr2: buyer.addr2 } : {}), Loc: buyer.place, Pin: 999999, Stcd: "96" }
      : {
          Gstin: doc.buyer.gstin ?? "URP", LglNm: doc.buyer.name.slice(0, 100), Pos: doc.placeOfSupply?.code ?? "", Addr1: buyer.addr1, ...(buyer.addr2.length >= 3 ? { Addr2: buyer.addr2 } : {}),
          Loc: buyer.place, ...(buyer.pin ? { Pin: Number(buyer.pin) } : {}), Stcd: stateOf(doc.buyer.gstin, doc.buyer.state?.code),
        },
    ...(doc.shipTo ? { ShipDtls: shipDetails(doc.shipTo) } : {}),
    ItemList: items,
    ValDtls: {
      AssVal: n(assessable.toString()), CgstVal: n(doc.totals.cgst), SgstVal: n(doc.totals.sgst), IgstVal: n(doc.totals.igst), CesVal: 0,
      ...(other.gt(0) ? { OthChrg: n(other.toString()) } : {}), ...(roundOff.isZero() ? {} : { RndOffAmt: n(roundOff.toString()) }), TotInvVal: n(doc.totals.total),
      ...(exp && doc.foreign ? { TotInvValFc: n(doc.foreign.total) } : {}),
    },
    ...(exp
      ? {
          ExpDtls: {
            ...(exp.shippingBill ? { ShipBNo: exp.shippingBill } : {}), ...(exp.shippingDate ? { ShipBDt: dmy(exp.shippingDate) } : {}), ...(exp.port ? { Port: exp.port } : {}),
            ...(doc.foreign ? { ForCur: doc.foreign.currency } : {}), CntCode: exp.country ?? "",
          },
        }
      : {}),
    ...(doc.kind === "CREDIT_NOTE" && doc.against ? { RefDtls: { PrecDocDtls: [{ InvNo: doc.against.number, InvDt: dmy(doc.against.date) }] } } : {}),
  };
}

const goodsOf = (doc: InvoiceDocument) => doc.lines.filter((l) => !isService(l.hsn));

/** The value of the goods on the invoice, with their tax: the e-way bill threshold is ₹50,000. */
export function goodsValue(doc: InvoiceDocument) {
  return goodsOf(doc).reduce((s, l) => s.plus(l.taxable).plus(l.cgst).plus(l.sgst).plus(l.igst), dec(0));
}

export function eWayBillProblems(doc: InvoiceDocument, t: Transport | null): string[] {
  const problems: string[] = [];
  if (doc.kind !== "SALES") problems.push("E-way bills here are for sales invoices.");
  if (doc.status === "REVERSED") problems.push("The invoice was reversed.");
  else if (doc.status !== "POSTED") problems.push("Post the invoice first.");
  if (!doc.supplier.gstin) problems.push("Choose your GSTIN on the invoice.");
  if (!goodsOf(doc).length) problems.push("There are no goods on this invoice, only services.");
  const from = splitAddress(doc.supplier.address);
  const to = splitAddress(doc.shipTo?.address ?? doc.buyer.address);
  if (!from.pin || from.place.length < 3) problems.push(SELLER_ADDRESS_PROBLEM);
  if (!to.pin || !to.addr1) problems.push("Add the delivery address with its PIN code.");
  goodsOf(doc).forEach((l) => {
    if (!l.hsn || !/^\d{4,8}$/.test(l.hsn)) problems.push(`${l.description} needs an HSN code.`);
  });
  if (!t?.transMode) problems.push("Enter the transport details.");
  else {
    if (t.distance === null || t.distance < 0 || t.distance > 4000) problems.push("Enter the distance in km (0 lets the portal work it out).");
    if (t.transMode === "1" && !t.vehicleNo && !t.transporterId) problems.push("Enter the vehicle number or the transporter's ID.");
    if (t.transMode !== "1" && !t.transDocNo && !t.transporterId) problems.push("Enter the railway receipt, airway bill or bill of lading number.");
  }
  return problems;
}

/** One bill for the e-way bill portal's bulk upload. */
export function eWayBillJson(doc: InvoiceDocument, t: Transport) {
  const from = splitAddress(doc.supplier.address);
  // The address the goods travel to; the party stays the one billed.
  const to = splitAddress(doc.shipTo?.address ?? doc.buyer.address);
  const goods = goodsOf(doc);
  const sum = (k: "taxable" | "cgst" | "sgst" | "igst") => goods.reduce((s, l) => s.plus(l[k]), dec(0));
  const fromState = Number((doc.supplier.gstin ?? "").slice(0, 2) || doc.supplier.state?.code || 0);
  const toState = Number((doc.buyer.gstin ?? "").slice(0, 2) || doc.buyer.state?.code || doc.placeOfSupply?.code || 0);
  const rate = (l: (typeof goods)[number], half: boolean) => (half ? Number(dec(l.gstRate).div(2).toString()) : Number(dec(l.gstRate).toString()));
  const local = doc.mode === "local";
  return {
    userGstin: doc.supplier.gstin ?? "",
    supplyType: "O",
    subSupplyType: 1,
    subSupplyDesc: "",
    docType: "INV",
    docNo: doc.number,
    docDate: dmy(doc.date),
    // 1: regular; 2: billed to one address, shipped to another.
    transType: doc.shipTo ? 2 : 1,
    fromGstin: doc.supplier.gstin ?? "",
    fromTrdName: doc.supplier.name.slice(0, 100),
    fromAddr1: from.addr1,
    fromAddr2: from.addr2,
    fromPlace: from.place,
    fromPincode: Number(from.pin ?? 0),
    fromStateCode: fromState,
    actualFromStateCode: fromState,
    toGstin: doc.buyer.gstin ?? "URP",
    toTrdName: doc.buyer.name.slice(0, 100),
    toAddr1: to.addr1,
    toAddr2: to.addr2,
    toPlace: to.place,
    toPincode: Number(to.pin ?? 0),
    toStateCode: toState,
    actualToStateCode: Number(doc.shipTo?.state?.code ?? doc.placeOfSupply?.code ?? toState),
    totalValue: n(sum("taxable").toString()),
    cgstValue: n(sum("cgst").toString()),
    sgstValue: n(sum("sgst").toString()),
    igstValue: n(sum("igst").toString()),
    cessValue: 0,
    TotNonAdvolVal: 0,
    OthValue: 0,
    totInvValue: n(goodsValue(doc).toString()),
    transMode: Number(t.transMode),
    transDistance: String(t.distance ?? 0),
    transporterName: t.transporterName ?? "",
    transporterId: t.transporterId ?? "",
    transDocNo: t.transDocNo ?? "",
    transDocDate: t.transDocDate ? dmy(t.transDocDate) : "",
    vehicleNo: (t.vehicleNo ?? "").replace(/[\s-]/g, "").toUpperCase(),
    vehicleType: t.vehicleType ?? "R",
    mainHsnCode: Number(goods[0]?.hsn ?? 0),
    itemList: goods.map((l, i) => ({
      itemNo: i + 1,
      productName: l.description.slice(0, 100),
      productDesc: l.description.slice(0, 100),
      hsnCode: Number(l.hsn ?? 0),
      quantity: Number(dec(l.qty).toFixed(3)),
      qtyUnit: l.unit || "OTH",
      taxableAmount: n(l.taxable),
      sgstRate: local ? rate(l, true) : 0,
      cgstRate: local ? rate(l, true) : 0,
      igstRate: doc.mode === "interstate" ? rate(l, false) : 0,
      cessRate: 0,
      cessNonAdvol: 0,
    })),
  };
}

/** The bulk upload file: one or more bills. */
export const eWayBillFile = (bills: ReturnType<typeof eWayBillJson>[]) => ({ version: "1.0.0621", billLists: bills });
