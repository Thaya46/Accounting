/**
 * Emailing a quotation, order or delivery note to the customer or supplier, or sharing it on WhatsApp.
 * Like invoices, both carry a signed link that stops working when the document is cancelled.
 */
import type { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { formatDate } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { sendEmail } from "@/lib/email/send";
import { documentEmail } from "@/lib/email/templates";
import { SHARE_DAYS, shareUrl } from "@/lib/share-links";
import { documentEmailInput, documentWhatsAppInput, whatsappMessage, whatsappNumber } from "./document-email";
import { loadOrderDocument } from "./order-document";
import { TRADE } from "./trade-kinds";
import type { ServiceCtx } from "./transactions";

/** A receipt note is your own record of what came in, so it isn't sent. */
export const SENDABLE_ORDERS = ["QUOTATION", "SALES_ORDER", "PURCHASE_ORDER", "DELIVERY_NOTE"] as const;
type SendableOrder = (typeof SENDABLE_ORDERS)[number];
export const isSendableOrder = (k: string): k is SendableOrder => (SENDABLE_ORDERS as readonly string[]).includes(k);
const PER_HOUR = 5;

async function sendable(ctx: ServiceCtx, id: string) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Sending documents needs permission to create transactions.");
  const doc = await loadOrderDocument(ctx, id);
  if (!doc) throw notFound("That document isn't in this workspace.");
  if (!isSendableOrder(doc.kind)) throw badRequest("Receipt notes are your own record of what came in, so they aren't sent.");
  if (doc.status === "CANCELLED") throw conflict("It is cancelled, so it can't be sent.");
  const { party } = await prisma.tradeDocument.findUniqueOrThrow({ where: { id }, select: { party: { select: { id: true, name: true, email: true, phone: true } } } });
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId: ctx.workspace.id } });
  return {
    doc, kind: doc.kind, party, profile, company: doc.company.name.slice(0, 120), label: TRADE[doc.kind].label, url: shareUrl("o", ctx.workspace.id, id),
    date: formatDate(doc.date), dueDate: doc.dueDate && TRADE[doc.kind].due ? formatDate(doc.dueDate) : null, amount: formatMoney(doc.totals.total, doc.currency, { decimals: true }),
  };
}

export async function emailOrder(ctx: ServiceCtx, id: string, raw: z.input<typeof documentEmailInput>) {
  const v = documentEmailInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const { doc, kind, party, profile, company, label, url, date, dueDate, amount } = await sendable(ctx, id);
  const sent = await prisma.auditEvent.count({ where: { workspaceId, entityType: "TRADE_DOCUMENT", entityId: id, action: "EMAILED", createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (sent >= PER_HOUR) throw conflict(`This document was emailed ${sent} times in the last hour. Try again later.`);
  const mail = documentEmail({
    company, party: party.name, label, kind, number: doc.number, url, days: SHARE_DAYS, note: v.note || undefined, date, amount, dueDate,
    contact: profile ? { email: profile.email, phone: profile.phone } : undefined, canReply: Boolean(profile?.email),
  });
  const result = await sendEmail({
    to: v.to, toName: party.name, ...mail, template: "DOCUMENT_SHARED", workspaceId, userId: ctx.actor.id,
    senderName: company.slice(0, 70), ...(profile?.email ? { replyTo: { email: profile.email, name: company } } : {}),
  });
  await prisma.$transaction(async (tx) => {
    if (result.status !== "FAILED") {
      await tx.tradeDocument.update({ where: { id }, data: { emailedAt: new Date(), emailedTo: v.to } });
      if (!party.email) await tx.account.update({ where: { id: party.id }, data: { email: v.to } });
    }
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "TRADE_DOCUMENT", entityId: id, action: "EMAILED",
      after: { document: `${label} ${doc.number}`, to: v.to, status: result.status, ...(result.error ? { error: result.error.slice(0, 200) } : {}) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
  });
  return { ...result, to: v.to, label, number: doc.number };
}

export async function whatsappOrder(ctx: ServiceCtx, id: string, raw: z.input<typeof documentWhatsAppInput>) {
  const v = documentWhatsAppInput.parse(raw);
  const { doc, kind, party, company, label, url, date, dueDate, amount } = await sendable(ctx, id);
  const to = whatsappNumber(v.phone, ctx.workspace.defaultCurrency);
  if (!to) throw badRequest("Check the phone number. For a number outside India, start with + and the country code.");
  const text = whatsappMessage({ party: party.name, label, number: doc.number, date, amount, dueDate, dueLabel: TRADE[kind].due?.toLowerCase(), url, company, note: v.note || undefined, receipt: true });
  await prisma.$transaction(async (tx) => {
    if (!party.phone) await tx.account.update({ where: { id: party.id }, data: { phone: v.phone.slice(0, 20) } });
    await audit(tx, {
      workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "TRADE_DOCUMENT", entityId: id, action: "SHARED_WHATSAPP",
      after: { document: `${label} ${doc.number}`, to: `+${to}` }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
  });
  return { link: `https://wa.me/${to}?text=${encodeURIComponent(text)}`, to: `+${to}`, label, number: doc.number };
}
