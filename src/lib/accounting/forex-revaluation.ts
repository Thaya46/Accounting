/**
 * Month-end forex revaluation.
 *
 * Foreign-currency bank and cash balances, and foreign invoices and bills still open,
 * are carried at the rates they were booked at. At a month end they are restated at
 * the closing rate, with the difference to Exchange Gain or Loss:
 *
 *  - a bank or cash account's booked value moves for good (the account has a balance
 *    in its own currency, and the next revaluation starts from the new value);
 *  - an open bill's difference is undone the next day, so the bill is still settled
 *    against the rate it was booked at and the receipt or payment books the real gain
 *    or loss. The month-end balance sheet still shows it at the closing rate.
 */
import { z } from "zod";
import { prisma, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { addDays, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { dec, Decimal, money2 } from "@/lib/money";
import { exchangeLedger } from "./forex";
import { foreignBalances } from "./foreign-accounts";
import { createTransaction, FX_REVALUATION_REF, needsApproval, reverseTransactionIn, type ServiceCtx } from "./transactions";

export type RevaluationLine = {
  kind: "BANK" | "BILL";
  accountId: string;
  accountName: string;
  /** The bill's reference, for a bill. */
  refNo: string | null;
  currency: string;
  /** Balance (bank) or amount still open (bill), in the currency. */
  foreign: string;
  /** Its value in the books now, and at the closing rate. */
  booked: string;
  revalued: string;
  rate: string;
  /** Positive: a gain. */
  gain: string;
};

const RATE_RE = /^\d{1,9}(\.\d{1,6})?$/;
export const revaluationInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date"),
  rates: z.record(z.string().regex(/^[A-Z]{3}$/), z.string().trim().refine((v) => RATE_RE.test(v) && dec(v).gt(0), "Enter each closing rate, e.g. 83.2150")),
});

/** Currencies with a foreign account or an open foreign bill on a date: the ones that need a closing rate. */
export async function currenciesInUse(workspaceId: string, date: string) {
  const [accounts, bills] = await Promise.all([
    prisma.account.findMany({ where: { workspaceId, currency: { not: null } }, select: { currency: true } }),
    openBillsAt(prisma, workspaceId, date),
  ]);
  return [...new Set([...accounts.map((a) => a.currency!), ...bills.map((b) => b.currency)])].sort();
}

/** Foreign invoices and bills posted on or before a date with something still open on it, at their booked value. */
async function openBillsAt(db: Tx | typeof prisma, workspaceId: string, date: string) {
  const at = parseISODate(date);
  const bills = await db.billAllocation.findMany({
    where: { workspaceId, type: "NEW_REF", currency: { not: null }, foreignAmount: { not: null }, transaction: { status: "POSTED", date: { lte: at } } },
    select: { accountId: true, refNo: true, currency: true, amount: true, foreignAmount: true, account: { select: { name: true, type: true } } },
  });
  if (!bills.length) return [];
  const settled = await db.billAllocation.groupBy({
    by: ["accountId", "refNo"],
    where: { workspaceId, type: "AGST_REF", refNo: { in: [...new Set(bills.map((b) => b.refNo))] }, transaction: { status: "POSTED", date: { lte: at } } },
    _sum: { amount: true, foreignAmount: true },
  });
  const paid = new Map(settled.map((s) => [`${s.accountId}|${s.refNo}`, s._sum]));
  return bills
    .map((b) => {
      const p = paid.get(`${b.accountId}|${b.refNo}`);
      return {
        accountId: b.accountId,
        accountName: b.account.name,
        receivable: b.account.type === "ASSET",
        refNo: b.refNo,
        currency: b.currency!,
        foreign: dec(b.foreignAmount).minus(dec(p?.foreignAmount ?? 0)),
        booked: dec(b.amount).minus(dec(p?.amount ?? 0)),
      };
    })
    .filter((b) => b.foreign.gt(0));
}

/** What revaluing at these rates on a date would book, line by line. Currencies without a rate are left as they are. */
export async function revaluationLines(db: Tx | typeof prisma, workspaceId: string, date: string, rates: Record<string, string>): Promise<RevaluationLine[]> {
  const [balances, bills, accounts] = await Promise.all([
    foreignBalances(workspaceId, date, db),
    openBillsAt(db, workspaceId, date),
    db.account.findMany({ where: { workspaceId, currency: { not: null } }, select: { id: true, name: true } }),
  ]);
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const lines: RevaluationLine[] = [];
  for (const b of balances.values()) {
    const rate = rates[b.currency];
    if (!rate || (b.foreign.isZero() && b.base.isZero())) continue;
    const revalued = dec(money2(b.foreign.times(dec(rate))));
    lines.push({
      kind: "BANK", accountId: b.accountId, accountName: names.get(b.accountId) ?? "", refNo: null, currency: b.currency,
      foreign: money2(b.foreign), booked: money2(b.base), revalued: money2(revalued), rate, gain: money2(revalued.minus(b.base)),
    });
  }
  for (const b of bills) {
    const rate = rates[b.currency];
    if (!rate) continue;
    const revalued = dec(money2(b.foreign.times(dec(rate))));
    // A receivable worth more is a gain; a payable worth more is a loss.
    const gain = b.receivable ? revalued.minus(b.booked) : b.booked.minus(revalued);
    lines.push({
      kind: "BILL", accountId: b.accountId, accountName: b.accountName, refNo: b.refNo, currency: b.currency,
      foreign: money2(b.foreign), booked: money2(b.booked), revalued: money2(revalued), rate, gain: money2(gain),
    });
  }
  return lines.sort((a, b) => a.kind.localeCompare(b.kind) || a.accountName.localeCompare(b.accountName) || (a.refNo ?? "").localeCompare(b.refNo ?? ""));
}

/** Journal lines for revaluation lines: each account moves by its gain, the exchange ledger takes the net. */
function journalLines(lines: RevaluationLine[], fxAccountId: string, label: (l: RevaluationLine) => string, flip = false) {
  const out: { accountId: string; debit: string; credit: string; description: string }[] = [];
  let net = new Decimal(0);
  for (const l of lines) {
    let g = dec(l.gain);
    if (g.isZero()) continue;
    if (flip) g = g.neg();
    net = net.plus(g);
    out.push(g.gt(0) ? { accountId: l.accountId, debit: money2(g), credit: "0.00", description: label(l) } : { accountId: l.accountId, debit: "0.00", credit: money2(g.abs()), description: label(l) });
  }
  if (!net.isZero()) {
    out.push(
      net.gt(0)
        ? { accountId: fxAccountId, debit: "0.00", credit: money2(net), description: "Exchange gain on revaluation" }
        : { accountId: fxAccountId, debit: money2(net.abs()), credit: "0.00", description: "Exchange loss on revaluation" },
    );
  }
  return out;
}

const describe = (l: RevaluationLine) => (l.kind === "BANK" ? `${l.currency} ${l.foreign} at ${l.rate}` : `Bill ${l.refNo}: ${l.currency} ${l.foreign} open, at ${l.rate}`);

/** Posts a revaluation: one journal on the date, and one the next day undoing the bills' part. */
export async function postRevaluation(ctx: ServiceCtx, raw: z.input<typeof revaluationInput>) {
  if (!ctx.permissions.has("TRANSACTION_POST")) throw forbidden("Missing permission: TRANSACTION_POST");
  const v = revaluationInput.parse(raw);
  const ws = ctx.workspace.id;
  if (v.date > todayInTimeZone(ctx.workspace.timeZone)) throw badRequest("A revaluation can't be dated in the future.");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM workspaces WHERE id = ${ws} FOR UPDATE`;
    // A double submit finds the revaluation it just made.
    const same = await tx.forexRevaluation.findFirst({ where: { workspaceId: ws, status: "POSTED", date: parseISODate(v.date), createdById: ctx.actor.id, createdAt: { gte: new Date(Date.now() - 60_000) } } });
    if (same && JSON.stringify(same.rates) === JSON.stringify(v.rates)) return same;
    const later = await tx.forexRevaluation.findFirst({ where: { workspaceId: ws, status: "POSTED", date: { gte: parseISODate(v.date) } }, orderBy: { date: "desc" } });
    if (later) throw conflict(`There is a revaluation on ${isoDate(later.date)} already. Cancel it first to revalue on or before that date.`);

    const needed = await currenciesInUseTx(tx, ws, v.date);
    const missing = needed.filter((c) => !v.rates[c]);
    if (missing.length) throw badRequest(`Enter the closing rate for ${missing.join(", ")}.`);
    const lines = await revaluationLines(tx, ws, v.date, v.rates);
    if (!lines.some((l) => !dec(l.gain).isZero())) throw badRequest("Nothing changes at these rates, so there is nothing to post.");

    const fx = await exchangeLedger(tx, ctx);
    const rev = await tx.forexRevaluation.create({
      data: { workspaceId: ws, date: parseISODate(v.date), rates: v.rates, status: "POSTED", createdById: ctx.actor.id, createdByName: ctx.actor.name },
    });
    const total = lines.reduce((s, l) => s.plus(dec(l.gain).abs()), new Decimal(0));
    const intent = needsApproval(ctx, money2(total)) ? "submit" : "post";
    const rates = Object.entries(v.rates).map(([c, r]) => `${c} ${r}`).join(", ");
    const main = await createTransaction(
      ctx,
      { type: "JOURNAL", date: v.date, description: `Forex revaluation at closing rates (${rates})`, lines: journalLines(lines, fx.id, describe), isAdjustment: true },
      { source: "MANUAL", intent, db: tx, extra: { externalRef: `${FX_REVALUATION_REF}${rev.id}` } },
    );
    const billPart = lines.filter((l) => l.kind === "BILL" && !dec(l.gain).isZero());
    const undo = billPart.length
      ? await createTransaction(
          ctx,
          {
            type: "JOURNAL",
            date: addDays(v.date, 1),
            description: `Reversal of the forex revaluation of ${v.date} on open bills`,
            lines: journalLines(billPart, fx.id, (l) => `Undo: ${describe(l)}`, true),
            isAdjustment: true,
          },
          { source: "MANUAL", intent, db: tx, extra: { externalRef: `${FX_REVALUATION_REF}${rev.id}:R` } },
        )
      : null;
    const saved = await tx.forexRevaluation.update({ where: { id: rev.id }, data: { transactionId: main.id, reversalId: undo?.id ?? null } });
    await audit(tx, {
      workspaceId: ws, actor: ctx.actor, entityType: "FOREX_REVALUATION", entityId: rev.id, action: "FOREX_REVALUED",
      after: { date: v.date, rates: v.rates, lines: lines.length, journal: main.id, reversal: undo?.id ?? null },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return saved;
  }, { maxWait: 10_000, timeout: 60_000 });
}

async function currenciesInUseTx(tx: Tx, workspaceId: string, date: string) {
  const [accounts, bills] = await Promise.all([
    tx.account.findMany({ where: { workspaceId, currency: { not: null } }, select: { currency: true } }),
    openBillsAt(tx, workspaceId, date),
  ]);
  return [...new Set([...accounts.map((a) => a.currency!), ...bills.map((b) => b.currency)])].sort();
}

/** Cancels the latest revaluation: its journals are reversed on their own dates. */
export async function cancelRevaluation(ctx: ServiceCtx, id: string, reason: string) {
  if (!ctx.permissions.has("TRANSACTION_REVERSE")) throw forbidden("Missing permission: TRANSACTION_REVERSE");
  const why = reason.trim();
  if (!why) throw badRequest("Give a reason for cancelling.");
  const ws = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM workspaces WHERE id = ${ws} FOR UPDATE`;
    const rev = await tx.forexRevaluation.findFirst({ where: { id, workspaceId: ws } });
    if (!rev) throw notFound("Revaluation not found");
    if (rev.status !== "POSTED") throw conflict("This revaluation is already cancelled.");
    const later = await tx.forexRevaluation.findFirst({ where: { workspaceId: ws, status: "POSTED", date: { gt: rev.date } } });
    if (later) throw conflict(`Cancel the revaluation of ${isoDate(later.date)} first.`);
    for (const tid of [rev.reversalId, rev.transactionId]) {
      if (!tid) continue;
      const t = await tx.transaction.findFirst({ where: { id: tid, workspaceId: ws } });
      if (!t) continue;
      if (t.status === "POSTED") await reverseTransactionIn(tx, ctx, t.id, `Forex revaluation cancelled: ${why}`, isoDate(t.date));
      else if (t.status === "DRAFT" || t.status === "PENDING_APPROVAL" || t.status === "APPROVED") {
        await tx.transaction.update({ where: { id: t.id }, data: { status: "REJECTED", updatedById: ctx.actor.id, updatedByName: ctx.actor.name } });
      }
    }
    const saved = await tx.forexRevaluation.update({ where: { id: rev.id }, data: { status: "CANCELLED" } });
    await audit(tx, {
      workspaceId: ws, actor: ctx.actor, entityType: "FOREX_REVALUATION", entityId: rev.id, action: "FOREX_REVALUATION_CANCELLED",
      reason: why, before: { status: "POSTED" }, after: { status: "CANCELLED" }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return saved;
  }, { maxWait: 10_000, timeout: 60_000 });
}

export type RevaluationRow = {
  id: string; date: string; rates: Record<string, string>; status: string; createdByName: string;
  journal: { id: string; number: number; status: string } | null; reversal: { id: string; number: number; status: string } | null; net: string;
};

/** Revaluations, latest first, with their journals and the net gain (positive) or loss. */
export async function listRevaluations(workspaceId: string): Promise<RevaluationRow[]> {
  const revs = await prisma.forexRevaluation.findMany({ where: { workspaceId }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 60 });
  const ids = revs.flatMap((r) => [r.transactionId, r.reversalId]).filter(Boolean) as string[];
  const txns = await prisma.transaction.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true, number: true, status: true, draftLines: true } });
  const byId = new Map(txns.map((t) => [t.id, t]));
  const fx = await prisma.account.findFirst({ where: { workspaceId, code: "FX-GAIN-LOSS" }, select: { id: true } });
  return revs.map((r) => {
    const t = r.transactionId ? byId.get(r.transactionId) : undefined;
    const u = r.reversalId ? byId.get(r.reversalId) : undefined;
    const fxLine = ((t?.draftLines ?? []) as { accountId: string; debit: string; credit: string }[]).find((l) => l.accountId === fx?.id);
    return {
      id: r.id, date: isoDate(r.date), rates: r.rates as Record<string, string>, status: r.status, createdByName: r.createdByName,
      journal: t ? { id: t.id, number: t.number, status: t.status } : null,
      reversal: u ? { id: u.id, number: u.number, status: u.status } : null,
      net: fxLine ? money2(dec(fxLine.credit).minus(dec(fxLine.debit))) : "0.00",
    };
  });
}
