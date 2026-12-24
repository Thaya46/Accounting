"use server";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { secureCookieFor } from "@/lib/auth/secure-cookie";
import { env } from "@/lib/env";
import { openPayslip } from "@/lib/accounting/payslip-email";
import { PASS_COOKIE, PASS_MINUTES, passFor, readShareToken } from "@/lib/share-links";

/** Opens an emailed payslip with the employee's PAN or date of birth, for this browser and for a short time. */
export async function openPayslipAction(token: string, _prev: ActionResult, data: FormData): Promise<ActionResult> {
  const link = readShareToken(token);
  if (link?.kind !== "p") return { ok: false, message: "This link no longer works. Please ask your employer for a new one." };
  const r = await openPayslip(link.workspaceId, link.transactionId, String(data.get("answer") ?? "").slice(0, 40));
  if (!r.ok) return r;
  const [jar, h] = await Promise.all([cookies(), headers()]);
  jar.set(PASS_COOKIE, passFor(link.transactionId), { httpOnly: true, sameSite: "lax", secure: secureCookieFor(h.get("x-forwarded-proto"), env.cookieSecure, env.isProduction), path: "/share", maxAge: PASS_MINUTES * 60 });
  revalidatePath(`/share/${token}`);
  return { ok: true, message: "" };
}
