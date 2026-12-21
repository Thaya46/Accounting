/** Overdue customers, and payment reminders sent to them by email. */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate, isoDate, parseISODate, todayInTimeZone } from "@/lib/dates";
import { dec, formatMoney, money2 } from "@/lib/money";
import { sendEmail } from "@/lib/email/send";
import { paymentReminderEmail } from "@/lib/email/templates";
import type { ServiceCtx } from "./transactions";
import { billTransaction, openBills } from "./bill-balances";

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((parseISODate(b).getTime() - parseISODate(a).getTime()) / DAY);

/** Customers with open invoices, oldest overdue first. */
export async function overdueCustomers(ctx: ServiceCtx) {
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const parties = await prisma.account.findMany({
    where: { workspaceId, OR: [{ partyType: "DEBTOR" }, { subtype: "RECEIVABLE", partyType: null }] },
    select: { id: true, name: true, email: true, phone: true, isActive: true },
  });
  const ids = parties.map((p) => p.id);
  const [rows, reminders] = await Promise.all([
    prisma.billAllocation.findMany({ where: { workspaceId, accountId: { in: ids } }, include: { transaction: billTransaction }, orderBy: { createdAt: "asc" } }),
    prisma.paymentReminder.findMany({ where: { workspaceId, accountId: { in: ids } }, orderBy: { createdAt: "desc" }, select: { accountId: true, createdAt: true, status: true, toEmail: true } }),
  ]);
  const asOf = parseISODate(today);
  const out = parties.map((p) => {
    const open = openBills(rows.filter((r) => r.accountId === p.id), asOf).map((b) => {
      const due = isoDate(b.dueDate ?? b.transaction.date);
      return { refNo: b.refNo, date: isoDate(b.transaction.date), dueDate: due, pending: money2(b.pending), days: Math.max(0, daysBetween(due, today)) };
    });
    const overdue = open.filter((b) => b.dueDate < today).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const last = reminders.find((r) => r.accountId === p.id);
    return {
      accountId: p.id, name: p.name, email: p.email, phone: p.phone,
      overdue: money2(overdue.reduce((s, b) => s.plus(dec(b.pending)), dec(0))),
      notDue: money2(open.filter((b) => b.dueDate >= today).reduce((s, b) => s.plus(dec(b.pending)), dec(0))),
      oldestDays: overdue[0]?.days ?? 0,
      bills: overdue,
      lastReminder: last ? { at: last.createdAt, status: last.status, to: last.toEmail } : null,
    };
  });
  return { today, customers: out.filter((c) => c.bills.length).sort((a, b) => b.oldestDays - a.oldestDays || a.name.localeCompare(b.name)) };
}
export type OverdueCustomer = Awaited<ReturnType<typeof overdueCustomers>>["customers"][number];

export const reminderInput = z.object({
  to: z.string().trim().toLowerCase().max(160).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "email"),
  note: z.string().trim().max(1000).optional().default(""),
  /** Sent anyway when they were reminded in the last day. */
  again: z.boolean().optional().default(false),
});

export async function sendReminder(ctx: ServiceCtx, accountId: string, raw: z.input<typeof reminderInput>) {
  if (!ctx.permissions.has("ACCOUNTS_MANAGE")) throw forbidden("Sending reminders needs the Manage accounts permission.");
  const v = reminderInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const party = await prisma.account.findFirst({ where: { id: accountId, workspaceId } });
  if (!party) throw notFound("That customer isn't in this workspace.");
  const { customers } = await overdueCustomers(ctx);
  const c = customers.find((x) => x.accountId === accountId);
  if (!c) throw badRequest(`${party.name} has no overdue invoices.`);
  const recent = await prisma.paymentReminder.findFirst({ where: { workspaceId, accountId, status: { in: ["SENT", "DEV_LOGGED"] }, createdAt: { gte: new Date(Date.now() - DAY) } }, orderBy: { createdAt: "desc" } });
  if (recent && !v.again) throw conflict(`${party.name} was sent a reminder ${hoursAgo(recent.createdAt)}. Tick "Send again" to send another.`);
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId } });
  const money = (x: string) => formatMoney(x, ctx.workspace.defaultCurrency, { decimals: true });
  const company = ctx.workspace.companyName;
  const mail = paymentReminderEmail({
    company, party: party.name, total: money(c.overdue), note: v.note || undefined,
    bills: c.bills.map((b) => ({ refNo: b.refNo, date: formatDate(b.date), dueDate: formatDate(b.dueDate), days: b.days, pending: money(b.pending) })),
    bank: profile ? { name: profile.bankName, account: profile.bankAccount, ifsc: profile.bankIfsc, upi: profile.upiId } : undefined,
    contact: profile ? { email: profile.email, phone: profile.phone } : undefined,
    canReply: Boolean(profile?.email),
  });
  const result = await sendEmail({
    to: v.to, toName: party.name, ...mail, template: "PAYMENT_REMINDER", workspaceId, userId: ctx.actor.id,
    senderName: company.slice(0, 70), ...(profile?.email ? { replyTo: { email: profile.email, name: company } } : {}),
  });
  await prisma.$transaction(async (tx) => {
    await tx.paymentReminder.create({ data: { workspaceId, accountId, toEmail: v.to, overdue: c.overdue, bills: c.bills.length, status: result.status, error: result.error?.slice(0, 300) ?? null, sentById: ctx.actor.id, sentByName: ctx.actor.name } });
    if (!party.email && result.status !== "FAILED") await tx.account.update({ where: { id: accountId }, data: { email: v.to } });
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "ACCOUNT", entityId: accountId, action: "REMINDER_SENT",
      after: { to: v.to, overdue: money(c.overdue), bills: c.bills.map((b) => b.refNo), status: result.status },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
  });
  return { ...result, party: party.name, to: v.to, total: money(c.overdue) };
}

function hoursAgo(d: Date) {
  const h = Math.round((Date.now() - d.getTime()) / 3_600_000);
  return h < 1 ? "less than an hour ago" : `${h} ${h === 1 ? "hour" : "hours"} ago`;
}

export async function reminderHistory(workspaceId: string) {
  const rows = await prisma.paymentReminder.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 50, include: { account: { select: { name: true } } } });
  return rows.map((r) => ({ id: r.id, party: r.account.name, to: r.toEmail, overdue: money2(r.overdue), bills: r.bills, status: r.status, error: r.error, by: r.sentByName, at: r.createdAt }));
}
