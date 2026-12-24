/** What the "Email" and "WhatsApp" buttons say back, the same for invoices, vouchers, quotations and orders. */
import { ZodError } from "zod";
import { actionResult, type ActionResult } from "@/lib/action-result";
import { ApiError, badRequest } from "@/lib/errors";
import { reportProblem } from "@/lib/problems/report";

export type EmailOutcome = { status: string; error?: string; to: string; label: string; number: string };
export type WhatsAppOutcome = { ok: true; link: string; to: string } | { ok: false; message: string };

export function emailResult(send: () => Promise<EmailOutcome>): Promise<ActionResult> {
  return actionResult(async () => {
    const r = await send().catch((e) => {
      if (e instanceof ZodError) throw badRequest(e.issues.some((i) => i.path[0] === "to") ? "Please check the email address." : "Please keep the note under 1,000 characters.");
      throw e;
    });
    if (r.status === "SENT") return `${r.label} ${r.number} sent to ${r.to}.`;
    if (r.status === "DEV_LOGGED") return `Email isn't set up on this server, so the ${r.label.toLowerCase()} to ${r.to} was only logged.`;
    throw badRequest(`The email to ${r.to} couldn't be sent: ${r.error ?? "the email service refused it"}. Check the address and try again.`);
  });
}

export async function whatsappResult(make: () => Promise<{ link: string; to: string }>): Promise<WhatsAppOutcome> {
  try {
    const r = await make();
    return { ok: true, link: r.link, to: r.to };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, message: "Check the phone number, and keep the message under 500 characters." };
    if (e instanceof ApiError) return { ok: false, message: e.message };
    console.error("[whatsapp] Unhandled error", e);
    reportProblem({ source: "ACTION", error: e });
    return { ok: false, message: "Something went wrong. Please try again." };
  }
}
