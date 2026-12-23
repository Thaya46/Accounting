/**
 * What a Tally XML export holds, as plain records: the masters (groups, ledgers, stock items…) and the
 * vouchers. Runs in the browser, so a large file never has to be uploaded whole.
 *
 * Amounts are kept debit-positive here. Tally writes a debit as a negative amount.
 */
import { dec, Decimal, money2 } from "@/lib/money";
import { child, list, MARK, records, text, yes, type XmlNode } from "./xml";

export const BASE_TYPES = ["SALES", "PURCHASE", "RECEIPT", "PAYMENT", "CONTRA", "JOURNAL", "CREDIT_NOTE", "DEBIT_NOTE", "STOCK_JOURNAL"] as const;
export type BaseType = (typeof BASE_TYPES)[number];

export type TallyGroup = { name: string; parent: string; /** For groups made directly under Primary. */ revenue: boolean; debit: boolean; gross: boolean };
/** An unpaid bill (or advance) in an opening balance; `amount` is debit-positive. */
export type TallyOpeningBill = { ref: string; date: string; credit: string; amount: string };
export type TallyLedger = {
  name: string; parent: string; /** Debit-positive. */ opening: string;
  gstin?: string; pan?: string; state?: string; address?: string; email?: string; phone?: string;
  creditDays?: string; creditLimit?: string; bank?: string; bills?: TallyOpeningBill[];
};
export type TallyStock = { godown: string; quantity: string; value: string };
export type TallyItem = {
  name: string; parent: string; unit: string; alias?: string; hsn?: string; gst?: string; sales?: string; purchase?: string; fifo?: boolean;
  opening: TallyStock[]; /** Something the reader couldn't bring over, in words. */ notes?: string[];
};

export type TallyBill = { type: "NEW" | "AGAINST" | "ADVANCE" | "ACCOUNT"; ref: string; amount: string; /** "30 Days" or a date, as in the file. */ credit?: string };
export type TallyLine = { ledger: string; /** Debit-positive. */ amount: string; bills?: TallyBill[]; cheque?: string; chequeDate?: string; /** The day the bank cleared it. */ cleared?: string };
export type TallyLineItem = {
  item: string; ledger: string; /** Positive: goods in (debit side); negative: goods out. */ quantity: string; unit: string;
  /** Value without tax, always positive unless it runs against the voucher. */ value: string;
  rate: string; discount?: string; gst?: string; hsn?: string; godown?: string;
};
export type TallyVoucher = {
  id: string; date: string; type: string; base: BaseType; number: string; ref?: string; refDate?: string; narration?: string;
  party?: string; buyer?: string; gstin?: string; state?: string; place?: string; country?: string; address?: string; company?: string;
  lines: TallyLine[]; items: TallyLineItem[]; notes?: string[];
};

export type TallyFile = {
  company: string;
  groups: TallyGroup[]; ledgers: TallyLedger[]; stockGroups: string[]; godowns: string[]; items: TallyItem[]; vouchers: TallyVoucher[];
  /** The profit brought forward (Profit & Loss A/c), debit-positive. */
  profit: string;
  /** GST heads of the tax ledgers: ledger name → CGST, SGST, IGST or CESS. */
  heads: Record<string, string>;
  /** Vouchers that aren't brought in, by reason. */
  skipped: Record<string, number>;
  /** Voucher types whose kind had to be guessed. */
  guessed: string[];
  from: string | null; to: string | null;
  /** The file ends in the middle of a record. */
  cut: boolean;
};

export class TallyFileError extends Error {}

export const PROFIT_LEDGER = "profit & loss a/c";
export const nameKey = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** "20260401" → "2026-04-01"; "" when it isn't a date. */
export function tallyDate(raw: string): string {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(raw.trim());
  if (!m) return "";
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : "";
}

/**
 * An amount as Tally writes it: "-1180.00", or for a foreign currency "-$100.00 @ ₹82.50/$ = -₹8250.00", whose
 * last part is the value in the books. Null when there is no number.
 */
export function tallyAmount(raw: string): Decimal | null {
  const tail = raw.slice(raw.lastIndexOf("=") + 1);
  const m = /(\d[\d,]*(?:\.\d+)?|\.\d+)/.exec(tail);
  if (!m) return null;
  const value = dec(m[1].replaceAll(",", ""));
  const negative = /[-−]/.test(tail.slice(0, m.index)) || /^\s*\(.*\)\s*$/.test(tail);
  return negative ? value.neg() : value;
}
const signed = (raw: string) => new Decimal(0).minus(tallyAmount(raw) ?? 0);

type Unit = { tail: string; per: Decimal };
/** " 10 Nos", "2 Box 5 Nos" (a compound unit) or "24 Nos = 2 Box": the quantity in the item's main unit. */
export function tallyQuantity(raw: string, units: Map<string, Unit> = new Map(), main = ""): { quantity: Decimal; unit: string } | null {
  const written = raw.split("=").map((s) => s.trim()).filter(Boolean);
  const unitIn = (s: string) => s.replace(/^-?\s*[\d,.]+\s*/, "");
  // "24 Nos = 2 Box": the side in the item's own unit.
  const first = written.find((s) => main && nameKey(unitIn(s)) === nameKey(main)) ?? written[0] ?? "";
  const parts = [...first.matchAll(/(-?\d[\d,]*(?:\.\d+)?)\s*([^\d\s-][^\d]*)?/g)].map((m) => ({ n: dec(m[1].replaceAll(",", "")), unit: (m[2] ?? "").replace(/-\s*$/, "").trim() }));
  if (!parts.length) return null;
  const compound = units.get(nameKey(main));
  if (compound) {
    const heads = parts[0].unit && nameKey(parts[0].unit) === nameKey(compound.tail) && parts.length === 1;
    const n = heads ? parts[0].n : parts[0].n.times(compound.per).plus(parts[1] ? (parts[0].n.lt(0) ? parts[1].n.abs().neg() : parts[1].n.abs()) : 0);
    return { quantity: n, unit: compound.tail };
  }
  // Written in two units without the unit's master to add them up: the whole text, which no item's unit matches.
  return { quantity: parts[0].n, unit: unitIn(first) || main };
}

/** Lines on the same ledger as one, unless they carry bills or bank details of their own. */
function merged(lines: TallyLine[]): TallyLine[] {
  const out: TallyLine[] = [];
  const at = new Map<string, number>();
  for (const l of lines) {
    const plain = !l.bills && !l.cheque && !l.cleared;
    const i = plain ? at.get(nameKey(l.ledger)) : undefined;
    if (i !== undefined) out[i] = { ...out[i], amount: money2(dec(out[i].amount).plus(l.amount)) };
    else {
      if (plain) at.set(nameKey(l.ledger), out.length);
      out.push(l);
    }
  }
  return out;
}

/** "15000.00/nos" → 15000.00 */
const rateOf = (raw: string) => tallyAmount(raw.split("/")[0])?.abs() ?? null;
const last = <T,>(xs: T[]): T | undefined => xs[xs.length - 1];
/** Records with an "applicable from" date: the latest one. */
const current = (n: XmlNode, name: string) => last([...list(n, name)].sort((a, b) => text(a, "APPLICABLEFROM", "FROMDATE", "DATE").localeCompare(text(b, "APPLICABLEFROM", "FROMDATE", "DATE"))));

function namesOf(n: XmlNode): string[] {
  const names = list(n, "LANGUAGENAME.LIST").flatMap((l) => list(l, "NAME.LIST")).flatMap((l) => list(l, "NAME")).map((x) => x.text.replace(/\s+/g, " ").trim());
  const own = (n.attrs.NAME ?? "").replaceAll(MARK, "").replace(/\s+/g, " ").trim() || text(n, "NAME") || names[0] || "";
  return [own, ...names.filter((x) => x && nameKey(x) !== nameKey(own))];
}
const parentOf = (n: XmlNode) => text(n, "PARENT").replace(/^primary$/i, "");

const addressOf = (n: XmlNode | undefined, name: string) => (n ? list(n, name).flatMap((l) => l.children.map((c) => c.text.replace(/\s+/g, " ").trim())).filter(Boolean).join(", ") : "");

/** The GST rate in a RATEDETAILS list: the IGST rate, or CGST and SGST together. */
function gstRate(n: XmlNode | undefined): string | undefined {
  if (!n) return undefined;
  let igst: Decimal | null = null;
  let half = new Decimal(0);
  for (const r of list(n, "RATEDETAILS.LIST")) {
    const head = headOf(text(r, "GSTRATEDUTYHEAD"));
    const rate = tallyAmount(text(r, "GSTRATE"));
    if (!rate) continue;
    if (head === "IGST") igst = rate;
    else if (head === "CGST" || head === "SGST") half = half.plus(rate);
  }
  const rate = igst?.gt(0) ? igst : half;
  return rate.gt(0) ? rate.toDecimalPlaces(2).toString() : undefined;
}

/** Which GST head a ledger or rate name is about. */
export function headOf(name: string): "CGST" | "SGST" | "IGST" | "CESS" | null {
  if (/\bcess\b/i.test(name)) return "CESS";
  if (/igst|integrated/i.test(name)) return "IGST";
  if (/cgst|central tax/i.test(name)) return "CGST";
  if (/sgst|utgst|state tax/i.test(name)) return "SGST";
  return null;
}

const SKIP: [RegExp, string][] = [
  [/^memorandum|^memo\b/, "Memorandum"], [/reversing journal/, "Reversing Journal"], [/physical stock/, "Physical Stock"],
  [/delivery note/, "Delivery Note"], [/receipt note/, "Receipt Note"], [/rejections? (in|out)/, "Rejections"],
  [/(sales|purchase|job work.*) order/, "Orders"], [/material (in|out)/, "Material In and Out"], [/^attendance/, "Attendance"],
];
const KNOWN: Record<string, BaseType> = {
  sales: "SALES", purchase: "PURCHASE", receipt: "RECEIPT", payment: "PAYMENT", contra: "CONTRA", journal: "JOURNAL",
  "credit note": "CREDIT_NOTE", "debit note": "DEBIT_NOTE", "stock journal": "STOCK_JOURNAL", payroll: "JOURNAL",
};

/** The standard kind of a voucher type, following its parents; or why it isn't brought in. */
export function baseType(type: string, parents: Map<string, string>): { base: BaseType; guessed: boolean } | { skip: string } {
  let name = nameKey(type);
  for (let n = 0; n < 10; n++) {
    const skip = SKIP.find(([re]) => re.test(name));
    if (skip) return { skip: skip[1] };
    if (KNOWN[name]) return { base: KNOWN[name], guessed: false };
    const up = parents.get(name);
    if (!up || nameKey(up) === name) break;
    name = nameKey(up);
  }
  // A type whose master isn't in the file ("GST Sales", "Bank Payment"): go by its words.
  for (const [word, base] of [["credit note", "CREDIT_NOTE"], ["debit note", "DEBIT_NOTE"], ["stock journal", "STOCK_JOURNAL"], ["manufactur", "STOCK_JOURNAL"], ["sale", "SALES"], ["invoice", "SALES"], ["purchase", "PURCHASE"], ["receipt", "RECEIPT"], ["payment", "PAYMENT"], ["contra", "CONTRA"]] as const) {
    if (name.includes(word)) return { base, guessed: true };
  }
  return { base: "JOURNAL", guessed: true };
}

const BILL_TYPE: Record<string, TallyBill["type"]> = { "new ref": "NEW", "agst ref": "AGAINST", advance: "ADVANCE", "on account": "ACCOUNT" };

function lineOf(e: XmlNode): TallyLine {
  const bills = list(e, "BILLALLOCATIONS.LIST")
    .map((b): TallyBill => ({ type: BILL_TYPE[text(b, "BILLTYPE").toLowerCase()] ?? "ACCOUNT", ref: text(b, "NAME").slice(0, 100), amount: money2(signed(text(b, "AMOUNT"))), ...(text(b, "BILLCREDITPERIOD") ? { credit: text(b, "BILLCREDITPERIOD") } : {}) }))
    .filter((b) => !dec(b.amount).isZero());
  const banks = list(e, "BANKALLOCATIONS.LIST");
  const cheque = banks.map((b) => text(b, "INSTRUMENTNUMBER")).find(Boolean);
  const chequeDate = banks.map((b) => tallyDate(text(b, "INSTRUMENTDATE"))).find(Boolean);
  // Cleared only when the bank has passed every part of it.
  const cleared = banks.length && banks.every((b) => tallyDate(text(b, "BANKERSDATE"))) ? banks.map((b) => tallyDate(text(b, "BANKERSDATE"))).sort().pop() : undefined;
  return {
    ledger: text(e, "LEDGERNAME"), amount: money2(signed(text(e, "AMOUNT"))),
    ...(bills.length ? { bills } : {}), ...(cheque ? { cheque: cheque.slice(0, 40) } : {}), ...(chequeDate ? { chequeDate } : {}), ...(cleared ? { cleared } : {}),
  };
}
const total = (lines: TallyLine[]) => lines.reduce((s, l) => s.plus(l.amount), new Decimal(0));

type Lookup = { units: Map<string, Unit>; itemUnits: Map<string, string>; parents: Map<string, string> };

function voucherOf(n: XmlNode, look: Lookup, index: number): { voucher: TallyVoucher; guessed: boolean } | { skip: string } {
  if (yes(n, "ISCANCELLED") || /^cancel$/i.test(n.attrs.ACTION ?? "")) return { skip: "Cancelled" };
  if (/^delete$/i.test(n.attrs.ACTION ?? "") || yes(n, "ISDELETED")) return { skip: "Deleted" };
  if (yes(n, "ISOPTIONAL")) return { skip: "Optional" };
  const type = text(n, "VOUCHERTYPENAME") || (n.attrs.VCHTYPE ?? "").trim() || "Journal";
  const kind = baseType(type, look.parents);
  if ("skip" in kind) return kind;

  const items: TallyLineItem[] = [];
  const notes: string[] = [];
  /** One inventory entry, split where its accounting or godown allocations split it. */
  const addItems = (entry: XmlNode, ledger: string, way?: 1 | -1) => {
    const item = text(entry, "STOCKITEMNAME");
    if (!item) return;
    const main = look.itemUnits.get(nameKey(item)) ?? "";
    const gst = gstRate(entry);
    const hsn = text(entry, "GSTHSNNAME", "GSTHSNSACCODE", "HSNCODE").replace(/[\s.]/g, "");
    const rate = rateOf(text(entry, "RATE"));
    const discount = tallyAmount(text(entry, "DISCOUNT"));
    const accounts = list(entry, "ACCOUNTINGALLOCATIONS.LIST");
    const batches = list(entry, "BATCHALLOCATIONS.LIST").filter((b) => text(b, "ACTUALQTY", "BILLEDQTY", "AMOUNT"));
    // Split by godown or batch only when the split carries the whole value.
    const worth = (x: XmlNode) => tallyAmount(text(x, "AMOUNT"))?.abs() ?? new Decimal(0);
    const split = batches.length > 1 && batches.reduce((s, b) => s.plus(worth(b)), new Decimal(0)).eq(worth(entry));
    const parts = split ? batches : [entry];
    const godownOf = (x: XmlNode) => text(x, "GODOWNNAME", "DESTINATIONGODOWNNAME") || (split ? "" : text(batches[0], "GODOWNNAME", "DESTINATIONGODOWNNAME"));
    for (const p of parts) {
      const amount = tallyAmount(text(p, "AMOUNT"));
      const inward = way ? way > 0 : amount && !amount.isZero() ? amount.lt(0) : yes(entry, "ISDEEMEDPOSITIVE");
      const q = tallyQuantity(text(p, "ACTUALQTY") || text(p, "BILLEDQTY"), look.units, main) ?? { quantity: new Decimal(0), unit: main };
      if (q.quantity.isZero() && (!amount || amount.isZero())) continue;
      const whole = tallyQuantity(text(entry, "ACTUALQTY") || text(entry, "BILLEDQTY"), look.units, main)?.quantity.abs();
      const value = (amount ?? new Decimal(0)).abs();
      items.push({
        item, ledger: ledger || text(accounts[0], "LEDGERNAME"), quantity: q.quantity.abs().times(inward ? 1 : -1).toDecimalPlaces(3).toString(), unit: q.unit, value: money2(value),
        // The rate is per billed unit; a compound unit's rate is worked out again from the value.
        rate: money2(rate && !look.units.has(nameKey(main)) ? rate : q.quantity.isZero() ? value : value.div(whole && parts.length === 1 ? whole : q.quantity.abs())),
        ...(discount?.gt(0) && discount.lte(100) ? { discount: discount.toDecimalPlaces(2).toString() } : {}), ...(gst ? { gst } : {}), ...(hsn ? { hsn } : {}),
        ...(godownOf(p) ? { godown: godownOf(p) } : {}),
      });
    }
  };

  const inventory = [...list(n, "ALLINVENTORYENTRIES.LIST"), ...list(n, "INVENTORYENTRIES.LIST")];
  let lines: TallyLine[] = [];
  if (kind.base === "STOCK_JOURNAL") {
    for (const e of list(n, "INVENTORYENTRIESOUT.LIST")) addItems(e, "", -1);
    for (const e of list(n, "INVENTORYENTRIESIN.LIST")) addItems(e, "", 1);
    for (const e of inventory) addItems(e, "");
  } else {
    const all = list(n, "ALLLEDGERENTRIES.LIST").filter((e) => text(e, "LEDGERNAME"));
    const own = list(n, "LEDGERENTRIES.LIST").filter((e) => text(e, "LEDGERNAME"));
    const goods = inventory.flatMap((e) => list(e, "ACCOUNTINGALLOCATIONS.LIST")).filter((e) => text(e, "LEDGERNAME")).map((e) => ({ ledger: text(e, "LEDGERNAME"), amount: money2(signed(text(e, "AMOUNT"))) }));
    const [allLines, ownLines] = [all.map(lineOf), own.map(lineOf)];
    // An invoice's sales ledger sits inside its item lines; an accounting voucher lists every ledger. Take the set that balances.
    const sets = [[...ownLines, ...goods], allLines, [...allLines, ...goods], ownLines].filter((s) => s.length > 1);
    lines = (sets.find((s) => total(s).isZero()) ?? sets.sort((a, b) => b.length - a.length)[0] ?? [...allLines, ...ownLines]);
    lines = merged(lines).filter((l) => !dec(l.amount).isZero());
    for (const e of inventory) addItems(e, "");
    if (!inventory.length) for (const e of [...all, ...own]) for (const x of list(e, "INVENTORYALLOCATIONS.LIST")) addItems(x, text(e, "LEDGERNAME"));
  }

  const date = tallyDate(text(n, "DATE"));
  const number = text(n, "VOUCHERNUMBER");
  const guid = text(n, "GUID") || (n.attrs.REMOTEID ?? "").trim();
  const party = text(n, "PARTYLEDGERNAME", "PARTYNAME");
  const optional = {
    ref: text(n, "REFERENCE").slice(0, 100), refDate: tallyDate(text(n, "REFERENCEDATE")), narration: (child(n, "NARRATION")?.text ?? "").trim().slice(0, 1000),
    party, buyer: text(n, "BASICBUYERNAME", "PARTYMAILINGNAME", "PARTYNAME"), gstin: text(n, "PARTYGSTIN", "BASICBUYERSSALESTAXNO").replace(/\s+/g, "").toUpperCase(),
    state: text(n, "STATENAME"), place: text(n, "PLACEOFSUPPLY"), country: text(n, "COUNTRYOFRESIDENCE"), address: addressOf(n, "ADDRESS.LIST").slice(0, 400), company: text(n, "CMPGSTIN").toUpperCase(),
  };
  return {
    guessed: kind.guessed,
    voucher: {
      // Files made by other programs may have no GUID: the type, number, date and place in the file stand in for it.
      id: (guid || `${nameKey(type)}|${number}|${date}${number ? "" : `|${index}`}`).slice(0, 110), date, type, base: kind.base, number: number.slice(0, 60),
      ...(Object.fromEntries(Object.entries(optional).filter(([, v]) => v)) as Partial<TallyVoucher>), lines, items, ...(notes.length ? { notes } : {}),
    },
  };
}

function ledgerOf(n: XmlNode): TallyLedger {
  const [name] = namesOf(n);
  const mail = current(n, "LEDMAILINGDETAILS.LIST");
  const reg = current(n, "LEDGSTREGDETAILS.LIST");
  const pin = text(n, "PINCODE") || text(mail, "PINCODE");
  const address = [addressOf(n, "ADDRESS.LIST") || addressOf(mail, "ADDRESS.LIST"), pin].filter(Boolean).join(" - ");
  const bills = list(n, "BILLALLOCATIONS.LIST")
    .map((b): TallyOpeningBill => ({ ref: text(b, "NAME").slice(0, 100), date: tallyDate(text(b, "BILLDATE")), credit: text(b, "BILLCREDITPERIOD"), amount: money2(signed(text(b, "OPENINGBALANCE", "AMOUNT"))) }))
    .filter((b) => b.ref && !dec(b.amount).isZero());
  const rest = {
    gstin: (text(n, "PARTYGSTIN") || text(reg, "GSTIN")).replace(/\s+/g, "").toUpperCase(), pan: text(n, "INCOMETAXNUMBER").replace(/\s+/g, "").toUpperCase(),
    state: text(n, "LEDSTATENAME", "STATENAME") || text(mail, "STATE") || text(n, "PRIORSTATENAME"), address: address.slice(0, 400), email: text(n, "EMAIL"), phone: text(n, "LEDGERMOBILE", "LEDGERPHONE"),
    creditDays: /^\s*(\d+)/.exec(text(n, "BILLCREDITPERIOD"))?.[1] ?? "", creditLimit: ((v) => (v && !v.isZero() ? money2(v.abs()) : ""))(tallyAmount(text(n, "CREDITLIMIT"))), bank: text(n, "BANKNAME", "BANKINGCONFIGBANK"),
  };
  return { name, parent: parentOf(n), opening: money2(signed(text(n, "OPENINGBALANCE"))), ...(Object.fromEntries(Object.entries(rest).filter(([, v]) => v)) as Partial<TallyLedger>), ...(bills.length ? { bills } : {}) };
}

function itemOf(n: XmlNode, units: Map<string, Unit>): TallyItem {
  const [name, alias] = namesOf(n);
  const main = text(n, "BASEUNITS");
  const unit = units.get(nameKey(main))?.tail ?? main;
  const gst = current(n, "GSTDETAILS.LIST");
  const hsn = (text(current(n, "HSNDETAILS.LIST"), "HSNCODE", "HSN") || text(gst, "HSNCODE") || text(n, "HSNCODE")).replace(/[\s.]/g, "");
  const rate = gst ? list(gst, "STATEWISEDETAILS.LIST").map(gstRate).find(Boolean) : undefined;
  const price = (listName: string) => { const r = current(n, listName); return r ? rateOf(text(r, "RATE")) : null; };
  const [sales, purchase] = [price("STANDARDPRICELIST.LIST"), price("STANDARDCOSTLIST.LIST")];
  const notes: string[] = [];
  const stock = (x: XmlNode, godown: string): TallyStock | null => {
    const q = tallyQuantity(text(x, "OPENINGBALANCE"), units, main);
    if (!q || q.quantity.isZero()) return null;
    const value = tallyAmount(text(x, "OPENINGVALUE"))?.abs() ?? q.quantity.abs().times(rateOf(text(x, "OPENINGRATE")) ?? 0);
    return { godown, quantity: q.quantity.toDecimalPlaces(3).toString(), value: money2(value) };
  };
  // Opening stock per godown and batch; batches in one godown are added up.
  const byGodown = new Map<string, TallyStock>();
  for (const b of list(n, "BATCHALLOCATIONS.LIST")) {
    const s = stock(b, text(b, "GODOWNNAME"));
    if (!s) continue;
    const at = byGodown.get(nameKey(s.godown));
    byGodown.set(nameKey(s.godown), at ? { ...at, quantity: dec(at.quantity).plus(s.quantity).toString(), value: money2(dec(at.value).plus(s.value)) } : s);
  }
  const whole = stock(n, "");
  let opening = [...byGodown.values()];
  // The item's own total is what the books carry: use it when the split doesn't add up to it.
  if (whole && (!opening.length || !opening.reduce((s, o) => s.plus(o.quantity), new Decimal(0)).eq(whole.quantity))) opening = [whole];
  if (yes(n, "ISBATCHWISEON")) notes.push("Batch numbers aren't brought in.");
  return {
    name, parent: parentOf(n), unit, opening,
    ...(alias ? { alias } : {}), ...(hsn ? { hsn } : {}), ...(rate ? { gst: rate } : {}), ...(sales?.gt(0) ? { sales: money2(sales) } : {}), ...(purchase?.gt(0) ? { purchase: money2(purchase) } : {}),
    ...(/fifo/i.test(text(n, "COSTINGMETHOD")) ? { fifo: true } : {}), ...(notes.length ? { notes } : {}),
  };
}

const MASTERS = new Set(["GROUP", "LEDGER", "UNIT", "GODOWN", "STOCKGROUP", "STOCKITEM", "VOUCHERTYPE"]);
const WANTED = new Set([...MASTERS, "VOUCHER", "SVCURRENTCOMPANY"]);

export const looksLikeTally = (xml: string) => /<(ENVELOPE|TALLYMESSAGE)\b/i.test(xml.slice(0, 4000)) && /<(TALLYMESSAGE|VOUCHER|LEDGER|GROUP|STOCKITEM)\b/i.test(xml);

/**
 * Reads one or more export files together, so vouchers in one can use the voucher types and units in another.
 * Yields how far it has got (0 to 1) between batches, so a page can show progress.
 */
export function* readTally(files: { name: string; text: string }[]): Generator<number, TallyFile> {
  const size = files.reduce((s, f) => s + f.text.length, 0) || 1;
  const state: { cut?: boolean } = {};
  const nodes: Record<string, XmlNode[]> = {};
  const out: TallyFile = { company: "", groups: [], ledgers: [], stockGroups: [], godowns: [], items: [], vouchers: [], profit: "0.00", heads: {}, skipped: {}, guessed: [], from: null, to: null, cut: false };
  for (const f of files) if (!looksLikeTally(f.text)) throw new TallyFileError(`${f.name} isn't a Tally XML file. In Tally, export with the file format XML (Data Interchange).`);

  // Masters first: vouchers need the units and voucher types.
  let done = 0;
  let count = 0;
  for (const f of files) {
    for (const { node, at } of records(f.text, WANTED, state)) {
      if (node.name === "SVCURRENTCOMPANY") out.company ||= node.text.replace(/\s+/g, " ");
      else if (node.name !== "VOUCHER") (nodes[node.name] ??= []).push(node);
      if (++count % 400 === 0) yield ((done + at) / size) * 0.4;
    }
    done += f.text.length;
  }
  const of = (name: string) => nodes[name] ?? [];
  // A master exported twice (in two files) counts once: the last one read.
  const unique = <T extends { name: string }>(rows: T[]) => [...new Map(rows.filter((r) => r.name).map((r) => [nameKey(r.name), r])).values()];

  const units = new Map<string, Unit>();
  for (const u of of("UNIT")) {
    const [base, tail, per] = [text(u, "BASEUNITS"), text(u, "ADDITIONALUNITS"), tallyAmount(text(u, "CONVERSION"))];
    if (base && tail && per?.gt(0)) units.set(nameKey(namesOf(u)[0]), { tail, per });
  }
  // Standard groups that were renamed keep their first name in RESERVEDNAME.
  const standard = new Map<string, string>();
  for (const g of of("GROUP")) {
    const [name] = namesOf(g);
    const reserved = (g.attrs.RESERVEDNAME ?? "").replaceAll(MARK, "").trim();
    if (reserved) standard.set(nameKey(name), reserved);
  }
  const under = (parent: string) => standard.get(nameKey(parent)) ?? parent;
  out.groups = unique(of("GROUP").filter((g) => !standard.has(nameKey(namesOf(g)[0]))).map((g) => ({ name: namesOf(g)[0], parent: under(parentOf(g)), revenue: yes(g, "ISREVENUE"), debit: yes(g, "ISDEEMEDPOSITIVE"), gross: yes(g, "AFFECTSGROSSPROFIT") })));
  const ledgers = unique(of("LEDGER").map((n) => {
    const l = ledgerOf(n);
    const head = headOf(text(n, "GSTDUTYHEAD")) ?? (/gst/i.test(text(n, "TAXTYPE")) ? headOf(l.name) : null);
    if (head) out.heads[l.name] = head;
    return { ...l, parent: under(l.parent) };
  }));
  // The one ledger without a group: Tally keeps earlier years' profit in it.
  out.profit = ledgers.find((l) => nameKey(l.name) === PROFIT_LEDGER)?.opening ?? "0.00";
  out.ledgers = ledgers.filter((l) => nameKey(l.name) !== PROFIT_LEDGER);
  out.stockGroups = unique(of("STOCKGROUP").map((n) => ({ name: namesOf(n)[0] }))).map((g) => g.name);
  out.godowns = unique(of("GODOWN").map((n) => ({ name: namesOf(n)[0] }))).map((g) => g.name);
  out.items = unique(of("STOCKITEM").map((n) => itemOf(n, units)));
  const itemUnits = new Map(of("STOCKITEM").map((n) => [nameKey(namesOf(n)[0]), text(n, "BASEUNITS")]));
  const parents = new Map(of("VOUCHERTYPE").map((n) => [nameKey(namesOf(n)[0]), under((n.attrs.RESERVEDNAME ?? "").replaceAll(MARK, "").trim() || parentOf(n))]));
  for (const key of Object.keys(nodes)) delete nodes[key];
  yield 0.4;

  done = 0;
  const seen = new Set<string>();
  const guessed = new Set<string>();
  const skip = (why: string) => void (out.skipped[why] = (out.skipped[why] ?? 0) + 1);
  let index = 0;
  for (const f of files) {
    for (const { node, at } of records(f.text, new Set(["VOUCHER"]), state)) {
      const v = voucherOf(node, { units, itemUnits, parents }, index++);
      if ("skip" in v) skip(v.skip);
      else if (seen.has(v.voucher.id)) skip("In the file twice");
      else {
        seen.add(v.voucher.id);
        if (v.guessed) guessed.add(v.voucher.type);
        out.vouchers.push(v.voucher);
      }
      if (index % 100 === 0) yield 0.4 + ((done + at) / size) * 0.6;
    }
    done += f.text.length;
  }
  // By date, money in before invoices on the same day: an advance has to be there before an invoice uses it.
  const order = (v: TallyVoucher) => (v.base === "RECEIPT" || v.base === "PAYMENT" ? 0 : 1);
  out.vouchers = out.vouchers.map((v, i) => ({ v, i })).sort((a, b) => a.v.date.localeCompare(b.v.date) || order(a.v) - order(b.v) || a.i - b.i).map((x) => x.v);
  const dates = out.vouchers.map((v) => v.date).filter(Boolean);
  out.from = dates[0] ?? null;
  out.to = dates[dates.length - 1] ?? null;
  out.guessed = [...guessed];
  out.cut = Boolean(state.cut);
  yield 1;
  return out;
}

/** Reads the files in one go (on the server and in tests). */
export function readTallyNow(files: { name: string; text: string }[]): TallyFile {
  const g = readTally(files);
  for (;;) {
    const step = g.next();
    if (step.done) return step.value;
  }
}
