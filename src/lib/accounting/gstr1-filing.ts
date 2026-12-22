/**
 * Marking a month's GSTR-1 as filed keeps what it reported, so changes made afterwards to
 * those invoices are reported as amendments in the next GSTR-1 (see gstr1-amend.ts), and
 * GSTR-3B takes the month's output tax from what was filed.
 */
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound } from "@/lib/errors";
import { parseISODate, todayInTimeZone } from "@/lib/dates";
import type { ServiceCtx } from "./transactions";
import { isCompositionScheme } from "./composition";
import { gstr1Filings, gstr1FilingState, gstr1Report } from "./gst-register";
import { snapshotOf } from "./gstr1-amend";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const nextMonth = (month: string) => {
  const d = parseISODate(month + "-01");
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 7);
};
const label = (month: string) => parseISODate(month + "-01").toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

export async function markGstr1Filed(ctx: ServiceCtx, v: { registration: string; month: string; filedOn: string; arn: string; requestId: string }) {
  if (!ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("Missing permission: SETTINGS_MANAGE");
  if (!MONTH.test(v.month)) throw badRequest("Choose the return month.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.filedOn)) throw badRequest("Enter the date it was filed.");
  const arn = v.arn.trim().toUpperCase();
  if (arn && !/^[A-Z]{2}[0-9A-Z]{13}$/.test(arn)) throw badRequest("The ARN is 15 characters, like AA331226123456X.");
  const workspaceId = ctx.workspace.id;
  const today = todayInTimeZone(ctx.workspace.timeZone);
  const after = nextMonth(v.month) + "-01";
  if (today < after) throw badRequest(`${label(v.month)} isn't over yet.`);
  if (v.filedOn < after) throw badRequest("The filing date must be after the month ends.");
  if (v.filedOn > today) throw badRequest("The filing date can't be in the future.");

  return prisma.$transaction(async (tx) => {
    const existing = await tx.gstr1Filing.findUnique({ where: { requestId: v.requestId } });
    if (existing) {
      if (existing.workspaceId !== workspaceId) throw conflict("Reload the page and try again.");
      return existing;
    }
    await tx.$queryRaw`SELECT id FROM gst_registrations WHERE id=${v.registration} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const reg = await tx.gstRegistration.findFirst({ where: { id: v.registration, workspaceId } });
    if (!reg) throw notFound("GST registration not found");
    if (isCompositionScheme(reg.scheme)) throw badRequest("This GSTIN is under the composition scheme: it doesn't file GSTR-1.");
    const state = gstr1FilingState(await gstr1Filings(workspaceId, reg.id, tx), v.month);
    if (state.filed) throw conflict(`GSTR-1 for ${label(v.month)} is already marked as filed.`);
    if (state.next && v.month !== state.next) {
      throw conflict(v.month < state.next ? `GSTR-1 for ${label(state.latest!.period)} is already filed: ${label(v.month)} can't come before it.` : `Mark the GSTR-1s in order: ${label(state.next)} comes next.`);
    }
    const data = await gstr1Report(workspaceId, reg.id, v.month);
    if (!data) throw notFound("GST registration not found");
    const waiting = data.report.unreviewed;
    if (waiting.length) throw badRequest(`Review the invoices to registered customers first (${waiting.map((d) => d.number).join(", ")}): they aren't in the B2B table yet.`);
    const g = data.gstr3b;
    const out = {
      taxable: g.taxable, nil: g.nil, zeroRated: g.zeroRated,
      output: { igst: g.heads.find((h) => h.head === "igst")!.output, cgst: g.heads.find((h) => h.head === "cgst")!.output, sgst: g.heads.find((h) => h.head === "sgst")!.output },
    };
    const snapshot = snapshotOf(v.month, data.report, out);
    const saved = await tx.gstr1Filing.create({
      data: {
        workspaceId, registrationId: reg.id, period: v.month, filedOn: parseISODate(v.filedOn), arn: arn || null,
        snapshot: snapshot as object, requestId: v.requestId, createdById: ctx.actor.id, createdByName: ctx.actor.name,
      },
    });
    const a = data.report.amend;
    await audit(tx, {
      workspaceId, actor: ctx.actor, entityType: "GST_RETURN", entityId: saved.id, action: "GSTR1_FILED",
      after: {
        gstin: reg.gstin, period: v.month, filedOn: v.filedOn, arn: arn || null, documents: snapshot.docs.length, output: out.output,
        ...(a ? { amendments: a.b2ba.length + a.b2cla.length + a.expa.length + a.cdnra.length + a.cdnura.length + a.b2csa.length, late: a.late.length, handByHand: a.attention.length } : {}),
      },
      ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent,
    });
    return saved;
  }, { maxWait: 10_000, timeout: 60_000 });
}

/** Cancels the latest GSTR-1 marked as filed, to correct it and mark it again. */
export async function cancelGstr1Filing(ctx: ServiceCtx, id: string, reason: string) {
  if (!ctx.permissions.has("SETTINGS_MANAGE")) throw forbidden("Missing permission: SETTINGS_MANAGE");
  const why = reason.trim();
  if (!why) throw badRequest("Give a reason for cancelling.");
  const workspaceId = ctx.workspace.id;
  return prisma.$transaction(async (tx) => {
    const f = await tx.gstr1Filing.findFirst({ where: { id, workspaceId, status: "FILED" } });
    if (!f) throw notFound("That filing isn't there any more.");
    await tx.$queryRaw`SELECT id FROM gst_registrations WHERE id=${f.registrationId} AND "workspaceId"=${workspaceId} FOR UPDATE`;
    const later = await tx.gstr1Filing.findFirst({ where: { workspaceId, registrationId: f.registrationId, status: "FILED", period: { gt: f.period } }, select: { period: true } });
    if (later) throw conflict(`Cancel ${label(later.period)} first: only the latest GSTR-1 can be cancelled.`);
    const done = await tx.gstr1Filing.update({ where: { id: f.id }, data: { status: "CANCELLED" } });
    await audit(tx, { workspaceId, actor: ctx.actor, entityType: "GST_RETURN", entityId: f.id, action: "GSTR1_FILING_CANCELLED", before: { period: f.period, status: "FILED" }, after: { status: "CANCELLED", reason: why }, ip: ctx.meta?.ip, userAgent: ctx.meta?.userAgent });
    return done;
  });
}
