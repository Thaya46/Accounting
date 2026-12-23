/**
 * Paying GST and filing GSTR-3B: challans (PMT-06) into the electronic cash ledger, working out a return
 * (output tax, table 4 credit, rule 42 and rule 37 reversals, the set-off, interest and late fee), filing it
 * (a reversal journal at the period end and a set-off journal on the filing day), and cancelling the latest one.
 */
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { createTransaction, needsApproval, reverseTransactionIn, type ServiceCtx } from "./transactions";
import { ensureLedger } from "./system-ledgers";
import { isMoneyAccount } from "./account-roles";
import { gstr1Output, itcBetween } from "./gst-register";
import { gstr3bTable4, type Table4 } from "./gstr1";
import {
  addHeads, CIN_RE, CPIN_RE, HEADS, headsOf, lateFee, lateInterest, MINORS, MONTH_RE, periodBounds, periodLabel, periodMonths, previousPeriod,
  QUARTER_RE, quarterOfMonth, returnDueDate, rule37Back, rule37Day, rule37Share, rule42, setOff, subHeads, sumHeads, textHeads, zeroHeads,
  type Head, type Heads, type Minor,
} from "./gst-setoff";

const LIVE = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] as const;
const AMOUNT_RE = /^\d{1,13}(\.\d{1,2})?$/;
const amount = z.string().trim().transform((v) => v.replace(/,/g, "")).refine((v) => v === "" || AMOUNT_RE.test(v), "Enter an amount such as 1500.00");
const headAmounts = z.object({ igst: amount, cgst: amount, sgst: amount, cess: amount }).partial();
const toHeads = (v: Partial<Record<Head, string>> | undefined | null) => headsOf(Object.fromEntries(HEADS.map((h) => [h, v?.[h] || "0"])));
const max0 = (d: Decimal) => (d.lt(0) ? dec(0) : d);
const clamp = (h: Heads): Heads => ({ igst: max0(h.igst), cgst: max0(h.cgst), sgst: max0(h.sgst), cess: max0(h.cess) });

// ───────────────────────────── Ledgers the app posts to ─────────────────────────────

const cashLedger = (tx: Tx, ctx: ServiceCtx) =>
  ensureLedger(tx, ctx, "GST-CASH", { name: "GST Electronic Cash Ledger", type: "ASSET", subtype: "CURRENT_ASSET", groups: ["Loans & Advances (Asset)", "Current Assets"], description: "GST paid with challans (PMT-06) and not yet used: tax, interest and fees are paid from it when GSTR-3B is filed." });
const heldLedger = (tx: Tx, ctx: ServiceCtx) =>
  ensureLedger(tx, ctx, "GST-ITC-R37", { name: "Input Credit Held: Unpaid Suppliers", type: "ASSET", subtype: "CURRENT_ASSET", groups: ["Loans & Advances (Asset)", "Current Assets"], description: "Input credit reversed under rule 37 because the supplier wasn't paid within 180 days. It comes back when they are paid." });
const reversedLedger = (tx: Tx, ctx: ServiceCtx) =>
  ensureLedger(tx, ctx, "GST-ITC-REV", { name: "Input Credit Reversed", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Input credit given up under rule 42: the share of common credit used for exempt sales." });
const interestLedger = (tx: Tx, ctx: ServiceCtx) =>
  ensureLedger(tx, ctx, "GST-INTEREST", { name: "Interest on GST", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Interest paid on GST paid late (section 50)." });
const feeLedger = (tx: Tx, ctx: ServiceCtx) =>
  ensureLedger(tx, ctx, "GST-LATE-FEE", { name: "GST Late Fee", type: "EXPENSE", subtype: null, groups: ["Indirect Expenses"], description: "Late fee for filing GST returns after the due date (section 47)." });

type Line = { accountId: string; debit: string; credit: string; description: string };
const line = (accountId: string, debit: boolean, value: Decimal, description: string): Line => ({ accountId, debit: debit ? money2(value) : "0", credit: debit ? "0" : money2(value), description });

async function lockRegistration(tx: Tx, workspaceId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM gst_registrations WHERE id=${id} AND "workspaceId"=${workspaceId} FOR UPDATE`;
  const reg = await tx.gstRegistration.findFirst({ where: { id, workspaceId } });
  if (!reg) throw notFound("GST registration not found");
  return reg;
}

// ───────────────────────────── Challans and the cash ledger ─────────────────────────────

type ChallanAmounts = Record<Head, Record<Minor, string>>;
const challanAmounts = (raw: unknown): ChallanAmounts => {
  const v = (raw ?? {}) as Partial<Record<Head, Partial<Record<Minor, string>>>>;
  return Object.fromEntries(HEADS.map((h) => [h, Object.fromEntries(MINORS.map((m) => [m, v[h]?.[m] ?? "0.00"]))])) as ChallanAmounts;
};
const challanHeads = (a: ChallanAmounts): Heads => headsOf(Object.fromEntries(HEADS.map((h) => [h, MINORS.reduce((s, m) => s.plus(dec(a[h][m])), dec(0))])));

type Figures = ReturnFigures;
const figuresOf = (raw: unknown) => raw as Figures;

/** What the cash ledger holds per head: posted challans, less what filed returns paid from it. */
export async function cashBalance(db: Tx | typeof prisma, workspaceId: string, registrationId: string): Promise<Heads> {
  const [challans, returns] = await Promise.all([
    db.gstChallan.findMany({ where: { workspaceId, registrationId }, select: { amounts: true, transactionId: true } }),
    db.gstReturn.findMany({ where: { workspaceId, registrationId, status: "FILED" }, select: { figures: true } }),
  ]);
  const posted = new Set((await db.transaction.findMany({ where: { id: { in: challans.map((c) => c.transactionId) }, status: "POSTED" }, select: { id: true } })).map((t) => t.id));
  const paidIn = addHeads(...challans.filter((c) => posted.has(c.transactionId)).map((c) => challanHeads(challanAmounts(c.amounts))));
  const paidOut = addHeads(...returns.map((r) => headsOf(figuresOf(r.figures).cashUsed)));
  return subHeads(paidIn, paidOut);
}

const challanInput = z.object({
  registration: z.string().min(1, "Choose the GSTIN"),
  cpin: z.string().trim().refine((v) => CPIN_RE.test(v), "The CPIN is the 14-digit number on the challan"),
  cin: z.string().trim().toUpperCase().refine((v) => v === "" || CIN_RE.test(v), "The CIN is the CPIN followed by the bank's code, 17 characters"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date it was paid"),
  account: z.string().min(1, "Choose the bank account it was paid from"),
  amounts: z.partialRecord(z.enum(HEADS), z.partialRecord(z.enum(MINORS), amount).optional()),
  requestId: z.string().min(8).max(64),
});

/** A challan paid on the portal: Dr GST cash ledger, Cr bank. */
export async function recordGstChallan(ctx: ServiceCtx, raw: z.input<typeof challanInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Recording a GST payment needs permission to create transactions.");
  const v = challanInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  if (v.date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("A challan can't be dated in the future.");
  const amounts = challanAmounts(Object.fromEntries(HEADS.map((h) => [h, Object.fromEntries(MINORS.map((m) => [m, money2(dec(v.amounts[h]?.[m] || "0"))]))])));
  const total = sumHeads(challanHeads(amounts));
  if (!total.gt(0)) throw badRequest("Enter what the challan paid under at least one head.");
  return prisma.$transaction(async (tx) => {
    const existing = await tx.gstChallan.findUnique({ where: { requestId: v.requestId } });
    if (existing) {
      if (existing.workspaceId !== workspaceId) throw conflict("Reload the page and try again.");
      return existing;
    }
    const reg = await lockRegistration(tx, workspaceId, v.registration);
    const same = await tx.gstChallan.findMany({ where: { workspaceId, registrationId: reg.id, cpin: v.cpin }, select: { transactionId: true } });
    if (same.length && (await tx.transaction.count({ where: { id: { in: same.map((s) => s.transactionId) }, status: { in: [...LIVE] } } }))) throw conflict(`Challan ${v.cpin} is already recorded.`);
    const bank = await tx.account.findFirst({ where: { id: v.account, workspaceId, isActive: true } });
    if (!bank || !isMoneyAccount(bank)) throw badRequest("Choose the bank account the challan was paid from.");
    const cash = await cashLedger(tx, ctx);
    const parts = HEADS.filter((h) => challanHeads(amounts)[h].gt(0)).map((h) => `${h.toUpperCase()} ${money2(challanHeads(amounts)[h])}`).join(", ");
    const txn = await createTransaction(
      ctx,
      { type: "JOURNAL", date: v.date, description: `GST challan ${v.cpin} · ${reg.gstin} · ${parts}`, reference: v.cin || v.cpin, lines: [line(cash.id, true, total, `CPIN ${v.cpin}`), line(bank.id, false, total, `GST challan ${v.cpin}`)] },
      { db: tx, source: "MANUAL", intent: ctx.permissions.has("TRANSACTION_POST") && !needsApproval(ctx, money2(total)) ? "post" : "submit", extra: { externalRef: v.requestId, voucherType: "PAYMENT", gstRegistrationId: reg.id } },
    );
    const challan = await tx.gstChallan.create({
      data: { workspaceId, registrationId: reg.id, transactionId: txn.id, cpin: v.cpin, cin: v.cin || null, date: parseISODate(v.date), amounts, total: money2(total), requestId: v.requestId, createdById: ctx.actor.id, createdByName: ctx.actor.name },
    });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GST_CHALLAN", entityId: challan.id, transactionId: txn.id, action: "CREATED", after: challan, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return challan;
  }, { maxWait: 10_000, timeout: 30_000 });
}

/** Cancels a challan recorded by mistake, as long as filed returns haven't used its money. */
export async function cancelGstChallan(ctx: ServiceCtx, id: string, reason: string) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Missing permission: TRANSACTION_REVERSE");
  const why = reason.trim();
  if (!why) throw badRequest("Give a reason for cancelling.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const challan = await tx.gstChallan.findFirst({ where: { id, workspaceId } });
    if (!challan) throw notFound("Challan not found");
    await lockRegistration(tx, workspaceId, challan.registrationId);
    const t = await tx.transaction.findFirst({ where: { id: challan.transactionId, workspaceId } });
    if (!t || t.status === "REVERSED" || t.status === "REJECTED") throw conflict("This challan is already cancelled.");
    if (t.status === "POSTED") {
      const left = subHeads(await cashBalance(tx, workspaceId, challan.registrationId), challanHeads(challanAmounts(challan.amounts)));
      const short = HEADS.find((h) => left[h].lt(0));
      if (short) throw conflict(`Filed returns already used this money (${short.toUpperCase()}). Cancel those returns first.`);
      await reverseTransactionIn(tx, ctx, t.id, `GST challan cancelled: ${why}`, isoDate(t.date));
    } else {
      await tx.transaction.update({ where: { id: t.id }, data: { status: "REJECTED", updatedById: ctx.actor.id, updatedByName: ctx.actor.name } });
    }
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GST_CHALLAN", entityId: challan.id, transactionId: t.id, action: "CANCELLED", reason: why, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  }, { maxWait: 10_000, timeout: 30_000 });
}

export type ChallanRow = { id: string; cpin: string; cin: string | null; date: string; total: string; heads: Heads<string>; status: string; transactionId: string; number: number; createdByName: string };
export async function listChallans(workspaceId: string, registrationId: string): Promise<ChallanRow[]> {
  const rows = await prisma.gstChallan.findMany({ where: { workspaceId, registrationId }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 100 });
  const txns = new Map((await prisma.transaction.findMany({ where: { id: { in: rows.map((r) => r.transactionId) } }, select: { id: true, status: true, number: true } })).map((t) => [t.id, t]));
  return rows.map((r) => ({
    id: r.id, cpin: r.cpin, cin: r.cin, date: isoDate(r.date), total: money2(r.total), heads: textHeads(challanHeads(challanAmounts(r.amounts))),
    status: txns.get(r.transactionId)?.status ?? "REJECTED", transactionId: r.transactionId, number: txns.get(r.transactionId)?.number ?? 0, createdByName: r.createdByName,
  }));
}

// ───────────────────────────── Working out a return ─────────────────────────────

export type Rule37Row = { transactionId: string; number: string; party: string; date: string; owed: string; unpaid: string; itc: Heads<string>; reverse: Heads<string> };
export type ReclaimRow = { transactionId: string; number: string; party: string; date: string; unpaidThen: string; unpaidNow: string; back: Heads<string> };
export type ReturnFigures = {
  period: string; dueDate: string; filedOn: string;
  output: Heads<string>; reverseCharge: Heads<string>;
  turnover: { taxable: string; zeroRated: string; exempt: string; total: string };
  rule42: { common: Heads<string>; exempt: string; total: string; nonBusiness: boolean; ratio: string; reverse: Heads<string> };
  /** Rule 42(2): the year before worked out again as a whole, in a return from April to September after it. */
  rule42Year?: Rule42Year | null;
  rule37: Rule37Row[]; reclaims: ReclaimRow[];
  table4: Table4;
  opening: Heads<string>; openingEntered: boolean;
  /** Credit for the set-off: opening plus 4C. A head below zero is paid in cash. */
  credit: Heads<string>;
  used: Record<Head, Heads<string>>; creditUsed: Heads<string>; cashTax: Heads<string>; closing: Heads<string>;
  interest: Heads<string>; fee: Heads<string>; cashUsed: Heads<string>;
  /** Reversals exceeding the credit: paid in cash and put back into the input ledger. */
  shortfall: Heads<string>;
  ledgers: { output: string | null; input: string | null };
};

export type Rule42Year = {
  /** "2025-26" */
  year: string;
  common: Heads<string>; exempt: string; total: string; ratio: string; nonBusiness: boolean;
  /** Months of the year with no GSTR-3B filed in BIZACC, whose turnover came from the books. */
  fromBooks: number;
  /** What the year's figures call for, what the year's returns reversed, and the difference (more to reverse, or below zero, to claim back). */
  annual: Heads<string>; reversed: Heads<string>; difference: Heads<string>;
  /** Interest on a shortfall (section 50(1)), from 1 April after the year to the filing date. */
  interest: Heads<string>;
  /** Left out when it was done outside BIZACC. */
  included: boolean;
};

export type ReturnDraft = {
  registration: { id: string; gstin: string; legalName: string; frequency: string; composition: boolean };
  period: string; label: string; dueDate: string; filedOn: string;
  previous: { period: string; label: string } | null;
  filed: { id: string; filedOn: string; arn: string | null } | null;
  /** Why this period can't be filed now, if it can't. */
  blocked: string | null;
  figures: ReturnFigures;
  cashBalance: Heads<string>; cashShort: Heads<string>;
  ledgerOptions: { output: { id: string; name: string; uses: number }[]; input: { id: string; name: string; uses: number }[] };
};

export const returnInput = z.object({
  registration: z.string().min(1),
  period: z.string().refine((p) => MONTH_RE.test(p) || QUARTER_RE.test(p), "Choose a month or a quarter"),
  filedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the filing date"),
  opening: headAmounts.optional(),
  exempt: amount.optional(),
  total: amount.optional(),
  nonBusiness: z.boolean().optional(),
  /** "skip": leave the rule 42 year-end recalculation out (done outside BIZACC). */
  rule42Year: z.enum(["include", "skip"]).optional(),
  /** Last year's aggregate turnover, for the late-fee cap. Empty: the highest cap. */
  turnover: amount.optional(),
  interest: headAmounts.optional(),
  fee: headAmounts.optional(),
  outputLedger: z.string().optional(),
  inputLedger: z.string().optional(),
});
export type ReturnInput = z.input<typeof returnInput>;

/** Periods a registration files for, most recent first: the last 15 months, or the last 6 quarters. */
export function recentPeriods(frequency: string, today: string): string[] {
  const out: string[] = [];
  let p = frequency === "QUARTERLY" ? quarterOfMonth(today.slice(0, 7)) : today.slice(0, 7);
  for (let i = 0; i < (frequency === "QUARTERLY" ? 6 : 15); i++, p = previousPeriod(p)) out.push(p);
  return out;
}

/** What a bill still owed its supplier on a day: the amount booked to them, less payments and debit notes against it by then. */
async function unpaidOn(db: Tx | typeof prisma, workspaceId: string, bills: { id: string }[], asOf: Date) {
  const own = await db.billAllocation.findMany({ where: { workspaceId, transactionId: { in: bills.map((b) => b.id) }, type: "NEW_REF" }, select: { transactionId: true, accountId: true, refNo: true, amount: true } });
  const paid = own.length
    ? await db.billAllocation.findMany({
        where: { workspaceId, type: "AGST_REF", OR: own.map((o) => ({ accountId: o.accountId, refNo: o.refNo })), transaction: { date: { lte: asOf }, OR: [{ status: "POSTED" }, { status: "REVERSED", reversalEntry: { date: { gt: asOf } } }] } },
        select: { accountId: true, refNo: true, amount: true },
      })
    : [];
  const out = new Map<string, { owed: Decimal; unpaid: Decimal }>();
  for (const o of own) {
    const p = paid.filter((x) => x.accountId === o.accountId && x.refNo === o.refNo).reduce((s, x) => s.plus(x.amount), dec(0));
    out.set(o.transactionId!, { owed: dec(o.amount), unpaid: max0(dec(o.amount).minus(p)) });
  }
  return out;
}

const billHeads = (t: { igstAmount: unknown; cgstAmount: unknown; sgstAmount: unknown }) => headsOf({ igst: String(t.igstAmount ?? 0), cgst: String(t.cgstAmount ?? 0), sgst: String(t.sgstAmount ?? 0) });

/** Works out a GSTR-3B: what is owed, the credit, reversals, set-off, cash, interest and fee. Nothing is saved. */
export async function draftReturn(ctx: ServiceCtx, raw: ReturnInput, db: Tx | typeof prisma = prisma): Promise<ReturnDraft> {
  const v = returnInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const reg = await db.gstRegistration.findFirst({ where: { id: v.registration, workspaceId } });
  if (!reg) throw notFound("GST registration not found");
  const composition = reg.scheme !== "REGULAR";
  const quarterly = reg.returnFrequency === "QUARTERLY";
  const bounds = periodBounds(v.period);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const months = periodMonths(v.period);
  const dueDate = returnDueDate(v.period, reg.gstin);
  const start = parseISODate(bounds.from), end = parseISODate(bounds.to), last = parseISODate(bounds.last);

  // Returns go in order: each one starts the day after the last one filed ended.
  const filedReturns = await db.gstReturn.findMany({ where: { workspaceId, registrationId: reg.id, status: "FILED" }, select: { id: true, period: true, filedOn: true, arn: true, figures: true } });
  filedReturns.sort((a, b) => periodBounds(b.period).to.localeCompare(periodBounds(a.period).to));
  const latest = filedReturns[0] ?? null;
  const filed = filedReturns.find((r) => r.period === v.period) ?? null;
  let blocked: string | null = null;
  if (composition) blocked = "This GSTIN is under the composition scheme: it pays tax with CMP-08, not GSTR-3B.";
  else if (quarterly !== QUARTER_RE.test(v.period)) blocked = quarterly ? "This GSTIN files quarterly (QRMP): choose a quarter." : "This GSTIN files monthly: choose a month.";
  else if (filed) blocked = `The return for ${periodLabel(v.period)} was filed on ${isoDate(filed.filedOn)}.`;
  else if (latest && bounds.from < periodBounds(latest.period).to) blocked = `Returns are filed in order, and ${periodLabel(latest.period)} is already filed: ${periodLabel(v.period)} can't come after it.`;
  else if (latest && bounds.from > periodBounds(latest.period).to) blocked = `File the returns after ${periodLabel(latest.period)} in order: the next one starts on ${periodBounds(latest.period).to}.`;
  else if (bounds.to > today) blocked = `${periodLabel(v.period)} isn't over yet.`;
  else if (v.filedOn < bounds.to) blocked = "The filing date must be after the period ends.";
  else if (v.filedOn > today) blocked = "The filing date can't be in the future.";

  // A filed period shows what it was filed with, not a fresh working.
  if (filed && !composition) {
    const before = filedReturns.find((r) => periodBounds(r.period).to <= bounds.from) ?? null;
    const figures = figuresOf(filed.figures) as ReturnFigures;
    return {
      registration: { id: reg.id, gstin: reg.gstin, legalName: reg.legalName, frequency: reg.returnFrequency, composition },
      period: v.period, label: periodLabel(v.period), dueDate, filedOn: isoDate(filed.filedOn),
      previous: before ? { period: before.period, label: periodLabel(before.period) } : null,
      filed: { id: filed.id, filedOn: isoDate(filed.filedOn), arn: filed.arn },
      blocked,
      figures,
      cashBalance: textHeads(await cashBalance(db, workspaceId, reg.id)), cashShort: textHeads(zeroHeads()),
      ledgerOptions: { output: [], input: [] },
    };
  }

  // Output tax and turnover, month by month (as filed in GSTR-1, once it is, with any amendments it carried); input credit over the whole period.
  const reports = await Promise.all(months.map((m) => gstr1Output(workspaceId, reg.id, m)));
  let output = zeroHeads();
  const turn = { taxable: dec(0), zero: dec(0), exempt: dec(0) };
  for (const s of reports) {
    if (!s) continue;
    output = addHeads(output, headsOf(Object.fromEntries(s.heads.map((x) => [x.head, x.output]))));
    turn.taxable = turn.taxable.plus(dec(s.taxable));
    turn.zero = turn.zero.plus(dec(s.zeroRated.taxable));
    turn.exempt = turn.exempt.plus(dec(s.nil));
  }
  const itc = await itcBetween(workspaceId, reg.id, start, end);
  const reverseCharge = clamp(headsOf(itc.rcm ?? {}));

  // Rule 42: the exempt share of common credit.
  const common = headsOf(itc.common ?? {});
  const exempt = v.exempt ? dec(v.exempt) : turn.exempt;
  const total = v.total ? dec(v.total) : turn.taxable.plus(turn.zero).plus(turn.exempt);
  const r42 = rule42(common, exempt, total, Boolean(v.nonBusiness));
  const year = await rule42YearEnd(db, workspaceId, reg.id, v.period, filedReturns, v.filedOn, v.rule42Year !== "skip");
  const yearUp = year?.included ? clamp(headsOf(year.difference)) : zeroHeads();
  const yearBack = year?.included ? clamp(subHeads(zeroHeads(), headsOf(year.difference))) : zeroHeads();

  // Rule 37: bills whose 181st day falls in this period and that are still unpaid at its end.
  const bills = await db.transaction.findMany({
    where: {
      workspaceId, gstRegistrationId: reg.id, status: "POSTED", voucherType: "PURCHASE", reverseCharge: false, itcUse: { in: ["ELIGIBLE", "COMMON"] }, currency: "INR",
      OR: [
        { invoiceDate: { gte: parseISODate(addIso(bounds.from, -181)), lt: parseISODate(addIso(bounds.to, -181)) } },
        { invoiceDate: null, date: { gte: parseISODate(addIso(bounds.from, -181)), lt: parseISODate(addIso(bounds.to, -181)) } },
      ],
    },
    select: { id: true, invoiceNumber: true, reference: true, number: true, invoiceDate: true, date: true, igstAmount: true, cgstAmount: true, sgstAmount: true, partyLedger: { select: { name: true } } },
  });
  const unpaidNow = await unpaidOn(db, workspaceId, bills, last);
  const rule37: Rule37Row[] = [];
  for (const b of bills) {
    const day = isoDate(b.invoiceDate ?? b.date);
    if (rule37Day(day) < bounds.from || rule37Day(day) >= bounds.to) continue;
    const u = unpaidNow.get(b.id);
    if (!u || !u.unpaid.gt(0)) continue;
    const credit = billHeads(b);
    const reverse = rule37Share(credit, u.unpaid, u.owed);
    if (!sumHeads(reverse).gt(0)) continue;
    rule37.push({ transactionId: b.id, number: b.invoiceNumber ?? b.reference ?? String(b.number), party: b.partyLedger?.name ?? "", date: day, owed: money2(u.owed), unpaid: money2(u.unpaid), itc: textHeads(credit), reverse: textHeads(reverse) });
  }

  // Credit reversed under rule 37 earlier comes back as the supplier is paid.
  const filedIds = filedReturns.map((r) => r.id);
  const earlier = filedIds.length ? await db.gstItcReversal.findMany({ where: { workspaceId, returnId: { in: filedIds }, rule: { in: ["R37", "R37_BACK"] } } }) : [];
  const held = earlier.filter((r) => r.rule === "R37" && r.transactionId);
  const heldBills = held.length ? await db.transaction.findMany({ where: { id: { in: held.map((r) => r.transactionId!) }, workspaceId }, select: { id: true, invoiceNumber: true, reference: true, number: true, invoiceDate: true, date: true, status: true, partyLedger: { select: { name: true } } } }) : [];
  const nowUnpaid = await unpaidOn(db, workspaceId, heldBills.filter((b) => b.status === "POSTED"), last);
  const reclaims: ReclaimRow[] = [];
  for (const r of held) {
    const b = heldBills.find((x) => x.id === r.transactionId);
    const reversed = headsOf({ igst: r.igst.toString(), cgst: r.cgst.toString(), sgst: r.sgst.toString(), cess: r.cess.toString() });
    const back = addHeads(...earlier.filter((x) => x.rule === "R37_BACK" && x.transactionId === r.transactionId).map((x) => headsOf({ igst: x.igst.toString(), cgst: x.cgst.toString(), sgst: x.sgst.toString(), cess: x.cess.toString() })));
    // A bill cancelled since counts as settled: its credit came off with it.
    const now = b?.status === "POSTED" ? (nowUnpaid.get(b.id)?.unpaid ?? dec(0)) : null;
    if (now === null) continue;
    const due = rule37Back(reversed, dec(r.unpaid ?? 0), now, back);
    if (!sumHeads(due).gt(0)) continue;
    reclaims.push({ transactionId: r.transactionId!, number: b?.invoiceNumber ?? b?.reference ?? String(b?.number ?? ""), party: b?.partyLedger?.name ?? "", date: b ? isoDate(b.invoiceDate ?? b.date) : "", unpaidThen: money2(dec(r.unpaid ?? 0)), unpaidNow: money2(now), back: textHeads(due) });
  }

  const sum37 = addHeads(...rule37.map((r) => headsOf(r.reverse)));
  const sumBack = addHeads(...reclaims.map((r) => headsOf(r.back)));
  const table4 = gstr3bTable4(itc, { rule42: textHeads(addHeads(r42.reverse, yearUp)), rule37: textHeads(sum37), reclaimed: textHeads(sumBack), otherCredit: textHeads(yearBack) });

  // Credit brought in: the last return's closing balance, or what the portal showed before BIZACC (the first return).
  const openingEntered = !latest;
  const opening = latest ? headsOf(figuresOf(latest.figures).closing) : toHeads(v.opening);
  const available = addHeads(opening, headsOf(table4.c));
  const shortfall = clamp({ igst: available.igst.neg(), cgst: available.cgst.neg(), sgst: available.sgst.neg(), cess: available.cess.neg() });
  const credit = clamp(available);
  const liability = addHeads(clamp(output), shortfall);
  const so = setOff(liability, reverseCharge, credit);

  const filedOn = v.filedOn;
  const interest = v.interest
    ? toHeads(v.interest)
    : addHeads(headsOf(Object.fromEntries(HEADS.map((h) => [h, lateInterest(so.cash[h], dueDate, filedOn)]))), year?.included ? headsOf(year.interest) : zeroHeads());
  const nil = !clamp(output).cgst.plus(reverseCharge.cgst).gt(0);
  const perAct = lateFee(dueDate, filedOn, nil, v.turnover ? dec(v.turnover) : null);
  const fee = v.fee ? toHeads(v.fee) : headsOf({ cgst: perAct, sgst: perAct });
  const cashUsed = addHeads(so.cash, interest, fee);

  const balance = await cashBalance(db, workspaceId, reg.id);
  const cashShort = clamp(subHeads(cashUsed, balance));

  // GST ledgers the period's invoices and bills used, most used first.
  const usage = await db.$queryRaw<{ id: string; name: string; type: string; uses: number }[]>(Prisma.sql`SELECT a.id,a.name,a.type::text AS type,count(*)::int AS uses
    FROM journal_lines l JOIN transactions t ON t."journalEntryId"=l."journalEntryId" JOIN accounts a ON a.id=l."accountId"
    WHERE t."workspaceId"=${workspaceId} AND t.status='POSTED' AND t."gstRegistrationId"=${reg.id} AND t."voucherType" IN ('SALES','PURCHASE','CREDIT_NOTE','DEBIT_NOTE')
      AND coalesce(t."invoiceDate",t.date)>=${start} AND coalesce(t."invoiceDate",t.date)<${end} AND a.subtype='TAX' AND a.code IS DISTINCT FROM 'GST-RCM'
      AND ((a.type='LIABILITY' AND t."voucherType" IN ('SALES','CREDIT_NOTE')) OR (a.type='ASSET' AND t."voucherType" IN ('PURCHASE','DEBIT_NOTE')))
    GROUP BY 1,2,3 ORDER BY uses DESC`);
  const all = await db.account.findMany({ where: { workspaceId, isActive: true, subtype: "TAX", type: { in: ["LIABILITY", "ASSET"] }, NOT: { code: { in: ["GST-RCM", "CMP-PAYABLE", "TDS-PAYABLE", "TCS-PAYABLE", "PT-PAYABLE", "TDS-SALARY"] } } }, select: { id: true, name: true, type: true }, orderBy: { name: "asc" } });
  const options = (type: string) => {
    const used = usage.filter((u) => u.type === type).map((u) => ({ id: u.id, name: u.name, uses: u.uses }));
    return [...used, ...all.filter((a) => a.type === type && !used.some((u) => u.id === a.id)).map((a) => ({ id: a.id, name: a.name, uses: 0 }))];
  };
  const ledgerOptions = { output: options("LIABILITY"), input: options("ASSET") };

  return {
    registration: { id: reg.id, gstin: reg.gstin, legalName: reg.legalName, frequency: reg.returnFrequency, composition },
    period: v.period, label: periodLabel(v.period), dueDate, filedOn,
    previous: latest ? { period: latest.period, label: periodLabel(latest.period) } : null,
    filed: filed ? { id: filed.id, filedOn: isoDate(filed.filedOn), arn: filed.arn } : null,
    blocked,
    figures: {
      period: v.period, dueDate, filedOn,
      output: textHeads(output), reverseCharge: textHeads(reverseCharge),
      turnover: { taxable: money2(turn.taxable), zeroRated: money2(turn.zero), exempt: money2(exempt), total: money2(total) },
      rule42: { common: textHeads(common), exempt: money2(exempt), total: money2(total), nonBusiness: Boolean(v.nonBusiness), ratio: r42.ratio.toFixed(4), reverse: textHeads(r42.reverse) },
      rule42Year: year,
      rule37, reclaims, table4,
      opening: textHeads(opening), openingEntered,
      credit: textHeads(credit),
      used: Object.fromEntries(HEADS.map((h) => [h, textHeads(so.used[h])])) as Record<Head, Heads<string>>,
      creditUsed: textHeads(so.creditUsed), cashTax: textHeads(so.cash), closing: textHeads(so.closing),
      interest: textHeads(interest), fee: textHeads(fee), cashUsed: textHeads(cashUsed), shortfall: textHeads(shortfall),
      ledgers: { output: v.outputLedger || ledgerOptions.output[0]?.id || null, input: v.inputLedger || ledgerOptions.input[0]?.id || null },
    },
    cashBalance: textHeads(balance), cashShort: textHeads(cashShort),
    ledgerOptions,
  };
}

/**
 * Rule 42(2): after the year ends, the exempt share of the year's common credit is worked out on the whole year's
 * turnover and set against what the year's returns reversed. Any shortfall is reversed (4B(1)) with interest from
 * 1 April; any excess is claimed back (4A(5)). It goes in a return from April to September after the year, once.
 */
async function rule42YearEnd(db: Tx | typeof prisma, workspaceId: string, regId: string, period: string, filedReturns: { id: string; period: string; figures: unknown }[], filedOn: string, include: boolean): Promise<Rule42Year | null> {
  const from = periodBounds(period).from;
  const month = Number(from.slice(5, 7));
  if (month < 4 || month > 9) return null;
  const fy = Number(from.slice(0, 4)) - 1;
  const yearStart = `${fy}-04-01`, yearEnd = `${fy + 1}-04-01`, windowEnd = `${fy + 1}-10-01`;
  const within = (p: string, a: string, b: string) => periodBounds(p).from >= a && periodBounds(p).to <= b;
  const after = filedReturns.filter((r) => within(r.period, yearEnd, windowEnd));
  if (after.length && (await db.gstItcReversal.count({ where: { workspaceId, returnId: { in: after.map((r) => r.id) }, rule: "R42Y" } }))) return null;
  const inYear = filedReturns.filter((r) => within(r.period, yearStart, yearEnd));
  const itc = await itcBetween(workspaceId, regId, parseISODate(yearStart), parseISODate(yearEnd));
  const common = headsOf(itc.common ?? {});
  const rows = inYear.length ? await db.gstItcReversal.findMany({ where: { workspaceId, returnId: { in: inYear.map((r) => r.id) }, rule: "R42" } }) : [];
  const reversed = addHeads(...rows.map((r) => headsOf({ igst: r.igst.toString(), cgst: r.cgst.toString(), sgst: r.sgst.toString(), cess: r.cess.toString() })));
  if (!sumHeads(common).gt(0) && !sumHeads(reversed).gt(0)) return null;
  // The year's turnover: as filed in its returns, and from the books for months without one.
  let exempt = dec(0), total = dec(0), nonBusiness = false;
  const covered = new Set<string>();
  for (const r of inYear) {
    const f = figuresOf(r.figures) as ReturnFigures;
    exempt = exempt.plus(dec(f.turnover.exempt));
    total = total.plus(dec(f.turnover.total));
    nonBusiness ||= Boolean(f.rule42?.nonBusiness);
    for (const m of periodMonths(r.period)) covered.add(m);
  }
  const missing = Array.from({ length: 12 }, (_, i) => { const m = ((i + 3) % 12) + 1; return `${m >= 4 ? fy : fy + 1}-${String(m).padStart(2, "0")}`; }).filter((m) => !covered.has(m));
  for (const s of await Promise.all(missing.map((m) => gstr1Output(workspaceId, regId, m)))) {
    if (!s) continue;
    exempt = exempt.plus(dec(s.nil));
    total = total.plus(dec(s.taxable)).plus(dec(s.zeroRated.taxable)).plus(dec(s.nil));
  }
  const annual = rule42(common, exempt, total, nonBusiness);
  const difference = subHeads(annual.reverse, reversed);
  const interest = headsOf(Object.fromEntries(HEADS.map((h) => [h, lateInterest(clamp(difference)[h], `${fy + 1}-03-31`, filedOn)])));
  return {
    year: `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`,
    common: textHeads(common), exempt: money2(exempt), total: money2(total), ratio: annual.ratio.toFixed(4), nonBusiness, fromBooks: missing.length,
    annual: textHeads(annual.reverse), reversed: textHeads(reversed), difference: textHeads(difference), interest: textHeads(interest), included: include,
  };
}

const addIso = (iso: string, days: number) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

// ───────────────────────────── Filing and cancelling ─────────────────────────────

const fileInput = returnInput.extend({
  arn: z.string().trim().toUpperCase().refine((v) => v === "" || /^[A-Z]{2}[0-9A-Z]{13}$/.test(v), "The ARN is 15 characters, like AA331226123456X"),
  requestId: z.string().min(8).max(64),
});

/** Files a GSTR-3B in the books: the period-end reversals, then the set-off on the filing day. */
export async function fileReturn(ctx: ServiceCtx, raw: z.input<typeof fileInput>) {
  if (!ctx.permissions.has("TRANSACTION_POST")) throw forbidden("Filing a return posts journals: it needs permission to post transactions.");
  const v = fileInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const existing = await tx.gstReturn.findUnique({ where: { requestId: v.requestId } });
    if (existing) {
      if (existing.workspaceId !== workspaceId) throw conflict("Reload the page and try again.");
      return existing;
    }
    const reg = await lockRegistration(tx, workspaceId, v.registration);
    const draft = await draftReturn(ctx, v, tx);
    if (draft.blocked) throw conflict(draft.blocked);
    const f = draft.figures;
    const short = HEADS.filter((h) => dec(draft.cashShort[h]).gt(0));
    if (short.length) throw conflict(`Not enough in the cash ledger: ${short.map((h) => `${h.toUpperCase()} short by ${draft.cashShort[h]}`).join(", ")}. Record the challan first.`);

    const output = sumHeads(clamp(headsOf(f.output)));
    const rcm = sumHeads(headsOf(f.reverseCharge));
    const creditUsed = sumHeads(headsOf(f.creditUsed));
    const shortfall = sumHeads(headsOf(f.shortfall));
    const r42 = sumHeads(headsOf(f.rule42.reverse));
    const r37 = f.rule37.reduce((s, r) => s.plus(sumHeads(headsOf(r.reverse))), dec(0));
    const back = f.reclaims.reduce((s, r) => s.plus(sumHeads(headsOf(r.back))), dec(0));
    const y = f.rule42Year?.included ? f.rule42Year : null;
    const yearUp = y ? sumHeads(clamp(headsOf(y.difference))) : dec(0);
    const yearBack = y ? sumHeads(clamp(subHeads(zeroHeads(), headsOf(y.difference)))) : dec(0);
    const needsInput = creditUsed.plus(shortfall).plus(r42).plus(r37).plus(back).plus(yearUp).plus(yearBack).gt(0);
    const needsOutput = output.gt(0);
    const outputLedger = needsOutput ? await tx.account.findFirst({ where: { id: f.ledgers.output ?? "", workspaceId, isActive: true, type: "LIABILITY" } }) : null;
    const inputLedger = needsInput ? await tx.account.findFirst({ where: { id: f.ledgers.input ?? "", workspaceId, isActive: true, type: "ASSET" } }) : null;
    if (needsOutput && (!outputLedger || outputLedger.code === "GST-RCM")) throw badRequest("Choose your GST payable (output tax) ledger.");
    if (needsInput && !inputLedger) throw badRequest("Choose your GST credit (input tax) ledger.");
    const intent = (value: Decimal) => (needsApproval(ctx, money2(value)) ? "submit" : "post") as "post" | "submit";
    const label = `GSTR-3B ${draft.label} · ${reg.gstin}`;

    const saved = await tx.gstReturn.create({
      data: { workspaceId, registrationId: reg.id, period: v.period, filedOn: parseISODate(v.filedOn), arn: v.arn || null, figures: f as unknown as Prisma.InputJsonValue, requestId: v.requestId, createdById: ctx.actor.id, createdByName: ctx.actor.name },
    });

    // 1. Reversals, on the period's last day.
    const rev: Line[] = [];
    if (r42.gt(0)) {
      rev.push(line((await reversedLedger(tx, ctx)).id, true, r42, "Rule 42: exempt share of common credit"));
      rev.push(line(inputLedger!.id, false, r42, "Rule 42 reversal"));
    }
    if (yearUp.gt(0)) {
      rev.push(line((await reversedLedger(tx, ctx)).id, true, yearUp, `Rule 42 year-end, FY ${y!.year}: more of the common credit reversed`));
      rev.push(line(inputLedger!.id, false, yearUp, "Rule 42 year-end reversal"));
    }
    if (yearBack.gt(0)) {
      rev.push(line(inputLedger!.id, true, yearBack, `Rule 42 year-end, FY ${y!.year}: credit reversed beyond the year's share, claimed back`));
      rev.push(line((await reversedLedger(tx, ctx)).id, false, yearBack, "Rule 42 year-end reclaim"));
    }
    if (r37.gt(0)) {
      rev.push(line((await heldLedger(tx, ctx)).id, true, r37, `Rule 37: ${f.rule37.length} bill${f.rule37.length === 1 ? "" : "s"} unpaid after 180 days`));
      rev.push(line(inputLedger!.id, false, r37, "Rule 37 reversal"));
    }
    if (back.gt(0)) {
      rev.push(line(inputLedger!.id, true, back, "Rule 37: credit back after paying the supplier"));
      rev.push(line((await heldLedger(tx, ctx)).id, false, back, "Rule 37 reclaim"));
    }
    let reversalId: string | null = null;
    if (rev.length) {
      const t = await createTransaction(ctx, { type: "JOURNAL", date: periodBounds(v.period).last, description: `${label} · credit reversals`, reference: v.arn || null, lines: rev }, { db: tx, source: "MANUAL", intent: intent(r42.plus(r37).plus(back).plus(yearUp).plus(yearBack)), extra: { externalRef: `GSTR3B:${saved.id}:REV`, voucherType: "JOURNAL", gstRegistrationId: reg.id } });
      reversalId = t.id;
    }

    // 2. The set-off, on the filing day: tax owed cleared by credit and cash; interest and fee from cash.
    const cashTax = sumHeads(headsOf(f.cashTax));
    const interest = sumHeads(headsOf(f.interest));
    const fee = sumHeads(headsOf(f.fee));
    const lines: Line[] = [];
    if (output.gt(0)) lines.push(line(outputLedger!.id, true, output, "Output tax for the period"));
    if (rcm.gt(0)) lines.push(line((await ensureLedger(tx, ctx, "GST-RCM", { name: "GST Payable on Reverse Charge", type: "LIABILITY", subtype: "TAX", groups: ["Duties & Taxes"], description: "GST we owe on purchases under reverse charge. Paid in cash with the GSTR-3B; the same tax comes back as input credit." })).id, true, rcm, "Reverse charge, paid in cash"));
    if (shortfall.gt(0)) lines.push(line(inputLedger!.id, true, shortfall, "Reversals beyond the credit, paid in cash"));
    if (creditUsed.gt(0)) lines.push(line(inputLedger!.id, false, creditUsed, "Input credit used"));
    const cash = cashTax.plus(interest).plus(fee).gt(0) ? await cashLedger(tx, ctx) : null;
    if (cashTax.gt(0)) lines.push(line(cash!.id, false, cashTax, "Tax paid from the cash ledger"));
    if (interest.gt(0)) {
      lines.push(line((await interestLedger(tx, ctx)).id, true, interest, "Interest on tax paid late"));
      lines.push(line(cash!.id, false, interest, "Interest paid from the cash ledger"));
    }
    if (fee.gt(0)) {
      lines.push(line((await feeLedger(tx, ctx)).id, true, fee, "Late fee"));
      lines.push(line(cash!.id, false, fee, "Late fee paid from the cash ledger"));
    }
    let transactionId: string | null = null;
    if (lines.length) {
      const t = await createTransaction(ctx, { type: "JOURNAL", date: v.filedOn, description: `${label} · set-off`, reference: v.arn || null, lines }, { db: tx, source: "MANUAL", intent: intent(output.plus(rcm).plus(interest).plus(fee)), extra: { externalRef: `GSTR3B:${saved.id}`, voucherType: "JOURNAL", gstRegistrationId: reg.id } });
      transactionId = t.id;
    }

    const reversals = [
      ...(r42.gt(0) ? [{ rule: "R42", transactionId: null, unpaid: null, h: headsOf(f.rule42.reverse) }] : []),
      // Recorded even when nothing changes, or when it was done outside BIZACC (as zero), so the year isn't worked out again.
      ...(f.rule42Year ? [{ rule: "R42Y", transactionId: null, unpaid: null, h: y ? headsOf(y.difference) : zeroHeads() }] : []),
      ...f.rule37.map((r) => ({ rule: "R37", transactionId: r.transactionId, unpaid: r.unpaid, h: headsOf(r.reverse) })),
      ...f.reclaims.map((r) => ({ rule: "R37_BACK", transactionId: r.transactionId, unpaid: null, h: headsOf(r.back) })),
    ];
    if (reversals.length) {
      await tx.gstItcReversal.createMany({ data: reversals.map((r) => ({ workspaceId, returnId: saved.id, transactionId: r.transactionId, rule: r.rule, igst: money2(r.h.igst), cgst: money2(r.h.cgst), sgst: money2(r.h.sgst), cess: money2(r.h.cess), unpaid: r.unpaid })) });
    }
    const done = await tx.gstReturn.update({ where: { id: saved.id }, data: { reversalId, transactionId } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GST_RETURN", entityId: saved.id, transactionId: transactionId ?? reversalId ?? undefined, action: "GSTR3B_FILED", after: { gstin: reg.gstin, period: v.period, filedOn: v.filedOn, arn: v.arn || null, cash: f.cashUsed, creditUsed: f.creditUsed }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return done;
  }, { maxWait: 10_000, timeout: 60_000 });
}

/** Cancels the latest filed return of a registration: both its journals are reversed. */
export async function cancelReturn(ctx: ServiceCtx, id: string, reason: string) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Missing permission: TRANSACTION_REVERSE");
  const why = reason.trim();
  if (!why) throw badRequest("Give a reason for cancelling.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const ret = await tx.gstReturn.findFirst({ where: { id, workspaceId } });
    if (!ret) throw notFound("Return not found");
    await lockRegistration(tx, workspaceId, ret.registrationId);
    if (ret.status !== "FILED") throw conflict("This return is already cancelled.");
    const others = await tx.gstReturn.findMany({ where: { workspaceId, registrationId: ret.registrationId, status: "FILED", id: { not: ret.id } }, select: { period: true } });
    const later = others.find((o) => periodBounds(o.period).to > periodBounds(ret.period).to);
    if (later) throw conflict(`Cancel the return for ${periodLabel(later.period)} first.`);
    for (const tid of [ret.transactionId, ret.reversalId]) {
      if (!tid) continue;
      const t = await tx.transaction.findFirst({ where: { id: tid, workspaceId } });
      if (!t) continue;
      if (t.status === "POSTED") await reverseTransactionIn(tx, ctx, t.id, `GSTR-3B cancelled: ${why}`, isoDate(t.date));
      else if (t.status === "DRAFT" || t.status === "PENDING_APPROVAL" || t.status === "APPROVED") {
        await tx.transaction.update({ where: { id: t.id }, data: { status: "REJECTED", updatedById: ctx.actor.id, updatedByName: ctx.actor.name } });
      }
    }
    const saved = await tx.gstReturn.update({ where: { id: ret.id }, data: { status: "CANCELLED" } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GST_RETURN", entityId: ret.id, action: "GSTR3B_CANCELLED", reason: why, before: { status: "FILED" }, after: { status: "CANCELLED" }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return saved;
  }, { maxWait: 10_000, timeout: 60_000 });
}

export type ReturnRow = {
  id: string; period: string; label: string; filedOn: string; arn: string | null; status: string; createdByName: string;
  cash: string; creditUsed: string; interest: string; fee: string;
  journal: { id: string; number: number; status: string } | null; reversal: { id: string; number: number; status: string } | null;
};
export async function listReturns(workspaceId: string, registrationId: string): Promise<ReturnRow[]> {
  const rows = await prisma.gstReturn.findMany({ where: { workspaceId, registrationId }, orderBy: [{ createdAt: "desc" }], take: 60 });
  const ids = rows.flatMap((r) => [r.transactionId, r.reversalId]).filter(Boolean) as string[];
  const txns = new Map((await prisma.transaction.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true, number: true, status: true } })).map((t) => [t.id, t]));
  return rows.map((r) => {
    const f = figuresOf(r.figures);
    return {
      id: r.id, period: r.period, label: periodLabel(r.period), filedOn: isoDate(r.filedOn), arn: r.arn, status: r.status, createdByName: r.createdByName,
      cash: money2(sumHeads(headsOf(f.cashTax))), creditUsed: money2(sumHeads(headsOf(f.creditUsed))), interest: money2(sumHeads(headsOf(f.interest))), fee: money2(sumHeads(headsOf(f.fee))),
      journal: r.transactionId ? (txns.get(r.transactionId) ?? null) : null, reversal: r.reversalId ? (txns.get(r.reversalId) ?? null) : null,
    };
  });
}
