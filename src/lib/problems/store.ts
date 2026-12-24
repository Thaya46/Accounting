/** The list of failures the Super Admin sees, and the emails about them. */
import { randomUUID } from "node:crypto";
import type { AppProblem } from "@prisma/client";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { formatDateTime } from "@/lib/dates";
import { emailStatus, sendEmail } from "@/lib/email/send";
import { problemEmail } from "@/lib/email/templates";
import { describeProblem, PROBLEM_WHAT, type ProblemSource } from "./describe";

/** A problem that keeps happening is mentioned again after a day; a run of different ones can't flood an inbox. */
const AGAIN_AFTER_HOURS = 24;
export const ALERTS_PER_HOUR = 10;
/** Each server process writes one problem at most once a minute, adding up what it saw in between. */
const WRITE_EVERY_MS = 60_000;
const MAX_WRITES_PER_MINUTE = 60;
const seen = new Map<string, { at: number; unsaved: number }>();
let minute = { start: 0, writes: 0 };

export function resetProblemThrottle() {
  seen.clear();
  minute = { start: 0, writes: 0 };
}

export async function recordProblem(p: { source: ProblemSource; error: unknown; doing?: string; path?: string | null; workspaceId?: string | null; userId?: string | null }): Promise<void> {
  const d = describeProblem(p), now = Date.now();
  const entry = seen.get(d.fingerprint) ?? { at: 0, unsaved: 0 };
  entry.unsaved += 1;
  seen.set(d.fingerprint, entry);
  if (now - entry.at < WRITE_EVERY_MS) return;
  if (now - minute.start >= 60_000) minute = { start: now, writes: 0 };
  if (minute.writes >= MAX_WRITES_PER_MINUTE) return;
  minute.writes += 1;
  const count = entry.unsaved;
  entry.at = now;
  entry.unsaved = 0;
  if (seen.size > 2000) for (const [k, v] of seen) if (now - v.at > 3_600_000) seen.delete(k);

  // Written as UTC in words: a Date in raw SQL is turned into the database session's own time zone.
  const at = new Date(now), stamp = at.toISOString(), version = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null;
  const data = [p.workspaceId?.slice(0, 64) ?? null, p.userId?.slice(0, 64) ?? null];
  // A problem marked as fixed that happens again is open again. When it was fixed stays, to say that it came back.
  const [row] = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO app_problems (id, fingerprint, source, message, detail, path, digest, "workspaceId", "userId", version, count, status, "firstAt", "lastAt")
    VALUES (${randomUUID()}, ${d.fingerprint}, ${d.source}, ${d.message}, ${d.detail}, ${d.path}, ${d.digest}, ${data[0]}, ${data[1]}, ${version}, ${count}, 'OPEN', ${stamp}::timestamp, ${stamp}::timestamp)
    ON CONFLICT (fingerprint) DO UPDATE SET count = app_problems.count + EXCLUDED.count, "lastAt" = EXCLUDED."lastAt", message = EXCLUDED.message, detail = EXCLUDED.detail,
      path = COALESCE(EXCLUDED.path, app_problems.path), digest = COALESCE(EXCLUDED.digest, app_problems.digest), "workspaceId" = COALESCE(EXCLUDED."workspaceId", app_problems."workspaceId"),
      "userId" = COALESCE(EXCLUDED."userId", app_problems."userId"), version = EXCLUDED.version,
      "emailedAt" = CASE WHEN app_problems.status = 'FIXED' THEN NULL ELSE app_problems."emailedAt" END, status = 'OPEN'
    RETURNING id`;
  await alertAbout(row.id, at);
}

async function recipients(alertEmail: string | null): Promise<{ email: string; name: string }[]> {
  if (alertEmail) return [{ email: alertEmail, name: "" }];
  return prisma.user.findMany({ where: { platformRole: "SUPER_ADMIN", status: "ACTIVE" }, select: { email: true, name: true }, take: 5 });
}

/** Emails about one problem if that is due. Only one server process gets to send it. */
async function alertAbout(id: string, now: Date) {
  const settings = await prisma.platformSettings.findFirst({ select: { alertsEnabled: true, alertEmail: true, defaultTimeZone: true } });
  if (settings && !settings.alertsEnabled) return;
  const hourAgo = new Date(now.getTime() - 3_600_000), dayAgo = new Date(now.getTime() - AGAIN_AFTER_HOURS * 3_600_000);
  // Over the limit nothing is marked as sent, so it is mentioned the next time it happens.
  if ((await prisma.appProblem.count({ where: { emailedAt: { gt: hourAgo } } })) >= ALERTS_PER_HOUR) return;
  const due = { id, status: "OPEN", OR: [{ emailedAt: null }, { emailedAt: { lt: dayAgo } }] };
  const before = await prisma.appProblem.findFirst({ where: due });
  if (!before || !(await prisma.appProblem.updateMany({ where: due, data: { emailedAt: now } })).count) return;
  const why = before.emailedAt ? "It is still happening." : before.fixedAt ? `It is back: it was marked as fixed on ${formatDateTime(before.fixedAt, settings?.defaultTimeZone ?? "Asia/Kolkata")}.` : "This is the first time it happened.";
  const failed = await sendAlert(before, why, await recipients(settings?.alertEmail ?? null), settings?.defaultTimeZone);
  // No email got through: try again in an hour, not with every failure.
  if (failed) await prisma.appProblem.updateMany({ where: { id }, data: { emailedAt: new Date(dayAgo.getTime() + 3_600_000) } });
}

async function sendAlert(p: Pick<AppProblem, "id" | "source" | "message" | "path" | "count" | "lastAt" | "workspaceId">, why: string, to: { email: string; name: string }[], timeZone = "Asia/Kolkata"): Promise<boolean> {
  const workspace = p.workspaceId ? await prisma.workspace.findUnique({ where: { id: p.workspaceId }, select: { name: true } }) : null;
  const facts: [string, string][] = [["What it said", p.message]];
  if (p.path) facts.push(["Where", p.path]);
  if (workspace) facts.push(["Workspace", workspace.name]);
  facts.push(["Last time", formatDateTime(p.lastAt, timeZone)], ["How often so far", p.count === 1 ? "Once" : `${p.count} times`]);
  const results = await Promise.all(to.map((r) => sendEmail({ to: r.email, toName: r.name || undefined, template: "APP_PROBLEM", ...problemEmail({ what: PROBLEM_WHAT[p.source as ProblemSource] ?? "Something failed", why, facts, url: `${env.appUrl}/admin/problems#${p.id}` }) })));
  return !results.some((r) => r.status !== "FAILED");
}

/** The button on the Problems page: shows that alerts arrive, without making anything fail. */
export async function sendTestAlert(): Promise<{ to: string[]; status: "SENT" | "FAILED" | "DEV_LOGGED"; note: string }> {
  const settings = await prisma.platformSettings.findFirst({ select: { alertEmail: true } });
  const to = await recipients(settings?.alertEmail ?? null);
  const results = await Promise.all(to.map((r) => sendEmail({
    to: r.email, toName: r.name || undefined, template: "APP_PROBLEM",
    ...problemEmail({ what: "Test alert", why: "Nothing is wrong. You asked for this email, to see that alerts reach you.", facts: [], url: `${env.appUrl}/admin/problems` }),
  })));
  return { to: to.map((r) => r.email), status: results.every((r) => r.status === "SENT") ? "SENT" : (results.find((r) => r.status !== "SENT")?.status ?? "FAILED"), note: results.find((r) => r.error)?.error ?? emailStatus().note };
}

/** Problems for the Super Admin's list, the latest first; `q` finds one by the reference a person was shown, or by its words. */
export async function listProblems(opts: { fixed: boolean; q?: string }) {
  const q = opts.q?.trim();
  const rows = await prisma.appProblem.findMany({
    where: q ? { OR: [{ digest: q }, { message: { contains: q, mode: "insensitive" } }, { path: { contains: q, mode: "insensitive" } }] } : { status: opts.fixed ? "FIXED" : "OPEN" },
    orderBy: { lastAt: "desc" }, take: 100,
  });
  const ids = (k: "workspaceId" | "userId") => [...new Set(rows.flatMap((r) => (r[k] ? [r[k]] : [])))];
  const [workspaces, users, open] = await Promise.all([
    prisma.workspace.findMany({ where: { id: { in: ids("workspaceId") } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { id: { in: ids("userId") } }, select: { id: true, name: true } }),
    prisma.appProblem.count({ where: { status: "OPEN" } }),
  ]);
  const names = new Map([...workspaces, ...users].map((x) => [x.id, x.name]));
  return { open, rows: rows.map((r) => ({ ...r, workspace: r.workspaceId && names.has(r.workspaceId) ? { id: r.workspaceId, name: names.get(r.workspaceId)! } : null, person: r.userId ? (names.get(r.userId) ?? null) : null })) };
}

export async function setProblemFixed(id: string, fixed: boolean, by: string): Promise<boolean> {
  const { count } = await prisma.appProblem.updateMany({ where: { id, status: fixed ? "OPEN" : "FIXED" }, data: fixed ? { status: "FIXED", fixedAt: new Date(), fixedByName: by } : { status: "OPEN" } });
  // This process may be holding back repeats of it: the next one counts at once.
  if (count) resetProblemThrottle();
  return count > 0;
}

/** Old ones go: fixed for 90 days, or not seen for half a year. Run by the daily job. */
export async function tidyProblems(now = new Date()) {
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
  await prisma.appProblem.deleteMany({ where: { OR: [{ status: "FIXED", lastAt: { lt: daysAgo(90) }, fixedAt: { lt: daysAgo(90) } }, { lastAt: { lt: daysAgo(180) } }] } });
}
