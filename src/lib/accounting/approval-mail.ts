/**
 * Emails about approvals: to whoever can approve, that entries wait for them, and to whoever entered one, that it
 * was approved or rejected. Nothing is queued: each time something is submitted or decided, and every morning,
 * this works out what each person hasn't been told yet from the entries themselves.
 *
 * Someone who was told that entries wait isn't told again until they have dealt with those, except each morning
 * while anything still waits. A rejection is always told at once, because the entry has to be corrected.
 */
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { txnRef } from "@/lib/ids";
import { dec, formatMoney } from "@/lib/money";
import { sendEmail } from "@/lib/email/send";
import { staffEmail } from "@/lib/email/templates";
import { reportProblem } from "@/lib/problems/report";

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
/** The least time between two emails to a person when there is only an approval to tell. */
const APPROVALS_APART = 60 * MINUTE;
const SHOWN = 8;

type Dated = { at: Date };
/** What to tell one person now, or null. `last`: the previous such email to them, which covered everything up to then. */
export function newsFor<W extends Dated, D extends Dated & { approved: boolean }>(p: { last: Date | null; now: Date; morning: boolean; waiting: W[]; decided: D[] }) {
  const last = p.last?.getTime() ?? 0, quiet = p.now.getTime() - last;
  // Someone never written to isn't sent decisions from long ago.
  const from = p.last ? last : p.now.getTime() - DAY;
  const decided = p.decided.filter((d) => d.at.getTime() > from);
  const rejected = decided.filter((d) => !d.approved), approved = decided.filter((d) => d.approved);
  const untold = p.waiting.filter((w) => w.at.getTime() > last);
  const caughtUp = untold.length > 0 && untold.length === p.waiting.length;
  const send =
    rejected.length > 0 ||
    (p.morning && p.waiting.length + decided.length > 0) ||
    caughtUp ||
    (approved.length > 0 && quiet >= APPROVALS_APART);
  if (!send) return null;
  return { rejected, approved, waiting: p.morning || untold.length ? p.waiting : [] };
}

type Waiting = Dated & { name: string; line: string; byId: string; firstById: string | null };
type Decision = Dated & { approved: boolean; ref: string; what: string; path: string; /** A supplier payment, which is made again rather than corrected. */ payment?: boolean; toId: string; by: string; reason: string | null; toPost: boolean };

const short = (s: string, max = 80) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const upTo = (lines: string[]) => (lines.length > SHOWN ? [...lines.slice(0, SHOWN), `And ${lines.length - SHOWN} more.`] : lines);

/** The email itself. The subject is about what matters most: a rejection, then entries waiting, then an approval. */
export function approvalMessage(n: { rejected: Decision[]; approved: Decision[]; waiting: Waiting[] }) {
  const lines: string[] = [];
  if (n.rejected.length) {
    lines.push(...upTo(n.rejected.map((d) => `${d.ref} (${d.what}) was rejected by ${d.by}${d.reason ? `: "${short(d.reason, 300)}"` : "."}`)));
    const entries = n.rejected.filter((d) => !d.payment).length;
    if (entries) lines.push(n.rejected.length === 1 ? "Correct it and send it for approval again." : entries === n.rejected.length ? "Correct them and send them for approval again." : "Correct the entries and send them for approval again.");
    if (entries < n.rejected.length) lines.push("The bills of a rejected supplier payment are due again, so you can make a new payment for them.");
  }
  if (n.waiting.length) lines.push(n.rejected.length || n.approved.length ? "Waiting for your approval:" : n.waiting.length === 1 ? "This is waiting for your approval:" : "These are waiting for your approval:", ...upTo(n.waiting.map((w) => w.line)));
  if (n.approved.length) lines.push(...upTo(n.approved.map((d) => `${d.ref} (${d.what}) was approved by ${d.by}.${d.toPost ? " It still has to be posted." : ""}`)));

  const about = (list: Decision[], done: string) => ({
    subject: list.length === 1 ? `${list[0].ref} was ${done}` : `${list.length} of your entries were ${done}`,
    ...(list.length === 1 ? { button: list[0].payment ? "Open the payment" : "Open the entry", path: list[0].path } : { button: "Open your entries", path: "/transactions" }),
  });
  if (n.rejected.length) return { ...about(n.rejected, "rejected"), lines };
  if (n.waiting.length) return { subject: n.waiting.length === 1 ? `${n.waiting[0].name} is waiting for your approval` : `${n.waiting.length} entries are waiting for your approval`, button: "Open approvals", path: "/approvals", lines };
  return { ...about(n.approved, "approved"), lines };
}

/** Tells the people of a workspace what is new about approvals. Returns who was written to. */
export async function sendApprovalNews(workspaceId: string, { now = new Date(), morning = false } = {}): Promise<{ to: string; subject: string }[]> {
  const ws = await prisma.workspace.findFirst({ where: { id: workspaceId, status: "ACTIVE" }, select: { id: true, companyName: true, settings: { select: { approvalEmails: true } } } });
  if (!ws?.settings?.approvalEmails) return [];
  const entry = { id: true, number: true, amount: true, currency: true, description: true, createdById: true, supplierPaymentLine: { select: { payment: { select: { id: true, number: true } } } } } as const;
  const [pending, approvals] = await Promise.all([
    prisma.transaction.findMany({
      where: { workspaceId, status: "PENDING_APPROVAL" }, orderBy: { number: "asc" }, take: 500,
      select: { ...entry, createdByName: true, firstApprovedById: true, firstApprovedByName: true },
    }),
    prisma.approval.findMany({
      where: { workspaceId, createdAt: { gt: new Date(now.getTime() - 3 * DAY) } }, orderBy: { createdAt: "desc" }, take: 500,
      select: { transactionId: true, decision: true, comment: true, decidedById: true, decidedByName: true, createdAt: true, transaction: { select: { ...entry, status: true } } },
    }),
  ]);
  if (!pending.length && !approvals.length) return [];

  const submitted = new Map(
    (await prisma.auditEvent.groupBy({ by: ["transactionId"], where: { workspaceId, action: "SUBMITTED", transactionId: { in: pending.map((t) => t.id) } }, _max: { createdAt: true } })).map((e) => [e.transactionId, e._max.createdAt]),
  );
  const money = (t: { amount: unknown; currency: string }) => formatMoney(String(t.amount), t.currency, { decimals: true });
  const waiting: Waiting[] = [];
  const runs = new Map<string, { item: Waiting; total: ReturnType<typeof dec>; count: number; currency: string; number: string; by: string }>();
  for (const t of pending) {
    const at = submitted.get(t.id) ?? new Date(0);
    const run = t.supplierPaymentLine?.payment;
    const first = t.firstApprovedByName ? ` ${t.firstApprovedByName} approved it; a second person has to as well.` : "";
    // Supplier payments made together are reviewed together, so they count as one.
    const known = run && runs.get(run.id);
    if (known) {
      known.total = known.total.plus(dec(t.amount));
      known.count += 1;
      if (at > known.item.at) known.item.at = at;
      known.item.line = `${known.number}: ${formatMoney(known.total.toFixed(2), known.currency, { decimals: true })} to ${known.count} suppliers, made by ${known.by}.${first}`;
      continue;
    }
    const name = run ? run.number : txnRef(t.number);
    const item: Waiting = { at, name, line: run ? `${name}: ${money(t)} to 1 supplier, made by ${t.createdByName}.${first}` : `${name}: ${money(t)}, ${short(t.description)}, entered by ${t.createdByName}.${first}`, byId: t.createdById, firstById: t.firstApprovedById };
    waiting.push(item);
    if (run) runs.set(run.id, { item, total: dec(t.amount), count: 1, currency: t.currency, number: run.number, by: t.createdByName });
  }

  // Only the latest word on an entry counts, and only while it stands: not one of two approvals, nor a rejection already corrected.
  const seen = new Set<string>(), decided: Decision[] = [];
  const decidedRuns = new Map<string, { item: Decision; total: ReturnType<typeof dec>; count: number }>();
  for (const a of approvals) {
    if (seen.has(a.transactionId)) continue;
    seen.add(a.transactionId);
    const t = a.transaction, approved = a.decision === "APPROVED";
    if (a.decidedById === t.createdById || !(approved ? ["APPROVED", "POSTED", "REVERSED"] : ["REJECTED"]).includes(t.status)) continue;
    const base = { at: a.createdAt, approved, toId: t.createdById, by: a.decidedByName, reason: a.comment, toPost: t.status === "APPROVED" };
    const run = t.supplierPaymentLine?.payment;
    if (!run) {
      decided.push({ ...base, ref: txnRef(t.number), what: `${money(t)}, ${short(t.description)}`, path: `/transactions/${t.id}` });
      continue;
    }
    // One answer to payments made together is one piece of news.
    const key = [run.id, a.decision, a.decidedById].join("|"), known = decidedRuns.get(key);
    const all = known ?? { item: { ...base, ref: run.number, what: "", path: `/supplier-payments/${run.id}`, payment: true }, total: dec(0), count: 0 };
    all.total = all.total.plus(dec(t.amount));
    all.count += 1;
    all.item.toPost ||= base.toPost;
    all.item.what = `${formatMoney(all.total.toFixed(2), t.currency, { decimals: true })} to ${all.count} supplier${all.count === 1 ? "" : "s"}`;
    if (!known) {
      decidedRuns.set(key, all);
      decided.push(all.item);
    }
  }
  decided.reverse();

  const approver = { permission: { key: "TRANSACTION_APPROVE" } };
  const members = await prisma.workspaceMembership.findMany({
    where: { workspaceId, status: "ACTIVE", user: { status: "ACTIVE" }, OR: [{ role: { isAdmin: true } }, { role: { permissions: { some: approver } } }, { permissions: { some: approver } }, { userId: { in: decided.map((d) => d.toId) } }] },
    orderBy: { createdAt: "asc" }, take: 60,
    select: { id: true, approvalMailAt: true, user: { select: { id: true, name: true, email: true } }, role: { select: { isAdmin: true, permissions: { where: approver, select: { permissionId: true } } } }, permissions: { where: approver, select: { permissionId: true } } },
  });

  // An email covers everything read above. The database's clock can be a little ahead of this one, and what was just told must not look new again.
  const covered = new Date(Math.max(now.getTime(), ...waiting.map((w) => w.at.getTime()), ...decided.map((d) => d.at.getTime())));
  const company = ws.companyName.slice(0, 120), sent: { to: string; subject: string }[] = [];
  await Promise.all(members.map(async (m) => {
    const me = m.user.id, approves = m.role.isAdmin || m.role.permissions.length > 0 || m.permissions.length > 0;
    const news = newsFor({
      last: m.approvalMailAt, now, morning,
      // Nobody is asked about their own entry, or a second time about one they approved first.
      waiting: approves ? waiting.filter((w) => w.byId !== me && w.firstById !== me) : [],
      decided: decided.filter((d) => d.toId === me),
    });
    if (!news) return;
    // Two entries submitted at the same moment both get here: whoever changes the time sends the email.
    const claimed = await prisma.$executeRaw`UPDATE workspace_memberships SET "approvalMailAt" = ${covered.toISOString()}::timestamp WHERE id = ${m.id} AND "approvalMailAt" IS NOT DISTINCT FROM ${m.approvalMailAt?.toISOString() ?? null}::timestamp`;
    if (!claimed) return;
    const { subject, lines, button, path } = approvalMessage(news);
    const mail = staffEmail({ company, name: m.user.name, subject, lines, button, url: `${env.appUrl}/w/${ws.id}${path}` });
    await sendEmail({ to: m.user.email, toName: m.user.name, ...mail, template: "APPROVAL_UPDATE", workspaceId, userId: me, senderName: company.slice(0, 70) });
    sent.push({ to: m.user.email, subject });
  }));
  return sent;
}

/** Every morning: reminds approvers of what still waits, and passes on decisions nobody was told about yet. */
export async function runApprovalReminders(now = new Date(), budgetMs = 30_000) {
  const started = Date.now();
  const spaces = await prisma.workspace.findMany({
    where: { status: "ACTIVE", settings: { approvalEmails: true }, OR: [{ transactions: { some: { status: "PENDING_APPROVAL" } } }, { approvals: { some: { createdAt: { gt: new Date(now.getTime() - 3 * DAY) } } } }] },
    select: { id: true, name: true },
  });
  const results: { workspace: string; emails: number; error?: string; skipped?: boolean }[] = [];
  for (const w of spaces) {
    if (Date.now() - started > budgetMs) {
      results.push({ workspace: w.name, emails: 0, skipped: true });
      continue;
    }
    try {
      results.push({ workspace: w.name, emails: (await sendApprovalNews(w.id, { now, morning: true })).length });
    } catch (err) {
      console.error("[approvals] Reminders failed", err);
      reportProblem({ source: "JOB", error: err, doing: "Approval reminders", workspaceId: w.id });
      results.push({ workspace: w.name, emails: 0, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
