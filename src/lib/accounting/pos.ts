/**
 * The point-of-sale counter: quick bills for walk-in customers, priced from a
 * price list, paid by cash, card or UPI (or a mix), with the change worked out
 * and the total rounded to the rupee. Each bill is an ordinary sales invoice
 * (so stock, GST and the books work as for any invoice) and a receipt for each
 * payment, posted together or not at all.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, Decimal, money2 } from "@/lib/money";
import { reverseTransactionIn, type ServiceCtx } from "./transactions";
import { isMoneyAccount } from "./account-roles";
import { saveBillIn } from "./billing";
import { invoiceTotals, PREFIX_RE } from "./invoice-math";
import { PAY_MODES, posGstMode, roundOffFor, type PayMode } from "./pos-math";
import { ensureLedger } from "./system-ledgers";

const MODE_FIELD = { CASH: "cashAccountId", CARD: "cardAccountId", UPI: "upiAccountId" } as const;

type Ledger = { id: string; name: string; type: string; subtype: string | null; partyType: string | null; isActive: boolean; gstin: string | null; state: string | null };
const isCustomer = (a: Ledger) => a.type === "ASSET" && (a.partyType === "DEBTOR" || a.subtype === "RECEIVABLE");

/** The counter's settings, each ledger checked, and what still needs setting before it can bill. */
export async function posSetup(workspaceId: string) {
  const settings = await prisma.posSettings.findUnique({ where: { workspaceId } });
  if (!settings) return { settings: null, problems: ["Set up the counter first."], modes: [] as PayMode[] };
  const ids = [settings.partyId, settings.incomeAccountId, settings.taxAccountId, settings.cashAccountId, settings.cardAccountId, settings.upiAccountId, settings.roundOffAccountId].filter(Boolean) as string[];
  const [ledgers, godown, registration] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true, name: true, type: true, subtype: true, partyType: true, isActive: true, gstin: true, state: true } }),
    settings.godownId ? prisma.godown.findFirst({ where: { id: settings.godownId, workspaceId, isActive: true } }) : null,
    settings.registrationId ? prisma.gstRegistration.findFirst({ where: { id: settings.registrationId, workspaceId } }) : null,
  ]);
  const by = new Map(ledgers.map((l) => [l.id, l]));
  const ok = (id: string | null, test: (a: Ledger) => boolean) => Boolean(id && by.get(id)?.isActive && test(by.get(id)!));
  const problems: string[] = [];
  if (!ok(settings.partyId, isCustomer)) problems.push("Choose the customer ledger walk-in sales are billed to.");
  if (!ok(settings.incomeAccountId, (a) => a.type === "INCOME")) problems.push("Choose the sales ledger.");
  const modes = (Object.keys(MODE_FIELD) as PayMode[]).filter((m) => ok(settings[MODE_FIELD[m]], isMoneyAccount));
  if (!modes.length) problems.push("Choose at least one cash or bank ledger to take payments into.");
  if (settings.godownId && !godown) problems.push("The counter's godown is inactive. Choose another.");
  if (settings.registrationId && !registration) problems.push("Choose one of your GST registrations, or none.");
  if (registration && !ok(settings.taxAccountId, (a) => a.type === "LIABILITY")) problems.push("Choose the output GST ledger.");
  if (settings.roundOff && !ok(settings.roundOffAccountId, () => true)) problems.push("Choose the round-off ledger, or turn rounding off.");
  return { settings, problems, modes, registration, party: settings.partyId ? (by.get(settings.partyId) ?? null) : null };
}

// ───────────────────────────── Settings ─────────────────────────────

const id = z.string().optional();
export const posSettingsInput = z.object({
  partyId: z.string().min(1),
  incomeAccountId: z.string().min(1),
  taxAccountId: id,
  registrationId: id,
  godownId: id,
  priceLevelId: id,
  cashAccountId: id,
  cardAccountId: id,
  upiAccountId: id,
  roundOff: z.boolean(),
  prefix: z.string().trim().toUpperCase().regex(PREFIX_RE, "prefix"),
  receiptFooter: z.string().trim().max(200).optional(),
});
/** Pick this to have a Walk-in Customers ledger made. */
export const NEW_WALK_IN = "__new";

export async function savePosSettings(ctx: ServiceCtx, raw: z.input<typeof posSettingsInput>) {
  if (!ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("Setting up the counter needs permission to manage settings.");
  const v = posSettingsInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const ledger = async (accountId: string | undefined, test: (a: Ledger) => boolean, problem: string) => {
      if (!accountId) return null;
      const a = await tx.account.findFirst({ where: { id: accountId, workspaceId, isActive: true }, select: { id: true, name: true, type: true, subtype: true, partyType: true, isActive: true, gstin: true, state: true } });
      if (!a || !test(a)) throw badRequest(problem);
      return a.id;
    };
    let partyId: string;
    if (v.partyId === NEW_WALK_IN) {
      const walkIn = await ensureLedger(tx, ctx, "WALK-IN", { name: "Walk-in Customers", type: "ASSET", subtype: "RECEIVABLE", groups: ["Sundry Debtors"], description: "Counter sales to customers who aren't named. Each bill is paid on the spot, so it stays at nil." });
      if (walkIn.partyType !== "DEBTOR") await tx.account.update({ where: { id: walkIn.id }, data: { partyType: "DEBTOR" } });
      partyId = walkIn.id;
    } else {
      partyId = (await ledger(v.partyId, isCustomer, "Choose a customer ledger for walk-in sales."))!;
    }
    const incomeAccountId = await ledger(v.incomeAccountId, (a) => a.type === "INCOME", "Choose an income ledger for sales.");
    const registration = v.registrationId ? await tx.gstRegistration.findFirst({ where: { id: v.registrationId, workspaceId } }) : null;
    if (v.registrationId && !registration) throw badRequest("Choose one of your GST registrations.");
    const taxAccountId = registration ? await ledger(v.taxAccountId, (a) => a.type === "LIABILITY", "Choose the output GST ledger.") : null;
    if (registration && !taxAccountId) throw badRequest("Choose the output GST ledger: bills charge GST under your registration.");
    const money = (accountId: string | undefined, mode: string) => ledger(accountId, isMoneyAccount, `Choose a cash or bank ledger for ${mode} payments.`);
    const [cashAccountId, cardAccountId, upiAccountId] = [await money(v.cashAccountId, "cash"), await money(v.cardAccountId, "card"), await money(v.upiAccountId, "UPI")];
    if (!cashAccountId && !cardAccountId && !upiAccountId) throw badRequest("Choose at least one ledger to take payments into.");
    const godown = v.godownId ? await tx.godown.findFirst({ where: { id: v.godownId, workspaceId, isActive: true, jobWorkerId: null } }) : null;
    if (v.godownId && !godown) throw badRequest("Choose an active godown.");
    const level = v.priceLevelId ? await tx.priceLevel.findFirst({ where: { id: v.priceLevelId, workspaceId, isActive: true } }) : null;
    if (v.priceLevelId && !level) throw badRequest("Choose a price level in use, or none.");
    const before = await tx.posSettings.findUnique({ where: { workspaceId } });
    const roundOffAccountId = v.roundOff
      ? (before?.roundOffAccountId && (await tx.account.findFirst({ where: { id: before.roundOffAccountId, workspaceId, isActive: true } }))?.id) ||
        (await ensureLedger(tx, ctx, "ROUND-OFF", { name: "Round Off", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Paise added or taken off when bills are rounded to the rupee." })).id
      : (before?.roundOffAccountId ?? null);
    const data = {
      partyId, incomeAccountId, taxAccountId, registrationId: registration?.id ?? null, godownId: godown?.id ?? null, priceLevelId: level?.id ?? null,
      cashAccountId, cardAccountId, upiAccountId, roundOff: v.roundOff, roundOffAccountId, prefix: v.prefix, receiptFooter: v.receiptFooter || null,
    };
    const saved = await tx.posSettings.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "POS_SETTINGS", entityId: workspaceId, action: before ? "UPDATED" : "CREATED", before: before ?? undefined, after: saved, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return saved;
  });
}

// ───────────────────────────── Billing ─────────────────────────────

const qty = z.string().trim().regex(/^\d{1,9}(\.\d{1,3})?$/, "quantity").refine((x) => dec(x).gt(0), "quantity");
const amount = z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/, "amount");
export const posSaleInput = z.object({
  requestId: z.string().uuid(),
  /** A named customer; blank bills the walk-in ledger. */
  party: z.string().optional(),
  items: z.array(z.object({
    item: z.string().min(1),
    qty,
    /** Before GST. */
    price: amount.refine((x) => dec(x).gt(0), "price"),
    discount: z.union([z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$|^100(\.0{1,2})?$/, "discount"), z.literal("")]).optional(),
  })).min(1).max(200),
  payments: z.array(z.object({ mode: z.enum(["CASH", "CARD", "UPI"]), amount })).min(1).max(3),
  /** Cash handed over, when it's more than the cash part of the bill. */
  tendered: z.union([amount, z.literal("")]).optional(),
});

export async function posSale(ctx: ServiceCtx, raw: z.input<typeof posSaleInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE") || !ctx.permissions.has("TRANSACTION_POST")) throw forbidden("Billing at the counter needs permission to create and post transactions.");
  const v = posSaleInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const setup = await posSetup(workspaceId);
  if (!setup.settings || setup.problems.length) throw badRequest(`The counter isn't ready: ${setup.problems.join(" ")}`);
  const s = setup.settings;
  const date = todayInTimeZone(ctx.workspace.timeZone);

  return prisma.$transaction(async (tx) => {
    const done = await tx.posBill.findFirst({ where: { workspaceId, transaction: { externalRef: v.requestId } } });
    if (done) return done;

    const customer = await tx.account.findFirst({ where: { id: v.party || s.partyId!, workspaceId, isActive: true } });
    if (!customer || !isCustomer(customer)) throw badRequest("Choose a customer from the list.");
    const items = new Map((await tx.stockItem.findMany({ where: { workspaceId, id: { in: v.items.map((i) => i.item) } } })).map((i) => [i.id, i]));
    const lines = v.items.map((l, n) => {
      const item = items.get(l.item);
      if (!item || !item.isActive) throw badRequest(`Line ${n + 1}: that item isn't on sale any more. Remove it.`);
      if (item.serialNumbers) throw badRequest(`Line ${n + 1}: ${item.name} is kept by serial number. Sell it on an invoice, where you enter each unit's number.`);
      return {
        name: item.name, qty: dec(l.qty).toString(), price: money2(l.price), discount: l.discount ? dec(l.discount).toString() : "",
        hsn: item.hsnCode ?? "", unit: item.unit, gstRate: dec(item.gstRate).toString(), stockItem: item.id, godown: s.godownId ?? undefined,
      };
    });
    const { mode, place } = posGstMode(setup.registration?.gstin, customer);
    const totals = invoiceTotals(lines.map((l) => ({ qty: l.qty, price: l.price, discount: l.discount || "0", gstRate: l.gstRate })), mode);
    const roundOff = s.roundOff ? roundOffFor(totals.total) : new Decimal(0);
    const grand = totals.total.plus(roundOff);
    if (!grand.gt(0)) throw badRequest("The bill comes to nothing. Check the prices and discounts.");

    // The payments must add up to the bill; cash handed over can be more, and the rest is change.
    const paid = v.payments.map((p) => ({ mode: p.mode as PayMode, amount: dec(p.amount) })).filter((p) => p.amount.gt(0));
    if (new Set(paid.map((p) => p.mode)).size !== paid.length) throw badRequest("Enter each way of paying once.");
    const sum = paid.reduce((t, p) => t.plus(p.amount), new Decimal(0));
    if (!sum.eq(dec(money2(grand)))) throw badRequest(`The payments add up to ${money2(sum)}, but the bill is ${money2(grand)}.`);
    for (const p of paid) if (!setup.modes.includes(p.mode)) throw badRequest(`${PAY_MODES[p.mode]} payments aren't set up at the counter.`);
    const cash = paid.find((p) => p.mode === "CASH")?.amount ?? new Decimal(0);
    const tendered = v.tendered ? dec(v.tendered) : null;
    if (tendered && tendered.lt(cash)) throw badRequest(`The cash handed over (${money2(tendered)}) is less than the cash part of the bill (${money2(cash)}).`);

    const invoice = await saveBillIn(tx, ctx, {
      party: customer.id, reference: "", date, due: date, account: s.incomeAccountId!, items: lines, payment: false,
      taxAccount: s.taxAccountId ?? "", gst: mode, rate: "0", registration: setup.registration?.id, place: place ?? "", requestId: v.requestId,
    }, { paidNow: true, series: { kind: "POS", prefix: s.prefix }, roundOff: s.roundOff && s.roundOffAccountId ? { accountId: s.roundOffAccountId, amount: roundOff } : undefined });
    if (invoice.status !== "POSTED") {
      throw conflict("This bill needs approval before it's posted (see approvals in Workspace Settings), so the counter can't take payment for it. Use Invoices and bills instead.");
    }
    const number = invoice.invoiceNumber!;
    const payments = [];
    for (const p of paid) {
      const receipt = await saveBillIn(tx, ctx, {
        party: customer.id, reference: number, date, due: date, account: s[MODE_FIELD[p.mode]]!, payment: true,
        items: [{ name: `${PAY_MODES[p.mode]} at the counter`, qty: "1", price: money2(p.amount) }], taxAccount: "", gst: "none", rate: "0", requestId: randomUUID(),
      });
      if (receipt.status !== "POSTED") throw conflict("A payment needs approval before it's posted, so the counter can't take it. Use Invoices and bills instead.");
      payments.push({ mode: p.mode, accountId: s[MODE_FIELD[p.mode]]!, amount: money2(p.amount), receiptId: receipt.id });
    }
    const bill = await tx.posBill.create({
      data: {
        transactionId: invoice.id, workspaceId, number, date: parseISODate(date), total: money2(grand), roundOff: money2(roundOff), payments,
        tendered: tendered ? money2(tendered) : null, change: tendered ? money2(tendered.minus(cash)) : null,
        createdById: ctx.actor.id!, createdByName: ctx.actor.name,
      },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TRANSACTION", entityId: invoice.id, transactionId: invoice.id, action: "POS_BILL", after: { number, total: money2(grand), roundOff: money2(roundOff), payments, change: bill.change?.toString() ?? null }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return bill;
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** The counter's bills on a day, newest first, with totals by way of paying. Cancelled (reversed) bills don't count. */
export async function posDay(workspaceId: string, date: string) {
  const bills = await prisma.posBill.findMany({
    where: { workspaceId, date: parseISODate(date) },
    include: { transaction: { select: { status: true, partyName: true } } },
    orderBy: { createdAt: "desc" },
  });
  const byMode: Record<PayMode, Decimal> = { CASH: new Decimal(0), CARD: new Decimal(0), UPI: new Decimal(0) };
  let total = new Decimal(0);
  let count = 0;
  const rows = bills.map((b) => {
    const live = b.transaction.status === "POSTED";
    const payments = (b.payments as { mode: PayMode; amount: string }[]) ?? [];
    if (live) {
      count++;
      total = total.plus(dec(b.total));
      for (const p of payments) byMode[p.mode] = byMode[p.mode].plus(dec(p.amount));
    }
    return { id: b.transactionId, number: b.number, at: b.createdAt, total: money2(b.total), payments, customer: b.transaction.partyName, status: b.transaction.status, by: b.createdByName };
  });
  return { date, rows, count, total: money2(total), byMode: Object.fromEntries(Object.entries(byMode).map(([k, v]) => [k, money2(v)])) as Record<PayMode, string> };
}

/**
 * Cancels a counter bill made by mistake: its payments and its invoice are
 * reversed together, so the stock comes back and the money leaves the till.
 */
export async function cancelPosBill(ctx: ServiceCtx, transactionId: string, reason: string) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Cancelling a counter bill needs permission to reverse transactions.");
  if (!reason.trim()) throw badRequest("Say why the bill is being cancelled.");
  const workspaceId = ctx.workspace.id;
  const date = todayInTimeZone(ctx.workspace.timeZone);
  return prisma.$transaction(async (tx) => {
    const bill = await tx.posBill.findFirst({ where: { workspaceId, transactionId }, include: { transaction: { select: { status: true } } } });
    if (!bill) throw badRequest("That isn't a counter bill.");
    if (bill.transaction.status !== "POSTED") throw conflict(`Bill ${bill.number} is already cancelled.`);
    const why = `Counter bill ${bill.number} cancelled: ${reason.trim()}`;
    for (const p of (bill.payments as { receiptId: string }[]) ?? []) {
      const receipt = await tx.transaction.findFirst({ where: { id: p.receiptId, workspaceId }, select: { status: true } });
      if (receipt?.status === "POSTED") await reverseTransactionIn(tx, ctx, p.receiptId, why, date);
    }
    const done = await reverseTransactionIn(tx, ctx, transactionId, why, date);
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "TRANSACTION", entityId: transactionId, transactionId, action: "POS_BILL_CANCELLED", reason: reason.trim(), after: { number: bill.number, total: money2(bill.total) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return { number: bill.number, status: done.status };
  }, { maxWait: 10_000, timeout: 30_000 });
}
