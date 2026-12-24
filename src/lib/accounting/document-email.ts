/**
 * Emailing an invoice, credit or debit note, receipt or payment advice to the
 * party, or sharing it on WhatsApp. Both carry a signed link to the document, not
 * an attachment.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { sendEmail } from "@/lib/email/send";
import { documentEmail } from "@/lib/email/templates";
import { SHARE_DAYS, shareUrl } from "@/lib/share-links";
import { canViewTransaction, type ServiceCtx } from "./transactions";
import { loadInvoiceDocument } from "./invoice-document";
import { loadVoucher } from "./voucher-document";

export const EMAILABLE = { SALES: "Invoice", CREDIT_NOTE: "Credit note", DEBIT_NOTE: "Debit note", RECEIPT: "Receipt", PAYMENT: "Payment advice" } as const;
export type EmailableKind = keyof typeof EMAILABLE;
export const isEmailable = (k: string | null | undefined): k is EmailableKind => Boolean(k && Object.hasOwn(EMAILABLE, k));

export const documentEmailInput = z.object({
  to: z.string().trim().toLowerCase().max(160).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "email"),
  note: z.string().trim().max(1000).optional().default(""),
});

/** At most this many emails of one document an hour, so a slip can't flood someone's inbox. */
const PER_HOUR = 5;

/** A posted document that can be sent to its party, with what a message about it says. */
async function shareable(ctx: ServiceCtx, transactionId: string, verb: string) {
  if (!ctx.permissions.has("TRANSACTION_CREATE")) throw forbidden("Sending documents needs permission to create transactions.");
  const workspaceId = ctx.workspace.id;
  const t = await prisma.transaction.findFirst({ where: { id: transactionId, workspaceId }, include: { partyLedger: true } });
  if (!t || !canViewTransaction(ctx, t)) throw notFound("Transaction not found.");
  if (!isEmailable(t.voucherType)) throw badRequest(`Only invoices, credit and debit notes, receipts and payments can be ${verb}.`);
  if (t.status !== "POSTED") throw conflict(`Only posted documents can be ${verb}.`);
  const kind = t.voucherType;
  const party = t.partyLedger;
  if (!party) throw badRequest("This document has no customer or supplier to send it to.");
  // The same loaders as the print pages, so the email says what the link shows.
  const share = kind === "RECEIPT" || kind === "PAYMENT" ? "v" : "i";
  const doc = share === "i" ? await loadInvoiceDocument(ctx, t.id) : null;
  const voucher = share === "v" ? await loadVoucher(ctx, t.id) : null;
  if (!doc && !voucher) throw notFound("Transaction not found.");
  const money = (x: string) => formatMoney(x, t.currency, { decimals: true });
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId } });
  const company = (doc?.supplier.name ?? voucher?.company.name ?? ctx.workspace.companyName).slice(0, 120);
  const number = doc?.number ?? voucher!.number;
  const url = shareUrl(share, workspaceId, t.id);
  return {
    t, kind, party, profile, company, number, url,
    date: formatDate(doc?.date ?? voucher!.date),
    amount: money(doc?.totals.total ?? voucher!.amount),
    dueDate: doc?.dueDate ? formatDate(doc.dueDate) : null,
  };
}

export async function emailDocument(ctx: ServiceCtx, transactionId: string, raw: z.input<typeof documentEmailInput>) {
  const v = documentEmailInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const { t, kind, party, profile, company, number, url, date, amount, dueDate } = await shareable(ctx, transactionId, "emailed");
  const sent = await prisma.auditEvent.count({ where: { workspaceId, entityType: "TRANSACTION", entityId: t.id, action: "EMAILED", createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (sent >= PER_HOUR) throw conflict(`This document was emailed ${sent} times in the last hour. Try again later.`);
  const mail = documentEmail({
    company, party: party.name, label: EMAILABLE[kind], kind, number, url, days: SHARE_DAYS, note: v.note || undefined,
    date, amount, dueDate,
    bank: profile ? { name: profile.bankName, account: profile.bankAccount, ifsc: profile.bankIfsc, upi: profile.upiId } : undefined,
    contact: profile ? { email: profile.email, phone: profile.phone } : undefined,
    canReply: Boolean(profile?.email),
  });
  const result = await sendEmail({
    to: v.to, toName: party.name, ...mail, template: "DOCUMENT_SHARED", workspaceId, userId: ctx.actor.id,
    senderName: company.slice(0, 70), ...(profile?.email ? { replyTo: { email: profile.email, name: company } } : {}),
  });
  await prisma.$transaction(async (tx) => {
    if (!party.email && result.status !== "FAILED") await tx.account.update({ where: { id: party.id }, data: { email: v.to } });
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "TRANSACTION", entityId: t.id, transactionId: t.id, action: "EMAILED",
      after: { document: `${EMAILABLE[kind]} ${number}`, to: v.to, status: result.status, ...(result.error ? { error: result.error.slice(0, 200) } : {}) },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
  });
  return { ...result, to: v.to, label: EMAILABLE[kind], number };
}

export const documentWhatsAppInput = z.object({
  phone: z.string().trim().max(24),
  note: z.string().trim().max(500).optional().default(""),
});

/**
 * A phone number as WhatsApp links want it: digits with the country code, no plus. A ten-digit number
 * is taken as an Indian mobile in a workspace keeping its books in rupees; anything else needs its code.
 */
export function whatsappNumber(raw: string, currency: string): string | null {
  const text = raw.trim();
  let d = text.replace(/\D/g, "");
  if (text.startsWith("+")) return /^[1-9]\d{7,14}$/.test(d) ? d : null;
  if (d.startsWith("00")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) return currency === "INR" && /^[6-9]/.test(d) ? `91${d}` : null;
  return /^[1-9]\d{10,14}$/.test(d) ? d : null;
}

/** The WhatsApp message: what the document is, the link to it, and how to pay. */
export function whatsappMessage(m: { party: string; label: string; number: string; date: string; amount: string; dueDate: string | null; /** "due by" unless the date means something else, as on a quotation. */ dueLabel?: string; url: string; company: string; upi?: string | null; note?: string; receipt: boolean }) {
  return [
    `Dear ${m.party},`,
    ...(m.note ? ["", m.note] : []),
    "",
    `${m.label} ${m.number} dated ${m.date} for ${m.amount}${m.dueDate ? `, ${m.dueLabel ?? "due by"} ${m.dueDate}` : ""}.`,
    `View, print or save it as a PDF: ${m.url}`,
    `(The link works for ${SHARE_DAYS} days.)`,
    ...(m.upi && !m.receipt ? ["", `Pay by UPI: ${m.upi}`] : []),
    "",
    `– ${m.company}`,
  ].join("\n");
}

/**
 * Makes the WhatsApp link that opens a chat with the party, the message typed in, for the user to send
 * from their own WhatsApp. The number is saved on the party's ledger if it had none.
 */
export async function whatsappDocument(ctx: ServiceCtx, transactionId: string, raw: z.input<typeof documentWhatsAppInput>) {
  const v = documentWhatsAppInput.parse(raw);
  const { t, kind, party, profile, company, number, url, date, amount, dueDate } = await shareable(ctx, transactionId, "shared");
  const to = whatsappNumber(v.phone, ctx.workspace.defaultCurrency);
  if (!to) throw badRequest("Check the phone number. For a number outside India, start with + and the country code.");
  const text = whatsappMessage({ party: party.name, label: EMAILABLE[kind], number, date, amount, dueDate, url, company, upi: profile?.upiId, note: v.note || undefined, receipt: kind === "RECEIPT" || kind === "PAYMENT" });
  await prisma.$transaction(async (tx) => {
    if (!party.phone) await tx.account.update({ where: { id: party.id }, data: { phone: v.phone.slice(0, 20) } });
    await audit(tx, {
      workspaceId: ctx.workspace.id, actor: ctx.actor, entityType: "TRANSACTION", entityId: t.id, transactionId: t.id, action: "SHARED_WHATSAPP",
      after: { document: `${EMAILABLE[kind]} ${number}`, to: `+${to}` },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
  });
  return { link: `https://wa.me/${to}?text=${encodeURIComponent(text)}`, to: `+${to}`, label: EMAILABLE[kind], number };
}
