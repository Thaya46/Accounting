/**
 * Links someone can open without an account: one invoice, receipt, order or payslip,
 * signed so the link can't be changed to show anything else, and expiring.
 */
import { createHmac } from "node:crypto";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/auth/crypto";

/** i: an invoice, credit or debit note; v: a voucher such as a receipt; o: a quotation or order; p: one person's payslip, which also asks for their PAN. */
const KINDS = ["i", "v", "o", "p"] as const;
export type ShareKind = (typeof KINDS)[number];
export const SHARE_DAYS = 90;

// A key of its own, derived from the app's encryption key, so links say nothing about that key.
function secret() {
  if (!env.encryptionKey) throw new Error("APP_ENCRYPTION_KEY is not configured");
  return createHmac("sha256", Buffer.from(env.encryptionKey, "base64")).update("bizacc share link v1").digest();
}
const sign = (body: string) => createHmac("sha256", secret()).update(body).digest().subarray(0, 18).toString("base64url");

export function shareToken(kind: ShareKind, workspaceId: string, transactionId: string, now = Date.now()) {
  const expires = Math.floor(now / 1000) + SHARE_DAYS * 86_400;
  const body = Buffer.from(`${kind}.${workspaceId}.${transactionId}.${expires.toString(36)}`).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function shareUrl(kind: ShareKind, workspaceId: string, transactionId: string) {
  return `${env.appUrl}/share/${shareToken(kind, workspaceId, transactionId)}`;
}

/** Kept in the browser after a payslip was opened with the PAN, so printing or reloading doesn't ask again at once. */
export const PASS_COOKIE = "bizacc_payslip";
export const PASS_MINUTES = 30;
export function passFor(id: string, now = Date.now()) {
  const body = `${id}.${(Math.floor(now / 1000) + PASS_MINUTES * 60).toString(36)}`;
  return `${body}.${sign(`pass.${body}`)}`;
}
export function passOpens(pass: string | undefined, id: string, now = Date.now()) {
  const [given, exp, sig, extra] = (pass ?? "").split(".");
  if (!sig || extra !== undefined || given !== id) return false;
  return safeEqual(sig, sign(`pass.${given}.${exp}`)) && parseInt(exp, 36) * 1000 > now;
}

/** What a link points to, or null if it was altered or has expired. */
export function readShareToken(token: string, now = Date.now()) {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined || body.length > 200) return null;
  if (!safeEqual(sig, sign(body))) return null;
  const [kind, workspaceId, transactionId, exp] = Buffer.from(body, "base64url").toString().split(".");
  if (!(KINDS as readonly string[]).includes(kind) || !workspaceId || !transactionId || !exp) return null;
  const expires = parseInt(exp, 36) * 1000;
  if (!(expires > now)) return null;
  return { kind: kind as ShareKind, workspaceId, transactionId, expires: new Date(expires) };
}
