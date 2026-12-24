/**
 * Brings Tally's vouchers in, posted, with their type, party, number, GST, item lines and bill references.
 * The browser sends them in batches in date order. A batch is written with a handful of queries; if it fails,
 * it is halved until the voucher at fault stands alone, so one bad voucher never holds back the rest.
 *
 * What each ledger is debited and credited comes from the file as it is. The item lines and GST beside it
 * are for invoices, stock and GST returns, and are worked out from the item entries.
 */
import { randomUUID } from "node:crypto";
import type { Account, Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, forbidden } from "@/lib/errors";
import { reportProblem } from "@/lib/problems/report";
import { formatDate, parseISODate } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import { duplicateHash, needsApproval, type ServiceCtx } from "@/lib/accounting/transactions";
import { nextDocumentNumber } from "@/lib/accounting/billing";
import { defaultGodown } from "@/lib/accounting/stock-lines";
import { keepsBills } from "@/lib/accounting/opening-bills";
import { EXPORT_PLACE, states, validGstin } from "@/lib/accounting/gst-india";
import { financialYearOf, GST_DOCUMENT_NUMBER_RE, HSN_RE } from "@/lib/accounting/invoice-math";
import { closedThrough, requireMasters, stateCode } from "../masters";
import { headOf, nameKey, PROFIT_LEDGER, type TallyVoucher } from "./file";
import { dueDate, tallyUnit, type Mode } from "./masters";

export const TALLY_REF = "TALLY:";
export type VoucherIssue = { id: string; number: string; type: string; date: string; message: string };
export type VoucherResult = { created: number; exists: number; errors: VoucherIssue[]; /** Things left out, with how many vouchers they concern. */ notes: Record<string, number> };

// ───────────────────────────── GST per item line ─────────────────────────────

const SLABS = ["0.1", "0.25", "1", "1.5", "3", "5", "6", "7.5", "12", "18", "28", "40"];
type TaxRow = { value: Decimal; rate: string | null; /** A ledger line such as freight, not an item. */ extra: boolean };
type Heads = { cgst: Decimal; sgst: Decimal; igst: Decimal };

/**
 * Shares an invoice's GST among its lines. Tally keeps the rates on the items and the tax on the ledgers, so this
 * looks for the rates that give that tax: the items' own, with freight and the like untaxed or at the highest item
 * rate, or one rate for everything. The shares always add up to the tax in the books.
 */
export function shareTax(rows: TaxRow[], tax: Heads): { lines: { rate: string; cgst: string; sgst: string; igst: string }[]; exact: boolean } {
  const total = tax.cgst.plus(tax.sgst).plus(tax.igst);
  if (total.isZero() || !rows.length) return { lines: rows.map(() => ({ rate: "0", cgst: "0.00", sgst: "0.00", igst: "0.00" })), exact: true };
  const near = new Decimal(1).plus(dec("0.02").times(rows.length));
  const items = rows.filter((r) => !r.extra);
  const top = items.reduce((m, r) => (r.rate && dec(r.rate).gt(m) ? dec(r.rate) : m), new Decimal(0)).toString();
  const known = items.length > 0 && items.every((r) => r.rate !== null);
  const tries: ((r: TaxRow) => string)[] = [
    ...(known ? [(r: TaxRow) => (r.extra ? "0" : r.rate!), (r: TaxRow) => (r.extra ? top : r.rate!)] : []),
    ...SLABS.map((s) => () => s),
    ...(items.length && items.length < rows.length ? SLABS.map((s) => (r: TaxRow) => (r.extra ? "0" : s)) : []),
  ];
  const gives = (f: (r: TaxRow) => string) => rows.reduce((s, r) => s.plus(r.value.times(f(r)).div(100)), new Decimal(0));
  const fit = tries.find((f) => gives(f).minus(total).abs().lte(near));
  const base = rows.reduce((s, r) => s.plus(r.value), new Decimal(0));
  const rate = fit ?? (known && gives(tries[0]).gt(0) ? tries[0] : () => (base.gt(0) ? Decimal.min(total.times(100).div(base), 99).toDecimalPlaces(2).toString() : "0"));
  const rates = rows.map((r) => dec(rate(r)).toDecimalPlaces(2).toString());
  const weights = rows.map((r, i) => r.value.times(rates[i]));
  const sum = weights.reduce((s, w) => s.plus(w), new Decimal(0));
  const share = (head: Decimal) => {
    let left = head;
    const lastTaxed = weights.reduce((at, w, i) => (w.isZero() ? at : i), rows.length - 1);
    return weights.map((w, i) => {
      if (w.isZero() && i !== lastTaxed) return "0.00";
      const part = i === lastTaxed || sum.isZero() ? left : dec(money2(head.times(w).div(sum)));
      left = left.minus(part);
      return money2(part);
    });
  };
  const [cgst, sgst, igst] = [share(tax.cgst), share(tax.sgst), share(tax.igst)];
  return { lines: rows.map((_, i) => ({ rate: rates[i], cgst: cgst[i], sgst: sgst[i], igst: igst[i] })), exact: Boolean(fit) };
}

// ───────────────────────────── What the vouchers refer to ─────────────────────────────

type Party = Pick<Account, "id" | "name" | "type" | "subtype" | "partyType" | "currency" | "isActive" | "gstin" | "state" | "address" | "creditDays">;
type Item = { id: string; name: string; unit: string; altUnit: string | null; altFactor: Prisma.Decimal | null; hsnCode: string | null; gstRate: Prisma.Decimal };
type Books = {
  accounts: Map<string, Party>; items: Map<string, Item>; godowns: Map<string, string>; mainGodown: string | null;
  registrations: { id: string; gstin: string }[]; imported: Set<string>; heads: Map<string, string>;
  /** Party and number of bills already in the books. */ bills: Set<string>;
  /** Advances received and not used up, by party and reference. */ advances: Map<string, { id: string; left: Decimal }>;
  /** Invoice numbers already under a registration and year. */ b2b: Set<string>;
};
const refKey = (account: string, ref: string) => `${account}|${ref}`;

async function loadBooks(db: Tx, ctx: ServiceCtx, vouchers: TallyVoucher[], heads: Record<string, string>): Promise<Books> {
  const ws = ctx.workspace.id;
  const itemNames = [...new Set(vouchers.flatMap((v) => v.items.map((i) => i.item)))];
  const refs = [...new Set(vouchers.flatMap((v) => v.lines.flatMap((l) => (l.bills ?? []).map((b) => b.ref))))].filter(Boolean);
  const numbers = [...new Set(vouchers.filter((v) => v.base === "SALES").map((v) => v.number))].filter(Boolean);
  const ids = vouchers.map((v) => TALLY_REF + v.id);
  const [accounts, items, godowns, registrations, done, doneStock, bills, used] = await Promise.all([
    db.account.findMany({ where: { workspaceId: ws }, select: { id: true, name: true, type: true, subtype: true, partyType: true, currency: true, isActive: true, gstin: true, state: true, address: true, creditDays: true } }),
    itemNames.length ? db.stockItem.findMany({ where: { workspaceId: ws, name: { in: itemNames, mode: "insensitive" } }, select: { id: true, name: true, unit: true, altUnit: true, altFactor: true, hsnCode: true, gstRate: true } }) : [],
    db.godown.findMany({ where: { workspaceId: ws, jobWorkerId: null }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
    db.gstRegistration.findMany({ where: { workspaceId: ws }, select: { id: true, gstin: true } }),
    db.transaction.findMany({ where: { workspaceId: ws, externalRef: { in: ids } }, select: { externalRef: true } }),
    db.stockJournal.findMany({ where: { workspaceId: ws, requestId: { in: ids.map((id) => `${ws}:${id}`) } }, select: { requestId: true } }),
    refs.length
      ? db.billAllocation.findMany({
          where: { workspaceId: ws, refNo: { in: refs }, type: { in: ["NEW_REF", "ADVANCE"] }, OR: [{ transactionId: null }, { transaction: { status: "POSTED" } }] },
          select: { accountId: true, refNo: true, type: true, amount: true, transactionId: true, transaction: { select: { voucherType: true, gstAdvance: true, advanceUses: { where: { invoice: { status: { notIn: ["REVERSED", "REJECTED"] } } }, select: { amount: true } } } } },
        })
      : [],
    numbers.length ? db.gstB2bInvoice.findMany({ where: { workspaceId: ws, invoiceNumber: { in: numbers } }, select: { registrationId: true, financialYear: true, invoiceNumber: true } }) : [],
  ]);
  const byName = new Map<string, Party>(accounts.map((a) => [nameKey(a.name), a]));
  const retained = accounts.find((a) => a.subtype === "RETAINED_EARNINGS");
  if (retained && !byName.has(PROFIT_LEDGER)) byName.set(PROFIT_LEDGER, retained);
  const advances = new Map<string, { id: string; left: Decimal }>();
  for (const b of bills) {
    if (b.type !== "ADVANCE" || b.transaction?.voucherType !== "RECEIPT" || b.transaction.gstAdvance) continue;
    const left = b.transaction.advanceUses.reduce((s, u) => s.minus(dec(u.amount)), dec(b.amount));
    if (left.gt(0)) advances.set(refKey(b.accountId, b.refNo), { id: b.transactionId!, left });
  }
  return {
    accounts: byName, items: new Map(items.map((i) => [nameKey(i.name), i])), godowns: new Map(godowns.map((g) => [nameKey(g.name), g.id])), mainGodown: godowns[0]?.id ?? null,
    registrations, imported: new Set([...done.map((t) => t.externalRef!), ...doneStock.map((j) => j.requestId!.slice(ws.length + 1))]), heads: new Map(Object.entries(heads).map(([k, v]) => [nameKey(k), v])),
    bills: new Set(bills.filter((b) => b.type === "NEW_REF").map((b) => refKey(b.accountId, b.refNo))), advances,
    b2b: new Set(used.map((u) => `${u.registrationId}|${u.financialYear}|${u.invoiceNumber}`)),
  };
}

// ───────────────────────────── One voucher ─────────────────────────────

type Row<T> = Omit<T, "workspaceId">;
type Ready = {
  transaction?: Row<Prisma.TransactionUncheckedCreateInput> & { id: string }; journal?: { accountId: string; debit: string; credit: string; reconciledAt: Date | null; description: string | null }[];
  items: Row<Prisma.InvoiceLineCreateManyInput>[]; bills: Row<Prisma.BillAllocationCreateManyInput>[]; uses: Row<Prisma.AdvanceAdjustmentCreateManyInput>[]; b2b: Row<Prisma.GstB2bInvoiceCreateManyInput> | null;
  stock?: { kind: "TRANSFER" | "ADJUSTMENT"; lines: { itemId: string; godownId: string | null; quantity: string; value: string | null }[]; narration: string };
};
export type PlannedVoucher = { voucher: TallyVoucher; status: "new" | "exists" | "error"; errors: string[]; notes: string[]; ready?: Ready };

const LABEL: Record<string, string> = {
  SALES: "Sales invoice", PURCHASE: "Supplier bill", RECEIPT: "Receipt", PAYMENT: "Payment", CONTRA: "Contra", JOURNAL: "Journal", CREDIT_NOTE: "Credit note", DEBIT_NOTE: "Debit note",
};
const ROUND_OFF = /round(ed|ing)?[\s-]*(off|up|down)?/i;

function planVoucher(ctx: ServiceCtx, v: TallyVoucher, books: Books): PlannedVoucher {
  const errors: string[] = [];
  const notes: string[] = [...(v.notes ?? [])];
  const out = (ready?: Ready): PlannedVoucher => ({ voucher: v, status: errors.length ? "error" : "new", errors: [...new Set(errors)], notes: [...new Set(notes)], ...(ready && !errors.length ? { ready } : {}) });
  if (books.imported.has(TALLY_REF + v.id)) return { voucher: v, status: "exists", errors: [], notes: [] };
  if (!v.date) errors.push("It has no date BIZACC can read.");
  const closed = closedThrough(ctx);
  if (closed && v.date && v.date <= closed) errors.push(`The books are closed through ${formatDate(closed)}.`);

  // Item lines: which item, in which unit, and where.
  const goods = v.items.map((i) => {
    const item = books.items.get(nameKey(i.item));
    if (!item) errors.push(`There's no stock item called “${i.item}”.`);
    const unit = i.unit ? tallyUnit(i.unit) : (item?.unit ?? "OTH");
    let factor = "1";
    if (item && unit !== item.unit) {
      if (item.altUnit === unit && item.altFactor) factor = dec(item.altFactor).toString();
      else errors.push(`“${i.item}” is in ${i.unit} here, but the stock item is kept in ${item.unit}.`);
    }
    // Tally's own first godown is "Main Location"; here it may have another name.
    const main = !i.godown || nameKey(i.godown) === "main location";
    const godown = (i.godown ? books.godowns.get(nameKey(i.godown)) : null) ?? (main ? books.mainGodown : null);
    if (!main && !godown) errors.push(`There's no godown called “${i.godown}”.`);
    return { ...i, found: item, unit, factor, godownId: godown ?? null };
  });

  if (v.base === "STOCK_JOURNAL") {
    if (!goods.length) errors.push("It has no stock items.");
    if (errors.length) return out();
    const moves = goods.map((g) => ({ itemId: g.found!.id, godownId: g.godownId, quantity: dec(g.quantity).times(g.factor), value: dec(g.value) }));
    const sums = new Map<string, Decimal>();
    for (const m of moves) sums.set(m.itemId, dec(sums.get(m.itemId)).plus(m.quantity));
    // The same items out of one godown and into another: a transfer. Anything else changes what is held.
    const transfer = moves.length > 1 && [...sums.values()].every((q) => q.isZero()) && new Set(moves.map((m) => m.godownId)).size > 1;
    const lines = moves.map((m) => ({ itemId: m.itemId, godownId: m.godownId, quantity: m.quantity.toFixed(3), value: !transfer && m.quantity.gt(0) && m.value.gt(0) ? money2(m.value) : null }));
    return out({ items: [], bills: [], uses: [], b2b: null, stock: { kind: transfer ? "TRANSFER" : "ADJUSTMENT", lines, narration: [`Tally ${v.type} ${v.number}`.trim(), v.narration].filter(Boolean).join(" · ").slice(0, 400) } });
  }

  // Ledger entries, exactly as in the file.
  const lines = v.lines.map((l) => {
    const account = books.accounts.get(nameKey(l.ledger));
    if (!account) errors.push(l.ledger ? `There's no ledger called “${l.ledger}”.` : "One of its entries has no ledger.");
    else if (!account.isActive) errors.push(`${account.name} is inactive.`);
    else if (account.currency && account.currency !== ctx.workspace.defaultCurrency) errors.push(`${account.name} is kept in ${account.currency} here, and Tally's entries are in ${ctx.workspace.defaultCurrency}.`);
    return { ...l, account: account!, net: dec(l.amount) };
  });
  const difference = lines.reduce((s, l) => s.plus(l.net), new Decimal(0));
  if (lines.length < 2) errors.push("It has fewer than two ledger entries.");
  else if (!difference.isZero()) errors.push(`Its debits and credits differ by ${money2(difference.abs())} in the file.`);
  if (errors.length) return out();

  const debits = lines.reduce((s, l) => (l.net.gt(0) ? s.plus(l.net) : s), new Decimal(0));
  const named = v.party ? books.accounts.get(nameKey(v.party)) : undefined;
  const party = (named && lines.some((l) => l.account.id === named.id) ? named : undefined) ?? lines.find((l) => keepsBills(l.account))?.account ?? named;
  const partyNet = party ? lines.filter((l) => l.account.id === party.id).reduce((s, l) => s.plus(l.net), new Decimal(0)) : new Decimal(0);

  // A sale entered the other way round is a return, and BIZACC's notes are one-sided: credit notes to customers, debit notes to suppliers.
  let kind: string = v.base;
  if (kind === "SALES" && partyNet.lt(0)) kind = "CREDIT_NOTE";
  else if (kind === "PURCHASE" && partyNet.gt(0)) kind = "DEBIT_NOTE";
  if ((v.base === "CREDIT_NOTE" && (partyNet.gte(0) || (party && party.type === "LIABILITY" && keepsBills(party)))) || (v.base === "DEBIT_NOTE" && (partyNet.lte(0) || (party && party.type === "ASSET" && keepsBills(party))))) {
    kind = "JOURNAL";
    notes.push(v.base === "CREDIT_NOTE" ? "Credit notes that don't reduce a customer's balance come in as journals, outside the GST reports." : "Debit notes that don't reduce what you owe a supplier come in as journals, outside the GST reports.");
  }
  const document = kind === "SALES" || kind === "PURCHASE" || kind === "CREDIT_NOTE" || kind === "DEBIT_NOTE";
  const outward = kind === "SALES" || kind === "CREDIT_NOTE";
  const number = document && !outward ? v.ref || v.number : v.number;
  const id = randomUUID();
  const day = parseISODate(v.date);
  const cheque = lines.find((l) => l.cheque && (l.account.subtype === "BANK" || l.account.type !== "INCOME"))?.cheque;
  const text = v.narration?.replace(/\s+/g, " ").trim();
  const what = [`${LABEL[kind]}${number ? ` ${number}` : ""}`, party?.name ?? text].filter(Boolean).join(" · ").slice(0, 500);
  const amount = money2(document && !partyNet.isZero() ? partyNet.abs() : debits);
  if (needsApproval(ctx, amount)) errors.push("Vouchers of this amount need approval before posting. Turn approval off in Workspace Settings while you import, then turn it back on.");

  const journal = lines.map((l) => ({
    accountId: l.account.id, debit: l.net.gt(0) ? money2(l.net) : "0.00", credit: l.net.lt(0) ? money2(l.net.neg()) : "0.00", description: number || null,
    reconciledAt: l.cleared && l.account.subtype === "BANK" ? parseISODate(l.cleared) : null,
  }));
  const ready: Ready = { items: [], bills: [], uses: [], b2b: null, journal };
  const fields: Partial<Prisma.TransactionUncheckedCreateInput> = {};

  if (document) {
    // Positive in the voucher's own direction: what was sold on an invoice, bought on a bill, returned on a note.
    const way = kind === "SALES" || kind === "DEBIT_NOTE" ? -1 : 1;
    const tax: Record<string, Decimal> = { CGST: new Decimal(0), SGST: new Decimal(0), IGST: new Decimal(0), CESS: new Decimal(0) };
    const rest = new Map<string, Decimal>();
    for (const l of lines) {
      if (l.account.id === party?.id) continue;
      const head = books.heads.get(nameKey(l.ledger)) ?? (l.account.subtype === "TAX" ? headOf(l.account.name) : null);
      if (head) tax[head] = tax[head].plus(l.net.times(way));
      else if (["INCOME", "EXPENSE"].includes(l.account.type) || l.account.subtype === "FIXED_ASSET") {
        if (!ROUND_OFF.test(l.account.name)) rest.set(l.account.id, dec(rest.get(l.account.id)).plus(l.net.times(way)));
      }
    }
    if (tax.CESS.gt(0)) notes.push("Compensation cess is posted to its ledger, but GST returns here don't show it.");
    const main = [...rest].sort((a, b) => b[1].cmp(a[1]))[0]?.[0] ?? null;
    type Draft = TaxRow & { line: Omit<Row<Prisma.InvoiceLineCreateManyInput>, "gstRate" | "cgstAmount" | "sgstAmount" | "igstAmount" | "lineNo"> };
    const drafts: Draft[] = goods.map((g) => {
      const against = dec(g.quantity).times(way).lt(0) ? -1 : 1;
      const value = dec(g.value).times(against);
      const accountId = (g.ledger ? books.accounts.get(nameKey(g.ledger))?.id : null) ?? main ?? lines[0].account.id;
      if (rest.has(accountId)) rest.set(accountId, rest.get(accountId)!.minus(value));
      const hsn = g.hsn && HSN_RE.test(g.hsn) ? g.hsn : g.found!.hsnCode;
      return {
        value, rate: g.gst ?? (dec(g.found!.gstRate).gt(0) ? dec(g.found!.gstRate).toString() : v.items.some((x) => x.gst) ? "0" : null), extra: false,
        line: { transactionId: id, description: g.found!.name, hsnCode: hsn, quantity: dec(g.quantity).abs().times(against).toFixed(3), unit: g.unit, unitFactor: g.factor, rate: money2(g.rate), discountPct: g.discount ?? "0", taxableValue: money2(value), accountId, stockItemId: g.found!.id, godownId: g.godownId },
      };
    });
    const names = new Map(lines.map((l) => [l.account.id, l.account.name]));
    for (const [accountId, value] of rest) {
      if (value.abs().lt("0.005")) continue;
      drafts.push({ value, rate: null, extra: goods.length > 0, line: { transactionId: id, description: names.get(accountId)!, hsnCode: null, quantity: "1.000", unit: "OTH", unitFactor: "1", rate: money2(value), discountPct: "0", taxableValue: money2(value), accountId, stockItemId: null, godownId: null } });
    }
    const shared = shareTax(drafts, { cgst: tax.CGST, sgst: tax.SGST, igst: tax.IGST });
    if (!shared.exact) notes.push("GST doesn't match its items' rates: check the rates on it before filing GSTR-1.");
    ready.items = drafts.map((d, i) => ({ ...d.line, lineNo: i + 1, gstRate: shared.lines[i].rate, cgstAmount: shared.lines[i].cgst, sgstAmount: shared.lines[i].sgst, igstAmount: shared.lines[i].igst }));

    const taxed = tax.CGST.plus(tax.SGST).plus(tax.IGST);
    const registration = books.registrations.find((r) => r.gstin === v.company) ?? (books.registrations.length === 1 ? books.registrations[0] : null);
    const home = registration?.gstin.slice(0, 2) ?? null;
    const gstin = [v.gstin, party?.gstin].find((g): g is string => Boolean(g && validGstin(g) && g !== registration?.gstin)) ?? null;
    const partyState = (v.state && stateCode(v.state)) || gstin?.slice(0, 2) || party?.state || null;
    const abroad = outward && Boolean(v.country && !/^india$/i.test(v.country)) && !gstin;
    let place = abroad ? EXPORT_PLACE : (v.place && stateCode(v.place)) || (outward ? partyState : home) || home;
    // The tax charged settles it: CGST and SGST are for sales within the state.
    if (!abroad && home && tax.CGST.gt(0)) place = home;
    if (!abroad && home && tax.IGST.gt(0) && place === home && partyState && partyState !== home) place = partyState;
    const rates = [...new Set(ready.items.map((l) => dec(l.gstRate as string).toFixed(2)))];
    const hsns = [...new Set(ready.items.map((l) => l.hsnCode).filter(Boolean))];
    const taxable = drafts.reduce((s, d) => s.plus(d.value), new Decimal(0));
    Object.assign(fields, {
      invoiceNumber: number || null, invoiceDate: !outward && v.refDate ? parseISODate(v.refDate) : day,
      partyName: (v.buyer || party?.name || "Cash sale").slice(0, 200), partyGstin: gstin, partyState, partyAddress: v.address || party?.address || null, placeOfSupply: place, gstRegistrationId: registration?.id ?? null,
      hsnCode: hsns.length === 1 ? hsns[0] : null,
      ...(taxed.isZero() ? {} : { taxableAmount: money2(taxable), gstRate: rates.length === 1 ? rates[0] : null, cgstAmount: money2(tax.CGST), sgstAmount: money2(tax.SGST), igstAmount: money2(tax.IGST) }),
      ...(kind === "CREDIT_NOTE" || kind === "DEBIT_NOTE" ? { noteReason: goods.length ? "RETURN" : "OTHER" } : {}),
    });
    if (!taxed.isZero() && !registration) notes.push(books.registrations.length ? "It isn't clear which of your GST registrations these belong to, so GST reports leave them out." : "You have no GST registration here yet. Add it under GST before importing, so GST reports include these.");
    // A GST sale to a registered customer goes straight into the GSTR-1 B2B table, as one made here does.
    if (kind === "SALES" && registration && gstin && place && states[place] && taxed.gt(0) && ctx.workspace.defaultCurrency === "INR") {
      const year = financialYearOf(v.date, 4);
      const key = `${registration.id}|${year}|${number}`;
      if (!GST_DOCUMENT_NUMBER_RE.test(number) || books.b2b.has(key)) notes.push("Some invoice numbers can't go in GSTR-1 as they are (over 16 characters, or used twice). Review them in the GST report.");
      else {
        books.b2b.add(key);
        ready.b2b = { transactionId: id, registrationId: registration.id, recipientGstin: gstin, recipientName: (party?.name ?? v.buyer ?? "").slice(0, 160), placeOfSupply: place, invoiceNumber: number, financialYear: year };
      }
    }
  } else if (goods.length) notes.push("Stock items in journals, receipts and payments aren't brought in: only their ledger entries are.");

  // Bill references. A reference's balance is what added to it less what came off it, as Tally shows it.
  for (const l of lines) {
    if (!keepsBills(l.account)) continue;
    const customer = l.account.type === "ASSET";
    const advanceRows = kind === "RECEIPT" && customer ? (l.bills ?? []).filter((b) => (b.type === "ADVANCE" || b.type === "NEW") && dec(b.amount).lt(0)) : [];
    for (const b of l.bills ?? []) {
      const owedMore = customer ? dec(b.amount) : dec(b.amount).neg();
      const value = money2(owedMore.abs());
      const ref = b.ref || number || v.number || "On account";
      const key = refKey(l.account.id, ref);
      const row = { accountId: l.account.id, transactionId: id, refNo: ref, amount: value };
      if (b.type === "ACCOUNT") {
        if (owedMore.lt(0)) ready.bills.push({ ...row, refNo: "On account", type: "ON_ACCOUNT", pendingAmount: value });
      } else if (owedMore.gt(0)) {
        const advance = b.type === "AGAINST" ? books.advances.get(key) : undefined;
        if (advance && advance.left.gte(value)) {
          // An invoice using up an advance: the invoice is for the whole amount, partly settled by it.
          advance.left = advance.left.minus(value);
          ready.uses.push({ invoiceId: id, advanceId: advance.id, amount: value, taxable: value, place: null });
          if (kind === "SALES") {
            const own = ready.bills.find((x) => x.type === "NEW_REF" && x.accountId === l.account.id);
            const mine = (l.bills ?? []).find((x) => x.type === "NEW")?.ref || number || ref;
            if (own) own.amount = own.pendingAmount = money2(dec(own.amount as string).plus(value));
            else ready.bills.push({ ...row, refNo: mine, type: "NEW_REF", pendingAmount: value, dueDate: parseISODate(dueDate(b.credit, v.date, l.account.creditDays)) });
            ready.bills.push({ ...row, refNo: mine, type: "AGST_REF", pendingAmount: "0" });
            books.bills.add(refKey(l.account.id, mine));
          }
          continue;
        }
        const mine = ready.bills.find((x) => x.type === "NEW_REF" && x.accountId === l.account.id && x.refNo === ref);
        if (mine) mine.amount = mine.pendingAmount = money2(dec(mine.amount as string).plus(value));
        else ready.bills.push({ ...row, type: "NEW_REF", pendingAmount: value, dueDate: parseISODate(dueDate(b.credit, v.date, l.account.creditDays)) });
        books.bills.add(key);
      } else if (advanceRows.length === 1 && advanceRows[0] === b && lines.filter((x) => keepsBills(x.account)).length === 1 && !books.bills.has(key) && !books.advances.has(key)) {
        ready.bills.push({ ...row, type: "ADVANCE", pendingAmount: value });
        books.advances.set(key, { id, left: dec(value) });
      } else ready.bills.push({ ...row, type: "AGST_REF", pendingAmount: "0" });
    }
    if (document && l.account.id === party?.id && !l.bills?.length) notes.push("Some invoices and bills have no bill reference in Tally, so they show in the party's balance on account.");
  }

  ready.transaction = {
    id, number: 0, date: day, type: "JOURNAL", amount, currency: ctx.workspace.defaultCurrency, exchangeRate: "1", description: what,
    draftLines: journal.map(({ reconciledAt: _r, ...l }) => l), reference: ((cheque && !document ? `Chq ${cheque}` : number) || null)?.slice(0, 100) ?? null,
    notes: text?.slice(0, 2000) || null,
    status: "POSTED", source: "IMPORT", voucherType: kind, partyLedgerId: party && keepsBills(party) ? party.id : null, externalRef: TALLY_REF + v.id,
    duplicateHash: duplicateHash({ type: "JOURNAL", amount, date: v.date, description: what }),
    createdById: ctx.actor.id!, createdByName: ctx.actor.name, updatedById: ctx.actor.id, updatedByName: ctx.actor.name, postedById: ctx.actor.id, ...fields,
  };
  return out(ready);
}

// ───────────────────────────── Batches ─────────────────────────────

export function planVouchers(ctx: ServiceCtx, vouchers: TallyVoucher[], books: Books): PlannedVoucher[] {
  return vouchers.map((v) => {
    const p = planVoucher(ctx, v, books);
    if (p.status === "new") books.imported.add(TALLY_REF + v.id);
    return p;
  });
}

async function writeBatch(ctx: ServiceCtx, vouchers: TallyVoucher[], heads: Record<string, string>, jobId: string) {
  const ws = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    // The settings row hands out numbers, so holding it keeps other batches and entries out until this one is saved.
    const [settings] = await tx.$queryRaw<{ closedThrough: Date | null }[]>`SELECT "closedThrough" FROM workspace_settings WHERE "workspaceId" = ${ws} FOR UPDATE`;
    if (!settings) throw new Error("Workspace settings missing");
    const books = await loadBooks(tx, ctx, vouchers, heads);
    if (!books.mainGodown && vouchers.some((v) => v.items.length)) books.mainGodown = (await defaultGodown(tx, ws)).id;
    const planned = planVouchers(ctx, vouchers, books);
    const ready = planned.filter((p) => p.status === "new" && p.ready);
    const docs = ready.filter((p) => p.ready!.transaction);
    const now = Date.now();
    if (docs.length) {
      const n = docs.length;
      const [block] = await tx.$queryRaw<{ t: number; j: number }[]>`
        UPDATE workspace_settings SET "nextTransactionNumber" = "nextTransactionNumber" + ${n}::int, "nextJournalNumber" = "nextJournalNumber" + ${n}::int
        WHERE "workspaceId" = ${ws} RETURNING ("nextTransactionNumber" - ${n}::int)::int AS t, ("nextJournalNumber" - ${n}::int)::int AS j`;
      const entryIds = docs.map(() => randomUUID());
      const totalOf = (p: PlannedVoucher) => money2(p.ready!.journal!.reduce((s, l) => s.plus(l.debit), new Decimal(0)));
      await tx.journalEntry.createMany({
        data: docs.map((p, i) => ({ id: entryIds[i], workspaceId: ws, number: block.j + i, date: p.ready!.transaction!.date, type: "STANDARD" as const, description: p.ready!.transaction!.description, reference: p.ready!.transaction!.reference ?? null, totalDebit: totalOf(p), totalCredit: totalOf(p), postedById: ctx.actor.id!, postedByName: ctx.actor.name })),
      });
      await tx.journalLine.createMany({ data: docs.flatMap((p, i) => p.ready!.journal!.map((l, k) => ({ ...l, workspaceId: ws, journalEntryId: entryIds[i], lineNo: k + 1 }))) });
      // Saved a millisecond apart, so vouchers of one day keep the file's order.
      await tx.transaction.createMany({ data: docs.map((p, i) => ({ ...p.ready!.transaction!, workspaceId: ws, number: block.t + i, journalEntryId: entryIds[i], postedAt: new Date(now), createdAt: new Date(now + i), importJobId: jobId })) as Prisma.TransactionCreateManyInput[] });
      const rows = <K extends "items" | "bills" | "uses">(key: K) => docs.flatMap((p) => (p.ready![key] as object[]).map((r) => ({ ...r, workspaceId: ws })));
      const [items, bills, uses] = [rows("items"), rows("bills"), rows("uses")];
      if (items.length) await tx.invoiceLine.createMany({ data: items as Prisma.InvoiceLineCreateManyInput[] });
      if (bills.length) await tx.billAllocation.createMany({ data: bills as Prisma.BillAllocationCreateManyInput[] });
      if (uses.length) await tx.advanceAdjustment.createMany({ data: uses as Prisma.AdvanceAdjustmentCreateManyInput[] });
      const b2b = docs.map((p) => p.ready!.b2b).filter((r): r is NonNullable<typeof r> => Boolean(r));
      if (b2b.length) await tx.gstB2bInvoice.createMany({ data: b2b.map((r) => ({ ...r, workspaceId: ws })) });
      // Credit and debit notes point at the invoice they were raised against, when it's here.
      await linkNotes(tx, ws, docs);
      // Bank dates came with the file: the ledger's opening balance is part of what the bank has passed.
      const cleared = [...new Set(docs.flatMap((p) => p.ready!.journal!.filter((l) => l.reconciledAt).map((l) => l.accountId)))];
      if (cleared.length) await tx.journalLine.updateMany({ where: { workspaceId: ws, accountId: { in: cleared }, reconciledAt: null, journalEntry: { type: "OPENING" } }, data: { reconciledAt: new Date(now) } });
      await tx.auditEvent.createMany({
        data: docs.map((p, i) => ({
          workspaceId: ws, actorUserId: ctx.actor.id, actorName: ctx.actor.name, actorEmail: ctx.actor.email ?? null, entityType: "TRANSACTION", entityId: p.ready!.transaction!.id, transactionId: p.ready!.transaction!.id, action: "IMPORTED",
          after: { importJobId: jobId, externalRef: TALLY_REF + p.voucher.id, from: `Tally ${p.voucher.type} ${p.voucher.number}`.trim(), number: block.t + i, amount: p.ready!.transaction!.amount as string }, ip: ctx.meta?.ip ?? null, userAgent: ctx.meta?.userAgent?.slice(0, 400) ?? null,
        })),
      });
    }
    for (const p of ready.filter((x) => x.ready!.stock)) {
      const s = p.ready!.stock!;
      const taken = async (n: string) => Boolean(await tx.stockJournal.findFirst({ where: { workspaceId: ws, number: n }, select: { id: true } }));
      const number = await nextDocumentNumber(tx, ws, "STOCK_JOURNAL", p.voucher.date, ctx.workspace.fyStartMonth, "SJ", taken);
      await tx.stockJournal.create({
        data: {
          workspaceId: ws, number, date: parseISODate(p.voucher.date), kind: s.kind, narration: s.narration, requestId: `${ws}:${TALLY_REF}${p.voucher.id}`, createdById: ctx.actor.id!, createdByName: ctx.actor.name,
          lines: { create: s.lines.map((l, i) => ({ workspaceId: ws, lineNo: i + 1, itemId: l.itemId, godownId: l.godownId ?? books.mainGodown!, quantity: l.quantity, value: l.value })) },
        },
      });
    }
    return planned;
  }, { maxWait: 15_000, timeout: 60_000 });
}

async function linkNotes(tx: Tx, ws: string, docs: PlannedVoucher[]) {
  const notes = docs.filter((p) => p.ready!.transaction!.noteReason && p.ready!.transaction!.partyLedgerId);
  if (!notes.length) return;
  const against = (p: PlannedVoucher) => p.ready!.bills.filter((b) => b.type === "AGST_REF").map((b) => b.refNo);
  const refs = [...new Set(notes.flatMap(against))];
  if (!refs.length) return;
  const bills = await tx.billAllocation.findMany({ where: { workspaceId: ws, refNo: { in: refs }, type: "NEW_REF", transaction: { status: "POSTED", voucherType: { in: ["SALES", "PURCHASE"] } } }, select: { accountId: true, refNo: true, transactionId: true, transaction: { select: { voucherType: true, supplyType: true } } } });
  for (const p of notes) {
    const t = p.ready!.transaction!;
    const want = t.voucherType === "CREDIT_NOTE" ? "SALES" : "PURCHASE";
    const found = bills.filter((b) => b.accountId === t.partyLedgerId && against(p).includes(b.refNo) && b.transaction?.voucherType === want);
    if (found.length === 1) await tx.transaction.updateMany({ where: { id: t.id }, data: { originalTransactionId: found[0].transactionId } });
  }
}

function tally(planned: PlannedVoucher[], into: VoucherResult) {
  for (const p of planned) {
    if (p.status === "exists") into.exists++;
    else if (p.status === "error") into.errors.push({ id: p.voucher.id, number: p.voucher.number, type: p.voucher.type, date: p.voucher.date, message: p.errors.join(" ") });
    else {
      into.created++;
      for (const n of p.notes) into.notes[n] = (into.notes[n] ?? 0) + 1;
    }
  }
}

export const MAX_BATCH = 200;
const MAX_JOB_ERRORS = 1000;

export async function tallyVouchers(ctx: ServiceCtx, input: { mode: Mode; fileName: string; heads: Record<string, string>; vouchers: TallyVoucher[]; jobId?: string; total?: number }): Promise<VoucherResult & { jobId: string | null }> {
  requireMasters(ctx);
  if (!ctx.permissions.has("TRANSACTION_POST") || !ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Importing vouchers from Tally posts them, which needs permission to create and post transactions.");
  if (input.vouchers.length > MAX_BATCH) throw badRequest(`Send at most ${MAX_BATCH} vouchers at a time.`);
  const ws = ctx.workspace.id;
  const result: VoucherResult = { created: 0, exists: 0, errors: [], notes: {} };
  if (input.mode === "check") {
    tally(planVouchers(ctx, input.vouchers, await loadBooks(prisma, ctx, input.vouchers, input.heads)), result);
    return { ...result, jobId: null };
  }

  const job = input.jobId
    ? await prisma.importJob.findFirst({ where: { id: input.jobId, workspaceId: ws, importedById: ctx.actor.id! }, select: { id: true } })
    : await prisma.importJob.create({ data: { workspaceId: ws, fileName: input.fileName.slice(0, 200), status: "COMPLETED", importedById: ctx.actor.id!, importedByName: ctx.actor.name, totalRecords: input.total ?? input.vouchers.length, completedAt: new Date() }, select: { id: true } });
  if (!job) throw badRequest("This import can't be continued. Start it again: vouchers already imported are skipped.");

  const run = async (batch: TallyVoucher[]): Promise<void> => {
    try {
      tally(await writeBatch(ctx, batch, input.heads, job.id), result);
    } catch (e) {
      if (batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        await run(batch.slice(0, half));
        await run(batch.slice(half));
        return;
      }
      console.error("[tally import] voucher failed", batch[0].id, e);
      reportProblem({ source: "JOB", error: e, doing: `Import of a ${batch[0].type} voucher from Tally`, workspaceId: ws });
      result.errors.push({ id: batch[0].id, number: batch[0].number, type: batch[0].type, date: batch[0].date, message: "It couldn't be saved. Enter it by hand, or export it again from Tally." });
    }
  };
  await run(input.vouchers);

  const at = (await prisma.importJob.findUniqueOrThrow({ where: { id: job.id }, select: { errors: true } })).errors;
  const errors = [...(Array.isArray(at) ? at : []), ...result.errors.map((e) => ({ transactionId: `${e.type} ${e.number}`.trim(), path: e.date, message: e.message }))].slice(0, MAX_JOB_ERRORS);
  await prisma.importJob.update({ where: { id: job.id }, data: { importedCount: { increment: result.created }, duplicateCount: { increment: result.exists }, errorCount: { increment: result.errors.length }, errors: errors as Prisma.InputJsonValue, completedAt: new Date() } });
  return { ...result, jobId: job.id };
}

/** Closes an import of vouchers: one audit entry for all of it. */
export async function finishTallyVouchers(ctx: ServiceCtx, input: { jobId: string; skipped: Record<string, number> }) {
  requireMasters(ctx);
  const job = await prisma.importJob.findFirst({ where: { id: input.jobId, workspaceId: ctx.workspace.id, importedById: ctx.actor.id! } });
  if (!job) throw badRequest("That import isn't here.");
  if (!job.importedCount && job.errorCount) await prisma.importJob.update({ where: { id: job.id }, data: { status: "FAILED" } });
  await audit(prisma, {
    workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "IMPORT_JOB", entityId: job.id, action: "IMPORT_COMPLETED",
    after: { fileName: job.fileName, source: "Tally", totalRecords: job.totalRecords, imported: job.importedCount, duplicatesSkipped: job.duplicateCount, errors: job.errorCount, notBroughtIn: input.skipped },
    ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
  });
  return { ok: true };
}
