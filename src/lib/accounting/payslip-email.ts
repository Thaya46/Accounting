/**
 * Emailing employees their payslips. The email says only which month it is for; the link in it asks
 * for the employee's PAN (or date of birth, when no PAN is saved) before it shows anything.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { clearRateLimit, rateLimit } from "@/lib/auth/rate-limit";
import { safeEqual } from "@/lib/auth/crypto";
import { formatDate, isoDate } from "@/lib/dates";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { sendEmail } from "@/lib/email/send";
import { payslipEmail } from "@/lib/email/templates";
import { SHARE_DAYS, shareUrl } from "@/lib/share-links";
import { loadPayslips, payRunMonth } from "./payroll";
import type { ServiceCtx } from "./transactions";

const PER_HOUR = 5;
const emailInput = z.object({ to: z.string().trim().toLowerCase().max(160).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "email") });

type Person = { pan: string | null; dateOfBirth: Date | null };
/** What the link asks for. Null: nothing is saved to check against, so the payslip can't be sent. */
export const lockOf = (p: Person): "PAN" | "DOB" | null => (p.pan ? "PAN" : p.dateOfBirth ? "DOB" : null);

const find = (workspaceId: string, lineId: string) =>
  prisma.payRunLine.findFirst({
    where: { id: lineId, payRun: { workspaceId } },
    include: { employee: { select: { id: true, email: true, pan: true, dateOfBirth: true } }, payRun: { select: { id: true, month: true, transaction: { select: { status: true } }, workspace: { select: { companyName: true } } } } },
  });

/** Everyone in a pay run, with where their payslip goes and whether it was sent. */
export async function payslipList(ctx: ServiceCtx, runId: string) {
  if (!ctx.permissions.has("PAYROLL_MANAGE")) throw forbidden("Payslips need the payroll permission.");
  const lines = await prisma.payRunLine.findMany({
    where: { payRunId: runId, payRun: { workspaceId: ctx.workspace.id } }, orderBy: { code: "asc" },
    select: { id: true, name: true, emailedAt: true, emailedTo: true, employee: { select: { email: true, pan: true, dateOfBirth: true } } },
  });
  return lines.map((l) => ({ id: l.id, name: l.name, email: l.employee.email, emailedAt: l.emailedAt, emailedTo: l.emailedTo, lock: lockOf(l.employee) }));
}

export async function emailPayslip(ctx: ServiceCtx, lineId: string, raw: z.input<typeof emailInput>) {
  if (!ctx.permissions.has("PAYROLL_MANAGE")) throw forbidden("Payslips need the payroll permission.");
  const { to } = emailInput.parse(raw);
  const workspaceId = ctx.workspace.id;
  const line = await find(workspaceId, lineId);
  if (!line) throw notFound("That payslip isn't in this workspace.");
  if (line.payRun.transaction?.status !== "POSTED") throw conflict("Payslips can be emailed once the pay run is posted.");
  const lock = lockOf(line.employee);
  if (!lock) throw badRequest(`Save ${line.name}'s PAN or date of birth first. The link asks for it before showing the payslip.`);
  const sent = await prisma.auditEvent.count({ where: { workspaceId, entityType: "PAYSLIP", entityId: lineId, action: "EMAILED", createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (sent >= PER_HOUR) throw conflict(`This payslip was emailed ${sent} times in the last hour. Try again later.`);
  const profile = await prisma.invoiceProfile.findUnique({ where: { workspaceId }, select: { email: true } });
  const company = ctx.workspace.companyName.slice(0, 120);
  const month = payRunMonth(line.payRun.month);
  const mail = payslipEmail({ company, employee: line.name, month, lock, url: shareUrl("p", workspaceId, lineId), days: SHARE_DAYS, canReply: Boolean(profile?.email) });
  // A payslip locked by wrong answers opens again for whoever is sent it afresh.
  await Promise.all(tries(lineId).map(clearRateLimit));
  const result = await sendEmail({
    to, toName: line.name, ...mail, template: "DOCUMENT_SHARED", workspaceId, userId: ctx.actor.id,
    senderName: company.slice(0, 70), ...(profile?.email ? { replyTo: { email: profile.email, name: company } } : {}),
  });
  await prisma.$transaction(async (tx) => {
    if (result.status !== "FAILED") {
      await tx.payRunLine.update({ where: { id: lineId }, data: { emailedAt: new Date(), emailedTo: to } });
      if (!line.employee.email) await tx.employee.update({ where: { id: line.employee.id }, data: { email: to } });
    }
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "PAYSLIP", entityId: lineId, action: "EMAILED",
      after: { employee: line.name, month, to, status: result.status, ...(result.error ? { error: result.error.slice(0, 200) } : {}) }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
  });
  return { ...result, to };
}

/** Before the lock is opened: whose business it is and what to ask for. Never the employee's name or the month. */
export async function payslipDoor(workspaceId: string, lineId: string) {
  const line = await find(workspaceId, lineId);
  const lock = line && line.payRun.transaction?.status === "POSTED" ? lockOf(line.employee) : null;
  return lock ? { company: line!.payRun.workspace.companyName, lock } : null;
}

const tries = (lineId: string) => [`payslip:${lineId}`, `payslip-month:${lineId}`] as const;
const HOUR = { limit: 5, seconds: 3600 };
// A date of birth has few enough possibilities to be worth guessing, so wrong answers also add up over a month.
const MONTH = { limit: 20, seconds: 30 * 86_400 };

/** Checks the answer. Wrong ones are limited for each payslip; a right one clears the count. */
export async function openPayslip(workspaceId: string, lineId: string, answer: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const line = await find(workspaceId, lineId);
  const lock = line && line.payRun.transaction?.status === "POSTED" ? lockOf(line.employee) : null;
  if (!line || !lock) return { ok: false, message: "This link no longer works. Please ask your employer for a new one." };
  const keys = tries(lineId);
  const [hour, month] = await Promise.all([rateLimit(keys[0], HOUR.limit, HOUR.seconds), rateLimit(keys[1], MONTH.limit, MONTH.seconds)]);
  if (!month.allowed) return { ok: false, message: "Too many wrong answers. Please ask your employer for your payslip." };
  if (!hour.allowed) return { ok: false, message: "Too many tries. Please wait an hour and try again." };
  const given = lock === "PAN" ? answer.toUpperCase().replace(/[^A-Z0-9]/g, "") : answer.trim();
  const right = lock === "PAN" ? line.employee.pan!.toUpperCase() : isoDate(line.employee.dateOfBirth!);
  if (!safeEqual(given, right)) return { ok: false, message: lock === "PAN" ? "That PAN doesn't match. Check it and try again." : "That date of birth doesn't match. Check it and try again." };
  await Promise.all(keys.map(clearRateLimit));
  return { ok: true };
}

/** The payslip itself, for someone who has opened the lock. */
export async function sharedPayslip(workspaceId: string, lineId: string) {
  const line = await find(workspaceId, lineId);
  if (!line || line.payRun.transaction?.status !== "POSTED") return null;
  const doc = await loadPayslips({ id: workspaceId, companyName: line.payRun.workspace.companyName }, line.payRun.id, lineId);
  return doc && doc.slips.length === 1 ? doc : null;
}

export const emailedNote = (at: Date | null, to: string | null) => (at && to ? `Emailed to ${to} on ${formatDate(at)}` : null);
