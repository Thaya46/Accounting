"use client";

import * as React from "react";
import { FilePlus2, HandCoins, Plus, Trash2 } from "lucide-react";
import { isBillLedger, isFixedAsset, isMoneyAccount } from "@/lib/accounting/account-roles";
import { EXPORT_PLACE, states, validGstin } from "@/lib/accounting/gst-india";
import { GST_RATES, gstModeFor, invoiceTotals, lineAmounts, UQC, UQC_CODES, type GstMode } from "@/lib/accounting/invoice-math";
import { dec, formatMoney, type Decimal } from "@/lib/money";
import type { Prefill } from "@/lib/accounting/trade-documents";
import { TRADE } from "@/lib/accounting/trade-kinds";
import { ITC_HINT, ITC_INTO_COST, ITC_LABEL, ITC_USES, isItcUse, type ItcUse } from "@/lib/accounting/gst-setoff";
import type { SectionView } from "@/lib/accounting/tds";
import { panHolder, partyPan, rateFor, workOut } from "@/lib/accounting/tds-rules";
import { plain, quotePrice, type PriceEntry, type PriceLevelOption } from "@/lib/accounting/price-math";
import { ActionForm, ActionMessage, SubmitButton } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/ui/feedback";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Separator } from "@/components/ui/misc";
import { SegmentedControl } from "@/components/transactions/form-parts";
import { alterBillAction, openBillsAction, recordBill } from "./actions";
import { BillPicker, pickedTotal, useOpenBills, type Picked } from "@/components/transactions/bill-picker";
import type { BillAlterValues } from "@/lib/accounting/alter";
import type { ScanPrefill } from "@/lib/accounting/bill-scans";
import { BatchFields, knownBatch as isKnownBatch, type BatchOption } from "@/components/inventory/batch-fields";
import { SerialFields, splitSerials, type SerialOption } from "@/components/inventory/serial-fields";
import type { OpenAdvance } from "@/lib/accounting/advances";
import { ShipToFields, type SavedShipTo } from "@/components/billing/ship-to-fields";

type Account = { id: string; code?: string; name: string; type: string; subtype: string | null; partyType: string | null; gstin: string | null; pan?: string | null; state: string | null; address: string | null; priceLevelId?: string | null;
  /** Customers: the most they may owe, and what they owe now. */
  creditLimit?: string | null; balance?: string;
  /** Days they have to pay, which set the due date. */
  creditDays?: number | null;
  /** Expense ledgers: what GST on bills booked to them can be claimed as, by default. */
  itcUse?: string | null;
};
type TdsData = { lastSection: Record<string, string>; yearSoFar: Record<string, { base: string; taxable: string }> };
const RATE_RE = /^\d{1,2}(\.\d{1,3})?$/;
const sectionName = (s: SectionView) => `${s.oldSection ?? s.section} · ${s.name}`;
type Registration = { id: string; gstin: string; legalName: string; /** REGULAR, or a composition scheme (CMP_...). */ scheme?: string };
type Mode = "issue" | "payment";
type Item = { key: number; qty: string; price: string; discount: string; gstRate: string; name: string; hsn: string; unit: string; stockItem: string; godown: string; sourceLine: string; /** The price came from a price list, so it follows quantity breaks. */ priced?: boolean;
  /** Items kept in batches: the batch number, and the expiry of a new batch. */ batch?: string; expiry?: string;
  /** Serial-numbered items: the units' numbers. */ serials?: string;
  /** The line's own income or expense ledger, when not the document's. */ account?: string;
  /** Its wording on the scanned bill. */ text?: string };
type ForeignBill = { accountId: string; refNo: string; currency: string; total: string; open: string; rate: string };
const FX_RE = /^\d{1,9}(\.\d{1,6})?$/;
const ROUND_RE = /^-?(0(\.\d{1,2})?|\.\d{1,2})$/;
export type StockOption = { id: string; name: string; unit: string; batchWise?: boolean; expiryDates?: boolean; serialNumbers?: boolean; altUnit?: string | null; altFactor?: string | null; hsn: string | null; gstRate: string; salesRate: string | null; purchaseRate: string | null; onHand: Record<string, string> };
const QTY = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

const MODES = [
  { value: "issue" as const, label: "New invoice or bill", icon: FilePlus2 },
  { value: "payment" as const, label: "Receipt or payment", icon: HandCoins },
];
const STATE_OPTIONS = Object.entries(states).sort(([a], [b]) => a.localeCompare(b));

function Options({ accounts, split = false }: { accounts: Account[]; /** Fixed assets in a group of their own, after the expenses. */ split?: boolean }) {
  const list = (some: Account[]) =>
    some.map((a) => (
      <option key={a.id} value={a.id}>
        {a.name}
      </option>
    ));
  const fixed = split ? accounts.filter(isFixedAsset) : [];
  if (!fixed.length) return list(accounts);
  return (
    <>
      <optgroup label="Expenses">{list(accounts.filter((a) => !isFixedAsset(a)))}</optgroup>
      <optgroup label="Fixed assets">{list(fixed)}</optgroup>
    </>
  );
}

/** The due date: the issue date plus the party's credit days, if they have any. */
function dueFor(date: string, days: number | null | undefined) {
  if (!days || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Tax ledgers that aren't for GST on invoices and bills: never the default.
const NOT_INVOICE_GST = new Set(["GST-RCM", "TDS-PAYABLE", "TCS-PAYABLE", "PT-PAYABLE", "TDS-SALARY"]);
/** The GST ledger a new invoice or bill starts with: the standard output or input tax ledger. */
function defaultTaxLedger(accounts: Account[], sale: boolean) {
  const tax = accounts.filter((a) => a.subtype === "TAX" && a.type === (sale ? "LIABILITY" : "ASSET") && !NOT_INVOICE_GST.has(a.code ?? ""));
  return (tax.find((a) => a.code === (sale ? "TAX-OUTPUT" : "TAX-INPUT")) ?? tax.find((a) => /gst|output|input/i.test(a.name)) ?? tax[0])?.id;
}

const stateOf = (gstin: string, ledgerState: string | null | undefined) => (validGstin(gstin) ? gstin.slice(0, 2) : ledgerState && Object.hasOwn(states, ledgerState) ? ledgerState : "");

export function BillingForm({
  workspaceId,
  accounts,
  registrations,
  today,
  requestId,
  currency,
  nextNumber,
  stockItems = [],
  godowns = [],
  prefill = null,
  tdsSections = [],
  tdsData = { lastSection: {}, yearSoFar: {} },
  priceLevels = [],
  prices = [],
  currencies = [],
  foreignBills = [],
  batches = [],
  serials = [],
  advances = [],
  shipAddresses = [],
  alter = null,
  scan = null,
}: {
  workspaceId: string;
  accounts: Account[];
  registrations: Registration[];
  today: string;
  requestId: string;
  currency: string;
  nextNumber: string;
  stockItems?: StockOption[];
  godowns?: { id: string; name: string }[];
  /** Lines and party taken from an order or delivery/receipt note. */
  prefill?: Prefill | null;
  tdsSections?: SectionView[];
  tdsData?: TdsData;
  /** Price levels and their lists, for customers on a level. */
  priceLevels?: PriceLevelOption[];
  prices?: PriceEntry[];
  /** Foreign currencies a document can be priced in. */
  currencies?: string[];
  /** Foreign-currency invoices and bills still open: a receipt or payment settles one at a time, in its currency. */
  foreignBills?: ForeignBill[];
  batches?: BatchOption[];
  /** Units of serial-numbered items in stock. */
  serials?: SerialOption[];
  /** Customers' advances not used up yet, for an invoice to use. */
  advances?: OpenAdvance[];
  /** Where customers' goods were delivered before. */
  shipAddresses?: SavedShipTo[];
  /** Altering a posted document: what it holds now. */
  alter?: BillAlterValues | null;
  /** A supplier's bill read from a photo or PDF: only suppliers can be chosen, and the file is attached on saving. */
  scan?: ScanPrefill | null;
}) {
  const [party, setParty] = React.useState(prefill?.party ?? alter?.party ?? scan?.party ?? "");
  const [mode, setMode] = React.useState<Mode>(alter?.mode ?? "issue");
  const [gst, setGst] = React.useState<GstMode>(prefill?.gst ?? alter?.gst ?? scan?.gst ?? "none");
  const [registration, setRegistration] = React.useState(prefill?.registration || alter?.registration || scan?.registration || (registrations.length === 1 && !alter ? registrations[0].id : ""));
  const [partyGstin, setPartyGstin] = React.useState(prefill?.partyGstin ?? alter?.partyGstin ?? (scan ? scan.partyGstin || accounts.find((a) => a.id === scan.party)?.gstin || "" : ""));
  const [place, setPlace] = React.useState(prefill?.place ?? alter?.place ?? scan?.place ?? "");
  const blankItem = (key: number, gstRate = "18"): Item => ({ key, qty: "1", price: "", discount: "", gstRate, name: "", hsn: "", unit: "NOS", stockItem: "", godown: godowns[0]?.id ?? "", sourceLine: "", batch: "", expiry: "", serials: "", account: "" });
  const [items, setItems] = React.useState<Item[]>(() =>
    prefill
      ? prefill.lines.map((l, key) => ({ ...l, key, godown: l.godown || (godowns[0]?.id ?? "") }))
      : alter?.lines.length
        ? alter.lines.map((l, key) => ({ ...l, key, sourceLine: "", godown: l.godown || (godowns[0]?.id ?? "") }))
        : alter?.mode === "payment"
          ? [{ ...blankItem(0), name: "Payment", price: alter.amount }]
          : scan?.lines.length
            ? scan.lines.map((l, key) => ({ ...blankItem(key), ...l }))
            : [blankItem(0)],
  );
  const nextKey = React.useRef(items.length);
  const source = prefill?.source;
  // A party's TDS or TCS section starts as the one used on their last document.
  const lastSectionFor = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    const kind = a?.type === "ASSET" ? "TCS" : "TDS";
    const last = tdsData.lastSection[id];
    return tdsSections.some((s) => s.id === last && s.kind === kind) ? last : "";
  };
  const [tdsSection, setTdsSection] = React.useState(() => (alter ? alter.tdsSection : lastSectionFor(prefill?.party ?? scan?.party ?? "")));
  const [level, setLevel] = React.useState(() => accounts.find((a) => a.id === prefill?.party)?.priceLevelId ?? "");
  const [date, setDate] = React.useState(alter?.date ?? scan?.date ?? today);
  const [due, setDue] = React.useState(() => alter?.due ?? (scan?.due || dueFor(scan?.date ?? today, accounts.find((a) => a.id === (prefill?.party ?? scan?.party))?.creditDays)));
  const [rcm, setRcm] = React.useState(alter?.rcm ?? scan?.rcm ?? false);
  const [itcUse, setItcUse] = React.useState<ItcUse>(() => {
    const use = alter ? alter.itcUse : scan ? accounts.find((a) => a.id === scan.account)?.itcUse : null;
    return isItcUse(use) ? use : "ELIGIBLE";
  });
  const [roundOff, setRoundOff] = React.useState(alter?.roundOff ?? scan?.roundOff ?? "");
  const [tdsRate, setTdsRate] = React.useState(alter?.tdsRate ?? "");
  const [customerTds, setCustomerTds] = React.useState(alter?.customerTds ?? "");
  const [docCurrency, setDocCurrency] = React.useState(currency);
  const [fxRate, setFxRate] = React.useState("");
  const [reference, setReference] = React.useState(alter?.reference ?? scan?.reference ?? "");
  const [picked, setPicked] = React.useState<Picked>(() => Object.fromEntries((alter?.bills ?? []).map((b) => [b.ref, b.amount])));
  const [foreignRef, setForeignRef] = React.useState<string | null>(null);
  // Until an amount is typed, it follows the bills ticked.
  const [amountTyped, setAmountTyped] = React.useState(alter?.mode === "payment");
  const [supply, setSupply] = React.useState<"" | "SEZ" | "DEXP">(alter?.supply ?? "");
  const [lut, setLut] = React.useState(alter?.lut ?? false);
  const [isAdvance, setIsAdvance] = React.useState(false);
  const [advGst, setAdvGst] = React.useState(false);
  const [advRate, setAdvRate] = React.useState("18");
  const [useAdvance, setUseAdvance] = React.useState("");
  const [useAmount, setUseAmount] = React.useState("");
  const [docAccount, setDocAccount] = React.useState(alter?.account ?? scan?.account ?? "");
  // Lines booked to ledgers of their own, like goods and freight on one invoice.
  const [splitLedgers, setSplitLedgers] = React.useState(() => Boolean(alter?.lines.some((l) => l.account)));

  const isParty = (a: Account, type: "ASSET" | "LIABILITY") =>
    a.type === type && (["DEBTOR", "CREDITOR"].includes(a.partyType ?? "") || ["RECEIVABLE", "PAYABLE"].includes(a.subtype ?? ""));
  const customers = scan ? [] : accounts.filter((a) => isParty(a, "ASSET"));
  const suppliers = accounts.filter((a) => isParty(a, "LIABILITY"));
  const selected = accounts.find((a) => a.id === party);
  const sale = customers.some((a) => a.id === party);
  const payment = mode === "payment";
  // A receipt or payment settles the party's open bills; what isn't matched stays on account.
  const matching = payment && !isAdvance;
  const openBills = useOpenBills(matching ? (p, d) => openBillsAction(workspaceId, p, d, alter?.id) : null, party, date);
  // A receipt or payment of a foreign-currency bill is in that currency; a new document in the one chosen.
  const settling = matching && party && foreignRef ? foreignBills.find((b) => b.accountId === party && b.refNo === foreignRef) : undefined;
  const fxCode = payment ? (settling?.currency ?? null) : docCurrency !== currency ? docCurrency : null;
  const rateValue = fxCode && FX_RE.test(fxRate) && dec(fxRate).gt(0) ? dec(fxRate) : null;
  React.useEffect(() => {
    if (settling) setFxRate(settling.rate);
  }, [settling?.accountId, settling?.refNo]); // eslint-disable-line react-hooks/exhaustive-deps
  const ourState = registrations.find((r) => r.id === registration)?.gstin.slice(0, 2) ?? "";
  const partyState = stateOf(partyGstin, selected?.state);
  const gstinProblem = partyGstin && !validGstin(partyGstin) ? "This GSTIN doesn't look right. Check all 15 characters." : null;

  // A composition dealer issues bills of supply (no GST) and pays no GST it can claim back.
  const composition = Boolean(registrations.find((r) => r.id === registration)?.scheme?.startsWith("CMP_")) && !payment;
  // SEZ supplies and deemed exports: sales to a registered customer under a regular registration.
  const canSupply = sale && !payment && Boolean(registration) && !composition && place !== EXPORT_PLACE;
  const supplyType = canSupply ? supply : "";
  // Exports and SEZ supplies can go under a LUT or bond: no IGST, the rate still reported.
  const canLut = sale && !payment && !composition && (place === EXPORT_PLACE || supplyType === "SEZ");
  const underLut = canLut && lut;

  // With your GSTIN chosen, the states decide CGST + SGST or IGST; you can still change it.
  const expected = composition && sale ? "none" : underLut || supplyType === "SEZ" ? "interstate" : registration && !payment ? gstModeFor(sale ? ourState : partyState, place) : null;
  React.useEffect(() => {
    if (expected) setGst(expected);
  }, [expected]);

  const choose = (id: string) => {
    setParty(id);
    setPicked({});
    setForeignRef(null);
    const a = accounts.find((x) => x.id === id);
    // What a scanned bill says goes before what the ledger says.
    const gstin = scan?.partyGstin || a?.gstin || "";
    setPartyGstin(gstin);
    const isSale = customers.some((c) => c.id === id);
    if (!scan) setDocAccount(alter && id === alter.party ? alter.account : "");
    if (isSale !== sale) setItems((list) => list.map((i) => ({ ...i, account: "" })));
    if (!scan?.place) setPlace(isSale ? stateOf(gstin, a?.state) : ourState || stateOf(gstin, a?.state));
    setTdsSection(lastSectionFor(id));
    setTdsRate("");
    if (!scan?.due) setDue(dueFor(date, a?.creditDays));
    if (isSale) setRcm(false);
    const nextLevel = isSale ? (a?.priceLevelId ?? "") : "";
    if (nextLevel !== level) reprice(nextLevel, isSale);
  };
  // A supplier added from the bill is chosen here, and what was already typed stays.
  const found = scan?.party ?? "";
  const known = React.useRef(found);
  React.useEffect(() => {
    if (found !== known.current && found && !party) choose(found);
    known.current = found;
  }, [found]);

  const taxed = !payment && gst !== "none";
  // Tax actually charged: none under a LUT. Item rates show when taxed, and on a bill of supply (exempt goods at 0%).
  const charged = taxed && !underLut;
  const showRates = taxed || (composition && sale);
  const accountLabel = !party ? (payment ? "Cash or bank account" : "Income or expense account") : payment ? (sale ? "Received into" : "Paid from") : sale ? "Sales income account" : "Expense or fixed asset account";
  const submitLabel = !party ? "Save" : payment ? (sale ? "Record receipt" : "Record payment") : sale ? "Save invoice" : "Save bill";
  // A receipt before the invoice: an advance, with its own receipt voucher number.
  const advanceReceipt = payment && sale && isAdvance;
  const advanceTaxed = advanceReceipt && advGst && registrations.length > 0;
  const autoNumber = (sale && !payment) || advanceReceipt;
  const lines = payment ? items.slice(0, 1).map((i) => ({ ...i, qty: "1", discount: "" })) : items;
  const totals = invoiceTotals(lines, charged ? gst : "none");
  const money = (v: Decimal) => formatMoney(v, fxCode ?? currency, { decimals: true });
  const baseMoney = (v: Decimal) => formatMoney(v, currency, { decimals: true });
  const inBase = (v: Decimal) => (rateValue ? dec(v.times(rateValue).toFixed(2)) : null);
  // TDS on a supplier bill is worked out on the value before GST; TCS on a sale includes it.
  const tdsKind = sale ? "TCS" : "TDS";
  const sideSections = tdsSections.filter((s) => s.kind === tdsKind);
  const section = !payment && party && !fxCode ? sideSections.find((s) => s.id === tdsSection) : undefined;
  const pan = partyPan(selected?.pan, partyGstin || selected?.gstin);
  const standardRate = section ? rateFor(section, pan) : "0";
  const prior = section ? tdsData.yearSoFar[`${party}:${section.id}`] : undefined;
  const tdsBase = sale ? totals.total : totals.taxable;
  const work = section
    ? workOut(section, { base: tdsBase, rate: RATE_RE.test(tdsRate) ? tdsRate : standardRate, standardRate, hasPan: Boolean(pan), priorBase: prior?.base ?? "0", priorTaxable: prior?.taxable ?? "0" })
    : null;
  const customerTdsAmount = payment && sale && /^\d{1,12}(\.\d{1,2})?$/.test(customerTds) ? dec(customerTds) : dec(0);
  const tdsAmount = work?.amount ?? customerTdsAmount;
  // Reverse charge: the supplier is owed only the value; we pay the GST to the government ourselves.
  const reverse = rcm && !sale && !payment && taxed;
  // Paise added or taken off at the foot of a supplier's bill.
  const canRound = Boolean(party) && !sale && !payment && !fxCode;
  const rounding = canRound && ROUND_RE.test(roundOff) ? dec(roundOff) : dec(0);
  const owed = payment ? totals.total.plus(customerTdsAmount) : sale ? totals.total.plus(tdsAmount) : (reverse ? totals.taxable : totals.total).minus(tdsAmount).plus(rounding);
  // A customer's credit limit, against what they owe now plus this invoice.
  const limit = sale && !payment && selected?.creditLimit ? dec(selected.creditLimit) : null;
  const owedBase = fxCode ? inBase(owed) : owed;
  // The GST inside an advance for services, at the rate entered.
  const advRateValue = advanceTaxed && RATE_RE.test(advRate) && dec(advRate).gt(0) ? dec(advRate) : null;
  const advTaxable = advRateValue ? dec(totals.total.times(100).div(dec(100).plus(advRateValue)).toFixed(2)) : null;
  // An invoice can use up an advance the customer paid earlier.
  const partyAdvances = sale && !payment && !fxCode && !alter ? advances.filter((a) => a.accountId === party && a.date <= date) : [];
  const chosenAdvance = partyAdvances.find((a) => a.id === useAdvance);
  const advanceUsed = chosenAdvance
    ? Decimal_min(/^\d{1,12}(\.\d{1,2})?$/.test(useAmount) && dec(useAmount).gt(0) ? dec(useAmount) : dec(chosenAdvance.left), dec(chosenAdvance.left), owed)
    : dec(0);
  const owedAfter = limit && owedBase ? dec(selected?.balance ?? "0").plus(owedBase) : null;
  const overLimit = Boolean(limit && owedAfter && owedAfter.gt(limit));
  const tdsNote = (() => {
    if (!section || !work) return null;
    const limit = section.onExcess ? section.thresholdYear : section.thresholdYear ?? section.thresholdSingle;
    const soFar = dec(prior?.base ?? "0");
    if (work.note === "BELOW_THRESHOLD") return `Nothing to ${sale ? "collect" : "deduct"} yet: ${money(soFar.plus(tdsBase))} this tax year, below the ${limit ? money(dec(limit)) : ""} limit${section.thresholdSingle && section.thresholdYear ? ` (or ${money(dec(section.thresholdSingle))} on one bill)` : ""}.`;
    if (work.taxable.gt(tdsBase)) return `Includes ${money(work.taxable.minus(tdsBase))} of earlier bills: the year's total has now crossed ${money(dec(section.thresholdYear!))}.`;
    if (section.onExcess && work.taxable.lt(tdsBase)) return `Only the ${money(work.taxable)} above the ${money(dec(section.thresholdYear!))} yearly limit is taxed.`;
    return null;
  })();
  // Ticking bills fills the amount in, less any TDS, unless one was typed.
  const pick = (next: Picked, tdsText = customerTds) => {
    setPicked(next);
    if (amountTyped) return;
    const sum = pickedTotal(next).minus(sale && /^\d{1,12}(\.\d{1,2})?$/.test(tdsText) ? tdsText : 0);
    setItem(items[0].key, { price: sum.gt(0) ? sum.toFixed(2) : "" });
  };
  // One bill has one claim for its GST: a line on a ledger that is claimed differently belongs on a bill of its own.
  const otherClaims = (() => {
    const odd = sale || payment || !splitLedgers ? undefined : items.map((i) => accounts.find((a) => a.id === i.account)).find((a) => a && (isItcUse(a.itcUse) ? a.itcUse : "ELIGIBLE") !== itcUse);
    return odd ? `${odd.name} is set to "${ITC_LABEL[isItcUse(odd.itcUse) ? odd.itcUse : "ELIGIBLE"]}". All of this bill's GST is claimed one way: enter that item as a separate bill if it differs.` : null;
  })();
  const setItem = (key: number, patch: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  // A customer on a price level gets its prices, with quantity breaks; anyone else the item's own price.
  const quote = (s: StockOption, qty: string, lvl = level, isSale = sale): Partial<Item> => {
    if (!isSale) return s.purchaseRate ? { price: plain(s.purchaseRate), priced: false } : { priced: false };
    const q = quotePrice(priceLevels, prices, lvl, s, date, qty);
    return q ? { price: plain(q.price), discount: q.discount, priced: Boolean(q.level) } : { priced: false };
  };
  // Picking a stock item fills in what it knows; everything stays editable except the unit.
  const pickStock = (item: Item, id: string) => {
    const s = stockItems.find((x) => x.id === id);
    if (!s) return setItem(item.key, { stockItem: "", priced: false });
    setItem(item.key, { stockItem: s.id, name: s.name, hsn: s.hsn ?? "", unit: s.unit, gstRate: String(Number(s.gstRate)), ...quote(s, item.qty) });
  };
  // Switching between an item's two units changes the rate to match: a box of 12 costs 12 pieces.
  const factorOf = (s: StockOption, unit: string) => (s.altUnit && s.altFactor && unit === s.altUnit ? dec(s.altFactor) : dec(1));
  const pickUnit = (item: Item, unit: string) => {
    const s = stockItems.find((x) => x.id === item.stockItem);
    if (!s) return setItem(item.key, { unit });
    const price = /^\d+(\.\d+)?$/.test(item.price) ? dec(item.price).div(factorOf(s, item.unit)).times(factorOf(s, unit)).toFixed(2) : item.price;
    setItem(item.key, { unit, price, priced: false });
  };
  const reprice = (lvl: string, isSale = sale) => {
    setLevel(lvl);
    setItems((list) =>
      list.map((i) => {
        const s = !i.sourceLine && stockItems.find((x) => x.id === i.stockItem);
        return s ? { ...i, ...quote(s, i.qty, lvl, isSale) } : i;
      }),
    );
  };
  const changeQty = (item: Item, qty: string) => {
    const s = item.priced && stockItems.find((x) => x.id === item.stockItem);
    setItem(item.key, { qty, ...(s ? quote(s, qty) : {}) });
  };
  const levelName = priceLevels.find((l) => l.id === level)?.name;
  const knownBatch = (item: Item) => isKnownBatch(batches, item.stockItem, item.batch);
  // Items kept in batches take a batch, unless the line bills a delivery or receipt note that already moved the stock.
  const batchOf = (item: Item) => {
    const s = stockItems.find((x) => x.id === item.stockItem);
    return s?.batchWise && !(item.sourceLine && source?.stockMoved) ? s : undefined;
  };
  // Serial-numbered items list their units. A line billing a delivery or receipt note picks from the note's numbers.
  const serialOf = (item: Item) => stockItems.find((x) => x.id === item.stockItem && x.serialNumbers);
  const fromNote = (item: Item) => Boolean(item.sourceLine && source?.stockMoved);
  const noteUnits = (item: Item): SerialOption[] => splitSerials(prefill?.lines.find((l) => l.sourceLine === item.sourceLine)?.serials ?? "").map((serial) => ({ itemId: item.stockItem, godownId: item.godown, serial }));
  const stockHint = (item: Item) => {
    if (item.sourceLine && source) return source.stockMoved ? `Stock already ${sale ? "sent" : "received"} with ${source.number}.` : `From ${source.number}.`;
    const s = stockItems.find((x) => x.id === item.stockItem);
    if (!s) return undefined;
    const here = Number(s.onHand[item.godown] ?? 0);
    const where = godowns.length > 1 ? ` in ${godowns.find((g) => g.id === item.godown)?.name ?? "this godown"}` : "";
    const per = s.altUnit && s.altFactor && item.unit === s.altUnit ? ` · 1 ${s.altUnit} = ${QTY.format(Number(s.altFactor))} ${s.unit}` : "";
    return `${QTY.format(here)} ${s.unit}${where} today${per}`;
  };

  return (
    <ActionForm customMessage action={alter ? alterBillAction.bind(null, workspaceId, alter.id) : recordBill.bind(null, workspaceId)} className={scan ? "grid gap-6" : "grid items-start gap-6 lg:grid-cols-3"}>
      {alter && <input type="hidden" name="version" value={alter.version} />}
      {scan && <input type="hidden" name="scan" value={scan.id} />}
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="currency" value={fxCode ?? ""} />
      <input type="hidden" name="exchangeRate" value={fxCode ? fxRate : ""} />
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="rate" value="0" />

      <Card className="min-w-0 lg:col-span-2">
        <CardHeader className="gap-3">
          {!source && !alter && !scan && <SegmentedControl ariaLabel="What to record" value={mode} onChange={setMode} options={MODES} size="sm" />}
          <CardDescription>
            {source
              ? `Made from ${TRADE[source.kind].label.toLowerCase()} ${source.number}. Change quantities or remove lines that aren't being ${sale ? "invoiced" : "billed"} now.`
              : scan
                ? scan.printedTotal || scan.lines.length
                  ? "Filled in from the bill. Check each value against it before you save."
                  : "Type in what the bill says. The file is attached to it when you save."
              : payment
                ? "Record money received from a customer or paid to a supplier, and match it to the invoices it settles."
                : "Pick a customer to issue a sales invoice, or a supplier to enter a bill you received."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={scan ? "Supplier" : "Customer or supplier"} htmlFor="b-party" required hint={party ? (sale ? "Customer: this is a sale." : "Supplier: this is a purchase.") : undefined}>
              {source && <input type="hidden" name="party" value={party} />}
              <NativeSelect id="b-party" name={source ? undefined : "party"} required value={party} disabled={Boolean(source)} onChange={(e) => choose(e.target.value)}>
                <option value="">Choose a ledger…</option>
                {customers.length > 0 && (
                  <optgroup label="Customers">
                    <Options accounts={customers} />
                  </optgroup>
                )}
                {suppliers.length > 0 && (
                  <optgroup label="Suppliers">
                    <Options accounts={suppliers} />
                  </optgroup>
                )}
              </NativeSelect>
            </FormField>
            {!matching && (
              <FormField
                label={advanceReceipt ? "Receipt voucher number" : sale ? "Invoice number" : "Invoice or bill number"}
                htmlFor="b-ref"
                required={!autoNumber}
                hint={advanceReceipt ? "Leave blank to use the next ADV number." : autoNumber ? "Leave blank to use the next number." : undefined}
              >
                <Input id="b-ref" name="reference" required={!autoNumber} maxLength={100} placeholder={advanceReceipt ? "Next: ADV/…" : autoNumber ? `Next: ${nextNumber}` : "The supplier's bill number"} value={reference} onChange={(e) => setReference(e.target.value)} />
              </FormField>
            )}
            <FormField label={payment ? "Payment date" : "Invoice date"} htmlFor="b-date" required>
              <Input id="b-date" type="date" name="date" value={date} onChange={(e) => { const shift = due === dueFor(date, selected?.creditDays); setDate(e.target.value); if (shift) setDue(dueFor(e.target.value, selected?.creditDays)); }} required />
            </FormField>
            {!payment && (
              <FormField label="Due date" htmlFor="b-due" required>
                <Input id="b-due" type="date" name="due" value={due} onChange={(e) => setDue(e.target.value)} required />
              </FormField>
            )}
            {sale && !payment && !source && priceLevels.length > 0 && (
              <FormField label="Price list" htmlFor="b-level" className="sm:col-span-2" hint={level ? `Stock items take ${levelName ?? "this level"}'s prices, with its quantity breaks.` : "Stock items take their own selling price."}>
                <NativeSelect id="b-level" value={level} onChange={(e) => reprice(e.target.value)}>
                  <option value="">Standard selling prices</option>
                  {priceLevels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            )}
            <FormField label={accountLabel} htmlFor="b-account" required className={advanceReceipt ? undefined : "sm:col-span-2"}>
              <NativeSelect key={party + mode} id="b-account" name="account" required disabled={!party} value={docAccount} onChange={(e) => { setDocAccount(e.target.value); const u = accounts.find((a) => a.id === e.target.value)?.itcUse; setItcUse(isItcUse(u) ? u : "ELIGIBLE"); }}>
                <option value="">{party ? "Choose an account…" : "Choose a customer or supplier first"}</option>
                <Options accounts={accounts.filter((a) => a.id !== party && (payment ? isMoneyAccount(a) : isBillLedger(a, sale)))} split={!payment && !sale} />
              </NativeSelect>
            </FormField>
            {!payment && party && (
              <label className="flex items-start gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={splitLedgers} onChange={(e) => setSplitLedgers(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
                <span>
                  Different {sale ? "sales" : "expense"} ledgers for the items
                  <span className="block text-xs text-muted-foreground">Choose a ledger on each item. Items without one go to the ledger above.</span>
                </span>
              </label>
            )}
          </div>

          {!payment && party && (
            <>
              <Separator />
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label={sale ? "Customer GSTIN" : "Supplier GSTIN"} htmlFor="b-gstin" error={gstinProblem} hint="Leave blank if they aren't registered for GST.">
                  <Input
                    id="b-gstin"
                    name="partyGstin"
                    maxLength={15}
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono uppercase"
                    value={partyGstin}
                    onChange={(e) => {
                      const v = e.target.value.toUpperCase().trim();
                      setPartyGstin(v);
                      if (sale && validGstin(v)) setPlace(v.slice(0, 2));
                    }}
                  />
                </FormField>
                <FormField label="Place of supply" htmlFor="b-place" hint={sale ? "The customer's state, for goods where they're delivered." : undefined}>
                  <NativeSelect id="b-place" name="place" value={place} onChange={(e) => setPlace(e.target.value)}>
                    <option value="">Not specified</option>
                    {STATE_OPTIONS.map(([code, name]) => (
                      <option key={code} value={code}>
                        {code} · {name}
                      </option>
                    ))}
                    {sale && <option value={EXPORT_PLACE}>{EXPORT_PLACE} · Outside India (export)</option>}
                  </NativeSelect>
                </FormField>
                <FormField label={sale ? "Billing address" : "Supplier address"} htmlFor="b-address" className="sm:col-span-2">
                  <Textarea key={party} id="b-address" name="partyAddress" rows={2} maxLength={400} defaultValue={alter && party === alter.party ? alter.partyAddress : scan?.partyAddress || (selected?.address ?? "")} placeholder="Street, city, PIN code" />
                </FormField>
                {sale && selected && (
                  <ShipToFields
                    key={`ship-${party}`} idPrefix="b" partyId={party} customer={selected.name} customerGstin={partyGstin} customerState={partyState}
                    initial={prefill && prefill.party === party ? prefill.shipTo : alter && alter.party === party ? alter.shipTo : null}
                    saved={shipAddresses} exportSale={place === EXPORT_PLACE} onPlace={(state) => { if (state) setPlace(state); }}
                  />
                )}
                {currencies.length > 0 && (
                  <FormField label="Currency" htmlFor="b-currency" hint={fxCode ? `Prices are in ${fxCode}. The books keep ${currency} at the rate.` : undefined}>
                    <NativeSelect id="b-currency" value={docCurrency} onChange={(e) => setDocCurrency(e.target.value)}>
                      <option value={currency}>{currency}</option>
                      {currencies.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                )}
                {fxCode && (
                  <FormField label={`Exchange rate: 1 ${fxCode} in ${currency}`} htmlFor="b-fx" required hint="The rate for the invoice date, such as the one customs notifies for exports and imports.">
                    <Input id="b-fx" type="number" step=".000001" min=".000001" inputMode="decimal" className="tabular" required value={fxRate} onChange={(e) => setFxRate(e.target.value)} />
                  </FormField>
                )}
                {sale && place === EXPORT_PLACE && (
                  <>
                    <p className="text-xs text-muted-foreground sm:col-span-2">Exports: charge IGST if you pay tax on them, or tick "Under a LUT or bond" below. The shipping bill can be added later on the GST portal.</p>
                    <FormField label="Shipping bill number" htmlFor="b-sb">
                      <Input id="b-sb" name="shippingBill" maxLength={20} defaultValue={alter?.shippingBill} />
                    </FormField>
                    <div className="grid grid-cols-2 gap-4">
                      <FormField label="Shipping bill date" htmlFor="b-sbd">
                        <Input id="b-sbd" name="shippingBillDate" type="date" defaultValue={alter?.shippingBillDate} />
                      </FormField>
                      <FormField label="Port code" htmlFor="b-port" hint="6 characters, e.g. INMAA1.">
                        <Input id="b-port" name="port" maxLength={6} pattern="[A-Za-z0-9]{6}" className="font-mono uppercase" defaultValue={alter?.port} />
                      </FormField>
                    </div>
                    <FormField label="Country it goes to" htmlFor="b-cnt" hint="2-letter code, e.g. US or AE. The e-invoice needs it.">
                      <Input id="b-cnt" name="exportCountry" maxLength={2} pattern="[A-Za-z]{2}" className="w-24 font-mono uppercase" defaultValue={alter?.exportCountry} />
                    </FormField>
                  </>
                )}
              </div>
            </>
          )}

          <Separator />

          {payment ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {settling && (
                <>
                  <p className="text-sm text-muted-foreground sm:col-span-2">
                    {settling.refNo} is a {settling.currency} {settling.total} {sale ? "invoice" : "bill"}, booked at {settling.rate}; {settling.currency} {settling.open} is still open. Enter the {settling.currency} {sale ? "received" : "paid"} and the rate the bank used: the difference is booked as exchange gain or loss.
                  </p>
                  <FormField label={`Exchange rate: 1 ${settling.currency} in ${currency}`} htmlFor="b-fx" required>
                    <Input id="b-fx" type="number" step=".000001" min=".000001" inputMode="decimal" className="tabular" required value={fxRate} onChange={(e) => setFxRate(e.target.value)} />
                  </FormField>
                </>
              )}
              <FormField label={fxCode ? `Amount (${fxCode})` : "Amount"} htmlFor="b-amount" required>
                <Input id="b-amount" name="price" type="number" step=".01" min=".01" inputMode="decimal" placeholder="0.00" className="tabular" required value={items[0].price} onChange={(e) => { setAmountTyped(e.target.value !== ""); setItem(items[0].key, { price: e.target.value }); }} />
              </FormField>
              <FormField label="Note" htmlFor="b-note" required>
                <Input id="b-note" name="item" maxLength={120} defaultValue="Payment" required />
              </FormField>
              <input type="hidden" name="qty" value="1" />
              {matching && party && (
                <FormField label={sale ? "Invoices it settles" : "Bills it settles"} htmlFor="b-bills" className="sm:col-span-2" hint="Tick one or more. Anything not matched stays on account, to match later by altering this voucher.">
                  <input type="hidden" name="matched" value="1" />
                  {settling && (
                    <>
                      <input type="hidden" name="billRef" value={settling.refNo} />
                      <input type="hidden" name="billAmount" value={items[0].price} />
                    </>
                  )}
                  <BillPicker
                    idPrefix="b-bill"
                    bills={openBills}
                    picked={picked}
                    onChange={pick}
                    available={totals.total.gt(0) && amountTyped ? totals.total.plus(customerTdsAmount) : null}
                    currency={currency}
                    foreign={foreignBills.filter((b) => b.accountId === party)}
                    foreignRef={settling ? settling.refNo : null}
                    onForeign={(ref) => { setForeignRef(ref); setPicked({}); if (!amountTyped) setItem(items[0].key, { price: ref ? (foreignBills.find((b) => b.accountId === party && b.refNo === ref)?.open ?? "") : "" }); }}
                  />
                </FormField>
              )}
              {sale && !settling && (
                <label className="flex items-start gap-2 text-sm sm:col-span-2">
                  <input type="checkbox" name="advance" value="1" checked={isAdvance} onChange={(e) => setIsAdvance(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
                  <span>
                    Advance: no invoice yet
                    <span className="block text-xs text-muted-foreground">It gets a receipt voucher number. Use it up later on this customer&apos;s invoices.</span>
                  </span>
                </label>
              )}
              {advanceReceipt && registrations.length > 0 && (
                <label className="flex items-start gap-2 text-sm sm:col-span-2">
                  <input type="checkbox" name="advanceGst" value="1" checked={advGst} onChange={(e) => setAdvGst(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
                  <span>
                    GST on this advance (services)
                    <span className="block text-xs text-muted-foreground">Advances for goods carry no GST. For services, the GST inside the amount is paid now (GSTR-1 table 11A) and comes back when an invoice uses the advance.</span>
                  </span>
                </label>
              )}
              {advanceTaxed && (
                <>
                  <FormField label="Your GSTIN" htmlFor="b-adv-reg" required>
                    <NativeSelect id="b-adv-reg" name="registration" required value={registration} onChange={(e) => setRegistration(e.target.value)}>
                      <option value="">Choose…</option>
                      {registrations.filter((r) => !r.scheme?.startsWith("CMP_")).map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.gstin} · {r.legalName}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="Place of supply" htmlFor="b-adv-place" required>
                    <NativeSelect id="b-adv-place" name="place" required value={place === EXPORT_PLACE ? "" : place} onChange={(e) => setPlace(e.target.value)}>
                      <option value="">Choose a state…</option>
                      {STATE_OPTIONS.map(([code, name]) => (
                        <option key={code} value={code}>
                          {code} · {name}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  <FormField label="GST rate of the services (%)" htmlFor="b-adv-rate" required hint={advTaxable ? `Value ${money(advTaxable)} + GST ${money(totals.total.minus(advTaxable))}${place && ourState ? (place === ourState ? ", CGST + SGST" : ", IGST") : ""}` : undefined}>
                    <Input id="b-adv-rate" name="advanceRate" type="number" step=".01" min=".01" max="99.99" list="gst-rates" inputMode="decimal" className="tabular" required value={advRate} onChange={(e) => setAdvRate(e.target.value)} />
                  </FormField>
                  <FormField label="GST payable ledger" htmlFor="b-adv-tax" required>
                    <NativeSelect id="b-adv-tax" name="taxAccount" required defaultValue={defaultTaxLedger(accounts, true)}>
                      <Options accounts={accounts.filter((a) => a.type === "LIABILITY" && a.id !== party)} />
                    </NativeSelect>
                  </FormField>
                </>
              )}
              {sale && !fxCode && !advanceReceipt && (
                <>
                  <FormField label="TDS deducted by the customer" htmlFor="b-ctds" hint="If they paid less because they deducted TDS. It settles that part of the invoice too.">
                    <Input id="b-ctds" name="customerTds" type="number" step=".01" min=".01" inputMode="decimal" placeholder="0.00" className="tabular" value={customerTds} onChange={(e) => { setCustomerTds(e.target.value); pick(picked, e.target.value); }} />
                  </FormField>
                  {customerTdsAmount.gt(0) && (
                    <FormField label="Deducted under" htmlFor="b-ctds-section" hint="As shown on their TDS certificate or in Form 26AS.">
                      <NativeSelect id="b-ctds-section" name="customerTdsSection" defaultValue={alter?.customerTdsSection ?? ""}>
                        <option value="">Not sure</option>
                        {tdsSections.filter((s) => s.kind === "TDS").map((s) => (
                          <option key={s.id} value={s.id}>
                            {sectionName(s)}
                          </option>
                        ))}
                      </NativeSelect>
                    </FormField>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <CardTitle>Items</CardTitle>
              <datalist id="gst-rates">
                {GST_RATES.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
              {items.map((item, i) => {
                const amounts = lineAmounts(item, charged ? gst : "none");
                return (
                  <div key={item.key} className="grid grid-cols-2 items-end gap-3 rounded-xl border border-border/70 bg-muted/30 p-3 sm:grid-cols-12">
                    <input type="hidden" name="stockItem" value={item.stockItem} />
                    <input type="hidden" name="godown" value={item.stockItem ? item.godown : ""} />
                    <input type="hidden" name="sourceLine" value={item.sourceLine} />
                    {scan && <input type="hidden" name="scanText" value={item.text ?? ""} />}
                    <input type="hidden" name="batch" value={batchOf(item) ? item.batch ?? "" : ""} />
                    <input type="hidden" name="expiry" value={batchOf(item) && !sale && !knownBatch(item) ? item.expiry ?? "" : ""} />
                    <input type="hidden" name="serials" value={serialOf(item) ? item.serials ?? "" : ""} />
                    {(stockItems.length > 0 || item.sourceLine) && (
                      <>
                        <FormField label="Stock item" htmlFor={`b-stock-${item.key}`} className={godowns.length > 1 && item.stockItem && !(item.sourceLine && source?.stockMoved) ? "col-span-2 sm:col-span-7" : "col-span-2 sm:col-span-12"} hint={stockHint(item) ?? "Leave blank for services and anything not kept in stock."}>
                          <NativeSelect id={`b-stock-${item.key}`} value={item.stockItem} disabled={Boolean(item.sourceLine)} onChange={(e) => pickStock(item, e.target.value)}>
                            <option value="">Not a stock item</option>
                            {stockItems.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </NativeSelect>
                        </FormField>
                        {godowns.length > 1 && item.stockItem && !(item.sourceLine && source?.stockMoved) && (
                          <FormField label={sale ? "From godown" : "Into godown"} htmlFor={`b-godown-${item.key}`} className="col-span-2 sm:col-span-5">
                            <NativeSelect id={`b-godown-${item.key}`} value={item.godown} onChange={(e) => setItem(item.key, { godown: e.target.value })}>
                              {godowns.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name}
                                </option>
                              ))}
                            </NativeSelect>
                          </FormField>
                        )}
                      </>
                    )}
                    {batchOf(item) && (
                      <BatchFields
                        id={`b-batch-${item.key}`} itemId={item.stockItem} unit={batchOf(item)!.unit} expiryDates={batchOf(item)!.expiryDates} godownId={item.godown}
                        inward={!sale} selling={sale} date={date} batches={batches} batch={item.batch ?? ""} expiry={item.expiry ?? ""} onChange={(patch) => setItem(item.key, patch)}
                      />
                    )}
                    {serialOf(item) && (!fromNote(item) || noteUnits(item).length > 0) && (
                      <SerialFields
                        id={`b-serials-${item.key}`} itemId={item.stockItem} godownId={item.godown} unit={serialOf(item)!.unit} qty={item.qty}
                        inward={!sale && !fromNote(item)} serials={fromNote(item) ? noteUnits(item) : serials} value={item.serials ?? ""} onChange={(serials) => setItem(item.key, { serials })}
                      />
                    )}
                    <input type="hidden" name="itemAccount" value={splitLedgers ? (item.account ?? "") : ""} />
                    {splitLedgers && party && (
                      <FormField label={sale ? "Sales ledger" : "Expense or asset ledger"} htmlFor={`b-ledger-${item.key}`} className="col-span-2 sm:col-span-12">
                        <NativeSelect id={`b-ledger-${item.key}`} value={item.account ?? ""} onChange={(e) => setItem(item.key, { account: e.target.value })}>
                          <option value="">{docAccount ? `${accounts.find((a) => a.id === docAccount)?.name} (the ledger above)` : "The ledger above"}</option>
                          <Options accounts={accounts.filter((a) => a.id !== party && a.id !== docAccount && isBillLedger(a, sale))} split={!sale} />
                        </NativeSelect>
                      </FormField>
                    )}
                    <FormField label="Description" htmlFor={`b-name-${item.key}`} className="col-span-2 sm:col-span-6">
                      <Input id={`b-name-${item.key}`} name="item" maxLength={120} placeholder="What was sold or bought" required value={item.name} onChange={(e) => setItem(item.key, { name: e.target.value })} />
                    </FormField>
                    <FormField label="HSN / SAC" htmlFor={`b-hsn-${item.key}`} className="sm:col-span-3">
                      <Input id={`b-hsn-${item.key}`} name="hsn" inputMode="numeric" pattern="\d{4}|\d{6}|\d{8}" title="4, 6 or 8 digits" maxLength={8} placeholder="e.g. 998314" className="font-mono" value={item.hsn} onChange={(e) => setItem(item.key, { hsn: e.target.value })} />
                    </FormField>
                    <FormField label="Unit" htmlFor={`b-unit-${item.key}`} className="sm:col-span-3">
                      {(() => {
                        // A stock item keeps its own unit, or its second one if it has one (and the line isn't from an order).
                        const s = item.stockItem ? stockItems.find((x) => x.id === item.stockItem) : undefined;
                        const choices = item.stockItem ? (s?.altUnit && !item.sourceLine ? [s.unit, s.altUnit] : [item.unit]) : UQC_CODES;
                        return (
                          <>
                            <NativeSelect id={`b-unit-${item.key}`} name={item.stockItem ? undefined : "unit"} value={item.unit} disabled={choices.length === 1} onChange={(e) => pickUnit(item, e.target.value)}>
                              {choices.map((u) => (
                                <option key={u} value={u}>
                                  {u} · {UQC[u as keyof typeof UQC] ?? u}
                                </option>
                              ))}
                            </NativeSelect>
                            {item.stockItem && <input type="hidden" name="unit" value={item.unit} />}
                          </>
                        );
                      })()}
                    </FormField>
                    <FormField label="Quantity" htmlFor={`b-qty-${item.key}`} className="sm:col-span-2">
                      <Input id={`b-qty-${item.key}`} name="qty" type="number" step=".001" min=".001" inputMode="decimal" className="tabular" required value={item.qty} onChange={(e) => changeQty(item, e.target.value)} />
                    </FormField>
                    <FormField label={item.priced && levelName ? `Rate (${levelName})` : "Rate"} htmlFor={`b-price-${item.key}`} className="sm:col-span-3">
                      <Input id={`b-price-${item.key}`} name="price" type="number" step=".01" min=".01" inputMode="decimal" placeholder="0.00" className="tabular" required value={item.price} onChange={(e) => setItem(item.key, { price: e.target.value, priced: false })} />
                    </FormField>
                    <FormField label="Disc. %" htmlFor={`b-disc-${item.key}`} className="sm:col-span-2">
                      <Input id={`b-disc-${item.key}`} name="discount" type="number" step=".01" min="0" max="100" inputMode="decimal" placeholder="0" className="tabular" value={item.discount} onChange={(e) => setItem(item.key, { discount: e.target.value, priced: false })} />
                    </FormField>
                    {showRates ? (
                      <FormField label={taxed ? "GST %" : "Item GST %"} htmlFor={`b-gst-${item.key}`} className="sm:col-span-2">
                        <Input id={`b-gst-${item.key}`} name="lineRate" type="number" step=".01" min="0" max="99.99" list="gst-rates" inputMode="decimal" className="tabular" required value={item.gstRate} onChange={(e) => setItem(item.key, { gstRate: e.target.value })} />
                      </FormField>
                    ) : (
                      <input type="hidden" name="lineRate" value={item.gstRate || "0"} />
                    )}
                    <div className={showRates ? "flex items-center justify-end gap-1 sm:col-span-3" : "col-span-2 flex items-center justify-end gap-1 sm:col-span-5"}>
                      <p className="min-w-20 text-right text-sm font-medium tabular" aria-label={`Line ${i + 1} total`}>
                        {money(amounts.total)}
                      </p>
                      <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} disabled={items.length === 1} onClick={() => setItems((list) => list.filter((x) => x.key !== item.key))}>
                        <Trash2 />
                      </Button>
                    </div>
                  </div>
                );
              })}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={items.length >= 100}
                onClick={() => setItems((list) => [...list, { ...blankItem(nextKey.current++, list.at(-1)?.gstRate ?? "18"), godown: list.at(-1)?.godown ?? godowns[0]?.id ?? "", account: list.at(-1)?.account ?? "" }])}
              >
                <Plus /> Add another item
              </Button>
            </div>
          )}

          {!payment && (
            <>
              <Separator />
              <div className="grid gap-4 sm:grid-cols-3">
                {registrations.length > 0 && (
                  <FormField label="Your GSTIN" htmlFor="b-reg" hint={registration ? "Picks CGST + SGST or IGST from the states." : undefined}>
                    <NativeSelect id="b-reg" name="registration" value={registration} onChange={(e) => setRegistration(e.target.value)}>
                      <option value="">Not a GST document</option>
                      {registrations.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.gstin} · {r.legalName}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                )}
                {composition && sale ? (
                  <div className="text-sm sm:col-span-2">
                    <input type="hidden" name="gst" value="none" />
                    <p className="font-medium">Bill of supply</p>
                    <p className="text-xs text-muted-foreground">This GSTIN is under the composition scheme: no GST is charged, and the bill says so. Give exempt goods a GST rate of 0 so they stay out of the CMP-08 turnover.</p>
                  </div>
                ) : (
                  <FormField
                    label="GST"
                    htmlFor="b-gst"
                    hint={underLut ? "Under a LUT: the rate is reported, no IGST is charged." : supplyType === "SEZ" ? "Supplies to an SEZ are always IGST." : composition ? "No input credit under composition: the GST goes into the cost." : gst === "local" ? "Same state: tax is split in half." : gst === "interstate" ? "Different state." : undefined}
                  >
                    <NativeSelect id="b-gst" name="gst" value={gst} onChange={(e) => setGst(e.target.value as GstMode)}>
                      <option value="none">No GST on this document</option>
                      <option value="local">CGST + SGST (same state)</option>
                      <option value="interstate">IGST (another state)</option>
                    </NativeSelect>
                  </FormField>
                )}
                {canSupply && (
                  <FormField label="Kind of supply" htmlFor="b-supply" hint={supplyType === "DEXP" ? "Taxed as usual; reported as a deemed export (6C)." : supplyType === "SEZ" ? "Reported in GSTR-1 table 6B." : undefined}>
                    <NativeSelect id="b-supply" name="supplyType" value={supply} onChange={(e) => setSupply(e.target.value as "" | "SEZ" | "DEXP")}>
                      <option value="">Regular</option>
                      <option value="SEZ">To an SEZ unit or developer</option>
                      <option value="DEXP">Deemed export</option>
                    </NativeSelect>
                  </FormField>
                )}
                {canLut && (
                  <label className="flex items-start gap-2 text-sm sm:col-span-2">
                    <input type="checkbox" name="lut" value="1" checked={lut} onChange={(e) => setLut(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
                    <span>
                      Under a LUT or bond: no IGST charged
                      <span className="block text-xs text-muted-foreground">The invoice says it is a supply under a letter of undertaking. Choose the rate that would apply: GSTR-1 reports it.</span>
                    </span>
                  </label>
                )}
                {taxed && party && !sale && (
                  <label className="flex items-start gap-2 text-sm sm:col-span-2">
                    <input type="checkbox" name="reverseCharge" value="1" checked={rcm} onChange={(e) => setRcm(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
                    <span>
                      Reverse charge: I pay this GST, not the supplier
                      <span className="block text-xs text-muted-foreground">
                        For goods transport, legal fees, rent from an unregistered person and other notified supplies. The supplier is owed the value only; the GST is paid in cash with GSTR-3B and claimed back as credit.
                      </span>
                    </span>
                  </label>
                )}
                {charged && party && !sale && !composition && (
                  <FormField label="Input tax credit" htmlFor="b-itc" hint={ITC_HINT[itcUse]} error={otherClaims} className="sm:col-span-2">
                    <NativeSelect id="b-itc" name="itcUse" value={itcUse} onChange={(e) => setItcUse(e.target.value as ItcUse)}>
                      {ITC_USES.map((u) => (
                        <option key={u} value={u}>
                          {ITC_LABEL[u]}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                )}
                {charged && !(composition && !sale) && !(!sale && ITC_INTO_COST.has(itcUse)) && (
                  <FormField label={sale ? "GST payable ledger" : "GST credit ledger"} htmlFor="b-tax" required>
                    <NativeSelect key={String(sale)} id="b-tax" name="taxAccount" required defaultValue={alter?.taxAccount || defaultTaxLedger(accounts, sale)}>
                      <Options accounts={accounts.filter((a) => a.type === (sale ? "LIABILITY" : "ASSET") && a.id !== party)} />
                    </NativeSelect>
                  </FormField>
                )}
              </div>
              {party && sideSections.length > 0 && !fxCode && (
                <div className="grid gap-4 sm:grid-cols-3">
                  <FormField label={sale ? "Collect TCS" : "Deduct TDS"} htmlFor="b-tds" className="sm:col-span-2" hint={sale ? "Only for goods like scrap, minerals, liquor or cars over ₹10 lakh." : "For contractors, professionals, rent, commission and similar payments."}>
                    <NativeSelect id="b-tds" name="tdsSection" value={tdsSection} onChange={(e) => { setTdsSection(e.target.value); setTdsRate(""); }}>
                      <option value="">{sale ? "No TCS on this invoice" : "No TDS on this bill"}</option>
                      {sideSections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {sectionName(s)}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                  {section && (
                    <FormField label="Rate %" htmlFor="b-tds-rate" hint={RATE_RE.test(tdsRate) && dec(tdsRate).lt(standardRate) ? "Lower rate: keep their certificate." : `Standard rate${pan ? "" : " without a PAN"}.`}>
                      <Input id="b-tds-rate" name={tdsRate ? "tdsRate" : undefined} type="number" step=".001" min="0" max={standardRate} inputMode="decimal" className="tabular" value={tdsRate || standardRate} onChange={(e) => setTdsRate(e.target.value === standardRate ? "" : e.target.value)} />
                    </FormField>
                  )}
                  {section && (
                    <p className="text-xs text-muted-foreground sm:col-span-3">
                      {pan ? `PAN ${pan} · ${panHolder(pan) === "individual" ? "individual or HUF" : "company, firm or other"}.` : "No PAN on the ledger or in the GSTIN, so the higher rate applies. Add their PAN to the ledger."}
                      {tdsNote ? ` ${tdsNote}` : ""}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card className={scan ? undefined : "lg:sticky lg:top-20"}>
        <CardHeader>
          <CardTitle>{payment ? "Payment" : "Total"}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="space-y-2 text-sm">
            {!payment && (
              <>
                <Row label="Subtotal" value={money(totals.gross)} />
                {totals.discount.gt(0) && <Row label="Discount" value={"− " + money(totals.discount)} />}
                {(totals.discount.gt(0) || taxed) && <Row label="Taxable value" value={money(totals.taxable)} />}
              </>
            )}
            {charged &&
              (gst === "local"
                ? [
                    ["CGST", totals.cgst],
                    ["SGST", totals.sgst],
                  ]
                : [["IGST", totals.igst]]
              ).map(([label, value]) => <Row key={String(label)} label={String(label)} value={money(dec(value as Decimal))} />)}
            {canRound && (
              <div className="flex items-center justify-between gap-3">
                <dt>
                  <label htmlFor="b-round" className="text-muted-foreground">
                    Round off
                  </label>
                  {(() => {
                    const due = reverse ? totals.taxable : totals.total;
                    const near = due.toDecimalPlaces(0).minus(due);
                    return !near.isZero() && !rounding.eq(near) ? (
                      <button type="button" className="ml-2 text-xs font-medium text-primary hover:underline" onClick={() => setRoundOff(near.toFixed(2))}>
                        to {money(due.plus(near))}
                      </button>
                    ) : null;
                  })()}
                </dt>
                <dd>
                  <Input id="b-round" name="roundOff" inputMode="decimal" placeholder="0.00" title="Less than one rupee, like 0.40 or -0.35" pattern="-?(0(\.\d{1,2})?|\.\d{1,2})" className="h-8 w-24 text-right tabular" value={roundOff} onChange={(e) => setRoundOff(e.target.value.trim())} />
                </dd>
              </div>
            )}
            <div className={payment ? "flex items-baseline justify-between gap-3" : "flex items-baseline justify-between gap-3 border-t pt-3"}>
              <dt className="font-medium">{payment ? (sale ? "Received" : "Amount") : "Total"}</dt>
              <dd className="text-xl font-semibold tracking-tight tabular">{money(totals.total.plus(rounding))}</dd>
            </div>
            {scan?.printedTotal && !fxCode && (() => {
              // Against what is printed on the bill: the quickest way to see that something was misread.
              const off = (reverse ? totals.taxable : totals.total).plus(rounding).minus(scan.printedTotal);
              return (
                <div role="status" className={off.isZero() ? "text-xs text-income" : "text-xs font-medium text-expense"}>
                  {off.isZero() ? "Same as the total on the bill." : `${money(off.abs())} ${off.gt(0) ? "more" : "less"} than the bill's total of ${money(dec(scan.printedTotal))}.`}
                </div>
              );
            })()}
            {fxCode && !payment && (
              <Row label={rateValue ? `In ${currency} at ${rateValue.toString()}` : `In ${currency}`} value={rateValue ? baseMoney(inBase(totals.total)!) : "Enter the rate"} />
            )}
            {settling && rateValue && totals.total.gt(0) && (() => {
              // What the bank amount is worth today against what the bill was booked at.
              const today = inBase(totals.total)!;
              const booked = dec(totals.total.times(dec(settling.rate)).toFixed(2));
              const diff = today.minus(booked);
              const gain = sale ? diff.gt(0) : diff.lt(0);
              return (
                <>
                  <Row label={`In ${currency} at ${rateValue.toString()}`} value={baseMoney(today)} />
                  <Row label={`Bill booked at ${settling.rate}`} value={baseMoney(booked)} />
                  {!diff.isZero() && <Row label={gain ? "Exchange gain" : "Exchange loss"} value={baseMoney(diff.abs())} />}
                </>
              );
            })()}
            {reverse && (
              <>
                <Row label="Less GST you pay (reverse charge)" value={"− " + money(totals.tax)} />
                <div className="flex items-baseline justify-between gap-3 border-t pt-3">
                  <dt className="font-medium">Payable to supplier</dt>
                  <dd className="text-lg font-semibold tracking-tight tabular">{money(totals.taxable.plus(rounding))}</dd>
                </div>
              </>
            )}
            {tdsAmount.gt(0) && (
              <>
                <Row
                  label={payment ? "TDS deducted by customer" : sale ? `TCS @ ${dec(RATE_RE.test(tdsRate) ? tdsRate : standardRate).toString()}%` : `Less TDS @ ${dec(RATE_RE.test(tdsRate) ? tdsRate : standardRate).toString()}%`}
                  value={(sale || payment ? "+ " : "− ") + money(tdsAmount)}
                />
                <div className="flex items-baseline justify-between gap-3 border-t pt-3">
                  <dt className="font-medium">{payment ? "Settles" : sale ? "Customer pays" : "Payable to supplier"}</dt>
                  <dd className="text-lg font-semibold tracking-tight tabular">{money(owed)}</dd>
                </div>
              </>
            )}
            {matching && party && !settling && owed.gt(0) && (
              <>
                {pickedTotal(picked).gt(0) && <Row label={`Against ${Object.keys(picked).length === 1 ? Object.keys(picked)[0] : `${Object.keys(picked).length} bills`}`} value={money(pickedTotal(picked))} />}
                {owed.gt(pickedTotal(picked)) && <Row label="On account" value={money(owed.minus(pickedTotal(picked)))} />}
              </>
            )}
          </dl>
          {partyAdvances.length > 0 && (
            <div className="space-y-3 rounded-md border border-border/70 bg-muted/30 p-3">
              <FormField label="Use an advance" htmlFor="b-use-adv" hint="Money this customer paid before the invoice.">
                <NativeSelect id="b-use-adv" name="adjustAdvance" value={useAdvance} onChange={(e) => setUseAdvance(e.target.value)}>
                  <option value="">None</option>
                  {partyAdvances.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.refNo} · {money(dec(a.left))} left{a.gst ? ` · GST ${Number(a.rate)}%` : ""}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              {chosenAdvance && (
                <FormField label="Amount to use" htmlFor="b-use-amt" hint="Leave blank to use as much as the invoice takes.">
                  <Input id="b-use-amt" name="adjustAmount" type="number" step=".01" min=".01" max={chosenAdvance.left} inputMode="decimal" placeholder={money2s(advanceUsed)} className="tabular" value={useAmount} onChange={(e) => setUseAmount(e.target.value)} />
                </FormField>
              )}
              {advanceUsed.gt(0) && (
                <dl className="space-y-2 text-sm">
                  <Row label={`Less advance ${chosenAdvance!.refNo}`} value={"− " + money(advanceUsed)} />
                  <div className="flex items-baseline justify-between gap-3 border-t pt-2">
                    <dt className="font-medium">Balance due</dt>
                    <dd className="font-semibold tabular">{money(owed.minus(advanceUsed))}</dd>
                  </div>
                </dl>
              )}
            </div>
          )}
          {limit && owedAfter && (
            <div className={overLimit ? "space-y-2 rounded-md border border-warning/30 bg-warning-soft p-3 text-sm text-warning" : "text-xs text-muted-foreground"}>
              <p>
                {overLimit ? <span className="font-medium">Over the credit limit. </span> : null}
                {selected?.name} will owe {money(owedAfter)} against a limit of {money(limit)}.
              </p>
              {overLimit && (
                <label className="flex items-start gap-2">
                  <input type="checkbox" name="overLimit" value="1" required className="mt-0.5 size-4 accent-[var(--primary)]" />
                  <span>Go over the credit limit</span>
                </label>
              )}
            </div>
          )}
          {alter && (
            <FormField label="Reason for the change" htmlFor="b-reason" required hint="Kept in the voucher's history with what it was before.">
              <Textarea id="b-reason" name="reason" rows={2} maxLength={500} required placeholder="e.g. Quantity corrected to match the delivery" />
            </FormField>
          )}
          <ActionMessage />
          <SubmitButton className="w-full">{alter ? "Save changes" : submitLabel}</SubmitButton>
          <p className="text-xs text-muted-foreground">
            {alter
              ? `${alter.ref} keeps its number. Its old entry stays in the books, cancelled on its own date, and the new one is posted.`
              : `Saved straight to the ledger, or sent for approval if your workspace requires it.${sale && !payment ? " You can print the invoice once it's saved." : ""}`}
          </p>
        </CardContent>
      </Card>
    </ActionForm>
  );
}

const Decimal_min = (...values: Decimal[]) => values.reduce((a, b) => (b.lt(a) ? b : a));
const money2s = (d: Decimal) => d.toFixed(2);

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}

