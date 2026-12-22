/**
 * Links a customer can open without an account: one invoice or one receipt,
 * signed so the link can't be changed to show anything else, and expiring.
 */
import { createHmac } from "node:crypto";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/auth/crypto";

/** i: an invoice, credit or debit note; v: a voucher such as a receipt. */
export type ShareKind = "i" | "v";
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

/** What a link points to, or null if it was altered or has expired. */
export function readShareToken(token: string, now = Date.now()) {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined || body.length > 200) return null;
  if (!safeEqual(sig, sign(body))) return null;
  const [kind, workspaceId, transactionId, exp] = Buffer.from(body, "base64url").toString().split(".");
  if ((kind !== "i" && kind !== "v") || !workspaceId || !transactionId || !exp) return null;
  const expires = parseInt(exp, 36) * 1000;
  if (!(expires > now)) return null;
  return { kind: kind as ShareKind, workspaceId, transactionId, expires: new Date(expires) };
}
