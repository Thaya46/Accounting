/**
 * Interest charged to customers on overdue invoices. Each charge covers a period, books a journal
 * (customer Dr, Interest Income Cr) and becomes a bill of its own, so it shows in what they owe.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden } from "@/lib/errors";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney, money2 } from "@/lib/money";
import { createTransaction, type ServiceCtx } from "./transactions";
import { intentFor } from "./bank-entries";
import { billDay } from "./bill-balances";
import { ensureLedger } from "./system-ledgers";
import { financialYearLabel, financialYearOf } from "./invoice-math";
import { addDays, partyInterest, type BillForInterest } from "./interest-rules";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const LIVE = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED"] as const;
export const INTEREST_PREFIX = "INT/";

export async function interestSettings(workspaceId: string) {
  const s = await prisma.workspaceSettings.findUnique({ where: { workspaceId }, select: { interestRate: true, interestGraceDays: true } });
  return { rate: s?.interestRate ? s.interestRate.toString() : "", graceDays: s?.interestGraceDays ?? 0 };
}

export const interestSettingsInput = z.object({
  rate: z.string().trim().regex(/^(\d{1,2}(\.\d{1,2})?)?$/, "rate"),
  graceDays: z.coerce.number().int().min(0).max(365),
});

export async function saveInterestSettings(ctx: ServiceCtx, raw: z.input<typeof interestSettingsInput>) {
  if (!ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("The interest rate is a workspace setting: it needs the Manage settings permission.");
  const v = interestSettingsInput.parse(raw);
  const before = await interestSettings(ctx.workspace.id);
  await prisma.$transaction(async (tx) => {
    await tx.workspaceSettings.update({ where: { workspaceId: ctx.workspace.id }, data: { interestRate: v.rate ? v.rate : null, interestGraceDays: v.graceDays } });
    await audit(tx, { workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "WORKSPACE", entityId: ctx.workspace.id, action: "SETTINGS_UPDATED", before, after: { rate: v.rate, graceDays: v.graceDays }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
  });
}

/** Customers' bills and live settlements, as the interest rules read them. */
async function customerBills(workspaceId: string, accountIds: string[], to: Date) {
  const rows = await prisma.billAllocation.findMany({
    where: { workspaceId, accountId: { in: accountIds }, OR: [{ transaction: { status: "POSTED", date: { lte: to } } }, { transactionId: null, openingDate: { lte: to } }] },
    select: { accountId: true, refNo: true, type: true, amount: true, dueDate: true, billDate: true, openingDate: true, transaction: { select: { date: true, status: true, reversalEntry: { select: { date: true } } } } },
  });
  const byParty = new Map<string, BillForInterest[]>();
  for (const r of rows.filter((x) => x.type === "NEW_REF" && !x.refNo.startsWith(INTEREST_PREFIX))) {
    const list = byParty.get(r.accountId) ?? [];
    list.push({ refNo: r.refNo, billDate: isoDate(billDay(r)), dueDate: r.dueDate ? isoDate(r.dueDate) : null, amount: money2(r.amount), paid: [] });
    byParty.set(r.accountId, list);
  }
  for (const list of byParty.values()) list.sort((a, b) => a.billDate.localeCompare(b.billDate));
  // Payments in date order; bills sharing a number are paid off oldest first.
  for (const r of rows.filter((x) => x.type === "AGST_REF").sort((a, b) => a.transaction!.date.getTime() - b.transaction!.date.getTime())) {
    let left = dec(r.amount);
    const same = byParty.get(r.accountId)?.filter((b) => b.refNo === r.refNo) ?? [];
    same.forEach((bill, i) => {
      const owed = dec(bill.amount).minus(bill.paid.reduce((s, p) => s.plus(p.amount), dec(0)));
      const part = i === same.length - 1 || left.lt(owed) ? left : owed;
      if (!part.gt(0)) return;
      bill.paid.push({ date: isoDate(r.transaction!.date), amount: money2(part) });
      left = left.minus(part);
    });
  }
  return byParty;
}

/** Interest each customer owes for the period, after any period already charged. */
export async function interestPreview(ctx: ServiceCtx, from: string, to: string) {
  const workspaceId = ctx.workspace.id;
  const settings = await interestSettings(workspaceId);
  const parties = await prisma.account.findMany({
    where: { workspaceId, isActive: true, OR: [{ partyType: "DEBTOR" }, { subtype: "RECEIVABLE", partyType: null }] },
    select: { id: true, name: true, interestRate: true },
    orderBy: { name: "asc" },
  });
  const rateOf = (p: { interestRate: { toString(): string } | null }) => (p.interestRate !== null ? p.interestRate.toString() : settings.rate);
  const charging = parties.filter((p) => dec(rateOf(p) || "0").gt(0));
  const [bills, charges] = await Promise.all([
    customerBills(workspaceId, charging.map((p) => p.id), parseISODate(to)),
    prisma.interestCharge.findMany({ where: { workspaceId, transaction: { status: { in: [...LIVE] } } }, select: { accountId: true, toDate: true }, orderBy: { toDate: "desc" } }),
  ]);
  const rows = charging.map((p) => {
    const last = charges.find((c) => c.accountId === p.id);
    const chargedTo = last ? isoDate(last.toDate) : null;
    const start = chargedTo && chargedTo >= from ? addDays(chargedTo, 1) : from;
    const r = start <= to ? partyInterest(bills.get(p.id) ?? [], start, to, rateOf(p), settings.graceDays) : { bills: [], total: "0.00" };
    return { accountId: p.id, name: p.name, rate: rateOf(p), ownRate: p.interestRate !== null, from: start, chargedTo, ...r };
  });
  return { settings, from, to, rows: rows.filter((r) => dec(r.total).gt(0) || r.chargedTo), noRate: parties.length - charging.length };
}

export const chargeInput = z.object({
  from: z.string().regex(ISO, "from"),
  to: z.string().regex(ISO, "to"),
  accountIds: z.array(z.string().min(1)).min(1, "party").max(200),
  date: z.string().regex(ISO, "date"),
});

/** Books the interest for each chosen customer as a journal and an interest bill. */
export async function chargeInterest(ctx: ServiceCtx, raw: z.input<typeof chargeInput>) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Booking interest needs permission to create transactions.");
  const v = chargeInput.parse(raw);
  const today = todayInTimeZone(ctx.workspace.timeZone);
  if (v.from > v.to) throw badRequest("The period ends before it starts.");
  if (v.to > today || v.date > today) throw badRequest("Interest can only be charged up to today.");
  if (v.date < v.to) throw badRequest("Date the entry on or after the last day of the period.");
  const preview = await interestPreview(ctx, v.from, v.to);
  const prefix = `${INTEREST_PREFIX}${financialYearLabel(financialYearOf(v.date, ctx.workspace.fyStartMonth), ctx.workspace.fyStartMonth)}/`;
  const made: { name: string; number: number; amount: string; status: string }[] = [];
  for (const id of new Set(v.accountIds)) {
    const row = preview.rows.find((r) => r.accountId === id);
    if (!row || dec(row.total).lte(0)) continue;
    const txn = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${id} AND "workspaceId" = ${ctx.workspace.id} FOR UPDATE`;
      const overlap = await tx.interestCharge.findFirst({ where: { accountId: id, toDate: { gte: parseISODate(row.from) }, transaction: { status: { in: [...LIVE] } } } });
      if (overlap) throw conflict(`Interest for ${row.name} was charged up to ${formatDate(isoDate(overlap.toDate))} meanwhile. Refresh and try again.`);
      const income = await ensureLedger(tx, ctx, "INC-INTEREST", { name: "Interest Income", type: "INCOME", subtype: null, groups: ["Indirect Incomes", "Indirect Income"], description: "Interest earned, including interest charged on late payments." });
      const taken = await tx.billAllocation.findMany({ where: { workspaceId: ctx.workspace.id, type: "NEW_REF", refNo: { startsWith: prefix } }, select: { refNo: true } });
      const refNo = `${prefix}${String(Math.max(0, ...taken.map((r) => Number(r.refNo.slice(prefix.length)) || 0)) + 1).padStart(4, "0")}`;
      const what = `Interest on overdue bills, ${formatDate(row.from)} to ${formatDate(v.to)} at ${row.rate}% a year`;
      const t = await createTransaction(
        ctx,
        {
          type: "JOURNAL", date: v.date, description: `${what} · ${row.name}`, reference: refNo,
          lines: [{ accountId: id, debit: row.total, credit: "0", description: refNo }, { accountId: income.id, debit: "0", credit: row.total, description: what }],
        },
        { db: tx, source: "MANUAL", intent: intentFor(ctx, row.total), extra: { partyLedgerId: id, invoiceNumber: refNo } },
      );
      await tx.billAllocation.create({ data: { workspaceId: ctx.workspace.id, accountId: id, transactionId: t.id, type: "NEW_REF", refNo, dueDate: parseISODate(v.date), amount: row.total, pendingAmount: row.total } });
      await tx.interestCharge.create({ data: { workspaceId: ctx.workspace.id, accountId: id, fromDate: parseISODate(row.from), toDate: parseISODate(v.to), amount: row.total, transactionId: t.id, createdById: ctx.actor.id, createdByName: ctx.actor.name } });
      await audit(tx, {
        workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "INTEREST_CHARGE", entityId: t.id, transactionId: t.id, action: "INTEREST_CHARGED",
        after: { party: row.name, from: formatDate(row.from), to: formatDate(v.to), rate: `${row.rate}%`, amount: formatMoney(row.total, ctx.workspace.defaultCurrency, { decimals: true }), bills: row.bills.map((b) => b.refNo) },
        ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
      });
      return t;
    });
    made.push({ name: row.name, number: txn.number, amount: row.total, status: txn.status });
  }
  if (!made.length) throw badRequest("No interest is due for the chosen customers in this period.");
  return made;
}

export async function interestHistory(workspaceId: string) {
  const rows = await prisma.interestCharge.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { account: { select: { name: true } }, transaction: { select: { id: true, number: true, status: true } } },
  });
  return rows.map((r) => ({ id: r.id, party: r.account.name, from: isoDate(r.fromDate), to: isoDate(r.toDate), amount: money2(r.amount), entry: r.transaction, by: r.createdByName }));
}
